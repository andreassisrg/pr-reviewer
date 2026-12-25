import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { combineChecks, overallState, type Check } from '../../src/github/checks';
import { GitHubClient, GitHubError, type PullRequestDetails } from '../../src/github/client';
import { descriptionPage, httpsUrl, sanitizeHtml } from '../../src/overview/description';
import { buildFileTree, filesInOrder } from '../../src/overview/fileTree';
import { OverviewLoader } from '../../src/overview/loader';
import { parseBinaryPaths, type ChangedFile } from '../../src/review/changedFiles';

const repository = { owner: 'octo', repo: 'demo' };
const sha = 'b'.repeat(40);

function client(routes: Record<string, () => Response>) {
  const seen: { path: string; accept: string | null }[] = [];
  const fetcher = ((input: string, init?: RequestInit) => {
    const path = input.replace('https://api.github.com', '');
    seen.push({ path, accept: new Headers(init?.headers).get('accept') });
    return Promise.resolve(routes[path]?.() ?? new Response('{}', { status: 404 }));
  }) as typeof fetch;
  return { seen, api: new GitHubClient(() => Promise.resolve('gho_secret'), 'https://api.github.com', fetcher) };
}

// Recorded from GitHub, with neutral names and without the fields nobody reads.
const run = (id: number, status: string, conclusion: string | null, name = `run ${id}`) => ({
  id, name, status, conclusion, html_url: `https://github.com/octo/demo/actions/runs/1/job/${id}`,
  details_url: `https://github.com/octo/demo/actions/runs/1/job/${id}`, app: { name: 'GitHub Actions' },
});
const status = (id: number, state: string, extra: object = {}) => ({
  id, context: `status ${id}`, state, description: null, target_url: 'https://ci.example.com/1', ...extra,
});
const pull = {
  title: 'Modernize', state: 'open', draft: false, merged_at: null, user: { login: 'someone' }, body_html: '<p dir="auto">Hello</p>',
  base: { ref: 'main', label: 'octo:main', user: { login: 'octo' } }, head: { ref: 'feature', label: 'octo:feature', user: { login: 'octo' } },
};

describe('GitHubClient.getPullRequestDetails', () => {
  const details = async (extra: object = {}) => {
    const { api, seen } = client({ '/repos/octo/demo/pulls/7': () => Response.json({ ...pull, ...extra }) });
    const result = await api.getPullRequestDetails(repository, 7);
    expect(seen[0]?.accept).toBe('application/vnd.github.full+json');
    return result;
  };

  it('reads the title, author, branches and rendered description', async () => {
    expect(await details()).toEqual({
      title: 'Modernize', author: 'someone', state: 'open', base: 'main', head: 'feature', descriptionHtml: '<p dir="auto">Hello</p>',
    });
  });

  it.each([
    ['draft', { draft: true }],
    ['closed', { state: 'closed', draft: true }],
    ['merged', { state: 'closed', merged_at: '2026-01-01T00:00:00Z' }],
  ])('recognizes a pull request that is %s', async (state, extra) => expect((await details(extra)).state).toBe(state));

  it('names the owner of a fork and copes with deleted accounts and empty descriptions', async () => {
    const fork = { ref: 'feature', label: 'guest:feature', user: { login: 'guest' } };
    expect(await details({ head: fork, user: null, body_html: null })).toMatchObject({ head: 'guest:feature', author: 'ghost', descriptionHtml: '' });
  });
});

