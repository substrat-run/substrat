import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { scopeId, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * The pre-promote snapshot (`snapshotScopeLocal`, behind a vertical's `/internal/snapshot`) pages
 * its copy with #2450's verbs. It used to read the whole dump out of the source in one call and load
 * it into the fork in another, so a scope larger than an object's memory failed the promote that
 * asked for it. Every call the host makes to a scope object is recorded here: no call may carry the
 * whole dump, and the fork must still equal its source.
 */
const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));

const ROWS = 40;
const notes: ScopeDumpTable = {
  name: 'sp_notes',
  ddl: 'CREATE TABLE sp_notes (id TEXT, body TEXT)',
  columns: ['id', 'body'],
  objects: [],
  rows: Array.from({ length: ROWS }, (_, i) => [`n${i}`, `body ${i} `.repeat(10)]),
};

/** A table with a VIRTUAL and a STORED generated column: its pages carry what it stores, and the fork computes the rest. */
const gen: ScopeDumpTable = {
  name: 'sp_gen',
  ddl: `CREATE TABLE sp_gen (id TEXT PRIMARY KEY, n INTEGER NOT NULL, dbl INTEGER GENERATED ALWAYS AS (n * 2) VIRTUAL, tag TEXT GENERATED ALWAYS AS ('t' || id) STORED)`,
  columns: ['id', 'n'],
  objects: [],
  rows: Array.from({ length: ROWS }, (_, i) => [`g${i}`, i]),
};

type Call = { method: string; args: unknown[] };
type TestStub = { testSql(query: string, ...bindings: unknown[]): Promise<Record<string, unknown>[]> };

/**
 * `ns`, with every call to one of its objects recorded in `calls`, and `after` run once each call
 * has answered. Each method is called on the stub itself, never detached or bound (workerd).
 */
const recorded = (
  ns: DurableObjectNamespace,
  calls: Call[],
  after: (call: Call, answer: unknown) => Promise<void> = async () => undefined,
): DurableObjectNamespace =>
  ({
    idFromName: (name: string) => ns.idFromName(name),
    idFromString: (id: string) => ns.idFromString(id),
    get: (id: DurableObjectId) => {
      const stub = ns.get(id) as unknown as Record<string | symbol, (...a: unknown[]) => Promise<unknown>>;
      return new Proxy(stub, {
        get(s, method) {
          if (typeof method !== 'string' || method === 'then') return Reflect.get(s, method, s);
          return async (...args: unknown[]) => {
            const call = { method, args };
            calls.push(call);
            const answer = await s[method]!(...args);
            await after(call, answer);
            return answer;
          };
        },
      });
    },
  }) as unknown as DurableObjectNamespace;

