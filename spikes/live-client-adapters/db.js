import { createCollection, createLiveQueryCollection, count } from '@tanstack/db';
/** A collection over one COMPLETE read, on the same core: `sync` reads, `onStale` reads again, rows are diffed in. */
export function dbCollection(core, read, { getKey, onInsert }) {
  const l = core.live(read); let have; let again; const state = { status: 'pending' };
  const c = createCollection({ id: l.key, getKey, startSync: true,
    sync: { rowUpdateMode: 'full', sync: ({ begin, write, commit, markReady, truncate, collection }) => {
      const rows = new Map();
      again = async () => { try { const a = await l.read(have); have = a.token; state.status = 'success'; if (!a.same) { if (!a.complete) throw new Error('incomplete'); begin(); const next = new Map(a.data.map((r) => [getKey(r), r]));
        for (const k of rows.keys()) if (!next.has(k)) write({ type: 'delete', key: k, value: rows.get(k) }); for (const [k, r] of next) if (JSON.stringify(rows.get(k)) !== JSON.stringify(r)) write({ type: rows.has(k) ? 'update' : 'insert', value: r });
        rows.clear(); for (const [k, r] of next) rows.set(k, r); commit(); } markReady(); } catch (e) { have = undefined; state.status = e.code ?? 'error'; begin(); for (const [k, r] of rows) write({ type: 'delete', key: k, value: r }); rows.clear(); commit(); markReady(); } };
      void again(); return l.onStale(() => void again()); } },
    onInsert: async (p) => { await onInsert(p.transaction.mutations.map((m) => m.modified)); await again(); } });
  return { c, state };
}
export { createLiveQueryCollection, count };
