import { describe, expect, it } from 'vitest';
import { ImapSyntaxError, parseSequenceSet, resolveSequenceSet } from '../src/index.js';

describe('sequence sets', () => {
  it.each([
    ['1', 10, [[1, 1]]],
    ['2:4', 10, [[2, 4]]],
    ['4:2', 10, [[2, 4]]],
    ['1,3,5', 10, [[1, 1], [3, 3], [5, 5]]],
    ['1:*', 5, [[1, 5]]],
    ['*', 5, [[5, 5]]],
    ['3:*', 2, [[2, 2]]],
    ['1:3,2:6', 10, [[1, 6]]],
    ['1:2,3:4', 10, [[1, 4]]],
    ['7:9', 5, []],
    ['*', 0, []],
  ])('resolves %s against %i', (set, max, want) => {
    expect(resolveSequenceSet(parseSequenceSet(set), max)).toEqual(want);
  });

  it('never expands a huge range', () => {
    expect(resolveSequenceSet(parseSequenceSet('1:4294967295'), 4_000_000_000)).toEqual([[1, 4_000_000_000]]);
  });

  it.each(['', '0', '1:', ':2', '1,,2', 'a', '1:2:3', '4294967296', '-1', '$', '1 2'])('refuses %j', (set) => {
    expect(() => parseSequenceSet(set)).toThrow(ImapSyntaxError);
  });

  it('refuses a set with more parts than a client can mean', () => {
    expect(() => parseSequenceSet(Array.from({ length: 1001 }, (_, i) => i + 1).join(','))).toThrow(/too many/);
  });
});
