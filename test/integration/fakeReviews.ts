import type { IncomingMessage, ServerResponse } from 'node:http';

interface Input {
  body: string; path?: string; line?: number; side?: string; startLine?: number; subjectType?: string;
  pullRequestReviewThreadId?: string; threadId?: string; commitOID?: string; threads?: Input[];
  pullRequestReviewId?: string; event?: string;
}

/** Keeps review threads the way GitHub does. `/reviews/test/<mode>` decides how it treats the next comment. */
export class FakeReviews {
  private readonly threads: ReturnType<FakeReviews['thread']>[] = [];
  private pending: { id: string; commitSha: string; body?: string } | undefined;
  private readonly submitted: object[] = [];
  private latestSha: string;
  private own = false;
  private mode = '';
  private ids = 0;

  constructor(private headSha: string) {
    this.latestSha = headSha;
    const add = (input: Input, extra: object = {}) => this.threads.push(Object.assign(this.thread(input, 'someone'), extra));
    add({ path: 'src/main.ts', side: 'LEFT', startLine: 2, line: 3, body: 'On the **base** side' });
    add({ path: 'src/main.ts', side: 'RIGHT', line: 40, body: '[run](command:evil) <img src=x>' }, { isOutdated: true, line: null, commit: 'older' });
    add({ path: 'src/gone.ts', side: 'RIGHT', line: 4, body: 'No longer changed' }, { isOutdated: true, line: null, commit: 'older' });
    add({ path: 'src/modern.ts', subjectType: 'FILE', body: 'About the file' });
    add({ path: 'src/after.ts', side: 'LEFT', line: 1, body: 'Done' }, { isResolved: true, resolvedBy: { login: 'someone' } });
  }

  /** The pull request gets another latest commit. Threads keep the one they were written on. */
  push(headSha: string): void {
    this.headSha = this.latestSha = headSha;
  }

