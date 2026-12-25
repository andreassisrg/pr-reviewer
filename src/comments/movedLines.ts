import { join } from 'node:path';
import { git } from '../git/git';
import type { Lines } from '../github/reviews';

/** Where lines went, according to a diff without context. Nothing when any of them changed or something came between them. */
export function moveLines(diff: string, { start, end }: Lines): Lines | undefined {
  let shift = 0;
  for (const [, at, removed, added] of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm)) {
    const count = Number(removed ?? 1);
    // Without removed lines, git names the line before the new ones.
    const first = count === 0 ? Number(at) + 1 : Number(at);
    if (first > end) break;
    if (count === 0 ? first > start : first + count > start) return undefined;
    shift += Number(added ?? 1) - count;
  }
  return { start: start + shift, end: end + shift };
}

/** Finds lines of one version of a file in another one. Both are named like `commit:path`. */
export async function findMovedLines(root: string, from: string, to: string, lines: Lines): Promise<Lines | undefined> {
  const args = ['diff', '--unified=0', '--no-ext-diff', '--no-textconv', '--no-color', from, to];
  return moveLines(await git(args, { cwd: root, gitDir: join(root, 'repo.git') }), lines);
}
