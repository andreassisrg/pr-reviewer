import { describe, expect, it } from 'vitest';
import { GitHubClient, GitHubError, type PullRequestGroups } from '../../src/github/client';
import { PullRequestLoader } from '../../src/list/loader';

const repository = { owner: 'octo', repo: 'demo' };
const list = '/repos/octo/demo/pulls?state=open&per_page=100';
const search = `/search/issues?q=${encodeURIComponent('repo:octo/demo is:pr is:open review-requested:@me')}&per_page=100`;

function pull(number: number, extra: object = {}) {
  return {
    number, title: `Change ${number}`, user: { login: 'someone' }, draft: false, requested_reviewers: [], requested_teams: [],
    base: { repo: { full_name: 'octo/demo' } }, ...extra,
  };
}

function client(routes: Record<string, () => Response | Promise<Response>>) {
  const seen: string[] = [];
  const all = { '/user': () => Response.json({ login: 'me' }), ...routes };
  const fetcher = ((input: string) => {
    const url = input.replace('https://api.github.com', '');
    seen.push(url);
    return Promise.resolve((all as typeof routes)[url]?.() ?? new Response('{}', { status: 404 }));
  }) as typeof fetch;
  return { seen, api: new GitHubClient(() => Promise.resolve('gho_secret'), 'https://api.github.com', fetcher) };
}

const next = (path: string) => ({ headers: { link: `<https://api.github.com${path}>; rel="next", <https://x>; rel="last"` } });
const numbers = ({ review, mine, all }: PullRequestGroups) =>
  ({ review: review.map((p) => p.number), mine: mine.map((p) => p.number), all: all.map((p) => p.number) });

describe('GitHubClient.listPullRequests', () => {
  it('groups by requested review and author, marking drafts', async () => {
    const { api, seen } = client({
      [`${list}&page=1`]: () => Response.json([
        pull(3, { requested_reviewers: [{ login: 'other' }, { login: 'me' }] }),
        pull(2, { user: { login: 'me' }, draft: true }),
        pull(1, { user: null }),
      ]),
    });
    const groups = await api.listPullRequests(repository);
    expect(numbers(groups)).toEqual({ review: [3], mine: [2], all: [3, 2, 1] });
    expect(groups.mine[0]).toEqual({ number: 2, title: 'Change 2', author: 'me', draft: true });
    expect(groups.all[2]?.author).toBe('ghost');
    expect(seen).not.toContain(`${search}&page=1`);
  });

  it('asks GitHub which reviews requested from a team are mine', async () => {
    const { api } = client({
      [`${list}&page=1`]: () => Response.json([pull(2, { requested_teams: [{ slug: 'a' }] }), pull(1, { requested_teams: [{ slug: 'b' }] })]),
      [`${search}&page=1`]: () => Response.json({ items: [{ number: 1 }] }),
    });
    expect(numbers(await api.listPullRequests(repository)).review).toEqual([1]);
  });

  it('returns empty groups when nothing is open', async () => {
    const { api } = client({ [`${list}&page=1`]: () => Response.json([]) });
    expect(await api.listPullRequests(repository)).toEqual({ review: [], mine: [], all: [] });
  });

  it('follows every page, once per pull request', async () => {
    const page = (from: number) => Array.from({ length: 100 }, (_, index) => pull(from - index));
    const { api } = client({
      [`${list}&page=1`]: () => Response.json(page(250), next(`${list}&page=2`)),
      // One pull request was opened meanwhile, so the last of page 1 moved to page 2.
      [`${list}&page=2`]: () => Response.json(page(151), next(`${list}&page=3`)),
      [`${list}&page=3`]: () => Response.json([pull(51), pull(50, { user: { login: 'me' } })]),
    });
    const groups = await api.listPullRequests(repository);
    expect(groups.all).toHaveLength(201);
    expect(numbers(groups).mine).toEqual([50]);
  });

  it.each([
    ['server', () => new Response('<html>')],
    ['offline', () => new Response(new ReadableStream({ start: (stream) => { stream.error(new TypeError('terminated')); } }))],
  ] as const)('reports a broken body as a %s problem', async (kind, response) => {
    const { api } = client({ [`${list}&page=1`]: response });
    await expect(api.listPullRequests(repository)).rejects.toMatchObject({ name: 'GitHubError', kind });
  });
});

describe('PullRequestLoader', () => {
  const local = { ...repository, clonePath: '/clone' };
  const groups = (title: string): PullRequestGroups => ({ review: [], mine: [], all: [{ number: 1, title, author: 'a', draft: false }] });
  const loader = (...results: (PullRequestGroups | Error | Promise<PullRequestGroups>)[]) =>
    new PullRequestLoader(async () => {
      const result = await results.shift();
      if (!result) throw new Error('unexpected request');
      if (result instanceof Error) throw result;
      return result;
    });

  it('requests a repository once until refreshed', async () => {
    const subject = loader(groups('old'), groups('new'));
    await subject.get(local);
    expect(await subject.get(local)).toEqual({ groups: groups('old') });
    subject.refresh();
    expect(await subject.get(local)).toEqual({ groups: groups('new') });
  });

  it('keeps what was loaded when a refresh fails, and recovers', async () => {
    const offline = new GitHubError('offline');
    const subject = loader(groups('old'), offline, offline, groups('new'));
    await subject.get(local);
    for (let attempt = 0; attempt < 2; attempt++) {
      subject.refresh();
      expect(await subject.get(local)).toEqual({ groups: groups('old'), error: offline });
    }
    subject.refresh();
    expect(await subject.get(local)).toEqual({ groups: groups('new') });
  });

  it('does not let a slow earlier request replace a newer one', async () => {
    let finish: (value: PullRequestGroups) => void = () => {};
    const subject = loader(new Promise((resolve) => { finish = resolve; }), groups('new'));
    const slow = subject.get(local);
    subject.refresh();
    await subject.get(local);
    finish(groups('old'));
    await slow;
    expect(await subject.get(local)).toEqual({ groups: groups('new') });
  });

  it('forgets everything when the account changes', async () => {
    const offline = new GitHubError('offline');
    const subject = loader(groups('private'), offline);
    await subject.get(local);
    subject.clear();
    expect(await subject.get(local)).toEqual({ groups: undefined, error: offline });
  });
});
