// The same measurements on the pure adapter's engine: better-sqlite3 over a file, in Node.
// node spikes/semantic-index/experiment/node.mjs [sizes] [shapes]
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vectorOf, encode } from './vectors.mjs';

const require = createRequire(new URL('../../../packages/adapter-sqlite/package.json', import.meta.url));
const Database = require('better-sqlite3');
const sizes = (process.argv[2] ?? '1000,10000,100000').split(',').map(Number);
const shapes = (process.argv[3] ?? '1024:f32,1024:i8,384:f32').split(',').map((s) => { const [d, k] = s.split(':'); return { dim: Number(d), kind: k }; });
const dir = mkdtempSync(join(tmpdir(), 'k57n-'));
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const mb = (b) => +(b / 1048576).toFixed(1);
try {
  for (const { dim, kind } of shapes) {
    for (const n of sizes) {
      const file = join(dir, `${dim}-${kind}-${n}.sqlite`);
      const db = new Database(file);
      db.pragma('journal_mode = WAL');
      db.exec('CREATE TABLE chunks (id INTEGER PRIMARY KEY, entity TEXT NOT NULL, kind TEXT NOT NULL, vec BLOB NOT NULL)');
      db.exec('CREATE INDEX chunks_kind ON chunks (kind, id)');
      const ins = db.prepare('INSERT INTO chunks (id, entity, kind, vec) VALUES (?, ?, ?, ?)');
      const fill = () => {
        for (let start = 0; start < n; start += 500) {
          db.transaction(() => {
            for (let i = start; i < Math.min(n, start + 500); i++) ins.run(i + 1, `e${i}`, `k${i % 10}`, Buffer.from(encode(vectorOf(i + 1, dim), kind)));
          })();
        }
      };
      let t = performance.now(); fill(); const fillMs = performance.now() - t;
      db.pragma('wal_checkpoint(TRUNCATE)');
      const bytes = statSync(file).size;
      const q = vectorOf(987654321, dim);
      const qi = kind === 'i8' ? new Int8Array(encode(q, 'i8')) : null;
      const all = db.prepare('SELECT id, vec FROM chunks');
      const some = db.prepare('SELECT id, vec FROM chunks WHERE kind = ?');
      const query = (only) => {
        const best = [];
        let seen = 0;
        for (const row of only ? some.iterate(only) : all.iterate()) {
          seen++;
          let s = 0;
          if (kind === 'f32') { const v = new Float32Array(row.vec.buffer, row.vec.byteOffset, dim); for (let i = 0; i < dim; i++) s += v[i] * q[i]; }
          else { const v = new Int8Array(row.vec.buffer, row.vec.byteOffset, dim); for (let i = 0; i < dim; i++) s += v[i] * qi[i]; }
          if (best.length < 10) { best.push([s, row.id]); best.sort((a, b) => a[0] - b[0]); }
          else if (s > best[0][0]) { best[0] = [s, row.id]; best.sort((a, b) => a[0] - b[0]); }
        }
        return { seen, top: best.reverse().map((b) => b[1]) };
      };
      global.gc?.();
      const heap0 = process.memoryUsage();
      const runs = []; let last;
      for (let i = 0; i < 5; i++) { t = performance.now(); last = query(); runs.push(performance.now() - t); }
      const heap1 = process.memoryUsage();
      const filtered = []; let lastF;
      for (let i = 0; i < 5; i++) { t = performance.now(); lastF = query('k3'); filtered.push(performance.now() - t); }
      t = performance.now(); db.exec('DELETE FROM chunks'); fill(); const rebuildMs = performance.now() - t;
      console.log(JSON.stringify({
        host: 'node', dim, kind, n, fillMs: Math.round(fillMs), bytes, bytesPerChunk: Math.round(bytes / n),
        queryMsMedian: +median(runs).toFixed(1), queryMsMin: +Math.min(...runs).toFixed(1), seen: last.seen,
        filteredMsMedian: +median(filtered).toFixed(1), filteredSeen: lastF.seen, rebuildMs: Math.round(rebuildMs),
        rssMB: mb(heap1.rss), heapGrowthMB: mb(heap1.heapUsed - heap0.heapUsed), top3: last.top.slice(0, 3),
      }));
      db.close();
      rmSync(file, { force: true }); rmSync(`${file}-wal`, { force: true }); rmSync(`${file}-shm`, { force: true });
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
