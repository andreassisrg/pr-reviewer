import type { IncomingMessage, ServerResponse } from 'node:http';

interface Input {
  body: string; path?: string; line?: number; side?: string; startLine?: number; subjectType?: string;
  pullRequestReviewThreadId?: string; threadId?: string; commitOID?: string; threads?: Input[];
}

/** Keeps review threads the way GitHub does. `/reviews/test/<mode>` decides how it treats the next comment. */
export class FakeReviews {
  private readonly threads: ReturnType<FakeReviews['thread']>[] = [];
  private pending: { id: string; commitSha: string } | undefined;
  private mode = '';
  private ids = 0;

  constructor(private readonly headSha: string) {
    const add = (input: Input, extra: object = {}) => this.threads.push(Object.assign(this.thread(input, 'someone'), extra));
    add({ path: 'src/main.ts', side: 'LEFT', startLine: 2, line: 3, body: 'On the **base** side' });
    add({ path: 'src/main.ts', side: 'RIGHT', line: 40, body: '[run](command:evil) <img src=x>' }, { isOutdated: true, line: null, commit: 'older' });
    add({ path: 'src/gone.ts', side: 'RIGHT', line: 4, body: 'No longer changed' }, { isOutdated: true, line: null, commit: 'older' });
    add({ path: 'src/modern.ts', subjectType: 'FILE', body: 'About the file' });
    add({ path: 'src/after.ts', side: 'LEFT', line: 1, body: 'Done' }, { isResolved: true, resolvedBy: { login: 'someone' } });
  }

  async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = (request.url ?? '').slice('/reviews'.length);
    if (path.startsWith('/test/')) {
      const mode = path.slice('/test/'.length);
      if (mode === 'pending') this.pending = { id: 'site', commitSha: this.headSha };
      else if (mode === 'submitted') this.pending = undefined;
      else this.mode = mode;
      response.end(JSON.stringify({ threads: this.threads, pending: this.pending }));
      return;
    }
    let text = '';
    for await (const chunk of request) text += String(chunk);
    const payload = JSON.parse(text) as { query?: string; variables?: { input: Input } } & Record<string, unknown>;
    const operation = /^(?:query|mutation) (\w+)/.exec(payload.query ?? '')?.[1];
    const mode = operation === 'Review' ? '' : this.mode;
    if (operation !== 'Review') this.mode = '';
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
      default: {
        const resolved = operation === 'Resolve';
        const thread = this.threads.find(({ id }) => id === input.threadId);
        if (thread) Object.assign(thread, { isResolved: resolved, resolvedBy: resolved ? { login: 'me' } : null });
        return { data: { result: {} } };
      }
    }
  }

  private review() {
    const pageInfo = { hasNextPage: false, endCursor: null };
    const drafts = this.threads.flatMap(({ comments }) => comments).filter(({ state }) => state === 'PENDING');
    return {
      viewer: { login: 'me' },
      repository: {
        pullRequest: {
          id: 'pull', headRefOid: this.headSha,
          reviews: {
            nodes: this.pending
              ? [{ id: this.pending.id, viewerDidAuthor: true, commit: { oid: this.pending.commitSha }, comments: { totalCount: drafts.length } }]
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
