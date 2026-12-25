import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionRequest } from '../src/review/session';
import { git, write, type Fixture } from './fixtures';

/** Two different images of one pixel. */
const image = (color: 'red' | 'blue') => Buffer.from(
  `iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42m${color === 'red' ? 'P8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==' : 'NkYPj/HwADAgH/OSn9TgAAAABJRU5ErkJggg=='}`, 'base64');
const bytes = (seed: number) => Buffer.from(Array.from({ length: 2000 }, (_, index) => (index * seed) % 251));

/** Above 50 MB, where VS Code no longer compares files or shares them with extensions. */
const large = 'a line of a very large file\n'.repeat(2_000_000);

/** A pull request with every kind of change, several folders, binary files and a very large file. */
export function createGallery(): Fixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'prr-gallery-')));
  const remote = join(root, 'remote');
  const clone = join(root, 'clone');
  mkdirSync(remote);
  git(remote, 'init', '-q', '-b', 'main');
  git(remote, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  git(remote, 'config', 'core.autocrlf', 'false');
  const code = (name: string) => `export function ${name}() {\n  const parts = ['${name}', 'gallery'];\n  return parts.join(' ');\n}\n`;
  write(remote, {
    'src/app/main.ts': code('main'), 'src/app/legacy.ts': code('legacy'), 'src/shared/before.ts': code('renamed'),
    'huge.txt': 'small\n', 'assets/logo.png': '', 'docs/unchanged.md': 'same\n',
  });
  for (const name of ['logo.png', 'old.png']) writeFileSync(join(remote, 'assets', name), image('red'));
  writeFileSync(join(remote, 'assets/data.bin'), bytes(7));
  git(remote, 'add', '-A');
  git(remote, 'commit', '-qm', 'base');
  const baseSha = git(remote, 'rev-parse', 'HEAD');
  git(root, 'clone', '-q', remote, clone);
  git(remote, 'checkout', '-qb', 'redraw');
  git(remote, 'rm', '-q', 'src/app/legacy.ts', 'assets/old.png');
  git(remote, 'mv', 'src/shared/before.ts', 'src/shared/after.ts');
  write(remote, { 'src/app/main.ts': code('main').replace('gallery', 'new gallery'), 'src/app/modern.ts': code('modern'), 'huge.txt': large });
  writeFileSync(join(remote, 'assets/logo.png'), image('blue'));
  writeFileSync(join(remote, 'assets/new.png'), Buffer.concat([image('blue'), Buffer.from('new')]));
  writeFileSync(join(remote, 'assets/data.bin'), bytes(11));
  writeFileSync(join(remote, 'assets/fresh.bin'), bytes(13));
  git(remote, 'add', '-A');
  git(remote, 'commit', '-qm', 'head');
  return { root, remote, clone, baseSha, headSha: git(remote, 'rev-parse', 'HEAD') };
}

export function galleryRequest({ clone, remote, baseSha, headSha }: Fixture): SessionRequest {
  return {
    clonePath: clone,
    fetchUrl: remote,
    pullRequest: {
      owner: 'octo', repo: 'gallery', number: 9, title: 'Redraw', author: 'guest',
      url: 'https://github.com/octo/gallery/pull/9', headSha, mergeBaseSha: baseSha,
    },
  };
}