describe('GitHubClient.getChecks', () => {
  const commit = `/repos/octo/demo/commits/${sha}`;
  const next = { headers: { link: '<https://api.github.com/x>; rel="next"' } };

  it('combines every page of check runs and statuses, once each', async () => {
    const { api } = client({
      [`${commit}/check-runs?per_page=100&page=1`]: () => Response.json({ total_count: 3, check_runs: [run(1, 'completed', 'success'), run(2, 'completed', 'failure')] }, next),
      [`${commit}/check-runs?per_page=100&page=2`]: () => Response.json({ total_count: 3, check_runs: [run(2, 'completed', 'failure'), run(3, 'in_progress', null)] }),
      [`${commit}/status?per_page=100&page=1`]: () => Response.json({ state: 'pending', statuses: [status(1, 'success')] }, next),
      [`${commit}/status?per_page=100&page=2`]: () => Response.json({ state: 'pending', statuses: [status(2, 'error', { description: 'Build broke', target_url: null })] }),
    });
    expect((await api.getChecks(repository, sha)).map(({ name, state, detail, url }) => [name, state, detail, url])).toEqual([
      ['run 2', 'failure', 'Failure · GitHub Actions', 'https://github.com/octo/demo/actions/runs/1/job/2'],
      ['status 2', 'failure', 'Build broke', undefined],
      ['run 3', 'pending', 'In progress · GitHub Actions', 'https://github.com/octo/demo/actions/runs/1/job/3'],
      ['run 1', 'success', 'Success · GitHub Actions', 'https://github.com/octo/demo/actions/runs/1/job/1'],
      ['status 1', 'success', 'Success', 'https://ci.example.com/1'],
    ]);
  });

  it('has no checks when GitHub reports an empty pending status', async () => {
    const { api } = client({
      [`${commit}/check-runs?per_page=100&page=1`]: () => Response.json({ total_count: 0, check_runs: [] }),
      [`${commit}/status?per_page=100&page=1`]: () => Response.json({ state: 'pending', statuses: [], total_count: 0 }),
    });
    const checks = await api.getChecks(repository, sha);
    expect(checks).toEqual([]);
    expect(overallState(checks)).toBe('none');
  });

  it.each([
    ['queued', null, 'pending'], ['waiting', null, 'pending'], ['completed', 'timed_out', 'failure'], ['completed', 'cancelled', 'failure'],
    ['completed', 'action_required', 'failure'], ['completed', 'skipped', 'neutral'], ['completed', 'neutral', 'neutral'],
    ['completed', 'something_new', 'neutral'],
  ])('reads a run that is %s with conclusion %s as %s', (state, conclusion, expected) => {
    expect(combineChecks([run(1, state, conclusion)], [])[0]?.state).toBe(expected);
  });

  it.each([
    [['success', 'pending', 'failure'], 'failure'], [['success', 'neutral', 'pending'], 'pending'],
    [['neutral', 'success'], 'success'], [['neutral'], 'neutral'],
  ] as const)('sums up %j as %s', (states, expected) => {
    expect(overallState(states.map((state) => ({ state }) as Check))).toBe(expected);
  });
});

