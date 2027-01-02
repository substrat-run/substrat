import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { REAP_CONNECTIONS_PER_UNIT, recordPassMeterDayRow, recordWokenMeterDayRows, runPlatformSweep, tenantOwnerOf, ulid, type ScopeHost } from '@substrat-run/kernel';
import { platformActorId, roleDefinition, scopeId, tenantId, upstreamReferenceMarker, type Scope } from '@substrat-run/contracts';
import { removeAtScope } from '../../control-plane-api/dist/removal-at-scope.js';
import { ControlPlaneDO } from '../src/control-plane-do.js';
import { CloudflareScopeHost } from '../src/host.js';
import { registryStub, tenantDirectoryStub } from '../src/directory-objects.js';
import { appInstallIndexStub, INSTALL_INTENTS_TABLE } from '../src/app-install-index.js';
import { CUTOVER_TABLES, recordOwedIn } from '../src/directory-cutover.js';
import { directoryMirrorTriggerSql, mirrorOwnerRowsSql, NOT_MIRRORED } from '../src/directory-mirror.js';
import { exported, memoryBucket } from './directory-object-export-fixture.js';
import { insertOf, NOW, seed, type World } from './directory-split-fixture.js';
import { doRedactionSql } from '../src/sql.js';
import { countRowsWritten, useStorage } from './rows-written.js';

/**
 * K-68 (directory split), step 3e: a tenant's role definitions read from, and first written to, its
 * own directory object, the directory written after it as the fallback (`directory-cutover.ts`).
 * `BACKFILL_CONTROL_PLANE` has the dual-write, the backfill, the comparison and the cut-over on.
 */
const directoryOf = () => env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(`cutover-${ulid()}`));
type Directory = ReturnType<typeof directoryOf>;
const tenantObject = (tenantId: string) => tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
const rolesIn = (stub: DurableObjectStub, tenantId: string) =>
  runInDurableObject(stub, (_i, state) =>
    state.storage.sql.exec(`SELECT role_key, permissions, source, holder FROM _substrat_roles WHERE tenant_id = ? ORDER BY role_key`, tenantId).toArray(),
  );
const NONE = { reserved: [], declared: [] };
const auditOf = (tenantId: string, key: string) => ({
  id: ulid(), actor: 'staff:test', action: 'defineRole', tenantId, scopeId: null, vertical: null, before: null,
  after: { key }, at: NOW,
});
const role = (key: string, permissions: string[]) => roleDefinition.parse({ key, permissions, source: 'vertical' });

/** A world with one role per tenant (and whatever `more` writes), backfilled, compared, and the dual-write drained. */
async function verified(more?: (sql: SqlStorage, w: World) => void): Promise<{ directory: Directory; world: World }> {
  const directory = directoryOf();
  const world = await runInDurableObject(directory, (_i, state) => {
    const sql = state.storage.sql;
    const w = seed(sql);
    insertOf(sql, '_substrat_roles', { tenant_id: w.t, role_key: 'viewer', permissions: '["tickets:read"]', source: 'vertical', holder: 'person' });
    more?.(sql, w);
    sql.exec(`DELETE FROM directory_mirror_outbox`);
    return w;
  });
  await refilled(directory);
  await compareAgain(directory);
  await directory.settleDirectoryMirror();
  return { directory, world };
}

/** The backfill settled until it has nothing left to do: one settle stops early where a pass defers. */
async function refilled(directory: Directory): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if ((await directory.settleDirectoryBackfill())?.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the backfill did not finish');
}

/**
 * A fresh comparison run (a finished one is not run again within the test's interval), settled until
 * it is done: a pass defers while another method of the directory runs, its own alarm included.
 */
async function compareAgain(directory: Directory): Promise<void> {
  await runInDurableObject(directory, (_i, state) => {
    state.storage.sql.exec(`DELETE FROM directory_mirror_verify_run`);
    state.storage.sql.exec(`DELETE FROM directory_mirror_verify`);
  });
  await finished(directory);
}

