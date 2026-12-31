import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import {
  platformActorId,
  scopeId,
  tenantId,
  type ScopeBackup,
  type ScopeDumpTable,
  type ScopeId,
  type SourceBuildService,
  type StoreDriverRegistration,
} from '@substrat-run/contracts';
import {
  ControlPlaneError,
  createControlPlaneApi,
  createR2BackupStore,
  DEV_ACTOR_HEADER,
  memoryStoreMoveJobs,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import type { StoreRequestBudget } from '../src/store-move.js';
import { fakeBucket } from './fake-r2-bucket.js';
import { fakeStoreDriver, platformOver, storeObject } from './helpers/store-fakes.js';

/**
 * A backup, a restore and a snapshot hold one page of a scope store at a time (D-69). A backup
 * writes each store's pages as `store-page` entries under its manifest's `storeEntries`; a restore
 * stages every store, loads the scope, commits the stores and replays erasures, in that order; a
 * snapshot stages the fork's stores straight from the source's. The driver cuts a page at 10 rows,
 * so a store of 25 rows takes three.
 */
describe('scope stores in pages through a backup, a restore and a snapshot (D-69)', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const VERTICAL = 'docs';
  const graph: StoreDriverRegistration = { driver: 'graph', isolationBasis: { kind: 'writtenInRepo' }, dumpPageMaxBytes: 900_000 };
  const customers: ScopeDumpTable = { name: 'customers', ddl: 'CREATE TABLE customers (id TEXT)', columns: ['id'], objects: [], rows: [['c1']] };
  let dir: string;
  let host: SqliteScopeHost;
  let versionId: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-paged-stores-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: t, slug: 'paged-stores-co', name: 'Paged Stores Co' });
    await host.admin.registerVertical(staff, { slug: VERTICAL, name: VERTICAL, source: 'cli' });
    versionId = ulid();
    await host.admin.publishVersion(staff, {
      id: versionId,
      verticalSlug: VERTICAL,
      version: `1.0.${versionId.toLowerCase()}`,
      manifestDigest: `m-${versionId}`,
      permissionDigest: 'p',
      migrationDigest: 'g',
      deploymentRef: `${VERTICAL}-${versionId.toLowerCase()}`,
      manifestJson: JSON.stringify({
        version: '1.0.0',
        entry: 'index.js',
        compatibilityDate: '2026-07-01',
        registry: { permissions: [], roles: [], entityGrants: [] },
        digests: { manifest: 'm', permission: 'p', migration: 'g' },
        scopeStores: [{ binding: 'DOCS', driver: 'graph' }, { binding: 'GRAPH', driver: 'graph' }],
      }),
    });
    await host.admin.admitVersion(staff, versionId);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** What the deployment was asked to load, and a switch to make its load refuse. */
  const world = (budget?: StoreRequestBudget, opts: { backups?: boolean; jobs?: boolean; sourceBuilds?: SourceBuildService; readBackStep?: number } = {}) => {
    const loads: unknown[] = [];
    const deployment = {
      refuseLoad: false,
      exportScopePage: async () => ({ tables: [customers], next: null, loadStamp: null, revision: 'r0' }),
      exportScopeChanges: async () => ({ tables: [], final: true, revision: 'r0' }),
      endScopeCapture: async () => undefined,
      stageScopePage: async () => ({ staged: true }),
      stageScopeChanges: async () => ({ staged: true }),
      discardStagedScope: async () => undefined,
      restoreScope: async (_t: string, _s: string, tables: unknown) => {
        if (deployment.refuseLoad) throw new Error('the deployment refused the load');
        loads.push(tables);
        return { tables: 1 };
      },
      snapshotScope: async () => ({ tables: 1 }),
      deleteScope: async () => undefined,
      exportScope: async () => [customers],
    };
    const driver = fakeStoreDriver({ pageRows: 10 });
    const { bucket, objects } = fakeBucket();
    const backups = createR2BackupStore(bucket);
    // `stepMs: 0`: a job step moves one page, so a job takes several steps.
    const jobs = memoryStoreMoveJobs({ stores: platformOver(driver), backups, ...(opts.readBackStep ? { readBackStep: opts.readBackStep } : {}) }, { stepMs: 0 });
    const app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { [VERTICAL]: deployment as unknown as VerticalClient },
      ...(opts.backups === false ? {} : { scopeBackups: backups }),
      platformScopeStores: platformOver(driver),
      storeDrivers: [graph],
      ...(budget ? { storeMoveBudget: budget } : {}),
      ...(opts.jobs ? { storeMoveJobs: jobs } : {}),
      ...(opts.sourceBuilds ? { sourceBuilds: opts.sourceBuilds } : {}),
    });
    /** Step every job until none is copying, as alarms would; answers how many steps it took. */
    const settle = async (): Promise<number> => {
      let steps = 0;
      while ([...jobs.jobs.values()].some((job) => job.status === 'copying')) {
        if (++steps > 200) throw new Error('a store job did not end');
        await jobs.pump();
      }
      return steps;
    };
    return { app, driver, deployment, loads, bucket, objects, jobs, settle, backups };
  };

  const install = async (tenant = t): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: VERTICAL });
    await host.admin.activateScope(staff, tenant, s);
    await host.admin.bindScopeVersion(staff, tenant, s, versionId);
    return s;
  };

  const store = (s: string, binding: string, tenant = t) => storeObject(tenant, VERTICAL, s, binding);
  const ops = (w: ReturnType<typeof world>) => w.driver.calls.map((c) => c.operation);

  /** A scope whose GRAPH store holds 25 rows and DOCS 3, and a backup of it. */
  const backedUp = async (w: ReturnType<typeof world>) => {
    const s = await install();
    w.driver.put(store(s, 'GRAPH'), 25);
    w.driver.put(store(s, 'DOCS'), 3);
    const taken = await w.app.request(`/tenants/${t}/scopes/${s}/backups`, { method: 'POST', headers: auth });
    expect(taken.status).toBe(201);
    return { s, backup: (await taken.json()) as ScopeBackup };
  };
  const restore = (w: ReturnType<typeof world>, s: string, capturedAt: string) =>
    w.app.request(`/tenants/${t}/scopes/${s}/backups/${capturedAt}/restore`, { method: 'POST', headers: auth });

  it('a backup holds each store as store-page entries its manifest names, and restores them: staged, loaded, then committed', async () => {
    const w = world();
    const { s, backup } = await backedUp(w);
    const manifest = JSON.parse(w.objects.get(`scopes/${t}/${s}/${backup.capturedAt}.json`)!.body) as {
      stores: unknown[];
      storeEntries: { binding: string; driver: string; stageId: string; entries: number; revision: string }[];
    };
    expect(manifest.stores).toEqual([]);
    expect(manifest.storeEntries.map((e) => [e.binding, e.driver, e.entries])).toEqual([['DOCS', 'graph', 1], ['GRAPH', 'graph', 3]]);
    const graphPages = [...w.objects.keys()].filter((key) => key.includes(`/${manifest.storeEntries[1]!.stageId}/`));
    expect(graphPages).toHaveLength(3);
    expect(JSON.parse(w.objects.get(graphPages[0]!)!.body)).toMatchObject({ kind: 'store-page' });

    // GRAPH spans three pages, so only a restore applies the backup.
    expect((await w.app.request(`/tenants/${t}/scopes/${s}/backups/${backup.capturedAt}`, { headers: auth })).status).toBe(413);

    w.driver.put(store(s, 'GRAPH'), 1);
    w.driver.calls.length = 0;
    const loaded = w.loads.length;
    const restored = await restore(w, s, backup.capturedAt);
    expect(restored.status).toBe(200);
    expect(w.loads.length).toBe(loaded + 1);
    expect(w.driver.idsOf(store(s, 'GRAPH'))).toHaveLength(25);
    expect(w.driver.idsOf(store(s, 'DOCS'))).toHaveLength(3);
    // Every page staged before the first commit.
    const firstCommit = ops(w).indexOf('substrat.commit-stage');
    expect(ops(w).slice(0, firstCommit).filter((op) => op === 'substrat.stage-page')).toHaveLength(4);
    expect(ops(w).slice(firstCommit)).toEqual(['substrat.commit-stage', 'substrat.commit-stage']);
  });

  it('serves a backup whose stores fit one page each whole, its stores inline', async () => {
    const w = world();
    const s = await install();
    w.driver.put(store(s, 'GRAPH'), 4);
    const taken = (await (await w.app.request(`/tenants/${t}/scopes/${s}/backups`, { method: 'POST', headers: auth })).json()) as ScopeBackup;
    const whole = await w.app.request(`/tenants/${t}/scopes/${s}/backups/${taken.capturedAt}`, { headers: auth });
    expect(whole.status).toBe(200);
    const dump = (await whole.json()) as { stores: { binding: string; tables: ScopeDumpTable[] }[] };
    expect(dump.stores.map((x) => [x.binding, x.tables.flatMap((tb) => tb.rows).length])).toEqual([['DOCS', 0], ['GRAPH', 4]]);
  });

  it.each([
    ['missing', (w: ReturnType<typeof world>, key: string) => w.objects.delete(key)],
    ['of the wrong kind', (w: ReturnType<typeof world>, key: string) => w.objects.set(key, { key, body: JSON.stringify({ kind: 'page', tables: [] }) })],
  ])('refuses a backup whose store page is %s before anything changes', async (_, damage) => {
    const w = world();
    const { s, backup } = await backedUp(w);
    const manifest = JSON.parse(w.objects.get(`scopes/${t}/${s}/${backup.capturedAt}.json`)!.body) as { storeEntries: { stageId: string }[] };
    damage(w, `scopes/${t}/${s}/${backup.capturedAt}/${manifest.storeEntries[1]!.stageId}/2.json`);
    w.driver.put(store(s, 'GRAPH'), 1);
    const loaded = w.loads.length;
    const refused = await restore(w, s, backup.capturedAt);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(w.loads.length).toBe(loaded);
    expect(ops(w)).not.toContain('substrat.commit-stage');
    expect(w.driver.idsOf(store(s, 'GRAPH'))).toHaveLength(1);
    expect(w.driver.stageOf(store(s, 'DOCS'))).toBeUndefined();
  });

  it("discards every store's stage when the deployment refuses the load, so no store changes", async () => {
    const w = world();
    const { s, backup } = await backedUp(w);
    w.driver.put(store(s, 'GRAPH'), 1);
    w.deployment.refuseLoad = true;
    const refused = await restore(w, s, backup.capturedAt);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(ops(w)).not.toContain('substrat.commit-stage');
    expect(w.driver.idsOf(store(s, 'GRAPH'))).toHaveLength(1);
    expect(w.driver.stageOf(store(s, 'GRAPH'))).toBeUndefined();
    expect(w.driver.stageOf(store(s, 'DOCS'))).toBeUndefined();
  });

  it('a commit that fails part-way still replays erasures and names what was committed; the same restore again converges', async () => {
    const w = world();
    const { s, backup } = await backedUp(w);
    w.driver.put(store(s, 'GRAPH'), 1);
    await host.admin.shredSubject(staff, t, s, ulid());
    w.driver.intercept((call) =>
      call.operation === 'substrat.commit-stage' && call.objectName === store(s, 'GRAPH')
        ? Response.json({ error: { code: 'stage_refused', status: 409 } })
        : undefined,
    );
    const half = await restore(w, s, backup.capturedAt);
    expect(half.status).toBe(409);
    expect(JSON.stringify(await half.json())).toMatch(/DOCS committed, GRAPH not known to be; restore again/);
    expect(w.driver.callsOf('substrat.erase')).toBe(2);
    expect(w.driver.idsOf(store(s, 'GRAPH'))).toHaveLength(1);

    w.driver.intercept(undefined);
    expect((await restore(w, s, backup.capturedAt)).status).toBe(200);
    expect(w.driver.idsOf(store(s, 'GRAPH'))).toHaveLength(25);
  });

  it('restores a backup written with its stores inline, through the same stages', async () => {
    const w = world();
    const s = await install();
    const capturedAt = '2026-10-01T00:00:00.000Z';
    const nodes = { name: 'nodes', ddl: 'graph nodes', columns: ['id', 'pad'], rows: Array.from({ length: 12 }, (_, i) => [`n${i}`, 'x']) };
    // A manifest as #2839 wrote it: no `storeEntries`, the stores in the header.
    const stageId = ulid();
    await w.bucket.put(`scopes/${t}/${s}/${capturedAt}/${stageId}/0.json`, JSON.stringify({ kind: 'page', tables: [customers] }));
    await w.bucket.put(`scopes/${t}/${s}/${capturedAt}.json`, JSON.stringify({
      tenantId: t, scopeId: s, capturedAt, format: 'paged', stageId, entries: 1, tables: 1,
      stores: [{ binding: 'GRAPH', driver: 'graph', tables: [nodes] }],
    }));
    expect((await restore(w, s, capturedAt)).status).toBe(200);
    expect(w.driver.idsOf(store(s, 'GRAPH'))).toHaveLength(12);
    expect(ops(w).filter((op) => op === 'substrat.commit-stage')).toHaveLength(1);
  });

  it('refuses a backup one of whose stores holds a value no column can: nothing is loaded, committed or left staged', async () => {
    const w = world();
    const s = await install();
    const capturedAt = '2026-10-02T00:00:00.000Z';
    const nodes = (rows: unknown[][]) => ({ name: 'nodes', ddl: 'graph nodes', columns: ['id', 'pad'], rows });
    const good = Array.from({ length: 12 }, (_, i) => [`n${i}`, 'x']);
    w.driver.put(store(s, 'DOCS'), 3);
    w.driver.put(store(s, 'GRAPH'), 3);
    const stageId = ulid();
    await w.bucket.put(`scopes/${t}/${s}/${capturedAt}/${stageId}/0.json`, JSON.stringify({ kind: 'page', tables: [customers] }));
    await w.bucket.put(`scopes/${t}/${s}/${capturedAt}.json`, JSON.stringify({
      tenantId: t, scopeId: s, capturedAt, format: 'paged', stageId, entries: 1, tables: 1,
      stores: [
        { binding: 'DOCS', driver: 'graph', tables: [nodes(good)] },
        { binding: 'GRAPH', driver: 'graph', tables: [nodes([...good, ['last', {}]])] },
      ],
    }));
    const refused = await restore(w, s, capturedAt);
    expect(refused.status).toBe(422);
    expect(JSON.stringify(await refused.json())).toMatch(/column \\"pad\\" holds a value no database column can hold/);
    expect(w.loads).toEqual([]);
    expect(ops(w)).toContain('substrat.discard-stage');
    expect(ops(w)).not.toContain('substrat.commit-stage');
    expect(w.driver.idsOf(store(s, 'DOCS'))).toHaveLength(3);
    expect(w.driver.idsOf(store(s, 'GRAPH'))).toHaveLength(3);
  });

  it("a snapshot stages the fork's stores from the source's and commits them; past its budget it refuses with none committed", async () => {
    const w = world();
    const s = await install();
    w.driver.put(store(s, 'GRAPH'), 25);
    const snap = await w.app.request(`/tenants/${t}/scopes/${s}/snapshots`, { method: 'POST', headers: auth, body: '{}' });
    expect(snap.status).toBe(201);
    const { id: fork } = (await snap.json()) as { id: string };
    expect(w.driver.idsOf(store(fork, 'GRAPH'))).toEqual(w.driver.idsOf(store(s, 'GRAPH')));

    const tight = world({ pages: 2, ms: 60_000, sleep: async () => undefined });
    tight.driver.put(store(s, 'GRAPH'), 25);
    const refused = await tight.app.request(`/tenants/${t}/scopes/${s}/snapshots`, { method: 'POST', headers: auth, body: '{}' });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(await refused.json())).toMatch(/budget of 2 pages/);
    expect(ops(tight)).not.toContain('substrat.commit-stage');
  });

  it('a scope a reap has marked takes no restore on either route, before anything is staged or loaded (D-71)', async () => {
    const w = world();
    const { s, backup } = await backedUp(w);
    await host.admin.archiveScope(staff, t, s);
    await host.admin.markScopeStoresFenced(staff, t, s);
    w.driver.calls.length = 0;
    const loaded = w.loads.length;
    const dump = { tenantId: t, scopeId: s, capturedAt: '2026-01-02T03:04:05.000Z', tables: [customers] };
    for (const res of [
      await restore(w, s, backup.capturedAt),
      await w.app.request(`/tenants/${t}/scopes/${s}/restore`, { method: 'POST', headers: auth, body: JSON.stringify(dump) }),
    ]) {
      expect(res.status).toBe(409);
      expect(JSON.stringify(await res.json())).toContain('a new scope');
    }
    expect(w.driver.calls).toEqual([]);
    expect(w.loads.length).toBe(loaded);
  });

  it('a reap that fences the stores while a restore runs leaves them empty: the commits are refused (D-71)', async () => {
    const w = world();
    const { s, backup } = await backedUp(w);
    await host.admin.archiveScope(staff, t, s);
    let fenced = false;
    w.driver.before(async (call) => {
      if (call.operation !== 'substrat.commit-stage' || fenced) return;
      fenced = true;
      await platformOver(w.driver).fenceStores({
        tenantId: t, scopeId: s, vertical: VERTICAL, stores: [{ binding: 'DOCS', driver: 'graph' }, { binding: 'GRAPH', driver: 'graph' }],
      });
    });
    const res = await restore(w, s, backup.capturedAt);
    expect(fenced).toBe(true);
    expect(res.status).toBe(410);
    const answer = JSON.stringify(await res.json());
    expect(answer).toContain('store_fenced');
    expect(answer).toContain('restores into a new scope');
    expect(answer).not.toContain('restore again to finish');
    expect(w.driver.rowsOf(store(s, 'GRAPH'))).toBe(0);
    expect(w.driver.rowsOf(store(s, 'DOCS'))).toBe(0);
  });

  it('a marked scope is not read for a copy: a backup, a fork and a full pull refuse, naming the way out (D-71)', async () => {
    const w = world();
    const { s } = await backedUp(w);
    await host.admin.archiveScope(staff, t, s);
    await host.admin.markScopeStoresFenced(staff, t, s);
    w.driver.calls.length = 0;
    for (const res of [
      await w.app.request(`/tenants/${t}/scopes/${s}/backups`, { method: 'POST', headers: auth }),
      await w.app.request(`/tenants/${t}/scopes/${s}/snapshots`, { method: 'POST', headers: auth, body: '{}' }),
      await w.app.request(`/tenants/${t}/scopes/${s}/export?full=true`, { headers: auth }),
    ]) {
      expect(res.status).toBe(409);
      expect(JSON.stringify(await res.json())).toContain('a new scope');
    }
    expect(ops(w)).not.toContain('substrat.export-page');
  });

  it('a reap whose last step failed takes no second backup, names the one it took, and finishes with backup=false (D-71, D-94)', async () => {
    let studio: Error | undefined = new Error('the studio is down');
    const removed: string[] = [];
    const w = world(undefined, {
      sourceBuilds: {
        scopeWorkspace: { assertIdle: async () => undefined, remove: async (_t: string, s: string) => { if (studio) throw studio; removed.push(s); } },
      } as unknown as SourceBuildService,
    });
    const s = await install();
    w.driver.put(store(s, 'GRAPH'), 3);
    await host.admin.admitStudioBuilder!(staff, { tenantId: t, scopeId: scopeId.parse(s), vertical: VERTICAL, versionId: 'v1', issuer: 'https://login.example.test', sub: 'person-1' });
    await host.admin.archiveScope(staff, t, s);
    const reap = (backup: boolean) => w.app.request(`/tenants/${t}/scopes/${s}/reap`, { method: 'POST', headers: auth, body: JSON.stringify({ backup }) });
    expect((await reap(true)).status).toBe(502);
    const listed = async () => (await (await w.app.request(`/tenants/${t}/scopes/${s}/backups`, { headers: auth })).json()) as ScopeBackup[];
    const [first] = await listed();
    expect(w.driver.rowsOf(store(s, 'GRAPH'))).toBe(0);

    studio = undefined;
    const again = await reap(true);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ reason: 'reap_started', backups: [{ scopeId: s, capturedAt: first!.capturedAt }] });
    expect((await reap(false)).status).toBe(200);
    expect(await listed()).toHaveLength(1);
    expect(removed).toEqual([s]);
  });

  it('a reap deletes the studio workspace of a scope whose admission the admin log no longer holds (D-94, K-70)', async () => {
    const removed: string[] = [];
    const w = world(undefined, {
      sourceBuilds: {
        scopeWorkspace: { assertIdle: async () => undefined, remove: async (_t: string, s: string) => void removed.push(s) },
      } as unknown as SourceBuildService,
    });
    const s = await install();
    await host.admin.admitStudioBuilder!(staff, { tenantId: t, scopeId: scopeId.parse(s), vertical: VERTICAL, versionId: 'v1', issuer: 'https://login.example.test', sub: 'person-1' });
    // The admin log's window has pruned the admission's row; the scope's own record of it stays.
    const raw = new Database(join(dir, '_directory.sqlite'));
    expect(raw.prepare("DELETE FROM _substrat_admin_log WHERE scope_id = ? AND action = 'admitStudioBuilder'").run(s).changes).toBe(1);
    raw.close();
    await host.admin.archiveScope(staff, t, s);
    const reaped = await w.app.request(`/tenants/${t}/scopes/${s}/reap`, { method: 'POST', headers: auth, body: JSON.stringify({ backup: false }) });
    expect(reaped.status, await reaped.clone().text()).toBe(200);
    expect(removed).toEqual([s]);
    // The record went with the reap.
    expect(await host.admin.studioAdmission!(staff, t, scopeId.parse(s))).toBeNull();
  });

  it('a reap asked again on a marked scope with no copy taken since its archive names none, and finishes with backup=false (D-71)', async () => {
    const w = world();
    const { s, backup } = await backedUp(w);
    await host.admin.archiveScope(staff, t, s);
    // The first try marked the scope without taking a copy, then failed before the row was reaped. The one there is predates the archive.
    await host.admin.markScopeStoresFenced(staff, t, s);
    const reap = (body: unknown) =>
      w.app.request(`/tenants/${t}/scopes/${s}/reap`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    const before = [...w.objects.keys()].filter((k) => k.startsWith(`scopes/${t}/${s}/`)).length;
    const again = await reap({});
    expect(again.status).toBe(409);
    const said = (await again.json()) as object;
    expect(said).toMatchObject({ reason: 'reap_started' });
    expect(said).not.toHaveProperty('backups');
    const refusal = JSON.stringify(said);
    expect(refusal).toContain('No backup holding all of its data');
    expect(refusal).toContain('backup=false');
    expect(refusal).toContain(`/scopes/${s}/backups`);
    expect([...w.objects.keys()].filter((k) => k.startsWith(`scopes/${t}/${s}/`)).length).toBe(before);
    expect((await reap({ backup: false })).status).toBe(200);
    expect((await host.admin.getScopeRecord(staff, t, s))?.status).toBe('reaped');
    expect(w.objects.has(`scopes/${t}/${s}/${backup.capturedAt}.json`)).toBe(true);
  });

  it('a scope reap asked again with backup:false and no backup target goes on (D-71)', async () => {
    const w = world(undefined, { backups: false });
    const s = await install();
    w.driver.put(store(s, 'GRAPH'), 3);
    await host.admin.archiveScope(staff, t, s);
    await host.admin.markScopeStoresFenced(staff, t, s);
    const res = await w.app.request(`/tenants/${t}/scopes/${s}/reap`, { method: 'POST', headers: auth, body: '{"backup": false}' });
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await host.admin.getScopeRecord(staff, t, s))?.status).toBe('reaped');
  });

  it('a tenant reap with backup asked again after it failed partway backs up the rest and skips the marked scope (D-71)', async () => {
    const w = world();
    const tenant = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: tenant, slug: `reap-${tenant.slice(-8).toLowerCase()}`, name: 'Reap Co' });
    const scopes = [await install(tenant), await install(tenant)];
    for (const s of scopes) w.driver.put(store(s, 'GRAPH', tenant), 3);
    await host.admin.setTenantStatus(staff, tenant, 'deleting');
    // The first scope the reap reaches fails after its backup and its fence: the try stops there.
    let failed: string | undefined;
    const deleteScope = async (_t: string, s: string) => {
      if (failed === undefined) {
        failed = s;
        throw new ControlPlaneError(503, 'the deployment could not delete the scope');
      }
    };
    (w.deployment as unknown as { deleteScope: unknown }).deleteScope = ({ scopeId: s }: { scopeId: string }) => deleteScope(tenant, s);
    const reap = () => w.app.request(`/tenants/${tenant}/reap`, { method: 'POST', headers: auth, body: JSON.stringify({ backup: true }) });
    expect((await reap()).status).toBe(503);
    expect(await host.admin.scopeStoresFencedAt(staff, tenant, scopeId.parse(failed!))).not.toBeNull();
    const backupsOf = (s: string) => [...w.objects.keys()].filter((k) => k.startsWith(`scopes/${tenant}/${s}/`) && /\.json$/.test(k) && !k.slice(`scopes/${tenant}/${s}/`.length).includes('/')).length;
    expect(backupsOf(failed!)).toBe(1);
    const again = await reap();
    expect(again.status, await again.clone().text()).toBe(200);
    // The marked scope keeps the one backup its first try took; the other got its own.
    for (const s of scopes) expect(backupsOf(s)).toBe(1);
    expect((await host.admin.getTenant(staff, tenant))?.status).toBe('reaped');
  });
  /** A move of two pages a request: GRAPH (25 rows, three pages) and DOCS take a job either way. */
  const tight = (): StoreRequestBudget => ({ pages: 2, ms: 60_000, sleep: async () => undefined });
  const takeBackup = (w: ReturnType<typeof world>, s: string, body: unknown = {}) =>
    w.app.request(`/tenants/${t}/scopes/${s}/backups`, { method: 'POST', headers: auth, body: JSON.stringify(body) });

  /** The restore route of an app over `w`'s bucket, driver and jobs, at the tight budget: its store move goes to a job. */
  const tightRestore = (w: ReturnType<typeof world>, s: string, body?: unknown) => {
    const app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { [VERTICAL]: w.deployment as unknown as VerticalClient },
      scopeBackups: createR2BackupStore(w.bucket),
      platformScopeStores: platformOver(w.driver),
      storeDrivers: [graph],
      storeMoveBudget: tight(),
      storeMoveJobs: w.jobs,
    });
    return (capturedAt: string) =>
      app.request(`/tenants/${t}/scopes/${s}/backups/${capturedAt}/restore`, {
        method: 'POST', headers: auth, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
  };

  it('a backup whose stores take more than one request is finished by a job, named by its capture time, and restores through one (#2854)', async () => {
    const w = world(tight(), { jobs: true });
    const s = await install();
    w.driver.put(store(s, 'GRAPH'), 25);
    w.driver.put(store(s, 'DOCS'), 3);
    const started = await takeBackup(w, s);
    expect(started.status).toBe(202);
    const { capturedAt } = (await started.json()) as { capturedAt: string };
    expect(w.objects.has(`scopes/${t}/${s}/${capturedAt}.json`)).toBe(false);
    // A call naming none is answered for the job, rather than starting another.
    expect(((await (await takeBackup(w, s)).json()) as { capturedAt: string }).capturedAt).toBe(capturedAt);

    expect(await w.settle()).toBeGreaterThan(1);
    const done = await takeBackup(w, s, { capturedAt });
    expect(done.status).toBe(201);
    expect(((await done.json()) as ScopeBackup).capturedAt).toBe(capturedAt);
    const manifest = JSON.parse(w.objects.get(`scopes/${t}/${s}/${capturedAt}.json`)!.body) as { storeEntries: { binding: string; entries: number }[] };
    expect(manifest.storeEntries.map((e) => [e.binding, e.entries])).toEqual([['DOCS', 1], ['GRAPH', 3]]);
    expect(w.jobs.jobs.size).toBe(0);
    // Asked again once it was read, the backup is answered from what the store lists.
    expect((await takeBackup(w, s, { capturedAt })).status).toBe(201);

    w.driver.put(store(s, 'GRAPH'), 1);
    const loaded = w.loads.length;
    const staging = await restore(w, s, capturedAt);
    expect(staging.status).toBe(202);
    await w.settle();
    // Staged, and nothing loaded or committed until the call after the job is done.
    expect(w.loads.length).toBe(loaded);
    expect(ops(w)).not.toContain('substrat.commit-stage');
    expect(w.driver.idsOf(store(s, 'GRAPH'))).toHaveLength(1);
    const restored = await restore(w, s, capturedAt);
    expect(restored.status, await restored.clone().text()).toBe(200);
    expect(w.loads.length).toBe(loaded + 1);
    expect(w.driver.idsOf(store(s, 'GRAPH'))).toHaveLength(25);
    expect(w.driver.idsOf(store(s, 'DOCS'))).toHaveLength(3);
    expect(w.jobs.jobs.size).toBe(0);
  });

  it('a restore staging in a job refuses a restore of another backup or of a dump, and its stages left past their age are given up (#2854)', async () => {
    const w = world(undefined, { jobs: true });
    const { s, backup } = await backedUp(w);
    const other = (await (await takeBackup(w, s)).json()) as ScopeBackup;
    const ask = tightRestore(w, s);
    expect((await ask(backup.capturedAt)).status).toBe(202);
    const dump = { tenantId: t, scopeId: s, capturedAt: '2026-01-02T03:04:05.000Z', tables: [customers] };
    for (const refused of [
      await ask(other.capturedAt),
      await w.app.request(`/tenants/${t}/scopes/${s}/restore`, { method: 'POST', headers: auth, body: JSON.stringify(dump) }),
    ]) {
      expect(refused.status).toBe(409);
      expect(JSON.stringify(await refused.json())).toContain(backup.capturedAt);
    }

    await w.settle();
    const [id, job] = [...w.jobs.jobs.entries()][0]!;
    expect(job.status).toBe('done');
    w.jobs.jobs.set(id, { ...job, updatedAt: job.updatedAt - 8 * 3_600_000 });
    const lapsed = await ask(backup.capturedAt);
    expect(lapsed.status).toBe(409);
    expect(JSON.stringify(await lapsed.json())).toMatch(/left too long/);
    expect(w.driver.stageOf(store(s, 'GRAPH'))).toBeUndefined();
    expect(w.driver.stageOf(store(s, 'DOCS'))).toBeUndefined();
    expect(ops(w)).not.toContain('substrat.commit-stage');
    expect(w.jobs.jobs.size).toBe(0);
  });

  it("a job's staged page whose answer was lost starts that store's stage again, and the restore lands whole (#2854)", async () => {
    const w = world(undefined, { jobs: true });
    const { s, backup } = await backedUp(w);
    w.driver.put(store(s, 'GRAPH'), 1);
    const ask = tightRestore(w, s);
    expect((await ask(backup.capturedAt)).status).toBe(202);
    let lost = false;
    w.driver.intercept((call) => {
      if (lost || call.operation !== 'substrat.stage-page' || call.objectName !== store(s, 'GRAPH') || (call.input as { seq: number }).seq !== 1) return undefined;
      lost = true;
      return 'lost';
    });
    await w.settle();
    expect(lost).toBe(true);
    const restored = await ask(backup.capturedAt);
    expect(restored.status, await restored.clone().text()).toBe(200);
    expect(w.driver.idsOf(store(s, 'GRAPH'))).toHaveLength(25);
    expect(w.driver.idsOf(store(s, 'DOCS'))).toHaveLength(3);
  });

  it("a reap's own backup still refuses past the budget, with a job to hand to, and nothing is reaped (#2854)", async () => {
    const w = world(tight(), { jobs: true });
    const s = await install();
    w.driver.put(store(s, 'GRAPH'), 25);
    await host.admin.archiveScope(staff, t, s);
    const res = await w.app.request(`/tenants/${t}/scopes/${s}/reap`, { method: 'POST', headers: auth, body: JSON.stringify({ backup: true }) });
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toMatch(/budget of 2 pages/);
    expect(w.jobs.jobs.size).toBe(0);
    expect((await host.admin.getScopeRecord(staff, t, s))?.status).not.toBe('reaped');
  });

  it('an archive that asks for its copy first, past the budget, is refused as too large and the scope keeps serving', async () => {
    const w = world(tight());
    const s = await install();
    w.driver.put(store(s, 'GRAPH'), 25);
    const res = await w.app.request(`/tenants/${t}/scopes/${s}/archive`, { method: 'POST', headers: auth, body: JSON.stringify({ backup: true }) });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: 'backup_too_large' });
    expect((await host.admin.getScopeRecord(staff, t, s))?.status).toBe('active');
  });

  describe('a reap that asks for the copy job (copyAs: job)', () => {
    const reapAsJob = (w: ReturnType<typeof world>, s: string) =>
      w.app.request(`/tenants/${t}/scopes/${s}/reap`, { method: 'POST', headers: auth, body: JSON.stringify({ copyAs: 'job' }) });
    const statusOf = async (s: string) => (await host.admin.getScopeRecord(staff, t, s))?.status;
    const wipes = (w: ReturnType<typeof world>) => vi.spyOn(w.deployment, 'deleteScope');

    it('answers 202 while the copy is made and wipes nothing, then wipes on the whole copy taken after the archive', async () => {
      const w = world(tight(), { jobs: true });
      const wiped = wipes(w);
      const s = await install();
      w.driver.put(store(s, 'GRAPH'), 25);
      await host.admin.archiveScope(staff, t, s);
      const first = await reapAsJob(w, s);
      expect(first.status).toBe(202);
      const { capturedAt } = (await first.json()) as { capturedAt: string };
      // Asked again while it copies: the same job, no second copy, nothing wiped.
      expect(((await (await reapAsJob(w, s)).json()) as { capturedAt: string }).capturedAt).toBe(capturedAt);
      expect(wiped).not.toHaveBeenCalled();
      expect(await statusOf(s)).toBe('archived');
      await w.settle();
      const done = await reapAsJob(w, s);
      expect(done.status, await done.clone().text()).toBe(200);
      expect(wiped).toHaveBeenCalledTimes(1);
      expect(await statusOf(s)).toBe('reaped');
      const archivedAt = (await host.admin.getScopeRecord(staff, t, s))?.archivedAt;
      expect(capturedAt >= archivedAt!).toBe(true);
      expect(((await done.json()) as { backup: ScopeBackup }).backup.capturedAt).toBe(capturedAt);
    });

    it('with a name still bound, finishes the copy first, then refuses naming it; once unbound the same copy is wiped on', async () => {
      const w = world(tight(), { jobs: true });
      const wiped = wipes(w);
      const s = await install();
      w.driver.put(store(s, 'GRAPH'), 25);
      const hostname = `jobbed-${s.toLowerCase()}.example.com`;
      await host.admin.bindHostname(staff, { hostname, tenantId: t, scopeId: s, surface: 'app', region: null, canonical: true });
      await host.admin.archiveScope(staff, t, s);
      const first = await reapAsJob(w, s);
      expect(first.status).toBe(202);
      const { capturedAt } = (await first.json()) as { capturedAt: string };
      await w.settle();
      const bound = await reapAsJob(w, s);
      expect(bound.status).toBe(409);
      expect(await bound.json()).toMatchObject({ reason: 'names_bound', copyWhole: true });
      expect(wiped).not.toHaveBeenCalled();
      await host.admin.unbindHostname(staff, hostname);
      const done = await reapAsJob(w, s);
      expect(done.status, await done.clone().text()).toBe(200);
      expect(((await done.json()) as { backup: ScopeBackup }).backup.capturedAt).toBe(capturedAt);
      expect(wiped).toHaveBeenCalledTimes(1);
    });

    it('reads the copy back in steps of its own after the last page, and a mismatch found there fails the job with nothing wiped (#4698)', async () => {
      const stepsFor = async (readBackStep: number) => {
        const w = world(tight(), { jobs: true, readBackStep });
        const s = await install();
        w.driver.put(store(s, 'GRAPH'), 25);
        await host.admin.archiveScope(staff, t, s);
        expect((await reapAsJob(w, s)).status).toBe(202);
        const steps = await w.settle();
        const done = await reapAsJob(w, s);
        expect(done.status, await done.clone().text()).toBe(200);
        return steps;
      };
      // One entry a step reads the copy back over more steps than 200 do: the reading is its own step, not part of the last write's.
      expect(await stepsFor(1)).toBeGreaterThan(await stepsFor(200) + 2);

      const w = world(tight(), { jobs: true, readBackStep: 1 });
      const wiped = wipes(w);
      const s = await install();
      w.driver.put(store(s, 'GRAPH'), 25);
      await host.admin.archiveScope(staff, t, s);
      expect((await reapAsJob(w, s)).status).toBe(202);
      // Between the steps, one stored page changes.
      let tampered = false;
      for (let i = 0; i < 200 && [...w.jobs.jobs.values()].some((j) => j.status === 'copying'); i++) {
        await w.jobs.pump();
        const mid = [...w.jobs.jobs.values()].find((j) => j.verified !== undefined);
        if (mid && !tampered) {
          const key = [...w.objects.keys()].find((k) => k.split('/').length > 4);
          if (key) { w.objects.get(key)!.body += ' '; tampered = true; }
        }
      }
      expect(tampered).toBe(true);
      const failed = await reapAsJob(w, s);
      expect(failed.status).toBeGreaterThanOrEqual(400);
      expect(wiped).not.toHaveBeenCalled();
      expect(await statusOf(s)).toBe('archived');
    });

    it('an earlier copy stands in for the reap only if it reads back: a damaged one is not reused and a fresh one is taken (#4698)', async () => {
      const w = world(tight(), { jobs: true });
      const s = await install();
      w.driver.put(store(s, 'GRAPH'), 25);
      await host.admin.archiveScope(staff, t, s);
      expect((await takeBackup(w, s)).status).toBe(202);
      await w.settle();
      const [earlier] = await w.backups.list({ tenantId: t, scopeId: s });
      const manifest = [...w.objects.keys()].find((k) => k.split('/').length === 4)!;
      w.objects.get(manifest)!.body = '{"damaged":';
      const wiped = wipes(w);
      // The finished job's copy is not stood in: the answer is the one for a copy that cannot be used, and nothing is wiped.
      const refused = await reapAsJob(w, s);
      expect(refused.status).toBe(502);
      expect(wiped).not.toHaveBeenCalled();
      const again = await reapAsJob(w, s);
      expect(again.status, await again.clone().text()).toBe(202);
      await w.settle();
      const done = await reapAsJob(w, s);
      expect(done.status, await done.clone().text()).toBe(200);
      const fresh = ((await done.json()) as { backup: ScopeBackup }).backup;
      expect(fresh.capturedAt).not.toBe(earlier!.capturedAt);
      expect(wiped).toHaveBeenCalledTimes(1);
    });

    it('a transient fault in the middle of the read-back goes on from where it was, and a job from before the deploy (no digests) ends refused with nothing wiped', async () => {
      const w = world(tight(), { jobs: true, readBackStep: 1 });
      const wiped = wipes(w);
      const s = await install();
      w.driver.put(store(s, 'GRAPH'), 25);
      await host.admin.archiveScope(staff, t, s);
      expect((await reapAsJob(w, s)).status).toBe(202);
      // Pump until the read-back has begun, then one read fails once: the next step goes on from `verified`.
      let position: number | undefined;
      for (let i = 0; i < 200 && position === undefined; i++) {
        await w.jobs.pump();
        position = [...w.jobs.jobs.values()].find((j) => j.verified)?.verified;
      }
      expect(position).toBeGreaterThan(0);
      let failed = false;
      const realGet = w.bucket.get;
      w.bucket.get = async (key: string) => {
        if (!failed && key.split('/').length > 4) {
          failed = true;
          throw new Error('the bucket did not answer');
        }
        return realGet(key);
      };
      await w.settle();
      expect(failed).toBe(true);
      const done = await reapAsJob(w, s);
      expect(done.status, await done.clone().text()).toBe(200);
      expect(wiped).toHaveBeenCalledTimes(1);

      // A job begun before the deploy wrote its entries with no digest: the read-back refuses it, and nothing is wiped.
      const old = world(tight(), { jobs: true });
      const wipedOld = wipes(old);
      const o = await install();
      old.driver.put(store(o, 'GRAPH'), 25);
      await host.admin.archiveScope(staff, t, o);
      expect((await reapAsJob(old, o)).status).toBe(202);
      for (const obj of old.objects.values()) delete obj.customMetadata?.sha256;
      await old.settle();
      const refused = await reapAsJob(old, o);
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(wipedOld).not.toHaveBeenCalled();
      expect(await statusOf(o)).toBe('archived');
    });

    it('a job that failed wipes nothing and reports the failure; a scope not archived or a tenant reap refuses the option', async () => {
      const w = world(tight(), { jobs: true });
      const wiped = wipes(w);
      const s = await install();
      w.driver.put(store(s, 'GRAPH'), 25);
      expect((await reapAsJob(w, s)).status).toBe(409);
      await host.admin.archiveScope(staff, t, s);
      expect((await reapAsJob(w, s)).status).toBe(202);
      w.driver.intercept((call) => (call.operation === 'substrat.export-page' ? Response.json({ error: { code: 'store_refused', status: 409 } }) : undefined));
      await w.settle();
      const failed = await reapAsJob(w, s);
      expect(failed.status).toBeGreaterThanOrEqual(400);
      expect(wiped).not.toHaveBeenCalled();
      expect(await statusOf(s)).toBe('archived');
      const tenantReap = await w.app.request(`/tenants/${t}/reap`, { method: 'POST', headers: auth, body: JSON.stringify({ copyAs: 'job' }) });
      expect(tenantReap.status).toBe(400);
    });
  });

  const STORES = [{ binding: 'DOCS', driver: 'graph' }, { binding: 'GRAPH', driver: 'graph' }];
  const restoreFrom = (w: ReturnType<typeof world>, into: string, capturedAt: string, body: unknown) =>
    w.app.request(`/tenants/${t}/scopes/${into}/backups/${capturedAt}/restore`, { method: 'POST', headers: auth, body: JSON.stringify(body) });

  it("a fenced scope's backup in pages restores into another scope of the tenant, with the source's erasures replayed (D-69, #2854)", async () => {
    const w = world();
    const { s, backup } = await backedUp(w);
    // Erased in the source after its backup: the backup's store pages still hold the subject.
    await host.admin.shredSubject(staff, t, s, 'n0');
    await host.admin.archiveScope(staff, t, s);
    await host.admin.markScopeStoresFenced(staff, t, s);
    await platformOver(w.driver).fenceStores({ tenantId: t, scopeId: s, vertical: VERTICAL, stores: STORES });
    // The way out the backup's own read names.
    const read = await w.app.request(`/tenants/${t}/scopes/${s}/backups/${backup.capturedAt}`, { headers: auth });
    expect(read.status).toBe(413);
    expect(JSON.stringify(await read.json())).toContain('sourceScopeId');

    const into = await install();
    const loaded = w.loads.length;
    const res = await restoreFrom(w, into, backup.capturedAt, { sourceScopeId: s });
    expect(res.status, await res.clone().text()).toBe(200);
    const answer = (await res.json()) as { restored: string; storeErasuresReplayed?: number };
    expect(answer.restored).toBe(into);
    expect(answer.storeErasuresReplayed).toBeGreaterThan(0);
    expect(w.loads.length).toBe(loaded + 1);
    expect(w.driver.idsOf(store(into, 'GRAPH'))).toEqual(Array.from({ length: 24 }, (_, i) => `n${i + 1}`));
    expect(w.driver.idsOf(store(into, 'DOCS'))).toEqual(['n1', 'n2']);
    // The source is read and never written.
    expect(w.driver.rowsOf(store(s, 'GRAPH'))).toBe(0);
  });

  it('a restore naming another source refuses before anything is staged or loaded: unknown, of another tenant or app, into a fenced scope, or a body it does not take (#2854)', async () => {
    const w = world();
    const { s, backup } = await backedUp(w);
    const otherTenant = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: otherTenant, slug: `paged-other-${otherTenant.toLowerCase()}`, name: 'Other' });
    const foreign = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: otherTenant, scopeId: foreign, vertical: VERTICAL });
    const otherApp = 'notes';
    await host.admin.registerVertical(staff, { slug: otherApp, name: otherApp, source: 'cli' });
    const unlike = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: unlike, vertical: otherApp });
    await host.admin.activateScope(staff, t, unlike);
    const into = await install();
    const closed = await install();
    await host.admin.archiveScope(staff, t, closed);
    await host.admin.markScopeStoresFenced(staff, t, closed);
    w.driver.calls.length = 0;
    const loaded = w.loads.length;
    const cases: [string, Response, number, string][] = [
      ['unknown', await restoreFrom(w, into, backup.capturedAt, { sourceScopeId: ulid() }), 404, 'unknown source scope'],
      ['another tenant', await restoreFrom(w, into, backup.capturedAt, { sourceScopeId: foreign }), 404, 'unknown source scope'],
      ['another app', await restoreFrom(w, unlike, backup.capturedAt, { sourceScopeId: s }), 409, `runs '${otherApp}'`],
      ['fenced destination', await restoreFrom(w, closed, backup.capturedAt, { sourceScopeId: s }), 409, 'a new scope'],
      ['a body it does not take', await restoreFrom(w, into, backup.capturedAt, { source: s }), 400, 'sourceScopeId'],
    ];
    for (const [name, res, status, says] of cases) {
      expect(res.status, name).toBe(status);
      expect(JSON.stringify(await res.json()), name).toContain(says);
    }
    expect(w.driver.calls).toEqual([]);
    expect(w.loads.length).toBe(loaded);
  });

  it("a restore from another scope past the budget is staged by the destination's job, and finishes from the source's backup (#2854)", async () => {
    const w = world(undefined, { jobs: true });
    const { s, backup } = await backedUp(w);
    const into = await install();
    const ask = tightRestore(w, into, { sourceScopeId: s });
    const staging = await ask(backup.capturedAt);
    expect(staging.status, await staging.clone().text()).toBe(202);
    expect([...w.jobs.jobs.values()].map((job) => [job.spec.place.scopeId, job.spec.restore])).toEqual([
      [into, { sourceScopeId: s, capturedAt: backup.capturedAt }],
    ]);
    await w.settle();
    expect(w.driver.idsOf(store(into, 'GRAPH'))).toHaveLength(0);
    const restored = await ask(backup.capturedAt);
    expect(restored.status, await restored.clone().text()).toBe(200);
    expect(w.driver.idsOf(store(into, 'GRAPH'))).toHaveLength(25);
    expect(w.driver.idsOf(store(into, 'DOCS'))).toHaveLength(3);
    expect(w.driver.idsOf(store(s, 'GRAPH'))).toHaveLength(25);
    expect(w.jobs.jobs.size).toBe(0);
  });
});
