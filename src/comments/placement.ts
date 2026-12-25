import type { Lines, ReviewThread } from '../github/reviews';
import type { ChangedFile } from '../review/changedFiles';
import { pairOf, type FilePair, type Side } from '../review/sideMap';

export interface Placement {
  side: Side;
  /** The file in this review; missing when the pull request no longer changes it. */
  pair?: FilePair;
  /** Missing when the thread is about the whole file or its lines are not in the version under review. */
  lines?: Lines;
  /** The thread was written about lines that the version under review does not have. */
  outdated: boolean;
}

/** Finds where a thread belongs in the version under review, which may not be the latest one on GitHub. */
export function placeThread(thread: ReviewThread, files: readonly ChangedFile[], reviewedSha: string, latestSha: string): Placement {
  const pairs = files.map(pairOf);
  const { path } = thread;
  if (thread.subject === 'file') {
    const pair = pairs.find(({ head }) => head === path) ?? pairs.find(({ base }) => base === path);
    return { side: pair && pair.head === undefined ? 'base' : 'head', pair, outdated: thread.outdated || !pair };
  }
  const side = thread.side === 'LEFT' ? 'base' : 'head';
  // GitHub names a renamed file by its new path on both sides, but also accepts the old one on the left.
  const pair = pairs.find((candidate) => candidate[side] !== undefined && candidate.head === path)
    ?? pairs.find((candidate) => candidate[side] !== undefined && side === 'base' && candidate.base === path);
  const lines = thread.originalCommitSha === reviewedSha
    ? thread.originalLines
    : latestSha === reviewedSha && !thread.outdated ? thread.lines : undefined;
  if (pair && lines) return { side, pair, lines, outdated: false };
  const known = pair ?? pairs.find(({ base, head }) => head === path || base === path);
  return { side: known && known[side] === undefined ? (side === 'base' ? 'head' : 'base') : side, pair: known, outdated: true };
}