/** The comparison run in effect settled until it is done. */
async function finished(directory: Directory): Promise<void> {
  for (let i = 0; i < 50; i++) {
    await directory.settleDirectoryVerify();
    const status = await directory.directoryVerifyStatus();
    if (status.enabled && status.phase === 'done') return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the comparison did not finish');
}

async function verdictOf(directory: Directory, tenantId: string) {
  const status = await directory.directoryVerifyStatus({ owner: `tenant:${tenantId}` });
  if (!status.enabled) throw new Error('the comparison is off');
  return status.owners[0]!.result;
}

async function flip(directory: Directory, tenantId: string, to: 'on' | 'off') {
  const r = await directory.cutOverTenantDirectory(tenantId, to, 'staff:test');
  if ('refused' in r) throw new Error(r.refused);
  return r.row;
}

/** The tenant's last flip dated before the sign-in window after it (`directory-tenant-sign-in.ts`), so holds judge on their own rows. */
const pastSignInWindow = (directory: Directory, tenantId: string) =>
  runInDurableObject(directory, (_i, state) =>
    void state.storage.sql.exec(`UPDATE directory_mirror_cutover SET changed_at = '2000-01-01T00:00:00.000Z' WHERE tenant_id = ?`, tenantId));

describe('directory cut-over (K-68 step 3e)', () => {
  it('is off unless switched on, even beside the dual-write', async () => {
    const mirror = env.MIRROR_CONTROL_PLANE.get(env.MIRROR_CONTROL_PLANE.idFromName(`cutover-off-${ulid()}`));
    expect(await mirror.directoryCutoverStatus()).toEqual({ enabled: false });
    expect(await mirror.cutOverTenantDirectory(ulid(), 'on', 'staff:test')).toEqual({ refused: expect.stringMatching(/DIRECTORY_CUTOVER/) });
  });

  it('a restored object is compared again before its tenant is cut over, and its next first write reaches the directory (D-78)', async () => {
    const { directory, world } = await verified();
    const tenant = tenantObject(world.t);
    const define = (key: string) => directory.defineRoleOrRefusal(world.t, role(key, ['tickets:read']), NONE, false, auditOf(world.t, key));
    await flip(directory, world.t, 'on');
    await define('first');
    await flip(directory, world.t, 'off');
    const bucket = memoryBucket();
    const key = await exported(tenant, world.t, bucket);
    await runInDurableObject(tenant, (instance, state) => {
      Object.assign(instance, { exportReader: () => bucket });
      // What the restore is for: the object lost rows, and with them its place in its ledger.
      state.storage.sql.exec(`DELETE FROM _substrat_roles`);
      state.storage.sql.exec(`DELETE FROM directory_mirror_owed_seq`);
    });
    await compareAgain(directory);
    expect(await directory.restoreDirectoryObject(world.t, { key, force: true }, 'staff:test')).toMatchObject({ rows: { _substrat_roles: 2 } });
    expect(await directory.directoryCutoverPreflight(world.t)).toMatchObject({ status: 'blocked', reason: 'the comparison has not finished for this tenant' });

    // Filled again with what the directory holds beyond the export (the restore's own admin row is one).
    await refilled(directory);
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, world.t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
    await flip(directory, world.t, 'on');
    await define('second');
    await directory.settleDirectoryCutover();
    expect((await rolesIn(directory, world.t)).map((r) => r.role_key)).toEqual(['first', 'second', 'viewer']);
  });

  it.each(['after', 'before'] as const)(
    'a restore wakes the refill itself, and a hostname bound since the export and unbound %s the refill is released in the registry (D-78)',
    async (unbound) => {
      const { directory, world } = await verified();
      const tenant = tenantObject(world.t);
      const bucket = memoryBucket();
      const key = await exported(tenant, world.t, bucket);
      await runInDurableObject(tenant, (instance) => void Object.assign(instance, { exportReader: () => bucket }));
      const hostname = `${ulid().toLowerCase()}.restored.test`;
      const inDirectory = (q: string, ...params: string[]) => runInDurableObject(directory, (_i, state) => void state.storage.sql.exec(q, ...params));
      const claim = async () => registryStub(env.DIRECTORY_REGISTRY).readClaim('hostname', hostname);
      await inDirectory(`INSERT INTO hostnames (hostname, tenant_id, scope_id, surface, status, created_at) VALUES (?, ?, ?, 'app', 'active', ?)`, hostname, world.t, world.scope, NOW);
      await directory.settleDirectoryMirror();
      const first = await claim();
      expect(first).toMatchObject({ holder: world.t, state: 'confirmed' });

      await runInDurableObject(directory, (_i, state) => state.storage.deleteAlarm());
      await directory.restoreDirectoryObject(world.t, { key, force: true }, 'staff:test');
      expect(await runInDurableObject(directory, (_i, state) => state.storage.getAlarm())).toBeLessThanOrEqual(Date.now() + 1_000);

      const unbind = () => inDirectory('DELETE FROM hostnames WHERE hostname = ?', hostname);
      if (unbound === 'before') await unbind();
      await refilled(directory);
      await directory.settleDirectoryMirror();
      if (unbound === 'after') {
        // The refill's own crossing holds the claim now, so it is the one the removal releases.
        expect(await claim()).toMatchObject({ holder: world.t, state: 'confirmed' });
        expect((await claim())?.claimId).not.toBe(first?.claimId);
        await unbind();
        await directory.settleDirectoryMirror();
      }
      expect(await claim()).toBeNull();
    },
  );

  it('reports readiness without changing the tenant flag on either side', async () => {
    const { directory, world } = await verified();
    const registry = registryStub(env.DIRECTORY_REGISTRY);
    const before = await directory.directoryCutoverStatus({ tenantId: world.t });
    expect(await registry.tenantCutover(world.t)).toBeNull();
    expect(await directory.directoryCutoverPreflight(world.t)).toEqual({ tenantId: world.t, status: 'ready', reason: null, notMirrored: NOT_MIRRORED });
    expect(await directory.directoryCutoverStatus({ tenantId: world.t })).toEqual(before);
    expect(await registry.tenantCutover(world.t)).toBeNull();

    await runInDurableObject(tenantObject(world.t), (_i, state) =>
      state.storage.sql.exec(
        'INSERT INTO directory_mirror_parked (tbl, row_key, version, change, error, parked_at) VALUES (?, ?, ?, ?, ?, ?)',
        '_substrat_roles', 'fixture', 1, '{}', 'cannot apply yet', NOW,
      ),
    );
    expect(await directory.directoryCutoverPreflight(world.t)).toEqual({ tenantId: world.t, status: 'blocked', reason: 'its object holds 1 parked change(s)', notMirrored: NOT_MIRRORED });
    expect(await directory.cutOverTenantDirectory(world.t, 'on', 'staff:test')).toEqual({ refused: expect.stringContaining('its object holds 1 parked change(s)') });
    expect(await directory.directoryCutoverStatus({ tenantId: world.t })).toEqual(before);
    expect(await registry.tenantCutover(world.t)).toBeNull();
  });

  it.each([
    ['inFlight', 'had changes in flight'],
    ['truncated', 'read only part of its routing entries'],
  ] as const)('blocks a flip when the route comparison is marked %s', async (field, reason) => {
    const { directory, world } = await verified();
    // The row comparison finished and the queues are now clear. The recorded route comparison
    // still did not cover the whole tenant. A zero-difference result is insufficient on its own.
    await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(
        `UPDATE directory_mirror_verify SET result = json_set(result, ?, json('true')) WHERE owner = ?`,
        `$.entries.${field}`, `tenant:${world.t}`,
      ),
    );
    expect(await verdictOf(directory, world.t)).toMatchObject({ verified: true, entries: { [field]: true } });
    expect(await directory.directoryCutoverPreflight(world.t)).toMatchObject({ status: 'blocked', reason: expect.stringContaining(reason) });
    expect(await directory.cutOverTenantDirectory(world.t, 'on', 'staff:test')).toEqual({ refused: expect.stringContaining(reason) });
  });

  it('the access and admin logs are written and shipped by the directory alone: before a flip, flipped on, and flipped back (K-68 3b amended)', async () => {
    const { directory, world } = await verified();
    const staff = { id: ulid(), actor: 'staff:test', action: 'setDirectoryLakeCapture', tenantId: null, scopeId: null, vertical: null, before: null, after: null, at: NOW };
    await directory.setDirectoryLakeCapture(['admin_log', 'access_log'], staff);
    const holds = (stub: DurableObjectStub, table: string, id: string) =>
      runInDurableObject(stub, (_i, state) => state.storage.sql.exec(`SELECT 1 FROM ${table} WHERE id = ?`, id).toArray().length);
    const lakeRowsOf = (stub: DurableObjectStub, id: string) =>
      runInDurableObject(stub, (_i, state) =>
        state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE name = '_substrat_directory_outbox'`).toArray().length === 0
          ? 0
          : (state.storage.sql.exec(`SELECT * FROM _substrat_directory_outbox`).toArray() as object[]).filter((r) => JSON.stringify(r).includes(id)).length);
    const stage = async (label: string) => {
      const accessId = ulid();
      await directory.recordAccess({ id: accessId, actor: 'staff:test', method: 'getScopeRecord', tenantId: world.t, scopeId: null, params: null, resultCount: 1, at: NOW });
      const audit = auditOf(world.t, `${label}-role`);
      expect(await directory.defineRoleOrRefusal(world.t, role(`${label}-role`, ['tickets:read']), NONE, false, audit)).toEqual({ before: null });
      await directory.settleDirectoryMirror();
      const where = { label, access: accessId, admin: audit.id };
      // Written once, in the directory, and captured once for the lake there.
      expect({ ...where, access: await holds(directory, '_substrat_access_log', accessId), admin: await holds(directory, '_substrat_admin_log', audit.id) }).toEqual({ ...where, access: 1, admin: 1 });
      expect({ ...where, lake: (await lakeRowsOf(directory, accessId)) + (await lakeRowsOf(directory, audit.id)) }).toEqual({ ...where, lake: 2 });
      // No copy, and nothing queued to make one: the object and the registry neither hold nor ship either row.
      for (const stub of [tenantObject(world.t), registryStub(env.DIRECTORY_REGISTRY) as unknown as DurableObjectStub]) {
        expect({ ...where, access: await holds(stub, '_substrat_access_log', accessId), admin: await holds(stub, '_substrat_admin_log', audit.id) }).toEqual({ ...where, access: 0, admin: 0 });
        expect({ ...where, lake: (await lakeRowsOf(stub, accessId)) + (await lakeRowsOf(stub, audit.id)) }).toEqual({ ...where, lake: 0 });
      }
      expect(await runInDurableObject(directory, (_i, state) =>
        state.storage.sql.exec(`SELECT COUNT(*) AS n FROM directory_mirror_outbox WHERE tbl IN ('_substrat_access_log', '_substrat_admin_log')`).one().n)).toBe(0);
      // Shipped from the directory: the drain marks its own row.
      expect(await directory.markAccessLogDrained(accessId, NOW, { ...staff, id: ulid(), action: 'markAccessLogDrained' })).toBeGreaterThanOrEqual(1);
      expect(await runInDurableObject(directory, (_i, state) =>
        state.storage.sql.exec(`SELECT drained_at FROM _substrat_access_log WHERE id = ?`, accessId).one().drained_at)).toBe(NOW);
    };
    await stage('before');
    await flip(directory, world.t, 'on');
    await stage('on');
    await flip(directory, world.t, 'off');
    for (let i = 0; i < 10 && (await directory.directoryCutoverStatus({ tenantId: world.t }) as { tenants?: { state: string }[] }).tenants?.[0]?.state !== 'off'; i++) await directory.settleDirectoryCutover();
    await stage('back');
  });

  it('the switch-over on a directory that copied the logs drops their triggers, sends what was queued once, and deletes nothing', async () => {
    const { directory, world } = await verified();
    const LOGS = ['_substrat_access_log', '_substrat_admin_log'];
    const oldCopy = ulid();
    const queued = { access: ulid(), admin: ulid() };
    // An object's copy from before the deploy, and a directory still wired the old way with one change queued for each log.
    await runInDurableObject(tenantObject(world.t), (_i, state) => insertOf(state.storage.sql, '_substrat_admin_log', { id: oldCopy, tenant_id: world.t, at: NOW }));
    await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      for (const table of LOGS) {
        for (const t of directoryMirrorTriggerSql(sql, table)) sql.exec(t.sql);
        sql.exec(`INSERT OR IGNORE INTO directory_mirror_tables (tbl, since) VALUES (?, ?)`, table, NOW);
      }
      insertOf(sql, '_substrat_access_log', { id: queued.access, tenant_id: world.t, at: NOW });
      insertOf(sql, '_substrat_admin_log', { id: queued.admin, tenant_id: world.t, at: NOW });
    });
    const logsIn = (stub: DurableObjectStub) =>
      runInDurableObject(stub, (_i, state) => Object.fromEntries(LOGS.map((t) => [t, (state.storage.sql.exec(`SELECT id FROM ${t} ORDER BY id`).toArray() as { id: string }[]).map((r) => r.id)])));
    const directoryBefore = await logsIn(directory);

    // The deploy: the directory constructs again.
    const wiring = await runInDurableObject(directory, (instance, state) => {
      new ControlPlaneDO(state, (instance as unknown as { env: object }).env as never);
      const sql = state.storage.sql;
      return {
        triggers: sql.exec(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND (name LIKE '%access_log' OR name LIKE '%admin_log')`).toArray().length,
        tables: sql.exec(`SELECT tbl FROM directory_mirror_tables WHERE tbl IN ('_substrat_access_log', '_substrat_admin_log')`).toArray().length,
        queued: Number(sql.exec(`SELECT COUNT(*) AS n FROM directory_mirror_outbox WHERE tbl IN ('_substrat_access_log', '_substrat_admin_log')`).one().n),
      };
    });
    expect(wiring).toMatchObject({ triggers: 0, tables: 0 });
    expect(wiring.queued).toBeGreaterThanOrEqual(2);

    // A write after it queues nothing; what was queued before it is sent once, and the backfill refills neither log.
    const after = ulid();
    await directory.recordAccess({ id: after, actor: 'staff:test', method: 'getScopeRecord', tenantId: world.t, scopeId: null, params: null, resultCount: 1, at: NOW });
    await directory.settleDirectoryMirror();
    await directory.settleDirectoryBackfill();
    expect(await runInDurableObject(directory, (_i, state) =>
      Number(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM directory_mirror_outbox`).one().n))).toBe(0);
    expect(await logsIn(tenantObject(world.t))).toEqual({
      _substrat_access_log: [queued.access],
      _substrat_admin_log: [oldCopy, queued.admin].sort(),
    });
    // Nothing deleted in the directory either: it holds what it held, and the new row.
    const directoryAfter = await logsIn(directory);
    expect(directoryAfter._substrat_admin_log).toEqual(directoryBefore._substrat_admin_log);
    expect(directoryAfter._substrat_access_log).toEqual([...directoryBefore._substrat_access_log!, after].sort());
  });

  it('an access row and an admin row are written once, in the directory: no copy, no queue (rows per table, K-68 3b amended)', async () => {
    const { directory, world } = await verified();
    await runInDurableObject(directory, (_i, state) => useStorage(state.storage));
    const rows = countRowsWritten();
    rows.take();
    await directory.recordAccess({ id: ulid(), actor: 'staff:test', method: 'getScopeRecord', tenantId: world.t, scopeId: null, params: null, resultCount: 1, at: NOW });
    await directory.settleDirectoryMirror();
    const access = rows.take();
    await directory.recordAdmin({ id: ulid(), actor: 'staff:test', action: 'defineRole', tenantId: world.t, scopeId: null, vertical: null, before: null, after: null, at: NOW });
    await directory.settleDirectoryMirror();
    const admin = rows.take();
    // The log row and its indexes, in the directory; nothing in the dual-write's tables and nothing in any object.
    // One fewer for the access row since #5399 dropped its index by actor.
    expect(access).toEqual({ 'directory _substrat_access_log': 3 });
    expect(admin).toEqual({ 'directory _substrat_admin_log': 7 });
  });

  it('a verified tenant reads from and writes first to its own object, and flipping it off returns it to the directory with no difference', async () => {
    const { directory, world } = await verified();
    expect(await verdictOf(directory, world.t)).toMatchObject({ verified: true, inFlight: 0 });

    expect(await flip(directory, world.t, 'on')).toMatchObject({ state: 'on', recorded: true, changedBy: 'staff:test' });
    expect(await registryStub(env.DIRECTORY_REGISTRY).tenantCutover(world.t)).toMatchObject({ state: 'on' });
    expect(await directory.directoryCutoverPreflight(world.t)).toEqual({ tenantId: world.t, status: 'on', reason: null, notMirrored: NOT_MIRRORED });

    // A write: judged and written in the object first, then in the directory with its admin row.
    const audit = auditOf(world.t, 'agent');
    expect(await directory.defineRoleOrRefusal(world.t, role('agent', ['tickets:write']), NONE, false, audit)).toEqual({ before: null });
    const inObject = await rolesIn(tenantObject(world.t), world.t);
    expect(inObject.map((r) => r['role_key'])).toEqual(['agent', 'viewer']);
    expect(await rolesIn(directory, world.t)).toEqual(inObject);
    const admin = await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT action, before FROM _substrat_admin_log WHERE id = ?`, audit.id).toArray());
    expect(admin).toEqual([{ action: 'defineRole', before: null }]);

    // The reads are the object's: a drift planted in the directory's copy is not what they answer.
    await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      sql.exec(`INSERT INTO directory_mirror_cutover_applying (id) VALUES (1)`);
      sql.exec(`UPDATE _substrat_roles SET permissions = '["drift"]' WHERE tenant_id = ? AND role_key = 'agent'`, world.t);
      sql.exec(`DELETE FROM directory_mirror_cutover_applying`);
    });
    expect((await directory.getRole(world.t, 'agent'))?.permissions).toEqual(['tickets:write']);
    expect((await directory.listRoles({ tenantId: world.t })).map((r) => r.permissions)).toEqual(['["tickets:write"]', '["tickets:read"]']);
    // The dual-write's copy of the drift is flagged `first` and dropped: the object keeps what it wrote.
    await directory.settleDirectoryMirror();
    expect((await rolesIn(tenantObject(world.t), world.t))[0]).toMatchObject({ permissions: '["tickets:write"]' });
    await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      sql.exec(`INSERT INTO directory_mirror_cutover_applying (id) VALUES (1)`);
      sql.exec(`UPDATE _substrat_roles SET permissions = '["tickets:write"]' WHERE tenant_id = ? AND role_key = 'agent'`, world.t);
      sql.exec(`DELETE FROM directory_mirror_cutover_applying`);
    });

    // Still verified while on: the comparison keeps running over both.
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, world.t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });

    // Off: reads return to the directory, which answers exactly what the object did.
    const fromObject = await directory.listRoles({ tenantId: world.t });
    expect(await flip(directory, world.t, 'off')).toMatchObject({ state: 'off', recorded: true });
    expect(await registryStub(env.DIRECTORY_REGISTRY).tenantCutover(world.t)).toMatchObject({ state: 'off' });
    expect(await directory.listRoles({ tenantId: world.t })).toEqual(fromObject);
    await compareAgain(directory);
    expect(await verdictOf(directory, world.t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });

    // And the directory writes first again, copied to the object as before the flip.
    await directory.defineRoleOrRefusal(world.t, role('agent', ['tickets:write', 'tickets:close']), NONE, false, auditOf(world.t, 'agent'));
    await directory.settleDirectoryMirror();
    expect((await rolesIn(tenantObject(world.t), world.t))[0]).toMatchObject({ permissions: '["tickets:write","tickets:close"]' });
  });

  it('refuses a tenant that has not verified, or with a change still on its way, and refuses a directory write of a tenant on', async () => {
    const { directory, world } = await verified();
    // The other tenant was compared too; a new one never was.
    const fresh = ulid();
    await runInDurableObject(directory, (_i, state) =>
      insertOf(state.storage.sql, 'tenants', { tenant_id: fresh, slug: `c-${fresh.toLowerCase()}`, name: 'C', status: 'active', created_at: NOW }),
    );
    expect(await directory.cutOverTenantDirectory(fresh, 'on', 'staff:test')).toEqual({ refused: expect.stringMatching(/comparison has not finished/) });
    // A directory write the dual-write has not delivered yet: planted and flipped in one call, so no
    // flush can carry it in between (a flush waits for the directory's running method to return).
    const pending = await runInDurableObject(directory, (instance, state) => {
      state.storage.sql.exec(`UPDATE orgs SET name = 'Pending' WHERE org_id = ?`, world.orgs[0]);
      return instance.cutOverTenantDirectory(world.t, 'on', 'staff:test');
    });
    expect(pending).toEqual({ refused: expect.stringMatching(/not yet delivered/) });
    await directory.settleDirectoryMirror();
    await flip(directory, world.t, 'on');
    // Any directory path that would write the tenant's roles first is refused, not diverged.
    await expect(
      runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`DELETE FROM _substrat_roles WHERE tenant_id = ?`, world.t)),
    ).rejects.toThrow(/directory cut-over/);
    // Another tenant's are not.
    await runInDurableObject(directory, (_i, state) =>
      insertOf(state.storage.sql, '_substrat_roles', { tenant_id: world.other, role_key: 'x', permissions: '[]', source: 'vertical', holder: 'person' }),
    );
  });

  it('refuses a flip whose comparison never read a table the flip freezes in: one switched on while the run walked (#3842)', async () => {
    const { directory, world } = await verified();
    const owner = `tenant:${world.t}`;
    // The state a mid-run switch-on leaves: the run fixed its tables an hour ago, without connect links;
    // the mirror switched them on half an hour ago; the run reached this tenant after that. So the
    // comparison finished after every table's `since`, which is all the gate asked before #3842.
    const { checkedAt, run } = await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      const { checked_at } = sql.exec(`SELECT checked_at FROM directory_mirror_verify WHERE owner = ?`, owner).one() as { checked_at: string };
      const row = sql.exec(`SELECT run, tables FROM directory_mirror_verify_run WHERE id = 1`).one() as { run: number; tables: string };
      const at = Date.parse(checked_at);
      const tables = (JSON.parse(row.tables) as string[]).filter((t) => t !== '_substrat_connect_links');
      sql.exec(`UPDATE directory_mirror_verify_run SET tables = ?, started_at = ? WHERE id = 1`, JSON.stringify(tables), new Date(at - 3_600_000).toISOString());
      sql.exec(`UPDATE directory_mirror_tables SET since = ? WHERE tbl = '_substrat_connect_links'`, new Date(at - 1_800_000).toISOString());
      return { checkedAt: checked_at, run: row.run };
    });
    const status = await directory.directoryMirrorStatus();
    if (!status.enabled) throw new Error('the dual-write is off');
    expect(status.tables.every((t) => t.since < checkedAt)).toBe(true);
    expect(await directory.directoryCutoverPreflight(world.t)).toMatchObject({
      status: 'blocked', reason: 'the last comparison of this tenant did not compare _substrat_connect_links; compare again',
    });
    expect(await directory.cutOverTenantDirectory(world.t, 'on', 'staff:test')).toEqual({
      refused: expect.stringMatching(/did not compare _substrat_connect_links; compare again$/),
    });

    // The next run has begun and not reached the tenant: no row keeps the tables its comparison read.
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`UPDATE directory_mirror_verify_run SET run = ? WHERE id = 1`, run + 1));
    expect(await directory.cutOverTenantDirectory(world.t, 'on', 'staff:test')).toEqual({
      refused: expect.stringMatching(/finished in an earlier run.*compare again$/),
    });

    // Compared again, every family read: admitted, and every one frozen in. The moved `since` starts a new
    // backfill run from the directory's alarm, and a comparison that began before it refilled the tenant is refused.
    await refilled(directory);
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect((await flip(directory, world.t, 'on')).tables).toContain('_substrat_connect_links');
  });

  it('refuses a flip whose comparison was half done when the dual-write was stopped and resumed, and the refill removes a row the directory deleted meanwhile', async () => {
    const { directory, world } = await verified();
    const owner = `tenant:${world.t}`;
    await runInDurableObject(directory, (_i, state) => {
      state.storage.sql.exec(`DELETE FROM directory_mirror_verify_run`);
      state.storage.sql.exec(`DELETE FROM directory_mirror_verify`);
    });
    // Walk until this tenant is in progress with its roles already compared.
    const rolesCompared = () => runInDurableObject(directory, (_i, state) => {
      const row = state.storage.sql.exec(
        `SELECT r.tables, o.ord FROM directory_mirror_verify_run r JOIN directory_mirror_verify o ON o.owner = r.current AND o.run = r.run WHERE r.current = ?`, owner,
      ).toArray()[0] as { tables: string; ord: number } | undefined;
      if (!row) return false;
      const tables = (JSON.parse(row.tables) as string[]).filter((table) => mirrorOwnerRowsSql(table, 't', 'tenant') !== null);
      return row.ord > tables.indexOf('_substrat_roles');
    });
    for (let i = 0; i < 200 && !(await rolesCompared()); i++) await directory.settleDirectoryVerify(1);
    expect(await rolesCompared()).toBe(true);

    expect(await directory.setDirectoryMirrorStopped(true, 'staff:test')).toMatchObject({ enabled: false });
    await runInDurableObject(directory, (_i, state) => void state.storage.sql.exec(`DELETE FROM _substrat_roles WHERE tenant_id = ?`, world.t));
    expect(await directory.setDirectoryMirrorStopped(false, 'staff:test')).toMatchObject({ enabled: true });
    await refilled(directory);
    await finished(directory);
    await directory.settleDirectoryMirror();

    // The refill after the resume read the roles' range whole and removed the role no change would carry; the
    // walk that had already passed it still does not count as a comparison.
    expect(await rolesIn(tenantObject(world.t), world.t)).toHaveLength(0);
    expect(await directory.directoryCutoverPreflight(world.t)).toMatchObject({ status: 'blocked', reason: 'the comparison has not finished for this tenant' });
    expect(await directory.cutOverTenantDirectory(world.t, 'on', 'staff:test')).toEqual({ refused: expect.stringMatching(/the comparison has not finished/) });
    // A whole comparison finds nothing extra.
    await compareAgain(directory);
    expect(await verdictOf(directory, world.t)).toMatchObject({ verified: true, extra: 0 });
  });

  it('a write the object made whose fallback never landed is in flight, and a flip off drains it before reads return', async () => {
    const { directory, world } = await verified();
    const on = await flip(directory, world.t, 'on');
    // The object committed; the directory never heard back (an eviction between the two).
    const audit = { ...auditOf(world.t, 'lost'), before: null };
    await tenantObject(world.t).defineRoleFirst(`tenant:${world.t}`, 'global', {
      version: on.sinceVersion + 1, tenantId: world.t, role: role('lost', ['tickets:read']), reservation: NONE, seatedInScopes: false, audit,
    });
    // Read from the object at once. (The directory's alarm drains it too, so its copy is not asserted absent.)
    expect((await directory.listRoles({ tenantId: world.t })).map((r) => r.role_key)).toEqual(['lost', 'viewer']);
    // The object answers a comparison of the key it owes as in flight (3d counts it apart), not as a difference.
    const answer = await tenantObject(world.t).compareMirror(`tenant:${world.t}`, 'global', { table: '_substrat_roles', after: null, upTo: null, rows: [] });
    expect(answer.parked).toEqual([JSON.stringify([world.t, 'lost'])]);
    // Off drains it, with its admin row, before the directory serves the tenant again.
    expect(await flip(directory, world.t, 'off')).toMatchObject({ state: 'off', appliedSeq: 1 });
    expect((await rolesIn(directory, world.t)).map((r) => r['role_key'])).toEqual(['lost', 'viewer']);
    const admin = await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT id FROM _substrat_admin_log WHERE id = ?`, audit.id).toArray());
    expect(admin).toHaveLength(1);
    expect(await tenantObject(world.t).owedAfter(`tenant:${world.t}`, 'global', 1)).toEqual([]);
  });
});

// -- the second family: memberships, tenant-level grants and removal fences --------------------------

const tuplesIn = (stub: DurableObjectStub, tenantId: string) =>
  runInDurableObject(stub, (_i, state) =>
    state.storage.sql
      .exec(`SELECT subject, relation, object, expires_at, revoked_at FROM _substrat_tenant_tuples WHERE tenant_id = ? ORDER BY subject, relation, object`, tenantId)
      .toArray(),
  );
const fencesIn = (stub: DurableObjectStub, tenantId: string) =>
  runInDurableObject(stub, (_i, state) =>
    state.storage.sql.exec(`SELECT principal, removed_at FROM _substrat_membership_fences WHERE tenant_id = ? ORDER BY principal`, tenantId).toArray(),
  );
const adminIds = (directory: Directory, ids: string[]) =>
  runInDurableObject(directory, (_i, state) =>
    (state.storage.sql.exec(`SELECT id FROM _substrat_admin_log WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`, JSON.stringify(ids)).toArray() as { id: string }[]).map((r) => r.id),
  );
const entry = (tenantId: string, action: string) => ({
  id: ulid(), actor: 'staff:test', action, tenantId, scopeId: null, vertical: null, before: null, after: null, at: NOW,
});
/** As the fallback apply writes a cut-over table: past the triggers, for planting a drift. */
const asFallback = (directory: Directory, fn: (sql: SqlStorage) => void) =>
  runInDurableObject(directory, (_i, state) => {
    const sql = state.storage.sql;
    sql.exec(`INSERT INTO directory_mirror_cutover_applying (id) VALUES (1)`);
    try {
      fn(sql);
    } finally {
      sql.exec(`DELETE FROM directory_mirror_cutover_applying`);
    }
  });

/** An owner seated with a role covering `viewer`, so a membership change can be bounded by them. */
const withOwner = (sql: SqlStorage, w: World): void => {
  insertOf(sql, '_substrat_roles', { tenant_id: w.t, role_key: 'owner', permissions: '["tickets:read","tickets:write"]', source: 'vertical', holder: 'person' });
  sql.exec(
    `INSERT INTO _substrat_tenant_tuples (tenant_id, subject, relation, object) VALUES (?, 'principal:p-owner', 'role:owner', ?)`,
    w.t, `tenant:${w.t}`,
  );
  sql.exec(
    `INSERT INTO _substrat_tenant_tuples (tenant_id, subject, relation, object) VALUES (?, 'principal:p-owner', 'member', ?)`,
    w.t, `org:${w.orgs[0]}`,
  );
};

describe('directory cut-over, memberships and grants (K-68 step 3e)', () => {
  it('a verified tenant writes its memberships, grants and removals first to its own object, reads them there, and flipping it off returns it to the directory with no difference', async () => {
    const { directory, world } = await verified(withOwner);
    const t = world.t;
    expect(await flip(directory, t, 'on')).toMatchObject({ state: 'on', tables: CUTOVER_TABLES });

    // A grant, a membership with its org, and a removal: each decided and written in the object first.
    const grant = entry(t, 'grant');
    await directory.writeTenantTuple(t, 'principal:p-a', 'granted:tickets:read', `tenant:${t}`, null, grant);
    expect(await directory.writeTenantSystemGrant(t, 'mod-z', 'granted:tickets:read', null)).toEqual([]);
    const join = { role: entry(t, 'addMember'), org: entry(t, 'joinOrg') };
    expect(
      await directory.applyMembership(
        { op: 'add', tenantId: t, principal: 'p-b', roleKey: 'viewer', boundedBy: 'p-owner', orgId: world.orgs[0], unlessRemovedSince: '2000-01-01T00:00:00.000Z' } as never,
        join.role as never, join.org as never,
      ),
    ).toEqual({ applied: true });
    const removal = entry(t, 'unassignRole');
    expect(await directory.revokeAndFence(t, 'p-b', 'role:viewer', `tenant:${t}`, removal as never)).toBe(true);
    // The fence the object raised is what a late add of the same person meets.
    expect(
      await directory.applyMembership(
        { op: 'add', tenantId: t, principal: 'p-b', roleKey: 'viewer', boundedBy: 'p-owner', unlessRemovedSince: '2000-01-01T00:00:00.000Z' } as never,
        entry(t, 'addMember') as never,
      ),
    ).toMatchObject({ applied: false, removedAt: expect.any(String) });
    // A bound the object judges: someone holding nothing cannot confer viewer.
    expect(
      await directory.applyMembership(
        { op: 'add', tenantId: t, principal: 'p-c', roleKey: 'viewer', boundedBy: 'p-nobody', unlessRemovedSince: '2000-01-01T00:00:00.000Z' } as never,
        entry(t, 'addMember') as never,
      ),
    ).toEqual({ applied: false, missing: ['tickets:read'] });

    const inObject = await tuplesIn(tenantObject(t), t);
    expect(inObject.filter((r) => r['subject'] === 'principal:p-b')).toEqual([
      { subject: 'principal:p-b', relation: 'member', object: `org:${world.orgs[0]}`, expires_at: null, revoked_at: null },
      { subject: 'principal:p-b', relation: 'role:viewer', object: `tenant:${t}`, expires_at: null, revoked_at: expect.any(String) },
    ]);
    // The fallback: the directory holds the same rows, the fence, and every admin row once.
    expect(await tuplesIn(directory, t)).toEqual(inObject);
    expect(await fencesIn(directory, t)).toEqual(await fencesIn(tenantObject(t), t));
    expect(await adminIds(directory, [grant.id, join.role.id, join.org.id, removal.id])).toEqual([grant.id, join.role.id, join.org.id, removal.id].sort());

    // The reads are the object's: a revocation planted away in the directory's copy is not what they answer.
    await asFallback(directory, (sql) => {
      sql.exec(`UPDATE _substrat_tenant_tuples SET revoked_at = NULL WHERE tenant_id = ? AND subject = 'principal:p-b'`, t);
      sql.exec(`UPDATE _substrat_tenant_tuples SET revoked_at = ? WHERE tenant_id = ? AND subject = 'system:mod-z'`, NOW, t);
    });
    const revoked = (rows: { relation: string; revoked_at: string | null }[]) => rows.find((r) => r.relation === 'role:viewer')!.revoked_at;
    expect(revoked(await directory.tenantTuples(t, 'principal:p-b', 'role:'))).not.toBeNull();
    expect(revoked((await directory.dumpTenantTuples(t)).filter((r) => r.subject === 'principal:p-b'))).not.toBeNull();
    expect(await directory.tenantHeldOf('system', t, ['mod-z', 'mod-none'], NOW)).toEqual(['mod-z']);
    expect((await directory.listMembers(t, `org:${world.orgs[0]}`, false)).map((r) => r.subject)).toEqual(['principal:p-b', 'principal:p-owner']);
    // The dual-write's copy of that drift is flagged `first` and dropped: the object keeps its revocation.
    await directory.settleDirectoryMirror();
    expect(revoked((await tuplesIn(tenantObject(t), t)).filter((r) => r['subject'] === 'principal:p-b') as never)).not.toBeNull();
    await asFallback(directory, (sql) =>
      {
        sql.exec(`UPDATE _substrat_tenant_tuples SET revoked_at = ? WHERE tenant_id = ? AND subject = 'principal:p-b' AND relation = 'role:viewer'`, revoked(inObject as never), t);
        sql.exec(`UPDATE _substrat_tenant_tuples SET revoked_at = NULL WHERE tenant_id = ? AND subject = 'system:mod-z'`, t);
      },
    );

    // Any other directory path that would write the tenant's tuples or fences first is refused.
    await expect(runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`DELETE FROM _substrat_membership_fences WHERE tenant_id = ?`, t))).rejects.toThrow(/directory cut-over/);
    await expect(
      runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`UPDATE _substrat_tenant_tuples SET revoked_at = NULL WHERE tenant_id = ?`, t)),
    ).rejects.toThrow(/directory cut-over/);

    // A tenant flipped on before K-82's rollback copy moved (the nineteenth family) keeps its copy positions
    // here while its tuples are its object's, and one unit cannot write both: the copy is refused.
    const frozen = await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      const was = String(sql.exec(`SELECT tables FROM directory_mirror_cutover WHERE tenant_id = ?`, t).one()['tables']);
      sql.exec(`UPDATE directory_mirror_cutover SET tables = ? WHERE tenant_id = ?`, was.replace('|_substrat_membership_copies|', '|'), t);
      return was;
    });
    await expect(() =>
      directory.copyScopeMembership(
        { tenantId: t, scopeId: ulid(), principal: ulid(), roles: [], position: ulid() } as never,
        entry(t, 'copyScopeMembership') as never,
      ),
    ).rejects.toThrow(/flipped on before the copy moved/);
    await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(`UPDATE directory_mirror_cutover SET tables = ? WHERE tenant_id = ?`, frozen, t));

    // Still verified while on, and off returns the tenant to a directory that answers what the object did.
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
    const fromObject = await directory.dumpTenantTuples(t);
    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off', recorded: true });
    expect(await directory.dumpTenantTuples(t)).toEqual(fromObject);
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
  });

  it('a revocation the object made whose fallback never landed is served at once, in flight for the comparison, and drained before reads return', async () => {
    const { directory, world } = await verified(withOwner);
    const t = world.t;
    const on = await flip(directory, t, 'on');
    // The object committed the removal; the directory never heard back (an eviction between the two).
    const row = entry(t, 'unassignRole');
    const answer = await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
      version: on.sinceVersion + 1, tenantId: t, op: { kind: 'revokeAndFence', principal: 'p-owner', relation: 'role:owner', object: `tenant:${t}`, row },
    });
    expect(answer).toMatchObject({ result: { changed: true }, seq: 1 });
    // Projection and checks read the object: the revocation is not stale anywhere a scope would learn it from.
    const owner = (await directory.dumpTenantTuples(t)).find((r) => r.subject === 'principal:p-owner' && r.relation === 'role:owner')!;
    expect(owner.revoked_at).not.toBeNull();
    const compared = await tenantObject(t).compareMirror(`tenant:${t}`, 'global', { table: '_substrat_tenant_tuples', after: null, upTo: null, rows: [] });
    expect(compared.parked).toContain(JSON.stringify([t, 'principal:p-owner', 'role:owner', `tenant:${t}`]));
    // Off drains it, with its fence and admin row, before the directory serves the tenant again.
    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off', appliedSeq: 1 });
    expect((await tuplesIn(directory, t)).find((r) => r['relation'] === 'role:owner')).toMatchObject({ revoked_at: owner.revoked_at });
    expect(await fencesIn(directory, t)).toEqual([{ principal: 'p-owner', removed_at: owner.revoked_at }]);
    expect(await adminIds(directory, [row.id])).toEqual([row.id]);
  });

  it('a tenant flipped before the second family keeps its tuples in the directory, and the dual-write still copies them', async () => {
    const { directory, world } = await verified(withOwner);
    const t = world.t;
    await flip(directory, t, 'on');
    // As step 3e's first family recorded a flip: no tables, which reads as role definitions alone.
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`UPDATE directory_mirror_cutover SET tables = NULL WHERE tenant_id = ?`, t));
    expect((await directory.directoryCutoverStatus({ tenantId: t })) as unknown).toMatchObject({ tenants: [{ state: 'on', tables: ['_substrat_roles'] }] });
    // A grant is the directory's, first (the object owes nothing for it), and the object gets it from the dual-write.
    await directory.writeTenantTuple(t, 'principal:p-a', 'granted:tickets:read', `tenant:${t}`, null, entry(t, 'grant'));
    expect(await tenantObject(t).owedAfter(`tenant:${t}`, 'global', 0)).toEqual([]);
    // So is a revocation still in the dual-write's outbox when a deploy adds the family: its batch is
    // flagged `first` for the roles alone, and the object applies it rather than dropping it.
    await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(`UPDATE _substrat_tenant_tuples SET revoked_at = ? WHERE tenant_id = ? AND subject = 'principal:p-owner' AND relation = 'role:owner'`, NOW, t),
    );
    await directory.settleDirectoryMirror();
    const inObject = await tuplesIn(tenantObject(t), t);
    expect(inObject.map((r) => r['subject'])).toContain('principal:p-a');
    expect(inObject.find((r) => r['relation'] === 'role:owner')).toMatchObject({ revoked_at: NOW });
    // Its roles stay cut over: a directory write of them is still refused.
    await expect(runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`DELETE FROM _substrat_roles WHERE tenant_id = ?`, t))).rejects.toThrow(/directory cut-over/);
  });

  it('a system grant is refused while its module is switched off, and a connection grant carries its record, tombstoned if the connection was revoked before it landed', async () => {
    const { directory, world } = await verified(withOwner);
    const t = world.t;
    const on = await flip(directory, t, 'on');
    // A tenant flipped before its connection grants moved (the eighth family): a grant's record rides the tuple here.
    await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(`UPDATE directory_mirror_cutover SET tables = replace(tables, '|_substrat_connection_grants|', '|') WHERE tenant_id = ?`, t),
    );
    // Switched off on a scope: nothing is written, in the object or the directory.
    await directory.recordSwitchedOff({ kind: 'system', tenantId: t, scopeId: world.scope, key: 'mod-x', actor: 'staff:test', reason: 'a ticket', operationId: ulid(), at: NOW } as never);
    expect(await directory.writeTenantSystemGrant(t, 'mod-x', 'granted:tickets:read', null, entry(t, 'grantToSystem') as never)).toEqual([world.scope]);
    expect((await tuplesIn(tenantObject(t), t)).map((r) => r['subject'])).not.toContain('system:mod-x');
    expect(await directory.writeTenantSystemGrant(t, 'mod-y', 'granted:tickets:read', null, entry(t, 'grantToSystem') as never)).toEqual([]);
    expect((await tuplesIn(directory, t)).map((r) => r['subject'])).toContain('system:mod-y');

    // A tenant-level connection grant: the tuple first in the object, the record and admin row with its fallback.
    const grant = entry(t, 'grantToConnection');
    await directory.grantConnectionInDirectory(
      { connectionId: world.connection, tenantId: t, permission: 'tickets:read', scopeId: null, expiresAt: null, grantedBy: 'staff:test', grantedAt: NOW },
      grant as never,
    );
    const records = () =>
      runInDurableObject(directory, (_i, state) =>
        state.storage.sql.exec(`SELECT permission, revoked_at FROM _substrat_connection_grants WHERE connection_id = ? ORDER BY permission`, world.connection).toArray(),
      );
    expect(await records()).toEqual([{ permission: 'tickets:read', revoked_at: null }]);
    expect((await tuplesIn(tenantObject(t), t)).map((r) => r['subject'])).toContain(`connection:${world.connection}`);
    expect(await adminIds(directory, [grant.id])).toEqual([grant.id]);

    // One whose fallback never landed, then the connection revoked: the record lands tombstoned at the revoke.
    await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
      version: on.sinceVersion + 100, tenantId: t,
      op: { kind: 'write', subject: `connection:${world.connection}`, relation: 'granted:tickets:write', object: `tenant:${t}`, expiresAt: null, audit: null },
      carried: [{ kind: 'connectionGrant', row: { connectionId: world.connection, tenantId: t, vertical: 'v', permission: 'tickets:write', scopeId: null, expiresAt: null, grantedBy: 'staff:test', grantedAt: NOW } }],
    });
    const revokedAt = '2026-11-30T00:00:00.000Z';
    expect(await directory.revokeConnection(world.connection, revokedAt)).toBe(true);
    await flip(directory, t, 'off');
    expect(await records()).toEqual([
      { permission: 'tickets:read', revoked_at: revokedAt },
      { permission: 'tickets:write', revoked_at: revokedAt },
    ]);
  });
});

// -- the third family: organizations ----------------------------------------------------------------

const orgsIn = (stub: DurableObjectStub, tenantId: string) =>
  runInDurableObject(stub, (_i, state) =>
    state.storage.sql.exec(`SELECT org_id, slug, name FROM orgs WHERE tenant_id = ? ORDER BY slug`, tenantId).toArray(),
  );

describe('directory cut-over, organizations (K-68 step 3e)', () => {
  it('a verified tenant creates its orgs first in its own object, judges them there, reads them there, and flipping it off returns it to the directory with no difference', async () => {
    const { directory, world } = await verified(withOwner);
    const t = world.t;
    await flip(directory, t, 'on');
    const org = ulid();
    const created = entry(t, 'createOrg');
    expect(await directory.insertOrg(org, t, 'support', 'Support', NOW, created as never)).toBe(true);
    expect(await directory.insertOrg(org, t, 'support', 'Support', NOW, entry(t, 'createOrg') as never)).toBe(false);
    await expect(() => directory.insertOrg(ulid(), t, 'support', 'Other', NOW, entry(t, 'createOrg') as never)).rejects.toThrow(/already taken/);
    expect(await orgsIn(directory, t)).toEqual(await orgsIn(tenantObject(t), t));
    expect(await adminIds(directory, [created.id])).toEqual([created.id]);

    // The object judges an org by its own rows: one planted away in the directory's copy is still there.
    await asFallback(directory, (sql) => sql.exec(`DELETE FROM orgs WHERE org_id = ?`, org));
    expect((await directory.readOrg(t, org))?.name).toBe('Support');
    expect((await directory.listOrgs(t)).map((o) => o.org_id)).toContain(org);
    await directory.writeOrgTenantTuple(t, org, 'principal:p-owner', 'member', `org:${org}`, null, entry(t, 'addMember') as never);
    expect(
      await directory.applyMembership(
        { op: 'add', tenantId: t, principal: 'p-b', roleKey: 'viewer', boundedBy: 'p-owner', orgId: org, unlessRemovedSince: '2000-01-01T00:00:00.000Z' } as never,
        entry(t, 'addMember') as never, entry(t, 'joinOrg') as never,
      ),
    ).toEqual({ applied: true });
    // And refuses one it does not hold, with the directory's code.
    const unknown = ulid();
    await expect(() => directory.writeOrgTenantTuple(t, unknown, 'principal:p-b', 'member', `org:${unknown}`, null, entry(t, 'addMember') as never)).rejects.toThrow(/unknown org/);
    // The dual-write's copy of the drift is dropped; put it back as the fallback had it, then compare and flip off.
    await directory.settleDirectoryMirror();
    expect((await orgsIn(tenantObject(t), t)).map((o) => o['org_id'])).toContain(org);
    await asFallback(directory, (sql) => insertOf(sql, 'orgs', { org_id: org, tenant_id: t, slug: 'support', name: 'Support', created_at: NOW }));
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
    const fromObject = await directory.listOrgs(t);
    await flip(directory, t, 'off');
    expect(await directory.listOrgs(t)).toEqual(fromObject);
  });

  it('a tenant flipped before orgs moved creates them in the directory, and its object-first tuples ask the directory whether one exists', async () => {
    const { directory, world } = await verified(withOwner);
    const t = world.t;
    await flip(directory, t, 'on');
    await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(`UPDATE directory_mirror_cutover SET tables = '|_substrat_roles|_substrat_tenant_tuples|_substrat_membership_fences|' WHERE tenant_id = ?`, t),
    );
    const org = ulid();
    expect(await directory.insertOrg(org, t, 'billing', 'Billing', NOW, entry(t, 'createOrg') as never)).toBe(true);
    // The org is the directory's write: the object owes nothing for it.
    expect(await tenantObject(t).owedAfter(`tenant:${t}`, 'global', 0)).toEqual([]);
    // One the dual-write has not delivered (its change held back): only the directory can say it exists,
    // and a membership of it is admitted because the directory answered.
    const held = ulid();
    await runInDurableObject(directory, (_i, state) => {
      insertOf(state.storage.sql, 'orgs', { org_id: held, tenant_id: t, slug: 'held', name: 'Held', created_at: NOW });
      state.storage.sql.exec(`DELETE FROM directory_mirror_outbox WHERE tbl = 'orgs'`);
    });
    await directory.settleDirectoryMirror();
    expect((await orgsIn(tenantObject(t), t)).map((o) => o['org_id'])).not.toContain(held);
    await directory.writeOrgTenantTuple(t, held, 'principal:p-owner', 'member', `org:${held}`, null, entry(t, 'addMember') as never);
    expect(
      await directory.applyMembership(
        { op: 'add', tenantId: t, principal: 'p-b', roleKey: 'viewer', boundedBy: 'p-owner', orgId: held, unlessRemovedSince: '2000-01-01T00:00:00.000Z' } as never,
        entry(t, 'addMember') as never, entry(t, 'joinOrg') as never,
      ),
    ).toEqual({ applied: true });
    await directory.settleDirectoryMirror();
    expect((await orgsIn(tenantObject(t), t)).map((o) => o['org_id'])).toContain(org);
  });
});

// -- the fourth family: entitlements ------------------------------------------------------------------

const entitlementsIn = (stub: DurableObjectStub, tenantId: string) =>
  runInDurableObject(stub, (_i, state) =>
    state.storage.sql
      .exec(`SELECT entitlement_key, expires_at, quota, plan, granted_at, granted_by FROM _substrat_entitlements WHERE tenant_id = ? ORDER BY entitlement_key`, tenantId)
      .toArray(),
  );
const adminRowOf = (directory: Directory, id: string) =>
  runInDurableObject(directory, (_i, state) =>
    state.storage.sql.exec(`SELECT before, after FROM _substrat_admin_log WHERE id = ?`, id).toArray().map((r) => ({
      before: r['before'] === null ? null : JSON.parse(r['before'] as string),
      after: r['after'] === null ? null : JSON.parse(r['after'] as string),
    })),
  );
const withBasic = (sql: SqlStorage, w: World): void =>
  insertOf(sql, '_substrat_entitlements', { tenant_id: w.t, entitlement_key: 'sku:basic', plan: 'basic', granted_at: NOW, granted_by: 'staff:seed' });

describe('directory cut-over, entitlements (K-68 step 3e)', () => {
  it('a verified tenant grants and revokes its entitlements first in its own object, reads them there, and flipping it off returns it to the directory with no difference', async () => {
    const { directory, world } = await verified(withBasic);
    const t = world.t;
    await flip(directory, t, 'on');

    // A grant: merged and judged in the object, then the directory's fallback with its admin row.
    const granted = entry(t, 'grantEntitlement');
    expect(await directory.grantEntitlement(t, 'sku:pro', { plan: 'pro', quota: 5 }, 'staff:test', granted as never)).toMatchObject({
      changed: true, before: null, after: { entitlement_key: 'sku:pro', plan: 'pro', quota: 5, granted_by: 'staff:test' },
    });
    expect(await adminRowOf(directory, granted.id)).toEqual([
      { before: null, after: { entitlementKey: 'sku:pro', expiresAt: null, quota: 5, plan: 'pro' } },
    ]);
    // The same grant again is a no-op, judged in the object: no admin row.
    const again = entry(t, 'grantEntitlement');
    expect(await directory.grantEntitlement(t, 'sku:pro', { plan: 'pro' }, 'staff:test', again as never)).toMatchObject({ changed: false });
    expect(await adminRowOf(directory, again.id)).toEqual([]);
    expect(await entitlementsIn(directory, t)).toEqual(await entitlementsIn(tenantObject(t), t));

    // The reads are the object's: a grant planted away in the directory's copy is still held.
    await asFallback(directory, (sql) => sql.exec(`DELETE FROM _substrat_entitlements WHERE tenant_id = ? AND entitlement_key = 'sku:pro'`, t));
    expect(await directory.tenantHoldsEntitlement(t, 'sku:pro')).toBe(true);
    expect((await directory.listEntitlements(t)).map((e) => e.entitlement_key)).toEqual(['sku:basic', 'sku:pro']);
    expect((await directory.meterRows(t)).entitlements.map((e) => e.entitlement_key)).toEqual(['sku:basic', 'sku:pro']);

    // A revoke: the row it removed is its answer and its admin row's `before`.
    const revoked = entry(t, 'revokeEntitlement');
    expect(await directory.revokeEntitlement(t, 'sku:basic', revoked as never)).toMatchObject({ entitlement_key: 'sku:basic', plan: 'basic' });
    expect(await adminRowOf(directory, revoked.id)).toEqual([
      { before: { entitlementKey: 'sku:basic', expiresAt: null, quota: null, plan: 'basic' }, after: null },
    ]);
    expect(await directory.tenantHoldsEntitlement(t, 'sku:basic')).toBe(false);
    expect(await directory.revokeEntitlement(t, 'sku:basic', entry(t, 'revokeEntitlement') as never)).toBeNull();

    // The dual-write's copy of the drift is dropped; put it back as the fallback had it, then compare and flip off.
    await directory.settleDirectoryMirror();
    const [pro] = await entitlementsIn(tenantObject(t), t);
    expect(pro).toMatchObject({ entitlement_key: 'sku:pro' });
    await asFallback(directory, (sql) => insertOf(sql, '_substrat_entitlements', { tenant_id: t, ...pro }));
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
    const fromObject = await directory.listEntitlements(t);
    await flip(directory, t, 'off');
    expect(await directory.listEntitlements(t)).toEqual(fromObject);
    expect(await directory.tenantHoldsEntitlement(t, 'sku:pro')).toBe(true);
  });

  it('a tenant flipped before entitlements moved grants them in the directory, and the object owes nothing for it', async () => {
    const { directory, world } = await verified(withBasic);
    const t = world.t;
    await flip(directory, t, 'on');
    await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(`UPDATE directory_mirror_cutover SET tables = '|_substrat_roles|_substrat_tenant_tuples|_substrat_membership_fences|orgs|' WHERE tenant_id = ?`, t),
    );
    expect(await directory.grantEntitlement(t, 'sku:pro', { plan: 'pro' }, 'staff:test', entry(t, 'grantEntitlement') as never)).toMatchObject({ changed: true });
    expect(await tenantObject(t).owedAfter(`tenant:${t}`, 'global', 0)).toEqual([]);
    expect(await directory.revokeEntitlement(t, 'sku:basic', entry(t, 'revokeEntitlement') as never)).toMatchObject({ entitlement_key: 'sku:basic' });
    // The dual-write copies both to the object, unflagged: its rows were never the object's to drop.
    await directory.settleDirectoryMirror();
    expect((await entitlementsIn(tenantObject(t), t)).map((e) => e['entitlement_key'])).toEqual(['sku:pro']);
  });
});

// -- the fifth family: identity links -----------------------------------------------------------------

const PROVIDER = 'oidc:cutover';
const identitiesIn = (stub: DurableObjectStub, tenantId: string) =>
  runInDurableObject(stub, (_i, state) =>
    state.storage.sql
      .exec(`SELECT provider, external_id, principal_id, scope_id, created_at FROM _substrat_identities WHERE tenant_id = ? ORDER BY provider, external_id`, tenantId)
      .toArray(),
  );
/** p-a holds two links (one per provider), so an unlink removes, and owes, more than one key. */
const withLinks = (sql: SqlStorage, w: World): void => {
  insertOf(sql, '_substrat_identities', { provider: PROVIDER, external_id: 'sub-a', principal_id: 'p-a', tenant_id: w.t, created_at: NOW });
  insertOf(sql, '_substrat_identities', { provider: 'oidc:other', external_id: 'sub-a2', principal_id: 'p-a', tenant_id: w.t, created_at: NOW });
};

describe('directory cut-over, identity links (K-68 step 3e)', () => {
  it('a verified tenant links and unlinks first in its own object, reads its links there, and flipping it off returns it to the directory with no difference', async () => {
    const { directory, world } = await verified(withLinks);
    const t = world.t;
    expect((await flip(directory, t, 'on')).tables).toContain('_substrat_identities');

    // A link: judged and written in the object first, then the directory's fallback with its admin row.
    const linked = entry(t, 'linkIdentity');
    expect(await directory.linkIdentity(PROVIDER, 'sub-b', 'p-b', t, null, NOW, linked as never)).toBe(true);
    expect(await adminIds(directory, [linked.id])).toEqual([linked.id]);
    // The same binding again is a no-op judged in the object: no admin row.
    const again = entry(t, 'linkIdentity');
    expect(await directory.linkIdentity(PROVIDER, 'sub-b', 'p-b', t, null, NOW, again as never)).toBe(false);
    expect(await adminIds(directory, [again.id])).toEqual([]);
    // Another principal for a bound subject is refused, with its code, through the coordinator's path.
    const refused = await directory.reply('linkIdentity', [PROVIDER, 'sub-b', 'p-c', t, null, NOW, entry(t, 'linkIdentity') as never]);
    expect(refused).toMatchObject({ failure: { code: 'conflict', message: expect.stringMatching(/already bound to p-b/) } });
    expect(await identitiesIn(directory, t)).toEqual(await identitiesIn(tenantObject(t), t));
    // The cross-tenant login read stays on the directory, whose copy the fallback wrote.
    expect(await directory.identityTenants(PROVIDER, 'sub-b')).toEqual([t]);

    // The reads are the object's: a link planted away in the directory's copy still resolves.
    await asFallback(directory, (sql) => sql.exec(`DELETE FROM _substrat_identities WHERE tenant_id = ? AND external_id = 'sub-b'`, t));
    expect(await directory.resolveIdentity(t, PROVIDER, 'sub-b')).toEqual({ principal: 'p-b', scopeId: null });
    expect(await directory.resolveIdentity(t, PROVIDER, 'sub-none')).toBeUndefined();
    expect((await directory.dumpTenantIdentities(t)).map((r) => r.external_id).sort()).toEqual(['sub-a', 'sub-a2', 'sub-b']);

    // An unlink removes every link of the principal, each key owed and applied, with one admin row.
    const unlinked = entry(t, 'unlinkIdentity');
    expect(await directory.unlinkIdentity(t, 'p-a', unlinked as never)).toBe(true);
    expect(await adminIds(directory, [unlinked.id])).toEqual([unlinked.id]);
    expect(await directory.unlinkIdentity(t, 'p-a', entry(t, 'unlinkIdentity') as never)).toBe(false);
    expect((await identitiesIn(directory, t)).map((r) => r['principal_id'])).toEqual([]);
    expect(await directory.resolveIdentity(t, PROVIDER, 'sub-a')).toBeUndefined();

    // The dual-write's copy of the drift is dropped; put it back as the fallback had it, then compare and flip off.
    await directory.settleDirectoryMirror();
    const [b] = await identitiesIn(tenantObject(t), t);
    expect(b).toMatchObject({ external_id: 'sub-b', principal_id: 'p-b' });
    await asFallback(directory, (sql) => insertOf(sql, '_substrat_identities', { tenant_id: t, ...b }));
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
    const fromObject = await directory.dumpTenantIdentities(t);
    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off', recorded: true });
    expect(await directory.dumpTenantIdentities(t)).toEqual(fromObject);
    expect(await directory.resolveIdentity(t, PROVIDER, 'sub-b')).toEqual({ principal: 'p-b', scopeId: null });
  });

  // #1343 phase 4: a link that names no scope is given one in one statement, never unlinked and linked
  // again, so the person is never without it; a link naming a scope, or held by another principal, is not moved.
  it('names a scope on a scopeless link in one write, in the directory and in a cut-over tenant\'s object, and moves no other link', async () => {
    const { directory, world } = await verified(withLinks);
    const t = world.t;
    const scoped = entry(t, 'scopeIdentityLink');
    expect(await directory.scopeIdentityLink(t, PROVIDER, 'sub-a', 'p-a', 'scope-d', scoped as never)).toBe(true);
    expect(await adminIds(directory, [scoped.id])).toEqual([scoped.id]);
    expect(await directory.resolveIdentity(t, PROVIDER, 'sub-a')).toEqual({ principal: 'p-a', scopeId: 'scope-d' });
    // Named already, by this write or any other: not moved, and no admin row.
    const again = entry(t, 'scopeIdentityLink');
    expect(await directory.scopeIdentityLink(t, PROVIDER, 'sub-a', 'p-a', 'scope-e', again as never)).toBe(false);
    expect(await adminIds(directory, [again.id])).toEqual([]);
    expect(await directory.resolveIdentity(t, PROVIDER, 'sub-a')).toEqual({ principal: 'p-a', scopeId: 'scope-d' });
    // Held by another principal: not moved.
    expect(await directory.scopeIdentityLink(t, 'oidc:other', 'sub-a2', 'p-x', 'scope-d', entry(t, 'scopeIdentityLink') as never)).toBe(false);

    // Cut over: written first in the object, then the directory's fallback, which agree.
    expect((await flip(directory, t, 'on')).tables).toContain('_substrat_identities');
    const cut = entry(t, 'scopeIdentityLink');
    expect(await directory.scopeIdentityLink(t, 'oidc:other', 'sub-a2', 'p-a', 'scope-d', cut as never)).toBe(true);
    expect(await adminIds(directory, [cut.id])).toEqual([cut.id]);
    expect(await directory.resolveIdentity(t, 'oidc:other', 'sub-a2')).toEqual({ principal: 'p-a', scopeId: 'scope-d' });
    expect(await identitiesIn(directory, t)).toEqual(await identitiesIn(tenantObject(t), t));
  });

  it('two links of one subject to different principals at once: exactly one wins, in the object and in the directory', async () => {
    const { directory, world } = await verified(withLinks);
    const t = world.t;
    await flip(directory, t, 'on');
    const results = await Promise.all(
      ['p-x', 'p-y'].map((p) => directory.reply('linkIdentity', [PROVIDER, 'sub-race', p, t, null, NOW, entry(t, 'linkIdentity') as never])),
    );
    expect(results.filter((r) => r.failure === undefined)).toEqual([{ value: true }]);
    expect(results.filter((r) => r.failure !== undefined)).toEqual([{ failure: expect.objectContaining({ code: 'conflict' }) }]);
    const winner = (await directory.resolveIdentity(t, PROVIDER, 'sub-race'))!.principal;
    expect(['p-x', 'p-y']).toContain(winner);
    expect(await identitiesIn(directory, t)).toEqual(await identitiesIn(tenantObject(t), t));
  });

  it('an unlink the object made whose fallback never landed is in flight, and a flip off drains every key of it before reads return', async () => {
    const { directory, world } = await verified(withLinks);
    const t = world.t;
    const on = await flip(directory, t, 'on');
    // The object committed; the directory never heard back (an eviction between the two).
    const audit = entry(t, 'unlinkIdentity');
    const { seq } = await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
      version: on.sinceVersion + 1, tenantId: t, op: { kind: 'unlinkIdentity', principal: 'p-a', audit },
    });
    expect(seq).toBe(1);
    expect(await directory.resolveIdentity(t, PROVIDER, 'sub-a')).toBeUndefined();
    // The directory's page still names both keys, which the object no longer holds: both are owed, so
    // 3d counts them in flight rather than as missing.
    const keys = [JSON.stringify([t, PROVIDER, 'sub-a']), JSON.stringify([t, 'oidc:other', 'sub-a2'])].sort();
    const answer = await tenantObject(t).compareMirror(`tenant:${t}`, 'global', {
      table: '_substrat_identities', after: null, upTo: null, rows: keys.map((key) => ({ key, digest: 'held-by-the-directory' })),
    });
    expect(answer.missing.sort()).toEqual(keys);
    expect([...answer.parked].sort()).toEqual(keys);
    // Off drains it, with its admin row, before the directory serves the tenant again.
    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off', appliedSeq: 1 });
    expect(await identitiesIn(directory, t)).toEqual([]);
    expect(await adminIds(directory, [audit.id])).toEqual([audit.id]);
    expect(await tenantObject(t).owedAfter(`tenant:${t}`, 'global', 1)).toEqual([]);
  });

  it('a tenant flipped before identity links moved links them in the directory, and the object owes nothing for it', async () => {
    const { directory, world } = await verified(withLinks);
    const t = world.t;
    await flip(directory, t, 'on');
    await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(
        `UPDATE directory_mirror_cutover SET tables = '|_substrat_roles|_substrat_tenant_tuples|_substrat_membership_fences|orgs|_substrat_entitlements|' WHERE tenant_id = ?`,
        t,
      ),
    );
    expect(await directory.linkIdentity(PROVIDER, 'sub-b', 'p-b', t, null, NOW, entry(t, 'linkIdentity') as never)).toBe(true);
    expect(await directory.unlinkIdentity(t, 'p-a', entry(t, 'unlinkIdentity') as never)).toBe(true);
    expect(await tenantObject(t).owedAfter(`tenant:${t}`, 'global', 0)).toEqual([]);
    // The dual-write copies both to the object, unflagged: its rows were never the object's to drop.
    await directory.settleDirectoryMirror();
    expect((await identitiesIn(tenantObject(t), t)).map((r) => r['external_id'])).toEqual(['sub-b']);
  });
});

// -- the sixth family: connect links ------------------------------------------------------------------

const FAR = '2999-01-01T00:00:00.000Z';
/** Link ids are ULIDs (the kernel parses every row it reads): `a` to spend, `b` to revoke, `fresh` to mint. */
const L = { a: ulid(), b: ulid(), fresh: ulid(), none: ulid() };
const linksIn = (stub: DurableObjectStub, tenantId: string) =>
  runInDurableObject(stub, (_i, state) =>
    state.storage.sql
      .exec(`SELECT id, scope_id, provider, status, used_at, account_ref, expires_at FROM _substrat_connect_links WHERE tenant_id = ? ORDER BY id`, tenantId)
      .toArray(),
  );
const adminActionOf = (directory: Directory, id: string) =>
  runInDurableObject(directory, (_i, state) =>
    state.storage.sql.exec(`SELECT action, tenant_id, scope_id, after FROM _substrat_admin_log WHERE id = ?`, id).toArray().map((r) => ({
      action: r['action'], tenantId: r['tenant_id'], scopeId: r['scope_id'], after: JSON.parse(r['after'] as string),
    })),
  );
/** Two outstanding links on the tenant's scope: L.a to spend, L.b to revoke. */
const withConnectLinks = (sql: SqlStorage, w: World): void => {
  for (const id of [L.a, L.b]) {
    insertOf(sql, '_substrat_connect_links', {
      id, tenant_id: w.t, scope_id: w.scope, vertical: 'meridian', provider: 'fortnox', status: 'outstanding', created_by: 'p-a',
      created_at: NOW, expires_at: FAR,
    });
  }
};
const keyOf = (w: World, id: string) => ({ tenantId: w.t, scopeId: w.scope, id });

describe('directory cut-over, connect links (K-68 step 3e)', () => {
  it('a verified tenant mints, revokes, spends and restores its connect links first in its own object, reads them there, and flipping it off returns it to the directory with no difference', async () => {
    const { directory, world } = await verified(withConnectLinks);
    const t = world.t;
    expect((await flip(directory, t, 'on')).tables).toContain('_substrat_connect_links');

    // A mint: written in the object first, then the directory's fallback with its completed admin row.
    const minted = entry(t, 'mintConnectLink');
    const link = await directory.insertConnectLink(
      { id: L.fresh, tenantId: t, scopeId: world.scope, vertical: 'meridian', provider: 'fortnox', createdBy: 'p-a', subjectRef: null, returnUrl: null, createdAt: NOW, expiresAt: FAR },
      minted as never,
    );
    expect(link).toMatchObject({ id: L.fresh, status: 'outstanding' });
    expect(await adminActionOf(directory, minted.id)).toEqual([
      { action: 'mintConnectLink', tenantId: t, scopeId: world.scope, after: expect.objectContaining({ id: L.fresh, provider: 'fortnox' }) },
    ]);

    // A revocation moves once; the second is a no-op judged in the object, with no admin row.
    const revoked = entry(t, 'revokeConnectLink');
    expect(await directory.revokeConnectLink(keyOf(world, L.b), revoked as never)).toMatchObject({ changed: true, link: { status: 'revoked' } });
    const again = entry(t, 'revokeConnectLink');
    expect(await directory.revokeConnectLink(keyOf(world, L.b), again as never)).toMatchObject({ changed: false });
    expect(await adminIds(directory, [revoked.id, again.id])).toEqual([revoked.id]);
    expect(await directory.revokeConnectLink(keyOf(world, L.none), entry(t, 'revokeConnectLink') as never)).toBeUndefined();

    // A consume spends it once; a second, and one of the revoked link, are refused as data.
    const spent = entry(t, 'consumeConnectLink');
    const input = { ...keyOf(world, L.fresh), provider: 'fortnox', accountRef: 'acct-1' };
    expect(await directory.consumeConnectLink(input, NOW, spent as never)).toMatchObject({ ok: true, link: { status: 'used', accountRef: 'acct-1' } });
    expect(await directory.consumeConnectLink(input, NOW, entry(t, 'consumeConnectLink') as never)).toEqual({ ok: false, reason: 'used' });
    expect(await directory.consumeConnectLink({ ...keyOf(world, L.b), provider: 'fortnox' }, NOW, entry(t, 'consumeConnectLink') as never)).toEqual({
      ok: false, reason: 'revoked',
    });
    // The callback failed to store the credential: the link goes back to outstanding.
    const restored = entry(t, 'restoreConnectLink');
    expect(await directory.restoreConnectLink(keyOf(world, L.fresh), NOW, restored as never)).toMatchObject({ status: 'outstanding', accountRef: null });
    expect(await adminIds(directory, [spent.id, restored.id]).then((ids) => ids.sort())).toEqual([spent.id, restored.id].sort());
    expect(await linksIn(directory, t)).toEqual(await linksIn(tenantObject(t), t));

    // The reads are the object's: a link planted away in the directory's copy is still read and listed.
    await asFallback(directory, (sql) => sql.exec(`DELETE FROM _substrat_connect_links WHERE id = ?`, L.a));
    expect(await directory.readConnectLink(keyOf(world, L.a))).toMatchObject({ id: L.a, status: 'outstanding' });
    expect(await directory.readConnectLink(keyOf(world, L.none))).toBeUndefined();
    const listed = await directory.listConnectLinks({ tenantId: t, scopeId: world.scope, outstandingOnly: true }, NOW);
    expect(listed.map((l) => l.id).sort()).toEqual([L.a, L.fresh].sort());

    // The dual-write's copy of the drift is dropped; put it back as the fallback had it, then compare and flip off.
    await directory.settleDirectoryMirror();
    const a = await runInDurableObject(tenantObject(t), (_i, state) =>
      state.storage.sql
        .exec(
          `SELECT id, tenant_id, scope_id, vertical, provider, status, created_by, subject_ref, return_url, created_at, expires_at, used_at, account_ref, account_label
           FROM _substrat_connect_links WHERE id = ?`, L.a,
        )
        .toArray()[0]!,
    );
    await asFallback(directory, (sql) => insertOf(sql, '_substrat_connect_links', a as Record<string, string | null>));
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
    const fromObject = await directory.listConnectLinks({ tenantId: t }, NOW);
    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off', recorded: true });
    expect(await directory.listConnectLinks({ tenantId: t }, NOW)).toEqual(fromObject);
    expect(await directory.readConnectLink(keyOf(world, L.a))).toMatchObject({ id: L.a, status: 'outstanding' });
  });

  it('two consumes of one link at once: exactly one spends it, in the object and in the directory', async () => {
    const { directory, world } = await verified(withConnectLinks);
    const t = world.t;
    await flip(directory, t, 'on');
    const audits = [entry(t, 'consumeConnectLink'), entry(t, 'consumeConnectLink')];
    const results = await Promise.all(
      audits.map((audit, i) => directory.consumeConnectLink({ ...keyOf(world, L.a), provider: 'fortnox', accountRef: `acct-${i}` }, NOW, audit as never)),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: 'used' }]);
    expect(await adminIds(directory, audits.map((a) => a.id))).toHaveLength(1);
    expect(await linksIn(directory, t)).toEqual(await linksIn(tenantObject(t), t));
  });

  it('a consume the object made whose fallback never landed is in flight, and the next first write drains it before the flip off', async () => {
    const { directory, world } = await verified(withConnectLinks);
    const t = world.t;
    const on = await flip(directory, t, 'on');
    // The object committed; the directory never heard back (an eviction between the two).
    const audit = entry(t, 'consumeConnectLink');
    const { result, seq } = await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
      version: on.sinceVersion + 1, tenantId: t, op: { kind: 'consumeConnectLink', input: { ...keyOf(world, L.a), provider: 'fortnox' }, now: NOW, audit },
    });
    expect(result).toMatchObject({ consumed: { ok: true } });
    expect(seq).toBe(1);
    // Reads answer from the object at once: the link is spent.
    expect(await directory.readConnectLink(keyOf(world, L.a))).toMatchObject({ status: 'used' });
    // The directory's page still holds the outstanding row: the key is owed, so 3d counts it in flight.
    const key = JSON.stringify([L.a]);
    const answer = await tenantObject(t).compareMirror(`tenant:${t}`, 'global', {
      table: '_substrat_connect_links', after: null, upTo: null, rows: [{ key, digest: 'held-by-the-directory' }],
    });
    expect([...answer.parked]).toEqual([key]);
    // A callback retry is refused in the object; being a first write, it drains what is owed before it.
    expect(await directory.consumeConnectLink({ ...keyOf(world, L.a), provider: 'fortnox' }, NOW, entry(t, 'consumeConnectLink') as never)).toEqual({
      ok: false, reason: 'used',
    });
    // Off finds nothing left owed, and the directory serves the tenant again with the spent link and its admin row.
    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off', appliedSeq: 1 });
    expect((await linksIn(directory, t)).find((r) => r['id'] === L.a)).toMatchObject({ status: 'used' });
    expect(await adminActionOf(directory, audit.id)).toEqual([expect.objectContaining({ action: 'consumeConnectLink', scopeId: world.scope })]);
    expect(await tenantObject(t).owedAfter(`tenant:${t}`, 'global', 1)).toEqual([]);
  });

  it('a tenant flipped before connect links moved mints and spends them in the directory, and the object owes nothing for it', async () => {
    const { directory, world } = await verified(withConnectLinks);
    const t = world.t;
    await flip(directory, t, 'on');
    await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(
        `UPDATE directory_mirror_cutover SET tables = '|_substrat_roles|_substrat_tenant_tuples|_substrat_membership_fences|orgs|_substrat_entitlements|_substrat_identities|' WHERE tenant_id = ?`,
        t,
      ),
    );
    await directory.insertConnectLink(
      { id: L.fresh, tenantId: t, scopeId: world.scope, vertical: 'meridian', provider: 'fortnox', createdBy: 'p-a', subjectRef: null, returnUrl: null, createdAt: NOW, expiresAt: FAR },
      entry(t, 'mintConnectLink') as never,
    );
    expect(await directory.consumeConnectLink({ ...keyOf(world, L.a), provider: 'fortnox' }, NOW, entry(t, 'consumeConnectLink') as never)).toMatchObject({ ok: true });
    expect(await tenantObject(t).owedAfter(`tenant:${t}`, 'global', 0)).toEqual([]);
    // The dual-write copies both to the object, unflagged: its rows were never the object's to drop.
    await directory.settleDirectoryMirror();
    const copied = new Map((await linksIn(tenantObject(t), t)).map((r) => [r['id'], r['status']]));
    expect(copied).toEqual(new Map([[L.a, 'used'], [L.b, 'outstanding'], [L.fresh, 'outstanding']]));
  });
});

// -- the seventh family: a connection's record, sealed credential, sealing keys and connector state ---

const CONNECTION_TABLES = ['_substrat_connections', '_substrat_connection_secrets', '_substrat_connection_keys', '_substrat_connector_state'];
const C = { fresh: `conn-${ulid()}`, twin: `conn-${ulid()}` };
/** Every row of the tenant's connections, family table by table, as one store holds them. */
const connectionRowsIn = (stub: DurableObjectStub, tenantId: string) =>
  runInDurableObject(stub, (_i, state) => {
    const sql = state.storage.sql;
    const ids = `SELECT id FROM _substrat_connections WHERE tenant_id = ?`;
    return {
      connections: sql.exec(`SELECT * FROM _substrat_connections WHERE tenant_id = ? ORDER BY id`, tenantId).toArray(),
      secrets: sql.exec(`SELECT * FROM _substrat_connection_secrets WHERE connection_id IN (${ids}) ORDER BY connection_id`, tenantId).toArray(),
      keys: sql.exec(`SELECT * FROM _substrat_connection_keys WHERE connection_id IN (${ids}) ORDER BY connection_id, key_id`, tenantId).toArray(),
      state: sql.exec(`SELECT * FROM _substrat_connector_state WHERE connection_id IN (${ids}) ORDER BY connection_id, state_key`, tenantId).toArray(),
    };
  });
const connRow = (w: World, id: string) => ({
  id, tenantId: w.t, vertical: 'meridian', provider: 'fortnox', label: 'Fortnox', externalAccountRef: null, scopes: '[]', expiresAt: null,
  createdBy: 'p-a', createdAt: NOW, keyId: 'k1', ciphertext: 'sealed-1', ownerScopeId: null,
});
const scopeGrant = (w: World, connectionId: string) => ({
  connectionId, tenantId: w.t, permission: 'tickets:read', scopeId: w.scope, expiresAt: null, grantedBy: 'staff:test', grantedAt: NOW,
});
/** The tenant's scope runs the vertical its new connection is for, so a scope grant can name it. */
const withMeridianScope = (sql: SqlStorage, w: World): void => {
  sql.exec(`UPDATE scopes SET vertical = 'meridian' WHERE scope_id = ?`, w.scope);
};

describe('directory cut-over, connections (K-68 step 3e)', () => {
  it('a connection call that names its tenant is held to it: the right one is served, another is refused before anything is written', async () => {
    // A directory with no cut-over: the check holds whichever store has the connection.
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`named-${ulid()}`)) as unknown as Directory;
    const world = { t: ulid(), other: ulid(), connection: `conn-${ulid()}` };
    await runInDurableObject(directory as unknown as DurableObjectStub, (_i, state) => {
      for (const id of [world.t, world.other]) insertOf(state.storage.sql, 'tenants', { tenant_id: id, slug: `n-${id.toLowerCase()}`, name: 'N', status: 'active', created_at: NOW });
      insertOf(state.storage.sql, '_substrat_connections', { id: world.connection, tenant_id: world.t });
    });
    await directory.putConnectorState(world.connection, 'named', '"mine"', NOW, world.t);
    expect(await directory.getConnectorState(world.connection, 'named', world.t)).toBe('"mine"');
    expect(await directory.listConnectorState(world.connection, 'named', world.t)).toEqual([{ key: 'named', value: '"mine"' }]);
    expect(await directory.recordConnectionUse(world.connection, null, NOW, world.t)).toMatchObject({ tenantId: world.t });
    const key = { connectionId: world.connection, keyId: 'sk-1', publicKey: 'pub-1', wrappedKeyId: 'w', wrappedPrivate: 'wp-1', createdAt: NOW };
    expect(await directory.insertConnectionKey(key, world.t)).toEqual({ key_id: 'sk-1', public_key: 'pub-1' });
    await directory.updateConnectionSecret(world.connection, 'k1', 'sealed-mine', null, NOW, entry(world.t, 'reconnect') as never);
    for (const call of [
      () => directory.recordConnectionUse(world.connection, 'boom', NOW, world.other),
      () => directory.putConnectorState(world.connection, 'named', '"theirs"', NOW, world.other),
      () => directory.swapConnectorState(world.connection, 'named', '"mine"', '"theirs"', NOW, world.other),
      () => directory.putConnectorStateFenced(world.connection, 'named', '"mine"', [{ key: 'named', value: '"theirs"' }], NOW, world.other),
      () => directory.getConnectorState(world.connection, 'named', world.other),
      () => directory.listConnectorState(world.connection, undefined, world.other),
      () => directory.readConnection(world.connection, world.other),
      () => directory.readConnectionKeys(world.connection, world.other),
      () => directory.insertConnectionKey({ ...key, keyId: 'sk-2' }, world.other),
      () => directory.updateConnectionSecret(world.connection, 'k2', 'sealed-theirs', FAR, NOW, entry(world.other, 'reconnect') as never),
      () => directory.revokeConnection(world.connection, NOW, entry(world.other, 'disconnect') as never),
    ]) {
      await expect(call).rejects.toThrow(/does not belong to tenant/);
    }
    expect(await directory.getConnectorState(world.connection, 'named')).toBe('"mine"');
    expect(await directory.readConnection(world.connection, world.t)).toMatchObject({ last_error: null, expires_at: null, revoked_at: null });
    expect((await directory.readConnectionKeys(world.connection, world.t)).map((k) => k.key_id)).toEqual(['sk-1']);
  });

  it('a verified tenant creates, keys, re-seals, uses, keeps state on and revokes its connections first in its own object, reads them there, and flipping it off returns it to the directory with no difference', async () => {
    const { directory, world } = await verified(withMeridianScope);
    const t = world.t;
    expect((await flip(directory, t, 'on')).tables).toEqual(expect.arrayContaining(CONNECTION_TABLES));

    // Created first in the object with its sealed credential; the directory gets both with the admin row.
    const created = entry(t, 'connect');
    await directory.insertConnection(connRow(world, C.fresh), created as never);
    expect(await adminIds(directory, [created.id])).toEqual([created.id]);
    // A second live one for the same account is refused in the object, as the directory refuses it, and routes nowhere.
    await expect(() => directory.insertConnection(connRow(world, C.twin), entry(t, 'connect') as never)).rejects.toThrow(/already has a live 'fortnox' connection/);
    expect(await directory.readConnection(C.twin)).toBeUndefined();
    // Its id is claimed in the registry, by which a provider's callback finds the tenant.
    await directory.settleDirectoryMirror();
    expect(await registryStub(env.DIRECTORY_REGISTRY).readClaim('connection', C.fresh)).toMatchObject({ holder: t, state: 'confirmed' });

    // Its sealing key is minted once, and a racing second mint adopts it (#687).
    const key = { connectionId: C.fresh, keyId: 'sk-1', publicKey: 'pub-1', wrappedKeyId: 'w', wrappedPrivate: 'wp-1', createdAt: NOW };
    expect(await directory.insertConnectionKey(key)).toEqual({ key_id: 'sk-1', public_key: 'pub-1' });
    expect(await directory.insertConnectionKey({ ...key, keyId: 'sk-2', publicKey: 'pub-2' })).toEqual({ key_id: 'sk-1', public_key: 'pub-1' });

    // Re-sealed, used, and its state kept: each first in the object.
    const resealed = entry(t, 'reconnect');
    await directory.updateConnectionSecret(C.fresh, 'k2', 'sealed-2', FAR, NOW, resealed as never);
    expect(await directory.recordConnectionUse(C.fresh, 'boom', NOW)).toEqual({ tenantId: t, vertical: 'meridian', provider: 'fortnox' });
    await directory.putConnectorState(C.fresh, 'cursor', '"a"', NOW);
    expect(await directory.swapConnectorState(C.fresh, 'cursor', '"stale"', '"b"', NOW)).toBe(false);
    expect(await directory.swapConnectorState(C.fresh, 'cursor', '"a"', '"b"', NOW)).toBe(true);
    expect(await directory.putConnectorStateFenced(C.fresh, 'cursor', '"b"', [{ key: 'page', value: '2' }], NOW)).toBe(true);
    expect(await directory.putConnectorStateFenced(C.fresh, 'cursor', '"a"', [{ key: 'page', value: '3' }], NOW)).toBe(false);
    expect(await adminIds(directory, [resealed.id])).toEqual([resealed.id]);
    // #2614: moved to an outside release by compare-and-set, its admin row with it; a move from a digest it does not hold writes neither.
    const [chosen, stale] = [entry(t, 'select'), entry(t, 'select')];
    expect(await directory.selectConnectorReleaseAndAudit(C.fresh, null, 'a'.repeat(64), chosen as never)).toBe(true);
    expect(await directory.selectConnectorReleaseAndAudit(C.fresh, null, 'b'.repeat(64), stale as never)).toBe(false);
    expect(await directory.readConnection(C.fresh)).toMatchObject({ release_digest: 'a'.repeat(64) });
    expect(await adminIds(directory, [chosen.id, stale.id])).toEqual([chosen.id]);
    expect(await connectionRowsIn(directory, t)).toEqual(await connectionRowsIn(tenantObject(t), t));
    // A directory path that would write a cut-over connection's rows first, its state's included, is refused.
    await expect(
      runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`UPDATE _substrat_connector_state SET value = 'x' WHERE connection_id = ?`, C.fresh)),
    ).rejects.toThrow(/directory cut-over/);

    // The reads are the object's: a drift planted in the directory's copy is not what they answer, but the fleet's read is the copy's.
    await asFallback(directory, (sql) => sql.exec(`UPDATE _substrat_connections SET label = 'drift' WHERE id = ?`, C.fresh));
    expect(await directory.readConnection(C.fresh)).toMatchObject({ label: 'Fortnox', status: 'error', last_error: 'boom', expires_at: FAR });
    expect((await directory.listConnections({ tenantId: t })).find((c) => c.id === C.fresh)?.label).toBe('Fortnox');
    expect((await directory.listConnections({})).find((c) => c.id === C.fresh)?.label).toBe('drift');
    expect(await directory.readLiveConnection(t, 'meridian', 'fortnox')).toMatchObject({ id: C.fresh, label: 'Fortnox', key_id: 'k2', ciphertext: 'sealed-2' });
    expect(await directory.readConnectionKeys(C.fresh)).toEqual([{ key_id: 'sk-1', public_key: 'pub-1', wrapped_key_id: 'w', wrapped_private: 'wp-1', retired_at: null }]);
    expect(await directory.getConnectorState(C.fresh, 'cursor')).toBe('"b"');
    expect(await directory.listConnectorState(C.fresh)).toEqual([{ key: 'cursor', value: '"b"' }, { key: 'page', value: '2' }]);
    await asFallback(directory, (sql) => sql.exec(`UPDATE _substrat_connections SET label = 'Fortnox' WHERE id = ?`, C.fresh));

    // A scope's grant: the connection judged and the record written first in the object (the eighth family).
    expect(await directory.grantConnectionInDirectory(scopeGrant(world, C.fresh), entry(t, 'grantToConnection') as never)).toEqual({ vertical: 'meridian' });

    // Revoked first in the object, its credential, state and grant records with it; the directory gets them with the fallback.
    const revokedAt = '2026-11-30T00:00:00.000Z';
    const revoked = entry(t, 'revokeConnection');
    const again = entry(t, 'revokeConnection');
    expect(await directory.revokeConnection(C.fresh, revokedAt, revoked as never)).toBe(true);
    expect(await directory.revokeConnection(C.fresh, revokedAt, again as never)).toBe(false);
    expect(await adminIds(directory, [revoked.id, again.id])).toEqual([revoked.id]);
    const grants = await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(`SELECT scope_id, revoked_at FROM _substrat_connection_grants WHERE connection_id = ?`, C.fresh).toArray(),
    );
    expect(grants).toEqual([{ scope_id: world.scope, revoked_at: revokedAt }]);
    expect(await directory.readLiveConnection(t, 'meridian', 'fortnox')).toBeUndefined();
    await expect(() => directory.grantConnectionInDirectory(scopeGrant(world, C.fresh), entry(t, 'grantToConnection') as never)).rejects.toThrow(/is revoked/);

    const fromObject = await connectionRowsIn(tenantObject(t), t);
    expect(fromObject.secrets).toEqual([]);
    expect(await connectionRowsIn(directory, t)).toEqual(fromObject);
    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off', recorded: true });
    expect(await directory.readConnection(C.fresh)).toMatchObject({ status: 'revoked', revoked_at: revokedAt });
    expect(await directory.listConnectorState(world.connection)).toEqual([{ key: 'cursor', value: 'v1' }]);
  });

  it('a connection the object created whose fallback never landed is routed to it at once, and the next first write drains it before the flip off', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    const on = await flip(directory, t, 'on');
    // The directory routed the id and the object committed; the directory never heard back (an eviction between the two).
    await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(`INSERT INTO directory_mirror_cutover_connections (connection_id, tenant_id, at) VALUES (?, ?, ?)`, C.fresh, t, NOW),
    );
    const audit = entry(t, 'connect');
    const { result, seq } = await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
      version: on.sinceVersion + 1, tenantId: t, op: { kind: 'connection', op: { kind: 'insertConnection', row: connRow(world, C.fresh), audit } },
    });
    expect(result).toEqual({ connection: { inserted: true } });
    expect(seq).toBe(1);
    // A call naming it reaches the object at once.
    expect(await directory.readConnection(C.fresh)).toMatchObject({ id: C.fresh, tenant_id: t });
    // A first write drains what is owed before it: the directory's copy then holds the connection, and its route goes.
    await directory.putConnectorState(C.fresh, 'cursor', '"x"', NOW);
    const routes = await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT connection_id FROM directory_mirror_cutover_connections`).toArray());
    expect(routes).toEqual([]);
    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off', appliedSeq: 2 });
    expect(await directory.readConnection(C.fresh)).toMatchObject({ id: C.fresh, label: 'Fortnox' });
    expect(await directory.getConnectorState(C.fresh, 'cursor')).toBe('"x"');
    expect(await adminIds(directory, [audit.id])).toEqual([audit.id]);
  });

  it('a tenant flipped before connections moved keeps them in the directory, and the object owes nothing for them', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    await flip(directory, t, 'on');
    await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(
        `UPDATE directory_mirror_cutover SET tables = '|_substrat_roles|_substrat_tenant_tuples|_substrat_membership_fences|orgs|_substrat_entitlements|_substrat_identities|_substrat_connect_links|' WHERE tenant_id = ?`,
        t,
      ),
    );
    await directory.insertConnection(connRow(world, C.fresh), entry(t, 'connect') as never);
    await directory.putConnectorState(world.connection, 'cursor', 'v2', NOW);
    expect(await directory.revokeConnection(world.connection, NOW)).toBe(true);
    expect(await tenantObject(t).owedAfter(`tenant:${t}`, 'global', 0)).toEqual([]);
    // The dual-write copies all of it to the object, unflagged: its rows were never the object's to drop.
    await directory.settleDirectoryMirror();
    expect(await connectionRowsIn(tenantObject(t), t)).toEqual(await connectionRowsIn(directory, t));
  });
});

