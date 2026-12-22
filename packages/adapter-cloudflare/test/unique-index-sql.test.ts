import { describe, expect, it } from 'vitest';
import { uniqueIndexParts } from '../src/unique-index-sql.js';

describe('uniqueIndexParts (#2450)', () => {
  it.each<[string, ReturnType<typeof uniqueIndexParts>]>([
    ['CREATE UNIQUE INDEX i ON t (a, b DESC)', { terms: ['a', 'b'], where: null }],
    ["CREATE UNIQUE INDEX [i (x] ON `t,` (lower(a), COALESCE(b, ',)')) WHERE c IS NULL", { terms: ['lower(a)', "COALESCE(b, ',)')"], where: 'c IS NULL' }],
    // Not read as an index: the caller then refuses the capture rather than guess.
    ['CREATE UNIQUE INDEX i ON t (a', null],
    ['CREATE UNIQUE INDEX i ON t (a) USING x', null],
  ])('%s', (sql, parts) => {
    expect(uniqueIndexParts(sql)).toEqual(parts);
  });
});
