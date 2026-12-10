// A stand-in scope: one list of items, one permission, a token per answer, a signal only when a watched answer changed.
export function server() {
  const items = new Map([['1', { id: '1', list_id: 'L', text: 'Milk' }]]); let allowed = true, total = 0, batches = 0; const watch = new Map(); let signal = () => {}; let fail = false;
  const answer = (r) => !allowed ? { problem: 'forbidden', token: 'x' } : r.operation === 'list' ? { data: [...items.values()], complete: true, token: 'l' + JSON.stringify([...items.values()]) } : { data: { n: items.size }, token: 'c' + items.size };
  const settle = () => { const ch = []; for (const [k, w] of watch) { const t = answer(w.read).token; if (t !== w.token) { w.token = t; ch.push(k); } } if (ch.length) setTimeout(() => signal(ch), 1); };
  return {
    transport: async (reads) => { batches++; total += reads.length; await new Promise((r) => setTimeout(r, 3)); return reads.map((r) => { const a = answer(r); return r.have && r.have === a.token ? { same: true, token: a.token } : a; }); },
    socket: { onSignal: (f) => { signal = f; }, watch: (k, read, token) => { watch.set(k, { read, token }); settle(); }, unwatch: (k) => watch.delete(k) },
    write: async (f) => { await new Promise((r) => setTimeout(r, 3)); if (fail) throw new Error('refused'); f(items); settle(); },
    other: (f) => { f(items); settle(); }, access: (v) => { allowed = v; settle(); }, failing: (v) => { fail = v; }, stats: () => ({ batches, total }),
  };
}