// -- the eighth family: a connection's grants --------------------------------------------------------

const GRANTS = '_substrat_connection_grants';
const THEIRS = `conn-${ulid()}`;
const grantsIn = (stub: DurableObjectStub, tenantId: string) =>
  runInDurableObject(stub, (_i, state) =>
    state.storage.sql
      .exec(
        `SELECT connection_id, permission, scope_id, vertical, expires_at, granted_by, granted_at, revoked_at FROM ${GRANTS}
          WHERE tenant_id = ? ORDER BY connection_id, permission, COALESCE(scope_id, '')`,
        tenantId,
      )
      .toArray(),
  );
const tenantGrant = (w: World, connectionId: string, permission: string) => ({
  connectionId, tenantId: w.t, permission, scopeId: null, expiresAt: null, grantedBy: 'staff:test', grantedAt: NOW,
});
const grantRow = (w: World, permission: string, scopeId: string | null) => ({
  connection_id: w.connection, tenant_id: w.t, vertical: 'meridian', permission, scope_id: scopeId, expires_at: null,
  granted_by: 'staff:seed', granted_at: NOW, revoked_at: null,
});
/**
 * The tenant's connection and scope run one vertical, another tenant holds a connection, and two grant
 * records come from before the flip: a tenant-wide one (its target keyed `''`) and a scope's.
 */
const withGrants = (sql: SqlStorage, w: World): void => {
  withMeridianScope(sql, w);
  sql.exec(`UPDATE _substrat_connections SET vertical = 'meridian', revoked_at = NULL WHERE id = ?`, w.connection);
  insertOf(sql, '_substrat_connections', { id: THEIRS, tenant_id: w.other, vertical: 'meridian', revoked_at: null });
  insertOf(sql, GRANTS, grantRow(w, 'audit:read', null));
  insertOf(sql, GRANTS, grantRow(w, 'audit:read', w.scope));
};

describe('directory cut-over, connection grants (K-68 step 3e)', () => {
  it('a verified tenant grants and revokes on its connections first in its own object, reads the grants there, and flipping it off returns them to the directory with no difference', async () => {
    const { directory, world } = await verified(withGrants);
    const t = world.t;
    expect((await flip(directory, t, 'on')).tables).toContain(GRANTS);

    // Tenant-wide: judged, recorded and its tuple written first in the object; the directory gets them with the admin row.
    const granted = entry(t, 'grantToConnection');
    expect(await directory.grantConnectionInDirectory(tenantGrant(world, world.connection, 'tickets:read'), granted as never)).toEqual({ vertical: 'meridian' });
    // A re-grant upserts the same key, in either store.
    expect(await directory.grantConnectionInDirectory({ ...tenantGrant(world, world.connection, 'tickets:read'), expiresAt: FAR }, entry(t, 'grantToConnection') as never)).toEqual({ vertical: 'meridian' });
    // A scope's, its scope read here and handed in.
    const scoped = entry(t, 'grantToConnection');
    expect(await directory.grantConnectionInDirectory(scopeGrant(world, world.connection), scoped as never)).toEqual({ vertical: 'meridian' });
    expect(await adminIds(directory, [granted.id, scoped.id])).toEqual([granted.id, scoped.id].sort());

    // Refused as the directory refuses, writing nothing: a scope running another vertical, another tenant's connection, an unknown scope.
    const before = await grantsIn(tenantObject(t), t);
    // The scope's vertical is read from the tenant's object, whose scopes are the ninth family's (K-68 step 3f).
    const planted = (vertical: string) =>
      runInDurableObject(tenantObject(t), (_i, state) => state.storage.sql.exec(`UPDATE scopes SET vertical = ? WHERE scope_id = ?`, vertical, world.scope));
    await planted('other');
    await expect(() => directory.grantConnectionInDirectory({ ...scopeGrant(world, world.connection), permission: 'tickets:write' }, entry(t, 'grantToConnection') as never)).rejects.toThrow(/runs 'other'/);
    await planted('meridian');
    await expect(() => directory.grantConnectionInDirectory(tenantGrant(world, THEIRS, 'tickets:read'), entry(t, 'grantToConnection') as never)).rejects.toThrow(/belongs to tenant/);
    await expect(() => directory.grantConnectionInDirectory({ ...scopeGrant(world, world.connection), scopeId: ulid() }, entry(t, 'grantToConnection') as never)).rejects.toThrow(/unknown scope/);
    expect(await grantsIn(tenantObject(t), t)).toEqual(before);

    expect(await grantsIn(directory, t)).toEqual(before);
    expect(before.filter((g) => g['permission'] === 'tickets:read')).toMatchObject([
      { scope_id: null, expires_at: FAR, revoked_at: null },
      { scope_id: world.scope, revoked_at: null },
    ]);
    expect((await tuplesIn(tenantObject(t), t)).filter((r) => r['subject'] === `connection:${world.connection}`)).toMatchObject([
      { relation: 'granted:tickets:read', object: `tenant:${t}`, expires_at: FAR },
    ]);
    // A directory write of a cut-over tenant's grant records is refused.
    await expect(runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`UPDATE ${GRANTS} SET granted_by = 'x' WHERE tenant_id = ?`, t))).rejects.toThrow(/directory cut-over/);
    // The gather read is the object's: a record planted in the directory's copy is not what it answers.
    await asFallback(directory, (sql) => insertOf(sql, GRANTS, grantRow(world, 'drift:read', null)));
    expect((await directory.listConnectionGrants(t)).map((g) => g.permission)).not.toContain('drift:read');
    await asFallback(directory, (sql) => sql.exec(`DELETE FROM ${GRANTS} WHERE permission = 'drift:read'`));

    // The scope's grant revoked first in the object, with its admin row; a second revoke moves nothing and writes none.
    const revoked = entry(t, 'revokeFromConnection');
    const again = entry(t, 'revokeFromConnection');
    const scopeRevoke = { connectionId: world.connection, tenantId: t, permission: 'tickets:read', scopeId: world.scope, revokedAt: NOW };
    expect(await directory.revokeConnectionGrantInDirectory({ ...scopeRevoke, tupleChanged: true }, revoked as never)).toEqual({ changed: true });
    expect(await directory.revokeConnectionGrantInDirectory({ ...scopeRevoke, tupleChanged: false }, again as never)).toEqual({ changed: false });
    expect(await adminIds(directory, [revoked.id, again.id])).toEqual([revoked.id]);
    // A tuple the coordinator removed while a racing revocation had already tombstoned the record moves no
    // row here, and is still audited, as the directory audits it.
    const raced = entry(t, 'revokeFromConnection');
    expect(await directory.revokeConnectionGrantInDirectory({ ...scopeRevoke, tupleChanged: true }, raced as never)).toEqual({ changed: false });
    expect(await adminIds(directory, [revoked.id, again.id, raced.id])).toEqual([revoked.id, raced.id].sort());

    // Revoking the connection tombstones every live record of it first in the object, and the directory's with the fallback.
    const revokedAt = '2026-11-30T00:00:00.000Z';
    expect(await directory.revokeConnection(world.connection, revokedAt)).toBe(true);
    expect(await directory.listConnectionGrants(t)).toEqual([]);
    const settled = await grantsIn(tenantObject(t), t);
    expect(settled.filter((g) => g['revoked_at'] === null)).toEqual([]);
    expect(settled.filter((g) => g['revoked_at'] === revokedAt)).toHaveLength(3);
    expect(await grantsIn(directory, t)).toEqual(settled);
    await expect(() => directory.grantConnectionInDirectory(tenantGrant(world, world.connection, 'tickets:read'), entry(t, 'grantToConnection') as never)).rejects.toThrow(/is revoked/);

    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off', recorded: true });
    expect(await grantsIn(directory, t)).toEqual(settled);
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, missing: 0, extra: 0, differs: 0 });
  });

  it('a record queued or parked under its rowid, from before the table took its declared key, lands under the declared key', async () => {
    const { directory, world } = await verified(withGrants);
    const t = world.t;
    const owner = `tenant:${t}`;
    // The directory's half: a row queued under its rowid (a build from before the key), as the flush finds it
    // after the deploy, and one naming a rowid an upsert has since replaced, which sends nothing.
    await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      insertOf(sql, GRANTS, grantRow(world, 'legacy:read', null));
      sql.exec(`DELETE FROM directory_mirror_outbox`);
      sql.exec(`INSERT INTO directory_mirror_outbox (tbl, row_key, target) SELECT ?, json_array(rowid), ? FROM ${GRANTS} WHERE permission = 'legacy:read'`, GRANTS, owner);
      sql.exec(`INSERT INTO directory_mirror_outbox (tbl, row_key, target) VALUES (?, json_array(999999), ?)`, GRANTS, owner);
    });
    await directory.settleDirectoryMirror();
    const keysIn = () =>
      runInDurableObject(tenantObject(t), (_i, state) =>
        (state.storage.sql.exec(`SELECT row_key FROM directory_mirror_rows WHERE tbl = ? AND json_extract(row_key, '$[1]') GLOB '*:read' ORDER BY row_key`, GRANTS).toArray() as { row_key: string }[]).map((r) => r.row_key),
      );
    expect(await keysIn()).toContain(JSON.stringify([world.connection, 'legacy:read', '']));
    expect((await grantsIn(tenantObject(t), t)).map((g) => g['permission'])).toContain('legacy:read');

    // The object's half: a change parked under a rowid, and a batch from a directory on the previous build.
    const legacy = (rowid: number, permission: string, scopeId: string | null) => ({
      table: GRANTS, key: JSON.stringify([rowid]), row: { rowid, ...grantRow(world, permission, scopeId) },
    });
    await runInDurableObject(tenantObject(t), (_i, state) =>
      state.storage.sql.exec(
        `INSERT INTO directory_mirror_parked (tbl, row_key, version, change, error, parked_at) VALUES (?, ?, 1, ?, 'refused', ?)`,
        GRANTS, JSON.stringify([777]), JSON.stringify(legacy(777, 'parked:read', world.scope)), NOW,
      ),
    );
    const applied = await tenantObject(t).applyMirror(owner, 'global', {
      version: 1_000_000,
      changes: [legacy(888, 'batch:read', null), { table: GRANTS, key: JSON.stringify([889]), row: null }],
    });
    expect(applied).toMatchObject({ applied: 1, stale: 1, parked: 0, healed: 1 });
    expect((await grantsIn(tenantObject(t), t)).map((g) => g['permission'])).toEqual(expect.arrayContaining(['batch:read', 'parked:read']));
    expect(await keysIn()).toEqual(expect.arrayContaining([
      JSON.stringify([world.connection, 'batch:read', '']),
      JSON.stringify([world.connection, 'parked:read', world.scope]),
    ]));
    expect(await keysIn()).not.toContain(JSON.stringify([888]));
    expect(await tenantObject(t).mirrorStatus()).toMatchObject({ parked: 0 });

    // An older change sent under a rowid settles only what was parked under it at its version or before: a
    // newer one parked there stays, and heals over it.
    const newer = legacy(555, 'race:read', null);
    await runInDurableObject(tenantObject(t), (_i, state) =>
      state.storage.sql.exec(
        `INSERT INTO directory_mirror_parked (tbl, row_key, version, change, error, parked_at) VALUES (?, ?, 2000000, ?, 'refused', ?)`,
        GRANTS, JSON.stringify([555]), JSON.stringify({ ...newer, row: { ...newer.row, expires_at: FAR } }), NOW,
      ),
    );
    expect(await tenantObject(t).applyMirror(owner, 'global', { version: 1_500_000, changes: [legacy(555, 'race:read', null)] })).toMatchObject({ applied: 1, healed: 1 });
    expect((await grantsIn(tenantObject(t), t)).filter((g) => g['permission'] === 'race:read')).toMatchObject([{ expires_at: FAR }]);
    expect(await tenantObject(t).mirrorStatus()).toMatchObject({ parked: 0 });
  });
});

