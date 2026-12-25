import { cpSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, relative, resolve } from 'node:path';
import { runTests } from '@vscode/test-electron';
import { createFixture, git, removeFixture } from '../fixtures';

async function main(): Promise<void> {
  const fixture = createFixture();
  git(fixture.clone, 'remote', 'set-url', 'origin', 'https://github.com/octo/demo.git');
  const server = createServer((request, response) => {
    const routes: Record<string, unknown> = {
      '/repos/octo/demo/pulls/7': {
        number: 7, title: 'Modernize', state: 'open', html_url: 'https://github.com/octo/demo/pull/7', user: { login: 'someone' },
        base: { ref: 'main', sha: fixture.baseSha }, head: { sha: fixture.headSha },
      },
      [`/repos/octo/demo/compare/main...${fixture.headSha}`]: { merge_base_commit: { sha: fixture.baseSha } },
    };
    const body = routes[request.url ?? ''];
    response.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const resultFile = join(fixture.root, 'workspace-file');

  const launch = (stage: string, target: string, userData = 'u', trusted = true) =>
    runTests({
      version: process.env['VSCODE_TEST_VERSION'] ?? 'stable',
      extensionDevelopmentPath: resolve(__dirname, '../../..'),
      extensionTestsPath: join(__dirname, 'index.js'),
      // Without workspace trust, VS Code treats every window as trusted.
      enableWorkspaceTrust: !trusted,
      extensionTestsEnv: {
        PR_REVIEWER_STAGE: stage,
        PR_REVIEWER_RESULT: resultFile,
        PR_REVIEWER_TEST: JSON.stringify({
          apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
          fetchUrl: fixture.remote,
        }),
      },
      launchArgs: [target, '--disable-extensions', '--user-data-dir', join(fixture.root, userData)],
    });

  try {
    await launch('open', fixture.clone);
    const workspaceFile = readFileSync(resultFile, 'utf8');
    const copied = join(fixture.root, 'r');
    cpSync(join(fixture.root, 'u', 'User', 'globalStorage'), join(copied, 'User', 'globalStorage'), { recursive: true });
    const restricted = join(copied, relative(join(fixture.root, 'u'), workspaceFile));
    const results = await Promise.allSettled([
      launch('review', workspaceFile).then(() => launch('navigation', workspaceFile)),
      launch('restricted', restricted, 'r', false),
    ]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  } finally {
    server.close();
    removeFixture(fixture);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
