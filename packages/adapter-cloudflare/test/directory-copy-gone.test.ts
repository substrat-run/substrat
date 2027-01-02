import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { CUTOVER_TABLES } from '../src/directory-cutover.js';
import { tenantDirectoryStub } from '../src/directory-objects.js';
import { mirrorOwnerRowsSql } from '../src/directory-mirror.js';
import { computeRouteReadModelEntry, RouteReadModelPublisher, type RouteKvWriter, type RouteSourceRead } from '../src/route-read-model-publisher.js';
import { routeKvKey } from '../src/route-read-model.js';
import { insertOf, NOW, seed } from './directory-split-fixture.js';

/**
 * K-68 step 3f: once a tenant is cut over with every family, nothing it asks of the directory needs the
 * directory's copy of its rows, so the owner can drop that copy. The copy is deleted here the way the drop
 * will delete it, and every one-tenant read answers as it did, and every one-tenant write lands in the
 * tenant's object. What still reads the copy across tenants (the fleet lists, a route by hostname) is
 * not asked here: that moves to the registry before any copy is dropped.
 */
const directoryOf = () => env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(`copy-gone-${ulid()}`));
type Directory = ReturnType<typeof directoryOf>;

/** Backfilled, compared, and the dual-write drained, so the tenant may be cut over. */
async function verified(directory: Directory): Promise<void> {
  for (let i = 0; i < 50 && (await directory.settleDirectoryBackfill())?.length !== 0; i++) await new Promise((r) => setTimeout(r, 10));
  for (let i = 0; i < 50; i++) {
    await directory.settleDirectoryVerify();
    const status = await directory.directoryVerifyStatus();
    if (status.enabled && status.phase === 'done') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  await directory.settleDirectoryMirror();
}

const auditOf = (tenantId: string, action: string) => ({
  id: ulid(), actor: 'staff:test', action, tenantId, scopeId: null, vertical: null, before: null, after: null, at: NOW,
});

/**
 * The seeded tenant, backfilled, compared and cut over with every family, and the drop of its copy: every row
 * of the tenant in every cut-over table, as the owner's step deletes them.
 */
async function cutOver<W extends { t: string; scope: string }>(build: (directory: Directory) => Promise<W>) {
  const directory = directoryOf();
  const w = await build(directory);
  await verified(directory);
  const flipped = await directory.cutOverTenantDirectory(w.t, 'on', 'staff:test');
  if ('refused' in flipped) throw new Error(flipped.refused);
  expect(flipped.row.tables).toEqual([...CUTOVER_TABLES]);

  // The drop: every row of the tenant in every cut-over table, as the owner's step deletes them. A row
  // owned through its connection or its scope is found through that parent's row, so the parents go last,
  // and each table is held to losing exactly the rows it owned before anything was deleted. Until 3f's
  // window ends, a write's fallback lands its row back here, so every check drops the copy again
  // first: each runs with nothing of the tenant in the directory. Answers what is left of its tenant and scope rows.
  const PARENTS = ['_substrat_connections', 'scopes'];
  const tables = [...CUTOVER_TABLES.filter((t) => !PARENTS.includes(t)), ...PARENTS.filter((t) => CUTOVER_TABLES.includes(t))];
  const dropCopy = async (first = false) => {
    await directory.settleDirectoryCutover();
    return runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      const count = (table: string, where = '1', binds: string[] = []) =>
        Number(sql.exec(`SELECT COUNT(*) AS n FROM "${table}" AS t WHERE ${where}`, ...binds).one()['n']);
      const plan = tables.flatMap((table) => {
        const owned = mirrorOwnerRowsSql(table, 't', 'tenant');
        if (!owned) return [];
        const binds = Array<string>(owned.binds).fill(w.t);
        return [{ table, where: owned.sql, binds, total: count(table), owned: count(table, owned.sql, binds) }];
      });
      if (first) {
        // The seeded rows owned through a parent: a connection's state, a scope's receipt and its revision.
        const ownedOf = (table: string) => plan.find((p) => p.table === table)?.owned;
        expect([ownedOf('_substrat_connector_state'), ownedOf('scope_lifecycle_receipts'), ownedOf('lifecycle_revisions')]).toEqual([1, 1, 2]);
      }
      sql.exec(`INSERT INTO directory_mirror_cutover_applying (id) VALUES (1)`);
      for (const p of plan) sql.exec(`DELETE FROM "${p.table}" AS t WHERE ${p.where}`, ...p.binds);
      sql.exec(`DELETE FROM directory_mirror_cutover_applying`);
      expect(Object.fromEntries(plan.map((p) => [p.table, count(p.table)]))).toEqual(Object.fromEntries(plan.map((p) => [p.table, p.total - p.owned])));
      return { tenant: count('tenants', 'tenant_id = ?', [w.t]), scope: count('scopes', 'scope_id = ?', [w.scope]) };
    });
  };
  return { directory, w, dropCopy };
}