// -- the ninth family: the tenant's scopes ---------------------------------------------------------

const SCOPE_COLUMNS = `scope_id, tenant_id, parent_scope_id, slug, kind, name, status, vertical, schema_version, migration_attempts,
  migration_failed_version, expires_at, serving_ref, archived_at, archived_from_status, stores_fenced_at, reap_claimed_at, provisioned_version_id`;
const scopesIn = (stub: DurableObjectStub, tenantId: string) =>
  runInDurableObject(stub, (_i, state) =>
    state.storage.sql.exec(`SELECT ${SCOPE_COLUMNS} FROM scopes WHERE tenant_id = ? ORDER BY scope_id`, tenantId).toArray(),
  );
const scopeRecord = (slug: string) => ({
  slug, kind: 'scope', name: slug, vertical: 'meridian', storageShape: 'sqlite', jurisdiction: null,
  forkedFrom: null, forkedAt: null, expiresAt: null,
});
const scopeRoutes = (directory: Directory) =>
  runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT scope_id FROM directory_mirror_cutover_scopes`).toArray());

describe('directory cut-over, scopes (K-68 step 3e)', () => {
  it('a verified tenant provisions, moves, fences, claims and removes its scopes first in its own object, reads them there, and flipping it off returns them to the directory with no difference', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    expect((await flip(directory, t, 'on')).tables).toContain('scopes');
    const [a, b, gone] = [ulid(), ulid(), ulid()];

    // Provisioned first in the object, the directory's copy after; idempotent on the id.
    const [creation, repeat] = [entry(t, 'provisionScope'), entry(t, 'provisionScope')];
    expect(await directory.provisionScope(t, a, scopeRecord('alpha'), NOW, creation as never)).toBe('recorded');
    expect(await directory.provisionScope(t, a, scopeRecord('alpha'), NOW, repeat as never)).toBe(false);
    expect(await adminIds(directory, [creation.id, repeat.id])).toEqual([creation.id]);
    // Refused in the object, with its code, writing nothing and leaving no route.
    expect(await directory.reply('provisionScope', [t, b, scopeRecord('alpha'), NOW])).toMatchObject({
      failure: { code: 'conflict', message: expect.stringMatching(/slug 'alpha' already taken/) },
    });
    expect(await scopeRoutes(directory)).toEqual([]);
    // An id another tenant holds is that tenant's: nothing is written, and its row stays its own.
    const theirs = ulid();
    await runInDurableObject(directory, (_i, state) => insertOf(state.storage.sql, 'scopes', { scope_id: theirs, tenant_id: world.other, status: 'active' }));
    expect(await directory.provisionScope(t, theirs, scopeRecord('theirs'), NOW)).toBe(false);
    const theirRow = await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT tenant_id FROM scopes WHERE scope_id = ?`, theirs).toArray());
    expect(theirRow).toEqual([{ tenant_id: world.other }]);
    expect((await scopesIn(tenantObject(t), t)).map((s) => s['scope_id'])).not.toContain(theirs);

    // Its migration state, a transition judged in the object (refused as data), its deadline with its admin row, its receipt.
    await directory.setMigrationState(a, 'v0', { version: 'v1', error: 'boom' });
    expect(await directory.transitionScopeOrRefusal(t, a, ['provisioning'], 'active', 'activate')).toEqual({ ok: true, status: 'provisioning', vertical: 'meridian' });
    expect(await directory.transitionScopeOrRefusal(t, a, ['provisioning'], 'active', 'activate')).toMatchObject({ ok: false, code: 'conflict' });
    const deadline = entry(t, 'setScopeExpiry');
    expect(await directory.setScopeExpiresAt(a, FAR, deadline as never)).toBe(true);
    expect(await adminIds(directory, [deadline.id])).toEqual([deadline.id]);
    // With the contract bindings its reconcile delivered (app contracts step 5b), in the object's row.
    await directory.markScopeProvisioned(a, 'ver-1', true, [], undefined, ['notes S a']);
    const receipt = await runInDurableObject(tenantObject(t), (_i, state) => state.storage.sql.exec(`SELECT bound_shapes FROM scopes WHERE scope_id = ?`, a).toArray());
    expect(receipt).toEqual([{ bound_shapes: '{"version":"ver-1","types":[],"contracts":["notes S a"]}' }]);

    // Archived, then fenced and claimed: the directory's lifecycle revision rides the object's write.
    expect(await directory.archiveScopeFamilyOrRefusal(t, a, ['active'], 'archive')).toMatchObject({ ok: true, children: [] });
    const revision = await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT 1 FROM lifecycle_revisions WHERE subject = ?`, `scope:${a}`).toArray());
    expect(revision).toHaveLength(1);
    await directory.markScopeStoresFenced(t, a, false);
    expect(await directory.scopeReapClaimedAt(t, a)).toBeNull();
    expect(await directory.beginScopeScriptReap(t, a)).toBe('claimed');
    expect(await directory.scopeReapClaimedAt(t, a)).toEqual(expect.any(String));

    // A provisioning fork removed, with what is held of it. Its receipt, its count of transitions (#1713) and,
    // with the tenant's storage windows cut over, its failed object-id read are the object's. Their removal is
    // routed through the scope's row (#4128): applied after the row went, it found no tenant and never left
    // the directory.
    expect(await directory.provisionScope(t, gone, scopeRecord('gone'), NOW)).toBe(true);
    const held = (sql: SqlStorage) => {
      insertOf(sql, 'scope_lifecycle_receipts', { scope_id: gone });
      insertOf(sql, 'lifecycle_revisions', { subject: `scope:${gone}`, revision: 1 });
      insertOf(sql, '_substrat_scope_object_reads', { scope_id: gone, script: 'script-gone', attempted_at: NOW, error: 'no answer' });
    };
    await runInDurableObject(tenantObject(t), (_i, state) => held(state.storage.sql));
    await asFallback(directory, held);
    await directory.settleDirectoryMirror();
    const heldOf = (stub: DurableObjectStub) =>
      runInDurableObject(stub, (_i, state) =>
        state.storage.sql
          .exec(
            `SELECT 'receipt' AS row FROM scope_lifecycle_receipts WHERE scope_id = ? UNION ALL SELECT 'read' FROM _substrat_scope_object_reads WHERE scope_id = ?
             UNION ALL SELECT 'revision' FROM lifecycle_revisions WHERE subject = ?`,
            gone, gone, `scope:${gone}`,
          )
          .toArray(),
      );
    expect(await heldOf(tenantObject(t))).toEqual([{ row: 'receipt' }, { row: 'read' }, { row: 'revision' }]);
    expect(await directory.deleteScopeDirectory(gone, 'provisioning')).toBe(true);
    await directory.settleDirectoryMirror();
    expect(await heldOf(directory)).toEqual([]);
    expect(await heldOf(tenantObject(t))).toEqual([]);

    const inObject = await scopesIn(tenantObject(t), t);
    expect(inObject.find((s) => s['scope_id'] === a)).toMatchObject({
      status: 'archived', archived_from_status: 'active', migration_attempts: 1, migration_failed_version: 'v1', expires_at: FAR,
      provisioned_version_id: 'ver-1', stores_fenced_at: expect.any(String), reap_claimed_at: expect.any(String),
    });
    expect(inObject.map((s) => s['scope_id'])).not.toContain(gone);
    expect(await scopesIn(directory, t)).toEqual(inObject);

    // The reads are the object's: a drift planted in the directory's copy is not what they answer.
    await asFallback(directory, (sql) => sql.exec(`UPDATE scopes SET name = 'drift' WHERE scope_id = ?`, a));
    expect((await directory.getScopeRecord(t, a))?.name).toBe('alpha');
    expect((await directory.listScopes({ tenantId: t })).map((s) => s.name)).not.toContain('drift');
    await asFallback(directory, (sql) => sql.exec(`UPDATE scopes SET name = 'alpha' WHERE scope_id = ?`, a));
    // A directory write of a cut-over tenant's scope is refused.
    await expect(runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`UPDATE scopes SET name = 'x' WHERE scope_id = ?`, a))).rejects.toThrow(/directory cut-over/);

    // Off: the directory serves them again, and the comparison finds them equal.
    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off' });
    expect(await scopesIn(directory, t)).toEqual(inObject);
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
  });

  it('drains a suspension committed only in the tenant object before publishing a regional route', async () => {
    const { directory, world: { t, scope, hostname } } = await verified((sql, w) => {
      insertOf(sql, 'vertical_versions', { id: 'v1', vertical_slug: 'todo', deployment_ref: 'script', manifest_json: '{}' });
      sql.exec("UPDATE scopes SET kind = 'install', status = 'active', vertical = 'todo', vertical_version_id = 'v1' WHERE scope_id = ?", w.scope);
      sql.exec("UPDATE hostnames SET vertical_slug = 'todo' WHERE hostname = ?", w.hostname);
    });
    const on = await flip(directory, t, 'on');
    expect(await directory.readRegionRoute(hostname, t)).toMatchObject({ release: 'v1' });
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(
      'INSERT INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)', t, NOW));
    await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
      version: on.sinceVersion + 1, tenantId: t,
      op: { kind: 'scope', op: { kind: 'transition', scopeId: scope, from: ['active'], to: 'suspended', action: 'suspend', at: NOW } },
    });
    expect(await directory.readRoute(hostname)).toBeDefined();
    expect(await directory.readRegionRoute(hostname, t)).toBeUndefined();
    expect(await directory.readRoute(hostname)).toBeUndefined();
  });

  it("answers the egress gate's caller on a copy brought level, so a suspension still owed is never active (D-91)", async () => {
    const { directory, world: { t, scope } } = await verified((sql, w) => {
      sql.exec("UPDATE scopes SET kind = 'install', status = 'active', vertical = 'todo' WHERE scope_id = ?", w.scope);
    });
    const on = await flip(directory, t, 'on');
    expect(await directory.gatedCaller(t, scope, 'todo')).toEqual({ state: 'ok', primary: true, egressPolicy: null });
    // The tenant's own policy, written in its object, is on the same answer.
    const policy = { deny: ['api.example.com'] };
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`INSERT OR IGNORE INTO verticals (slug, name, source, created_at) VALUES ('todo', 'todo', 'cli', ?)`, NOW));
    await directory.setEgressPolicy(t, 'todo', policy, entry(t, 'setEgressPolicy') as never);
    expect(await directory.gatedCaller(t, scope, 'todo')).toEqual({ state: 'ok', primary: true, egressPolicy: policy });
    // The suspension is committed in the tenant's object only; the directory's copy is marked behind.
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(
      'INSERT INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)', t, NOW));
    await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
      version: on.sinceVersion + 1, tenantId: t,
      op: { kind: 'scope', op: { kind: 'transition', scopeId: scope, from: ['active'], to: 'suspended', action: 'suspend', at: NOW } },
    });
    expect(await directory.gatedCaller(t, scope, 'todo')).toEqual({ state: 'inactive', primary: false });
  });

  it('a scope write the object made whose fallback never landed holds the copy ledger back until it is drained', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    const on = await flip(directory, t, 'on');
    // The directory marked the tenant behind and asked the object, which claimed the reap; the directory never heard back.
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`INSERT INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, t, NOW));
    await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
      version: on.sinceVersion + 1, tenantId: t, op: { kind: 'scope', op: { kind: 'claimReap', scopeId: world.scope, expiredBy: null, copiesPending: false } },
    });
    // Decided on the stale copy, an entry would ledger a store the reap is about to remove: the step brings the
    // copy level first, and the object refuses it by the claim it holds.
    expect(await directory.recordScopeScriptCopy(t, world.scope, 'script-new', 'move-1')).toBe('reaping');
    const behind = await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT tenant_id FROM directory_mirror_cutover_behind`).toArray());
    expect(behind).toEqual([]);
    expect(await directory.backfillScopeScriptCopy(t, world.scope, 'script-old', entry(t, 'backfillScopeCopy') as never)).toBe('reaping');
  });

  it('the admin log asked for level holds a change only the tenant object has made, or the read fails; asked without, it answers as it is', async () => {
    const { directory, world: { t, scope } } = await verified();
    const on = await flip(directory, t, 'on');
    const put = { ...entry(t, 'setScopeServingRef'), actor: ulid(), scopeId: scope, before: { servingRef: null }, after: { servingRef: 'script-new' } };
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`INSERT INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, t, NOW));
    await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
      version: on.sinceVersion + 1, tenantId: t,
      op: { kind: 'scope', op: { kind: 'move', scopeId: scope, set: { servingRef: 'script-new' }, cond: {}, confirm: null, audit: put as never } },
    });
    // Through the host, which hands the question on.
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: { idFromName: (name: string) => env.BACKFILL_CONTROL_PLANE.idFromName(name), get: () => directory } as never });
    const read = async (level?: boolean) => (await host.admin.auditLog(platformActorId.parse(ulid()),
      { tenantId: tenantId.parse(t), scopeId: scopeId.parse(scope), action: 'setScopeServingRef', level })).map((row) => row.id);
    expect(await read()).toEqual([]);
    const refused = await runInDurableObject(directory, async (instance) => {
      const cutover = (instance as unknown as { directoryCutover: { catchUpScopes: () => Promise<void> } }).directoryCutover;
      const drain = vi.spyOn(cutover, 'catchUpScopes').mockRejectedValue(new Error('not reached'));
      const said = await Promise.resolve(instance.auditLog({ tenantId: t, scopeId: scope, level: true })).then(() => 'answered', (e: Error) => e.message);
      drain.mockRestore();
      return said;
    });
    expect(refused).toBe('not reached');
    expect(await read(true)).toEqual([put.id]);
  });

  it('a read by script name drains a tenant behind first, and refuses rather than answer from a copy that may lack a write (#5265)', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    const on = await flip(directory, t, 'on');
    const read = () => directory.scriptHolds({ refs: ['script-held'], vertical: 'meridian', limit: 10 });
    expect((await read()).scopes).toEqual([]);
    // A scope served from the script, committed in the tenant's object only; the copy is marked behind.
    const b = ulid();
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`INSERT INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, t, NOW));
    await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
      version: on.sinceVersion + 1, tenantId: t,
      op: { kind: 'scope', op: { kind: 'provision', scopeId: b, record: scopeRecord('held'), createdAt: NOW, servingRef: 'script-held' } },
    });
    expect((await read()).scopes).toEqual([expect.objectContaining({ id: b, tenantId: t, servingRef: 'script-held' })]);
    // More tenants behind than one read drains: refused, to be tried again.
    await runInDurableObject(directory, (_i, state) => {
      for (let i = 0; i < 11; i++) state.storage.sql.exec(`INSERT INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, ulid(), NOW);
    });
    await expect(() => read()).rejects.toThrow(/hold writes not yet applied here/);
  });

  it('a route an earlier failed provision left is released when the retry is refused, so another tenant can provision that id (#4122)', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    await flip(directory, t, 'on');
    expect(await directory.provisionScope(t, ulid(), scopeRecord('alpha'), NOW)).toBe(true);
    // A first provision of `b` routed the id and marked the tenant behind, and its call failed before the object committed.
    const b = ulid();
    await runInDurableObject(directory, (_i, state) => {
      state.storage.sql.exec(`INSERT INTO directory_mirror_cutover_scopes (scope_id, tenant_id, at) VALUES (?, ?, ?)`, b, t, NOW);
      state.storage.sql.exec(`INSERT INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, t, NOW);
    });
    // The retry is refused definitively in the object: the route it found names nothing, and goes.
    expect(await directory.reply('provisionScope', [t, b, scopeRecord('alpha'), NOW])).toMatchObject({
      failure: { code: 'conflict', message: expect.stringMatching(/slug 'alpha' already taken/) },
    });
    expect(await scopeRoutes(directory)).toEqual([]);
    expect(await directory.provisionScope(world.other, b, scopeRecord('beta'), NOW)).toBe(true);
    const row = await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT tenant_id FROM scopes WHERE scope_id = ?`, b).toArray());
    expect(row).toEqual([{ tenant_id: world.other }]);
  });

  it('the alarm pass drains a tenant marked behind before a full batch of older tenants (#4122)', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    const on = await flip(directory, t, 'on');
    // A scope write the object made whose fallback never landed, as above.
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`INSERT INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, t, NOW));
    await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
      version: on.sinceVersion + 1, tenantId: t, op: { kind: 'scope', op: { kind: 'claimReap', scopeId: world.scope, expiredBy: null, copiesPending: false } },
    });
    // A full batch of tenants on, every one changed before it.
    await runInDurableObject(directory, (_i, state) => {
      for (let i = 0; i < 50; i++) {
        state.storage.sql.exec(
          `INSERT INTO directory_mirror_cutover (tenant_id, state, since_version, changed_at, changed_by, recorded_version, tables) VALUES (?, 'on', 1, ?, 'staff:test', 1, '[]')`,
          ulid(), '2000-01-01T00:00:00.000Z',
        );
      }
    });
    await directory.settleDirectoryCutover();
    const behind = await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT tenant_id FROM directory_mirror_cutover_behind`).toArray());
    expect(behind).toEqual([]);
    const claimed = await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT reap_claimed_at FROM scopes WHERE scope_id = ?`, world.scope).toArray());
    expect(claimed).toEqual([{ reap_claimed_at: expect.any(String) }]);
  });

  it('a full queue of tenants marked behind leaves the alarm pass room to finish a flip off (#4122)', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    await flip(directory, t, 'on');
    // Draining back with no marker, behind a full batch of tenants marked behind before it.
    await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      sql.exec(`UPDATE directory_mirror_cutover SET state = 'draining' WHERE tenant_id = ?`, t);
      for (let i = 0; i < 50; i++) {
        const other = ulid();
        sql.exec(
          `INSERT INTO directory_mirror_cutover (tenant_id, state, since_version, changed_at, changed_by, recorded_version, tables) VALUES (?, 'on', 1, ?, 'staff:test', 1, '[]')`,
          other, '2000-01-01T00:00:00.000Z',
        );
        sql.exec(`INSERT INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, other, '2000-01-01T00:00:00.000Z');
      }
    });
    await directory.settleDirectoryCutover();
    expect(await directory.directoryCutoverStatus({ tenantId: t })).toMatchObject({ tenants: [{ state: 'off' }] });
  });

  it('the alarm pass rotates over the other tenants, so a newer one owing a fallback write is reached behind a full pass of older healthy ones (#4122)', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    const on = await flip(directory, t, 'on');
    // On and recorded, it owes a write whose fallback failed; no scope marker sets it apart.
    await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
      version: on.sinceVersion + 1, tenantId: t, op: { kind: 'scope', op: { kind: 'claimReap', scopeId: world.scope, expiredBy: null, copiesPending: false } },
    });
    // A full pass of older tenants, on, recorded and healthy: a visit moves none of their `changed_at`.
    await runInDurableObject(directory, async (_i, state) => {
      const sql = state.storage.sql;
      for (let i = 0; i < 50; i++) {
        sql.exec(
          `INSERT INTO directory_mirror_cutover (tenant_id, state, since_version, changed_at, changed_by, recorded_version, tables) VALUES (?, 'on', 1, ?, 'staff:test', 1, '[]')`,
          ulid(), '2000-01-01T00:00:00.000Z',
        );
      }
      // Only the passes below run: an alarm firing between them would be a pass of its own.
      await state.storage.deleteAlarm();
    });
    const claimed = () => runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT reap_claimed_at FROM scopes WHERE scope_id = ?`, world.scope).one()['reap_claimed_at']);
    await directory.settleDirectoryCutover();
    expect(await claimed()).toBeNull();
    // The next pass starts after the last tenant visited, which reaches it: ceil(51 / 50) passes.
    await directory.settleDirectoryCutover();
    expect(await claimed()).toEqual(expect.any(String));
  });

  it('records a scope’s sign-in in a cut-over tenant’s object, its hold judged there beside the row, and records null after a record the object never made (#4133)', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    const scope = world.scope;
    await flip(directory, t, 'on');
    await pastSignInWindow(directory, t);
    const a = { issuer: 'https://issuer.example', clientId: 'client-a' };
    const b = { ...a, clientId: 'client-b' };
    const none = [{ issuer: null, clientId: null }];
    const recorded = (stub: DurableObjectStub) =>
      runInDurableObject(stub, (_i, state) =>
        state.storage.sql.exec(`SELECT sign_in_issuer AS issuer, sign_in_client_id AS clientId FROM scopes WHERE scope_id = ?`, scope).toArray(),
      );
    const holds = () => runInDurableObject(tenantObject(t), (_i, state) => state.storage.sql.exec(`SELECT tainted FROM scope_sign_in_holds WHERE scope_id = ?`, scope).toArray());
    const deliver = async (signIn: typeof a) => {
      const begun = await directory.beginScopeSignIn(t, scope, signIn, entry(t, 'recordScopeSignIn') as never);
      if (!('hold' in begun)) throw new Error(`no hold: ${begun.refused}`);
      return begun.hold;
    };

    // Written in the object, the directory's copy after it, with the admin row; the hold released there.
    const first = entry(t, 'recordScopeSignIn');
    expect(await directory.recordScopeSignIn(t, scope, a, first as never, await deliver(a))).toBe(true);
    expect(await recorded(tenantObject(t))).toEqual([a]);
    expect(await recorded(directory)).toEqual([a]);
    expect(await adminIds(directory, [first.id])).toEqual([first.id]);
    expect(await holds()).toEqual([]);

    // A delivery that changes it clears the record in the object first; its record then never reaches the object.
    const lost = await deliver(b);
    expect(await recorded(tenantObject(t))).toEqual(none);
    await runInDurableObject(directory, async (instance) => {
      const own = instance as unknown as { scopeFirst(tenantId: string, op: { kind: string }): Promise<unknown>; recordScopeSignIn(...args: unknown[]): Promise<boolean> };
      const scopeFirst = own.scopeFirst;
      // The record's unit is lost; the abandon after it reaches the object.
      own.scopeFirst = (tenantId, op) => (op.kind === 'signInRecord' ? Promise.reject(new Error('the object did not answer')) : scopeFirst.call(own, tenantId, op));
      try {
        await expect(() => own.recordScopeSignIn(t, scope, b, entry(t, 'recordScopeSignIn'), lost)).rejects.toThrow(/did not answer/);
      } finally {
        own.scopeFirst = scopeFirst;
      }
    });
    // Its hold lapsed rather than held the scope, and the next delivery, which that one may follow to the instance, records null.
    const next = await deliver(b);
    expect(await holds()).toEqual([{ tainted: 1 }]);
    expect(await directory.recordScopeSignIn(t, scope, b, entry(t, 'recordScopeSignIn') as never, next)).toBe(true);
    expect(await recorded(tenantObject(t))).toEqual(none);
    expect(await recorded(directory)).toEqual(none);
  });

  it('judges a move onto an app on the object’s rows, so a move the copy has not applied yet still registers its install (K-68 step 3f, option A)', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    await flip(directory, t, 'on');
    const [a, b] = [`app-${ulid().toLowerCase()}`, `app-${ulid().toLowerCase()}`];
    expect(await directory.bindScopeVersion(world.scope, ulid(), a)).toBe(true);
    await runInDurableObject(directory, async (instance, state) => {
      const own = instance as unknown as {
        env: Record<string, unknown>;
        directoryCutover: { drain?(tenantId: string): Promise<boolean> };
        bindScopeVersion(scopeId: string, versionId: string, vertical: string): Promise<boolean>;
      };
      // The object moves the scope to B and the copy's fallback is lost: the copy still says A.
      own.directoryCutover.drain = () => Promise.reject(new Error('the fallback was lost'));
      try {
        expect(await own.bindScopeVersion(world.scope, ulid(), b)).toBe(true);
      } finally {
        delete own.directoryCutover.drain;
      }
      expect(state.storage.sql.exec('SELECT vertical FROM scopes WHERE scope_id = ?', world.scope).one()).toEqual({ vertical: a });
      // Back onto A: the object's row is of B, so the move enters A and registers there first.
      Object.assign(own, { env: { ...own.env, DIRECTORY_INSTALL_INDEX: 'on', DIRECTORY_INSTALL_INTENTS: 'on' } });
      expect(await own.bindScopeVersion(world.scope, ulid(), a)).toBe(true);
    });
    expect(await runInDurableObject(appInstallIndexStub(env.APP_INSTALL_INDEX, a), (_i, state) =>
      state.storage.sql.exec(`SELECT tenant_id, scope_id FROM ${INSTALL_INTENTS_TABLE}`).toArray())).toEqual([{ tenant_id: t, scope_id: world.scope }]);
  });

  it.each([
    ['its record’s unit is lost', 'record'],
    ['the catch-up before it cannot be made', 'catch-up'],
  ] as const)('taints a held delivery in flight for a cut-over tenant’s record made without a hold, though %s (#4133)', async (_what, fails) => {
    const { directory, world } = await verified();
    const t = world.t;
    await flip(directory, t, 'on');
    await pastSignInWindow(directory, t);
    const a = { issuer: 'https://issuer.example', clientId: 'client-a' };
    const holds = () => runInDurableObject(tenantObject(t), (_i, state) => state.storage.sql.exec(`SELECT tainted FROM scope_sign_in_holds WHERE scope_id = ?`, world.scope).toArray());
    expect(await directory.beginScopeSignIn(t, world.scope, a, entry(t, 'recordScopeSignIn') as never)).toMatchObject({ hold: expect.any(String) });
    expect(await holds()).toEqual([{ tainted: 0 }]);
    // The unheld delivery already replaced the held one's at the instance; its record is then not made.
    await runInDurableObject(directory, async (instance) => {
      const own = instance as unknown as {
        scopeFirst(tenantId: string, op: { kind: string }): Promise<unknown>;
        directoryCutover: { catchUpScopes(tenantId: string): Promise<void> };
        recordScopeSignIn(...args: unknown[]): Promise<boolean>;
      };
      const { scopeFirst } = own;
      const { catchUpScopes } = own.directoryCutover;
      const lost = () => Promise.reject(new Error('the object did not answer'));
      if (fails === 'record') own.scopeFirst = (tenantId, op) => (op.kind === 'signInRecord' ? lost() : scopeFirst.call(own, tenantId, op));
      else own.directoryCutover.catchUpScopes = lost;
      try {
        await expect(() => own.recordScopeSignIn(t, world.scope, { ...a, clientId: 'client-b' }, entry(t, 'recordScopeSignIn'))).rejects.toThrow(/did not answer/);
      } finally {
        own.scopeFirst = scopeFirst;
        own.directoryCutover.catchUpScopes = catchUpScopes;
      }
    });
    expect(await holds()).toEqual([{ tainted: 1 }]);
  });

  it('keeps a scope’s delivery lock in a cut-over tenant’s own object, and gives a move none just after a flip', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    const marks = (at: DurableObjectStub) => runInDurableObject(at, (_i, state) =>
      state.storage.sql.exec(`SELECT token FROM scope_sign_in_detached WHERE scope_id = ?`, world.scope).toArray().length);
    // A delivery marked before the flip stays on the side the flip leaves, where the object cannot see it.
    expect(await directory.markScopeSettings(t, world.scope)).toMatchObject({ mark: expect.stringMatching(/^settings:/) });
    await flip(directory, t, 'on');
    expect([await marks(tenantObject(t)), await marks(directory)]).toEqual([0, 1]);
    expect(await directory.markScopeMove(t, world.scope, ulid())).toEqual({ refused: 'delivering' });
    await pastSignInWindow(directory, t);

    const settings = await directory.markScopeSettings(t, world.scope) as { mark: string };
    expect(await marks(tenantObject(t))).toBe(1);
    expect(await directory.markScopeMove(t, world.scope, ulid())).toEqual({ refused: 'delivering' });
    await directory.releaseScopeMark(t, world.scope, settings.mark);
    const moveId = ulid();
    const move = await directory.markScopeMove(t, world.scope, moveId) as { mark: string };
    expect(move).toEqual({ mark: `move:${moveId}` });
    expect(await directory.markScopeMove(t, world.scope, ulid())).toEqual({ refused: 'moving' });
    expect(await directory.markScopeMove(t, world.scope, moveId), 'its own move, asking again').toEqual(move);
    expect(await marks(tenantObject(t))).toBe(1);
    expect(await directory.markScopeSettings(t, world.scope)).toEqual({ refused: 'moving' });
    await directory.releaseScopeMark(t, world.scope, move.mark);
    expect(await marks(tenantObject(t))).toBe(0);
  });

  it('a cut-over tenant’s bind is judged by the mark in its own object, in the move’s write, and one from before a flip is none', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    const moveId = ulid();
    const bind = () =>
      directory.setScopeServingRef(world.scope, 'script-b', undefined, { moveId, source: 'retained', marked: true });
    const moving = async () => (await directory.markScopeMove(t, world.scope, moveId) as { mark: string }).mark;
    const served = async () => ((await directory.getScopeRecord(t, world.scope)) as { serving_ref?: string | null }).serving_ref;
    expect(await directory.recordScopeScriptCopy(t, world.scope, 'script-b', moveId, 'destination')).toBe('recorded');
    const before = await served();
    await moving();
    await flip(directory, t, 'on');
    await pastSignInWindow(directory, t);
    expect(await bind()).toBe(false);
    const released = await moving();
    await directory.releaseScopeMark(t, world.scope, released);
    expect(await bind()).toBe(false);
    expect(await served()).toBe(before);

    await moving();
    expect(await bind()).toBe(true);
    expect(await served()).toBe('script-b');
    expect(await directory.markScopeSettings(t, world.scope)).toMatchObject({ servingRef: 'script-b' });
  });

  it('activates a cut-over tenant’s scope with its version in the object’s one unit, or writes neither where its app serves another by then', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    await flip(directory, t, 'on');
    const scope = ulid();
    expect(await directory.provisionScope(t, scope, scopeRecord('activated'), NOW)).toBe(true);
    const app = scopeRecord('activated').vertical as string;
    const serve = (versionId: string) => runInDurableObject(directory, (_i, state) => {
      state.storage.sql.exec(`INSERT OR IGNORE INTO verticals (slug, name, source, created_at) VALUES (?, 'App', 'cli', ?)`, app, NOW);
      state.storage.sql.exec(`UPDATE verticals SET serving_ref = 'script', serving_version_id = ? WHERE slug = ?`, versionId, app);
    });
    const held = (stub: DurableObjectStub) => runInDurableObject(stub, (_i, state) =>
      state.storage.sql.exec(`SELECT status, vertical_version_id AS version FROM scopes WHERE scope_id = ?`, scope).one());
    const route = (await runInDurableObject(tenantObject(t), (_i, state) => state.storage.sql.exec(`SELECT serving_ref AS ref FROM scopes WHERE scope_id = ?`, scope).one())).ref as string | null;
    const activate = (versionId: string) => directory.activateScopeOn(t, scope, versionId, app,
      { versionId: null, servingRef: route, serving: { vertical: app, ref: 'script', versionId } }, entry(t, 'bindScopeVersion') as never);
    await serve('v2');
    expect(await activate('v1')).toBeNull();
    expect(await held(tenantObject(t))).toEqual({ status: 'provisioning', version: null });
    expect(await activate('v2')).toMatchObject({ ok: true, status: 'provisioning' });
    expect(await held(tenantObject(t))).toEqual({ status: 'active', version: 'v2' });
    // The fallback copy follows, the row whole.
    await vi.waitFor(async () => expect(await held(directory)).toEqual({ status: 'active', version: 'v2' }));
  });

  it('writes nothing for a delivery into a version a cut-over tenant’s scope does not serve, and holds nobody back (#4134)', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    await flip(directory, t, 'on');
    await pastSignInWindow(directory, t);
    const a = { issuer: 'https://issuer.example', clientId: 'client-a' };
    const holds = () => runInDurableObject(tenantObject(t), (_i, state) => state.storage.sql.exec(`SELECT tainted FROM scope_sign_in_holds WHERE scope_id = ?`, world.scope).toArray());
    const recorded = () =>
      runInDurableObject(tenantObject(t), (_i, state) =>
        state.storage.sql.exec(`SELECT sign_in_issuer AS issuer, sign_in_client_id AS clientId FROM scopes WHERE scope_id = ?`, world.scope).toArray(),
      );
    expect(await directory.recordScopeSignIn(t, world.scope, a, entry(t, 'recordScopeSignIn') as never)).toBe(true);
    expect(await recorded()).toEqual([a]);
    // An older push's delivery into its own version, which the scope no longer serves: nothing cleared, held or written.
    const b = { ...a, clientId: 'client-b' };
    const begun = await directory.beginScopeSignIn(t, world.scope, b, entry(t, 'recordScopeSignIn') as never, 'a-version-it-does-not-serve');
    if (!('hold' in begun)) throw new Error(`no hold: ${begun.refused}`);
    expect(await holds()).toEqual([]);
    expect(await recorded()).toEqual([a]);
    // Kept in the object, beside the holds, so that version records null once served while this one may land.
    const detached = () => runInDurableObject(tenantObject(t), (_i, state) => state.storage.sql.exec(`SELECT version_id FROM scope_sign_in_detached WHERE scope_id = ?`, world.scope).toArray());
    expect(await detached()).toEqual([{ version_id: 'a-version-it-does-not-serve' }]);
    expect(await directory.recordScopeSignIn(t, world.scope, b, entry(t, 'recordScopeSignIn') as never, begun.hold, 'a-version-it-does-not-serve')).toBe(true);
    expect(await recorded()).toEqual([a]);
    expect(await detached()).toEqual([]);
  });

  it('clears a cut-over tenant’s recorded sign-in with a bind onto a version a detached delivery may still land in, and only if the bind moves (#4134)', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    await flip(directory, t, 'on');
    await pastSignInWindow(directory, t);
    const a = { issuer: 'https://issuer.example', clientId: 'client-a' };
    const b = { ...a, clientId: 'client-b' };
    const row = () =>
      runInDurableObject(tenantObject(t), (_i, state) =>
        state.storage.sql.exec(`SELECT vertical_version_id AS version, sign_in_client_id AS clientId FROM scopes WHERE scope_id = ?`, world.scope).one(),
      );
    expect(await directory.bindScopeVersion(world.scope, 'v2', 'cutover-app')).toBe(true);
    expect(await directory.recordScopeSignIn(t, world.scope, a, entry(t, 'recordScopeSignIn') as never)).toBe(true);
    const begun = await directory.beginScopeSignIn(t, world.scope, b, entry(t, 'recordScopeSignIn') as never, 'v1');
    if (!('hold' in begun)) throw new Error(`no hold: ${begun.refused}`);
    // A bind onto v1 whose compare-and-set fails moves nothing and clears nothing: v2 serves with its record.
    expect(await directory.bindScopeVersion(world.scope, 'v1', 'cutover-app', 'a-stale-version', undefined, undefined, undefined, undefined, entry(t, 'bindScopeVersion') as never)).toBe(false);
    expect(await row()).toEqual({ version: 'v2', clientId: 'client-a' });
    // The bind that moves clears it in the same write, since b may still land in v1.
    expect(await directory.bindScopeVersion(world.scope, 'v1', 'cutover-app', 'v2', undefined, undefined, undefined, undefined, entry(t, 'bindScopeVersion') as never)).toBe(true);
    expect(await row()).toEqual({ version: 'v1', clientId: null });
  });

  it('records null, and clears with a bind, for the window after a flip either way, where the other side’s holds are not seen (#4133)', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    const scope = world.scope;
    const a = { issuer: 'https://issuer.example', clientId: 'client-a' };
    const recorded = (stub: DurableObjectStub, at = scope) =>
      runInDurableObject(stub, (_i, state) => state.storage.sql.exec(`SELECT sign_in_client_id AS clientId FROM scopes WHERE scope_id = ?`, at).one());
    const deliver = async (signIn: typeof a, at = scope) => {
      const begun = await directory.beginScopeSignIn(t, at, signIn, entry(t, 'recordScopeSignIn') as never);
      if (!('hold' in begun)) throw new Error(`no hold: ${begun.refused}`);
      return directory.recordScopeSignIn(t, at, signIn, entry(t, 'recordScopeSignIn') as never, begun.hold);
    };
    // A hold the directory gave before the flip, still live: the object cannot see it.
    const before = await directory.beginScopeSignIn(t, scope, a, entry(t, 'recordScopeSignIn') as never);
    if (!('hold' in before)) throw new Error(`no hold: ${before.refused}`);
    await flip(directory, t, 'on');
    // Not busy, since the object holds no hold; but taken tainted, so it records null.
    expect(await deliver(a)).toBe(true);
    expect(await recorded(tenantObject(t))).toEqual({ clientId: null });
    // The delivery from before the flip records on a token the object never gave: null too.
    expect(await directory.recordScopeSignIn(t, scope, a, entry(t, 'recordScopeSignIn') as never, before.hold)).toBe(true);
    expect(await recorded(tenantObject(t))).toEqual({ clientId: null });
    await pastSignInWindow(directory, t);
    expect(await deliver(a)).toBe(true);
    expect(await recorded(tenantObject(t))).toEqual({ clientId: 'client-a' });
    // Inside the window, a bind clears the record although no detached delivery is known on this side.
    await flip(directory, t, 'off');
    await flip(directory, t, 'on');
    expect(await directory.bindScopeVersion(scope, 'v2', 'cutover-app', undefined, undefined, undefined, undefined, undefined, entry(t, 'bindScopeVersion') as never)).toBe(true);
    expect(await recorded(tenantObject(t))).toEqual({ clientId: null });
    // Flipped back off, the directory takes the holds again, tainted for the window the object's would have kept.
    // (A scope of its own: the first one's hold from before the flip on is still live in the directory.)
    const other = ulid();
    expect(await directory.provisionScope(t, other, scopeRecord('other'), NOW)).toBe(true);
    await pastSignInWindow(directory, t);
    expect(await deliver(a, other)).toBe(true);
    await flip(directory, t, 'off');
    expect(await deliver({ ...a, clientId: 'client-b' }, other)).toBe(true);
    expect(await recorded(directory, other)).toEqual({ clientId: null });
    await pastSignInWindow(directory, t);
    expect(await deliver({ ...a, clientId: 'client-b' }, other)).toBe(true);
    expect(await recorded(directory, other)).toEqual({ clientId: 'client-b' });
  });

  it('keeps the window after a flip off when the directory restarts with the switch off (#4133)', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    await flip(directory, t, 'on');
    await flip(directory, t, 'off');
    const a = { issuer: 'https://issuer.example', clientId: 'client-a' };
    /** One delivery to `scope` through the directory as it restarts with the switch off, and what it recorded. */
    const deliverRestarted = (scope: string) =>
      runInDurableObject(directory, async (instance, state) => {
        const held = (instance as unknown as { env: object }).env;
        const restarted = new ControlPlaneDO(state, { ...held, DIRECTORY_CUTOVER: 'off' } as never);
        expect((restarted as unknown as { directoryCutover: unknown }).directoryCutover).toBeNull();
        const begun = await restarted.beginScopeSignIn(t, scope, a, entry(t, 'recordScopeSignIn') as never);
        if (!('hold' in begun)) throw new Error(`no hold: ${begun.refused}`);
        expect(await restarted.recordScopeSignIn(t, scope, a, entry(t, 'recordScopeSignIn') as never, begun.hold)).toBe(true);
        return state.storage.sql.exec(`SELECT sign_in_client_id AS clientId FROM scopes WHERE scope_id = ?`, scope).one();
      });
    // A hold only the object knows of may still land, so the directory records null inside the window.
    expect(await deliverRestarted(world.scope)).toEqual({ clientId: null });
    await pastSignInWindow(directory, t);
    expect(await deliverRestarted(world.scope)).toEqual({ clientId: 'client-a' });
  });

  it('drops a cut-over tenant’s sign-in holds in its object with the scope’s reap (#4133)', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    await flip(directory, t, 'on');
    await pastSignInWindow(directory, t);
    const a = { issuer: 'https://issuer.example', clientId: 'client-a' };
    const held = () => runInDurableObject(tenantObject(t), (_i, state) => ({
      holds: state.storage.sql.exec(`SELECT 1 FROM scope_sign_in_holds WHERE scope_id = ?`, world.scope).toArray().length,
      detached: state.storage.sql.exec(`SELECT 1 FROM scope_sign_in_detached WHERE scope_id = ?`, world.scope).toArray().length,
    }));
    expect(await directory.beginScopeSignIn(t, world.scope, a, entry(t, 'recordScopeSignIn') as never)).toMatchObject({ hold: expect.any(String) });
    expect(await directory.beginScopeSignIn(t, world.scope, a, entry(t, 'recordScopeSignIn') as never, 'another-version')).toMatchObject({ hold: expect.any(String) });
    expect(await held()).toEqual({ holds: 1, detached: 1 });
    await directory.transitionScopeOrRefusal(t, world.scope, ['active'], 'archived', 'archive');
    await directory.transitionScopeOrRefusal(t, world.scope, ['archived'], 'reaped', 'reap');
    expect(await held()).toEqual({ holds: 0, detached: 0 });
  });
});

// -- the tenth family: the tenant's hostname bindings -----------------------------------------------

const HOSTNAME_COLUMNS = 'hostname, tenant_id, scope_id, vertical_slug, surface, region, status, status_note, canonical, custom_hostname_id, validation_records';
const hostnamesIn = (stub: DurableObjectStub, tenantId: string) =>
  runInDurableObject(stub, (_i, state) =>
    state.storage.sql.exec(`SELECT ${HOSTNAME_COLUMNS} FROM hostnames WHERE tenant_id = ? ORDER BY hostname`, tenantId).toArray(),
  );
const hostnameRoutes = (directory: Directory) =>
  runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT hostname FROM directory_mirror_cutover_hostnames`).toArray());
