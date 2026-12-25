import { describe, expect, it } from 'vitest';
import type { ReviewState } from '../../src/github/reviews';
import { allowedEvents, describe as notes, findProblem, warnings } from '../../src/submit/rules';

const shown = 'b'.repeat(40);
const older = 'a'.repeat(40);
const newer = 'c'.repeat(40);
const pull = { owner: 'octo', repo: 'demo', number: 7, title: '', author: 'someone', url: '', headSha: shown, mergeBaseSha: older };
const open: ReviewState = { pullRequestId: 'p', headSha: shown, viewer: 'me', viewerDidAuthor: false, status: 'OPEN' };
const pending = (commitSha = shown, draftCount = 2) => ({ pending: { id: 'r', commitSha, draftCount, body: '' } });

describe('review rules', () => {
  it('offers only a comment on your own pull request, and explains it', () => {
    const own = { ...open, viewerDidAuthor: true };
    expect(allowedEvents(own)).toEqual(['COMMENT']);
    expect(allowedEvents(open)).toEqual(['COMMENT', 'APPROVE', 'REQUEST_CHANGES']);
    expect(findProblem('APPROVE', 'text', own)).toMatch(/only comment/);
    expect(notes(pull, own).join()).toMatch(/your own pull request/);
  });

  it.each([
    ['REQUEST_CHANGES', '', {}, false], ['REQUEST_CHANGES', ' \n', pending(), false], ['REQUEST_CHANGES', 'why', {}, true],
    ['COMMENT', '', {}, false], ['COMMENT', '', pending(shown, 0), false], ['COMMENT', '', pending(), true], ['COMMENT', 'text', {}, true],
    ['APPROVE', '', {}, true],
  ] as const)('%s with summary "%s" and %o is accepted: %s', (event, summary, extra, accepted) => {
    expect(findProblem(event, summary, { ...open, ...extra }) === undefined).toBe(accepted);
  });

  it('asks for no confirmation when the commit on screen is the one being reviewed', () => {
    expect(warnings(pull, { ...open, ...pending() }, 'APPROVE', 0)).toEqual([]);
  });

  it.each([
    ['newer commits', { headSha: newer }, /newer commits.*bbbbbbb.*ccccccc/],
    ['a review started earlier', pending(older), /earlier commit, aaaaaaa/],
    ['a review started on commits not shown', { headSha: newer, ...pending(newer) }, /a newer commit, ccccccc/],
    ['a review started on some other commit', { headSha: newer, ...pending(older) }, /another commit, aaaaaaa/],
  ])('warns before approving with %s', (_name, extra, expected) => {
    const found = warnings(pull, { ...open, ...extra }, 'APPROVE', 0).join('\n');
    expect(found).toMatch(expected);
    expect(found).toMatch(/commits you have not seen/);
    expect(notes(pull, { ...open, ...extra }).join('\n')).toMatch(expected);
  });

  it('warns about comments that were not sent', () => {
    expect(warnings(pull, open, 'COMMENT', 1)).toEqual([expect.stringMatching(/^One comment in this window did not reach GitHub/)]);
    expect(warnings(pull, open, 'COMMENT', 2)).toEqual([expect.stringMatching(/^2 comments/)]);
  });

  it('says how many drafts go along and that the pull request is no longer open', () => {
    expect(notes(pull, { ...open, ...pending(shown, 1) })).toEqual([expect.stringMatching(/1 draft comment,.*website/)]);
    expect(notes(pull, { ...open, status: 'MERGED' })).toEqual([expect.stringMatching(/already merged/)]);
  });
});
