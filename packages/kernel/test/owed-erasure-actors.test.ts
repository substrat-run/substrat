import { expect, it } from 'vitest';
import { actorsColumn } from '../src/owed-erasure.js';

/** How a kernel from before found actors were kept reads the column: what it takes as named, or null for none named. */
const readBefore = (column: string | null): string[] | null => {
  if (column === null) return null;
  const parsed: unknown = JSON.parse(column);
  return Array.isArray(parsed) && parsed.every((a) => typeof a === 'string') ? parsed : null;
};

it.each<[string, string[] | null, string[], string[] | null]>([
  ['nothing', null, [], null],
  ['named', ['n'], [], ['n']],
  ['named and no actor', [], [], []],
  ['found', null, ['a'], null],
  ['found beside named', ['n'], ['a'], null],
])('a kernel put back after one that keeps found actors never reads a part as all that was named: %s', (_, named, found, read) => {
  expect(readBefore(actorsColumn(named, found))).toEqual(read);
});
