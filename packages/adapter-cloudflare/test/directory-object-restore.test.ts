import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { tenantOwnerOf, ulid } from '@substrat-run/kernel';
import type { ControlPlaneDO } from '../src/control-plane-do.js';
import type { ExportReader } from '../src/directory-object-restore.js';
import { tenantDirectoryStub, type TenantDirectoryDO } from '../src/directory-objects.js';
import { exported, memoryBucket } from './directory-object-export-fixture.js';
import { insertOf, NOW, seed } from './directory-split-fixture.js';

/**
 * D-78: one tenant's directory object restored from its own export into a fresh object under a new
 * epoch. The export is the real one, written to a bucket in memory and read back from it. A fresh object
 * is one at another address here, since a test cannot empty the tenant's own without restarting it.
 */
/** The object reading its `global` tenant's exports from `bucket`, and no other jurisdiction's. */
const reading = (stub: DurableObjectStub<TenantDirectoryDO>, bucket: ExportReader) =>
  runInDurableObject(stub, (instance) => void Object.assign(instance, { exportReader: (j: string) => (j === 'global' ? bucket : null) }));

const freshObject = () => env.TENANT_DIRECTORY.get(env.TENANT_DIRECTORY.idFromName(`fresh-${ulid()}`)) as DurableObjectStub<TenantDirectoryDO>;

async function aTenantExported() {
  const tenantId = ulid();
  const scopeId = ulid();
  const crossingId = ulid();
  const bucket = memoryBucket();
  const source = tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
  await runInDurableObject(source, (instance, state) => {
    const sql = state.storage.sql;
    instance.recordCrossing(tenantOwnerOf(tenantId), 'global', {
      crossingId, kind: 'test', namespace: 'hostname', key: `${crossingId.toLowerCase()}.example`, holder: tenantId,
    });
    insertOf(sql, 'tenants', { tenant_id: tenantId, slug: `r-${tenantId.toLowerCase()}`, name: 'Restored', status: 'active', created_at: NOW });
    insertOf(sql, 'scopes', { scope_id: scopeId, tenant_id: tenantId, status: 'active', jurisdiction: 'global', created_at: NOW });
    for (const subject of ['kept', 'erased-since']) {
      sql.exec(`INSERT INTO _substrat_subject_keys (scope_id, subject_id, tenant_id, key_id, wrapped_dek, created_at) VALUES (?, ?, ?, 'k', 'dek', ?)`, scopeId, subject, tenantId, NOW);
    }
    sql.exec(`INSERT INTO lifecycle_revisions (subject, revision) VALUES ('directory:epoch', 7), (?, 3)`, `scope:${scopeId}`);
    // What says how THIS object stands with others, and its logs: none of it may reach another object.
    sql.exec(`INSERT INTO directory_mirror_owed_seq (id, seq) VALUES (1, 2)`);
    sql.exec(`INSERT INTO directory_mirror_releases (namespace, claim_key, claim_id, tombstone, recorded_at) VALUES ('hostname', 'x', 'y', 0, ?)`, NOW);
  });
  return { tenantId, scopeId, crossingId, bucket, source, key: await exported(source, tenantId, bucket) };
}

const keysOf = (state: DurableObjectState) =>
  state.storage.sql.exec('SELECT subject_id, wrapped_dek, shredded_at FROM _substrat_subject_keys ORDER BY subject_id').toArray()
    .map((r) => [r.subject_id, r.wrapped_dek, r.shredded_at]);