const holderOf = (directory: Directory, hostname: string) =>
  runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT tenant_id FROM hostnames WHERE hostname = ?`, hostname).toArray());
const bindOf = (tenantId: string, scopeId: string, hostname: string, canonical = false) =>
  ({ hostname, tenantId, scopeId, surface: 'app', region: null, canonical, createdAt: NOW });
const freshName = () => `${ulid().toLowerCase()}.cutover.test`;

describe('directory cut-over, hostname bindings (K-68 step 3e)', () => {
  it('a verified tenant binds, issues and unbinds its hostnames first in its own object, claims and releases each name in the registry, and flipping it off returns them with no difference', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    expect((await flip(directory, t, 'on')).tables).toContain('hostnames');
    const [first, second, forkName] = [freshName(), freshName(), freshName()];

    // Bound first in the object, the directory's copy after: the second canonical of a surface demotes the first.
    await directory.bindHostnameInDirectory(bindOf(t, world.scope, first, true), entry(t, 'bindHostname') as never);
    await directory.bindHostnameInDirectory(bindOf(t, world.scope, second, true), entry(t, 'bindHostname') as never);
    const canonical = await runInDurableObject(tenantObject(t), (_i, state) =>
      state.storage.sql.exec(`SELECT hostname, canonical FROM hostnames WHERE hostname IN (?, ?) ORDER BY canonical`, first, second).toArray(),
    );
    expect(canonical).toEqual([{ hostname: first, canonical: 0 }, { hostname: second, canonical: 1 }]);
    // Refused, with its code, writing nothing and leaving no route: an unknown scope (in the object), a name
    // another live scope holds (in the directory's step).
    expect(await directory.reply('bindHostnameInDirectory', [bindOf(t, ulid(), freshName()), entry(t, 'bindHostname')])).toMatchObject({
      failure: { code: 'not_found' },
    });
    const live = ulid();
    expect(await directory.provisionScope(t, live, scopeRecord('live'), NOW)).toBe(true);
    expect(await directory.reply('bindHostnameInDirectory', [bindOf(t, live, world.hostname), entry(t, 'bindHostname')])).toMatchObject({
      failure: { code: 'conflict' },
    });
    expect(await hostnameRoutes(directory)).toEqual([]);

    // Its status with its admin row (a repeat writes and records nothing), an issuance step, an unbind.
    const status = entry(t, 'setHostnameStatus');
    expect(await directory.setHostnameStatus(first, 'failed', 'dns', status as never)).toBe(true);
    expect(await directory.setHostnameStatus(first, 'failed', 'dns', entry(t, 'setHostnameStatus') as never)).toBe(false);
    expect(await adminIds(directory, [status.id])).toEqual([status.id]);
    expect(await directory.setHostnameIssuance(second, { status: 'verifying', note: null, customHostnameId: 'cf-1', validationRecords: '[]' })).toBe(true);
    const unbind = entry(t, 'unbindHostname');
    expect(await directory.deleteHostname(first, { tenantId: t, scopeId: world.scope }, unbind as never)).toEqual({ tenant_id: t, scope_id: world.scope, status: 'failed' });
    expect(await adminIds(directory, [unbind.id])).toEqual([unbind.id]);

    // A removed provisioning fork takes its bindings with it, in the object.
    const fork = ulid();
    expect(await directory.provisionScope(t, fork, scopeRecord('fork'), NOW)).toBe(true);
    await directory.bindHostnameInDirectory(bindOf(t, fork, forkName), entry(t, 'bindHostname') as never);
    expect(await directory.deleteScopeDirectory(fork, 'provisioning')).toBe(true);

    const inObject = await hostnamesIn(tenantObject(t), t);
    expect(inObject.map((h) => h['hostname'])).not.toContain(first);
    expect(inObject.map((h) => h['hostname'])).not.toContain(forkName);
    expect(inObject.find((h) => h['hostname'] === second)).toMatchObject({ canonical: 1, status: 'verifying', custom_hostname_id: 'cf-1', scope_id: world.scope });
    expect(await hostnamesIn(directory, t)).toEqual(inObject);

    // The object recorded each claim and release with its row; the drain marked them due, and the flush settles them.
    await directory.settleDirectoryMirror();
    const registry = registryStub(env.DIRECTORY_REGISTRY);
    expect(await registry.readClaim('hostname', second)).toMatchObject({ holder: t });
    expect(await registry.readClaim('hostname', first)).toBeNull();
    expect(await registry.readClaim('hostname', forkName)).toBeNull();

    // The tenant's list is the object's: a drift planted in the directory's copy is not what it answers.
    await asFallback(directory, (sql) => sql.exec(`UPDATE hostnames SET status_note = 'drift' WHERE hostname = ?`, second));
    expect((await directory.listHostnames({ tenantId: t })).map((h) => h.status_note)).not.toContain('drift');
    await asFallback(directory, (sql) => sql.exec(`UPDATE hostnames SET status_note = NULL WHERE hostname = ?`, second));
    // A directory write of a cut-over tenant's binding is refused.
    await expect(runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`UPDATE hostnames SET status_note = 'x' WHERE hostname = ?`, second))).rejects.toThrow(/directory cut-over/);

    // Off: the directory serves them again, and the comparison finds them equal.
    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off' });
    expect(await hostnamesIn(directory, t)).toEqual(inObject);
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
  });

  it('a name is judged free with every tenant that may hold it brought level: one reclaimed from a released scope leaves that tenant first, and a bind still owed holds it', async () => {
    const [archived, live, released, owed] = [ulid(), ulid(), freshName(), freshName()];
    const { directory, world } = await verified((sql, w) => {
      insertOf(sql, 'scopes', { scope_id: archived, tenant_id: w.other, status: 'archived' });
      insertOf(sql, 'scopes', { scope_id: live, tenant_id: w.other, status: 'active' });
      // Pending, so the archive does not keep it for `other` (`hostnameIsHeld`); the reclaim is the subject.
      sql.exec(`INSERT INTO hostnames (hostname, tenant_id, scope_id, surface, status, created_at) VALUES (?, ?, ?, 'app', 'pending', ?)`, released, w.other, archived, NOW);
    });
    const { t, other } = world;
    const on = await flip(directory, t, 'on');
    await flip(directory, other, 'on');

    // Reclaimed from the other tenant's archived scope: removed in its object first, then bound in this one's.
    await directory.bindHostnameInDirectory(bindOf(t, world.scope, released), entry(t, 'bindHostname') as never);
    expect((await hostnamesIn(tenantObject(other), other)).map((h) => h['hostname'])).not.toContain(released);
    expect((await hostnamesIn(tenantObject(t), t)).map((h) => h['hostname'])).toContain(released);
    expect(await holderOf(directory, released)).toEqual([{ tenant_id: t }]);

    // The object bound a fresh name and the directory never heard back: only the route it recorded names it.
    await runInDurableObject(directory, (_i, state) => {
      state.storage.sql.exec(`INSERT INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, t, NOW);
      state.storage.sql.exec(`INSERT INTO directory_mirror_cutover_hostnames (hostname, tenant_id, at) VALUES (?, ?, ?)`, owed, t, NOW);
    });
    await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
      version: on.sinceVersion + 1, tenantId: t, op: { kind: 'hostname', op: { kind: 'bind', bind: bindOf(t, world.scope, owed), audit: null } },
    });
    expect(await holderOf(directory, owed)).toEqual([]);
    // Another tenant's bind of it brings the holder level first, and is refused: the name is taken.
    expect(await directory.reply('bindHostnameInDirectory', [bindOf(other, live, owed), entry(other, 'bindHostname')])).toMatchObject({
      failure: { code: 'conflict' },
    });
    expect(await holderOf(directory, owed)).toEqual([{ tenant_id: t }]);
    expect(await hostnameRoutes(directory)).toEqual([]);

    // A tenant that is not cut over is judged the same way: a name still owed to a cut-over tenant is taken.
    expect(await flip(directory, other, 'off')).toMatchObject({ state: 'off' });
    const owedAgain = freshName();
    await runInDurableObject(directory, (_i, state) => {
      state.storage.sql.exec(`INSERT INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, t, NOW);
      state.storage.sql.exec(`INSERT INTO directory_mirror_cutover_hostnames (hostname, tenant_id, at) VALUES (?, ?, ?)`, owedAgain, t, NOW);
    });
    await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
      version: on.sinceVersion + 2, tenantId: t, op: { kind: 'hostname', op: { kind: 'bind', bind: bindOf(t, world.scope, owedAgain), audit: null } },
    });
    expect(await directory.reply('bindHostnameInDirectory', [bindOf(other, live, owedAgain), entry(other, 'bindHostname')])).toMatchObject({
      failure: { code: 'conflict' },
    });
    expect(await holderOf(directory, owedAgain)).toEqual([{ tenant_id: t }]);
  });

  it('a name an archived app keeps is judged held in its tenant\'s object, by an unbind and a list, and by a bind until its hold lapses', async () => {
    const [archived, kept] = [ulid(), freshName()];
    const { directory, world } = await verified((sql, w) => {
      insertOf(sql, 'scopes', { scope_id: archived, tenant_id: w.other, status: 'archived', archived_at: '2000-01-01T00:00:00.000Z' });
      sql.exec(`INSERT INTO hostnames (hostname, tenant_id, scope_id, surface, status, created_at) VALUES (?, ?, ?, 'app', 'active', ?)`, kept, w.other, archived, NOW);
    });
    const { t, other } = world;
    await flip(directory, t, 'on');
    await flip(directory, other, 'on');
    const refused = async () =>
      expect(await directory.reply('bindHostnameInDirectory', [bindOf(t, world.scope, kept), entry(t, 'bindHostname')])).toMatchObject({
        failure: { code: 'conflict' },
      });

    const unbind = entry(other, 'unbindHostname');
    expect(await directory.deleteHostname(kept, { tenantId: other, scopeId: archived }, unbind as never)).toEqual({ kept: true });
    expect(await adminIds(directory, [unbind.id])).toEqual([]);
    expect(await directory.listHostnames({ tenantId: other })).toEqual([]);
    expect((await directory.listHostnames({ tenantId: other, held: 'only' })).map((h) => h.hostname)).toEqual([kept]);
    await refused();

    // Its team reaped and the archive long past: the name is free, and leaves that object first.
    await asFallback(directory, (sql) => sql.exec(`UPDATE tenants SET status = 'reaped' WHERE tenant_id = ?`, other));
    await directory.bindHostnameInDirectory(bindOf(t, world.scope, kept), entry(t, 'bindHostname') as never);
    expect(await hostnamesIn(tenantObject(other), other)).not.toContainEqual(expect.objectContaining({ hostname: kept }));
    expect(await holderOf(directory, kept)).toEqual([{ tenant_id: t }]);
  });

  it('a cut-over team reaped keeps an archived app\'s name through the hand-back, and it goes to another team only once its hold lapses', async () => {
    const [archived, kept] = [ulid(), freshName()];
    const { directory, world } = await verified((sql, w) => {
      insertOf(sql, 'scopes', { scope_id: archived, tenant_id: w.other, status: 'archived', archived_at: new Date().toISOString() });
      sql.exec(`INSERT INTO hostnames (hostname, tenant_id, scope_id, surface, status, created_at) VALUES (?, ?, ?, 'app', 'active', ?)`, kept, w.other, archived, NOW);
    });
    const { t, other } = world;
    await flip(directory, t, 'on');
    await flip(directory, other, 'on');
    await directory.setTenantStatus(other, 'deleting', entry(other, 'setTenantStatus') as never);
    expect(await directory.reapTenant(other, entry(other, 'reapTenant') as never)).toBe('deleting');
    await directory.settleDirectoryMirror();

    expect(await holderOf(directory, kept)).toEqual([{ tenant_id: other }]);
    expect(await directory.reply('bindHostnameInDirectory', [bindOf(t, world.scope, kept), entry(t, 'bindHostname')])).toMatchObject({
      failure: { code: 'conflict' },
    });
    // Twelve months past the archive, the reaped team's name is free.
    await asFallback(directory, (sql) => sql.exec(`UPDATE scopes SET archived_at = '2000-01-01T00:00:00.000Z' WHERE scope_id = ?`, archived));
    await directory.bindHostnameInDirectory(bindOf(t, world.scope, kept), entry(t, 'bindHostname') as never);
    await directory.settleDirectoryMirror();
    expect(await holderOf(directory, kept)).toEqual([{ tenant_id: t }]);
    expect(await registryStub(env.DIRECTORY_REGISTRY).readClaim('hostname', kept)).toMatchObject({ holder: t });
  });

  it('a name reclaimed from a released scope is bound only once that tenant\'s removal of it has landed here', async () => {
    const [archived, released] = [ulid(), freshName()];
    const { directory, world } = await verified((sql, w) => {
      insertOf(sql, 'scopes', { scope_id: archived, tenant_id: w.other, status: 'archived' });
      sql.exec(`INSERT INTO hostnames (hostname, tenant_id, scope_id, surface, status, created_at) VALUES (?, ?, ?, 'app', 'pending', ?)`, released, w.other, archived, NOW);
    });
    const { t, other } = world;
    await flip(directory, t, 'on');
    await flip(directory, other, 'on');
    // A write the other tenant's object owes that no drain can apply: its fallback of the removal fails.
    const stuck = await runInDurableObject(tenantObject(other), (_i, state) =>
      recordOwedIn(state.storage.sql, [{ table: 'not_a_cutover_table', key: '[]', row: null }], [], NOW));

    // Removed in its object, but not yet here: the bind is refused, to be tried again, and nothing moved.
    expect(await directory.reply('bindHostnameInDirectory', [bindOf(t, world.scope, released), entry(t, 'bindHostname')])).toMatchObject({
      failure: { code: 'unavailable' },
    });
    expect(await holderOf(directory, released)).toEqual([{ tenant_id: other }]);
    expect((await hostnamesIn(tenantObject(t), t)).map((h) => h['hostname'])).not.toContain(released);
    expect(await hostnameRoutes(directory)).toEqual([]);

    // Once the removal can land, the bind takes the name, and the other tenant's drain leaves it with t.
    await runInDurableObject(tenantObject(other), (_i, state) => state.storage.sql.exec(`DELETE FROM directory_mirror_owed WHERE seq = ?`, stuck));
    await directory.bindHostnameInDirectory(bindOf(t, world.scope, released), entry(t, 'bindHostname') as never);
    await runInDurableObject(directory, async (instance) => {
      await (instance as unknown as { directoryCutover: { drain(id: string): Promise<boolean> } }).directoryCutover.drain(other);
    });
    expect(await holderOf(directory, released)).toEqual([{ tenant_id: t }]);
  });

  it('a name reclaimed from a released scope leaves the registry before the new holder claims it, whatever order their claim work is due in', async () => {
    const [archived, released] = [ulid(), freshName()];
    const { directory, world } = await verified((sql, w) => {
      insertOf(sql, 'scopes', { scope_id: archived, tenant_id: w.other, status: 'archived' });
      sql.exec(`INSERT INTO hostnames (hostname, tenant_id, scope_id, surface, status, created_at) VALUES (?, ?, ?, 'app', 'pending', ?)`, released, w.other, archived, NOW);
    });
    const { t, other } = world;
    const registry = registryStub(env.DIRECTORY_REGISTRY);
    expect(await registry.readClaim('hostname', released)).toMatchObject({ holder: other });
    await flip(directory, t, 'on');
    await flip(directory, other, 'on');
    // The new holder has claim work due from long before: a flush takes it first, and a refused claim is final.
    await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(`INSERT OR REPLACE INTO directory_mirror_claims_due (owner, since) VALUES (?, ?)`, tenantOwnerOf(t), '2000-01-01T00:00:00.000Z'));

    await directory.bindHostnameInDirectory(bindOf(t, world.scope, released), entry(t, 'bindHostname') as never);
    await directory.settleDirectoryMirror();
    expect(await registry.readClaim('hostname', released)).toMatchObject({ holder: t });
  });

  it('a cut-over bind reclaiming from a holder that is not cut over sends that holder its removal and settles the release before claiming', async () => {
    const [archived, released] = [ulid(), freshName()];
    const { directory, world } = await verified((sql, w) => {
      insertOf(sql, 'scopes', { scope_id: archived, tenant_id: w.other, status: 'archived' });
      sql.exec(`INSERT INTO hostnames (hostname, tenant_id, scope_id, surface, status, created_at) VALUES (?, ?, ?, 'app', 'pending', ?)`, released, w.other, archived, NOW);
    });
    const { t, other } = world;
    const registry = registryStub(env.DIRECTORY_REGISTRY);
    expect(await registry.readClaim('hostname', released)).toMatchObject({ holder: other });
    await flip(directory, t, 'on');
    // The other tenant stays on the directory: its removal is written here and reaches its object only
    // through the outbox. The new holder has claim work due from long before, which a flush takes first.
    await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(`INSERT OR REPLACE INTO directory_mirror_claims_due (owner, since) VALUES (?, ?)`, tenantOwnerOf(t), '2000-01-01T00:00:00.000Z'));

    await directory.bindHostnameInDirectory(bindOf(t, world.scope, released), entry(t, 'bindHostname') as never);
    await directory.settleDirectoryMirror();
    expect(await registry.readClaim('hostname', released)).toMatchObject({ holder: t });
    expect(await holderOf(directory, released)).toEqual([{ tenant_id: t }]);
  });

  it('a bind retried after the old holder\'s release missed the registry settles that release first, though this copy no longer names the old holder', async () => {
    const [archived, released] = [ulid(), freshName()];
    const { directory, world } = await verified((sql, w) => {
      insertOf(sql, 'scopes', { scope_id: archived, tenant_id: w.other, status: 'archived' });
      sql.exec(`INSERT INTO hostnames (hostname, tenant_id, scope_id, surface, status, created_at) VALUES (?, ?, ?, 'app', 'pending', ?)`, released, w.other, archived, NOW);
    });
    const { t, other } = world;
    const registry = registryStub(env.DIRECTORY_REGISTRY);
    expect(await registry.readClaim('hostname', released)).toMatchObject({ holder: other });
    await flip(directory, t, 'on');
    const otherOn = await flip(directory, other, 'on');
    // Where a refused first attempt leaves it: the old holder removed the name in its object and in this copy,
    // and its release is still waiting in its object; the new holder has older claim work due.
    await tenantObject(other).tupleFirst(`tenant:${other}`, 'global', {
      version: otherOn.sinceVersion + 1, tenantId: other,
      op: { kind: 'hostname', op: { kind: 'delete', hostname: released, owner: { tenantId: other, scopeId: archived }, audit: null } },
    });
    await asFallback(directory, (sql) => sql.exec(`DELETE FROM hostnames WHERE hostname = ?`, released));
    await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(`INSERT OR REPLACE INTO directory_mirror_claims_due (owner, since) VALUES (?, ?)`, tenantOwnerOf(t), '2000-01-01T00:00:00.000Z'));

    await directory.bindHostnameInDirectory(bindOf(t, world.scope, released), entry(t, 'bindHostname') as never);
    await directory.settleDirectoryMirror();
    expect(await registry.readClaim('hostname', released)).toMatchObject({ holder: t });
  });
});

// -- the eleventh family: the tenant's lifecycle rows ------------------------------------------------

/** One scope's delivery rows and the revisions counted for it and for the tenant. */
const lifecycleIn = (stub: DurableObjectStub, tenantId: string, scopeId: string) =>
  runInDurableObject(stub, (_i, state) =>
    state.storage.sql
      .exec(
        `SELECT 'revision' AS row, subject AS a, CAST(revision AS TEXT) AS b FROM lifecycle_revisions WHERE subject IN (?, ?)
         UNION ALL SELECT 'receipt', delivered, deployment FROM scope_lifecycle_receipts WHERE scope_id = ?
         UNION ALL SELECT 'ask', asked_at, NULL FROM scope_tenant_asks WHERE scope_id = ?
         UNION ALL SELECT 'failure', error, CAST(failures AS TEXT) FROM scope_lifecycle_failures WHERE scope_id = ? ORDER BY 1, 2`,
        `scope:${scopeId}`, `tenant:${tenantId}`, scopeId, scopeId, scopeId,
      )
      .toArray()
      .map((r) => `${r['row']} ${r['a']} ${r['b']}`),
  );
const tenantRowIn = (stub: DurableObjectStub, tenantId: string) =>
  runInDurableObject(stub, (_i, state) => state.storage.sql.exec(`SELECT status, deleting_at FROM tenants WHERE tenant_id = ?`, tenantId).toArray()[0]);

describe('directory cut-over, lifecycle rows (K-68 step 3e)', () => {
  // A directory restore is refused while a tenant is cut over, so it is flipped off, restored and flipped on again.
  it.each(['directory', 'object'] as const)(
    'a status revision read on the %s does not come again after a directory restore and another cut-over (#5537)',
    async (readOn) => {
      const { directory, world } = await verified();
      const t = world.t;
      const a = ulid();
      await directory.provisionScope(t, a, scopeRecord('alpha'), NOW);
      await directory.transitionScopeOrRefusal(t, a, ['provisioning'], 'active', 'activate');
      const bounce = async () => {
        expect(await directory.transitionScopeOrRefusal(t, a, ['active'], 'suspended', 'suspend')).toMatchObject({ ok: true });
        expect(await directory.transitionScopeOrRefusal(t, a, ['suspended'], 'active', 'unsuspend')).toMatchObject({ ok: true });
      };
      const read = async () => (await directory.scopeLifecycleRevisions(t, [a]))[a];
      const cutOver = async () => {
        await refilled(directory);
        await directory.settleDirectoryMirror();
        await compareAgain(directory);
        await flip(directory, t, 'on');
      };
      const copy = await directory.exportDump();
      if (readOn === 'object') await cutOver();
      await bounce();
      const confirmed = await read();
      if (readOn === 'object') {
        await flip(directory, t, 'off');
        await directory.settleDirectoryMirror();
      }
      await directory.importDump(copy as never);
      await cutOver();
      await bounce();
      expect(await read()).not.toBe(confirmed);
    },
  );

  it('a verified tenant counts its transitions and keeps its deliveries first in its own object, and flipping it off returns them to the directory with no difference', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    expect((await flip(directory, t, 'on')).tables).toContain('lifecycle_revisions');
    const [a, gone] = [ulid(), ulid()];
    for (const [id, slug] of [[a, 'alpha'], [gone, 'gone']] as const) {
      await directory.provisionScope(t, id, scopeRecord(slug), NOW);
      await directory.transitionScopeOrRefusal(t, id, ['provisioning'], 'active', 'activate');
    }
    const tenantRevision = `revision tenant:${t}`;
    // #5537: read from the object that counts them, behind the directory's own epoch.
    const once = expect.stringMatching(/^\d+:\d+:1$/);
    expect(await directory.scopeLifecycleRevisions(t, [a, gone, ulid()])).toEqual({ [a]: once, [gone]: once });

    // A failure counts and backs off, as the directory counts it; an ask is noted; a receipt clears the failure.
    expect(await directory.recordLifecycleFailure(a, 'active@1', 'script-a', 'boom', NOW, t)).toMatchObject({ failures: 1, news: true, retryAt: NOW });
    expect(await directory.recordLifecycleFailure(a, 'active@1', 'script-a', 'boom', NOW, t)).toMatchObject({ failures: 2, news: false });
    await directory.recordTenantAsks([a], NOW, { [a]: t });
    const failing = await lifecycleIn(tenantObject(t), t, a);
    expect(failing).toEqual([`ask ${NOW} null`, 'failure boom 2', `revision scope:${a} 1`, `${tenantRevision} 1`]);
    expect(await lifecycleIn(directory, t, a)).toEqual(failing);
    await directory.recordLifecycleReceipt(a, 'active@1', NOW, true, 'script-a', t);
    expect(await lifecycleIn(tenantObject(t), t, a)).toEqual([`ask ${NOW} null`, 'receipt active@1 script-a', `revision scope:${a} 1`, `${tenantRevision} 1`]);

    // The tenant's status: judged and written here, counted in the object, its admin row written once with it.
    const suspended = entry(t, 'setTenantStatus');
    expect(await directory.setTenantStatus(t, 'suspended', suspended as never)).toBe('active');
    expect(await adminIds(directory, [suspended.id])).toEqual([suspended.id]);
    expect(await tenantRowIn(directory, t)).toEqual({ status: 'suspended', deleting_at: null });
    expect(await lifecycleIn(tenantObject(t), t, a)).toContain(`${tenantRevision} 2`);
    expect((await directory.lifecycleTargets({ tenantId: t, scopeId: a }))[0]).toMatchObject({ tenant_status: 'suspended', scope_rev: 1, tenant_rev: 2, delivered: 'active@1' });
    expect(await directory.setTenantStatus(t, 'deleting')).toBe('suspended');
    expect((await tenantRowIn(directory, t))?.['deleting_at']).toEqual(expect.any(String));
    expect(await directory.setTenantStatus(t, 'active')).toBe('deleting');
    expect(await tenantRowIn(directory, t)).toEqual({ status: 'active', deleting_at: null });
    // A refusal writes nothing, in either store.
    expect(await directory.reply('setTenantStatus', [t, 'reaped', entry(t, 'setTenantStatus')] as never)).toMatchObject({ failure: { code: 'validation_failed' } });
    expect(await lifecycleIn(tenantObject(t), t, a)).toContain(`${tenantRevision} 4`);

    // A directory write of a cut-over tenant's row is refused; the directory's own epoch is nobody's, and is not.
    await expect(runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`DELETE FROM scope_tenant_asks WHERE scope_id = ?`, a))).rejects.toThrow(/directory cut-over/);
    expect(await directory.raiseLifecycleEpoch(7)).toBeGreaterThanOrEqual(7);

    // A reaped scope keeps its count and drops its deliveries; a removed one drops both, and neither comes back late.
    await directory.archiveScopeFamilyOrRefusal(t, a, ['active'], 'archive');
    await directory.transitionScopeOrRefusal(t, a, ['archived'], 'reaped', 'reap');
    await directory.recordLifecycleReceipt(gone, 'active@1', NOW, true, 'script-a', t);
    await directory.deleteScopeDirectory(gone, undefined, t);
    for (const id of [a, gone]) await directory.recordLifecycleReceipt(id, 'late', NOW, true, 'script-a', id === a ? t : undefined);
    for (const stub of [tenantObject(t), directory]) {
      expect(await lifecycleIn(stub, t, a)).toEqual([`revision scope:${a} 3`, `${tenantRevision} 4`]);
      expect(await lifecycleIn(stub, t, gone)).toEqual([`${tenantRevision} 4`]);
    }

    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off' });
    await directory.settleDirectoryMirror();
    // And from the directory once it counts them again.
    expect(await directory.scopeLifecycleRevisions(t, [a, gone])).toEqual({ [a]: expect.stringMatching(/^\d+:3$/) });
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
  });

  it('a status change the object counted whose fallback never landed is applied before the next status is judged, or the tenant’s targets are read', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    const on = await flip(directory, t, 'on');
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`INSERT INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, t, NOW));
    await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
      version: on.sinceVersion + 1, tenantId: t,
      op: { kind: 'lifecycle', op: { kind: 'tenantStatus', status: 'suspended', deletingAt: null, row: true, audit: null } },
    });
    expect((await tenantRowIn(directory, t))?.['status']).toBe('active');
    await directory.lifecycleTargets({ tenantId: t });
    expect((await tenantRowIn(directory, t))?.['status']).toBe('suspended');
    expect(await directory.setTenantStatus(t, 'active')).toBe('suspended');
  });

  it('a manager and the tenants it manages are judged on the status their own objects hold, where this copy is behind (D-80)', async () => {
    const boss = ulid();
    const { directory, world } = await verified((sql, w) => {
      sql.exec(`INSERT INTO tenants (tenant_id, slug, name, status, created_at) VALUES (?, ?, 'Boss', 'active', ?)`, boss, `boss-${boss.toLowerCase()}`, NOW);
      sql.exec('UPDATE tenants SET provisioned_by_tenant = ? WHERE tenant_id = ?', boss, w.t);
    });
    const t = world.t;
    const on = await flip(directory, t, 'on');
    let version = on.sinceVersion;
    /** The object counts a status whose copy never landed here. */
    const statusOnlyInObject = async (status: 'active' | 'deleting') => {
      await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`INSERT OR IGNORE INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, t, NOW));
      version += 1;
      await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
        version, tenantId: t,
        op: { kind: 'lifecycle', op: { kind: 'tenantStatus', status, deletingAt: status === 'deleting' ? NOW : null, row: true, audit: null } },
      });
    };
    const create = (id: string, by: string) => directory.reply('createTenant', [id, `m-${id.toLowerCase()}`, 'Shop', NOW, by, entry(id, 'createTenant')] as never);
    const [late, shop] = [ulid(), ulid()];
    await statusOnlyInObject('deleting');
    expect((await tenantRowIn(directory, t))?.['status']).toBe('active');
    expect(await create(late, t)).toMatchObject({ failure: { code: 'conflict' } });
    expect(await tenantRowIn(directory, late)).toBeUndefined();
    // Cut over, and level: the delete is refused for the tenant added since, and the refusal writes nothing.
    await directory.setTenantStatus(t, 'active');
    await create(shop, t);
    expect(await directory.reply('setTenantStatus', [t, 'deleting', entry(t, 'setTenantStatus')] as never)).toMatchObject({ failure: { code: 'conflict' } });
    expect((await directory.getTenant(t))?.status).toBe('active');
    // The other way round: a managed tenant this copy still calls deleted, active in its own object.
    await directory.setTenantStatus(shop, 'deleting');
    await directory.setTenantStatus(t, 'deleting');
    await statusOnlyInObject('active');
    expect((await tenantRowIn(directory, t))?.['status']).toBe('deleting');
    expect(await directory.reply('setTenantStatus', [boss, 'deleting', entry(boss, 'setTenantStatus')] as never)).toMatchObject({ failure: { code: 'conflict' } });
    expect((await directory.getTenant(boss))?.status).toBe('active');
  });

  it('a tenant flipped before its lifecycle rows moved keeps them in the directory, and its scopes’ transitions carry the count', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    await flip(directory, t, 'on');
    await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(`UPDATE directory_mirror_cutover SET tables = '|_substrat_roles|scopes|hostnames|' WHERE tenant_id = ?`, t),
    );
    const a = ulid();
    await directory.provisionScope(t, a, scopeRecord('alpha'), NOW);
    await directory.transitionScopeOrRefusal(t, a, ['provisioning'], 'active', 'activate');
    await directory.recordLifecycleReceipt(a, 'active@1', NOW, true, 'script-a', t);
    expect(await directory.setTenantStatus(t, 'suspended')).toBe('active');
    const here = await lifecycleIn(directory, t, a);
    expect(here).toEqual(['receipt active@1 script-a', `revision scope:${a} 1`, `revision tenant:${t} 2`]);
    await directory.settleDirectoryMirror();
    expect(await lifecycleIn(tenantObject(t), t, a)).toEqual(here);
  });
});

// -- the twelfth family: stores, erasure keys and support sessions ---------------------------------

const recordsIn = (stub: DurableObjectStub, tenantId: string) =>
  runInDurableObject(stub, (_i, state) =>
    state.storage.sql
      .exec(
        `SELECT 'store ' || binding || ' ' || ref AS r FROM tenant_stores WHERE tenant_id = ?1 UNION ALL SELECT 'blob ' || binding || ' ' || ref FROM blob_stores WHERE tenant_id = ?1
         UNION ALL SELECT 'key ' || subject_id || ' ' || COALESCE(wrapped_dek, 'shredded') FROM _substrat_subject_keys WHERE tenant_id = ?1
         UNION ALL SELECT 'session ' || id || ' ' || COALESCE(ended_at, 'open') FROM _substrat_impersonations WHERE tenant_id = ?1 ORDER BY 1`,
        tenantId,
      )
      .toArray()
      .map((x) => x['r']),
  );

describe('directory cut-over, stores, erasure keys and support sessions (K-68 step 3e)', () => {
  const storeOf = (tenantId: string, ref: string) => ({ tenantId, vertical: 'meridian', binding: 'DB', kind: 'd1', ref, createdAt: NOW });
  const keyOf = (w: World, subjectId: string, wrappedDek: string) => ({ scopeId: w.scope, subjectId, tenantId: w.t, keyId: 'k1', wrappedDek, createdAt: NOW });
  const sessionOf = (w: World, id: string) => [id, 'staff:test', 'pat', w.t, w.scope, 'a ticket', 'read', NOW, '2999-01-01T00:00:00.000Z', null];

  it('a verified tenant records each first in its own object, reads them there, and flipping it off returns them to the directory with no difference', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    expect((await flip(directory, t, 'on')).tables).toContain('_substrat_subject_keys');

    // First writer wins, in the object; the loser is answered the winner's, and only the winner is audited.
    const [won, lost, refused] = [entry(t, 'putTenantStore'), entry(t, 'putTenantStore'), entry(t, 'putTenantStore')];
    expect(await directory.putTenantStore(storeOf(t, 'db-1'), won as never)).toEqual({ kind: 'd1', ref: 'db-1' });
    expect(await directory.putTenantStore(storeOf(t, 'db-2'), lost as never)).toEqual({ kind: 'd1', ref: 'db-1' });
    expect(await directory.putBlobStore(storeOf(t, 'bucket-1'))).toEqual({ kind: 'd1', ref: 'bucket-1' });

    // A key is minted once; once shredded, no later mint brings it back.
    await directory.insertSubjectKey(keyOf(world, 'ann', 'dek-1'));
    await directory.insertSubjectKey(keyOf(world, 'ann', 'dek-2'));
    await directory.insertSubjectKey(keyOf(world, 'bo', 'dek-3'));
    expect(await directory.tombstoneSubjectKey({ scopeId: world.scope, subjectId: 'ann', tenantId: t, at: NOW })).toEqual({ existed: true });
    await directory.insertSubjectKey(keyOf(world, 'ann', 'dek-4'));

    const [session, ended] = [ulid(), entry(t, 'endImpersonation')];
    await directory.writeImpersonation(sessionOf(world, session));
    const LATER = '2026-11-30T00:00:00.000Z';
    await directory.endImpersonation(session, NOW, ended as never);
    await directory.endImpersonation(session, LATER);

    const held = ['blob DB bucket-1', 'key ann shredded', 'key bo dek-3', `session ${session} ${NOW}`, 'store DB db-1'];
    expect(await recordsIn(tenantObject(t), t)).toEqual(held);
    expect(await recordsIn(directory, t)).toEqual(held);

    // The reads are the object's: a drift planted in the directory's copy is not what they answer.
    await asFallback(directory, (sql) => {
      sql.exec(`UPDATE tenant_stores SET ref = 'drift' WHERE tenant_id = ?`, t);
      sql.exec(`UPDATE blob_stores SET ref = 'drift' WHERE tenant_id = ?`, t);
      sql.exec(`UPDATE _substrat_subject_keys SET wrapped_dek = 'drift', shredded_at = NULL WHERE tenant_id = ?`, t);
      sql.exec(`UPDATE _substrat_impersonations SET ended_at = NULL WHERE tenant_id = ?`, t);
    });
    expect(await directory.getTenantStore(t, 'meridian', 'DB')).toEqual({ kind: 'd1', ref: 'db-1' });
    expect((await directory.listTenantStores({ tenantId: t })).map((s) => s.ref)).toEqual(['db-1']);
    expect(await directory.getBlobStore(t, 'meridian', 'DB')).toEqual({ kind: 'd1', ref: 'bucket-1' });
    expect((await directory.listBlobStores({ tenantId: t, vertical: 'other' }))).toEqual([]);
    expect(await directory.readSubjectKey(world.scope, 'ann', t)).toMatchObject({ wrappedDek: null, shreddedAt: NOW });
    expect((await directory.readSubjectKeys(world.scope, ['ann', 'bo', 'nobody'], t)).map((k) => k.wrappedDek)).toEqual([null, 'dek-3']);
    expect(await directory.listShreddedSubjects(world.scope, t, null)).toEqual(['ann']);
    expect((await directory.readImpersonation(session, t))?.ended_at).toBe(NOW);
    expect((await directory.listImpersonations({ tenantId: t }, NOW)).map((s) => s.ended_at)).toEqual([NOW]);
    await asFallback(directory, (sql) => {
      sql.exec(`UPDATE tenant_stores SET ref = 'db-1' WHERE tenant_id = ?`, t);
      sql.exec(`UPDATE blob_stores SET ref = 'bucket-1' WHERE tenant_id = ?`, t);
      sql.exec(`UPDATE _substrat_subject_keys SET wrapped_dek = CASE subject_id WHEN 'bo' THEN 'dek-3' END, shredded_at = CASE subject_id WHEN 'ann' THEN ? END WHERE tenant_id = ?`, NOW, t);
      sql.exec(`UPDATE _substrat_impersonations SET ended_at = ? WHERE tenant_id = ?`, NOW, t);
    });

    // A tenant that is not active is given no store: judged here, and nothing is written or audited.
    await directory.setTenantStatus(t, 'suspended');
    expect(await directory.reply('putTenantStore', [{ ...storeOf(t, 'db-9'), binding: 'DB2' }, refused as never])).toMatchObject({ failure: { code: 'conflict' } });
    expect(await adminIds(directory, [won.id, lost.id, refused.id, ended.id])).toEqual([won.id, ended.id].sort());

    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off' });
    expect(await recordsIn(directory, t)).toEqual(held);
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
  });
});

// -- the thirteenth family: switch records and owed work -------------------------------------------

const switchesIn = (stub: DurableObjectStub, tenantId: string) =>
  runInDurableObject(stub, (_i, state) =>
    state.storage.sql
      .exec(
        `SELECT 'system ' || scope_id || ' ' || module_id || ' ' || position AS r FROM _substrat_system_switches WHERE tenant_id = ?1
         UNION ALL SELECT 'peer ' || scope_id || ' ' || vertical || ' ' || position FROM _substrat_peer_switches WHERE tenant_id = ?1
         UNION ALL SELECT 'owed ' || scope_id || ' ' || kind || ' ' || subject FROM _substrat_switch_owed WHERE tenant_id = ?1
         UNION ALL SELECT 'erasure ' || subject_id || ' ' || scope_id || ' ' || attempts FROM _substrat_dependent_erasures WHERE tenant_id = ?1 ORDER BY 1`,
        tenantId,
      )
      .toArray()
      .map((x) => x['r']),
  );

const receiptIn = (stub: DurableObjectStub, scopeId: string) =>
  runInDurableObject(stub, (_i, state) => state.storage.sql.exec(`SELECT provisioned_version_id AS v FROM scopes WHERE scope_id = ?`, scopeId).one()['v']);

describe('directory cut-over, switch records and owed work (K-68 step 3e)', () => {
  const callOf = (tenantId: string, scopeId: string, key: string, kind: 'system' | 'peer' = 'system') =>
    ({ kind, tenantId, scopeId, key, actor: 'staff:test', reason: 'a ticket', operationId: ulid(), at: NOW }) as never;
  const opId = (call: unknown) => (call as { operationId: string }).operationId;

  it('a verified tenant’s switch call is recorded, marked owed and un-receipted first in its own object, its owed erasures too, and flipping it off returns them with no difference', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    expect((await flip(directory, t, 'on')).tables).toContain('_substrat_switch_owed');
    const [a, gone] = [ulid(), ulid()];
    for (const [id, slug] of [[a, 'alpha'], [gone, 'gone']] as const) {
      await directory.provisionScope(t, id, scopeRecord(slug), NOW);
      await directory.transitionScopeOrRefusal(t, id, ['provisioning'], 'active', 'activate');
    }
    const receiptOf = () => receiptIn(tenantObject(t), a);
    await directory.markScopeProvisioned(a, 'v1', undefined, undefined, { ...entry(t, 'markScopeProvisioned') } as never);
    expect(await receiptOf()).toBe('v1');

    const off = callOf(t, a, 'mod-x');
    expect(await directory.recordSwitchedOff(off)).toBeNull();
    const held = [`owed ${a} system mod-x`, `system ${a} mod-x off`];
    expect(await switchesIn(tenantObject(t), t)).toEqual(held);
    expect(await switchesIn(directory, t)).toEqual(held);
    expect(await receiptOf()).toBeNull();

    // While the mark stands no receipt is kept, and no tenant-level grant of the module is written.
    const withheld = entry(t, 'markScopeProvisioned');
    await directory.markScopeProvisioned(a, 'v2', undefined, undefined, { ...withheld } as never);
    expect(await receiptOf()).toBeNull();
    // Its admin row says so, and names no version as kept.
    const said = await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT after FROM _substrat_admin_log WHERE id = ?`, withheld.id).one()['after']);
    expect(JSON.parse(String(said))).toEqual({ versionId: null, withheldVersionId: 'v2', withheldFor: 'switch-owed' });
    expect(await directory.writeTenantSystemGrant(t, 'mod-x', 'perm:tickets:read', null)).toEqual([a]);

    // An older call is refused whole; a newer one that held nothing is put back, with its mark.
    const older = { ...(callOf(t, a, 'mod-x') as object), operationId: '00000000000000000000000000' } as never;
    expect(await directory.recordSwitchedOn(older)).toMatchObject({ position: 'off', operationId: opId(off) });
    const on = callOf(t, a, 'mod-x');
    const prior = await directory.recordSwitchedOn(on);
    expect(await directory.switchRecordStatesOf('system', t, a)).toEqual([['mod-x', { position: 'on', fence: opId(on) }]]);
    await directory.restoreSwitchRecord(on, prior, true);
    expect(await switchesIn(tenantObject(t), t)).toEqual([`system ${a} mod-x off`]);

    // A peer's is the same record beside it; its confirmed move settles its mark.
    const peer = callOf(t, gone, 'meridian', 'peer');
    await directory.recordSwitchedOff(peer);
    expect(await directory.switchesOwedOf('peer', t, gone)).toEqual([['meridian', opId(peer)]]);
    await directory.clearSwitchOwed('peer', t, gone, 'meridian', opId(peer));
    expect(await directory.switchesOwedOf('peer', t, gone)).toEqual([]);
    await directory.recordSwitchedOff(callOf(t, gone, 'mod-y'));

    // Owed erasures: held, kept with a next try, and settled, each with its admin row once.
    await directory.holdDependentErasures(t, 'ann', [{ vertical: 'meridian', scopeId: a }, { vertical: 'meridian', scopeId: gone }]);
    const tried = entry(t, 'eraseDependents');
    await directory.recordDependentErasures(t, 'ann', [
      { scopeId: a, vertical: 'meridian', outcome: 'erased' },
      { scopeId: gone, vertical: 'meridian', outcome: 'outstanding', attempts: 1, error: 'no answer' },
    ] as never, tried as never);
    expect(await adminIds(directory, [tried.id])).toEqual([tried.id]);
    const [owed] = (await directory.dueDependentErasures('2999-01-01T00:00:00.000Z', 10, t)).filter((d) => d.tenantId === t);
    expect(owed).toEqual(expect.objectContaining({ subjectId: 'ann', scopeId: gone, attempts: 1 }));
    // K-69: a claim runs in the object, where the ledger is written, once; the copy the due read came from follows.
    expect(await directory.claimDependentErasure(t, 'ann', gone, owed!.nextAt!, '2999-01-01T00:00:00.000Z')).toBe(true);
    expect(await directory.claimDependentErasure(t, 'ann', gone, owed!.nextAt!, '2999-01-01T00:00:00.000Z')).toBe(false);

    // The reads are the object's, not the copy's.
    await asFallback(directory, (sql) => sql.exec(`UPDATE _substrat_system_switches SET position = 'on' WHERE tenant_id = ?`, t));
    expect(await directory.switchRecordsOf('system', t, a)).toEqual([['mod-x', 'off']]);
    expect((await directory.listSystemSwitches({ tenantId: t })).map((r) => [r.scopeId, r.position])).toEqual([[a, 'off'], [gone, 'off']]);
    await asFallback(directory, (sql) => sql.exec(`UPDATE _substrat_system_switches SET position = 'off' WHERE tenant_id = ?`, t));

    // A removed scope's records go with it, and a reaped one's, in both stores.
    await directory.deleteScopeDirectory(gone, undefined, t);
    await directory.archiveScopeFamilyOrRefusal(t, a, ['active'], 'archive');
    await directory.transitionScopeOrRefusal(t, a, ['archived'], 'reaped', 'reap');
    for (const stub of [tenantObject(t), directory]) expect(await switchesIn(stub, t)).toEqual([`erasure ann ${gone} 2`]);

    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off' });
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
  });

  it('a switch call the object recorded whose fallback never landed still withholds the scope’s receipt', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    const on = await flip(directory, t, 'on');
    const a = ulid();
    await directory.provisionScope(t, a, scopeRecord('alpha'), NOW);
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`INSERT OR IGNORE INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, t, NOW));
    await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', { version: on.sinceVersion + 50, tenantId: t, op: { kind: 'switch', op: { kind: 'intent', row: callOf(t, a, 'mod-x'), to: 'off' } } });
    expect(await switchesIn(directory, t)).toEqual([]);
    await directory.markScopeProvisioned(a, 'v1', undefined, undefined, { ...entry(t, 'markScopeProvisioned') } as never);
    for (const stub of [tenantObject(t), directory]) expect(await receiptIn(stub, a)).toBeNull();
  });
});

// -- the fourteenth family: script copies --------------------------------------------------------

describe('directory cut-over, script copies (K-68 step 3e)', () => {
  const copiesIn = (stub: DurableObjectStub, tenantId: string) =>
    runInDurableObject(stub, (_i, state) =>
      state.storage.sql
        .exec(`SELECT script_ref || ' ' || move_id || ' ' || state AS r FROM scope_script_copies WHERE tenant_id = ? ORDER BY 1`, tenantId)
        .toArray()
        .map((x) => x['r']),
    );
  const both = async (directory: Directory, t: string, held: string[]) => {
    for (const stub of [tenantObject(t), directory]) expect(await copiesIn(stub, t)).toEqual(held);
  };
  const FAR = '2999-01-01T00:00:00.000Z';

  it('a verified tenant opens, renews, claims and settles its copies first in its own object, a move settles them with the scope’s row, and flipping it off returns them with no difference', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    expect((await flip(directory, t, 'on')).tables).toContain('scope_script_copies');
    const a = ulid();
    await directory.provisionScope(t, a, scopeRecord('alpha'), NOW);
    await directory.transitionScopeOrRefusal(t, a, ['provisioning'], 'active', 'activate');

    // A move's two entries, opened once; while one is pending the scope is not reaped.
    expect(await directory.recordScopeScriptCopy(t, a, 'script-1', 'move-1', 'source')).toBe('recorded');
    expect(await directory.recordScopeScriptCopy(t, a, 'script-2', 'move-1', 'destination')).toBe('recorded');
    expect(await directory.recordScopeScriptCopy(t, a, 'script-2', 'move-1', 'destination')).toBe('recorded');
    expect(await directory.recordScopeScriptCopy(t, ulid(), 'script-1', 'move-1')).toBe('missing');
    // Judged in the object's own write: not while another move is open, and its own do not count.
    expect(await directory.recordScopeScriptCopy(t, a, 'script-9', 'move-9', 'source', null, 60_000, [])).toMatch(/^moving:\d{4}-/);
    expect(await directory.recordScopeScriptCopy(t, a, 'script-2', 'move-1', 'destination', null, 60_000, [])).toBe('recorded');
    await both(directory, t, ['script-1 move-1 pending', 'script-2 move-1 pending']);
    expect(await directory.beginScopeScriptReap(t, a)).toBe('pending');
    expect(await directory.renewScopeScriptCopy(t, a, 'move-1')).not.toBeNull();
    expect(await directory.renewScopeScriptCopy(t, a, 'no-such-move')).toBeNull();

    // The bind that confirms the move settles both entries with the scope's row.
    expect(await directory.bindScopeVersion(a, 'v-2', 'meridian', undefined, undefined, { moveId: 'move-1', source: 'eligible' }, undefined, undefined, entry(t, 'bindScopeVersion') as never)).toBe(true);
    await both(directory, t, ['script-1 move-1 eligible', 'script-2 move-1 done']);
    expect(await directory.nextScopeCopyDue(t, NOW)).toBe(NOW);

    // The fleet's claim of an expired lease reaches the object; only the claim's owner settles it.
    await directory.recordScopeScriptCopy(t, a, 'script-3', 'move-2');
    const claimed = await directory.claimExpiredScopeScriptCopies({ now: FAR, leaseUntil: FAR, owner: 'sweep', limit: 10 });
    expect(claimed.filter((c) => c.tenant_id === t).map((c) => c.script_ref)).toEqual(['script-3']);
    expect(await directory.settleScopeScriptCopy(t, a, 'script-3', 'move-2', 'done', null, null, 'someone-else')).toBe(false);
    expect(await directory.settleScopeScriptCopy(t, a, 'script-3', 'move-2', 'done', null, null, 'sweep')).toBe(true);
    // #5537: a reap's stranded entry for a script no move named lands in the object too, with its class, and stays.
    expect(await directory.settleScopeScriptCopy(t, a, 'script-4', 'stranded:5537', 'stranded', null, null, undefined, 'ScopeDO')).toBe(true);
    expect(await directory.settleScopeScriptCopy(t, a, 'script-4', 'stranded:5537', 'done', null, null)).toBe(false);
    expect((await directory.listScopeScriptCopies({ tenantId: t, state: 'stranded' })).map((c) => c.stranded_class)).toEqual(['ScopeDO']);
    const audit = entry(t, 'backfillScopeCopy');
    expect(await directory.backfillScopeScriptCopy(t, a, 'script-0', audit as never)).toBe('recorded');
    expect(await adminIds(directory, [audit.id])).toEqual([audit.id]);
    await directory.touchScopeScriptCopy(t, a, 'script-1', 'move-1');

    // The reads are the object's, not the copy's.
    const held = await copiesIn(tenantObject(t), t);
    expect(held).toHaveLength(5);
    expect(await copiesIn(directory, t)).toEqual(held);
    await asFallback(directory, (sql) => sql.exec(`UPDATE scope_script_copies SET revision = 'drift' WHERE tenant_id = ?`, t));
    expect((await directory.listScopeScriptCopies({ tenantId: t })).filter((c) => c.revision === 'drift')).toEqual([]);
    await asFallback(directory, (sql) => sql.exec(`UPDATE scope_script_copies SET revision = NULL WHERE tenant_id = ?`, t));

    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off' });
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
  });

  it('a verified tenant’s move changes its route within its own time and lease or not at all, judged where the route is written', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    await flip(directory, t, 'on');
    const a = ulid();
    await directory.provisionScope(t, a, scopeRecord('alpha'), NOW);
    await directory.transitionScopeOrRefusal(t, a, ['provisioning'], 'active', 'activate');
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const open = async (moveId: string) => {
      await directory.recordScopeScriptCopy(t, a, 'script-1', moveId, 'source');
      await directory.recordScopeScriptCopy(t, a, 'script-2', moveId, 'destination');
    };
    const routed = async () => (await directory.getScopeRecord(t, a))?.serving_ref ?? null;
    const through = (moveId: string, notAfter: string) =>
      directory.setScopeServingRef(a, 'script-2', undefined, { moveId, source: 'eligible', notAfter } as never);
    // The directory's call as the object gets it, whatever the directory judged before it: one may arrive after a restart.
    const late = async (moveId: string, notAfter: string, copies = true) =>
      (await (tenantObject(t).tupleFirst as (...args: unknown[]) => Promise<{ result?: unknown }>)(tenantOwnerOf(t), 'global', {
        version: Date.now(), tenantId: t,
        op: { kind: 'scope', op: {
          kind: 'move', scopeId: a, set: { servingRef: 'script-2' }, cond: {}, audit: null,
          confirm: { move: { moveId, source: 'eligible', notAfter }, at: at(0), ...(copies ? { copies: true } : {}) },
        } },
      })).result;

    await open('move-1');
    expect(await through('move-1', at(-1))).toBe(false);
    expect(await late('move-1', at(-1))).toEqual({ scope: { value: false } });
    // Where the directory still holds the ledger, the time is the object's to judge all the same.
    expect(await late('move-1', at(-1), false)).toEqual({ scope: { value: false } });
    // Settled as not made, so its source may take writes again: the call that arrives then changes nothing.
    await directory.settleScopeScriptCopy(t, a, 'script-2', 'move-1', 'retained', null, null, undefined, undefined, true);
    expect(await late('move-1', at(60_000))).toEqual({ scope: { value: false } });
    expect(await routed()).toBeNull();
    await directory.settleScopeScriptCopy(t, a, 'script-1', 'move-1', 'retained', null, null);
    await open('move-2');
    expect(await through('move-2', at(60_000))).toBe(true);
    expect(await routed()).toBe('script-2');
  });

  it('a copy the object opened whose fallback never landed still holds off the scope’s reap', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    const on = await flip(directory, t, 'on');
    const a = ulid();
    await directory.provisionScope(t, a, scopeRecord('alpha'), NOW);
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`INSERT OR IGNORE INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, t, NOW));
    const op = { kind: 'record', key: { scopeId: a, scriptRef: 'script-1', moveId: 'move-1' }, role: null, loadStamp: null, dueAt: Date.parse(FAR) } as const;
    await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', { version: on.sinceVersion + 50, tenantId: t, op: { kind: 'copy', op } });
    expect(await copiesIn(directory, t)).toEqual([]);
    expect(await directory.beginScopeScriptReap(t, a)).toBe('pending');
  });

  it('a removal sees a move the object recorded and the directory never heard of, and raises the scope’s number for it', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    const on = await flip(directory, t, 'on');
    const a = ulid();
    await directory.provisionScope(t, a, scopeRecord('alpha'), NOW);
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`INSERT OR IGNORE INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, t, NOW));
    const op = { kind: 'record', key: { scopeId: a, scriptRef: 'script-2', moveId: 'move-1' }, role: 'destination', loadStamp: null, dueAt: Date.parse(FAR) } as const;
    await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', { version: on.sinceVersion + 50, tenantId: t, op: { kind: 'copy', op } });
    expect(await copiesIn(directory, t)).toEqual([]);

    const scope = { id: a, tenantId: t } as unknown as Scope;
    const before = await directory.scopeErasureEpoch(t, a);
    const admin = {
      getScopeRecord: async () => scope,
      listScopeScriptCopies: async (_actor: string, filter: Parameters<typeof directory.listScopeScriptCopies>[0]) =>
        (await directory.listScopeScriptCopies(filter)).map((row) => ({ scriptRef: row.script_ref, moveId: row.move_id })),
      bumpScopeErasureEpoch: (_actor: string, tenantId: string, scopeId: string) => directory.bumpScopeErasureEpoch(tenantId, scopeId),
    } as unknown as Parameters<typeof removeAtScope>[0]['admin'];
    let sends = 0;
    await removeAtScope({ admin, actor: 'staff' as never, routeOf: async () => 'script-1' }, scope, { send: async () => { sends += 1; } });
    // Before the send and after it; the move is one not seen before only at the first look.
    expect(await directory.scopeErasureEpoch(t, a)).toBe(before + 2);
    expect(sends).toBe(1);
  });

  it('the fleet’s claim skips a cut-over tenant whose object cannot claim, and still returns and claims the others', async () => {
    const { directory, world } = await verified();
    const { t, other } = world;
    const [a, b] = [ulid(), ulid()];
    const SOON = '2998-01-01T00:00:00.000Z'; // after every copy's lease, before the claim's own
    for (const [tenant, scope] of [[other, b], [t, a]] as const) {
      await flip(directory, tenant, 'on');
      await directory.provisionScope(tenant, scope, scopeRecord(`s-${scope.toLowerCase()}`), NOW);
      expect(await directory.recordScopeScriptCopy(tenant, scope, 'script-1', 'move-1')).toBe('recorded');
    }
    // The other tenant's scopes cannot be caught up: marked behind, and its object owes a write no drain can apply.
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`INSERT OR IGNORE INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, other, NOW));
    const stuck = await runInDurableObject(tenantObject(other), (_i, state) =>
      recordOwedIn(state.storage.sql, [{ table: 'not_a_cutover_table', key: '[]', row: null }], [], NOW));

    const claimed = await directory.claimExpiredScopeScriptCopies({ now: SOON, leaseUntil: FAR, owner: 'sweep', limit: 10 });
    expect(claimed.map((c) => c.tenant_id)).toEqual([t]);

    // Its copy was left unclaimed, so the next pass claims it once it can.
    await runInDurableObject(tenantObject(other), (_i, state) => state.storage.sql.exec(`DELETE FROM directory_mirror_owed WHERE seq = ?`, stuck));
    const next = await directory.claimExpiredScopeScriptCopies({ now: SOON, leaseUntil: FAR, owner: 'sweep', limit: 10 });
    expect(next.map((c) => c.tenant_id)).toEqual([other]);
  });
});

