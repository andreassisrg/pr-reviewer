import { cpSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { availableParallelism } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { downloadAndUnzipVSCode, runTests } from '@vscode/test-electron';
import { emulateFocus, freePort } from './focus';
import { SessionStore } from '../../src/review/session';
import { createFixture, forcePush, git, push, removeFixture } from '../fixtures';
import { createGallery, galleryRequest } from '../gallery';
import { createMonorepo, monorepoRequest } from '../monorepo';
import { FakeReviews } from './fakeReviews';

/** What GitHub answers about the pull request of the overview suite. */
function galleryRoutes(sha: string, finished: boolean): Record<string, unknown> {
  const link = 'https://github.com/octo/gallery/actions/runs/1/job/';
  const run = (id: number, name: string, status: string, conclusion: string | null) =>
    ({ id, name, status, conclusion, html_url: link + id, details_url: link + id, app: { name: 'GitHub Actions' } });
  return {
    '/repos/octo/gallery/pulls/9': {
      number: 9, title: 'Redraw **[the](command:evil)** gallery', state: 'open', draft: true, merged_at: null, user: { login: 'guest' },
      body_html: '<h2 dir="auto">Why</h2><p>See <a href="https://example.com/">the plan</a>, <code>src/app</code> and <a href="command:evil">this</a>.</p>' +
        '<ul><li><input type="checkbox" checked="" disabled=""> Images</li><li><input type="checkbox" disabled=""> Texts</li></ul><script>evil()</script>',
      base: { ref: 'main', label: 'octo:main', user: { login: 'octo' } }, head: { ref: 'redraw', label: 'guest:redraw', user: { login: 'guest' } },
    },
    [`/repos/octo/gallery/commits/${sha}/check-runs?per_page=100&page=1`]: {
      check_runs: [
        run(1, 'lint', 'completed', 'success'), run(2, 'test', 'completed', 'failure'), run(4, 'docs', 'completed', 'skipped'),
        finished ? run(3, 'build', 'completed', 'success') : run(3, 'build', 'in_progress', null),
      ],
    },
    [`/repos/octo/gallery/commits/${sha}/status?per_page=100&page=1`]: {
      statuses: [{ id: 5, context: 'legacy-ci', state: 'success', description: 'All good', target_url: 'command:evil' }],
    },
  };
}

/** Runs at most `size` tasks at once. Windows that starve each other fail tests for no reason of their own. */
function limiter(size: number): <T>(task: () => Promise<T>) => Promise<T> {
  let free = size;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (free > 0) free--;
    else await new Promise<void>((start) => waiting.push(start));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}

async function main(): Promise<void> {
  const fixture = createFixture();
  const monorepo = createMonorepo();
  const gallery = createGallery();
  git(fixture.clone, 'remote', 'set-url', 'origin', 'https://github.com/octo/demo.git');
  const listClone = join(fixture.root, 'list');
  cpSync(fixture.clone, listClone, { recursive: true });
  const listed = (number: number, title: string, login: string, extra: object = {}) =>
    ({ number, title, user: { login }, draft: false, requested_reviewers: [], base: { repo: { full_name: 'octo/demo' } }, ...extra });
  // The list suite picks the next answers with a request to /test/<mode>.
  let mode = 'ok';
  const failures: Record<string, [number, Record<string, string>]> = {
    unauthorized: [401, {}], sso: [403, { 'x-github-sso': 'required' }], rateLimit: [429, {}],
    forbidden: [403, {}], notFound: [404, {}], server: [502, {}],
  };
  const reviews = new FakeReviews(fixture.headSha);
  const submitReviews = new FakeReviews(fixture.headSha);
  // The update suite has a pull request of its own, which /updates/test/<push> moves on.
  const versions: Record<string, { headSha: string; baseSha: string }> = { opened: fixture, push: push(fixture), forcePush: forcePush(fixture) };
  let version = versions['opened'] ?? fixture;
  const updateReviews = new FakeReviews(fixture.headSha);
  const server = createServer((request, response) => {
    if (request.url?.startsWith('/updates/')) {
      const path = request.url.slice('/updates'.length);
      const next = versions[path.slice('/test/'.length)];
      if (path.startsWith('/test/') && next) {
        version = next;
        updateReviews.push(next.headSha);
        response.end('{}');
      } else if (path === '/repos/octo/demo/pulls/7') {
        response.end(JSON.stringify({
          number: 7, title: 'Modernize', state: 'open', html_url: 'https://github.com/octo/demo/pull/7', user: { login: 'someone' },
          base: { ref: 'main', sha: version.baseSha }, head: { sha: version.headSha },
        }));
      } else if (path === `/repos/octo/demo/compare/main...${version.headSha}`) {
        response.end(JSON.stringify({ merge_base_commit: { sha: version.baseSha } }));
      } else if (path.startsWith('/repos/')) {
        response.writeHead(404).end('{}');
      } else {
        request.url = `/reviews${path}`;
        void updateReviews.handle(request, response);
      }
      return;
    }
    if (request.url?.startsWith('/reviews/')) {
      void reviews.handle(request, response);
      return;
    }
    if (request.url?.startsWith('/submit/')) {
      request.url = request.url.replace('/submit', '/reviews');
      void submitReviews.handle(request, response);
      return;
    }
    if (request.url?.startsWith('/test/')) {
      mode = request.url.slice('/test/'.length);
      response.end();
      return;
    }
    if (request.url === '/repos/octo/demo/pulls?state=open&per_page=100&page=1' && mode !== 'ok') {
      const failure = failures[mode];
      if (failure) response.writeHead(...failure).end('{}');
      else request.socket.destroy();
      return;
    }
    if (mode === 'overview-offline' && request.url?.startsWith('/repos/octo/gallery/')) {
      request.socket.destroy();
      return;
    }
    const routes: Record<string, unknown> = {
      ...galleryRoutes(gallery.headSha, mode === 'overview-finished'),
      '/repos/octo/demo/pulls/7': {
        number: 7, title: 'Modernize', state: mode === 'closed' ? 'closed' : 'open', html_url: 'https://github.com/octo/demo/pull/7', user: { login: 'someone' },
        base: { ref: 'main', sha: fixture.baseSha }, head: { sha: fixture.headSha },
      },
      [`/repos/octo/demo/compare/main...${fixture.headSha}`]: { merge_base_commit: { sha: fixture.baseSha } },
      '/user': { login: 'me' },
      '/repos/octo/demo/pulls?state=open&per_page=100&page=1': [
        listed(9, '**[bold](command:evil)** $(bug)\u202e', 'me', { draft: true }),
        listed(7, 'Modernize', 'someone', { requested_reviewers: [{ login: 'me' }] }),
      ],
      '/repos/octo/other/pulls?state=open&per_page=100&page=1': [],
    };
    const body = routes[request.url ?? ''];
    response.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const resultFile = join(fixture.root, 'workspace-file');

  // Downloaded once up front: parallel launches would extract over each other.
  const vscodeExecutablePath = await downloadAndUnzipVSCode(process.env['VSCODE_TEST_VERSION'] ?? 'stable');

  const inTurn = limiter(Math.max(2, Math.floor(availableParallelism() / 2)));
  const launch = (stage: string, target: string, userData = 'u', trusted = true, api = '', trust = true) => inTurn(async () => {
    const port = await freePort();
    const stopEmulation = emulateFocus(port);
    await runTests({
      vscodeExecutablePath,
      extensionDevelopmentPath: resolve(__dirname, '../../..'),
      extensionTestsPath: join(__dirname, 'index.js'),
      // Without workspace trust, VS Code treats every window as trusted.
      enableWorkspaceTrust: !trusted,
      extensionTestsEnv: {
        PR_REVIEWER_STAGE: stage,
        PR_REVIEWER_RESULT: resultFile,
        PR_REVIEWER_DEBUG_PORT: String(port),
        npm_config_offline: 'true',
        npm_config_cache: join(monorepo.root, 'npm-cache'),
        PR_REVIEWER_TEST: JSON.stringify({
          apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}${api}`,
          fetchUrl: fixture.remote,
          trust,
        }),
      },
      launchArgs: [target, '--disable-extensions', '--user-data-dir', join(fixture.root, userData), `--remote-debugging-port=${port}`],
    }).finally(stopEmulation);
  });

  try {
    const opened = await Promise.allSettled([launch('open', fixture.clone), launch('list', listClone, 'l')]);
    for (const result of opened) if (result.status === 'rejected') throw result.reason;
    const workspaceFile = readFileSync(resultFile, 'utf8');
    await launch('inherited', workspaceFile, 'u', true, '', false);
    // The copies share one repository, so its files are checked out before.
    const sessions = new SessionStore(join(fixture.root, 'u', 'User', 'globalStorage', 'andreassisrg.pr-reviewer', 'sessions'));
    const entered = await sessions.enter((await sessions.fromWorkspaceFile(workspaceFile))!);
    await entered?.lease.release();
    const copyTo = (userData: string) => {
      const copied = join(fixture.root, userData);
      cpSync(join(fixture.root, 'u', 'User', 'globalStorage'), join(copied, 'User', 'globalStorage'), { recursive: true });
      return join(copied, relative(join(fixture.root, 'u'), workspaceFile));
    };
    const dependencies = await new SessionStore(join(fixture.root, 'd', 'User', 'globalStorage', 'andreassisrg.pr-reviewer', 'sessions'))
      .prepare(monorepoRequest(monorepo));
    const overview = await new SessionStore(join(fixture.root, 'o', 'User', 'globalStorage', 'andreassisrg.pr-reviewer', 'sessions'))
      .prepare(galleryRequest(gallery));
    const updated = join(fixture.root, 'p', 'User', 'globalStorage', 'andreassisrg.pr-reviewer', 'sessions');
    const { headSha, baseSha } = fixture;
    const update = await new SessionStore(updated).prepare({
      clonePath: fixture.clone, fetchUrl: fixture.remote,
      pullRequest: {
        owner: 'octo', repo: 'demo', number: 7, title: 'Modernize', author: 'someone', url: 'https://github.com/octo/demo/pull/7',
        headSha, mergeBaseSha: baseSha,
      },
    });
    const results = await Promise.allSettled([
      launch('update', update.workspaceFile, 'p', true, '/updates').then(async () => {
        // The suite ends by finishing the review, whose window then closed. Windows keeps the files of a window
        // that is closing in use, so there the next window completes the removal.
        for (let attempt = 0; process.platform === 'win32' && attempt < 20 && readdirSync(updated).length > 0; attempt++) {
          await new SessionStore(updated).sweep();
          await delay(500);
        }
        const left = readdirSync(updated);
        if (left.length > 0) throw new Error(`Finishing the review left ${left.join(', ')}`);
      }),
      launch('review', workspaceFile).then(() => launch('navigation', workspaceFile)),
      launch('restricted', copyTo('r'), 'r', false),
      launch('comments', copyTo('c'), 'c', false, '/reviews'),
      launch('overview', overview.workspaceFile, 'o', false),
      launch('submit', copyTo('s'), 's', false, '/submit'),
      launch('dependencies', dependencies.workspaceFile, 'd'),
    ]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  } finally {
    server.close();
    removeFixture(fixture);
    removeFixture(monorepo);
    removeFixture(gallery);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
