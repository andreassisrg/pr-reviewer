import { describe, expect, it } from 'vitest';
import { GitHubClient, GitHubError } from '../../src/github/client';
import { parseGitHubRemote } from '../../src/github/remote';
import { redact } from '../../src/redact';

describe('parseGitHubRemote', () => {
  it.each([
    'https://github.com/octo/demo.git', 'https://github.com/octo/demo', 'https://user@github.com/octo/demo.git/',
    'git@github.com:octo/demo.git', 'ssh://git@github.com/octo/demo.git', 'ssh://git@ssh.github.com:443/octo/demo.git',
  ])('understands %s', (url) => expect(parseGitHubRemote(url)).toEqual({ owner: 'octo', repo: 'demo' }));

  it.each(['https://gitlab.com/octo/demo.git', 'https://github.com.evil.test/octo/demo', '/some/path', 'git@github.com:octo'])(
    'ignores %s', (url) => expect(parseGitHubRemote(url)).toBeUndefined());
});

const pull = {
  number: 7, title: 'Modernize', html_url: 'https://github.com/octo/demo/pull/7', user: { login: 'someone' }, state: 'open',
  base: { ref: 'release/1', sha: 'a'.repeat(40) }, head: { sha: 'b'.repeat(40) },
};

function client(routes: Record<string, Response | (() => never)>) {
  const seen: { url: string; authorization: string | null }[] = [];
  const fetcher = ((input: string, init?: RequestInit) => {
    const url = input.replace('https://api.github.com', '');
    seen.push({ url, authorization: new Headers(init?.headers).get('authorization') });
    const route = routes[url];
    if (typeof route === 'function') return Promise.reject(new TypeError('fetch failed'));
    return Promise.resolve(route ?? new Response('{}', { status: 404 }));
  }) as typeof fetch;
  return { seen, api: new GitHubClient(() => Promise.resolve('gho_secret'), 'https://api.github.com', fetcher) };
}

describe('GitHubClient.getPullRequest', () => {
  it('compares an open pull request with the current base branch', async () => {
    const { api, seen } = client({
      '/repos/octo/demo/pulls/7': Response.json(pull),
      [`/repos/octo/demo/compare/release%2F1...${pull.head.sha}`]: Response.json({ merge_base_commit: { sha: 'c'.repeat(40) } }),
    });
    expect(await api.getPullRequest({ owner: 'octo', repo: 'demo' }, 7)).toEqual({
      owner: 'octo', repo: 'demo', number: 7, title: 'Modernize', author: 'someone',
      url: pull.html_url, headSha: pull.head.sha, mergeBaseSha: 'c'.repeat(40),
    });
    expect(seen[0]?.authorization).toBe('Bearer gho_secret');
  });

  it('compares a merged pull request with the base it was merged into', async () => {
    const { api } = client({
      '/repos/octo/demo/pulls/7': Response.json({ ...pull, state: 'closed', user: null }),
      [`/repos/octo/demo/compare/${pull.base.sha}...${pull.head.sha}`]: Response.json({ merge_base_commit: { sha: 'd'.repeat(40) } }),
    });
    expect(await api.getPullRequest({ owner: 'octo', repo: 'demo' }, 7)).toMatchObject({ mergeBaseSha: 'd'.repeat(40), author: 'ghost' });
  });

  it.each([
    ['unauthorized', new Response('{}', { status: 401 })],
    ['sso', new Response('{}', { status: 403, headers: { 'x-github-sso': 'required; url=https://github.com/orgs/o/sso' } })],
    ['rateLimit', new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0' } })],
    ['rateLimit', new Response('{}', { status: 429 })],
    ['forbidden', new Response('{}', { status: 403 })],
    ['notFound', new Response('{}', { status: 404 })],
    ['server', new Response('oops', { status: 502 })],
    ['offline', () => { throw new Error(); }],
  ] as const)('reports a %s problem', async (kind, response) => {
    const { api } = client({ '/repos/octo/demo/pulls/7': response });
    const error: unknown = await api.getPullRequest({ owner: 'octo', repo: 'demo' }, 7).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).kind).toBe(kind);
    expect((error as GitHubError).message).not.toContain('gho_secret');
  });
});

describe('redact', () => {
  it('removes credentials from text', () => {
    const basic = Buffer.from('x-access-token:gho_abcdefghijklmnopqrstuvwxyz').toString('base64');
    const text = redact(`gho_abcdefghijklmnopqrstuvwxyz github_pat_11ABC_def https://u:pw@github.com/a AUTHORIZATION: basic ${basic}`);
    expect(text).not.toMatch(/gho_|github_pat_11|:pw@/);
    expect(text).not.toContain(basic);
  });
});
