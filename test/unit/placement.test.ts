import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insideOneHunk, parseHunks, readHunks } from '../../src/comments/hunks';
import { placeThread } from '../../src/comments/placement';
import type { ReviewThread } from '../../src/github/reviews';
import { SessionStore, type ReviewSession } from '../../src/review/session';
import { createFixture, type Fixture, openSession, removeFixture } from '../fixtures';

describe('the lines that accept comments', () => {
  let fixture: Fixture;
  let session: ReviewSession;
  beforeAll(async () => {
    fixture = createFixture();
    session = await openSession(new SessionStore(join(fixture.root, 'storage')), {
      clonePath: fixture.clone, fetchUrl: fixture.remote,
      pullRequest: {
        owner: 'octo', repo: 'demo', number: 7, title: '', author: '', url: '', headSha: fixture.headSha, mergeBaseSha: fixture.baseSha,
      },
    });
  });
  afterAll(() => removeFixture(fixture));

  it('reads both sides of every hunk', () => {
    // The hunks of a file in the sandbox, then an insertion and a deletion of whole files.
    const diff = '@@ -7,8 +7,9 @@ line 6\n line 7\n+@@ -1 +1 @@\n@@ -147,7 +148 @@\n@@ -0,0 +1,5 @@\n@@ -1,3 +0,0 @@\n';
    expect(parseHunks(diff)).toEqual({
      base: [{ start: 7, end: 14 }, { start: 147, end: 153 }, { start: 1, end: 3 }],
      head: [{ start: 7, end: 15 }, { start: 148, end: 148 }, { start: 1, end: 5 }],
    });
  });

  it.each([
    ['modified', { base: 'src/main.ts', head: 'src/main.ts' }, { base: [{ start: 1, end: 3 }], head: [{ start: 1, end: 3 }] }],
    ['added', { base: undefined, head: 'src/modern.ts' }, { base: [], head: [{ start: 1, end: 83 }] }],
    ['deleted', { base: 'src/legacy.ts', head: undefined }, { base: [{ start: 1, end: 83 }], head: [] }],
    ['only renamed', { base: 'src/before.ts', head: 'src/after.ts' }, { base: [], head: [] }],
  ])('covers a file that was %s', async (_name, pair, expected) => {
    expect(await readHunks(session, pair)).toEqual(expected);
  });

  it('accepts a range only inside one hunk', () => {
    const hunks = [{ start: 1, end: 5 }, { start: 9, end: 12 }];
    expect(insideOneHunk(hunks, { start: 2, end: 5 })).toBe(true);
    expect(insideOneHunk(hunks, { start: 4, end: 10 })).toBe(false);
    expect(insideOneHunk(hunks, { start: 7, end: 7 })).toBe(false);
  });
});

describe('placing threads', () => {
  const files = [
    { status: 'renamed', path: 'after.ts', previousPath: 'before.ts' },
    { status: 'deleted', path: 'legacy.ts' },
    { status: 'modified', path: 'main.ts' },
  ] as const;
  const at = (start: number, end = start) => ({ start, end });
  const place = (thread: Partial<ReviewThread>, latest = 'reviewed') => placeThread({
    id: 't', path: 'main.ts', side: 'RIGHT', subject: 'line', outdated: false, resolved: false, canReply: true, canResolve: true,
    canUnresolve: false, comments: [], ...thread,
  }, files, 'reviewed', latest);

  it('uses the side and the lines of the thread', () => {
    expect(place({ side: 'LEFT', lines: at(4, 6) })).toMatchObject({ side: 'base', lines: at(4, 6), outdated: false });
    expect(place({ lines: at(4) })).toMatchObject({ side: 'head', lines: at(4) });
  });

  it.each(['before.ts', 'after.ts'])('finds a renamed file on the left as %s', (path) => {
    expect(place({ path, side: 'LEFT', lines: at(1) })).toMatchObject({ side: 'base', pair: { base: 'before.ts', head: 'after.ts' } });
  });

  it('puts file comments on the side that has the file', () => {
    expect(place({ subject: 'file' })).toMatchObject({ side: 'head', outdated: false });
    expect(place({ subject: 'file', path: 'legacy.ts' })).toMatchObject({ side: 'base', outdated: false });
  });

  it('gives an outdated thread its file but no line', () => {
    const placement = place({ outdated: true, originalLines: at(9), originalCommitSha: 'older' });
    expect(placement).toMatchObject({ side: 'head', pair: { head: 'main.ts' }, outdated: true });
    expect(placement.lines).toBeUndefined();
  });

  it('gives a thread on a file that is no longer changed no file', () => {
    expect(place({ path: 'gone.ts', outdated: true })).toEqual({ side: 'head', pair: undefined, outdated: true });
  });

  it('does not trust line numbers of commits that are newer than the review', () => {
    expect(place({ lines: at(20), originalLines: at(20), originalCommitSha: 'newer' }, 'newer').lines).toBeUndefined();
    expect(place({ lines: at(20), originalLines: at(4), originalCommitSha: 'reviewed', outdated: true }, 'newer'))
      .toMatchObject({ lines: at(4), outdated: false });
  });
});
