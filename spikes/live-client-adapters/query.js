import { QueryClient, QueryObserver, notifyManager } from '@tanstack/query-core';
export function queryAdapter(core) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const overlays = new Map(); // key -> Set<fn>
  return {
    live(read, cb) {
      const l = core.live(read); const token = { have: undefined, data: undefined };
      const o = new QueryObserver(qc, { queryKey: [l.key], queryFn: async () => { const done = [...(overlays.get(l.key) ?? [])].filter((f) => f.written); const a = await l.read(token.have); if (!a.same) token.data = a.data; token.have = a.token; done.forEach((f) => overlays.get(l.key).delete(f)); return token.data; } });
      const emit = () => { const r = o.getCurrentResult(); const ov = [...(overlays.get(l.key) ?? [])]; cb({ status: r.error?.code ?? r.status, data: r.error ? undefined : ov.reduce((d, f) => f(d), r.data) }); };
      const a = o.subscribe(emit); const b = l.onStale(() => qc.invalidateQueries({ queryKey: [l.key] })); emit.key = l.key; (this.emitters ??= new Map()).set(l.key, emit);
      return () => { a(); b(); };
    },
    async act(write, show = []) {
      const added = show.map(([read, g]) => { const f = (d) => g(d); const k = core.live(read).key; if (!overlays.has(k)) overlays.set(k, new Set()); overlays.get(k).add(f); this.emitters.get(k)?.(); return [k, f]; });
      try { await write(); added.forEach(([, f]) => { f.written = true; }); await qc.invalidateQueries(); } finally { for (const [k, f] of added) { overlays.get(k).delete(f); this.emitters.get(k)?.(); } }
    },
  };
}
