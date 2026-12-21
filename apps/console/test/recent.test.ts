import { describe, expect, it } from 'vitest';
import { RECENT_KEY, RECENT_MAX, clearRecents, pushRecent, readRecents, recordRecent } from '../src/lib/recent';
import type { Recent, RecentStore } from '../src/lib/recent';

const memory = (initial?: string): RecentStore & { dump: () => string | null } => {
  let v: string | null = initial ?? null;
  return { getItem: () => v, setItem: (_k, x) => void (v = x), removeItem: () => void (v = null), dump: () => v };
};
const r = (n: number): Recent => ({ kind: 'tenant', id: `id${n}`, name: `Tenant ${n}` });

describe('recent places', () => {
  it('puts the newest first, keeps one copy of a place and lets the oldest go', () => {
    expect(pushRecent([r(1), r(2)], r(2)).map((x) => x.id)).toEqual(['id2', 'id1']);
    const full = Array.from({ length: RECENT_MAX }, (_, n) => r(n));
    const next = pushRecent(full, r(99));
    expect(next).toHaveLength(RECENT_MAX);
    expect(next[0]!.id).toBe('id99');
    expect(next.at(-1)!.id).toBe(`id${RECENT_MAX - 2}`);
    // The same id under another kind is another place.
    expect(pushRecent([r(1)], { kind: 'scope', id: 'id1', name: 'x/y' })).toHaveLength(2);
  });

  it('stores a kind, an id and a name, and nothing else it was handed', () => {
    const store = memory();
    recordRecent({ ...r(1), secret: 'x' } as Recent, store);
    expect(JSON.parse(store.dump()!)).toEqual([{ kind: 'tenant', id: 'id1', name: 'Tenant 1' }]);
    expect(readRecents(store)).toEqual([r(1)]);
  });

  it('writes nothing when the place is already first', () => {
    const store = memory(JSON.stringify([r(1)]));
    let writes = 0;
    recordRecent(r(1), { ...store, setItem: () => void writes++ });
    expect(writes).toBe(0);
  });

  it('ignores what it did not write, and works with no storage at all', () => {
    expect(readRecents(memory('not json'))).toEqual([]);
    expect(readRecents(memory('{"a":1}'))).toEqual([]);
    expect(readRecents(memory(JSON.stringify([r(1), { kind: 'user', id: 'x', name: 'y' }, { kind: 'app', id: '', name: 'z' }, null])))).toEqual([r(1)]);
    expect(readRecents(null)).toEqual([]);
    expect(() => recordRecent(r(1), null)).not.toThrow();
    expect(() => clearRecents(null)).not.toThrow();
  });

  it('is cleared on request', () => {
    const store = memory(JSON.stringify([r(1)]));
    clearRecents(store);
    expect(store.getItem(RECENT_KEY)).toBeNull();
  });
});
