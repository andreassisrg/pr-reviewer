import type { GitHubClient, PullRequest } from '../github/client';
import type { NewThread, PendingReview, ReviewState, ReviewThread } from '../github/reviews';

export type ReviewApi = Pick<GitHubClient,
  'getReview' | 'getReviewState' | 'addComment' | 'startReview' | 'addThread' | 'reply' | 'setResolved'>;

export type Target = { threadId: string } | NewThread;

/** A comment on its way to GitHub. Sending the same object again never posts it twice. */
export interface OutgoingComment {
  target: Target;
  body: string;
  /** What was already tried, and the comments that existed before that. */
  attempt?: { bodies: Set<string>; known: Set<string> };
}

export class CommentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CommentError';
  }
}

/** The review threads of a pull request and the account's pending review, as last seen on GitHub. */
export class Conversation {
  threads: ReviewThread[] = [];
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

  reload(): Promise<void> {
    return this.enqueue(() => this.load());
  }

  /** Publishes the comment, or keeps it in the pending review, and returns its id. */
  send(message: OutgoingComment, draft: boolean): Promise<string> {
    return this.enqueue(async () => {
      if (message.attempt || !this.state) await this.load();
      const landed = this.findLanded(message);
      if (landed) return landed;
      message.attempt ??= { bodies: new Set(), known: new Set(this.threads.flatMap(({ comments }) => comments.map(({ id }) => id))) };
      message.attempt.bodies.add(normalize(message.body));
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
    if (state.headSha !== headSha) {
      throw new CommentError(
        'This pull request has new commits, and GitHub would place this draft on the latest one instead of the version shown here.',
      );
    }
    const review = state.pending ?? (await this.api.startReview(state.pullRequestId, headSha));
    return this.api.addThread(review.id, target, body);
  }

  private findLanded({ target, body, attempt }: OutgoingComment): string | undefined {
    if (!attempt) return undefined;
    const candidates = 'threadId' in target
      ? this.threads.filter(({ id }) => id === target.threadId).flatMap(({ comments }) => comments)
      : this.threads.filter((thread) => isAt(thread, target)).flatMap(({ comments }) => comments.slice(0, 1));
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
