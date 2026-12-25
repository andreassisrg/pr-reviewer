import { isDeepStrictEqual } from 'node:util';
import { GitHubError, type GitHubClient, type GitHubErrorKind, type PullRequest } from '../github/client';
import type { NewThread, PendingReview, ReviewEvent, ReviewState, ReviewThread, SubmittedReview } from '../github/reviews';

export type ReviewApi = Pick<GitHubClient,
  'getReview' | 'getReviewState' | 'addComment' | 'startReview' | 'addThread' | 'reply' | 'setResolved'
  | 'getSubmittedReviews' | 'submitPendingReview' | 'submitNewReview' | 'deletePendingReview'>;

export type Target = { threadId: string } | NewThread;

/** A comment on its way to GitHub. Sending the same object again never posts it twice. */
export interface OutgoingComment {
  target: Target;
  body: string;
  /** What was already tried, and where, and the comments that existed before that. */
  attempt?: { bodies: Set<string>; targets: Set<Target>; known: Set<string> };
}

/** A review on its way to GitHub. Submitting the same object again never submits it twice. */
export interface OutgoingReview {
  event: ReviewEvent;
  body: string;
  /** What the user was shown when they decided. */
  basis: ReviewState;
  /** The commit that was on screen then. */
  reviewedSha: string;
  /** What was already tried, and the reviews that existed before that. */
  attempt?: { tried: { event: ReviewEvent; body: string; commitSha: string; pendingId?: string }[]; known: Set<string> };
}

export class CommentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommentError';
  }
}

/** Something the user should know about changed before the request was made, so nothing was sent. */
export class ReviewChangedError extends CommentError {
  constructor() {
    super('This pull request or your pending review changed on GitHub in the meantime, so nothing was done. Check it and try again.');
  }
}

const submittedStates: Record<ReviewEvent, SubmittedReview['state']> = {
  APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED', COMMENT: 'COMMENTED',
};

