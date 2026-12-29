/**
 * A load in pieces (`loadStagedStep`, the scope move's load) turns foreign keys off for each piece of rows.
 * The piece writes in a transaction of its own, and they are on again, read back, once it has committed (the
 * pragma does nothing inside a transaction); no other call runs on the object in between. Each case reads
 * them in a later call.
 *
 * One scope, loaded once in `beforeAll` from its own dump: two signups (the erasure deletes a subject's row)
 * and a table of its own whose rows cascade from them. Each case asserts on rows no other case touches.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { dataSubjectId, platformActorId, principalId, scopeId, tenantId, type ScopeDumpTable } from '@substrat-run/contracts';
import { ulid, UNSAFE_allowAllChecker, webCryptoSecretBox } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

const host = new CloudflareScopeHost({
  scope: env.SCOPE,
  controlPlane: env.CONTROL_PLANE,
  secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  checker: UNSAFE_allowAllChecker,
});
const staff = platformActorId.parse(ulid());
const alice = principalId.parse(ulid());
const t = tenantId.parse(ulid());
const s = scopeId.parse(ulid());
const [erased, deleted, kept] = [dataSubjectId.parse(ulid()), dataSubjectId.parse(ulid()), dataSubjectId.parse(ulid())];

type Row = Record<string, SqlStorageValue>;
const inScope = <T>(fn: (sql: SqlStorage) => T, scope: string = s) =>
  runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(scope)), (_i, state) => fn(state.storage.sql));
/** Foreign keys as a call on `scope` reads them, and whether it may insert a row naming a signup nobody holds. */
const probe = (scope: string) =>
  inScope((sql) => {
    const on = sql.exec<{ foreign_keys: number }>('PRAGMA foreign_keys').one().foreign_keys;
    try {
      sql.exec(`INSERT INTO fk_child (kind, email) VALUES ('news', 'nobody@example.test')`);
      return { on, orphan: 'accepted' };
    } catch {
      return { on, orphan: 'refused' };
    }
  }, scope);
/** `scope`'s own dump staged on it, and its load opened: the next step is a piece of rows. */
async function opened(scope: typeof s, transitionFence?: number) {
  const stageId = ulid();
  expect((await scopeDo(scope).stageDumpPage(stageId, 0, await scopeDo(scope).exportDump())).failure).toBeUndefined();
  expect((await scopeDo(scope).loadStagedStep(stageId, scope, { sourceScopeId: scope, ...(transitionFence !== undefined ? { transitionFence } : {}) })).refused).toBe(false);
  return stageId;
}
const children = (who: string) =>
  inScope((sql) => sql.exec<{ n: number }>(`SELECT count(*) AS n FROM fk_child WHERE email = ?`, `${who}@example.test`).one().n);
const scopeDo = (scope: string = s) =>
  env.SCOPE.get(env.SCOPE.idFromName(scope)) as unknown as {
    exportDump(): Promise<ScopeDumpTable[]>;
    importDump(tables: ScopeDumpTable[], destScopeId: string, opts: { sourceScopeId: string }): Promise<unknown>;
    stageDumpPage(stageId: string, seq: number, tables: unknown[]): Promise<{ failure?: unknown }>;
    loadStagedStep(
      stageId: string,
      dest: string,
      opts: { sourceScopeId: string; pieceRows?: number; transitionFence?: number },
    ): Promise<{ refused?: unknown; done?: true }>;
  };
/** Provision `scope` with three signups and the table whose rows cascade from them (`rows` per signup). */
async function seeded(scope: typeof s, rows = 2) {
  await host.provisionScope(staff, { tenantId: t, scopeId: scope, vertical: 'erasure-vertical' });
  await host.admin.activateScope(staff, t, scope);
  const stub = await host.getScope(alice, t, scope);
  for (const who of [erased, deleted, kept]) {
    await stub.invoke('erasure/put', { sql: 'INSERT INTO er_signups (id, kind, email) VALUES (?, ?, ?)', params: [who, 'news', `${who}@example.test`] });
  }
  await inScope((sql) => {
    sql.exec(
      `CREATE TABLE fk_child (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, email TEXT NOT NULL,
         FOREIGN KEY (kind, email) REFERENCES er_signups (kind, email) ON DELETE CASCADE)`,
    );
    for (const who of [erased, deleted, kept]) {
      for (let i = 0; i < rows; i++) sql.exec(`INSERT INTO fk_child (kind, email) VALUES ('news', ?)`, `${who}@example.test`);
    }
  }, scope);
}

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  await host.admin.createTenant(staff, { id: t, slug: `fk-${t.toLowerCase()}`, name: 'Foreign keys' });
  await host.admin.grantEntitlement(staff, t, 'erasure');
  await seeded(s);
  // The scope's own dump, loaded back onto it in pieces, as a move loads its target.
  const tables = await scopeDo().exportDump();
  const stageId = ulid();
  expect((await scopeDo().stageDumpPage(stageId, 0, tables)).failure).toBeUndefined();
  let step: { refused?: unknown; done?: true } = {};
  for (let i = 0; i < 50 && !step.done; i++) {
    step = await scopeDo().loadStagedStep(stageId, s, { sourceScopeId: s });
    expect(step.refused).toBe(false);
  }
  expect(step.done).toBe(true);
  expect([await children(erased), await children(deleted), await children(kept)]).toEqual([2, 2, 2]);
});

