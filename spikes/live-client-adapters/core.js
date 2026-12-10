// The core: no cache, no retry, no result store. It batches, tracks tokens it is handed, and says "stale" or "refused".
export function connect({ transport, socket }) {
  const watched = new Map(); // key -> { read, token, fns:Set }
  let queue = null;
  const keyOf = (r) => r.operation + ' ' + JSON.stringify(r.input) + (r.pages ? ' p' + r.pages : '');
  socket?.onSignal((keys) => { for (const k of keys) watched.get(k)?.fns.forEach((f) => f()); });
  const flush = async () => {
    const q = queue; queue = null;
    let res; try { res = await transport(q.map((e) => ({ key: keyOf(e.read), ...e.read, have: e.have }))); } catch (err) { q.forEach((e) => e.reject(err)); return; }
    q.forEach((e, i) => { const a = res[i]; const w = watched.get(keyOf(e.read)); if (w && a.token) { w.token = a.token; socket?.watch(keyOf(e.read), e.read, a.token); }
      a.problem ? e.reject(Object.assign(new Error(a.problem), { code: a.problem })) : e.resolve(a); });
  };
  return {
    live(read) {
      const key = keyOf(read);
      return { key,
        read: (have) => new Promise((resolve, reject) => { if (!queue) { queue = []; queueMicrotask(flush); } queue.push({ read, have, resolve, reject }); }),
        onStale(fn) { let w = watched.get(key); if (!w) watched.set(key, (w = { read, fns: new Set() })); w.fns.add(fn); return () => { w.fns.delete(fn); if (!w.fns.size) { watched.delete(key); socket?.unwatch(key); } }; } };
    },
  };
}
