// The platform's read of an older app's indexes and triggers (#2820's fill): a failure is not "cannot say",
// paging survives an object dropped between pages, and a schema change during a whole export is read again.
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { VerticalClient } from '../src/vertical-client.js';

const S = 'scope-a' as never;

/** An app from before carried objects: its export names no objects, and it answers the query from `db`. */
function oldApp(db: Database.Database, onQuery: (call: number) => Response | void = () => {}) {
  let call = 0;
  return new VerticalClient({
    platformSecret: 'secret',
    fetch: async (url, init) => {
      if (new URL(String(url)).pathname === '/internal/export') {
        const names = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).pluck().all() as string[];
        return Response.json(names.map((name) => ({ name, ddl: `CREATE TABLE ${name} (id)`, columns: ['id'], rows: [] })));
      }
      const early = onQuery(call++);
      if (early) return early;
      const stmt = db.prepare((JSON.parse(String(init?.body)) as { sql: string }).sql);
      return Response.json({ columns: stmt.columns().map((c) => c.name), rows: stmt.raw().all(), truncated: false });
    },
  });
}

const objectNames = (tables: { objects?: { name: string }[] }[]) => tables.flatMap((t) => t.objects?.map((o) => o.name) ?? []);

describe('reading an older app\'s objects', () => {
  it('throws on a failed read, and leaves the dump as it was only when the app refuses the query', async () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE t1 (id); CREATE UNIQUE INDEX t1_id ON t1 (id)');
    const failed = oldApp(db, () => new Response('busy', { status: 503 }));
    await expect(failed.exportScope(S)).rejects.toBeInstanceOf(ControlPlaneError);
    const refused = await oldApp(db, () => new Response('no', { status: 404 })).exportScope(S);
    expect(refused.map((t) => t.objects)).toEqual([undefined]);
  });

  it('pages by rowid, so an object dropped between two pages moves no other one past the cursor', async () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE t1 (id)');
    for (let i = 0; i < 250; i++) db.exec(`CREATE INDEX i${String(i).padStart(3, '0')} ON t1 (id)`);
    db.exec('CREATE TABLE t2 (id); CREATE UNIQUE INDEX t2_id ON t2 (id)');
    // The second query is the second page of the first read: drop an object the first page carried.
    const tables = await oldApp(db, (call) => { if (call === 1) db.exec('DROP INDEX i000'); }).exportScope(S);
    expect(objectNames(tables)).toEqual(expect.arrayContaining(['i199', 'i200', 'i249', 't2_id']));
  });

  it('reads the export again when a migration ran between the reads around it', async () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE t1 (id)');
    // The reads before and after the first export differ; the second pair agrees.
    const tables = await oldApp(db, (call) => { if (call === 1) db.exec('CREATE INDEX t1_late ON t1 (id)'); }).exportScope(S);
    expect(objectNames(tables)).toEqual(['t1_late']);
  });
});
