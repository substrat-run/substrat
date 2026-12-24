import { describe, expect, it } from 'vitest';
import {
  ReferencePickerModel,
  stepIndex,
  type PickerState,
  type ReferencePage,
  type ReferenceQuery,
  type ReferenceSource,
} from '../src/reference-picker-model.js';

type Row = { id: string; name: string };
const row = (id: string): Row => ({ id, name: `Row ${id}` });

/** A source whose answers the test releases one by one, so ordering is the test's. */
function controlled() {
  const calls: { kind: string; q?: string; query?: ReferenceQuery; resolve(v: unknown): void; reject(e: unknown): void }[] = [];
  const ask = (kind: string, q?: string, query?: ReferenceQuery) =>
    new Promise<never>((resolve, reject) => calls.push({ kind, q, query, resolve: resolve as (v: unknown) => void, reject }));
  const source: ReferenceSource<Row> = {
    read: (query) => ask('read', query.q, query),
    follow: (next) => ask('follow', next),
    search: (q, query) => ask('search', q, query),
  };
  return { source, calls };
}

const make = (source: ReferenceSource<Row>, options = {}) => {
  const seen: PickerState<Row>[] = [];
  const model = new ReferencePickerModel<Row>(source, (s) => seen.push(s), options);
  return { model, seen };
};
const page = (ids: string[], next: string | null = null): ReferencePage<Row> => ({ entries: ids.map(row), next, total: null });

describe('ReferencePickerModel', () => {
  it('browses on an empty or short term, and searches from the minimum', async () => {
    const { source, calls } = controlled();
    const { model } = make(source, { pageSize: 25, filters: { open: 'yes' } });
    const first = model.search('');
    expect(calls[0]).toMatchObject({ kind: 'read', q: '' });
    expect(calls[0]!.query).toMatchObject({ limit: 25, filters: { open: 'yes' } });
    calls[0]!.resolve(page(['a', 'b']));
    await first;
    const short = model.search(' a ');
    expect(calls[1]).toMatchObject({ kind: 'read', q: '' });
    calls[1]!.resolve(page(['a']));
    await short;
    const typed = model.search(' ab ');
    expect(calls[2]).toMatchObject({ kind: 'search', q: 'ab' });
    calls[2]!.resolve({ results: [row('a')], capped: true });
    await typed;
    expect(model.state).toMatchObject({ phase: 'ready', term: 'ab', capped: true, next: null });
    expect(model.state.rows.map(model.keyOf)).toEqual(['a']);
  });

  it('reads with q when the source has no search', async () => {
    const { source, calls } = controlled();
    const { model } = make({ read: source.read, follow: source.follow });
    const p = model.search('ann');
    expect(calls[0]).toMatchObject({ kind: 'read', q: 'ann' });
    calls[0]!.resolve(page(['a']));
    await p;
    expect(model.state.phase).toBe('ready');
  });

  it('drops a slow answer to an older term, and keeps the rows on screen meanwhile', async () => {
    const { source, calls } = controlled();
    const { model } = make(source);
    const a = model.search('');
    calls[0]!.resolve(page(['a']));
    await a;
    const old = model.search('an');
    const newer = model.search('ann');
    expect(model.state).toMatchObject({ phase: 'loading', term: 'ann', answered: '' }); // still the old rows
    expect(model.state.rows).toHaveLength(1);
    calls[2]!.resolve({ results: [row('z')], capped: false });
    await newer;
    calls[1]!.resolve({ results: [row('q')], capped: false });
    await old;
    expect(model.state.rows.map(model.keyOf)).toEqual(['z']);
    expect(model.state.term).toBe('ann');
  });

  it('appends the next page once, and keeps the rows when only the paging fails', async () => {
    const { source, calls } = controlled();
    const { model } = make(source);
    const p = model.search('');
    calls[0]!.resolve(page(['a', 'b'], '/n1'));
    await p;
    const m1 = model.more();
    void model.more(); // a second call while one is coming asks nothing
    expect(calls.filter((c) => c.kind === 'follow')).toHaveLength(1);
    calls[1]!.resolve(page(['c'], null));
    await m1;
    expect(model.state.rows.map(model.keyOf)).toEqual(['a', 'b', 'c']);
    await model.more(); // nothing next
    expect(calls).toHaveLength(2);

    const q = model.search('');
    calls[2]!.resolve(page(['a'], '/n2'));
    await q;
    const failing = model.more();
    calls[3]!.reject(new Error('boom'));
    await failing;
    expect(model.state).toMatchObject({ phase: 'ready', loadingMore: false, message: 'boom' });
    expect(model.state.rows).toHaveLength(1);
  });

  it('tells a 403 wall from a failure', async () => {
    const { source, calls } = controlled();
    const { model } = make(source);
    const p = model.search('');
    calls[0]!.reject(Object.assign(new Error('no'), { status: 403 }));
    await p;
    expect(model.state).toMatchObject({ phase: 'forbidden', message: null, rows: [] });
    const q = model.search('');
    calls[1]!.reject(new Error('down'));
    await q;
    expect(model.state).toMatchObject({ phase: 'failed', message: 'down' });
  });

  it('moves the highlight with wrap, and keeps it across a read that still holds it', async () => {
    const { source, calls } = controlled();
    const { model } = make(source);
    const p = model.search('');
    calls[0]!.resolve(page(['a', 'b', 'c']));
    await p;
    expect(model.state.active).toBe('a');
    model.move(-1);
    expect(model.state.active).toBe('c');
    model.move(1);
    expect(model.state.active).toBe('a');
    model.highlight('b');
    const q = model.search('bb');
    calls[1]!.resolve({ results: [row('b'), row('x')], capped: false });
    await q;
    expect(model.state.active).toBe('b');
    expect(stepIndex(null, 0, 1)).toBeNull();
  });

  it('resolves a value the list has not loaded through get, and null when it cannot', async () => {
    const source: ReferenceSource<Row> = {
      read: async () => page([]),
      follow: async () => page([]),
      get: async (id) => (id === 'x' ? row('x') : id === 'bad' ? Promise.reject(new Error('x')) : null),
    };
    const { model } = make(source);
    expect(await model.resolve('x')).toEqual(row('x'));
    expect(await model.resolve('gone')).toBeNull();
    expect(await model.resolve('bad')).toBeNull();
    expect(await make({ read: source.read, follow: source.follow }).model.resolve('x')).toBeNull();
  });
});
