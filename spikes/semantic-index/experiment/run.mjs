// Drives worker.mjs in local workerd (miniflare 4) and prints one JSON line per measurement.
// node spikes/semantic-index/experiment/run.mjs [sizes] [shapes]   e.g. 1000,10000,100000 1024:f32,1024:i8
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(new URL('../../../packages/control-plane-api/package.json', import.meta.url));
const { Miniflare } = require('miniflare');
const sizes = (process.argv[2] ?? '1000,10000,100000').split(',').map(Number);
const shapes = (process.argv[3] ?? '1024:f32,1024:i8,384:f32').split(',').map((s) => { const [d, k] = s.split(':'); return { dim: Number(d), kind: k }; });
const persist = mkdtempSync(join(tmpdir(), 'k57-'));
const mf = new Miniflare({
  modules: true,
  scriptPath: fileURLToPath(new URL('./worker.mjs', import.meta.url)),
  compatibilityDate: '2025-09-01',
  durableObjects: { INDEX: { className: 'Index', useSQLite: true } },
  durableObjectsPersist: persist,
});
const call = async (scope, op, args) => {
  const t = performance.now();
  const res = await mf.dispatchFetch('http://x/', { method: 'POST', body: JSON.stringify({ scope, op, args }) });
  const body = await res.json();
  if (body.error) throw new Error(`${op}: ${body.error}`);
  return { ms: performance.now() - t, ...body };
};
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
try {
  await call('warm', 'stats', {});
  const overhead = [];
  for (let i = 0; i < 9; i++) overhead.push((await call('warm', 'stats', {})).ms);
  console.log(JSON.stringify({ host: 'workerd', overheadMsMedian: +median(overhead).toFixed(1) }));
  for (const { dim, kind } of shapes) {
    for (const n of sizes) {
      const scope = `s-${dim}-${kind}-${n}`;
      const fill = await call(scope, 'fill', { n, dim, kind });
      const runs = [];
      let last;
      for (let i = 0; i < 5; i++) { last = await call(scope, 'query', { dim, kind }); runs.push(last.ms); }
      const filtered = [];
      let lastF;
      for (let i = 0; i < 5; i++) { lastF = await call(scope, 'query', { dim, kind, only: 'k3' }); filtered.push(lastF.ms); }
      // A rebuild: every chunk deleted and written again (the model calls are counted, not made).
      // What reading every row at once holds: the shape a `toArray()` would take.
      const held = await call(scope, 'queryArray', { dim, kind }).catch((e) => ({ error: e.message }));
      const cleared = await call(scope, 'clear', {});
      const refill = await call(scope, 'fill', { n, dim, kind });
      console.log(JSON.stringify({
        host: 'workerd', dim, kind, n,
        fillMs: Math.round(fill.ms), written: fill.written, bytes: fill.size, bytesPerChunk: Math.round(fill.size / n),
        queryMsMedian: +median(runs).toFixed(1), queryMsMin: +Math.min(...runs).toFixed(1), rowsRead: last.rowsRead, seen: last.seen,
        filteredMsMedian: +median(filtered).toFixed(1), filteredRowsRead: lastF.rowsRead,
        rebuildMs: Math.round(cleared.ms + refill.ms), rebuildRowsWritten: cleared.written + refill.written,
        arrayMB: held.error ? held.error : +(held.bytes / 1048576).toFixed(1), arrayMs: held.ms ? Math.round(held.ms) : null, top3: last.top.slice(0, 3),
      }));
      await call(scope, 'clear', {});
    }
  }
} finally {
  await mf.dispose();
  rmSync(persist, { recursive: true, force: true });
}
