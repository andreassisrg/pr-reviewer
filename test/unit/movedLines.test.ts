import { describe, expect, it } from 'vitest';
import { moveLines } from '../../src/comments/movedLines';

const at = (...headers: string[]) => headers.map((header) => `@@ ${header} @@\n+x\n`).join('');

describe('moveLines', () => {
  it.each([
    ['nothing changed', '', { start: 5, end: 6 }],
    ['lines were added above', at('-1,0 +2,3'), { start: 8, end: 9 }],
    ['lines were added right above', at('-4,0 +5,2'), { start: 7, end: 8 }],
    ['lines were removed above', at('-1,2 +0,0'), { start: 3, end: 4 }],
    ['the line right above changed', at('-4 +4'), { start: 5, end: 6 }],
    ['lines changed below', at('-7 +7,9'), { start: 5, end: 6 }],
    ['lines were added right below', at('-6,0 +7,2'), { start: 5, end: 6 }],
    ['one of them changed', at('-1,0 +2,3', '-6 +9'), undefined],
    ['they were removed', at('-3,3 +2,0'), undefined],
    ['something came between them', at('-5,0 +6'), undefined],
  ])('when %s', (_name, diff, expected) => {
    expect(moveLines(diff, { start: 5, end: 6 })).toEqual(expected);
  });
});
