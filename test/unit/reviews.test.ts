import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Conversation, type OutgoingComment, type OutgoingReview, type ReviewApi } from '../../src/comments/conversation';
import { GitHubClient, GitHubError } from '../../src/github/client';
import type { NewThread, ReviewEvent, ReviewThread, SubmittedReview } from '../../src/github/reviews';

/** Real answers from GitHub, with names and ids replaced. */
const recorded = JSON.parse(readFileSync('test/unit/recorded/reviews.json', 'utf8')) as Record<string, unknown> & {
  review: { data: { repository: { pullRequest: { reviewThreads: { pageInfo: object; nodes: { comments: { pageInfo: object; nodes: object[] } }[] } } } } };
};
const headSha = 'b'.repeat(40);
const pull = { owner: 'octo', repo: 'demo', number: 7 };
const line: NewThread = { path: 'long.txt', side: 'LEFT', lines: { start: 10, end: 11 } };
const file: NewThread = { path: 'long.txt', side: 'RIGHT' };

interface Sent { path: string; payload: { query?: string; variables?: Record<string, unknown> } & Record<string, unknown> }

function client(...answers: (Response | object)[]) {
  const sent: Sent[] = [];
  const fetcher = ((url: string, init: RequestInit) => {
    sent.push({ path: new URL(url).pathname, payload: JSON.parse(init.body as string) as Sent['payload'] });
    const answer = answers.shift() ?? {};
    return Promise.resolve(answer instanceof Response ? answer : Response.json(answer));
  }) as typeof fetch;
  return { sent, api: new GitHubClient(() => Promise.resolve('gho_secret'), undefined, fetcher) };
}

const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(GitHubError);
  return (error as GitHubError).kind;
};

