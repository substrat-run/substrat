import { describe, expect, it } from 'vitest';
import { erasureRemainderFields, type ErasureRemainder } from '../src/index.js';

const one = (files: number | null, total: number, outside: number | null): ErasureRemainder => ({
  attachmentsOnReached: [{ module: 'm', entityType: 'card', mode: 'blank', files }],
  notCounted: [],
  uploaded: { total, outsideReached: outside },
  keptText: [{ module: 'm', entityType: 'card', columns: ['notes'], more: 0 }],
});

describe('a receipt remainder from the answers of every store an erasure reached', () => {
  it('takes the largest count any copy reports, so a file held by two copies is counted once', () => {
    expect(erasureRemainderFields([{ remaining: one(2, 3, 1) }, { remaining: one(1, 4, 2) }]).remaining).toEqual(one(2, 4, 2));
  });

  it('is not counted, and says so in words, when any store answers without one or with one that does not parse', () => {
    for (const answers of [[{}], [{ remaining: one(1, 1, 0) }, {}], [{ remaining: { uploaded: 'x' } }]]) {
      const fields = erasureRemainderFields(answers);
      expect(fields.remaining).toBeUndefined();
      expect(fields.remainingNotes).toEqual([expect.stringMatching(/^Files and kept text were not counted/)]);
    }
  });

  it('keeps a count that one copy could not make unknown', () => {
    expect(erasureRemainderFields([{ remaining: one(null, 1, null) }, { remaining: one(3, 1, 0) }]).remaining).toEqual(one(null, 1, null));
  });
});

describe('a remainder in words', () => {
  it('counts the kept columns when none of them has a name it can carry', () => {
    const remaining: ErasureRemainder = { ...one(0, 0, 0), attachmentsOnReached: [], keptText: [{ module: 'm', entityType: 'card', columns: [], more: 2 }] };
    expect(erasureRemainderFields([{ remaining }]).remainingNotes).toContain("Text kept on the person's card records: 2 columns.");
  });
});
