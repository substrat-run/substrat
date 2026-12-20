import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
  STORE_DRIVER_PLATFORM_REPOSITORY,
  STORE_SETTINGS_COLUMNS,
  STORE_SETTINGS_TABLE,
  StoreError,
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
  runningStoreSettingsOf,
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
  const customers: ScopeDumpTable = { name: 'customers', ddl: 'CREATE TABLE customers (id TEXT)', columns: ['id'], rows: [['c1']] };
  let dir: string;
  let host: SqliteScopeHost;
  let versionId: string;

  /** A directory of its own: the tenant, and the vertical's one admitted version declaring DOCS and GRAPH. */
  const directory = async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cp-paged-stores-'));
    const host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: t, slug: 'paged-stores-co', name: 'Paged Stores Co' });
    await host.admin.registerVertical(staff, { slug: VERTICAL, name: VERTICAL, source: 'cli' });
    const versionId = ulid();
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
    return { dir, host, versionId };
  };

  beforeAll(async () => {
    ({ dir, host, versionId } = await directory());
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** What the deployment was asked to load, and a switch to make its load refuse. */
  const world = (budget?: StoreRequestBudget, opts: { backups?: boolean; jobs?: boolean; sourceBuilds?: SourceBuildService } = {}) => {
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
    const jobs = memoryStoreMoveJobs({ stores: platformOver(driver), backups }, { stepMs: 0 });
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
    return { app, driver, deployment, loads, bucket, objects, jobs, settle };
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

  it('a scope reap asked again with no backup asked for and no backup target goes on (D-71)', async () => {
    const w = world(undefined, { backups: false });
    const s = await install();
    w.driver.put(store(s, 'GRAPH'), 3);
    await host.admin.archiveScope(staff, t, s);
    await host.admin.markScopeStoresFenced(staff, t, s);
    const res = await w.app.request(`/tenants/${t}/scopes/${s}/reap`, { method: 'POST', headers: auth, body: '{}' });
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
      // No release of the driver is known to run, so every store is staged without the reserved settings table (D-100).
      [into, { sourceScopeId: s, capturedAt: backup.capturedAt, settingsDropped: ['DOCS', 'GRAPH'] }],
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

  /**
   * D-100: a restore stages the reserved settings table into a store only while every release its
   * driver's scripts may run records a settings fact; otherwise the table is dropped from the stage
   * and the restore goes on. These move the driver's releases, so they run over a directory of their
   * own, and the suite's other restores still find none known.
   */
  describe('the reserved settings table through a restore, by the release the store runs (D-100)', () => {
    let suite: { dir: string; host: SqliteScopeHost; versionId: string };
    beforeAll(async () => {
      suite = { dir, host, versionId };
      ({ dir, host, versionId } = await directory());
    });
    afterAll(async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
      ({ dir, host, versionId } = suite);
    });
    const documents: ScopeDumpTable = {
      name: STORE_SETTINGS_TABLE,
      ddl: `CREATE TABLE ${STORE_SETTINGS_TABLE} (namespace TEXT PRIMARY KEY, document TEXT NOT NULL)`,
      columns: [...STORE_SETTINGS_COLUMNS],
      rows: [['index', '{"ok":true}']],
    };
    const nodes: ScopeDumpTable = { name: 'nodes', ddl: 'graph nodes', columns: ['id', 'pad'], rows: Array.from({ length: 25 }, (_, i) => [`n${i}`, 'x']) };
    const sha = (c: string) => c.repeat(64);
    /** A release of `driver`, stored and approved with `settings` as its settings fact (none when left out). */
    const approve = async (driver: string, sha256: string, settings?: string[]) => {
      await host.admin.recordStoreDriverRelease(staff, { driver, sha256, sourceCommit: 'c'.repeat(40) });
      await host.admin.approveStoreDriverRelease(staff, {
        driver, sha256, reason: 'Reviewed the release bundle and migration',
        sourceReferences: [{ repository: STORE_DRIVER_PLATFORM_REPOSITORY, commit: 'c'.repeat(40) }],
        isolationReview: {
          separateScriptPerTenant: { met: false, evidence: 'One script per vertical today' },
          noOutboundAccess: { met: false, evidence: 'Network access is not isolated yet' },
          envelopeVerifiedOutsideDriver: { met: true, evidence: 'Verifier is outside the bundle' },
          envelopeChecked: { checked: true, evidence: 'Read the envelope path' },
          reservedOperationsChecked: { checked: true, evidence: 'Read every reserved operation' },
          noModuleStateChecked: { checked: true, evidence: 'Read the modules' },
        },
        schema: 0, className: 'Store', operations: [], ...(settings ? { settings } : {}),
      });
    };
    /** Begins a rollout of `sha256` under a hold of its own; the answer ends it. */
    const begin = async (driver: string, sha256: string) => {
      const holder = ulid();
      expect(await host.admin.holdStoreDriver(staff, { driver, holder, mode: 'exclusive', ttlMs: 60_000 })).toBe(true);
      const row = await host.admin.beginStoreDriverRollout(staff, { driver, sha256, action: 'rollout', holder });
      return async (state: 'good' | 'failed') => {
        await host.admin.finishStoreDriverRollout(staff, { driver, seq: row.seq, holder, state, detail: null });
        await host.admin.releaseStoreDriverHold(staff, { driver, holder });
      };
    };
    /** A scope whose GRAPH store holds 25 rows and a settings document, and DOCS 3 rows, backed up. */
    const withDocuments = async (w: ReturnType<typeof world>) => {
      const s = await install();
      w.driver.load(store(s, 'GRAPH'), [nodes, documents]);
      w.driver.put(store(s, 'DOCS'), 3);
      const taken = await w.app.request(`/tenants/${t}/scopes/${s}/backups`, { method: 'POST', headers: auth });
      expect(taken.status).toBe(201);
      const { capturedAt } = (await taken.json()) as ScopeBackup;
      // The store loses everything, so only the restore can bring the table back.
      w.driver.load(store(s, 'GRAPH'), []);
      return { s, capturedAt };
    };
    const settingsOf = (w: ReturnType<typeof world>, s: string) => w.driver.tablesOf(store(s, 'GRAPH')).find((x) => x.name === STORE_SETTINGS_TABLE)?.rows;

    it('carries the table while the release takes settings, and drops it while none or an unfinished rollout records no fact', async () => {
      const w = world();
      const { s, capturedAt } = await withDocuments(w);
      const dropped: (string[] | null)[] = [];
      const restored = async () => {
        w.driver.load(store(s, 'GRAPH'), []);
        const res = await restore(w, s, capturedAt);
        expect(res.status, await res.clone().text()).toBe(200);
        dropped.push(((await res.json()) as { settingsDropped?: string[] }).settingsDropped ?? null);
        // The other tables arrive whole either way.
        expect(w.driver.idsOf(store(s, 'GRAPH'))).toHaveLength(25);
        expect(w.driver.idsOf(store(s, 'DOCS'))).toHaveLength(3);
        return settingsOf(w, s);
      };
      // No release is known to run: the table is dropped.
      expect(await restored()).toBeUndefined();
      // The release running records no settings fact: dropped too.
      await approve('graph', sha('h'));
      await (await begin('graph', sha('h')))('good');
      expect(await restored()).toBeUndefined();
      await approve('graph', sha('a'), ['index']);
      await (await begin('graph', sha('a')))('good');
      expect(await restored()).toEqual(documents.rows);
      // While a rollout to a release with no fact is unfinished, a script may run either.
      await approve('graph', sha('b'));
      const end = await begin('graph', sha('b'));
      expect(await restored()).toBeUndefined();
      // A failed rollout leaves the release that takes settings running alone.
      await end('failed');
      expect(await restored()).toEqual(documents.rows);
      // The answer and the audit row name the stores staged without the table, and say nothing when none was.
      const both = ['DOCS', 'GRAPH'];
      expect(dropped).toEqual([both, both, null, both, null]);
      const audited = (await host.admin.auditLog(staff, { scopeId: scopeId.parse(s) }))
        .filter((r) => r.action === 'restoreScope')
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .map((r) => (r.after as { settingsDropped?: string[] }).settingsDropped ?? null);
      expect(audited).toEqual(dropped);
    });

    it('refuses, with every stage discarded and nothing loaded, a restore whose store moved to a release without the fact while it staged', async () => {
      await approve('graph', sha('i'), ['index']);
      await (await begin('graph', sha('i')))('good');
      const w = world();
      const { s, capturedAt } = await withDocuments(w);
      // The store holds its rows again, so a refusal that changed nothing leaves them.
      w.driver.load(store(s, 'GRAPH'), [nodes]);
      await approve('graph', sha('j'));
      // A rollout to a release with no fact begins while GRAPH's first page is staged.
      let rolled: (() => Promise<void>) | undefined;
      w.driver.before(async (call) => {
        if (rolled || call.operation !== 'substrat.stage-page' || call.objectName !== store(s, 'GRAPH')) return;
        const end = await begin('graph', sha('j'));
        rolled = () => end('good');
      });
      const loaded = w.loads.length;
      const refused = await restore(w, s, capturedAt);
      expect(refused.status).toBe(409);
      expect(JSON.stringify(await refused.json())).toMatch(/the store's release changed while the restore ran \(DOCS, GRAPH\); restore again/);
      expect(w.driver.calls.map((c) => c.operation)).not.toContain('substrat.commit-stage');
      expect(w.driver.stageOf(store(s, 'GRAPH'))).toBeUndefined();
      expect(w.driver.stageOf(store(s, 'DOCS'))).toBeUndefined();
      expect(w.loads.length).toBe(loaded);
      expect(w.driver.idsOf(store(s, 'GRAPH'))).toHaveLength(25);
      expect(settingsOf(w, s)).toBeUndefined();
      // Once it is done, the same restore again drops the table.
      w.driver.before(undefined);
      await rolled!();
      expect((await restore(w, s, capturedAt)).status).toBe(200);
      expect(settingsOf(w, s)).toBeUndefined();
    });

    it('a restore staged by a job drops the table on the pages the job stages too, and carries it while the release takes settings', async () => {
      await approve('graph', sha('g'), ['index']);
      await (await begin('graph', sha('g')))('good');
      const w = world(undefined, { jobs: true });
      const { s, capturedAt } = await withDocuments(w);
      const ask = tightRestore(w, s);
      const restoredByJob = async (dropped: string[]) => {
        w.driver.load(store(s, 'GRAPH'), []);
        expect((await ask(capturedAt)).status).toBe(202);
        expect([...w.jobs.jobs.values()].map((job) => job.spec.restore?.settingsDropped)).toEqual([dropped]);
        await w.settle();
        const res = await ask(capturedAt);
        expect(res.status, await res.clone().text()).toBe(200);
        expect(w.driver.idsOf(store(s, 'GRAPH'))).toHaveLength(25);
        expect(w.jobs.jobs.size).toBe(0);
        return settingsOf(w, s);
      };
      expect(await restoredByJob([])).toEqual(documents.rows);
      // A release with no fact becomes current while the job stages: the call that would commit refuses.
      await approve('graph', sha('c'));
      w.driver.load(store(s, 'GRAPH'), []);
      expect((await ask(capturedAt)).status).toBe(202);
      await (await begin('graph', sha('c')))('good');
      await w.settle();
      const refused = await ask(capturedAt);
      expect(refused.status).toBe(409);
      expect(JSON.stringify(await refused.json())).toMatch(/the store's release changed while the restore ran \(DOCS, GRAPH\); restore again/);
      expect(w.driver.stageOf(store(s, 'GRAPH'))).toBeUndefined();
      expect(w.driver.stageOf(store(s, 'DOCS'))).toBeUndefined();
      expect(w.driver.idsOf(store(s, 'GRAPH'))).toHaveLength(0);
      expect(w.jobs.jobs.size).toBe(0);
      // GRAPH's documents are on its last page, which the job stages.
      expect(await restoredByJob(['DOCS', 'GRAPH'])).toBeUndefined();
    });

    it("refuses a restore whose settings rows a write would be refused for, naming the store and the namespace, on the route and in a job alike", async () => {
      await approve('graph', sha('k'), ['index']);
      await (await begin('graph', sha('k')))('good');
      const w = world(undefined, { jobs: true });
      const s = await install();
      w.driver.load(store(s, 'GRAPH'), [nodes]);
      // 33 levels: one past what a write may send.
      const bad: ScopeDumpTable = { ...documents, rows: [['index', '{"a":'.repeat(32) + '{}' + '}'.repeat(32)]] };
      const loaded = w.loads.length;
      const refusedWith = async (res: Response) => {
        expect(res.status, await res.clone().text()).toBe(422);
        expect(JSON.stringify(await res.json())).toContain(
          `scope store 'GRAPH' holds a ${STORE_SETTINGS_TABLE} row for the namespace 'index' whose document is refused: a settings document nests no deeper than 32 levels`,
        );
        expect(ops(w)).not.toContain('substrat.commit-stage');
        expect(w.driver.stageOf(store(s, 'GRAPH'))).toBeUndefined();
        expect(w.driver.idsOf(store(s, 'GRAPH'))).toHaveLength(25);
        expect(settingsOf(w, s)).toBeUndefined();
        expect(w.loads.length).toBe(loaded);
      };
      // An uploaded dump: refused before its one page is staged.
      const dump = {
        tenantId: t, scopeId: s, capturedAt: '2026-01-02T03:04:05.000Z', tables: [customers],
        stores: [{ binding: 'GRAPH', driver: 'graph', tables: [nodes, bad] }],
      };
      await refusedWith(await w.app.request(`/tenants/${t}/scopes/${s}/restore`, { method: 'POST', headers: auth, body: JSON.stringify(dump) }));
      expect(ops(w)).not.toContain('substrat.stage-page');
      // A backup whose documents are on its last page, staged by a job: the job fails at that page,
      // and the call that would commit answers the same refusal.
      w.driver.load(store(s, 'GRAPH'), [nodes, bad]);
      const taken = await w.app.request(`/tenants/${t}/scopes/${s}/backups`, { method: 'POST', headers: auth });
      expect(taken.status).toBe(201);
      const { capturedAt } = (await taken.json()) as ScopeBackup;
      w.driver.load(store(s, 'GRAPH'), [nodes]);
      const ask = tightRestore(w, s);
      expect((await ask(capturedAt)).status).toBe(202);
      await w.settle();
      expect(ops(w)).toContain('substrat.stage-page');
      await refusedWith(await ask(capturedAt));
      expect(w.jobs.jobs.size).toBe(0);
    });

    it('answers the namespaces every release a driver may run takes, or none when one records no fact', async () => {
      const driver = 'settings-graph';
      expect(await runningStoreSettingsOf(host.admin, staff, driver)).toBeNull();
      await approve(driver, sha('d'), ['cap', 'index']);
      await (await begin(driver, sha('d')))('good');
      expect(await runningStoreSettingsOf(host.admin, staff, driver)).toEqual(['cap', 'index']);
      await approve(driver, sha('e'), ['index', 'other']);
      const toE = await begin(driver, sha('e'));
      expect(await runningStoreSettingsOf(host.admin, staff, driver)).toEqual(['index']);
      await toE('good');
      expect(await runningStoreSettingsOf(host.admin, staff, driver)).toEqual(['index', 'other']);
      await approve(driver, sha('f'), []);
      const toF = await begin(driver, sha('f'));
      expect(await runningStoreSettingsOf(host.admin, staff, driver)).toEqual([]);
      await toF('failed');
      expect(await runningStoreSettingsOf(host.admin, staff, driver)).toEqual(['index', 'other']);
    });

    it('refuses (503) when a read of the releases fails, and throws any other fault as it is', async () => {
      const failing = (error: Error) => ({ ...host.admin, storeDriverState: async () => { throw error; } }) as typeof host.admin;
      for (const error of [new ControlPlaneError(503, 'directory unavailable'), new StoreError({ code: 'unavailable', status: 503 })]) {
        const refused = await runningStoreSettingsOf(failing(error), staff, 'graph').then(() => undefined, (e: unknown) => e);
        expect(refused).toBeInstanceOf(ControlPlaneError);
        expect((refused as ControlPlaneError).status).toBe(503);
      }
      const fault = new TypeError('a fault');
      expect(await runningStoreSettingsOf(failing(fault), staff, 'graph').then(() => undefined, (e: unknown) => e)).toBe(fault);
    });
  });
});