describe('GitHubClient review threads', () => {
  it('reads threads on both sides, ranges, files, drafts and resolution', async () => {
    const { api } = client(recorded.review);
    const { state, threads } = await api.getReview(pull);
    expect(state).toEqual({
      pullRequestId: 'pull-1', headSha, viewer: 'reviewer', viewerDidAuthor: false, status: 'OPEN',
      pending: { id: expect.any(String) as string, commitSha: headSha, draftCount: 3, body: '' },
    });
    expect(threads.map(({ path, side, subject, lines }) => [path, side, subject, lines])).toEqual([
      ['long.txt', 'RIGHT', 'line', { start: 11, end: 11 }],
      ['long.txt', 'LEFT', 'line', { start: 10, end: 11 }],
      ['long.txt', 'RIGHT', 'line', { start: 11, end: 11 }], // Starts on the other side.
      ['long.txt', 'RIGHT', 'file', undefined],
      ['ts/src/legacy.ts', 'LEFT', 'line', { start: 3, end: 3 }],
      ['go/main.go', 'LEFT', 'line', { start: 5, end: 6 }],
      ['go/modern.go', 'RIGHT', 'file', undefined],
    ]);
    expect(threads[0]?.comments.map(({ pending }) => pending)).toEqual([false, false, false, false, true]);
    expect(threads[0]).toMatchObject({ outdated: false, canReply: true, canResolve: true, canUnresolve: false, originalCommitSha: headSha });
  });

  it('follows every page of threads and comments', async () => {
    const page = (nodes: object[], endCursor?: string) => ({ pageInfo: { hasNextPage: endCursor !== undefined, endCursor }, nodes });
    const review = (threads: object) => {
      const copy = structuredClone(recorded.review);
      return Object.assign(copy.data.repository.pullRequest, { reviewThreads: threads }) && copy;
    };
    const [first, second] = recorded.review.data.repository.pullRequest.reviewThreads.nodes;
    const comments = first?.comments.nodes ?? [];
    const { api, sent } = client(
      review(page([{ ...first, comments: page(comments.slice(0, 1), 'c1') }], 't1')),
      { data: { node: { comments: page(comments.slice(1, 2), 'c2') } } },
      { data: { node: { comments: page(comments.slice(2)) } } },
      review(page([second ?? {}])),
    );
    const { threads } = await api.getReview(pull);
    expect(threads.map(({ comments: all }) => all.length)).toEqual([5, 1]);
    expect(sent.map(({ payload }) => payload.variables?.['after'])).toEqual([null, 'c1', 'c2', 't1']);
  });

  it('publishes on the reviewed commit, for a range and for a file', async () => {
    const { api, sent } = client(recorded['published'] as object, recorded['published'] as object);
    await api.addComment(pull, headSha, line, 'text');
    await api.addComment(pull, headSha, file, 'text');
    expect(sent[0]).toEqual({
      path: '/repos/octo/demo/pulls/7/comments',
      payload: { body: 'text', commit_id: headSha, path: 'long.txt', side: 'LEFT', line: 11, start_line: 10, start_side: 'LEFT' },
    });
    expect(sent[1]?.payload).toEqual({ body: 'text', commit_id: headSha, path: 'long.txt', subject_type: 'file' });
  });

  it('pins a new pending review to the reviewed commit', async () => {
    const { api, sent } = client(recorded['startReview'] as object);
    expect(await api.startReview('pull-1', headSha, line, 'text')).toEqual({ id: 'review-1', commentId: 'comment-20' });
    expect(sent[0]?.payload.variables).toEqual({
      input: {
        pullRequestId: 'pull-1', commitOID: headSha,
        threads: [{ path: 'long.txt', body: 'text', side: 'LEFT', line: 11, startLine: 10, startSide: 'LEFT' }],
      },
    });
  });

  it('refuses a position that GitHub silently ignored', async () => {
    const { api } = client(recorded['addThreadOutsideDiff'] as object);
    expect(await failure(api.addThread('review-1', line, 'text'))).toBe('rejected');
  });

  it('submits a pending review, or a new one on the reviewed commit', async () => {
    const { api, sent } = client(recorded['submitted'] as object, recorded['submitted'] as object);
    const review = { id: 'review-1', state: 'APPROVED', body: 'text', commitSha: headSha, url: 'https://github.com/octo/demo/pull/7#pullrequestreview-1' };
    expect(await api.submitPendingReview('review-1', 'APPROVE', 'text')).toEqual(review);
    expect(await api.submitNewReview('pull-1', headSha, 'APPROVE', 'text')).toEqual(review);
    expect(sent.map(({ payload }) => payload.variables)).toEqual([
      { input: { pullRequestReviewId: 'review-1', event: 'APPROVE', body: 'text' } },
      { input: { pullRequestId: 'pull-1', commitOID: headSha, event: 'APPROVE', body: 'text' } },
    ]);
  });

  it('reads submitted reviews, and is refused when submitting one again', async () => {
    const { api } = client(recorded['submittedReviews'] as object, recorded['submittedAgain'] as object);
    expect((await api.getSubmittedReviews(pull, 'reviewer')).map(({ id, state }) => [id, state])).toEqual([
      ['review-0', 'COMMENTED'], ['review-1', 'APPROVED'],
    ]);
    expect(await failure(api.submitPendingReview('review-1', 'APPROVE', 'text'))).toBe('rejected');
  });

  it.each([
    ['rejected', recorded['secondPendingReview']],
    ['notFound', recorded['unknownReview']],
    ['rejected', Response.json(recorded['publishedWhilePending'], { status: 422 })],
    ['rateLimit', { errors: [{ type: 'RATE_LIMITED' }] }],
    ['sso', { data: null, errors: [{ type: 'FORBIDDEN', extensions: { saml_failure: true } }] }],
    ['forbidden', { data: null, errors: [{ type: 'FORBIDDEN' }] }],
    ['server', { data: null, errors: [{ message: 'Something went wrong' }] }],
    ['server', {}],
    ['unauthorized', new Response('{}', { status: 401 })],
  ] as [string, Response | object][])('reports a %s problem', async (kind, answer) => {
    expect(await failure(client(answer).api.reply('thread-1', 'secret text'))).toBe(kind);
  });
});