/** The seeded world: rows from before the mirror, every family's, backfilled. */
const seeded = (directory: Directory) => runInDurableObject(directory, (_i, state) => {
  const sql = state.storage.sql;
  const w = seed(sql);
  insertOf(sql, '_substrat_roles', { tenant_id: w.t, role_key: 'viewer', permissions: '["x:read"]', source: 'vertical', holder: 'person' });
  insertOf(sql, '_substrat_entitlements', { tenant_id: w.t, entitlement_key: 'basic' });
  sql.exec(`DELETE FROM directory_mirror_outbox`);
  return w;
});

const scopeRecord = (slug: string, kind: string, vertical: string) =>
  ({ slug, kind, name: slug, vertical, storageShape: 'sqlite', jurisdiction: null, forkedFrom: null, forkedAt: null, expiresAt: null }) as never;

/** A scope provisioned and activated through the directory's own doors. */
async function activeScope(directory: Directory, tenantId: string, scopeId: string, slug: string, vertical = 'meridian'): Promise<void> {
  expect(await directory.provisionScope(tenantId, scopeId, scopeRecord(slug, 'app', vertical), new Date().toISOString())).toBe(true);
  expect(await directory.transitionScopeOrRefusal(tenantId, scopeId, ['provisioning'], 'active' as never, 'activate')).toMatchObject({ ok: true });
}