describe('a pre-promote snapshot is paged, never one whole dump (#2450)', () => {
  let seeding: CloudflareScopeHost;
  beforeAll(async () => {
    await warmControlPlane(env.PC_CONTROL_PLANE);
    seeding = new CloudflareScopeHost({ scope: env.PC_V1_SCOPE, controlPlane: env.PC_CONTROL_PLANE, secretBox });
  });

  const sql = (sid: ScopeId, query: string, ...bindings: unknown[]) =>
    (env.PC_V1_SCOPE.get(env.PC_V1_SCOPE.idFromName(sid)) as unknown as TestStub).testSql(query, ...bindings);
  const seed = async (): Promise<ScopeId> => {
    const sid = scopeId.parse(ulid());
    await seeding.restoreScopeLocal(sid, [notes], { sourceScopeId: sid });
    return sid;
  };
  const rowsOf = async (sid: ScopeId) =>
    ((await seeding.exportScopeLocal(sid)).find((t) => t.name === 'sp_notes')?.rows ?? []).map((r) => JSON.stringify(r)).sort();
  const hostOver = (calls: Call[], after?: (call: Call, answer: unknown) => Promise<void>) =>
    new CloudflareScopeHost({ scope: recorded(env.PC_V1_SCOPE, calls, after), controlPlane: env.PC_CONTROL_PLANE, secretBox });

  it('copies the source a page at a time, and no call carries the whole dump', async () => {
    const source = await seed();
    const fork = scopeId.parse(ulid());
    const calls: Call[] = [];
    const out = await hostOver(calls).snapshotScopeLocal(source, fork, undefined, { maxBytes: 600 });

    expect(calls.map((c) => c.method)).not.toContain('exportDump');
    expect(calls.map((c) => c.method)).not.toContain('importDump');
    const staged = calls
      .filter((c) => c.method === 'stageDumpPage')
      .map((c) => (c.args[2] as { name: string; rows: unknown[] }[]).find((t) => t.name === 'sp_notes')?.rows.length ?? 0);
    expect(out.pages).toBe(staged.length);
    expect(staged.length).toBeGreaterThan(2);
    expect(Math.max(...staged)).toBeLessThan(ROWS);
    expect(staged.reduce((a, b) => a + b, 0)).toBe(ROWS);
    expect(calls.filter((c) => c.method === 'commitStagedDumpChecked')).toHaveLength(1);
    expect(await rowsOf(fork)).toEqual(await rowsOf(source));
  });

  it('carries a write the source took between its pages, and leaves no capture or stage behind', async () => {
    const source = await seed();
    const fork = scopeId.parse(ulid());
    let wrote = false;
    const calls: Call[] = [];
    const host = hostOver(calls, async (call) => {
      // Once the first page is read: a row already paged changes, and one is added.
      if (call.method === 'exportDumpPage' && call.args[0] === null && !wrote) {
        wrote = true;
        await sql(source, `UPDATE sp_notes SET body = 'changed' WHERE id = 'n0'`);
        await sql(source, `INSERT INTO sp_notes (id, body) VALUES ('n-late', 'late')`);
      }
    });
    await host.snapshotScopeLocal(source, fork, undefined, { maxBytes: 600 });

    expect(wrote).toBe(true);
    // Caught up in one attempt, not read again at a quiet moment: one first page, changes staged.
    expect(calls.filter((c) => c.method === 'exportDumpPage' && c.args[0] === null)).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'stageDumpChanges').length).toBeGreaterThan(0);
    const copied = await rowsOf(fork);
    expect(copied).toEqual(await rowsOf(source));
    expect(copied).toContain(JSON.stringify(['n0', 'changed']));
    expect(copied).toContain(JSON.stringify(['n-late', 'late']));
    const left = async (sid: ScopeId) =>
      (await sql(sid, `SELECT name FROM sqlite_master WHERE name GLOB '_substrat_capture*' OR name GLOB '_substrat_stage*'`)).map((r) => r.name);
    expect(await left(source)).toEqual([]);
    expect(await left(fork)).toEqual([]);
  });

  it('copies a table with generated columns, its pages and its caught-up changes carrying the stored columns only', async () => {
    const source = scopeId.parse(ulid());
    await seeding.restoreScopeLocal(source, [notes, gen], { sourceScopeId: source });
    const fork = scopeId.parse(ulid());
    let wrote = false;
    const calls: Call[] = [];
    const host = hostOver(calls, async (call) => {
      if (call.method === 'exportDumpPage' && call.args[0] === null && !wrote) {
        wrote = true;
        await sql(source, `UPDATE sp_gen SET n = 100 WHERE id = 'g0'`);
        await sql(source, `INSERT INTO sp_gen (id, n) VALUES ('g-late', 7)`);
      }
    });
    await host.snapshotScopeLocal(source, fork, undefined, { maxBytes: 600 });

    expect(wrote).toBe(true);
    const carried = calls
      .filter((c) => c.method === 'stageDumpPage' || c.method === 'stageDumpChanges')
      .flatMap((c) => c.args[2] as { name: string; columns: string[] }[])
      .filter((t) => t.name === 'sp_gen');
    expect(carried.length).toBeGreaterThan(1);
    for (const t of carried) expect(t.columns).toEqual(['id', 'n']);
    const read = (sid: ScopeId) => sql(sid, `SELECT id, n, dbl, tag FROM sp_gen ORDER BY id`);
    const copied = await read(fork);
    expect(copied).toEqual(await read(source));
    expect(copied).toContainEqual({ id: 'g0', n: 100, dbl: 200, tag: 'tg0' });
    expect(copied).toContainEqual({ id: 'g-late', n: 7, dbl: 14, tag: 'tg-late' });
  });

  it('loads in pieces a dump that still names the generated columns, taking their values from the table', async () => {
    const sid = scopeId.parse(ulid());
    await seeding.restoreScopeLocal(sid, [notes, gen], { sourceScopeId: sid });
    const stub = env.PC_V1_SCOPE.get(env.PC_V1_SCOPE.idFromName(sid)) as unknown as {
      exportDump(): Promise<ScopeDumpTable[]>;
      stageDumpPage(stageId: string, seq: number, tables: unknown[]): Promise<{ failure?: unknown }>;
      loadStagedStep(stageId: string, dest: string, opts: { sourceScopeId: string }): Promise<{ refused?: unknown; done?: true }>;
    };
    // Written before dumps left generated columns out: they are named, with values that are wrong.
    const old = (await stub.exportDump()).map((t) =>
      t.name === 'sp_gen' ? { ...t, columns: [...t.columns, 'dbl', 'tag'], rows: t.rows.map((r) => [...r, -1, 'stale']) } : t,
    );
    const stageId = ulid();
    expect((await stub.stageDumpPage(stageId, 0, old)).failure).toBeUndefined();
    let step: { refused?: unknown; done?: true } = {};
    for (let i = 0; i < 100 && !step.done; i++) {
      step = await stub.loadStagedStep(stageId, sid, { sourceScopeId: sid });
      expect(step.refused).toBe(false);
    }
    expect(step.done).toBe(true);
    expect(await sql(sid, `SELECT id, n, dbl, tag FROM sp_gen WHERE id = 'g3'`)).toEqual([{ id: 'g3', n: 3, dbl: 6, tag: 'tg3' }]);
  });

  it('keeps a view through a paged copy that took a write between its pages: the views are judged on the merged tables', async () => {
    const source = await seed();
    await sql(source, 'CREATE VIEW sp_view AS SELECT id FROM sp_notes');
    const fork = scopeId.parse(ulid());
    let wrote = false;
    const host = hostOver([], async (call) => {
      if (call.method === 'exportDumpPage' && call.args[0] === null && !wrote) {
        wrote = true;
        await sql(source, `INSERT INTO sp_notes (id, body) VALUES ('n-late', 'late')`);
      }
    });
    const out = await host.snapshotScopeLocal(source, fork, undefined, { maxBytes: 600 });
    expect(wrote).toBe(true);
    expect(out.pages).toBeGreaterThan(2);
    expect((await sql(fork, `SELECT name FROM sqlite_master WHERE type = 'view'`)).map((r) => r.name)).toEqual(['sp_view']);
    expect((await sql(fork, `SELECT COUNT(*) AS n FROM sp_view`))[0]?.n).toBe(ROWS + 1);
  });

  it('copies past a trigger that writes, and its answer names it; a guard is put back', async () => {
    const source = await seed();
    await sql(source, `CREATE TRIGGER sp_guard BEFORE INSERT ON sp_notes BEGIN SELECT RAISE(ABORT, 'no id') WHERE NEW.id IS NULL; END`);
    await sql(source, `CREATE TRIGGER sp_log AFTER INSERT ON sp_notes BEGIN SELECT RAISE(ABORT, 'empty') WHERE NEW.id = ''; UPDATE sp_notes SET body = body WHERE 0; END`);
    const fork = scopeId.parse(ulid());
    const out = await hostOver([]).snapshotScopeLocal(source, fork, undefined, { maxBytes: 600 });

    expect(out.skippedObjects).toEqual(['sp_log']);
    const triggers = (await sql(fork, `SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'sp_notes' ORDER BY name`)).map((r) => r.name);
    expect(triggers).toEqual(['sp_guard']);
    expect(await rowsOf(fork)).toEqual(await rowsOf(source));
  });
});