describe('text from GitHub', () => {
  it.each([
    ['https://github.com/octo/demo', 'https://github.com/octo/demo'], ['http://github.com', undefined], ['command:evil', undefined],
    ['vscode://some.extension/run', undefined], ['file:///etc/hosts', undefined], ['javascript:alert(1)', undefined],
    ['https://github.com@evil.test/', undefined], ['nonsense', undefined], [undefined, undefined],
  ])('only links to %s when it is https', (url, expected) => {
    expect(httpsUrl(url)?.replace(/\/$/, '')).toBe(expected);
  });

  it('keeps formatting, links, images from GitHub and task lists', () => {
    const src = 'https://camo.githubusercontent.com/abc/def';
    expect(sanitizeHtml(
      `<h2 dir="auto">A &amp; B</h2><a href="https://x.test/?a=1&amp;b=2" onclick="evil()">go</a><img src="${src}" alt="logo" onerror=evil()>` +
      '<input type="checkbox" id="" disabled="" class="task" checked=""> done<input type="checkbox" class="checked-later"> todo',
    )).toBe(
      `<h2>A &amp; B</h2><a href="https://x.test/?a=1&amp;b=2" title="https://x.test/?a=1&amp;b=2">go</a><img src="${src}" alt="logo">` +
      '&#9745;  done&#9744;  todo');
  });

  it.each([
    '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<a href="command:workbench.action.quit">x</a>', '<a href="vscode://x/y">x</a>',
    '<a href=" javascript:alert(1)">x</a>', '<a href="&#106;avascript:alert(1)">x</a>', '<iframe src="https://evil.test"></iframe>',
    '<meta http-equiv="refresh" content="0;url=https://evil.test">', '<p style="position:fixed" class="x">x</p>', '<svg onload=alert(1)>',
    '<img src="https://evil.test/track.png">', '<form action="https://evil.test"><button>x</button></form>', '<<script>script>alert(1)<</script>/script>',
    '<p title="><script>alert(1)</script>">', '<a href="https://x.test/&quot; onclick=&quot;x">x</a>', '<style>*{display:none}</style>',
    "<a href='https://x.test/\" onclick=\"evil()'>x</a>", '<script', '<!-- <script>x</script> -->', '<base href="https://evil.test">',
  ])('neutralizes %s', (html) => {
    const tags = sanitizeHtml(html).match(/<[^>]*>?/g) ?? [];
    for (const tag of tags) expect(tag).toMatch(/^<(?:\/?(?:p|a)|a href="https:\/\/[^"<>]*" title="[^"<>]*")>$/);
  });

  it('builds a page that can run nothing', () => {
    const page = descriptionPage('#7 </title><script>x</script>', '', 'n0nce');
    expect(page).toContain("default-src 'none'");
    expect(page).not.toContain('<script');
    expect(page).toContain('No description provided.');
  });

  it('stays fast with hostile input', () => {
    const started = Date.now();
    for (const piece of ['<a ', '<a x="', '<p a=b ', '<', '<a   ']) sanitizeHtml(piece.repeat(20_000));
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('the tree of changed files', () => {
  const file = (path: string, status: ChangedFile['status'] = 'modified'): ChangedFile => ({ path, status });

  it('puts folders first, joins folders with a single one inside, and orders by name', () => {
    const files = [file('README.md'), file('src/deep/only/b10.ts'), file('src/deep/only/b2.ts'), file('a/x.ts'), file('a/b/y.ts'), file('__proto__/z.ts')];
    const outline = (nodes: ReturnType<typeof buildFileTree>): unknown[] =>
      nodes.map((node) => (node.kind === 'file' ? node.name : [node.name, node.path, outline(node.children)]));
    const tree = buildFileTree(files);
    expect(outline(tree)).toEqual([
      ['__proto__', '__proto__', ['z.ts']],
      ['a', 'a', [['b', 'a/b', ['y.ts']], 'x.ts']],
      ['src/deep/only', 'src/deep/only', ['b2.ts', 'b10.ts']],
      'README.md',
    ]);
    expect(filesInOrder(tree).map(({ path }) => path)).toEqual(
      ['__proto__/z.ts', 'a/b/y.ts', 'a/x.ts', 'src/deep/only/b2.ts', 'src/deep/only/b10.ts', 'README.md']);
  });

  it('finds binary files, including renamed ones', () => {
    const output = '1\t2\tsrc/a.ts\0-\t-\tlogo.png\0-\t-\t\0old.bin\0new.bin\x000\t0\t\0b.ts\0c.ts\0-\t-\ttab\there.bin\0';
    expect([...parseBinaryPaths(output)]).toEqual(['logo.png', 'new.bin', 'tab\there.bin']);
  });
});

describe('OverviewLoader', () => {
  const details = { title: 'Modernize' } as PullRequestDetails;
  const check = (state: Check['state']): Check => ({ id: '1', name: 'build', detail: '', url: undefined, state });
  let checks: () => Promise<Check[]>;
  let loader: OverviewLoader;
  const source = { details: vi.fn(() => Promise.resolve(details)), checks: vi.fn(() => checks()) };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    checks = () => Promise.resolve([check('pending')]);
    loader = new OverviewLoader(source, () => undefined, 30_000);
  });
  afterEach(() => { loader.dispose(); vi.useRealTimers(); });

  it('waits until it is visible, then follows pending checks until they finish', async () => {
    await vi.advanceTimersByTimeAsync(60_000);
    expect(source.checks).not.toHaveBeenCalled();
    loader.setVisible(true);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(source.checks).toHaveBeenCalledTimes(1);
    checks = () => Promise.resolve([check('success')]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(loader.checks?.[0]?.state).toBe('success');
    await vi.advanceTimersByTimeAsync(300_000);
    expect(source.checks).toHaveBeenCalledTimes(2);
    expect(source.details).toHaveBeenCalledTimes(1);
  });

  it('pauses while hidden and catches up when shown again', async () => {
    loader.setVisible(true);
    await vi.advanceTimersByTimeAsync(1000);
    loader.setVisible(false);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(source.checks).toHaveBeenCalledTimes(1);
    loader.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(source.checks).toHaveBeenCalledTimes(2);
  });

  it('keeps what it had when GitHub is unreachable, and keeps trying', async () => {
    loader.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    checks = () => Promise.reject(new GitHubError('offline'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(loader.error).toBeInstanceOf(GitHubError);
    expect(loader.details).toBe(details);
    expect(loader.checks).toEqual([check('pending')]);
    checks = () => Promise.resolve([check('success')]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(loader.error).toBeUndefined();
    expect(loader.checks?.[0]?.state).toBe('success');
  });

  it('stops asking when GitHub limits requests, until the user tries again', async () => {
    loader.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);
    checks = () => Promise.reject(new GitHubError('rateLimit'));
    await vi.advanceTimersByTimeAsync(300_000);
    expect(source.checks).toHaveBeenCalledTimes(2);
    checks = () => Promise.resolve([check('success')]);
    await loader.refresh();
    expect(loader.error).toBeUndefined();
  });
});