it('has foreign keys on after the load, and refuses a row naming a parent that is not there', async () => {
  expect(await inScope((sql) => sql.exec<Row>('PRAGMA foreign_keys').one())).toEqual({ foreign_keys: 1 });
  await expect(inScope((sql) => sql.exec(`INSERT INTO fk_child (kind, email) VALUES ('news', 'nobody@example.test')`))).rejects.toThrow(
    /FOREIGN KEY constraint failed/,
  );
});

it("cascades a module's delete to the rows that reference it", async () => {
  const stub = await host.getScope(alice, t, s);
  await stub.invoke('erasure/put', { sql: 'DELETE FROM er_signups WHERE id = ?', params: [deleted] });
  expect([await children(deleted), await children(kept)]).toEqual([0, 2]);
});

it('cascades an erasure that deletes the subject\'s row to the rows that reference it', async () => {
  await host.admin.shredSubject(staff, t, s, erased);
  expect([await children(erased), await children(kept)]).toEqual([0, 2]);
});

it('checks the references of a whole load that replaces a load a piece left half done', async () => {
  const other = scopeId.parse(ulid());
  await seeded(other);
  const tables = await scopeDo(other).exportDump();
  // One piece of one row, and the load is left there.
  const stageId = ulid();
  expect((await scopeDo(other).stageDumpPage(stageId, 0, tables)).failure).toBeUndefined();
  for (let i = 0; i < 2; i++) expect((await scopeDo(other).loadStagedStep(stageId, other, { sourceScopeId: other, pieceRows: 1 })).refused).toBe(false);
  // A whole load replaces it, with a row naming a signup the dump does not hold: refused at its commit, which
  // resets the object, as such a load does with foreign keys on. The row never lands.
  const orphaned = tables.map((x) => (x.name === 'fk_child' ? { ...x, rows: [...x.rows, x.columns.map((c) => (c === 'id' ? 99 : c === 'kind' ? 'news' : 'nobody@example.test'))] } : x));
  await expect(() => scopeDo(other).importDump(orphaned, other, { sourceScopeId: other })).rejects.toThrow();
  const orphans = await inScope((sql) => {
    if (sql.exec<{ n: number }>(`SELECT count(*) AS n FROM sqlite_master WHERE name = 'fk_child'`).one().n === 0) return 0;
    return sql.exec<{ n: number }>(`SELECT count(*) AS n FROM fk_child WHERE email = 'nobody@example.test'`).one().n;
  }, other);
  expect(orphans).toBe(0);
});

it('lets no other call run while a piece has foreign keys off', async () => {
  const other = scopeId.parse(ulid());
  await seeded(other, 400);
  const stageId = await opened(other);
  // Calls sent while the piece runs, spread over it: each reads foreign keys on and has its orphan refused.
  const [step, ...seen] = await Promise.all([
    scopeDo(other).loadStagedStep(stageId, other, { sourceScopeId: other }),
    ...Array.from({ length: 20 }, (_, i) => new Promise((r) => setTimeout(r, i * 2)).then(() => probe(other))),
  ]);
  expect(step.refused).toBe(false);
  expect(seen).toEqual(seen.map(() => ({ on: 1, orphan: 'refused' })));
});

it('turns foreign keys on again after a piece refused inside its transaction', async () => {
  const other = scopeId.parse(ulid());
  await seeded(other);
  const stageId = await opened(other, 5);
  // A piece under an older fence than the load's is refused inside its transaction, and writes nothing.
  expect((await scopeDo(other).loadStagedStep(stageId, other, { sourceScopeId: other, transitionFence: 4 })).refused).toBe('lapsed');
  expect(await probe(other)).toEqual({ on: 1, orphan: 'refused' });
});