// -- the fifteenth family: named environments ----------------------------------------------------

describe('directory cut-over, named environments (K-68 step 3e)', () => {
  const environmentsIn = (stub: DurableObjectStub, tenantId: string) =>
    runInDurableObject(stub, (_i, state) =>
      state.storage.sql
        .exec(
          `SELECT 'env ' || name || ' ' || COALESCE(serving_version_id, '-') || ' ' || COALESCE(effects, '-') AS r FROM app_environments WHERE tenant_id = ?1
           UNION ALL SELECT 'secret ' || name || ' ' || key FROM environment_secrets WHERE tenant_id = ?1 ORDER BY 1`,
          tenantId,
        )
        .toArray()
        .map((x) => x['r']),
    );

  it('a verified tenant’s environment is named, served, configured and removed first in its own object, a serve judged on the registry’s versions, and flipping it off returns it with no difference', async () => {
    const { directory, world } = await verified();
    const t = world.t as never;
    const [v1, v2] = [ulid(), ulid()];
    await runInDurableObject(directory, (_i, state) => {
      for (const [id, migrations] of [[v1, 'm1'], [v2, 'm2']] as const) {
        insertOf(state.storage.sql, 'vertical_versions', { id, vertical_slug: 'meridian', version: id, permission_digest: 'p1', migration_digest: migrations });
      }
    });
    await directory.settleDirectoryMirror();
    expect((await flip(directory, world.t, 'on')).tables).toContain('environment_secrets');
    const preview = ulid();
    const input = { tenantId: t, vertical: 'meridian', name: 'staging' };
    const defined = [entry(world.t, 'defineEnvironment'), entry(world.t, 'defineEnvironment')];
    // A refusal keeps its code across the hop.
    expect(await directory.reply('defineEnvironmentAndAudit', [input, 'staff:test', defined[0] as never])).toMatchObject({ failure: { code: 'not_found' } });
    await directory.provisionScope(world.t, preview, { ...scopeRecord('meridian--staging'), kind: 'preview' }, NOW);
    await directory.transitionScopeOrRefusal(world.t, preview, ['provisioning'], 'active', 'activate');
    expect(await directory.defineEnvironmentAndAudit(input, 'staff:test', defined[0] as never)).toMatchObject({ created: true });
    expect(await directory.defineEnvironmentAndAudit(input, 'staff:test', defined[1] as never)).toMatchObject({ created: false });
    expect(await adminIds(directory, defined.map((d) => d.id))).toEqual([defined[0]!.id]);

    // One serve at a time, and a version whose migrations differ is acknowledged, judged on digests only the directory holds.
    expect(await directory.claimEnvironmentServe(input, 'claim-1', 60_000)).toBe(true);
    expect(await directory.claimEnvironmentServe(input, 'claim-2', 60_000)).toBe(false);
    const serving = (versionId: string) => ({ ref: 'script-staging', versionId, doClasses: ['ScopeDO'], migrationTag: 'v1' }) as never;
    const audit = () => entry(world.t, 'serveEnvironment') as never;
    expect(await directory.setEnvironmentServingAndAudit(input, serving(v1), null, audit(), 'claim-1')).toBe(true);
    expect(await directory.setEnvironmentServingAndAudit(input, serving(v2), null, audit(), 'claim-1')).toBe(false);
    expect(await directory.reply('setEnvironmentServingAndAudit', [input, serving(v2), serving(v1), audit(), 'claim-1'])).toMatchObject({ failure: { code: 'conflict' } });
    expect(await directory.setEnvironmentServingAndAudit(input, serving(v2), serving(v1), audit(), 'claim-1', { migrationChange: true } as never)).toBe(true);
    await directory.releaseEnvironmentServe(input, 'claim-1');
    expect(await directory.claimEnvironmentServe(input, 'claim-2', 60_000)).toBe(true);

    expect(await directory.setEnvironmentEffectsAndAudit(input, 'own-connections', audit())).toEqual({ changed: true, before: 'none' });
    expect(await directory.setEnvironmentPeerPairAndAudit(input, 'ticket0', 'dev', audit())).toEqual({ changed: true, before: null });
    expect(await directory.setEnvironmentConnectorRecordingAndAudit(input, 'planima', { version: 1, scrubbed: true, calls: [] }, audit())).toEqual({ changed: true, had: false });
    expect(await directory.setEnvironmentSettingAndAudit(input, 'GREETING', 'hej', audit())).toMatchObject({ changed: true });
    await directory.setEnvironmentSecretAndAudit(input, 'API_TOKEN', { keyId: 'k', ciphertext: 'sealed' }, NOW, audit());
    const held = [`env staging ${v2} own-connections`, 'secret staging API_TOKEN'];
    for (const stub of [tenantObject(world.t), directory]) {
      expect(await environmentsIn(stub, world.t)).toEqual(held);
      expect(await runInDurableObject(stub, (_i, state) => state.storage.sql
        .exec(`SELECT json_group_array(j.key) AS k FROM app_environments, json_each(connector_recordings) AS j WHERE tenant_id = ?`, world.t).one()['k'])).toBe('["planima"]');
    }

    // The reads are the object's, not the copy's.
    await asFallback(directory, (sql) => {
      sql.exec(`UPDATE app_environments SET effects = NULL WHERE tenant_id = ?`, world.t);
      sql.exec(`DELETE FROM environment_secrets WHERE tenant_id = ?`, world.t);
    });
    expect((await directory.listEnvironments(t, 'meridian')).map((e) => [e.name, e.scopeIds])).toContainEqual(['staging', [preview]]);
    expect((await directory.environmentSecrets(input)).map((s) => s.key)).toEqual(['API_TOKEN']);
    expect(await directory.homeScopeOf(t, 'meridian', 'staging')).toBe(preview);
    const own = await directory.connectionReach(t, preview);
    expect(own).not.toEqual(await directory.connectionReach(t, world.scope));

    // The data goes first, then the name, and its secrets with it.
    const removed = entry(world.t, 'removeEnvironment');
    expect(await directory.reply('removeEnvironmentAndAudit', [input, removed as never])).toMatchObject({ failure: { code: 'conflict' } });
    await directory.transitionScopeOrRefusal(world.t, preview, ['active'], 'archived', 'archive');
    await directory.transitionScopeOrRefusal(world.t, preview, ['archived'], 'reaped', 'reap');
    expect(await directory.removeEnvironmentAndAudit(input, removed as never)).toEqual({ removed: true });
    for (const stub of [tenantObject(world.t), directory]) expect(await environmentsIn(stub, world.t)).toEqual([]);
    expect(await adminIds(directory, [removed.id])).toEqual([removed.id]);

    expect(await flip(directory, world.t, 'off')).toMatchObject({ state: 'off' });
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, world.t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
  });

  it("a cut-over tenant's object refuses a push's reap and an expiry on a named environment's preview in the unit itself, and a name over a claimed preview (D-83)", async () => {
    const { directory, world } = await verified();
    const t = world.t as never;
    await flip(directory, world.t, 'on');
    const active = async (tag: string) => {
      const s = ulid();
      await directory.provisionScope(world.t, s, { ...scopeRecord(`meridian--${tag}`), kind: 'preview' }, NOW);
      await directory.transitionScopeOrRefusal(world.t, s, ['provisioning'], 'active', 'activate');
      return s;
    };
    const named = await active('held');
    await directory.defineEnvironmentAndAudit({ tenantId: t, vertical: 'meridian', name: 'held' }, 'staff:test', entry(world.t, 'defineEnvironment') as never);
    const later = new Date(Date.now() + 3_600_000).toISOString();
    expect(await directory.setScopeExpiresAt(named, later, entry(world.t, 'setScopeExpiresAt') as never)).toBe('environment:held');
    expect(await directory.setScopeExpiresAt(named, null, entry(world.t, 'setScopeExpiresAt') as never)).toBe(true);
    expect(await directory.beginScopeScriptReap(world.t, named, undefined, true)).toBe('environment:held');

    // The other order: a preview a push has claimed takes no name, refused in the object.
    const claimed = await active('claimed');
    expect(await directory.beginScopeScriptReap(world.t, claimed, undefined, true)).toBe('claimed');
    expect(await directory.reply('defineEnvironmentAndAudit', [{ tenantId: t, vertical: 'meridian', name: 'claimed' }, 'staff:test', entry(world.t, 'defineEnvironment') as never]))
      .toMatchObject({ failure: { code: 'conflict' } });
  });

  it("a tenant cut over for its scopes and not yet its environments names a preview in the reap claim's own step, never between its read and its write (D-83)", async () => {
    const { directory, world } = await verified();
    const t = world.t as never;
    await flip(directory, world.t, 'on');
    // A tenant flipped by a release from before the environments family: its scopes are first-written in
    // its object, and its environments here.
    await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      const was = String(sql.exec('SELECT tables FROM directory_mirror_cutover WHERE tenant_id = ?', world.t).one()['tables']);
      const kept = was.split('|').filter((n) => !/^(app_environment|environment_)/.test(n)).join('|');
      sql.exec('UPDATE directory_mirror_cutover SET tables = ? WHERE tenant_id = ?', kept, world.t);
    });
    const preview = ulid();
    await directory.provisionScope(world.t, preview, { ...scopeRecord('meridian--late'), kind: 'preview' }, NOW);
    await directory.transitionScopeOrRefusal(world.t, preview, ['provisioning'], 'active', 'activate');
    const input = { tenantId: t, vertical: 'meridian', name: 'late' };
    // The name is asked for exactly while the claim, its name already read, awaits its write in the object:
    // it used to run here at once, on a row that did not yet hold the claim.
    const named = await runInDurableObject(directory, async (instance) => {
      const cut = (instance as unknown as { directoryCutover: { scopeWrite: (...a: unknown[]) => Promise<unknown> } }).directoryCutover;
      const write = cut.scopeWrite.bind(cut);
      let naming: Promise<unknown> | null = null;
      cut.scopeWrite = (...args: unknown[]) => {
        const op = (args[1] as { op?: { kind?: string } }).op;
        if (naming === null && op?.kind === 'claimReap') {
          naming = Promise.resolve()
            .then(() => instance.defineEnvironmentAndAudit(input, 'staff:test', entry(world.t, 'defineEnvironment') as never))
            .then((v) => ({ value: v }), (e: unknown) => ({ code: (e as { code?: string }).code }));
        }
        return write(...args);
      };
      try {
        expect(await instance.beginScopeScriptReap(world.t, preview, undefined, true)).toBe('claimed');
      } finally {
        cut.scopeWrite = write;
      }
      return naming;
    });
    expect(named).toEqual({ code: 'conflict' });
    expect(await directory.listEnvironments(t, 'meridian')).not.toContainEqual(expect.objectContaining({ name: 'late' }));
  });
});

