/**
 * The signal socket's words (#4361 row 6). How a scope answers them is held in workerd
 * (adapter-cloudflare's `read-signals.test.ts`); here it is the shaping both sides share.
 */
import { describe, expect, it } from 'vitest';
import { pageSignalSchema, READ_SIGNAL_LIMITS, readTableSchema, shapeReadInput } from '../src/index.js';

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
