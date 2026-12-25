import type { RepositoryId } from './remote';

export interface PullRequest extends RepositoryId {
  number: number;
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

export type PullRequestGroup = 'review' | 'mine' | 'all';
export type PullRequestGroups = Record<PullRequestGroup, PullRequestSummary[]>;

export type GitHubErrorKind = 'unauthorized' | 'sso' | 'rateLimit' | 'forbidden' | 'notFound' | 'server' | 'offline';

const messages: Record<GitHubErrorKind, string> = {
  unauthorized: 'Your GitHub session is no longer valid. Sign in again.',
  sso: 'This organization requires single sign-on. Authorize your GitHub session for it and try again.',
  rateLimit: 'GitHub is limiting requests right now. Wait a few minutes and try again.',
  forbidden: 'Your GitHub account does not have permission to do this.',
  notFound: 'GitHub could not find this. Check that it exists and that your account has access to it.',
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

interface ListedPullResponse {
  number: number;
  title: string;
  draft?: boolean;
  user: { login: string } | null;
  requested_reviewers?: { login: string }[];
  requested_teams?: unknown[];
  base: { repo: { full_name: string } };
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

  private async request<T>(path: string): Promise<{ body: T; hasNext: boolean }> {
    const token = await this.getToken();
    let response: Response;
    try {
      response = await this.fetcher(this.apiUrl + path, {
        signal: AbortSignal.timeout(requestTimeout),
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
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
  return status === 404 ? 'notFound' : 'server';
}
