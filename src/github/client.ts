import { combineChecks, type Check, type CheckRunResponse, type StatusResponse } from './checks';
import type { RepositoryId } from './remote';
import {
  addThreadMutation, commentsQuery, replyMutation, resolveMutation, reviewQuery, startReviewMutation, threadPosition, toReviewState,
  toReviewThread, unresolveMutation, type CommentNode, type NewThread, type Page, type ReviewResponse, type ReviewState, type ReviewThread,
  deleteReviewMutation, submitNewMutation, submitPendingMutation, submittedReviewsQuery, toSubmittedReview,
  type ReviewEvent, type SubmittedNode, type SubmittedReview,
} from './reviews';

export interface PullRequestId extends RepositoryId {
  number: number;
}

export interface PullRequest extends PullRequestId {
  title: string;
  author: string;
  url: string;
  headSha: string;
  mergeBaseSha: string;
}

export interface PullRequestSummary {
  number: number;
  title: string;
  author: string;
  draft: boolean;
}

export type PullRequestState = 'open' | 'draft' | 'closed' | 'merged';

export interface PullRequestDetails {
  title: string;
  author: string;
  state: PullRequestState;
  /** Branch names, prefixed with the owner when the pull request comes from a fork. */
  base: string;
  head: string;
  /** Rendered by GitHub. Untrusted. */
  descriptionHtml: string;
}

export type PullRequestGroup = 'review' | 'mine' | 'all';
export type PullRequestGroups = Record<PullRequestGroup, PullRequestSummary[]>;

export type GitHubErrorKind = 'unauthorized' | 'sso' | 'rateLimit' | 'forbidden' | 'notFound' | 'rejected' | 'server' | 'offline';

const messages: Record<GitHubErrorKind, string> = {
  unauthorized: 'Your GitHub session is no longer valid. Sign in again.',
  sso: 'This organization requires single sign-on. Authorize your GitHub session for it and try again.',
  rateLimit: 'GitHub is limiting requests right now. Wait a few minutes and try again.',
  forbidden: 'Your GitHub account does not have permission to do this.',
  notFound: 'GitHub could not find this. Check that it exists and that your account has access to it.',
  rejected: 'GitHub did not accept this request.',
  server: 'GitHub returned an unexpected response. Try again in a moment.',
  offline: 'Could not reach GitHub. Check your connection and try again.',
};

export class GitHubError extends Error {
  constructor(readonly kind: GitHubErrorKind, readonly status?: number) {
    super(messages[kind]);
    this.name = 'GitHubError';
  }
}

interface PullResponse {
  number: number;
  title: string;
  html_url: string;
  state: string;
  user: { login: string } | null;
  base: { ref: string; sha: string };
  head: { sha: string };
}

interface PullDetailsResponse {
  title: string;
  state: string;
  draft?: boolean;
  merged_at: string | null;
  user: { login: string } | null;
  body_html?: string | null;
  base: { ref: string; user: { login: string } | null };
  head: { ref: string; label: string; user: { login: string } | null };
}

interface ListedPullResponse {
  number: number;
  title: string;
  draft?: boolean;
  user: { login: string } | null;
  requested_reviewers?: { login: string }[];
  requested_teams?: unknown[];
  base: { repo: { full_name: string } };
}

interface GraphQLError {
  type?: string;
  extensions?: { code?: string; saml_failure?: boolean };
}

const requestTimeout = 30_000;