// -- the sixteenth family: failures, runs, usage, markup and findings ----------------------------

describe('directory cut-over, what happened to a tenant (K-68 step 3e)', () => {
  const at = new Date().toISOString();
  const LONG_AGO = '2020-01-01T00:00:00.000Z';
  const SCOPE = ulid();
  const failure = (tenantId: string | null, more: Record<string, unknown> = {}) => ({
    id: ulid(), actor: 'system:router', operation: 'scope.deliver', stage: 'deliver', tenant_id: tenantId, scope_id: null, vertical: 'meridian', version: 'v-1',
    status: 500, message: 'it did not arrive', reference: null, origin: null, code: 'unavailable', fingerprint: `f-${tenantId}`, at, ...more,
  });
  const run = (tenantId: string, more: Record<string, unknown> = {}) => ({
    id: ulid(), kind: 'schedule', unit: `${SCOPE}:meridian/tick`, outcome: 'failed', tenant_id: tenantId, scope_id: SCOPE, vertical: 'meridian', version: 'v-1',
    operation: 'meridian/tick', connection_id: null, error: 'boom for p-9', elapsed_ms: 5, request_id: 'pass-1', event_type: null, observed_at: null,
    platform_requests: null, at, ...more,
  });
  const usage = (tenantId: string) => ({
    id: ulid(), request_id: `r-${tenantId}`, tenant_id: tenantId, scope_id: SCOPE, vertical: 'meridian', version: 'v-1', operation: 'ask', model: 'm', provider: 'p',
    model_id: 'm-1', reported: 1, input_tokens: 10, output_tokens: 5, cached_input_tokens: 0, cache_write_tokens: 0, list_usd: null, at, elapsed_ms: 9, unit: null, quantity: null, list_usd_per_1t_units: null,
  });
  const idsIn = (stub: DurableObjectStub, table: string, where: string, ...params: string[]) =>
    runInDurableObject(stub, (_i, state) => state.storage.sql.exec(`SELECT * FROM ${table} WHERE ${where}`, ...params).toArray());
  const sameIn = async (directory: Directory, t: string, table: string) => {
    const held = await idsIn(tenantObject(t), table, 'tenant_id = ?', t);
    expect(await idsIn(directory, table, 'tenant_id = ?', t)).toEqual(held);
    return held;
  };

  it('a verified tenant’s failures, runs, usage, markup and findings are recorded, judged and read first in its own object, the platform’s halves land here, and flipping it off returns them with no difference', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    expect((await flip(directory, t, 'on')).tables).toContain('_substrat_findings');

    // A failure with its pair: the tenant's row and finding are the object's, the staff row and the issue the platform's.
    const detail = { ...failure(t), detail: 'the upstream said no', detail_id: ulid() };
    await directory.recordOpsFailure(detail);
    await directory.recordOpsFailure(failure(t));
    expect(await sameIn(directory, t, '_substrat_ops_failures')).toHaveLength(2);
    expect(await idsIn(directory, '_substrat_ops_failures', 'id = ?', detail.detail_id)).toMatchObject([{ tenant_id: null, message: 'the upstream said no' }]);
    expect(await idsIn(directory, '_substrat_issues', 'fingerprint = ?', detail.fingerprint)).toMatchObject([{ seen_count: 2 }]);

    // A drained run is recorded once, and its finding counted once; usage the same.
    await directory.recordSweepRun(run(t));
    await directory.recordSweepRun(run(t));
    expect(await sameIn(directory, t, '_substrat_sweep_runs')).toHaveLength(1);
    // A scope's pulse a window on moves its row's time on, in the object and in the directory's copy alike (the copy follows an UPDATE, not only an insert).
    const pulse = (more: Record<string, unknown>) => run(t, { outcome: 'skipped', error: null, unit: `${SCOPE}:meridian/pulse`, request_id: ulid(), ...more });
    const later = new Date(Date.parse(at) + 10 * 60_000).toISOString();
    await directory.recordSweepRun(pulse({ at }));
    await directory.recordSweepRun(pulse({ at: later }));
    const pulses = (await sameIn(directory, t, '_substrat_sweep_runs')).filter((r) => String(r['unit']).endsWith('/pulse'));
    expect(pulses).toMatchObject([{ at: later }]);
    expect([await directory.recordModelUsage(usage(t)), await directory.recordModelUsage(usage(t))]).toEqual([{ recorded: true }, { recorded: false }]);
    const build = { buildId: ulid(), tenantId: t as never, vertical: 'meridian', ms: 40, at };
    expect([await directory.recordBuildUsage(build), await directory.recordBuildUsage(build)]).toEqual([{ recorded: true }, { recorded: false }]);
    const window = { tenantId: t as never, since: LONG_AGO, until: '2999-01-01T00:00:00.000Z', limit: 10 };
    expect(await directory.listTenantBuildUsage(window)).toEqual([{ vertical: 'meridian', builds: 1, ms: 40 }]);
    expect(await directory.listTenantModelUsageMeter(window)).toMatchObject([{ model: 'm', inputTokens: 10 }]);

    // The tenant's own markup row, beside the platform's.
    const marked = entry(t, 'setMarkup');
    await directory.insertMarkupRowAndAudit([ulid(), null, null, null, at, 10, 'the default', at, 'staff:test'], entry(t, 'setMarkup') as never);
    await directory.insertMarkupRowAndAudit([ulid(), t, null, null, at, 5, 'agreed', at, 'staff:test'], marked as never);
    expect((await directory.listMarkupRows(t)).map((m) => m.percent).sort()).toEqual([10, 5]);
    expect(await sameIn(directory, t, '_substrat_markup_schedule')).toHaveLength(1);

    // The findings: a verdict and a rule are judged on the object's, with their admin rows.
    const found = await directory.listFindings({ tenantId: t as never });
    expect(found.map((f) => [f.kind, f.count]).sort()).toEqual([['invariant', 1], ['recurring', 2]]);
    const resolved = entry(t, 'setFindingStatus');
    expect((await directory.setFindingStatus(t as never, found[0]!.id, 'resolved', at, resolved as never))?.after.status).toBe('resolved');
    expect(await directory.setFindingStatus(t as never, ulid(), 'resolved', at, resolved as never)).toBeUndefined();
    const until = new Date(Date.now() + 86_400_000).toISOString();
    const rule = await directory.createFindingRule(t as never, { kind: 'invariant', expiresAt: until, reason: 'known' } as never, 'staff:test', at, entry(t, 'createFindingRule') as never);
    expect((await directory.listFindingRules(t as never, undefined, undefined)).map((r) => r.id)).toEqual([rule.rule.id]);
    expect((await directory.revokeFindingRule(t as never, rule.rule.id, at, entry(t, 'revokeFindingRule') as never))?.after.expiresAt).toBe(at);
    // A refusal keeps its code: it is made here, before the hop.
    await expect((async () => directory.createFindingRule(t as never, { expiresAt: LONG_AGO, reason: 'late' } as never, 'staff:test', at, entry(t, 'x') as never))()).rejects.toThrow(/expire in the future/);
    const audited = await idsIn(directory, '_substrat_admin_log', "tenant_id = ? AND action IN ('setMarkup', 'setFindingStatus', 'createFindingRule', 'revokeFindingRule')", t);
    expect(audited.map((r) => r['action']).sort()).toEqual(['createFindingRule', 'revokeFindingRule', 'setFindingStatus', 'setMarkup', 'setMarkup']);

    // An erasure reaches the object's rows and the platform's.
    await directory.recordOpsFailure(failure(null, { message: 'p-9 was refused' }));
    await directory.redactSubjectText({ tenantId: t, scopeId: SCOPE, subjectId: 'p-9', intentIds: [] } as never);
    expect((await sameIn(directory, t, '_substrat_sweep_runs')).filter((r) => String(r['error']).includes('p-9'))).toEqual([]);
    expect(await idsIn(directory, '_substrat_ops_failures', "tenant_id IS NULL AND instr(message, 'p-9') > 0")).toEqual([]);

    // The reads are the object's, not the copy's.
    await asFallback(directory, (sql) => sql.exec(`UPDATE _substrat_ops_failures SET message = 'drift' WHERE tenant_id = ?`, t));
    expect((await directory.listOpsFailures({ tenantId: t })).map((f) => f.message)).toEqual(['it did not arrive', 'it did not arrive']);
    await asFallback(directory, (sql) => sql.exec(`UPDATE _substrat_ops_failures SET message = 'it did not arrive' WHERE tenant_id = ?`, t));
    // Staff search by the upstream's handle: the pair's staff row is here, the tenant's in the object.
    await directory.recordOpsFailure(failure(t, { reference: 'ref-p', message: 'it was refused' }));
    await directory.recordOpsFailure(failure(null, { reference: 'ref-p', message: `${upstreamReferenceMarker('up-u')}the upstream said no` }));
    expect((await directory.listOpsFailures({ tenantId: t, reference: 'up-u', referenceInText: true })).map((f) => f.reference)).toEqual(['ref-p']);
    expect(await directory.listOpsFailures({ tenantId: t, reference: 'up-u' })).toEqual([]);

    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off' });
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
  });

  it('a cut-over tenant’s expired rows are pruned by its own object, found by the directory’s copy, while another tenant’s write prunes everyone else’s here', async () => {
    const { directory, world } = await verified((sql, w) => {
      for (const t of [w.t, w.other]) {
        insertOf(sql, '_substrat_ops_failures', { id: ulid(), actor: 'system:router', operation: 'old', message: 'old', tenant_id: t, at: LONG_AGO });
        insertOf(sql, '_substrat_findings', {
          id: ulid(), tenant_id: t, kind: 'invariant', subject: 'old', status: 'open', regressed: 0, severity: 'critical', title: 'old', codes: '[]',
          seen_count: 1, first_seen: LONG_AGO, last_seen: LONG_AGO, evidence: '{"source":"sweep-runs","kind":"schedule","unit":"old"}',
        });
      }
    });
    const t = world.t;
    await flip(directory, t, 'on');
    // A write of another tenant prunes here, and leaves the cut-over tenant's copy to its object.
    await directory.recordOpsFailure(failure(world.other));
    expect(await idsIn(directory, '_substrat_ops_failures', "operation = 'old'")).toMatchObject([{ tenant_id: t }]);

    expect(await directory.pruneTelemetry(10)).toMatchObject({ opsFailures: 1 });
    expect(await sameIn(directory, t, '_substrat_ops_failures')).toEqual([]);
    const staled = entry(t, 'pruneFindings');
    expect(await directory.pruneFindings(10, staled as never)).toEqual({ deleted: 0, staled: 2, rulesDeleted: 0 });
    expect(await sameIn(directory, t, '_substrat_findings')).toMatchObject([{ status: 'resolved', resolution: 'stale' }]);
    // Nothing is left to prune, so the tenant's object is not asked again.
    expect(await directory.pruneFindings(10, staled as never)).toEqual({ deleted: 0, staled: 0, rulesDeleted: 0 });
  });

  it('a failure a cut-over tenant’s object could not be asked to record is kept as the platform’s', async () => {
    const { directory, world } = await verified();
    await flip(directory, world.t, 'on');
    await runInDurableObject(directory, async (instance) => {
      const cutover = (instance as unknown as { directoryCutover: { tupleWrite: unknown } }).directoryCutover;
      const write = cutover.tupleWrite;
      cutover.tupleWrite = async () => { throw new Error('the object did not answer'); };
      await instance.recordOpsFailure(failure(world.t, { operation: 'lost' }));
      cutover.tupleWrite = write;
    });
    expect(await idsIn(directory, '_substrat_ops_failures', "operation = 'lost'")).toMatchObject([{ tenant_id: null, message: 'it did not arrive' }]);
  });

  it('an erasure for a cut-over tenant does not answer done while the directory’s copy is behind, and is done when asked again', async () => {
    const { directory, world } = await verified();
    await flip(directory, world.t, 'on');
    await directory.recordOpsFailure(failure(null, { message: 'p-9 was refused' }));
    const target = { tenantId: world.t, scopeId: SCOPE, subjectId: 'p-9', intentIds: [] } as never;
    const platformText = () => idsIn(directory, '_substrat_ops_failures', "tenant_id IS NULL AND instr(message, 'p-9') > 0");
    await runInDurableObject(directory, async (instance) => {
      const cutover = (instance as unknown as { directoryCutover: { drain: unknown } }).directoryCutover;
      const drain = cutover.drain;
      cutover.drain = async () => false;
      await expect(instance.redactSubjectText(target)).rejects.toThrow(/is behind/);
      cutover.drain = drain;
    });
    expect(await platformText()).toHaveLength(1);
    await directory.redactSubjectText(target);
    expect(await platformText()).toEqual([]);
  });

  it('an audited change left with no outcome is settled once for a cut-over tenant, its failure in the object and its outcome row here', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    await flip(directory, t, 'on');
    const intent = ulid();
    await asFallback(directory, (sql) => insertOf(sql, '_substrat_admin_log', {
      id: intent, actor: 'staff:test', action: 'revokeCapability', tenant_id: t, after: JSON.stringify({ phase: 'intent', operationId: ulid() }), at,
    }));
    const settle = () => directory.settleUnrecordedOutcome({ actor: 'system:sweep', intentId: intent, error: 'no answer' });
    expect([await settle(), await settle()]).toEqual([true, false]);
    expect(await sameIn(directory, t, '_substrat_ops_failures')).toHaveLength(1);
  });
});

