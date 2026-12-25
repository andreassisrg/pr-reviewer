import { join } from 'node:path';
import { git } from '../git/git';
import type { Lines } from '../github/reviews';
import type { ReviewSession } from '../review/session';
import type { FilePair, Side } from '../review/sideMap';

export type Hunks = Record<Side, Lines[]>;

const emptyTree = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
// Fixed, because the user's own configuration must not change what GitHub accepts.
const diffOptions = ['--unified=3', '--inter-hunk-context=0', '--diff-algorithm=default', '--no-ext-diff', '--no-textconv', '--no-color'];

/** Reads the line ranges of each hunk, on both sides, from `git diff`. */
export function parseHunks(diff: string): Hunks {
  const hunks: Hunks = { base: [], head: [] };
  for (const [, baseStart, baseCount, headStart, headCount] of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    for (const [side, start, count] of [['base', baseStart, baseCount], ['head', headStart, headCount]] as const) {
      const length = Number(count ?? 1);
      if (length > 0) hunks[side].push({ start: Number(start), end: Number(start) + length - 1 });
    }
  }
  return hunks;
}

/** The lines GitHub shows for a changed file, the only ones that accept comments. Binary files have none. */
export async function readHunks({ root, pullRequest: { mergeBaseSha, headSha } }: ReviewSession, { base, head }: FilePair): Promise<Hunks> {
  const range = base !== undefined && head !== undefined
    ? [`${mergeBaseSha}:${base}`, `${headSha}:${head}`]
    : base !== undefined ? [mergeBaseSha, emptyTree, '--', base] : [emptyTree, headSha, '--', head ?? ''];
  return parseHunks(await git(['--literal-pathspecs', 'diff', ...diffOptions, ...range], { cwd: root, gitDir: join(root, 'repo.git') }));
}

export function insideOneHunk(hunks: readonly Lines[], { start, end }: Lines): boolean {
  return hunks.some((hunk) => hunk.start <= start && end <= hunk.end);
}