/** The review threads of a pull request and the account's pending review, as last seen on GitHub. */
export class Conversation {
  threads: ReviewThread[] = [];
  /** The version under review was left behind in a way that the latest commit alone does not show. */
  outdated = false;
  private state: ReviewState | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly api: ReviewApi, private readonly pullRequest: PullRequest) {}

  get loaded(): boolean {
    return this.state !== undefined;
  }

  /** The review that drafts go to, including one started on the website. */
  get pending(): PendingReview | undefined {
    return this.state?.pending;
  }

  get current(): ReviewState | undefined {
    return this.state;
  }

  get viewer(): string | undefined {
    return this.state?.viewer;
  }

  get latestSha(): string {
    return this.state?.headSha ?? this.pullRequest.headSha;
  }

  onDidChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  /** Changes the version under review while nothing is on its way to GitHub. */
  whileHeld(work: () => Promise<void>): Promise<void> {
    return this.enqueue(work);
  }

  reload(): Promise<void> {
    return this.enqueue(() => this.load());
  }

  /** Publishes the comment, or keeps it in the pending review, and returns its id. */
  send(message: OutgoingComment, draft: boolean): Promise<string> {
    return this.enqueue(async () => {
      if (message.attempt || !this.state) await this.load();
      const landed = this.findLanded(message);
      if (landed) return landed;
      message.attempt ??= { bodies: new Set(), targets: new Set(), known: new Set(this.threads.flatMap(({ comments }) => comments.map(({ id }) => id))) };
      message.attempt.bodies.add(normalize(message.body));
      message.attempt.targets.add(message.target);
      try {
        return await (draft ? this.sendDraft(message) : this.publish(message));
      } catch (error) {
        // The request may have arrived even though its answer did not, and the pending review may have changed.
        const reloaded = await this.load().then(() => true, () => false);
        const arrived = reloaded ? this.findLanded(message) : undefined;
        if (arrived) return arrived;
        throw error;
      }
    });
  }

  setResolved(threadId: string, resolved: boolean): Promise<void> {
    return this.enqueue(async () => {
      await this.api.setResolved(threadId, resolved);
      const thread = this.threads.find(({ id }) => id === threadId);
      if (thread) Object.assign(thread, { resolved, canResolve: !resolved, canUnresolve: resolved });
      this.changed();
    });
  }

  /** Submits the pending review, or a new one on the commit under review when there is none. */
  submit(review: OutgoingReview): Promise<SubmittedReview> {
    return this.enqueue(async () => {
      const landed = await this.findSubmitted(review);
      if (landed) return landed;
      if (review.reviewedSha !== this.pullRequest.headSha) throw new ReviewChangedError();
      const state = await this.confirmUnchanged(review.basis);
      const { event, body } = review;
      review.attempt ??= {
        tried: [], known: new Set((await this.api.getSubmittedReviews(this.pullRequest, state.viewer)).map(({ id }) => id)),
      };
      review.attempt.tried.push({ event, body, commitSha: this.pullRequest.headSha, pendingId: state.pending?.id });
      try {
        return await (state.pending
          ? this.api.submitPendingReview(state.pending.id, event, body)
          : this.api.submitNewReview(state.pullRequestId, this.pullRequest.headSha, event, body));
      } catch (error) {
        const arrived = await this.findSubmitted(review).catch((problem: unknown) => {
          if (problem instanceof CommentError) throw problem;
          return undefined;
        });
        if (arrived) return arrived;
        await this.load().catch(() => undefined);
        throw error;
      }
    });
  }

  /** Deletes the pending review and its drafts, provided it is still the one the user was shown. */
  discardPending(basis: ReviewState): Promise<void> {
    return this.enqueue(async () => {
      const state = await this.confirmUnchanged(basis);
      if (!state.pending) return;
      const { id } = state.pending;
      const is = (error: unknown, kind: GitHubErrorKind) => error instanceof GitHubError && error.kind === kind;
      // When the answer is lost, asking again is safe, and tells more than reading, which may lag behind.
      const remove = () => this.api.deletePendingReview(id);
      await remove().catch((error: unknown) => {
        if (is(error, 'offline')) return remove();
        throw error;
      }).catch((error: unknown) => {
        if (!is(error, 'notFound')) throw error;
      });
      this.state = { ...state, pending: undefined };
      this.changed();
    });
  }

  private async confirmUnchanged(basis: ReviewState): Promise<ReviewState> {
    const state = await this.api.getReviewState(this.pullRequest);
    if (isDeepStrictEqual(state, basis)) return state;
    this.state = state;
    this.changed();
    throw new ReviewChangedError();
  }

  private async findSubmitted({ event, body, basis, attempt }: OutgoingReview): Promise<SubmittedReview | undefined> {
    if (!attempt) return undefined;
    const reviews = await this.api.getSubmittedReviews(this.pullRequest, basis.viewer);
    // GitHub may dismiss an approval right after receiving it.
    const same = (review: SubmittedReview, tried: { event: ReviewEvent; body: string }) =>
      [submittedStates[tried.event], 'DISMISSED'].includes(review.state) && normalize(review.body) === normalize(tried.body);
    const landed = reviews.find((review) => !attempt.known.has(review.id) && attempt.tried.some((tried) =>
      tried.pendingId ? review.id === tried.pendingId : review.commitSha === tried.commitSha && same(review, tried)));
    if (!landed || same(landed, { event, body })) return landed;
    attempt.known.add(landed.id);
    await this.load().catch(() => undefined);
    throw new CommentError('GitHub had already received an earlier version of this review. Submit again to send this one as another review.');
  }

  private publish({ target, body }: OutgoingComment): Promise<string> {
    return 'threadId' in target
      ? this.api.reply(target.threadId, body)
      : this.api.addComment(this.pullRequest, this.pullRequest.headSha, target, body);
  }

  private async sendDraft({ target, body }: OutgoingComment): Promise<string> {
    const { headSha } = this.pullRequest;
    const state = await this.api.getReviewState(this.pullRequest);
    this.state = state;
    if ('threadId' in target) {
      const review = state.pending ?? (await this.api.startReview(state.pullRequestId, headSha));
      return this.api.reply(target.threadId, body, review.id);
    }
    if (!state.pending && target.lines) {
      const { commentId } = await this.api.startReview(state.pullRequestId, headSha, target, body);
      if (commentId) return commentId;
      throw new CommentError('GitHub started the review without this comment. Try again to add it.');
    }
    if (state.headSha !== headSha || this.outdated) {
      throw new CommentError(
        'This pull request has new commits, and GitHub would place this draft on the latest one instead of the version shown here. Update the review first.',
      );
    }
    const review = state.pending ?? (await this.api.startReview(state.pullRequestId, headSha));
    return this.api.addThread(review.id, target, body);
  }

  private findLanded({ body, attempt }: OutgoingComment): string | undefined {
    if (!attempt) return undefined;
    const candidates = [...attempt.targets].flatMap((target) => 'threadId' in target
      ? this.threads.filter(({ id }) => id === target.threadId).flatMap(({ comments }) => comments)
      : this.threads.filter((thread) => isAt(thread, target)).flatMap(({ comments }) => comments.slice(0, 1)));
    const landed = candidates.find((comment) => comment.mine && !attempt.known.has(comment.id) && attempt.bodies.has(normalize(comment.body)));
    if (!landed || normalize(landed.body) === normalize(body)) return landed?.id;
    attempt.known.add(landed.id);
    throw new CommentError('GitHub had already received the earlier version of this comment. Send again to post this text as another one.');
  }

  private async load(): Promise<void> {
    const { state, threads } = await this.api.getReview(this.pullRequest);
    this.state = state;
    this.threads = threads;
    this.changed();
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  /** One request at a time, so that two quick drafts cannot start two reviews. */
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work);
    this.queue = result.catch(() => undefined);
    return result;
  }
}

function isAt({ path, side, subject, originalLines }: ReviewThread, target: NewThread): boolean {
  if (path !== target.path) return false;
  if (!target.lines) return subject === 'file';
  return side === target.side && originalLines?.start === target.lines.start && originalLines.end === target.lines.end;
}

function normalize(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim();
}