describe('directory cut-over, the copy dropped (K-68 step 3f)', () => {
  it('a tenant cut over with every family reads and writes the same once the directory’s copy of it is gone', async () => {
    const { directory, w, dropCopy } = await cutOver(seeded);
    const sweep = (kind: string, outcome: string, tenantId: string | null) => ({
      id: ulid(), kind, unit: w.connection, outcome, tenant_id: tenantId, scope_id: null, vertical: 'meridian', version: null, operation: 'sweep.connector:scrive',
      connection_id: w.connection, error: null, elapsed_ms: null, request_id: null, event_type: null, observed_at: null, platform_requests: null, at: new Date().toISOString(),
    });
    await directory.recordSweepRun(sweep('connector', 'failed', w.t) as never);
    await directory.recordSweepRun(sweep('connector-attempt', 'started', null) as never);

    const reads = () => Promise.all([
      directory.getTenant(w.t),
      directory.getScopeRecord(w.t, w.scope),
      directory.listScopes({ tenantId: w.t } as never),
      directory.childScopeIds(w.t, w.scope, ['active']),
      directory.listHostnames({ tenantId: w.t } as never),
      directory.listConnections({ tenantId: w.t } as never),
      directory.readConnection(w.connection, w.t),
      directory.listConnectionGrants(w.t),
      directory.listRoles({ tenantId: w.t, limit: 50 } as never),
      directory.listEntitlements(w.t),
      directory.tenantHoldsEntitlement(w.t, 'basic'),
      directory.listOrgs(w.t),
      directory.dumpTenantTuples(w.t),
      directory.dumpTenantIdentities(w.t),
      directory.lifecycleTargets({ tenantId: w.t } as never),
      directory.meterRows(w.t),
      directory.listOpsFailures({ tenantId: w.t, limit: 50 } as never),
      directory.listSweepRuns({ tenantId: w.t, limit: 50 } as never),
      directory.listConnectorSweepStreaks({ connections: [{ id: w.connection, tenantId: w.t }], succeededSince: new Date().toISOString() }),
      directory.listScopeScriptCopies({ tenantId: w.t }),
      directory.listSystemSwitches({ tenantId: w.t } as never),
      directory.readTenantStorageGauge(w.t as never, 10),
      directory.scopeAccessRefusal(w.t, w.scope),
      directory.scopeErasureEpoch(w.t, w.scope),
    ]);
    const before = await reads();
    const route = `h:${w.hostname}`;
    const routed = await runInDurableObject(directory, (_i, state) => computeRouteReadModelEntry(state.storage.sql, route));
    expect(routed).not.toBeNull();
    expect(before[0]).toMatchObject({ id: w.t, status: 'active' });
    expect((before[15] as { tenants: unknown[]; scopes: unknown[] })).toMatchObject({ tenants: [{ tenant_id: w.t }], scopes: [{ tenant_id: w.t }] });

    expect(await dropCopy(true)).toEqual({ tenant: 0, scope: 0 });
    expect(await reads()).toEqual(before);

    // The router's read model keeps the tenant's route, read from its object, where the copy would unpublish it.
    const kv = new Map<string, string>();
    const writer: RouteKvWriter = { get: async (k) => kv.get(k) ?? null, put: async (k, v) => void kv.set(k, v), delete: async (k) => void kv.delete(k) };
    const queuedAgain = await runInDurableObject(directory, async (instance, state) => {
      const sql = state.storage.sql;
      const elsewhere = instance as unknown as { routeSourceElsewhere(hostname: string): Promise<RouteSourceRead | undefined> };
      const publisher = new RouteReadModelPublisher(sql, writer, (hostname) => elsewhere.routeSourceElsewhere(hostname));
      publisher.install();
      expect(computeRouteReadModelEntry(sql, route)).toBeNull();
      sql.exec('INSERT INTO route_read_model_outbox (key) VALUES (?)', route);
      await publisher.flush();
      await publisher.reconcile();
      return sql.exec('SELECT COUNT(*) AS n FROM route_read_model_outbox WHERE key = ?', route).one()['n'];
    });
    expect(JSON.parse(kv.get(routeKvKey(w.hostname))!)).toEqual(routed);
    expect(queuedAgain).toBe(0);

    // Writes judged on what the tenant's object holds, and routed by the tenant they name, each with the copy gone.
    await dropCopy();
    expect(await directory.setTenantName(w.t, 'Renamed', auditOf(w.t, 'setTenantName') as never)).toBe('B');
    await dropCopy();
    expect(await directory.bindScopeVersion(w.scope, 'v2', 'meridian', undefined, undefined, undefined, undefined, undefined, auditOf(w.t, 'bindScopeVersion') as never)).toBe('judged');
    await dropCopy();
    expect(await directory.setHostnameStatus(w.hostname, 'failed', 'gone', auditOf(w.t, 'setHostnameStatus') as never)).toBe(true);
    await dropCopy();
    expect(await directory.grantEntitlement(w.t, 'more', {} as never, 'staff:test', auditOf(w.t, 'grantEntitlement') as never)).toMatchObject({ changed: true });
    await dropCopy();
    expect(await directory.transitionScopeOrRefusal(w.t, w.scope, ['active'], 'suspended' as never, 'gone')).toMatchObject({ ok: true });
    await dropCopy();
    expect(await directory.revokeConnection(w.connection, NOW, auditOf(w.t, 'revokeConnection') as never)).toBe(true);
    await dropCopy();
    expect(await directory.setTenantStatus(w.t, 'suspended', auditOf(w.t, 'setTenantStatus') as never)).toBe('active');

    expect(await directory.getTenant(w.t)).toMatchObject({ name: 'Renamed', status: 'suspended' });
    expect(await directory.getScopeRecord(w.t, w.scope)).toMatchObject({ status: 'suspended', vertical_version_id: 'v2' });
    expect(await directory.listHostnames({ tenantId: w.t } as never)).toMatchObject([{ hostname: w.hostname, status: 'failed' }]);
    expect(await directory.tenantHoldsEntitlement(w.t, 'more')).toBe(true);
    expect(await directory.readConnection(w.connection, w.t)).toMatchObject({ revoked_at: NOW });

    // A deleting tenant whose scope's stores are fenced is not un-deleted: the fence is read in its object.
    // The fence is planted in its object, and both are judged with neither the tenant's nor the scope's row here.
    await dropCopy();
    expect(await directory.setTenantStatus(w.t, 'deleting', auditOf(w.t, 'setTenantStatus') as never)).toBe('suspended');
    await dropCopy();
    expect(await directory.transitionScopeOrRefusal(w.t, w.scope, ['suspended'], 'archived' as never, 'gone')).toMatchObject({ ok: true });
    await dropCopy();
    await directory.markScopeStoresFenced(w.t, w.scope, true);
    expect(await directory.getScopeRecord(w.t, w.scope)).toMatchObject({ stores_fenced_at: expect.any(String) });
    expect(await dropCopy()).toEqual({ tenant: 0, scope: 0 });
    await expect(() => directory.setTenantStatus(w.t, 'active', auditOf(w.t, 'setTenantStatus') as never)).rejects.toThrow(/cannot be un-deleted/);
    // The fence's stamp is read there too, and so is a copy move still pending in its ledger, which holds a reap.
    expect(await directory.scopeStoresFencedAt(w.t, w.scope)).toEqual(expect.any(String));
    await runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY, w.t, 'global'), (_i, state) => {
      state.storage.sql.exec(
        `INSERT INTO scope_script_copies (tenant_id, scope_id, script_ref, move_id, state) VALUES (?, ?, 'script-1', 'move-1', 'pending')`, w.t, w.scope,
      );
    });
    expect(await dropCopy()).toEqual({ tenant: 0, scope: 0 });
    expect(await directory.beginScopeScriptReap(w.t, w.scope)).toBe('pending');
  });
  it('the router’s miss read answers a cut-over tenant’s route from its object where switched, compared with the copy first', async () => {
    // A scope on its app's serving script, with a recorded sign-in: the version's policy and the sign-in are in the answer.
    const served = (d: Directory) => runInDurableObject(d, (_i, state) => {
      const sql = state.storage.sql;
      const w = seed(sql);
      const [version, slug] = [ulid(), `served-${ulid().toLowerCase()}`];
      const manifest = { outbound: ['api.example.com'], calls: ['acme'], publicRead: { operations: ['list'] } };
      insertOf(sql, 'vertical_versions', { id: version, vertical_slug: slug, deployment_ref: `${slug}-v1`, manifest_json: JSON.stringify(manifest) });
      insertOf(sql, 'verticals', { slug, serving_ref: `${slug}-serving`, serving_version_id: version, earlier_majors: null });
      sql.exec(
        `UPDATE scopes SET vertical = ?, vertical_version_id = ?, serving_ref = ?, sign_in_issuer = 'https://id.example.com', sign_in_client_id = 'c1' WHERE scope_id = ?`,
        slug, version, `${slug}-serving`, w.scope,
      );
      sql.exec(`DELETE FROM directory_mirror_outbox`);
      return w;
    });
    const { directory, w, dropCopy } = await cutOver(served);
    /** `DIRECTORY_ROUTE_READS` for this directory alone: its environment is its own copy. */
    const reads = (mode: string) =>
      runInDurableObject(directory, (cp) => void Reflect.set((cp as unknown as { env: object }).env, 'DIRECTORY_ROUTE_READS', mode));
    const object = tenantDirectoryStub(env.TENANT_DIRECTORY, w.t, 'global');
    const warn = vi.spyOn(console, 'warn');
    // A comparison runs after the answer: the count is read once those running have finished.
    const differed = async () => {
      await runInDurableObject(directory, (cp) => Promise.all([...(cp as unknown as { routeCompares: Set<Promise<void>> }).routeCompares]));
      return warn.mock.calls.filter(([line]) => String(line).includes('route read differs')).length;
    };
    try {
      const before = await directory.readRoute(w.hostname);
      expect(before).toMatchObject({
        tenant_id: w.t, scope_id: w.scope, deployment_ref: expect.stringMatching(/-serving$/), outbound_json: '["api.example.com"]',
        calls_json: '["acme"]', public_read_json: expect.stringContaining('list'), sign_in_issuer: 'https://id.example.com', scope_hostnames: [w.hostname],
      });

      // Both hold the route: the comparison finds nothing, and the copy answers.
      await reads('compare');
      expect(await directory.readRoute(w.hostname)).toEqual(before);
      expect(await differed()).toBe(0);

      // The tenant suspended in its object alone: the copy still routes it, and the comparison says so.
      await runInDurableObject(object, (_i, state) => void state.storage.sql.exec(`UPDATE tenants SET status = 'suspended' WHERE tenant_id = ?`, w.t));
      expect(await directory.readRoute(w.hostname)).toEqual(before);
      expect(await differed()).toBe(1);
      await reads('object');
      expect(await directory.readRoute(w.hostname)).toBeUndefined();
      await runInDurableObject(object, (_i, state) => void state.storage.sql.exec(`UPDATE tenants SET status = 'active' WHERE tenant_id = ?`, w.t));

      // The copy dropped: unswitched, the name routes nowhere; switched, the object answers what the copy did.
      expect(await dropCopy()).toEqual({ tenant: 0, scope: 0 });
      await reads('off');
      expect(await directory.readRoute(w.hostname)).toBeUndefined();
      await reads('object');
      expect(await directory.readRoute(w.hostname)).toEqual(before);
      // A residency-pinned name, which the read model never publishes, is answered too, with its region.
      await runInDurableObject(object, (_i, state) => void state.storage.sql.exec(`UPDATE hostnames SET region = 'eu' WHERE hostname = ?`, w.hostname));
      expect(await directory.readRoute(w.hostname)).toEqual({ ...before, region: 'eu' });
    } finally {
      warn.mockRestore();
    }
  });

  it('a slow or failing tenant object neither holds nor fails the route read: the copy answers as it stands', async () => {
    const { directory, w } = await cutOver(seeded);
    const reads = (mode: string) =>
      runInDurableObject(directory, (cp) => void Reflect.set((cp as unknown as { env: object }).env, 'DIRECTORY_ROUTE_READS', mode));
    /** The tenant object's answer to the route read, as it behaves: hung, or refusing. */
    const objectIs = (behaviour: 'hung' | 'refusing' | 'itself') => runInDurableObject(directory, (cp) => {
      const target = cp as unknown as { tenantRouteSource: unknown };
      if (behaviour === 'itself') return void Reflect.deleteProperty(target, 'tenantRouteSource');
      Reflect.set(target, 'tenantRouteSource', behaviour === 'hung' ? () => new Promise(() => undefined) : () => Promise.reject(new Error('object down')));
    });
    const behind = (on: boolean) => runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      if (on) sql.exec(`INSERT OR IGNORE INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, w.t, NOW);
      return sql.exec(`SELECT COUNT(*) AS n FROM directory_mirror_cutover_behind WHERE tenant_id = ?`, w.t).one()['n'];
    });
    const timed = async () => {
      const at = Date.now();
      const row = await directory.readRoute(w.hostname);
      return { row, ms: Date.now() - at };
    };
    const error = vi.spyOn(console, 'error');
    const warn = vi.spyOn(console, 'warn');
    try {
      // The production bounds; the test directory waits 200 ms and runs two comparisons at once.
      const plain = env.MIRROR_CONTROL_PLANE.get(env.MIRROR_CONTROL_PLANE.idFromName(`limits-${ulid()}`));
      expect(await runInDurableObject(plain, (cp) => (cp as unknown as { routeReadLimits(): unknown }).routeReadLimits()))
        .toEqual({ timeoutMs: 500, comparesInFlight: 8 });
      const before = await directory.readRoute(w.hostname);
      expect(before).toMatchObject({ tenant_id: w.t, scope_id: w.scope });

      // `compare` answers at once while the object hangs, and holds at most its bound of asks open.
      await objectIs('hung');
      await reads('compare');
      const answers = await Promise.all([timed(), timed(), timed()]);
      expect(answers.map((a) => a.row)).toEqual([before, before, before]);
      expect(Math.max(...answers.map((a) => a.ms))).toBeLessThan(150);
      expect(warn.mock.calls.filter(([l]) => String(l).includes('comparisons at their bound'))).toHaveLength(1);

      // `object`: a hung object is waited for no longer than the timeout, a refusing one not at all; the copy answers.
      await reads('object');
      const hung = await timed();
      expect(hung.row).toEqual(before);
      expect(hung.ms).toBeGreaterThanOrEqual(190);
      await objectIs('refusing');
      expect(await directory.readRoute(w.hostname)).toEqual(before);
      expect(error.mock.calls.filter(([l]) => String(l).includes('could not be asked for a route')).length).toBeGreaterThanOrEqual(1);

      // A copy marked behind its object is not drained on the request, which would hold the whole directory
      // behind the object that cannot answer: it answers as it stands, at once, a line says so, and the mark stays.
      expect(await behind(true)).toBe(1);
      const marked = await timed();
      expect(marked.row).toEqual(before);
      expect(marked.ms).toBeLessThan(150);
      expect(error.mock.calls.filter(([l]) => String(l).includes('may be behind its tenant’s object'))).toHaveLength(1);
      expect(await behind(false)).toBe(1);
      await objectIs('itself');
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });

  it('a cut-over tenant’s peers, environments, names and copy moves are judged on its object once the copy is gone', async () => {
    const { directory, w, dropCopy } = await cutOver(seeded);
    const [v1, v2] = [ulid(), ulid()];
    // The versions an environment's serve is judged on are the directory's own, never a tenant's.
    await runInDurableObject(directory, (_i, state) => {
      for (const [id, migrations] of [[v1, 'm1'], [v2, 'm2']] as const) {
        insertOf(state.storage.sql, 'vertical_versions', { id, vertical_slug: 'meridian', version: id, permission_digest: 'p1', migration_digest: migrations });
      }
    });
    const record = scopeRecord;
    const [caller, target, preview, other] = [ulid(), ulid(), ulid(), ulid()];
    for (const [id, slug, kind, vertical] of [
      [caller, 'caller', 'app', 'meridian'], [target, 'target', 'app', 'todo'], [preview, 'meridian--staging', 'preview', 'meridian'], [other, 'other', 'app', 'meridian'],
    ] as const) {
      expect(await directory.provisionScope(w.t, id, record(slug, kind, vertical), NOW)).toBe(true);
      expect(await directory.transitionScopeOrRefusal(w.t, id, ['provisioning'], 'active' as never, 'activate')).toMatchObject({ ok: true });
    }

    // A binding is judged on the object's scopes, and read and resolved there.
    await dropCopy();
    expect(await directory.setPeerBinding(w.t, ulid(), 'todo', target)).toMatchObject({ ok: false, code: 'not_found' });
    await dropCopy();
    expect(await directory.setPeerBinding(w.t, caller, 'todo', target)).toEqual({ ok: true, changed: true, previous: null });
    await dropCopy();
    expect(await directory.peerBinding(w.t, caller, 'todo')).toMatchObject({ target_scope_id: target });
    expect(await directory.peerBindings(w.t, caller)).toMatchObject([{ vertical: 'todo', target_scope_id: target }]);
    expect(await directory.resolvePeerInstance(w.t, caller, 'todo')).toMatchObject({ outcome: 'resolved', instance: { scopeId: target } });

    // A name the tenant holds is not bound to another of its scopes: its holder is found in its object.
    await dropCopy();
    const bind = { hostname: w.hostname, tenantId: w.t, scopeId: other, surface: 'app', region: null, canonical: false, createdAt: NOW };
    expect(await directory.reply('bindHostnameInDirectory', [bind as never, auditOf(w.t, 'bindHostname') as never])).toMatchObject({ failure: { code: 'conflict' } });

    // An environment's serve, and the bind of its preview, are judged against what it serves, read in the object.
    const input = { tenantId: w.t, vertical: 'meridian', name: 'staging' } as never;
    const serving = (versionId: string) => ({ ref: 'script-staging', versionId, doClasses: ['ScopeDO'], migrationTag: 'v1' }) as never;
    await dropCopy();
    expect(await directory.defineEnvironmentAndAudit(input, 'staff:test', auditOf(w.t, 'defineEnvironment') as never)).toMatchObject({ created: true });
    await dropCopy();
    expect(await directory.claimEnvironmentServe(input, 'claim-1', 60_000)).toBe(true);
    await dropCopy();
    expect(await directory.setEnvironmentServingAndAudit(input, serving(v1), null, auditOf(w.t, 'serveEnvironment') as never, 'claim-1')).toBe(true);
    await dropCopy();
    expect(await directory.reply('setEnvironmentServingAndAudit', [input, serving(v2), serving(v1), auditOf(w.t, 'serveEnvironment') as never, 'claim-1']))
      .toMatchObject({ failure: { code: 'conflict' } });
    await dropCopy();
    expect(await directory.reply('bindScopeVersionJudged', [preview, v2, 'meridian', undefined, undefined, undefined, undefined, undefined, auditOf(w.t, 'bindScopeVersion') as never]))
      .toMatchObject({ failure: { code: 'conflict' } });

    // A bind that confirms a copy move is judged on the lease the object's ledger holds.
    await dropCopy();
    expect(await directory.recordScopeScriptCopy(w.t, other, 'script-1', 'move-1', 'source')).toBe('recorded');
    await dropCopy();
    expect(await directory.bindScopeVersion(other, 'v-2', 'meridian', undefined, undefined, { moveId: 'move-1', source: 'eligible' } as never, undefined, undefined, auditOf(w.t, 'bindScopeVersion') as never)).toBe('judged');
    expect(await dropCopy()).toEqual({ tenant: 0, scope: 0 });
  });
  it('a tenant created after the mirror, cut over with its copy gone, is admitted, written and fenced on its own object', async () => {
    // Created through the directory's own doors with the mirror on: the dual-write, not the backfill, filled
    // its object, and the comparison counts it filled for being younger than the mirror (#4630).
    const { directory, w, dropCopy } = await cutOver(async (d) => {
      const [t, scope] = [ulid(), ulid()];
      // Strictly after the mirror was switched on, at this directory's construction: workerd's clock moves only across I/O.
      await d.settleDirectoryMirror();
      await new Promise((r) => setTimeout(r, 5));
      expect(await d.createTenant(t, `fresh-${t.toLowerCase()}`, 'Fresh', new Date().toISOString())).toMatchObject({ id: t, status: 'active' });
      await activeScope(d, t, scope, 'fresh');
      return { t, scope };
    });
    expect(await dropCopy()).toEqual({ tenant: 0, scope: 0 });

    // The gate every request to its scopes passes, and the erasure epoch a CAS compares, read its object.
    expect(await directory.scopeAccessRefusal(w.t, w.scope)).toBeNull();
    expect(await directory.scopeErasureEpoch(w.t, w.scope)).toBe(0);
    expect(await directory.scopeAccessRefusal(w.t, ulid())).toMatchObject({ code: 'not_found' });
    await expect(() => directory.scopeErasureEpoch(w.t, ulid())).rejects.toThrow(/unknown scope/);

    // A scope provisioned after the drop is admitted on what its object holds alone.
    const later = ulid();
    await dropCopy();
    await activeScope(directory, w.t, later, 'later');
    expect(await dropCopy()).toEqual({ tenant: 0, scope: 0 });
    expect(await directory.scopeAccessRefusal(w.t, later)).toBeNull();

    // Each family's first write lands in the object with nothing of the tenant here.
    const [org, connection] = [ulid(), `conn-${ulid()}`];
    await dropCopy();
    expect(await directory.createOrg(org, w.t, `o-${org.toLowerCase()}`, 'O', NOW)).toBe(true);
    await dropCopy();
    expect(await directory.defineRoleOrRefusal(w.t, { key: 'viewer', permissions: ['x:read'] } as never)).toEqual({ before: null });
    await dropCopy();
    expect(await directory.grantEntitlement(w.t, 'basic', {} as never, 'staff:test', auditOf(w.t, 'grantEntitlement') as never)).toMatchObject({ changed: true });
    await dropCopy();
    await directory.insertConnection({
      id: connection, tenantId: w.t, vertical: 'meridian', provider: 'p', label: 'L', externalAccountRef: null, scopes: '', expiresAt: null,
      createdBy: 'staff:test', createdAt: NOW, keyId: 'k1', ciphertext: 'c', ownerScopeId: null,
    });
    expect(await dropCopy()).toEqual({ tenant: 0, scope: 0 });
    expect(await directory.readOrg(w.t, org)).toMatchObject({ org_id: org });
    expect(await directory.getRole(w.t, 'viewer')).toMatchObject({ key: 'viewer' });
    expect(await directory.tenantHoldsEntitlement(w.t, 'basic')).toBe(true);
    expect(await directory.readConnection(connection, w.t)).toMatchObject({ id: connection, tenant_id: w.t });

    // A suspended tenant and a suspended scope are refused at the gate, judged on the object's rows.
    await dropCopy();
    expect(await directory.transitionScopeOrRefusal(w.t, later, ['active'], 'suspended' as never, 'suspend')).toMatchObject({ ok: true });
    expect(await dropCopy()).toEqual({ tenant: 0, scope: 0 });
    expect(await directory.scopeAccessRefusal(w.t, later)).toMatchObject({ code: 'conflict', message: expect.stringMatching(/scope not active/) });
    expect(await directory.setTenantStatus(w.t, 'suspended', auditOf(w.t, 'setTenantStatus') as never)).toBe('active');
    expect(await dropCopy()).toEqual({ tenant: 0, scope: 0 });
    expect(await directory.scopeAccessRefusal(w.t, w.scope)).toMatchObject({ code: 'conflict', message: expect.stringMatching(/tenant not active/) });
  });
});
