import { cpSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, relative, resolve } from 'node:path';
import { downloadAndUnzipVSCode, runTests } from '@vscode/test-electron';
import { emulateFocus, freePort } from './focus';
import { SessionStore } from '../../src/review/session';
import { createFixture, git, removeFixture } from '../fixtures';
import { createMonorepo, monorepoRequest } from '../monorepo';
import { FakeReviews } from './fakeReviews';

async function main(): Promise<void> {
  const fixture = createFixture();
  const monorepo = createMonorepo();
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
  const server = createServer((request, response) => {
    if (request.url?.startsWith('/reviews/')) {
      void reviews.handle(request, response);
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
    const routes: Record<string, unknown> = {
      '/repos/octo/demo/pulls/7': {
        number: 7, title: 'Modernize', state: 'open', html_url: 'https://github.com/octo/demo/pull/7', user: { login: 'someone' },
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

  const launch = async (stage: string, target: string, userData = 'u', trusted = true, api = '') => {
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
        npm_config_offline: 'true',
        npm_config_cache: join(monorepo.root, 'npm-cache'),
        PR_REVIEWER_TEST: JSON.stringify({
          apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}${api}`,
          fetchUrl: fixture.remote,
        }),
      },
      launchArgs: [target, '--disable-extensions', '--user-data-dir', join(fixture.root, userData), `--remote-debugging-port=${port}`],
    }).finally(stopEmulation);
  };

  try {
    const opened = await Promise.allSettled([launch('open', fixture.clone), launch('list', listClone, 'l')]);
    for (const result of opened) if (result.status === 'rejected') throw result.reason;
    const workspaceFile = readFileSync(resultFile, 'utf8');
    const copyTo = (userData: string) => {
      const copied = join(fixture.root, userData);
      cpSync(join(fixture.root, 'u', 'User', 'globalStorage'), join(copied, 'User', 'globalStorage'), { recursive: true });
      return join(copied, relative(join(fixture.root, 'u'), workspaceFile));
    };
    const dependencies = await new SessionStore(join(fixture.root, 'd', 'User', 'globalStorage', 'andreassisrg.pr-reviewer', 'sessions'))
      .prepare(monorepoRequest(monorepo));
    const results = await Promise.allSettled([
      launch('review', workspaceFile).then(() => launch('navigation', workspaceFile)),
      launch('restricted', copyTo('r'), 'r', false),
      launch('comments', copyTo('c'), 'c', false, '/reviews'),
      launch('dependencies', dependencies.workspaceFile, 'd'),
    ]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  } finally {
    server.close();
    removeFixture(fixture);
    removeFixture(monorepo);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