  async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = (request.url ?? '').slice('/reviews'.length);
    if (path.startsWith('/test/')) {
      const mode = path.slice('/test/'.length);
      if (mode === 'pending') this.pending = { id: 'site', commitSha: this.headSha };
      else if (mode === 'pendingOlder') this.pending = { id: 'older', commitSha: 'a'.repeat(40), body: 'Written on\nthe website' };
      else if (mode === 'submitted') this.pending = undefined;
      else if (mode === 'pushed') this.latestSha = 'c'.repeat(40);
      else if (mode === 'unpushed') this.latestSha = this.headSha;
      else if (mode === 'own' || mode === 'notOwn') this.own = mode === 'own';
      else this.mode = mode;
      response.end(JSON.stringify({ threads: this.threads, pending: this.pending, submitted: this.submitted }));
      return;
    }
    if (request.method === 'GET') return void response.writeHead(404).end('{}');
    let text = '';
    for await (const chunk of request) text += String(chunk);
    const payload = JSON.parse(text) as { query?: string; variables?: { input: Input } } & Record<string, unknown>;
    const operation = /^(?:query|mutation) (\w+)/.exec(payload.query ?? '')?.[1];
    const reading = operation === 'Review' || operation === 'SubmittedReviews';
    const mode = reading ? '' : this.mode;
    if (!reading) this.mode = '';
    if (mode === 'refuse') return void response.writeHead(502).end();
    const [status, body] = operation ? [200, this.graphql(operation, payload.variables?.input)] : this.publish(payload);
    if (mode === 'lose') return void request.socket.destroy();
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  }

  private thread({ path = '', line = 1, side = 'RIGHT', startLine, subjectType = 'LINE', body }: Input, author = 'me', state = 'SUBMITTED') {
    return {
      id: `thread${++this.ids}`, path, line: line as number | null, side, startLine, originalLine: line, subjectType,
      commit: this.headSha, isOutdated: false, isResolved: false, resolvedBy: null as object | null, comments: [this.comment(body, author, state)],
    };
  }

  private comment(body: string, author: string, state: string) {
    return { id: `comment${++this.ids}`, body, author, state };
  }

  private publish(payload: Record<string, unknown>): [number, object] {
    if (this.pending) return [422, { errors: [{ message: 'user_id can only have one pending review per pull request' }] }];
    if (payload['commit_id'] !== this.headSha) return [422, {}];
    const thread = this.thread({
      ...(payload as unknown as Input), startLine: payload['start_line'] as number | undefined,
      subjectType: payload['subject_type'] === 'file' ? 'FILE' : 'LINE',
    });
    this.threads.push(thread);
    return [201, { node_id: thread.comments[0]?.id }];
  }

  private draft(input: Input) {
    const thread = this.thread(input, 'me', 'PENDING');
    this.threads.push(thread);
    return { comments: { nodes: [{ id: thread.comments[0]?.id }] } };
  }

  private graphql(operation: string, input: Input = { body: '' }): object {
    switch (operation) {
      case 'Review': return { data: this.review() };
      case 'StartReview': {
        if (this.pending) return { data: { addPullRequestReview: null }, errors: [{ type: 'UNPROCESSABLE' }] };
        this.pending = { id: 'review', commitSha: input.commitOID ?? '' };
        const [thread] = (input.threads ?? []).map((draft) => this.draft(draft));
        return { data: { addPullRequestReview: { pullRequestReview: { id: 'review', comments: { nodes: [], ...thread?.comments } } } } };
      }
      case 'AddThread': return { data: { addPullRequestReviewThread: { thread: this.draft(input) } } };
      case 'Reply': {
        const comment = this.comment(input.body, 'me', this.pending ? 'PENDING' : 'SUBMITTED');
        this.threads.find(({ id }) => id === input.pullRequestReviewThreadId)?.comments.push(comment);
        return { data: { addPullRequestReviewThreadReply: { comment } } };
      }
      case 'SubmittedReviews': return { data: { repository: { pullRequest: { reviews: { nodes: this.submitted } } } } };
      case 'SubmitNew': return this.pending
        ? { data: { result: null }, errors: [{ type: 'UNPROCESSABLE' }] } : this.submit(`review${++this.ids}`, input.commitOID ?? '', input);
      case 'SubmitPending': {
        if (this.pending?.id !== input.pullRequestReviewId) return { data: { result: null }, errors: [{ type: 'UNPROCESSABLE' }] };
        for (const comment of this.threads.flatMap(({ comments }) => comments)) comment.state = 'SUBMITTED';
        return this.submit(this.pending?.id ?? '', this.pending?.commitSha ?? '', input);
      }
      case 'DeleteReview': {
        this.pending = undefined;
        for (const thread of this.threads) thread.comments = thread.comments.filter(({ state }) => state !== 'PENDING');
        this.threads.splice(0, Infinity, ...this.threads.filter(({ comments }) => comments.length > 0));
        return { data: {} };
      }
      default: {
        const resolved = operation === 'Resolve';
        const thread = this.threads.find(({ id }) => id === input.threadId);
        if (thread) Object.assign(thread, { isResolved: resolved, resolvedBy: resolved ? { login: 'me' } : null });
        return { data: { result: {} } };
      }
    }
  }

  private submit(id: string, oid: string, { event = '', body }: Input) {
    this.pending = undefined;
    const state = { APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED', COMMENT: 'COMMENTED' }[event];
    const review = { id, state, body, url: `https://github.com/octo/demo/pull/7#${id}`, commit: { oid } };
    this.submitted.push(review);
    return { data: { result: { pullRequestReview: review } } };
  }

  private review() {
    const pageInfo = { hasNextPage: false, endCursor: null };
    const drafts = this.threads.flatMap(({ comments }) => comments).filter(({ state }) => state === 'PENDING');
    return {
      viewer: { login: 'me' },
      repository: {
        pullRequest: {
          id: 'pull', headRefOid: this.latestSha, state: 'OPEN', viewerDidAuthor: this.own,
          reviews: {
            nodes: this.pending
              ? [{ id: this.pending.id, body: this.pending.body ?? '', viewerDidAuthor: true, commit: { oid: this.pending.commitSha }, comments: { totalCount: drafts.length } }]
              : [],
          },
          reviewThreads: {
            pageInfo,
            nodes: this.threads.map(({ side, startLine = null, commit, comments, ...thread }) => ({
              ...thread, diffSide: side, startDiffSide: startLine && side, startLine, originalStartLine: startLine,
              viewerCanReply: true, viewerCanResolve: !thread.isResolved, viewerCanUnresolve: thread.isResolved,
              comments: {
                pageInfo,
                nodes: comments.map(({ author, ...comment }) => ({
                  ...comment, createdAt: '2026-01-01T00:00:00Z', viewerDidAuthor: author === 'me', author: { login: author },
                  originalCommit: { oid: commit },
                })),
              },
            })),
          },
        },
      },
    };
  }
}