/** Behaves like GitHub, as observed in the sandbox repository. */
class FakeGitHub implements ReviewApi {
  threads: ReviewThread[] = [];
  headSha = headSha;
  pending: { id: string; commitSha: string; body?: string } | undefined;
  reviews: SubmittedReview[] = [];
  calls: string[] = [];
  /** Makes the next write fail before or after GitHub handles it. */
  failNext: 'before' | 'after' | undefined;
  offline = false;
  private ids = 0;

  private write<T>(name: string, work: () => T): Promise<T> {
    this.calls.push(name);
    const fail = this.failNext;
    this.failNext = undefined;
    if (this.offline || fail === 'before') return Promise.reject(new GitHubError('offline'));
    let result: T;
    try {
      result = work();
    } catch (error) {
      return Promise.reject(error as Error);
    }
    return fail === 'after' ? Promise.reject(new GitHubError('offline')) : Promise.resolve(result);
  }

  private comment(body: string, pending: boolean) {
    return { id: `c${++this.ids}`, author: 'me', body, createdAt: '2026-01-01T00:00:00Z', pending, mine: true };
  }

  private thread({ path, side, lines }: NewThread, body: string, pending: boolean): string {
    const comment = this.comment(body, pending);
    this.threads.push({
      id: `t${++this.ids}`, path, side, subject: lines ? 'line' : 'file', lines, originalLines: lines, originalCommitSha: headSha,
      outdated: false, resolved: false, canReply: true, canResolve: true, canUnresolve: false, comments: [comment],
    });
    return comment.id;
  }