describe('a tenant’s directory object restored from its export (D-78)', () => {
  it('loads the tenant’s rows and crossings into a fresh object, under a later epoch, and none of the old object’s own standing', async () => {
    const { tenantId, scopeId, crossingId, bucket, key } = await aTenantExported();
    const fresh = freshObject();
    await reading(fresh, bucket);
    const owner = tenantOwnerOf(tenantId);
    expect(await fresh.exports(owner, 'global', tenantId)).toEqual([key]);
    const asked = Date.now();
    const out = await fresh.restoreExport(owner, 'global', tenantId, { key, owedAbove: 9, erased: [{ scopeId, subjectId: 'erased-since', at: NOW }] });
    expect(out).toMatchObject({ key, rows: { tenants: 1, scopes: 1, lifecycle_revisions: 2, _substrat_directory_crossings: 1 } });
    expect(out.epoch).toBeGreaterThanOrEqual(asked);
    await runInDurableObject(fresh, (instance, state) => {
      const all = (q: string) => state.storage.sql.exec(q).toArray();
      expect(all('SELECT tenant_id, name FROM tenants')).toEqual([{ tenant_id: tenantId, name: 'Restored' }]);
      expect(all('SELECT scope_id FROM scopes')).toEqual([{ scope_id: scopeId }]);
      expect(all('SELECT subject, revision FROM lifecycle_revisions ORDER BY subject')).toEqual([
        { subject: 'directory:epoch', revision: out.epoch }, { subject: `scope:${scopeId}`, revision: 3 },
      ]);
      // Erased after the export was taken: the working key in it does not come back.
      expect(keysOf(state)).toEqual([['erased-since', null, NOW], ['kept', 'dek', null]]);
      expect(instance.crossing(owner, 'global', crossingId)).toMatchObject({ state: 'intent' });
      expect(all('SELECT seq FROM directory_mirror_owed_seq')).toEqual([{ seq: 9 }]);
      expect(all('SELECT * FROM directory_mirror_releases')).toEqual([]);
    });

    // It holds rows now: refused without force; with it, what the export lacks is gone.
    await expect(() => fresh.restoreExport(owner, 'global', tenantId, { key, owedAbove: 0, erased: [] })).rejects.toThrow(/holds rows \(.+\): force/);
    await runInDurableObject(fresh, (_i, state) =>
      insertOf(state.storage.sql, 'scopes', { scope_id: ulid(), tenant_id: tenantId, status: 'active', jurisdiction: 'global', created_at: NOW }),
    );
    const again = await fresh.restoreExport(owner, 'global', tenantId, { key, force: true, owedAbove: 0, erased: [] });
    expect(again.epoch).toBeGreaterThan(out.epoch);
    await runInDurableObject(fresh, (_i, state) => {
      expect(state.storage.sql.exec('SELECT scope_id FROM scopes').toArray()).toEqual([{ scope_id: scopeId }]);
      // The object's own erasures hold as well as the ones it is told of.
      expect(keysOf(state)).toEqual([['erased-since', null, NOW], ['kept', 'dek', null]]);
      // Never below a number the object has used.
      expect(state.storage.sql.exec('SELECT seq FROM directory_mirror_owed_seq').toArray()).toEqual([{ seq: 9 }]);
    });
  });

  it('refuses another tenant’s export, data it has no place for, and an object that still owes the directory, changing nothing', async () => {
    const { tenantId, bucket, key } = await aTenantExported();
    const fresh = freshObject();
    await reading(fresh, bucket);
    const owner = tenantOwnerOf(tenantId);
    const restore = (k: string, o = owner, t = tenantId) => () => fresh.restoreExport(o, 'global', t, { key: k, owedAbove: 0, erased: [] });
    const other = ulid();
    await expect(restore(key, tenantOwnerOf(other), other)).rejects.toThrow('another object’s');
    await expect(restore('directory/2026.json')).rejects.toThrow('not an export’s key');
    await expect(restore(key.replace(/\d+\.json/, '99.json'))).rejects.toThrow('no export has that key');

    /** The export, edited and put back under a key of its own. */
    const edited = async (name: string, edit: (body: { tenantId: string; tables: { name: string; columns: string[]; rows: unknown[][] }[] }) => void) => {
      const body = JSON.parse(await new Response((await bucket.get(key))!.pipeThrough(new DecompressionStream('gzip'))).text());
      edit(body);
      const at = key.replace(/\d+\.json/, `${name}.json`);
      bucket.bodies.set(at, await new Response(new Blob([JSON.stringify(body)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
      return at;
    };
    await expect(restore(await edited('1001', (b) => (b.tenantId = other)))).rejects.toThrow('names another object');
    await expect(restore(await edited('1002', (b) => b.tables.push({ name: 'gone_table', columns: ['a'], rows: [[1]] })))).rejects.toThrow('gone_table, which this object does not have');
    const withColumn = (value: unknown) => (b: Parameters<Parameters<typeof edited>[1]>[0]) => {
      const t = b.tables.find((x) => x.name === 'tenants')!;
      t.columns.push('gone_column');
      t.rows.forEach((r) => r.push(value));
    };
    await expect(restore(await edited('1003', withColumn('kept')))).rejects.toThrow('tenants.gone_column, which this object does not have');
    await runInDurableObject(fresh, (_i, state) => {
      expect(state.storage.sql.exec('SELECT 1 FROM tenants').toArray()).toEqual([]);
      state.storage.sql.exec(`INSERT INTO directory_mirror_owed (seq, changes, at) VALUES (1, '[]', ?)`, NOW);
    });
    await expect(() => fresh.restoreExport(owner, 'global', tenantId, { key, force: true, owedAbove: 0, erased: [] })).rejects.toThrow('still owes the directory');
    await runInDurableObject(fresh, (_i, state) => void state.storage.sql.exec('DELETE FROM directory_mirror_owed'));
    // An empty column this object no longer has loses nothing.
    expect(await restore(await edited('1004', withColumn(null)))()).toMatchObject({ rows: { tenants: 1 } });
  });

  // K-69 step 6: the storage gauge's samples became lake data sets, which no new export carries (D-78). An
  // export written before that holds them, and it still restores whole.
  it('loads the storage samples inside retention that an export from before they left for the lake still holds', async () => {
    const { tenantId, scopeId, bucket, source, key } = await aTenantExported();
    // Inside retention whenever the test runs.
    const today = new Date().toISOString().slice(0, 10);
    const sample = await runInDurableObject(source, (_i, state) => {
      const sql = state.storage.sql;
      sql.exec(`INSERT INTO _substrat_scope_storage (scope_id, tenant_id, day, bytes, read_at) VALUES (?, ?, ?, 42, ?)`, scopeId, tenantId, today, NOW);
      const row = sql.exec(`SELECT * FROM _substrat_scope_storage WHERE scope_id = ?`, scopeId).toArray()[0]!;
      return { columns: Object.keys(row), values: Object.values(row) };
    });
    const body = JSON.parse(await new Response((await bucket.get(key))!.pipeThrough(new DecompressionStream('gzip'))).text()) as {
      tables: { name: string; columns: string[]; rows: unknown[][] }[];
    };
    expect(body.tables.map((t) => t.name)).not.toContain('_substrat_scope_storage');
    // One sample past retention, which the directory may have pruned since: a restore never brings it back.
    const expired = sample.values.map((v, at) => (sample.columns[at] === 'day' ? '2000-01-01' : v));
    body.tables.push({ name: '_substrat_scope_storage', columns: sample.columns, rows: [sample.values, expired] });
    const older = key.replace(/\d+\.json/, '2001.json');
    bucket.bodies.set(older, await new Response(new Blob([JSON.stringify(body)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());

    const fresh = freshObject();
    await reading(fresh, bucket);
    // Samples the object holds would be replaced, so a restore without force refuses them as it does any held row.
    await runInDurableObject(fresh, (_i, state) => {
      state.storage.sql.exec(`INSERT INTO _substrat_scope_storage (scope_id, tenant_id, day, bytes, read_at) VALUES (?, ?, '2026-01-03', 7, ?)`, scopeId, tenantId, NOW);
    });
    await expect(() => fresh.restoreExport(tenantOwnerOf(tenantId), 'global', tenantId, { key: older, owedAbove: 0, erased: [] })).rejects.toThrow(
      /holds rows \(_substrat_scope_storage\)/,
    );
    const out = await fresh.restoreExport(tenantOwnerOf(tenantId), 'global', tenantId, { key: older, owedAbove: 0, erased: [], force: true });
    expect(out).toMatchObject({ rows: { _substrat_scope_storage: 1 } });
    await runInDurableObject(fresh, (_i, state) => {
      expect(state.storage.sql.exec('SELECT day, bytes FROM _substrat_scope_storage WHERE scope_id = ?', scopeId).toArray()).toEqual([{ day: today, bytes: 42 }]);
    });
  });

  it('the directory audits a restore before it acts, and refuses the registry, an unknown tenant and one cut over, also with force', async () => {
    const { tenantId, bucket, source, key } = await aTenantExported();
    // The test namespace is untyped; the class it is bound to is the directory.
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`restore-${ulid()}`)) as unknown as DurableObjectStub<ControlPlaneDO>;
    const inDirectory = <T>(fn: (sql: SqlStorage) => T) => runInDurableObject(directory, (_i, state) => fn(state.storage.sql));
    const audits = () => inDirectory((sql) => sql.exec(`SELECT tenant_id, after FROM _substrat_admin_log WHERE action = 'restoreDirectoryObject'`).toArray());
    expect(await directory.restoreDirectoryObject('registry', { key }, 'staff')).toEqual({ refused: expect.stringContaining('the registry is rewound') });
    expect(await directory.restoreDirectoryObject(tenantId, { key }, 'staff')).toEqual({ refused: expect.stringContaining('unknown tenant') });
    await inDirectory((sql) => {
      insertOf(sql, 'tenants', { tenant_id: tenantId, slug: `r-${tenantId.toLowerCase()}`, name: 'R', status: 'active', created_at: NOW });
      // The cut-over flag as the directory keeps it (`directory-cutover.ts`).
      sql.exec(`CREATE TABLE IF NOT EXISTS directory_mirror_cutover (
        tenant_id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('on', 'draining', 'off')), since_version INTEGER NOT NULL,
        applied_seq INTEGER NOT NULL DEFAULT 0, verified_at TEXT, changed_at TEXT NOT NULL, changed_by TEXT NOT NULL,
        recorded_version INTEGER, tables TEXT)`);
      sql.exec(`INSERT INTO directory_mirror_cutover (tenant_id, state, since_version, applied_seq, changed_at, changed_by) VALUES (?, 'draining', 1, 40, ?, 'staff')`, tenantId, NOW);
    });
    expect(await directory.restoreDirectoryObject(tenantId, { key, force: true }, 'staff')).toEqual({ refused: expect.stringContaining('is cut over (draining)') });
    expect(await audits()).toEqual([]);

    await inDirectory((sql) => void sql.exec(`UPDATE directory_mirror_cutover SET state = 'off' WHERE tenant_id = ?`, tenantId));
    expect(await directory.restoreDirectoryObject(tenantId, { key, force: true }, 'staff')).toEqual({ refused: 'no bucket with exports is bound' });
    expect(await audits()).toEqual([{ tenant_id: tenantId, after: JSON.stringify({ object: 'tenant', key, force: true }) }]);

    await reading(source, bucket);
    expect(await directory.directoryObjectExports(tenantId)).toEqual({ exports: [key] });
    // This directory runs no backfill, so nothing will send what it wrote after the export, and the answer says so.
    expect(await directory.restoreDirectoryObject(tenantId, { key, force: true }, 'staff')).toMatchObject({
      key, rows: { tenants: 1 }, refill: { asked: false, why: expect.stringContaining('DIRECTORY_BACKFILL') },
    });
    // Above the last write the directory applied, so the object's next one is not taken for an old one.
    expect(await runInDurableObject(source, (_i, state) => state.storage.sql.exec('SELECT seq FROM directory_mirror_owed_seq').toArray())).toEqual([{ seq: 40 }]);
  });

  // A tenant created after the backfill's run finished is carried by the dual-write alone, so the run never
  // recorded it: its restore must still have the backfill send what the directory wrote after the export.
  it('the backfill sends again what the directory wrote after the export, also for a tenant its finished run never reached', async () => {
    const directory = env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(`restore-refill-${ulid()}`)) as unknown as DurableObjectStub<ControlPlaneDO>;
    const inDirectory = <T>(fn: (sql: SqlStorage) => T) => runInDurableObject(directory, (_i, state) => fn(state.storage.sql));
    await inDirectory((sql) => void seed(sql));
    await directory.settleDirectoryBackfill();
    expect(await directory.directoryBackfillStatus()).toMatchObject({ phase: 'done', filled: 3 });

    const tenantId = ulid();
    await inDirectory((sql) => insertOf(sql, 'tenants', { tenant_id: tenantId, slug: `r-${tenantId.toLowerCase()}`, name: 'R', status: 'active', created_at: NOW }));
    await directory.settleDirectoryMirror();
    const object = tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
    const bucket = memoryBucket();
    const key = await exported(object, tenantId, bucket);
    // Written after the export: the dual-write carries them to the object, and the restore takes them back.
    const orgs = [ulid(), ulid()].sort();
    await inDirectory((sql) => {
      for (const org of orgs) sql.exec(`INSERT INTO orgs (org_id, tenant_id, slug, name, created_at) VALUES (?, ?, ?, 'O', ?)`, org, tenantId, `o-${org.toLowerCase()}`, NOW);
    });
    await directory.settleDirectoryMirror();
    const orgsInObject = () => runInDurableObject(object, (_i, state) => state.storage.sql.exec('SELECT org_id FROM orgs ORDER BY org_id').toArray().map((r) => r.org_id));
    expect(await orgsInObject()).toEqual(orgs);

    await reading(object, bucket);
    expect(await directory.restoreDirectoryObject(tenantId, { key, force: true }, 'staff')).toMatchObject({
      key, rows: { tenants: 1 }, refill: { asked: true, tables: expect.arrayContaining(['orgs']) },
    });
    expect(await orgsInObject()).toEqual([]);
    await directory.settleDirectoryBackfill();
    expect(await orgsInObject()).toEqual(orgs);
    expect(await directory.directoryBackfillStatus()).toMatchObject({ phase: 'done', filled: 4, failing: 0 });

    // With the mirror stopped, the refill is recorded but no pass runs: the answer says so, and what lifts it.
    expect(await directory.setDirectoryMirrorStopped(true, 'staff')).not.toHaveProperty('refused');
    await reading(object, bucket);
    expect(await directory.restoreDirectoryObject(tenantId, { key, force: true }, 'staff')).toMatchObject({
      refill: { asked: false, why: expect.stringContaining('POST /api/directory-split/mirror {"to": "resume"}') },
    });
    await directory.settleDirectoryBackfill();
    expect(await orgsInObject()).toEqual([]);
    expect(await directory.setDirectoryMirrorStopped(false, 'staff')).not.toHaveProperty('refused');
    await directory.settleDirectoryBackfill();
    expect(await orgsInObject()).toEqual(orgs);
  });
});
