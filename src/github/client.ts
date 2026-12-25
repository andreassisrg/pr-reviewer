import type { RepositoryId } from './remote';

export interface PullRequest extends RepositoryId {
  number: number;
  title: string;
  author: string;
  url: string;
  headSha: string;
  mergeBaseSha: string;
}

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

  private async get<T>(path: string): Promise<T> {
    const token = await this.getToken();
    let response: Response;
    try {
      response = await this.fetcher(this.apiUrl + path, {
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
    return (await response.json()) as T;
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