  getReviewState = () => {
    if (this.offline) return Promise.reject(new GitHubError('offline'));
    const draftCount = this.threads.flatMap(({ comments }) => comments).filter(({ pending }) => pending).length;
    return Promise.resolve({
      pullRequestId: 'p', headSha: this.headSha, viewer: 'me', viewerDidAuthor: false, status: 'OPEN' as const, pending: this.pending && { body: '', ...this.pending, draftCount },
    });
  };
  getReview = async () => ({ state: await this.getReviewState(), threads: structuredClone(this.threads) });
  addComment = (_pull: object, _commit: string, thread: NewThread, body: string) => this.write('addComment', () => {
    if (this.pending) throw new GitHubError('rejected');
    return this.thread(thread, body, false);
  });
  startReview = (_pull: string, commitSha: string, thread?: NewThread, body = '') => this.write('startReview', () => {
    if (this.pending) throw new GitHubError('rejected');
    this.pending = { id: 'r', commitSha };
    return { id: 'r', commentId: thread && this.thread(thread, body, true) };
  });
  addThread = (_review: string, thread: NewThread, body: string) => this.write('addThread', () => this.thread(thread, body, true));
  reply = (threadId: string, body: string) => this.write('reply', () => {
    const comment = this.comment(body, this.pending !== undefined);
    this.threads.find(({ id }) => id === threadId)?.comments.push(comment);
    return comment.id;
  });
  setResolved = (threadId: string, resolved: boolean) => this.write('setResolved', () => {
    Object.assign(this.threads.find(({ id }) => id === threadId) ?? {}, { resolved });
  });
  private submitted(id: string, event: ReviewEvent, body: string, commitSha: string): SubmittedReview {
    const state = ({ APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED', COMMENT: 'COMMENTED' } as const)[event];
    const review = { id, state, body, url: `https://github.com/${id}`, commitSha };
    this.reviews.push(review);
    return review;
  }

  getSubmittedReviews = () => (this.offline ? Promise.reject(new GitHubError('offline')) : Promise.resolve(structuredClone(this.reviews)));
  submitPendingReview = (id: string, event: ReviewEvent, body: string) => this.write('submitPendingReview', () => {
    if (this.pending?.id !== id) throw new GitHubError('rejected');
    const { commitSha } = this.pending;
    this.pending = undefined;
    for (const comment of this.threads.flatMap(({ comments }) => comments)) comment.pending = false;
    return this.submitted(id, event, body, commitSha);
  });
  submitNewReview = (_pull: string, commitSha: string, event: ReviewEvent, body: string) => this.write('submitNewReview', () => {
    if (this.pending) throw new GitHubError('rejected');
    return this.submitted(`new${++this.ids}`, event, body, commitSha);
  });
  deletePendingReview = (id: string) => this.write('deletePendingReview', () => {
    if (this.pending?.id !== id) throw new GitHubError('notFound');
    this.pending = undefined;
    this.threads = this.threads.filter(({ comments }) => !comments[0]?.pending);
  });

  get bodies() {
    return this.threads.flatMap(({ comments }) => comments.map(({ body }) => body));
  }
}

describe('Conversation', () => {
  const start = () => {
    const github = new FakeGitHub();
    const pullRequest = { ...pull, title: '', author: 'someone', url: '', headSha, mergeBaseSha: 'a'.repeat(40) };
    return { github, pullRequest, conversation: new Conversation(github, pullRequest) };
  };
  const outgoing = (target: OutgoingComment['target'], body = 'text'): OutgoingComment => ({ target, body });

  it('starts one pending review for two quick drafts', async () => {
    const { github, conversation } = start();
    await Promise.all([conversation.send(outgoing(line, 'one'), true), conversation.send(outgoing(line, 'two'), true)]);
    expect(github.calls).toEqual(['startReview', 'addThread']);
    await conversation.reload();
    expect(conversation.pending).toEqual({ id: 'r', commitSha: headSha, draftCount: 2, body: '' });
  });

  it('reuses a pending review started on the website since the last refresh', async () => {
    const { github, conversation } = start();
    await conversation.reload();
    github.pending = { id: 'site', commitSha: headSha };
    await conversation.send(outgoing(line), true);
    expect(github.calls).toEqual(['addThread']);
  });

  it('learns about a pending review when publishing is refused', async () => {
    const { github, conversation } = start();
    await conversation.reload();
    github.pending = { id: 'site', commitSha: headSha };
    const message = outgoing(line);
    await expect(conversation.send(message, false)).rejects.toMatchObject({ kind: 'rejected' });
    expect(conversation.pending?.id).toBe('site');
    await conversation.send(message, true);
    expect(github.bodies).toEqual(['text']);
  });

  it.each([['line', line, false], ['line', line, true], ['file', file, false], ['file', file, true]] as const)(
    'recognizes a comment on a %s that arrived although its answer was lost', async (_name, target, draft) => {
      const { github, conversation } = start();
      github.failNext = 'after';
      const message = outgoing(target);
      await conversation.send(message, draft).catch(() => conversation.send(message, draft));
      expect(github.bodies).toEqual(['text']);
    });

  it('does not repeat a reply when even the check afterwards failed', async () => {
    const { github, conversation } = start();
    const first = await conversation.send(outgoing(line, 'first'), false);
    await conversation.reload();
    const threadId = conversation.threads.find(({ comments }) => comments[0]?.id === first)?.id ?? '';
    github.failNext = 'after';
    const { getReview } = github;
    github.getReview = () => Promise.reject(new GitHubError('offline'));
    const message = outgoing({ threadId }, 'reply\r\n');
    await expect(conversation.send(message, false)).rejects.toThrow();
    await expect(conversation.send(message, false)).rejects.toThrow(); // Never sent blindly.
    github.getReview = getReview;
    await conversation.send(message, false);
    expect(github.bodies).toEqual(['first', 'reply\r\n']);
  });

  it('keeps an edited text when the earlier one had arrived', async () => {
    const { github, conversation } = start();
    await conversation.reload();
    github.failNext = 'after';
    const { getReview } = github;
    github.getReview = () => Promise.reject(new GitHubError('offline'));
    const message = outgoing(line, 'early');
    await expect(conversation.send(message, false)).rejects.toThrow();
    github.getReview = getReview;
    message.body = 'edited';
    await expect(conversation.send(message, false)).rejects.toThrow(/already received/);
    expect(github.bodies).toEqual(['early']);
    await conversation.send(message, false);
    expect(github.bodies).toEqual(['early', 'edited']);
  });

  it('posts the same words again when that is what the user wants', async () => {
    const { github, conversation } = start();
    await conversation.send(outgoing(line), false);
    await conversation.reload();
    await conversation.send(outgoing(line), false);
    expect(github.bodies).toEqual(['text', 'text']);
  });

  it('does not add a draft that GitHub would place on newer commits', async () => {
    const { github, conversation } = start();
    github.headSha = 'c'.repeat(40);
    await expect(conversation.send(outgoing(file), true)).rejects.toThrow(/new commits/);
    expect(github.pending).toBeUndefined();
    await conversation.send(outgoing(line, 'pinned'), true); // The first draft is positioned on the commit of its review.
    expect(github.pending).toMatchObject({ commitSha: headSha });
    await expect(conversation.send(outgoing(line), true)).rejects.toThrow(/new commits/);
    expect(github.bodies).toEqual(['pinned']);
  });

  it('does not add a draft when the base it is compared with moved', async () => {
    const { github, conversation } = start();
    github.pending = { id: 'site', commitSha: headSha };
    conversation.outdated = true;
    await expect(conversation.send(outgoing(line), true)).rejects.toThrow(/new commits/);
    conversation.outdated = false;
    await conversation.send(outgoing(line), true);
    expect(github.bodies).toEqual(['text']);
  });

  it('recognizes a comment sent before an update by the place it had then', async () => {
    const { github, conversation, pullRequest } = start();
    const { getReview } = github;
    await conversation.reload();
    github.failNext = 'after';
    github.getReview = () => Promise.reject(new GitHubError('offline'));
    const message = outgoing(line);
    await expect(conversation.send(message, false)).rejects.toThrow();
    github.getReview = getReview;
    pullRequest.headSha = github.headSha = 'c'.repeat(40);
    message.target = { path: 'moved.txt', side: 'LEFT', lines: { start: 20, end: 21 } };
    await conversation.send(message, false);
    expect(github.bodies).toEqual(['text']);
  });

  describe('submitting', () => {
    const decide = async (conversation: Conversation, event: ReviewEvent = 'APPROVE', body = 'fine'): Promise<OutgoingReview> => {
      await conversation.reload();
      if (!conversation.current) throw new Error('not loaded');
      return { event, body, basis: conversation.current, reviewedSha: headSha };
    };

    it('submits the pending review started on the website, with its drafts', async () => {
      const { github, conversation } = start();
      github.pending = { id: 'site', commitSha: headSha };
      await conversation.send(outgoing(line), true);
      await conversation.submit(await decide(conversation, 'REQUEST_CHANGES'));
      expect(github.reviews).toMatchObject([{ id: 'site', state: 'CHANGES_REQUESTED', body: 'fine' }]);
      expect(github.pending).toBeUndefined();
    });

    it('submits directly on the commit under review when nothing is pending', async () => {
      const { github, conversation } = start();
      github.headSha = 'c'.repeat(40);
      await conversation.submit(await decide(conversation));
      expect(github.calls).toEqual(['submitNewReview']);
      expect(github.reviews).toMatchObject([{ state: 'APPROVED', commitSha: headSha }]);
    });

    it.each([
      ['new commits', (github: FakeGitHub) => { github.headSha = 'c'.repeat(40); }],
      ['a review started on the website', (github: FakeGitHub) => { github.pending = { id: 'site', commitSha: headSha }; }],
    ])('sends nothing when %s arrived after the decision', async (_name, change) => {
      const { github, conversation } = start();
      const review = await decide(conversation);
      change(github);
      await expect(conversation.submit(review)).rejects.toThrow(/changed on GitHub/);
      expect(github.calls).toEqual([]);
      await conversation.submit(await decide(conversation));
      expect(github.reviews).toHaveLength(1);
    });

    it.each([['pending', true], ['new', false]])('recognizes a %s review that arrived although its answer was lost', async (_name, pending) => {
      const { github, conversation } = start();
      if (pending) await conversation.send(outgoing(line), true);
      const review = await decide(conversation);
      github.failNext = 'after';
      const found = await conversation.submit(review);
      expect(github.reviews).toEqual([found]);
    });

    it.each([['pending', true], ['new', false]])('does not repeat a %s review when even the check afterwards failed', async (_name, pending) => {
      const { github, conversation } = start();
      if (pending) await conversation.send(outgoing(line), true);
      github.reviews.push({ id: 'older', state: 'APPROVED', body: 'fine', url: '', commitSha: headSha });
      const review = await decide(conversation);
      const { submitNewReview, submitPendingReview } = github;
      const goOffline = <T>(result: Promise<T>) => { github.offline = true; return result; };
      github.submitNewReview = (...args) => goOffline(submitNewReview(...args));
      github.submitPendingReview = (...args) => goOffline(submitPendingReview(...args));
      github.failNext = 'after';
      await expect(conversation.submit(review)).rejects.toMatchObject({ kind: 'offline' });
      await expect(conversation.submit(review)).rejects.toMatchObject({ kind: 'offline' });
      github.offline = false;
      const found = await conversation.submit(review);
      expect(found.id).not.toBe('older');
      expect(github.reviews).toHaveLength(2);
    });

    it('sends nothing decided on another version, except to recognize what had arrived', async () => {
      const { github, conversation, pullRequest } = start();
      const [review, other] = [await decide(conversation), await decide(conversation, 'COMMENT')];
      const { submitNewReview } = github;
      github.submitNewReview = (...args) => { const result = submitNewReview(...args); github.offline = true; return result; };
      github.failNext = 'after';
      await expect(conversation.submit(review)).rejects.toThrow();
      github.offline = false;
      pullRequest.headSha = github.headSha = 'c'.repeat(40);
      await expect(conversation.submit(other)).rejects.toThrow(/nothing was done/);
      expect(await conversation.submit(review)).toMatchObject({ state: 'APPROVED', commitSha: headSha });
      expect(github.reviews).toHaveLength(1);
    });

    it('tries again after a failure that did not reach GitHub', async () => {
      const { github, conversation } = start();
      const review = await decide(conversation);
      github.failNext = 'before';
      await expect(conversation.submit(review)).rejects.toMatchObject({ kind: 'offline' });
      await conversation.submit(review);
      expect(github.reviews).toHaveLength(1);
    });

    it('says so when an earlier version had arrived, before sending another one', async () => {
      const { github, conversation } = start();
      const review = await decide(conversation);
      const { getSubmittedReviews } = github;
      let checks = 0;
      github.getSubmittedReviews = () => (checks++ ? Promise.reject(new GitHubError('offline')) : getSubmittedReviews());
      github.failNext = 'after';
      await expect(conversation.submit(review)).rejects.toMatchObject({ kind: 'offline' });
      github.getSubmittedReviews = getSubmittedReviews;
      Object.assign(review, { event: 'REQUEST_CHANGES', body: 'wait' });
      await expect(conversation.submit(review)).rejects.toThrow(/already received/);
      expect(github.reviews).toHaveLength(1);
      await conversation.submit(review);
      expect(github.reviews.map(({ state }) => state)).toEqual(['APPROVED', 'CHANGES_REQUESTED']);
    });

    it('discards only the pending review that was confirmed', async () => {
      const { github, conversation } = start();
      await conversation.send(outgoing(line), true);
      const { basis } = await decide(conversation);
      await conversation.send(outgoing(line, 'later'), true);
      await expect(conversation.discardPending(basis)).rejects.toThrow(/changed on GitHub/);
      expect(github.bodies).toEqual(['text', 'later']);
      github.failNext = 'after';
      await conversation.discardPending((await decide(conversation)).basis);
      expect(github.calls.slice(-2)).toEqual(['deletePendingReview', 'deletePendingReview']);
      expect(github.bodies).toEqual([]);
      expect(conversation.pending).toBeUndefined();
    });
  });
});
