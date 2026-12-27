// K-57 spike: brute-force similarity over a table in a Durable Object's SQLite. Made-up vectors; no model is called.
import { DurableObject } from 'cloudflare:workers';

import { vectorOf, encode } from './vectors.mjs';

export class Index extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS chunks (
      id INTEGER PRIMARY KEY, entity TEXT NOT NULL, kind TEXT NOT NULL, vec BLOB NOT NULL)`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS chunks_kind ON chunks (kind, id)');
  }
  /** `n` chunks at `dim`, ten entity kinds round robin, written in batches of 500 in one transaction each. */
  fill({ n, dim, kind, from = 0 }) {
    let written = 0;
    for (let start = from; start < from + n; start += 500) {
      this.ctx.storage.transactionSync(() => {
        for (let i = start; i < Math.min(from + n, start + 500); i++) {
          const c = this.sql.exec('INSERT INTO chunks (id, entity, kind, vec) VALUES (?, ?, ?, ?)',
            i + 1, `e${i}`, `k${i % 10}`, encode(vectorOf(i + 1, dim), kind));
          written += c.rowsWritten;
        }
      });
    }
    return { written, size: this.ctx.storage.sql.databaseSize };
  }
  clear() {
    const c = this.sql.exec('DELETE FROM chunks');
    return { written: c.rowsWritten, size: this.ctx.storage.sql.databaseSize };
  }
  /** Top `k` by dot product, streaming the cursor: one row held at a time, plus the k best. */
  query({ dim, kind, k = 10, only }) {
    const q = vectorOf(987654321, dim);
    const qi = kind === 'i8' ? new Int8Array(encode(q, 'i8')) : null;
    const best = [];
    const cursor = only
      ? this.sql.exec('SELECT id, vec FROM chunks WHERE kind = ?', only)
      : this.sql.exec('SELECT id, vec FROM chunks');
    let seen = 0;
    for (const row of cursor) {
      seen++;
      let s = 0;
      if (kind === 'f32') {
        const v = new Float32Array(row.vec);
        for (let i = 0; i < dim; i++) s += v[i] * q[i];
      } else {
        const v = new Int8Array(row.vec);
        for (let i = 0; i < dim; i++) s += v[i] * qi[i];
      }
      if (best.length < k) { best.push([s, row.id]); best.sort((a, b) => a[0] - b[0]); }
      else if (s > best[0][0]) { best[0] = [s, row.id]; best.sort((a, b) => a[0] - b[0]); }
    }
    return { seen, rowsRead: cursor.rowsRead, top: best.reverse().map((b) => b[1]) };
  }
  /** The same read, materialized first: what a `toArray()` holds at once. */
  queryArray({ dim, kind }) {
    const rows = this.sql.exec('SELECT id, vec FROM chunks').toArray();
    let bytes = 0;
    for (const r of rows) bytes += r.vec.byteLength;
    return { rows: rows.length, bytes };
  }
  stats() {
    return { size: this.ctx.storage.sql.databaseSize, count: this.sql.exec('SELECT count(*) AS n FROM chunks').one().n };
  }
}

export default {
  async fetch(req, env) {
    const { scope, op, args } = await req.json();
    const stub = env.INDEX.get(env.INDEX.idFromName(scope));
    try {
      return Response.json(await stub[op](args));
    } catch (e) {
      return Response.json({ error: String(e?.message ?? e) }, { status: 500 });
    }
  },
};
