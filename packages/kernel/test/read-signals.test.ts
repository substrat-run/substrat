/**
 * The signal socket's words (#4361 row 6). How a scope answers them is held in workerd
 * (adapter-cloudflare's `read-signals.test.ts`); here it is the shaping both sides share.
 */
import { describe, expect, it } from 'vitest';
import { judgeReadAnswers, pageSignalSchema, READ_SIGNAL_LIMITS, readTableSchema, shapeReadInput } from '../src/index.js';
import { Allowance } from '../src/read-signal-session.js';

describe('shapeReadInput', () => {
  it('runs a read as the batch runs it: pinned fields win, the page trio parsed, rowCursors gone', () => {
    expect(shapeReadInput({ paged: false, takesInput: false }, { a: 1 })).toBeUndefined();
    expect(shapeReadInput({ paged: false, takesInput: true, pinned: { kind: 'x' } }, { kind: 'y', rowCursors: true, a: 1 }))
      .toEqual({ kind: 'x', a: 1 });
    expect(shapeReadInput({ paged: true, takesInput: false }, { limit: '5', order: 'desc', sort: 'title' }))
      .toEqual({ limit: 5, order: 'desc', sort: 'title' });
    expect(() => shapeReadInput({ paged: true, takesInput: false }, { cursor: 'c' })).toThrow(/never a cursor/);
  });
});

describe('the words on the socket', () => {
  it('drops fields a later version adds, and refuses a read table with a field it does not know', () => {
    expect(pageSignalSchema.parse({ v: 2, later: true, watch: [{ id: 'a', operation: 'x/list', pages: 2 }] }))
      .toEqual({ v: 2, watch: [{ id: 'a', operation: 'x/list', pages: 2 }] });
    expect(pageSignalSchema.safeParse({ v: 1, watch: [{ id: 'a', operation: 'x/list', pages: 51 }] }).success).toBe(false);
    expect(readTableSchema.safeParse({ 'x/list': { paged: true, takesInput: false, extra: 1 } }).success).toBe(false);
    expect(READ_SIGNAL_LIMITS.socketsPerPerson).toBe(8);
  });
});

describe('what a run costs a person (#4580)', () => {
  const checkedAt = { epoch: 'e', stamp: '2026-01-01T00:00:00.000Z', revision: 1 } as never;
  const judge = { turnRows: 2_000, expiresAfter: () => false };

  it('is the rows shown, not the rows the run read to count them', async () => {
    const answers = [
      { id: 'page', result: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], more: true, total: 1_100, token: 't1' },
      { id: 'one', result: { id: 'x' }, token: 't2' },
      { id: 'empty', result: [], more: false, token: 't3' },
      { id: 'late', later: true as const },
      { id: 'obj', result: { entries: [{ id: 'a' }, { id: 'b' }], nextCursor: null, total: 900 }, token: 't4' },
    ];
    const reads = answers.map((a) => ({ id: a.id, operation: 'todo/list-items' }));
    // The page read 1 100 rows to count its total and shows 3; the run is not cheaper for the scope.
    const rows = new Map([['page', 1_103], ['one', 1], ['empty', 0], ['late', 0], ['obj', 903]]);
    const checked = await judgeReadAnswers(reads as never, answers as never, new Map(), rows, '2026-01-01T00:00:00.000Z', checkedAt, judge);
    expect(Object.fromEntries(checked.map((c) => [c.id, { rows: c.rows, shown: c.shown }]))).toEqual({
      page: { rows: 1_103, shown: 3 },
      one: { rows: 1, shown: 1 },
      empty: { rows: 0, shown: 1 },
      late: { rows: 0, shown: 0 },
      obj: { rows: 903, shown: 2 },
    });
  });
});

describe('the person\'s allowance (#4580)', () => {
  it('closes on either ceiling and opens again after a minute', () => {
    const a = new Allowance(() => 100, () => 1_000);
    expect(a.open('p', 0)).toBe(true);
    a.charge('p', 5, 900, 0); // shows little, looks at much: still under both
    expect(a.open('p', 1)).toBe(true);
    a.charge('p', 5, 100, 1); // 10 shown, 1 000 looked at
    expect(a.open('p', 2)).toBe(false);
    expect(a.open('q', 2)).toBe(true);
    expect(a.open('p', 60_000)).toBe(true);
    a.charge('p', 100, 0, 60_000);
    expect(a.open('p', 60_001)).toBe(false);
  });
});
