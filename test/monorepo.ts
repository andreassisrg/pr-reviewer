import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { SessionRequest } from '../src/review/session';
import { git, write, type Fixture } from './fixtures';

/** Links a folder like package managers do, without needing special permission on Windows. */
export function linkFolder(target: string, path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path, 'junction');
}

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
const manifest = (name: string, extra: object = {}) => json({ name, version: '1.0.0', main: 'index.js', types: 'index.ts', ...extra });
const greet = (version: string, line: number) => `${'// filler\n'.repeat(line)}export const greet = () => '${version}';\n`;
/** An npm lockfile whose only package is a local folder, so installing it needs no network. */
const toolsLock = (name: string) => json({
  name: 'tools', version: '1.0.0', lockfileVersion: 3, requires: true,
  packages: {
    '': { name: 'tools', version: '1.0.0', dependencies: { [name]: `file:${name}` } },
    [name]: { version: '1.0.0' },
    [`node_modules/${name}`]: { resolved: name, link: true },
  },
});

/** The line that declares `greet` in each version of the package. */
export const greetLine = { base: 10, head: 20, clone: 30 };

/**
 * A monorepo whose package `@acme/greet` differs between the clone, the base and the pull request.
 * The root lockfile is the same everywhere; the one in `tools` changes in the pull request.
 */
export function createMonorepo(): Fixture {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'prr-mono-')));
  const remote = join(root, 'remote');
  const clone = join(root, 'clone');
  mkdirSync(remote);
  git(remote, 'init', '-q', '-b', 'main');
  git(remote, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  git(remote, 'config', 'core.autocrlf', 'false');
  write(remote, {
    '.gitignore': 'node_modules\n',
    'package.json': json({ name: 'mono', private: true, workspaces: ['packages/*'] }),
    'package-lock.json': json({ name: 'mono', lockfileVersion: 3, packages: {} }),
    'tsconfig.json': json({ compilerOptions: { strict: true, module: 'nodenext', target: 'es2022' }, include: ['packages'] }),
    'packages/greet/package.json': manifest('@acme/greet'),
    'packages/greet/index.ts': greet('base', greetLine.base),
    'packages/app/package.json': manifest('@acme/app'),
    'packages/app/main.ts': "import { greet } from '@acme/greet';\nimport { left } from 'left';\nimport { deep } from 'deep';\nexport const all = [greet(), left, deep];\n",
    'tools/package.json': json({ name: 'tools', version: '1.0.0', dependencies: { one: 'file:one' } }),
    'tools/package-lock.json': toolsLock('one'),
    'tools/one/package.json': manifest('one'),
    'tools/two/package.json': manifest('two'),
  });
  git(remote, 'add', '-A');
  git(remote, 'commit', '-qm', 'base');
  const baseSha = git(remote, 'rev-parse', 'HEAD');
  git(remote, 'checkout', '-qb', 'feature');
  write(remote, {
    'packages/greet/index.ts': greet('head', greetLine.head),
    'tools/package.json': json({ name: 'tools', version: '1.0.0', dependencies: { two: 'file:two' } }),
    'tools/package-lock.json': toolsLock('two'),
  });
  git(remote, 'commit', '-qam', 'head');
  const headSha = git(remote, 'rev-parse', 'HEAD');
  git(remote, 'checkout', '-q', 'main');
  git(root, 'clone', '-q', remote, clone);

  write(clone, {
    'packages/greet/index.ts': greet('clone', greetLine.clone),
    'node_modules/left/package.json': manifest('left', { types: 'index.d.ts' }),
    'node_modules/left/index.d.ts': 'export const left: number;\n',
    'node_modules/@types/thing/package.json': manifest('@types/thing', { types: 'index.d.ts' }),
    'node_modules/@types/thing/index.d.ts': 'export {};\n',
    'node_modules/.package-lock.json': '{}',
    'packages/app/node_modules/deep/package.json': manifest('deep', { types: 'index.d.ts' }),
    'packages/app/node_modules/deep/index.d.ts': 'export const deep: string;\n',
  });
  linkFolder(join(clone, 'packages', 'greet'), join(clone, 'node_modules', '@acme', 'greet'));
  linkFolder(join(clone, 'packages', 'app'), join(clone, 'node_modules', '@acme', 'app'));
  linkFolder(join(clone, 'tools', 'one'), join(clone, 'tools', 'node_modules', 'one'));
  return { root, remote, clone, baseSha, headSha };
}

export function monorepoRequest({ clone, remote, baseSha, headSha }: Fixture): SessionRequest {
  return {
    clonePath: clone,
    fetchUrl: remote,
    pullRequest: {
      owner: 'octo', repo: 'mono', number: 8, title: 'Greet', author: 'someone',
      url: 'https://github.com/octo/mono/pull/8', headSha, mergeBaseSha: baseSha,
    },
  };
}
