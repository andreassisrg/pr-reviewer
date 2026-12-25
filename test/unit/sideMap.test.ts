import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SideMap } from '../../src/review/sideMap';

const root = join(process.cwd(), 'session');
const map = new SideMap(join(root, 'base'), join(root, 'head'), [
  { status: 'renamed', path: 'src/after.ts', previousPath: 'src/before.ts' },
  { status: 'deleted', path: 'src/legacy.ts' },
  { status: 'modified', path: 'src/main.ts' },
  { status: 'added', path: 'src/modern.ts' },
]);

describe('SideMap', () => {
  it('locates files on each side and ignores everything else', () => {
    expect(map.locate(join(root, 'base', 'src', 'main.ts'))).toEqual({ side: 'base', path: 'src/main.ts' });
    expect(map.locate(join(root, 'head', 'src', 'main.ts'))).toEqual({ side: 'head', path: 'src/main.ts' });
    expect(map.locate(join(root, 'headless', 'main.ts'))).toBeUndefined();
    expect(map.locate(join(root, 'head', '..', 'other.ts'))).toBeUndefined();
  });

  it('treats installed packages as libraries', () => {
    expect(map.locate(join(root, 'head', 'packages', 'app', 'node_modules', 'left', 'index.d.ts'))).toBeUndefined();
  });

  it.each([
    ['modified', 'head', 'src/main.ts', 'src/main.ts', 'src/main.ts'],
    ['unchanged', 'base', 'src/shared.ts', 'src/shared.ts', 'src/shared.ts'],
    ['added', 'head', 'src/modern.ts', undefined, 'src/modern.ts'],
    ['deleted', 'base', 'src/legacy.ts', 'src/legacy.ts', undefined],
    ['renamed, from the new side', 'head', 'src/after.ts', 'src/before.ts', 'src/after.ts'],
    ['renamed, from the old side', 'base', 'src/before.ts', 'src/before.ts', 'src/after.ts'],
  ] as const)('pairs a file that is %s', (_name, side, path, base, head) => {
    expect(map.pair({ side, path })).toEqual({ base, head });
  });
});