describe('directory cut-over, what a tenant’s scopes take up (K-68 step 3e)', () => {
  const STORAGE = ['_substrat_scope_storage', '_substrat_scope_storage_attempts', '_substrat_scope_store_storage', '_substrat_scope_attachment_storage', '_substrat_scope_objects', '_substrat_scope_object_reads'];
  const LONG_AGO = '2020-01-01T00:00:00.000Z';
  const at = new Date().toISOString();
  const day = at.slice(0, 10);
  /** How many rows each table holds of a scope, in the order of `STORAGE`; a day that measured stores has its marker row too. */
  const heldOf = (stub: DurableObjectStub, scopeId: string) =>
    runInDurableObject(stub, (_i, state) =>
      STORAGE.map((table) => state.storage.sql.exec(`SELECT COUNT(*) AS n FROM ${table} WHERE scope_id = ?`, scopeId).one()['n']),
    );
  const reading = (tenantId: string, scopeId: string, bytes: number) =>
    ({ tenantId, scopeId, bytes, readAt: at, stores: [{ binding: 'ARCHIVE', bytes: 7 }], attachments: 3 }) as never;
  const objectOf = (tenantId: string, scopeId: string) => ({
    tenantId, scopeId, script: 'script-a', vertical: 'meridian', kind: 'live', versionId: null, previewTag: null, attemptedAt: at,
  });

  it('a verified tenant’s readings and object ids are written and read first in its own object, a reap keeps the measured days, a removal none, and flipping it off returns them with no difference', async () => {
    const theirs = ulid();
    const { directory, world } = await verified((sql, w) => insertOf(sql, 'scopes', { scope_id: theirs, tenant_id: w.other, status: 'active' }));
    const t = world.t;
    expect((await flip(directory, t, 'on')).tables).toContain('_substrat_scope_storage');
    const [a, gone] = [ulid(), ulid()];
    for (const [id, slug] of [[a, 'alpha'], [gone, 'gone']] as const) {
      await directory.provisionScope(t, id, scopeRecord(slug), NOW);
      await directory.transitionScopeOrRefusal(t, id, ['provisioning'], 'active', 'activate');
    }
    const same = async (id: string, rows: number[]) => {
      for (const stub of [tenantObject(t), directory]) expect(await heldOf(stub, id)).toEqual(rows);
    };

    // One pass's readings: each tenant's where its windows are.
    expect(await directory.recordScopeStorage([reading(t, a, 100), reading(world.other, theirs, 5), reading(t, gone, 20)])).toEqual({ recorded: 3 });
    await same(a, [1, 1, 2, 1, 0, 0]);
    expect(await heldOf(directory, theirs)).toEqual([1, 1, 2, 1, 0, 0]);

    // An id that could not be read, then the id; the cost days kept for its object are attributed here.
    const object = 'a'.repeat(64);
    await runInDurableObject(directory, (_i, state) =>
      insertOf(state.storage.sql, '_substrat_cost_days', { day, script: 'script-a', scope_id: '', object_class: 'ScopeDO', object_id: object, dimension: 'requests', attribution: 'unmapped', kind: 'unmapped', quantity: '1' }),
    );
    for (const id of [a, gone]) await directory.recordScopeObject({ ...objectOf(t, id), error: 'no answer' } as never);
    await same(a, [1, 1, 2, 1, 0, 1]);
    await directory.recordScopeObject({ ...objectOf(t, a), objectId: object } as never);
    await same(a, [1, 1, 2, 1, 1, 0]);
    expect(await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT attribution, scope_id, tenant_id FROM _substrat_cost_days`).toArray()))
      .toEqual([{ attribution: 'scope', scope_id: a, tenant_id: t }]);

    // The reads of one tenant are the object's, not the copy's; the fleet's are the copy's.
    await asFallback(directory, (sql) => sql.exec(`UPDATE _substrat_scope_storage SET bytes = 999 WHERE scope_id = ?`, a));
    expect((await directory.listScopeStorage({ tenantId: t as never, scopeId: a as never })).map((s) => s.bytes)).toEqual([100]);
    expect((await directory.readTenantStorageGauge(t as never, 10)).gauge).toMatchObject({ bytes: 120, sampled: 2 });
    const meter = await directory.meterRows(t);
    expect([meter.storage.map((s) => s.bytes).sort(), meter.storageAttempts.length, meter.storeStorage.length, meter.attachmentStorage.length]).toEqual([[100, 20], 2, 2, 2]);
    expect((await directory.listScopeStorage({})).filter((s) => s.scopeId === a).map((s) => s.bytes)).toEqual([999]);
    await asFallback(directory, (sql) => sql.exec(`UPDATE _substrat_scope_storage SET bytes = 100 WHERE scope_id = ?`, a));

    // A reaped scope is measured no more and keeps its days for the invoice; a removed one keeps no window.
    await directory.archiveScopeFamilyOrRefusal(t, a, ['active'], 'archive');
    await directory.transitionScopeOrRefusal(t, a, ['archived'], 'reaped', 'reap');
    await directory.deleteScopeDirectory(gone, undefined, t);
    expect(await directory.recordScopeStorage([reading(t, a, 300), reading(t, gone, 300)])).toEqual({ recorded: 0 });
    await same(a, [1, 0, 2, 1, 1, 0]);
    await same(gone, [0, 0, 0, 0, 0, 0]);

    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off' });
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
  });

  it('a cut-over tenant’s days past retention are pruned by its own object, and a tenant whose object does not answer loses its own readings alone', async () => {
    const theirs = ulid();
    const { directory, world } = await verified((sql, w) => {
      insertOf(sql, 'scopes', { scope_id: theirs, tenant_id: w.other, status: 'active' });
      for (const [scope_id, tenant_id] of [[w.scope, w.t], [theirs, w.other]] as const) {
        insertOf(sql, '_substrat_scope_storage', { scope_id, tenant_id, day: '2020-01-01', bytes: 1, read_at: LONG_AGO });
      }
    });
    const t = world.t;
    await flip(directory, t, 'on');
    expect(await directory.pruneScopeStorage(10)).toBe(2);
    for (const stub of [tenantObject(t), directory]) expect(await heldOf(stub, world.scope)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(await directory.pruneScopeStorage(10)).toBe(0);

    await runInDurableObject(directory, async (instance) => {
      const cutover = (instance as unknown as { directoryCutover: { tupleWrite: unknown } }).directoryCutover;
      const write = cutover.tupleWrite;
      cutover.tupleWrite = async () => { throw new Error('the object did not answer'); };
      expect(await instance.recordScopeStorage([reading(t, world.scope, 1), reading(world.other, theirs, 5)])).toEqual({ recorded: 1 });
      cutover.tupleWrite = write;
    });
  });
});

describe('directory cut-over, the tenant’s own row and its apps’ bindings (K-68 step 3e)', () => {
  const rowIn = (stub: DurableObjectStub, tenantId: string) =>
    runInDurableObject(stub, (_i, state) =>
      state.storage.sql.exec(`SELECT name, status, deleting_at, serving_held_until, serving_checked_at, serving_notice, background_paused_until, egress_policies FROM tenants WHERE tenant_id = ?`, tenantId).toArray()[0]);
  const bindingsIn = (stub: DurableObjectStub, tenantId: string) =>
    runInDurableObject(stub, (_i, state) =>
      state.storage.sql.exec(`SELECT caller_scope_id, vertical, target_scope_id, invalidated, contracts FROM peer_bindings WHERE tenant_id = ?`, tenantId).toArray());
  const actionsOf = (directory: Directory, tenantId: string, action: string) =>
    runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(`SELECT before, after FROM _substrat_admin_log WHERE tenant_id = ? AND action = ? ORDER BY id`, tenantId, action).toArray()
        .map((r) => [JSON.parse(String(r['before'])), JSON.parse(String(r['after']))]));
  const HELD = '2026-12-31T00:00:00.000Z';

  it('reads the authoritative tenant row for a login even when the shared copy differs', async () => {
    const { directory, world: { t } } = await verified(withLinks);
    await directory.registerIdentityPool(PROVIDER, 'central', null, NOW);
    await flip(directory, t, 'on');
    await asFallback(directory, (sql) => sql.exec(`UPDATE tenants SET name = 'drift' WHERE tenant_id = ?`, t));
    const page = await directory.identityTenantPage(PROVIDER, 'sub-a', null, { actor: ulid(), onBehalfOf: null });
    expect(page.tenants).toEqual([await directory.getTenant(t)]);
    expect(page.tenants[0]?.name).toBe('B');
  });

  it('a verified tenant’s name, status, serving hold and background pause are written and read first in its own object, the registry’s copy follows, and flipping it off returns the row with no difference', async () => {
    const { directory, world } = await verified((sql, w) => sql.exec(`UPDATE tenants SET provisioned_by_tenant = ? WHERE tenant_id = ?`, w.t, w.other));
    const { t, other } = world;
    const on = await flip(directory, t, 'on');
    expect(on.tables).toContain('tenants');
    const same = async (want: Record<string, unknown>) => {
      for (const stub of [tenantObject(t), directory]) expect(await rowIn(stub, t)).toMatchObject(want);
    };

    expect(await directory.setTenantName(t, 'Renamed', entry(t, 'setTenantName') as never)).toBe('B');
    expect(await directory.setTenantName(t, 'Renamed', entry(t, 'setTenantName') as never)).toBe('Renamed');
    expect(await actionsOf(directory, t, 'setTenantName')).toEqual([[{ name: 'B' }, null]]);
    expect(await directory.setTenantStatus(t, 'suspended')).toBe('active');
    await same({ name: 'Renamed', status: 'suspended', deleting_at: null });

    // One hold for every tenant the payer pays for, each where its row is; a repeat writes and audits nothing.
    for (let i = 0; i < 2; i++) {
      // A held team's scopes hold their background work too (#4280): only a change moves a lifecycle revision.
      expect(await directory.setServingHold(other, HELD, entry(other, 'setServingHold') as never))
        .toEqual({ payer: t, tenants: [t, other].sort(), changed: i === 0 ? [t, other].sort() : [] });
    }
    await same({ serving_held_until: HELD });
    expect(await rowIn(directory, other)).toMatchObject({ serving_held_until: HELD });
    expect(await actionsOf(directory, t, 'setServingHold')).toEqual([[{ until: null }, { until: HELD, tenants: 2 }]]);
    // D-88's background pause, the hold's write on its own column.
    for (let i = 0; i < 2; i++) {
      // Only the first changes a tenant's pause, and only a change moves its lifecycle revision.
      expect(await directory.setBackgroundPause(other, HELD, entry(other, 'setBackgroundPause') as never))
        .toEqual({ payer: t, tenants: [t, other].sort(), changed: i === 0 ? [t, other].sort() : [] });
    }
    await same({ background_paused_until: HELD });
    expect(await rowIn(directory, other)).toMatchObject({ background_paused_until: HELD });
    expect(await actionsOf(directory, t, 'setBackgroundPause')).toEqual([[{ until: null }, { until: HELD, tenants: 2 }]]);
    expect(await directory.claimServingCheck(other, NOW, NOW)).toEqual({ payer: t, notice: null, heldUntil: HELD, pausedUntil: HELD });
    expect(await directory.claimServingCheck(other, NOW, '2020-01-01T00:00:00.000Z')).toBeNull();
    expect([await directory.recordServingNotice(t, 'warned'), await directory.recordServingNotice(t, 'warned')]).toEqual([true, false]);
    await same({ serving_checked_at: NOW, serving_notice: 'warned' });

    // D-91: the tenant's own egress policy for an app, its admin row beside it in the object; a repeat writes neither.
    const register = (sql: SqlStorage, slug: string) => sql.exec(`INSERT INTO verticals (slug, name, source, created_at) VALUES (?, ?, 'cli', ?)`, slug, slug, NOW);
    await runInDurableObject(directory, (_i, state) => { for (const slug of ['acme/crm', 'acme/board']) register(state.storage.sql, slug); });
    const policy = { deny: ['api.example.com'] };
    for (const changed of [true, false]) {
      expect(await directory.setEgressPolicy(t, 'acme/crm', policy, entry(t, 'setEgressPolicy') as never)).toEqual({ changed, before: changed ? null : policy });
    }
    await same({ egress_policies: JSON.stringify({ 'acme/crm': policy }) });
    expect(await actionsOf(directory, t, 'setEgressPolicy')).toEqual([[{ policy: null }, { vertical: 'acme/crm', policy }]]);
    await asFallback(directory, (sql) => sql.exec(`UPDATE tenants SET egress_policies = NULL WHERE tenant_id = ?`, t));
    expect(await directory.egressPolicyOf(t, 'acme/crm')).toEqual(policy);
    await asFallback(directory, (sql) => sql.exec(`UPDATE tenants SET egress_policies = ? WHERE tenant_id = ?`, JSON.stringify({ 'acme/crm': policy }), t));

    // Two apps' lists saved at once: neither write loses the other's.
    const board = { allow: ['one.example.com'] };
    await Promise.all([
      directory.setEgressPolicy(t, 'acme/crm', null, entry(t, 'setEgressPolicy') as never),
      directory.setEgressPolicy(t, 'acme/board', board, entry(t, 'setEgressPolicy') as never),
    ]);
    await directory.setEgressPolicy(t, 'acme/crm', policy, entry(t, 'setEgressPolicy') as never);
    await directory.setEgressPolicy(other, 'acme/crm', policy, entry(other, 'setEgressPolicy') as never);
    expect([await directory.egressPolicyOf(t, 'acme/crm'), await directory.egressPolicyOf(t, 'acme/board')]).toEqual([policy, board]);

    // The app deleted: its entry leaves the object's row and a tenant's here, one admin row each, and a new app of that name has none.
    const before = (await actionsOf(directory, t, 'setEgressPolicy')).length;
    await directory.deleteVertical('acme/crm', { ...entry(t, 'deleteVertical'), tenantId: null } as never);
    await same({ egress_policies: JSON.stringify({ 'acme/board': board }) });
    expect(await rowIn(directory, other)).toMatchObject({ egress_policies: null });
    expect((await actionsOf(directory, t, 'setEgressPolicy')).slice(before)).toEqual([[{ policy }, { vertical: 'acme/crm', policy: null }]]);
    expect((await actionsOf(directory, other, 'setEgressPolicy')).at(-1)).toEqual([{ policy }, { vertical: 'acme/crm', policy: null }]);
    await runInDurableObject(directory, (_i, state) => register(state.storage.sql, 'acme/crm'));
    expect(await directory.egressPolicyOf(t, 'acme/crm')).toBeNull();
    // A refused delete takes nothing.
    await directory.setEgressPolicy(t, 'acme/crm', policy, entry(t, 'setEgressPolicy') as never);
    const ran = await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT vertical FROM scopes WHERE scope_id = ?`, world.scope).one()['vertical'] as string);
    await asFallback(directory, (sql) => sql.exec(`UPDATE scopes SET vertical = 'acme/crm' WHERE scope_id = ?`, world.scope));
    await expect(() => directory.deleteVertical('acme/crm')).rejects.toThrow(/still backs/);
    expect(await directory.egressPolicyOf(t, 'acme/crm')).toEqual(policy);
    await asFallback(directory, (sql) => sql.exec(`UPDATE scopes SET vertical = ? WHERE scope_id = ?`, ran, world.scope));
    // A list the object holds and this copy does not yet (its fallback never landed) goes too: the delete brings the copy level first.
    await directory.setEgressPolicy(t, 'acme/crm', null, entry(t, 'setEgressPolicy') as never);
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`INSERT OR IGNORE INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, t, NOW));
    await tenantObject(t).tupleFirst(`tenant:${t}`, 'global', {
      version: on.sinceVersion + 1, tenantId: t, op: { kind: 'tenantRow', op: { kind: 'egress', vertical: 'acme/crm', policy, audit: entry(t, 'setEgressPolicy') } },
    });
    await directory.deleteVertical('acme/crm');
    await same({ egress_policies: JSON.stringify({ 'acme/board': board }) });

    // Read from the object, not the copy.
    await asFallback(directory, (sql) => sql.exec(`UPDATE tenants SET name = 'drift', serving_held_until = NULL, background_paused_until = NULL WHERE tenant_id = ?`, t));
    expect([(await directory.getTenant(t))?.name, await directory.servingHoldOf(t), await directory.backgroundPauseOf(t), await directory.backgroundHoldOf(t)])
      .toEqual(['Renamed', HELD, HELD, HELD]);
    await asFallback(directory, (sql) => sql.exec(`UPDATE tenants SET name = 'Renamed', serving_held_until = ?, background_paused_until = ? WHERE tenant_id = ?`, HELD, HELD, t));

    await directory.settleDirectoryMirror();
    expect(await rowIn(registryStub(env.DIRECTORY_REGISTRY), t)).toMatchObject({ name: 'Renamed', status: 'suspended' });
    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off' });
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
  });

  describe('an app’s deletion where its tenants keep their own rows (D-91)', () => {
    const APP = 'acme/crm';
    const policy = { deny: ['api.example.com'] };
    /** Two tenants, each with its own object and a list for the app. */
    const listed = async () => {
      const { directory, world: { t, other } } = await verified((sql) => {
        sql.exec(`INSERT INTO verticals (slug, name, source, created_at) VALUES (?, ?, 'cli', ?)`, APP, APP, NOW);
        sql.exec(`INSERT INTO _substrat_vertical_owners (slug, since) VALUES (?, ?)`, APP, NOW);
      });
      for (const id of [t, other]) {
        await flip(directory, id, 'on');
        await directory.setEgressPolicy(id, APP, policy, entry(id, 'setEgressPolicy') as never);
      }
      const held = async () => [await directory.egressPolicyOf(t, APP), await directory.egressPolicyOf(other, APP)];
      const removals = async () => Promise.all([t, other].map(async (id) => (await actionsOf(directory, id, 'setEgressPolicy')).filter(([, after]) => after.policy === null).length));
      const app = () => runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT 1 FROM verticals WHERE slug = ?`, APP).toArray().length);
      const remove = () => directory.deleteVertical(APP, { ...entry(t, 'deleteVertical'), tenantId: null } as never);
      return { directory, t, other, held, removals, app, remove };
    };

    it('lets another call in between two tenants, refuses while a list saved there stands, and finishes when asked again', async () => {
      const { directory, t, other, held, app, remove } = await listed();
      const later = { deny: ['later.example.com'] };
      // Sent behind the delete: saves that waited for all of it would find no app to be for.
      const [deleted, ...saved] = await Promise.allSettled([remove(), ...[t, other].map((id) => directory.setEgressPolicy(id, APP, later, entry(id, 'setEgressPolicy') as never))]);
      expect(saved).toMatchObject([{ status: 'fulfilled' }, { status: 'fulfilled' }]);
      expect(deleted).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ message: expect.stringMatching(/not deleted.*try again/) }) });
      expect(await app()).toBe(1);
      await remove();
      expect([await app(), await held()]).toEqual([0, [null, null]]);
    });

    it('is refused naming no tenant while one’s object cannot be reached, and asked again takes only what is left', async () => {
      const { directory, t, other, held, removals, app, remove } = await listed();
      const refused = await runInDurableObject(directory, async (instance) => {
        const cutover = (instance as unknown as { directoryCutover: { scopeWrite: (...a: unknown[]) => Promise<unknown> } }).directoryCutover;
        const write = cutover.scopeWrite;
        let writes = 0;
        cutover.scopeWrite = (...args) => (++writes === 2 ? Promise.reject(new Error(`the object of ${String(args[0])} did not answer`)) : write.apply(cutover, args));
        try {
          return await (instance.deleteVertical(APP, { ...entry(t, 'deleteVertical'), tenantId: null } as never) as Promise<void>).then(() => null, (e: { code: string; message: string }) => ({ code: e.code, message: e.message }));
        } finally {
          cutover.scopeWrite = write;
        }
      });
      expect(refused).toEqual({ code: 'unavailable', message: `app '${APP}' was not deleted: a team's own row is not yet applied here; try again` });
      expect(refused!.message).not.toMatch(new RegExp(`${t}|${other}`));
      expect([await app(), (await held()).filter((p) => p === null).length, (await removals()).sort()]).toEqual([1, 1, [0, 1]]);
      await remove();
      expect([await app(), await held(), await removals()]).toEqual([0, [null, null], [1, 1]]);
    });

    it.each([['another owner', true, NOW], ['the same owner, at the same instant', false, NOW]])('leaves the app of %s that took the name while it ran, and the list for it', async (_, foreign, createdAt) => {
      const { directory, t, other, app } = await listed();
      const outcome = await runInDurableObject(directory, async (instance) => {
        const own = instance as unknown as { deleteVerticalApart?: (...a: unknown[]) => Promise<void> };
        const steps = own.deleteVerticalApart!;
        // Before this delete's first step another one ends, and the name is taken again.
        own.deleteVerticalApart = async (...args) => {
          delete own.deleteVerticalApart;
          await instance.deleteVertical(APP);
          instance.insertVertical(APP, 'Another', 'cli', foreign ? other : null, null, null, 0, createdAt);
          await instance.setEgressPolicy(t, APP, policy, entry(t, 'setEgressPolicy') as never);
          return steps.apply(instance, args);
        };
        return (instance.deleteVertical(APP) as Promise<void>).then(() => 'deleted', (e: { code: string }) => e.code);
      });
      expect([outcome, await app(), await directory.egressPolicyOf(t, APP)]).toEqual(['not_found', 1, policy]);
    });

    it.each([['a tenant still behind', 2, 'still behind its object'], ['a list still kept', 0, 'its object still keeps a list for the app']])('logs what the last step waits for and for whom, and names the tenant only where asked: %s', async (_, planted, reason) => {
      const { directory, t, other } = await listed();
      const behind = Array.from({ length: planted }, () => ulid()).sort();
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        const messages = await runInDurableObject(directory, async (instance, state) => {
          (instance as unknown as { appDeleteTenantsMax: () => number }).appDeleteTenantsMax = () => 1;
          const out: string[] = [];
          for (const nameTenant of [undefined, true]) {
            // Each call settles one of the two, so what it did is put back.
            for (const id of behind) state.storage.sql.exec(`INSERT OR IGNORE INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, id, NOW);
            for (const id of planted === 0 ? [t, other] : []) await instance.setEgressPolicy(id, APP, policy);
            out.push(await (instance.deleteVertical(APP, undefined, undefined, nameTenant) as Promise<void>).then(() => 'deleted', (e: Error) => e.message));
          }
          return out;
        });
        const lines = logged.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith('app delete:'));
        expect(lines).toHaveLength(2);
        const waited = lines.map((line) => line.split(`${reason}: `)[1]);
        for (const id of waited) expect(planted === 0 ? [t, other] : behind).toContain(id);
        expect(messages[0]).toMatch(/not deleted.*try again/);
        for (const id of [t, other, ...behind]) expect(messages[0]).not.toContain(id);
        expect(messages[1]).toContain(`(team ${waited[1]})`);
      } finally {
        logged.mockRestore();
      }
    });

    it('asks a bounded number of objects a call and goes on where it stopped, the name held until no list is left', async () => {
      const { directory, held, removals, app, remove } = await listed();
      // Three tenants behind, then the two lists: five objects, two a call.
      const threeBehind = () => runInDurableObject(directory, (_i, state) => {
        for (let i = 0; i < 3; i++) state.storage.sql.exec(`INSERT INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, ulid(), NOW);
      });
      await threeBehind();
      const bound = await runInDurableObject(directory, (instance) => {
        const own = instance as unknown as { appDeleteTenantsMax: () => number };
        const standing = own.appDeleteTenantsMax();
        own.appDeleteTenantsMax = () => 2;
        return standing;
      });
      expect(bound).toBe(100);
      const left = async () => [
        await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT 1 FROM directory_mirror_cutover_behind`).toArray().length),
        (await held()).filter((p) => p !== null).length,
      ];
      const again = () => directory.insertVertical(APP, 'Another', 'cli', null, null, null, 0, NOW);
      for (const now of [[1, 2], [0, 1]]) {
        await expect(() => remove()).rejects.toThrow(/not deleted.*try again/);
        expect(await left()).toEqual(now);
        await expect(() => again()).rejects.toThrow(/UNIQUE/);
      }
      await remove();
      expect([await app(), await left(), await removals()]).toEqual([0, [0, 0], [1, 1]]);
      await again();
      expect(await held()).toEqual([null, null]);
      // With no list in this copy a tenant still behind may keep one, so it is not deleted either.
      await threeBehind();
      await expect(() => remove()).rejects.toThrow(/not deleted.*try again/);
      expect([await app(), await left()]).toEqual([1, [1, 0]]);
      await remove();
      expect(await app()).toBe(0);
    });
  });

  it('a verified tenant’s peer bindings are judged on its scopes, written first in its own object, and invalidated with the scope they name', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    expect((await flip(directory, t, 'on')).tables).toContain('peer_bindings');
    const [caller, target, gone] = [ulid(), ulid(), ulid()];
    for (const [id, slug, vertical] of [[caller, 'caller', 'meridian'], [target, 'target', 'todo'], [gone, 'gone', 'todo']] as const) {
      await directory.provisionScope(t, id, { ...scopeRecord(slug), kind: 'app', vertical }, NOW);
      await directory.transitionScopeOrRefusal(t, id, ['provisioning'], 'active', 'activate');
    }
    const binding = (target_scope_id: string, invalidated: number, contracts: string | null = null) =>
      ({ caller_scope_id: caller, vertical: 'todo', target_scope_id, invalidated, contracts });
    const same = async (rows: unknown[]) => {
      for (const stub of [tenantObject(t), directory]) expect(await bindingsIn(stub, t)).toEqual(rows);
    };

    expect(await directory.setPeerBinding(t, caller, 'todo', caller)).toMatchObject({ ok: false, code: 'not_found' });
    expect(await directory.setPeerBinding(t, caller, 'todo', gone, '["a"]')).toEqual({ ok: true, changed: true, previous: null });
    await same([binding(gone, 0, '["a"]')]);
    expect(await directory.setPeerBinding(t, caller, 'todo', target, null, true)).toMatchObject({ ok: false, code: 'conflict' });
    expect(await directory.peerBinding(t, caller, 'todo')).toMatchObject({ target_scope_id: gone, invalidated: 0 });

    await directory.archiveScopeFamilyOrRefusal(t, gone, ['active'], 'archive');
    await same([binding(gone, 1, '["a"]')]);
    expect(await directory.setPeerBinding(t, caller, 'todo', target)).toEqual({ ok: true, changed: true, previous: gone });
    await same([binding(target, 0, '["a"]')]);
    // D-89 (row 14 step 3-3): the object lists the binding; the caller's running use, which the
    // directory alone holds, says whether personal data reaches it.
    await asFallback(directory, (sql) => {
      insertOf(sql, 'vertical_versions', {
        id: 'pv', vertical_slug: 'meridian', manifest_json: JSON.stringify({ registry: { uses: [{ contract: 'a', as: 'app', personalData: true }] } }),
      });
      sql.exec(`UPDATE scopes SET vertical_version_id = 'pv' WHERE scope_id = ?`, caller);
    });
    expect(await directory.contractBindingsTo(t, target)).toMatchObject([{ callerScopeId: caller, contracts: ['a'], personal: ['a'] }]);
    expect(await directory.setPeerBinding(t, caller, 'todo', null)).toMatchObject({ ok: true, changed: true });
    await same([]);
  });

  // #4401: the archive's refusal and a bind are serialised, wherever the bindings are held.
  it.each([
    { bindings: 'in its own object', tables: CUTOVER_TABLES },
    // A tenant flipped before the bindings' family: its scopes are its object's, its bindings the directory's.
    { bindings: 'in the directory', tables: CUTOVER_TABLES.filter((tbl) => tbl !== 'peer_bindings' && tbl !== 'tenants') },
  ])('an archive refuses a binding its guard did not read, and a bind waits for it, with the bindings $bindings', async ({ tables }) => {
    const { directory, world } = await verified();
    const t = world.t;
    await flip(directory, t, 'on');
    await runInDurableObject(directory, (_i, state) =>
      void state.storage.sql.exec(`UPDATE directory_mirror_cutover SET tables = ? WHERE tenant_id = ?`, `|${tables.join('|')}|`, t));
    expect(((await directory.directoryCutoverStatus({ tenantId: t })) as unknown as { tenants: { tables: string[] }[] }).tenants[0]?.tables).toEqual(tables);
    const [caller, target] = [ulid(), ulid()];
    for (const [id, slug, vertical] of [[caller, 'caller', 'meridian'], [target, 'target', 'todo']] as const) {
      await directory.provisionScope(t, id, { ...scopeRecord(slug), kind: 'app', vertical }, NOW);
      await directory.transitionScopeOrRefusal(t, id, ['provisioning'], 'active', 'activate');
    }
    await directory.setPeerBinding(t, caller, 'todo', target, '["a"]');
    expect(await directory.archiveScopeFamilyOrRefusal(t, target, ['active'], 'archive', []))
      .toMatchObject({ ok: false, code: 'conflict', message: expect.stringContaining(`install_bound: ${caller}`) });
    expect((await directory.getScopeRecord(t, target))?.status).toBe('active');

    // A bind made while the tenant's object is being asked: it is judged after the archive, not beside it.
    await runInDurableObject(directory, async (instance) => {
      const cutover = (instance as unknown as { directoryCutover: { scopeWrite: (...a: unknown[]) => Promise<unknown> } }).directoryCutover;
      const write = cutover.scopeWrite;
      let late: unknown;
      cutover.scopeWrite = (...args) => {
        late = instance.setPeerBinding(t, caller, 'todo', target, '["a","b"]');
        return write.apply(cutover, args);
      };
      const judged = [{ targetScopeId: target, callerScopeId: caller, contract: 'a' }];
      expect(await instance.archiveScopeFamilyOrRefusal(t, target, ['active'], 'archive', judged)).toMatchObject({ ok: true });
      cutover.scopeWrite = write;
      expect(await late).toMatchObject({ ok: false, code: 'not_found' });
    });
    expect(await directory.peerBinding(t, caller, 'todo')).toMatchObject({ target_scope_id: target, invalidated: 1, contracts: '["a"]' });
  });

  it('a cut-over tenant is handed back to the directory before it is reaped, and one not handed back yet is refused', async () => {
    // Its connection's sealed secret and key beside the connector state the world seeds: the reap revokes it in both stores.
    const { directory, world } = await verified((sql, w) => {
      insertOf(sql, '_substrat_connection_secrets', { connection_id: w.connection, key_id: 'k', ciphertext: 'sealed', updated_at: NOW });
      insertOf(sql, '_substrat_connection_keys', { connection_id: w.connection, key_id: 'kk', public_key: 'p', wrapped_key_id: 'w', wrapped_private: 'x', created_at: NOW });
    });
    const t = world.t;
    const connectionIn = (stub: DurableObjectStub) =>
      runInDurableObject(stub, (_i, state) => {
        const sql = state.storage.sql;
        const row = sql.exec('SELECT status, revoked_at FROM _substrat_connections WHERE id = ?', world.connection).toArray()[0] as { status: string; revoked_at: string | null };
        const held = ['_substrat_connection_secrets', '_substrat_connection_keys', '_substrat_connector_state']
          .map((table) => (sql.exec(`SELECT COUNT(*) AS n FROM ${table} WHERE connection_id = ?`, world.connection).one() as { n: number }).n);
        return { status: row.status, revoked: row.revoked_at !== null, held };
      });
    for (const stub of [directory, tenantObject(t)]) expect(await connectionIn(stub)).toMatchObject({ revoked: false, held: [1, 1, 1] });
    await flip(directory, t, 'on');
    // Only an active tenant is flipped on; its deletion is then written first in its own object.
    await directory.setTenantStatus(t, 'deleting', entry(t, 'setTenantStatus') as never);
    expect(await rowIn(tenantObject(t), t)).toMatchObject({ status: 'deleting' });
    await runInDurableObject(directory, async (instance) => {
      const cutover = (instance as unknown as { directoryCutover: { cutOver: unknown } }).directoryCutover;
      const flipOff = cutover.cutOver;
      cutover.cutOver = async () => ({ state: 'draining' });
      await expect((async () => instance.reapTenant(t))()).rejects.toThrow(/still being handed back/);
      cutover.cutOver = flipOff;
    });
    expect(await rolesIn(directory, t)).toHaveLength(1);
    const reap = entry(t, 'reapTenant');
    expect(await directory.reapTenant(t, reap as never)).toBe('deleting');
    await directory.settleDirectoryMirror();
    for (const stub of [directory, tenantObject(t)]) {
      expect(await rolesIn(stub, t)).toEqual([]);
      expect(await rowIn(stub, t)).toMatchObject({ status: 'reaped', deleting_at: null });
      expect(await connectionIn(stub)).toEqual({ status: 'revoked', revoked: true, held: [0, 0, 0] });
    }
    const audited = await runInDurableObject(directory, (_i, state) => state.storage.sql.exec('SELECT "after" FROM _substrat_admin_log WHERE id = ?', reap.id).one() as { after: string });
    expect(JSON.parse(audited.after)).toEqual({ connectionsRevoked: [world.connection] });
    expect(await directory.directoryCutoverStatus({ tenantId: t })).toMatchObject({ tenants: [{ state: 'off' }] });
  });
});

describe('directory cut-over, K-82’s rollback copy and the support grants (K-68 step 3e)', () => {
  const copiesIn = (stub: DurableObjectStub, tenantId: string) =>
    runInDurableObject(stub, (_i, state) =>
      state.storage.sql.exec(`SELECT scope_id, principal, position FROM _substrat_membership_copies WHERE tenant_id = ? ORDER BY scope_id, principal`, tenantId).toArray());
  const grantsIn = (stub: DurableObjectStub, tenantId: string) =>
    runInDurableObject(stub, (_i, state) =>
      state.storage.sql.exec(`SELECT id, vertical, grantee_tenant_id, expires_at, revoked_at, revoked_by FROM _substrat_support_grants WHERE tenant_id = ? ORDER BY id`, tenantId).toArray());
  const OLD_GRANT = ulid();
  const [P_A, P_B] = [ulid(), ulid()];
  const FAR = '2099-01-01T00:00:00.000Z';
  /** The tenant's app installed, its developer the other tenant, and one copy and one grant from before the flip. */
  const withApp = (sql: SqlStorage, w: World): void => {
    sql.exec(`UPDATE scopes SET vertical = 'todo', status = 'active' WHERE scope_id = ?`, w.scope);
    insertOf(sql, 'verticals', { slug: 'todo', owner_tenant: w.other });
    insertOf(sql, '_substrat_membership_copies', { tenant_id: w.t, scope_id: w.scope, principal: P_A, position: '01A' });
    insertOf(sql, '_substrat_support_grants', {
      id: OLD_GRANT, tenant_id: w.t, vertical: 'todo', grantee_tenant_id: w.other, reads_from: NOW, expires_at: FAR,
      reason: 'before', granted_by: 'staff:test', granted_at: NOW, revoked_at: null, revoked_by: null,
    });
  };

  it('a verified tenant’s copy positions move with its tuples: written in one unit in its object, refused when stale, and handed back whole', async () => {
    const { directory, world } = await verified(withApp);
    const { t, scope } = world;
    // The rows from before the flip reached the object by the backfill, and the comparison read them.
    expect(await copiesIn(tenantObject(t), t)).toEqual([{ scope_id: scope, principal: P_A, position: '01A' }]);
    expect((await flip(directory, t, 'on')).tables).toEqual(expect.arrayContaining(['_substrat_membership_copies', '_substrat_support_grants']));
    const copy = (principal: string, roles: string[], position: string) =>
      directory.copyScopeMembership({ tenantId: t, scopeId: scope, principal, roles, position } as never, entry(t, 'copyScopeMembership') as never);

    expect(await copy(P_A, ['viewer'], '01B')).toEqual({ applied: true, granted: ['viewer'], revoked: [] });
    expect(await copy(P_A, [], '01A')).toEqual({ applied: false, heldAt: '01B' });
    expect(await copy(P_B, ['viewer'], '01C')).toEqual({ applied: true, granted: ['viewer'], revoked: [] });
    expect(await copy(P_B, ['nope'], '01D')).toEqual({ applied: false, unknownRole: 'nope' });
    const positions = [
      ...[
        { scope_id: scope, principal: P_A, position: '01B' },
        { scope_id: scope, principal: P_B, position: '01C' },
      ].sort((a, b) => a.principal.localeCompare(b.principal)),
    ];
    // The fallback: the directory holds the same positions and the tuples they set.
    for (const stub of [tenantObject(t), directory]) expect(await copiesIn(stub, t)).toEqual(positions);
    expect(await tuplesIn(directory, t)).toEqual(await tuplesIn(tenantObject(t), t));
    // Any other directory path that would write the positions first is refused.
    await expect(runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`DELETE FROM _substrat_membership_copies WHERE tenant_id = ?`, t)))
      .rejects.toThrow(/directory cut-over/);
    // The position judged is the object's, not the copy's: one planted back in the copy is not what decides.
    await asFallback(directory, (sql) => sql.exec(`UPDATE _substrat_membership_copies SET position = '01A' WHERE tenant_id = ? AND principal = ?`, t, P_A));
    expect(await copy(P_A, [], '01B')).toEqual({ applied: false, heldAt: '01B' });
    await asFallback(directory, (sql) => sql.exec(`UPDATE _substrat_membership_copies SET position = '01B' WHERE tenant_id = ? AND principal = ?`, t, P_A));

    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off' });
    // Back in the directory, nothing lost: every position the object wrote decides here.
    expect(await copiesIn(directory, t)).toEqual(positions);
    expect(await copy(P_A, [], '01B')).toEqual({ applied: false, heldAt: '01B' });
    expect(await copy(P_A, [], '01E')).toEqual({ applied: true, granted: [], revoked: ['viewer'] });
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
  });

  it('a verified tenant’s support grants are given, revoked, listed and read under in its own object, the app’s developer read here, and handed back whole', async () => {
    const { directory, world } = await verified(withApp);
    const { t, other } = world;
    await flip(directory, t, 'on');
    const at = new Date().toISOString();
    const until = new Date(Date.now() + 86_400_000).toISOString();
    const give = (vertical: string) =>
      directory.giveSupportGrant(t as never, { vertical, readsFrom: at, expiresAt: until, reason: 'a bug' } as never, 'staff:test', at, entry(t, 'giveSupportGrant') as never);

    const given = await give('todo');
    expect(given).toMatchObject({ tenantId: t, vertical: 'todo', granteeTenantId: other, revokedAt: null });
    // Refusals keep their codes across the hop: one judged here (the window), one judged in the object (no such app).
    await expect(() =>
      directory.giveSupportGrant(t as never, { vertical: 'todo', readsFrom: at, expiresAt: at, reason: 'x' } as never, 'staff:test', at, entry(t, 'giveSupportGrant') as never),
    ).rejects.toThrow(/validation_failed/);
    await expect(() => give('meridian')).rejects.toThrow(/not_found/);

    const trace = { tenantId: t, grantId: given.id, granteeTenantId: other, traceId: 'a'.repeat(32), at };
    expect(await directory.openSupportRead(trace as never, at, entry(t, 'readUnderSupportGrant') as never)).toMatchObject({ ok: true, grant: { id: given.id } });
    expect(await directory.openSupportRead({ ...trace, granteeTenantId: t } as never, at, entry(t, 'readUnderSupportGrant') as never))
      .toEqual({ ok: false, refusal: 'unknown' });
    // The developer is the registry's: an app that changed hands refuses the read, as in the directory.
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`UPDATE verticals SET owner_tenant = ? WHERE slug = 'todo'`, t));
    expect(await directory.openSupportRead(trace as never, at, entry(t, 'readUnderSupportGrant') as never)).toEqual({ ok: false, refusal: 'not-the-developer' });
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`UPDATE verticals SET owner_tenant = ? WHERE slug = 'todo'`, other));

    expect(await directory.revokeSupportGrant(t as never, OLD_GRANT, 'staff:test', at, entry(t, 'revokeSupportGrant') as never)).toMatchObject({ revokedAt: at });
    expect(await directory.revokeSupportGrant(t as never, ulid(), 'staff:test', at, entry(t, 'revokeSupportGrant') as never)).toBeUndefined();
    // Read from the object, not the copy.
    await asFallback(directory, (sql) => sql.exec(`UPDATE _substrat_support_grants SET revoked_at = NULL WHERE id = ?`, OLD_GRANT));
    expect((await directory.listSupportGrants(t as never, at, undefined)).map((g) => g.id)).toEqual([given.id]);
    await asFallback(directory, (sql) => sql.exec(`UPDATE _substrat_support_grants SET revoked_at = ? WHERE id = ?`, at, OLD_GRANT));

    const rows = await grantsIn(tenantObject(t), t);
    expect(rows).toHaveLength(2);
    expect(await grantsIn(directory, t)).toEqual(rows);
    const actions = await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(`SELECT action FROM _substrat_admin_log WHERE tenant_id = ? AND action LIKE '%Support%' ORDER BY id`, t).toArray().map((r) => r['action']));
    expect(actions).toEqual(['giveSupportGrant', 'readUnderSupportGrant', 'revokeSupportGrant']);

    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off' });
    expect(await grantsIn(directory, t)).toEqual(rows);
    expect((await directory.listSupportGrants(t as never, at, undefined)).map((g) => g.id)).toEqual([given.id]);
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
  });

  it('with the registry deciding removals (B2), a reap of a cut-over tenant is judged on its object’s row, so one un-deleted there is not removed in the registry', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    expect((await flip(directory, t, 'on')).tables).toContain('tenants');
    await directory.setTenantStatus(t, 'deleting', entry(t, 'setTenantStatus') as never);
    await runInDurableObject(directory, (instance) => {
      const holder = instance as unknown as { env: object };
      holder.env = { ...holder.env, DIRECTORY_TENANT_CLAIMS: 'registry' };
    });
    expect(await directory.setTenantStatus(t, 'active')).toBe('deleting');
    // The copy's row lags the object's (its fallback has not landed): it still says deleting.
    await asFallback(directory, (sql) => sql.exec(`UPDATE tenants SET status = 'deleting', deleting_at = ? WHERE tenant_id = ?`, NOW, t));
    await expect(() => directory.reapTenant(t)).rejects.toThrow(/not deleting/);
    // The id is not removed in the registry (the dual-write's own claim of it may stand), so the tenant is not stuck.
    expect((await registryStub(env.DIRECTORY_REGISTRY).readClaim('tenant-id', t))?.state).not.toBe('tombstone');
    expect(await directory.setTenantStatus(t, 'suspended')).toBe('active');
  });
});

describe('directory cut-over, the daily meter readings (K-68 step 3e)', () => {
  const OLD = '2020-01-15T12:00:00.000Z';
  const daysIn = (stub: DurableObjectStub, table: string, tenantId: string) =>
    runInDurableObject(stub, (_i, state) =>
      state.storage.sql.exec(`SELECT day, tenant_id, read_at, status, billable, scopes FROM ${table} WHERE tenant_id = ? ORDER BY day`, tenantId).toArray());
  /** An old reading of each kind for the tenant, and one of the pass's for the other tenant: both past a month's retention. */
  const withOldDays = (sql: SqlStorage, w: World): void => {
    const read = doRedactionSql(sql);
    recordPassMeterDayRow(read, { tenantId: w.t as never, at: OLD });
    recordWokenMeterDayRows(read, { tenantId: w.t as never, at: OLD });
    recordPassMeterDayRow(read, { tenantId: w.other as never, at: OLD });
  };

  /** One platform sweep's meter-snapshot phase over the directory, on a host with nothing else to do. */
  const sweepOf = (directory: Pick<Directory, 'listMeterDayTakes' | 'recordMeterDay'>) =>
    runPlatformSweep({
      admin: {
        listScopes: async () => [],
        listConnections: async () => [],
        listMeterDayTakes: async (_actor: unknown, filter: object) => directory.listMeterDayTakes(filter),
        recordMeterDay: async (_actor: unknown, input: { at: string }) => directory.recordMeterDay(input),
      },
      drainDue: async () => ({ attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 }),
    } as unknown as ScopeHost, { actor: 'staff:test' as never, fetch: async () => new Response(), sweepers: {}, drainRetries: false, meterSnapshot: {} });
  /** The next call for a reading to a tenant's object fails, and only that one. */
  const objectFailsOnce = (directory: Directory) =>
    runInDurableObject(directory, (instance) => {
      const target = instance as unknown as { meterDayFirst?: (...args: unknown[]) => Promise<unknown> };
      target.meterDayFirst = async () => {
        delete target.meterDayFirst;
        throw new Error('the object is away');
      };
    });

  // About 7 s locally, like the other families' round trips in this file: a backfill, two comparisons and two flips
  // are what a family is held to. The timeout is over 3x that.
  it('a verified tenant’s readings are taken, listed and pruned in its own object, the pass taking the rest here, and handed back whole', async () => {
    const { directory, world } = await verified(withOldDays);
    const { t, other } = world;
    // The rows from before the flip reached the object by the backfill.
    expect(await daysIn(tenantObject(t), '_substrat_meter_days', t)).toHaveLength(1);
    expect((await flip(directory, t, 'on')).tables).toEqual(expect.arrayContaining(['_substrat_meter_days', '_substrat_meter_days_woken']));

    const at = new Date().toISOString();
    const today = at.slice(0, 10);
    // The pass takes the day here for the other tenant, and asks the cut-over tenant's object for its row.
    expect(await directory.recordMeterDay({ at })).toEqual({ day: today, taken: true, tenants: 2 });
    const objectDays = await daysIn(tenantObject(t), '_substrat_meter_days', t);
    expect(objectDays.map((r) => r['day'])).toEqual(['2020-01-15', today]);
    expect((await daysIn(directory, '_substrat_meter_days', other)).map((r) => r['day'])).toEqual(['2020-01-15', today]);
    // Another pass of the day writes nothing anywhere: the object holds its row.
    await directory.settleDirectoryMirror();
    expect(await directory.recordMeterDay({ at })).toEqual({ day: today, taken: false, tenants: 0 });

    // The first wake's reading is the object's, and the first of the day stands.
    expect(await directory.recordWokenMeterDay({ tenantId: t as never, at })).toEqual({ day: today, recorded: true });
    expect(await directory.recordWokenMeterDay({ tenantId: t as never, at })).toEqual({ day: today, recorded: false });
    // Any other directory path that would write a reading first is refused.
    await expect(runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`DELETE FROM _substrat_meter_days WHERE tenant_id = ?`, t)))
      .rejects.toThrow(/directory cut-over/);
    // One tenant's list is read from the object, not the copy.
    await directory.settleDirectoryMirror();
    await asFallback(directory, (sql) => sql.exec(`UPDATE _substrat_meter_days SET billable = 1 - billable WHERE tenant_id = ? AND day = ?`, t, today));
    expect((await directory.listMeterDays({ tenantId: t as never, since: today })).map((d) => d.billable)).toEqual([objectDays[1]!['billable'] === 1]);
    await asFallback(directory, (sql) => sql.exec(`UPDATE _substrat_meter_days SET billable = 1 - billable WHERE tenant_id = ? AND day = ?`, t, today));

    // The retention prunes the other tenant's here and asks the object for the cut-over tenant's, which the copy shows expired.
    expect(await directory.pruneMeterDays(100, 1)).toBe(2);
    await directory.settleDirectoryMirror();
    for (const stub of [tenantObject(t), directory]) {
      expect((await daysIn(stub, '_substrat_meter_days', t)).map((r) => r['day'])).toEqual([today]);
      expect((await daysIn(stub, '_substrat_meter_days_woken', t)).map((r) => r['day'])).toEqual([today]);
    }
    expect((await daysIn(directory, '_substrat_meter_days', other)).map((r) => r['day'])).toEqual([today]);

    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
    expect(await flip(directory, t, 'off')).toMatchObject({ state: 'off' });
    // Back in the directory, nothing lost: the readings the object took stand here.
    expect(await daysIn(directory, '_substrat_meter_days', t)).toEqual(await daysIn(tenantObject(t), '_substrat_meter_days', t));
    expect(await directory.recordWokenMeterDay({ tenantId: t as never, at })).toEqual({ day: today, recorded: false });
    await compareAgain(directory);
    expect(await verdictOf(directory, t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });
  }, 30_000);

  it('a tenant whose object did not answer the pass that took the day has its row recorded by the next pass', async () => {
    const { directory, world } = await verified();
    const t = world.t;
    await flip(directory, t, 'on');
    await objectFailsOnce(directory);

    const first = await sweepOf(directory);
    expect(first.meterSnapshot).toMatchObject({ taken: true, tenants: 1, failed: 0 });
    expect(await daysIn(tenantObject(t), '_substrat_meter_days', t)).toEqual([]);
    const second = await sweepOf(directory);
    expect(second.meterSnapshot).toMatchObject({ day: first.meterSnapshot!.day, taken: false, tenants: 1, failed: 0 });
    expect((await daysIn(tenantObject(t), '_substrat_meter_days', t)).map((r) => r['day'])).toEqual([first.meterSnapshot!.day]);
  }, 30_000);

  it.each(['on', 'off'] as const)('a tenant flipped off while its row of the day is outstanding has it recorded in the directory, the switch then %s', async (after) => {
    const { directory, world } = await verified();
    const t = world.t;
    await flip(directory, t, 'on');
    await objectFailsOnce(directory);
    const first = await sweepOf(directory);
    expect(first.meterSnapshot).toMatchObject({ taken: true, tenants: 1 });
    await flip(directory, t, 'off');
    expect(await daysIn(directory, '_substrat_meter_days', t)).toEqual([]);
    const second = after === 'on' ? await sweepOf(directory) : await runInDurableObject(directory, async (instance, state) => {
      const held = (instance as unknown as { env: object }).env;
      const restarted = new ControlPlaneDO(state, { ...held, DIRECTORY_CUTOVER: 'off' } as never);
      expect((restarted as unknown as { directoryCutover: unknown }).directoryCutover).toBeNull();
      return sweepOf(restarted as never);
    });
    expect(second.meterSnapshot).toMatchObject({ day: first.meterSnapshot!.day, taken: false, tenants: 1, failed: 0 });
    expect((await daysIn(directory, '_substrat_meter_days', t)).map((r) => r['day'])).toEqual([first.meterSnapshot!.day]);
  }, 30_000);
});

describe('a tenant reap revokes its connections a bounded number a unit', () => {
  it('a team with more live connections than one unit revokes is reaped over two calls, each audited', async () => {
    const directory = directoryOf();
    const t = ulid();
    // Planted in one batch: a page of the reap's size is not filled through the API.
    const ids = await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      insertOf(sql, 'tenants', { tenant_id: t, slug: `r-${t.toLowerCase()}`, name: 'R', status: 'deleting', created_at: NOW });
      const planted = Array.from({ length: REAP_CONNECTIONS_PER_UNIT + 1 }, () => `conn-${ulid()}`).sort();
      planted.forEach((id, i) => {
        insertOf(sql, '_substrat_connections', { id, tenant_id: t, provider: `p${i}` });
        insertOf(sql, '_substrat_connection_secrets', { connection_id: id, key_id: 'k', ciphertext: 'sealed', updated_at: NOW });
      });
      return planted;
    });
    const live = () => runInDurableObject(directory, (_i, state) =>
      (state.storage.sql.exec('SELECT COUNT(*) AS n FROM _substrat_connections WHERE tenant_id = ? AND revoked_at IS NULL', t).one() as { n: number }).n);
    const first = entry(t, 'reapTenant');
    await expect(() => directory.reapTenant(t, first as never)).rejects.toThrow(/more remain: reap it again/);
    expect(await live()).toBe(1);
    const second = entry(t, 'reapTenant');
    expect(await directory.reapTenant(t, second as never)).toBe('deleting');
    expect(await live()).toBe(0);
    const rows = await runInDurableObject(directory, (_i, state) => ({
      secrets: (state.storage.sql.exec('SELECT COUNT(*) AS n FROM _substrat_connection_secrets').one() as { n: number }).n,
      after: [first.id, second.id].map((id) => JSON.parse((state.storage.sql.exec('SELECT "after" FROM _substrat_admin_log WHERE id = ?', id).one() as { after: string }).after) as {
        status?: string; connectionsRevoked: string[];
      }),
    }));
    expect(rows.secrets).toBe(0);
    expect(rows.after.map((a) => [a.status, a.connectionsRevoked.length])).toEqual([['deleting', REAP_CONNECTIONS_PER_UNIT], [undefined, 1]]);
    expect(rows.after.flatMap((a) => a.connectionsRevoked).sort()).toEqual(ids);
  });
});