export class GitHubClient {
  constructor(
    private readonly getToken: () => Promise<string>,
    private readonly apiUrl = 'https://api.github.com',
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async getPullRequest({ owner, repo }: RepositoryId, number: number): Promise<PullRequest> {
    const root = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const pull = await this.get<PullResponse>(`${root}/pulls/${number}`);
    // Once merged, the base branch contains the head, so only the recorded base still yields the original diff.
    const base = pull.state === 'open' ? pull.base.ref : pull.base.sha;
    const comparison = await this.get<{ merge_base_commit: { sha: string } }>(
      `${root}/compare/${encodeURIComponent(base)}...${pull.head.sha}`,
    );
    return {
      owner,
      repo,
      number: pull.number,
      title: pull.title,
      author: pull.user?.login ?? 'ghost',
      url: pull.html_url,
      headSha: pull.head.sha,
      mergeBaseSha: comparison.merge_base_commit.sha,
    };
  }

  async listPullRequests({ owner, repo }: RepositoryId): Promise<PullRequestGroups> {
    const [me, listed] = await Promise.all([
      this.get<{ login: string }>('/user'),
      this.getPages<ListedPullResponse[]>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=open&per_page=100`),
    ]);
    // Pull requests opened while paging push others onto the next page, where they repeat.
    const pulls = [...new Map(listed.flat().map((pull) => [pull.number, pull])).values()];
    const requested = new Set(
      pulls.filter((pull) => pull.requested_reviewers?.some(({ login }) => login === me.login)).map(({ number }) => number),
    );
    // Only GitHub knows which teams, and parent teams, include this account.
    const viaTeam = pulls.find((pull) => pull.requested_teams?.length);
    if (viaTeam) {
      const query = `repo:${viaTeam.base.repo.full_name} is:pr is:open review-requested:@me`;
      const pages = await this.getPages<{ items: { number: number }[] }>(`/search/issues?q=${encodeURIComponent(query)}&per_page=100`);
      for (const { number } of pages.flatMap(({ items }) => items)) requested.add(number);
    }
    const all = pulls.map(({ number, title, user, draft }) => ({ number, title, author: user?.login ?? 'ghost', draft: draft ?? false }));
    return {
      review: all.filter(({ number }) => requested.has(number)),
      mine: all.filter(({ author }) => author === me.login),
      all,
    };
  }

  async getReviewState(pull: PullRequestId): Promise<ReviewState> {
    return toReviewState(await this.reviewPage(pull, false));
  }

  async getReview(pull: PullRequestId): Promise<{ state: ReviewState; threads: ReviewThread[] }> {
    const threads: ReviewThread[] = [];
    for (let after: string | null = null; ; ) {
      const page: ReviewResponse = await this.reviewPage(pull, true, after);
      const listed = page.repository.pullRequest.reviewThreads;
      for (const node of listed?.nodes ?? []) {
        threads.push(toReviewThread(node, [...node.comments.nodes, ...(await this.remainingComments(node.id, node.comments))]));
      }
      if (!listed?.pageInfo.hasNextPage) return { state: toReviewState(page), threads };
      after = listed.pageInfo.endCursor;
    }
  }

  /** Publishes a comment on a commit right away. GitHub refuses this while the account has a pending review. */
  async addComment({ owner, repo, number }: PullRequestId, commitSha: string, thread: NewThread, body: string): Promise<string> {
    const position = threadPosition(thread);
    const { body: created } = await this.request<{ node_id: string }>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}/comments`,
      {
        body, commit_id: commitSha, path: thread.path,
        ...(position
          ? { side: position.side, line: position.line, ...(position.start && { start_line: position.start, start_side: position.side }) }
          : { subject_type: 'file' }),
      },
    );
    return created.node_id;
  }

  /**
   * Creates a pending review on a commit, optionally with its first comment, positioned on that same commit.
   * File comments cannot be created this way.
   */
  async startReview(pullRequestId: string, commitSha: string, thread?: NewThread, body?: string): Promise<{ id: string; commentId?: string }> {
    const position = thread && threadPosition(thread);
    const threads = position && [{ path: thread.path, body, ...graphqlPosition(position) }];
    const { addPullRequestReview: added } = await this.graphql<{
      addPullRequestReview: { pullRequestReview: { id: string; comments: { nodes: { id: string }[] } } | null } | null;
    }>(startReviewMutation, { input: { pullRequestId, commitOID: commitSha, threads } });
    if (!added?.pullRequestReview) throw new GitHubError('rejected');
    return { id: added.pullRequestReview.id, commentId: added.pullRequestReview.comments.nodes[0]?.id };
  }

  /** Adds a thread to a pending review. GitHub positions it on the latest commit, whatever commit the review is on. */
  async addThread(reviewId: string, thread: NewThread, body: string): Promise<string> {
    const position = threadPosition(thread);
    const input = { pullRequestReviewId: reviewId, path: thread.path, body, ...(position ? graphqlPosition(position) : { subjectType: 'FILE' }) };
    const { addPullRequestReviewThread: added } = await this.graphql<{
      addPullRequestReviewThread: { thread: { comments: { nodes: { id: string }[] } } | null } | null;
    }>(addThreadMutation, { input });
    // GitHub answers a position it does not accept with an empty result instead of an error.
    const id = added?.thread?.comments.nodes[0]?.id;
    if (!id) throw new GitHubError('rejected');
    return id;
  }

  /** Without a review the reply is published, unless the account has a pending review, which then receives it. */
  async reply(threadId: string, body: string, reviewId?: string): Promise<string> {
    const { addPullRequestReviewThreadReply: added } = await this.graphql<{
      addPullRequestReviewThreadReply: { comment: { id: string } | null } | null;
    }>(replyMutation, { input: { pullRequestReviewThreadId: threadId, pullRequestReviewId: reviewId, body } });
    if (!added?.comment) throw new GitHubError('rejected');
    return added.comment.id;
  }

  async setResolved(threadId: string, resolved: boolean): Promise<void> {
    await this.graphql(resolved ? resolveMutation : unresolveMutation, { input: { threadId } });
  }

  /** The latest reviews an account submitted, oldest first. */
  async getSubmittedReviews({ owner, repo, number }: PullRequestId, author: string): Promise<SubmittedReview[]> {
    const { repository } = await this.graphql<{ repository: { pullRequest: { reviews: { nodes: SubmittedNode[] } } } }>(
      submittedReviewsQuery, { owner, repo, number, author },
    );
    return repository.pullRequest.reviews.nodes.map(toSubmittedReview);
  }

  /** Submits a pending review with its drafts. It stays on the commit it was started on. */
  submitPendingReview(reviewId: string, event: ReviewEvent, body: string): Promise<SubmittedReview> {
    return this.submit(submitPendingMutation, { pullRequestReviewId: reviewId, event, body });
  }

  /** Submits a review without drafts. GitHub refuses this while the account has a pending review. */
  submitNewReview(pullRequestId: string, commitSha: string, event: ReviewEvent, body: string): Promise<SubmittedReview> {
    return this.submit(submitNewMutation, { pullRequestId, commitOID: commitSha, event, body });
  }

  /** Deletes a pending review and its drafts. GitHub refuses this for a submitted one. */
  async deletePendingReview(reviewId: string): Promise<void> {
    await this.graphql(deleteReviewMutation, { input: { pullRequestReviewId: reviewId } });
  }

  private async submit(mutation: string, input: object): Promise<SubmittedReview> {
    const { result } = await this.graphql<{ result: { pullRequestReview: SubmittedNode | null } | null }>(mutation, { input });
    if (!result?.pullRequestReview) throw new GitHubError('rejected');
    return toSubmittedReview(result.pullRequestReview);
  }

  private reviewPage({ owner, repo, number }: PullRequestId, threads: boolean, after?: string | null): Promise<ReviewResponse> {
    return this.graphql<ReviewResponse>(reviewQuery, { owner, repo, number, threads, after });
  }

  private async remainingComments(thread: string, { pageInfo }: Page<CommentNode>): Promise<CommentNode[]> {
    const comments: CommentNode[] = [];
    while (pageInfo.hasNextPage) {
      const { node } = await this.graphql<{ node: { comments: Page<CommentNode> } | null }>(commentsQuery, { thread, after: pageInfo.endCursor });
      if (!node) break; // Deleted meanwhile.
      comments.push(...node.comments.nodes);
      pageInfo = node.comments.pageInfo;
    }
    return comments;
  }

  private async graphql<T>(query: string, variables: object): Promise<T> {
    const { body } = await this.request<{ data?: T | null; errors?: GraphQLError[] }>('/graphql', { query, variables });
    const [error] = body.errors ?? [];
    if (error) throw new GitHubError(graphqlErrorKind(error));
    if (!body.data) throw new GitHubError('server');
    return body.data;
  }

  async getPullRequestDetails({ owner, repo }: RepositoryId, number: number): Promise<PullRequestDetails> {
    const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}`;
    const { title, user, state, draft, merged_at, body_html, base, head } =
      (await this.request<PullDetailsResponse>(path, undefined, 'application/vnd.github.full+json')).body;
    return {
      title,
      author: user?.login ?? 'ghost',
      state: merged_at ? 'merged' : state !== 'open' ? 'closed' : draft ? 'draft' : 'open',
      base: base.ref,
      head: head.user?.login === base.user?.login ? head.ref : head.label,
      descriptionHtml: body_html ?? '',
    };
  }

  /** What GitHub Actions, other apps and older integrations reported for a commit. */
  async getChecks({ owner, repo }: RepositoryId, sha: string): Promise<Check[]> {
    const commit = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(sha)}`;
    const [runs, statuses] = await Promise.all([
      this.getPages<{ check_runs: CheckRunResponse[] }>(`${commit}/check-runs?per_page=100`),
      this.getPages<{ statuses: StatusResponse[] }>(`${commit}/status?per_page=100`),
    ]);
    return combineChecks(runs.flatMap((page) => page.check_runs), statuses.flatMap((page) => page.statuses));
  }

  private async getPages<T>(path: string): Promise<T[]> {
    const pages: T[] = [];
    for (let more = true; more; ) {
      const { body, hasNext } = await this.request<T>(`${path}&page=${pages.length + 1}`);
      pages.push(body);
      more = hasNext;
    }
    return pages;
  }

  private async get<T>(path: string): Promise<T> {
    return (await this.request<T>(path)).body;
  }

  private async request<T>(path: string, payload?: object, accept = 'application/vnd.github+json'): Promise<{ body: T; hasNext: boolean }> {
    const token = await this.getToken();
    let response: Response;
    try {
      response = await this.fetcher(this.apiUrl + path, {
        signal: AbortSignal.timeout(requestTimeout),
        method: payload ? 'POST' : 'GET',
        body: payload && JSON.stringify(payload),
        headers: {
          Accept: accept,
          Authorization: `Bearer ${token}`,
          ...(payload && { 'Content-Type': 'application/json' }),
          'User-Agent': 'vscode-pr-reviewer',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      });
    } catch {
      throw new GitHubError('offline');
    }
    if (!response.ok) throw new GitHubError(errorKind(response), response.status);
    try {
      return { body: (await response.json()) as T, hasNext: /rel="next"/.test(response.headers.get('link') ?? '') };
    } catch (error) {
      throw new GitHubError(error instanceof SyntaxError ? 'server' : 'offline');
    }
  }
}

function errorKind({ status, headers }: Response): GitHubErrorKind {
  if (status === 401) return 'unauthorized';
  if (status === 429) return 'rateLimit';
  if (status === 403) {
    if (headers.get('x-github-sso')) return 'sso';
    const limited = headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after');
    return limited ? 'rateLimit' : 'forbidden';
  }
  if (status === 422) return 'rejected';
  return status === 404 ? 'notFound' : 'server';
}

/** GraphQL reports most problems inside a successful response. */
function graphqlErrorKind({ type, extensions }: GraphQLError): GitHubErrorKind {
  if (extensions?.saml_failure) return 'sso';
  switch (type ?? extensions?.code) {
    case 'RATE_LIMITED': case 'RATE_LIMIT': return 'rateLimit';
    case 'FORBIDDEN': case 'INSUFFICIENT_SCOPES': return 'forbidden';
    case 'NOT_FOUND': return 'notFound';
    case 'UNPROCESSABLE': case 'VALIDATION': return 'rejected';
    default: return 'server';
  }
}

function graphqlPosition({ side, line, start }: { side: string; line: number; start?: number }) {
  return { side, line, ...(start && { startLine: start, startSide: side }) };
}
