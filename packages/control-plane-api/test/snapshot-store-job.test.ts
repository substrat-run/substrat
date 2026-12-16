import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import {
  platformActorId,
  scopeId,
  STORE_SETTINGS_COLUMNS,
  STORE_SETTINGS_TABLE,
  tenantId,
  type ScopeDumpTable,
  type ScopeId,
  type StoreDriverRegistration,
  type TenantId,
} from '@substrat-run/contracts';
import {
  advanceStoreMoveJob,
  createControlPlaneApi,
  createR2BackupStore,
  DEV_ACTOR_HEADER,
  memoryStoreMoveJobs,
  snapshotStoreJobStarts,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { newStoreMovePlan, type StoreRequestBudget } from '../src/store-move.js';
import { newStoreMoveJob, storeMoveJobId } from '../src/store-move-job.js';
import { fakeBucket } from './fake-r2-bucket.js';
import { fakeStoreDriver, platformOver, storeObject } from './helpers/store-fakes.js';

/**
 * A snapshot whose stores take more than one request's budget goes on in a store job (D-69, #2854),
 * behind `snapshotStoreJobs`, off by default. The fork stays `provisioning` with its stores staged
 * until the call naming it commits them, replays the source's erasures and activates it on the version
 * pinned when it started. The driver cuts a page at 10 rows and the budget is two pages, so a GRAPH
 * store of 25 rows always hands off.
 */
describe('a snapshot past the store budget goes on in a job, when switched on (#2854)', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const u = tenantId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const VERTICAL = 'snapdocs';
  const graph: StoreDriverRegistration = { driver: 'graph', isolationBasis: { kind: 'writtenInRepo' }, dumpPageMaxBytes: 900_000 };
  const tight: StoreRequestBudget = { pages: 2, ms: 60_000, sleep: async () => undefined };
  let dir: string;
  let host: SqliteScopeHost;
  let versionId: string;

  const publish = async (): Promise<string> => {
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id,
      verticalSlug: VERTICAL,
      version: `1.0.${id.toLowerCase()}`,
      manifestDigest: `m-${id}`,
      permissionDigest: 'p',
      migrationDigest: 'g',
      deploymentRef: `${VERTICAL}-${id.toLowerCase()}`,
      manifestJson: JSON.stringify({
        version: '1.0.0',
        entry: 'index.js',
        compatibilityDate: '2026-07-01',
        registry: { permissions: [], roles: [], entityGrants: [] },
        digests: { manifest: 'm', permission: 'p', migration: 'g' },
        scopeStores: [{ binding: 'DOCS', driver: 'graph' }, { binding: 'GRAPH', driver: 'graph' }],
      }),
    });
    await host.admin.admitVersion(staff, id);
    return id;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-snapshot-store-job-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: t, slug: 'snapshot-jobs-co', name: 'Snapshot Jobs Co' });
    await host.admin.createTenant(staff, { id: u, slug: 'snapshot-jobs-other', name: 'Other Co' });
    await host.admin.registerVertical(staff, { slug: VERTICAL, name: VERTICAL, source: 'cli' });
    versionId = await publish();
  });

  afterEach(() => void vi.restoreAllMocks());

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** `switched`: the start opt-in (`true` by default); `jobs: false`: a control plane with no job store; `scripts`: each version has its own script, so a fork's bytes are a recorded move. */
  const world = (opts: { switched?: boolean | ((tenantId: TenantId, app: string) => boolean); jobs?: false; scripts?: true } = {}) => {
    const deployment = { snapshotScope: async () => ({ tables: 1 }) };
    const driver = fakeStoreDriver({ pageRows: 10 });
    const { bucket } = fakeBucket();
    const backups = createR2BackupStore(bucket);
    // `stepMs: 0`: a job step moves one page, so a job takes several steps.
    const jobs = memoryStoreMoveJobs({ stores: platformOver(driver), backups, ...(opts.scripts ? { admin: host.admin } : {}) }, { stepMs: 0 });
    const app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { [VERTICAL]: deployment as unknown as VerticalClient },
      ...(opts.scripts ? { resolveVerticalVersion: async () => deployment as unknown as VerticalClient, resolveVerticalRef: async () => deployment as unknown as VerticalClient } : {}),
      scopeBackups: backups,
      platformScopeStores: platformOver(driver),
      storeDrivers: [graph],
      storeMoveBudget: tight,
      ...(opts.jobs === false ? {} : { storeMoveJobs: jobs }),
      ...(opts.switched === false ? {} : { snapshotStoreJobs: opts.switched ?? true }),
    });
    const settle = async (): Promise<void> => {
      for (let steps = 0; [...jobs.jobs.values()].some((job) => job.status === 'copying'); steps++) {
        if (steps > 200) throw new Error('a store job did not end');
        await jobs.pump();
      }
    };
    return { app, driver, jobs, settle };
  };
  type World = ReturnType<typeof world>;

  const install = async (tenant: TenantId = t): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: VERTICAL });
    await host.admin.activateScope(staff, tenant, s);
    await host.admin.bindScopeVersion(staff, tenant, s, versionId);
    return s;
  };
  const store = (s: string, binding: string, tenant: string = t) => storeObject(tenant, VERTICAL, s, binding);
  const snapshot = (w: World, s: string, body: unknown = {}, tenant: string = t) =>
    w.app.request(`/tenants/${tenant}/scopes/${s}/snapshots`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
  /** A source whose GRAPH store holds 25 rows (n0…n24) and DOCS 3, and a snapshot of it handed to a job. */
  const started = async (w: World) => {
    const s = await install();
    w.driver.put(store(s, 'GRAPH'), 25);
    w.driver.put(store(s, 'DOCS'), 3);
    const res = await snapshot(w, s);
    expect(res.status, await res.clone().text()).toBe(202);
    const { snapshotId: fork } = (await res.json()) as { snapshotId: ScopeId };
    return { s, fork };
  };
  const status = (w: World, s: string, fork: string, tenant: string = t) =>
    w.app.request(`/tenants/${tenant}/scopes/${s}/snapshots/${fork}/status`, { headers: auth });
  const statusOf = async (s: string) => (await host.admin.getScopeRecord(staff, t, s as ScopeId))?.status;

  it('switched off, a snapshot past the budget still refuses with a job store to hand to, and starts no job', async () => {
    const w = world({ switched: false });
    const s = await install();
    w.driver.put(store(s, 'GRAPH'), 25);
    const refused = await snapshot(w, s);
    expect(refused.status).toBe(409);
    expect(JSON.stringify(await refused.json())).toMatch(/budget of 2 pages/);
    expect(w.jobs.jobs.size).toBe(0);
    expect(w.driver.callsOf('substrat.commit-stage')).toBe(0);
  });

  it('switched on, the fork stays unrouted with its stores staged until the call naming it finishes it on the pinned version, with the source erasure made meanwhile replayed', async () => {
    const w = world();
    const { s, fork } = await started(w);
    // Asked for with no expiry, it carries one for as long as it is half-made.
    expect(await host.admin.getScopeRecord(staff, t, fork)).toMatchObject({ status: 'provisioning', expiresAt: expect.any(String) });
    const [job] = [...w.jobs.jobs.values()];
    expect(job?.spec).toMatchObject({ kind: 'store-snapshot', place: { tenantId: t, scopeId: fork }, snapshot: { sourceScopeId: s, versionId } });
    // Asked while it stages: where it got to, and nothing finished.
    expect((await snapshot(w, s, { snapshotId: fork })).status).toBe(202);

    // Meanwhile the source is erased for one subject and moved to another version.
    await host.admin.shredSubject(staff, t, s, 'n0');
    await host.admin.bindScopeVersion(staff, t, s, await publish());
    await w.settle();
    expect(await statusOf(fork)).toBe('provisioning');
    expect(w.driver.idsOf(store(fork, 'GRAPH'))).toEqual([]);
    expect(w.driver.stageOf(store(fork, 'GRAPH'))).toBeDefined();
    expect(w.driver.callsOf('substrat.commit-stage')).toBe(0);

    const done = await snapshot(w, s, { snapshotId: fork });
    expect(done.status, await done.clone().text()).toBe(201);
    const answer = (await done.json()) as { id: string; status: string; verticalVersionId: string; storeErasuresReplayed?: number };
    expect(answer).toMatchObject({ id: fork, status: 'active', verticalVersionId: versionId, expiresAt: null });
    expect(answer.storeErasuresReplayed).toBeGreaterThan(0);
    expect(w.driver.idsOf(store(fork, 'GRAPH'))).toEqual(Array.from({ length: 24 }, (_, i) => `n${i + 1}`));
    expect(w.driver.idsOf(store(fork, 'DOCS'))).toEqual(['n1', 'n2']);
    expect(w.jobs.jobs.size).toBe(0);
    // Asked again once finished, the fork is answered as it stands.
    expect((await snapshot(w, s, { snapshotId: fork })).status).toBe(201);
  });

  /** `step` fails once: before it wrote anything, or with only its answer lost. */
  const failOnce = (step: 'bindScopeVersion' | 'setScopeServingRef' | 'setScopeExpiresAt' | 'activateScope', applied: boolean) => {
    const real = host.admin[step].bind(host.admin) as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(host.admin, step).mockImplementationOnce(async (...args: unknown[]) => {
      if (applied) await real(...args);
      throw new Error('the directory did not answer');
    });
  };
  const halfMade = { status: 'provisioning', expiresAt: expect.any(String) };

  it.each([
    ['bindScopeVersion', false], ['setScopeServingRef', false], ['setScopeExpiresAt', false], ['setScopeExpiresAt', true], ['activateScope', false],
  ] as const)('a kept snapshot whose finish failed at %s (applied: %s) is half-made, still expires, and is never answered as finished', async (step, applied) => {
    const w = world({ scripts: true });
    const { s, fork } = await started(w);
    await w.settle();
    failOnce(step, applied);
    expect((await snapshot(w, s, { snapshotId: fork })).status).toBeGreaterThanOrEqual(500);
    expect(await host.admin.getScopeRecord(staff, t, fork)).toMatchObject(halfMade);
    expect((await snapshot(w, s, { snapshotId: fork })).status).toBe(404);
  });

  it('a kept snapshot that became active is finished and has no expiry, though the answer was lost or its job could not be forgotten', async () => {
    const w = world({ scripts: true });
    const lost = await started(w);
    await w.settle();
    failOnce('activateScope', true);
    expect((await snapshot(w, lost.s, { snapshotId: lost.fork })).status).toBeGreaterThanOrEqual(500);
    const held = await started(w);
    await w.settle();
    vi.spyOn(w.jobs, 'forget').mockRejectedValueOnce(new Error('the job store did not answer'));
    expect((await snapshot(w, held.s, { snapshotId: held.fork })).status).toBe(201);
    expect(w.jobs.jobs.size).toBe(1);
    for (const { s, fork } of [lost, held]) {
      const again = await snapshot(w, s, { snapshotId: fork });
      expect(again.status, await again.clone().text()).toBe(201);
      expect(await again.json()).toMatchObject({ id: fork, status: 'active', verticalVersionId: versionId, expiresAt: null });
    }
    expect(w.jobs.jobs.size).toBe(0);
  });

  it('a request that died between clearing the expiry and activating is given up by the next call, which puts the expiry back', async () => {
    const w = world({ scripts: true });
    const { s, fork } = await started(w);
    await w.settle();
    const move = [...w.jobs.jobs.values()][0]!.spec.snapshot!.move!;
    await host.admin.bindScopeVersion(staff, t, fork, versionId);
    await host.admin.setScopeServingRef(staff, t, fork, move.servingRef, { confirmMove: { moveId: move.moveId, source: 'retained' } });
    await host.admin.setScopeExpiresAt(staff, t, fork, null);
    expect((await snapshot(w, s, { snapshotId: fork })).status).toBe(409);
    expect(await host.admin.getScopeRecord(staff, t, fork)).toMatchObject(halfMade);
    expect((await snapshot(w, s, { snapshotId: fork })).status).toBe(404);
  });

  it('a kept snapshot taken in one request is active with no expiry, or half-made with one', async () => {
    const w = world({ scripts: true });
    const forkOf = async (s: string) => (await host.admin.listScopes(staff, { tenantId: t })).find((scope) => scope.forkedFrom === s);
    const whole = await install();
    expect((await snapshot(w, whole)).status).toBe(201);
    expect(await forkOf(whole)).toMatchObject({ status: 'active', expiresAt: null });
    const cut = await install();
    failOnce('activateScope', false);
    expect((await snapshot(w, cut)).status).toBeGreaterThanOrEqual(500);
    expect(await forkOf(cut)).toMatchObject(halfMade);
  });

  it('a job refused part-way drops every stage it made, answers its refusal once, leaves the fork unrouted, and a new snapshot starts afresh', async () => {
    const w = world();
    const s = await install();
    w.driver.put(store(s, 'GRAPH'), 25);
    w.driver.put(store(s, 'DOCS'), 3);
    let fork = '';
    w.driver.intercept((call) => call.operation === 'substrat.stage-page' && call.objectName === store(fork, 'GRAPH') && (call.input as { seq: number }).seq === 2
      ? Response.json({ error: { code: 'validation_failed', status: 422 } })
      : undefined);
    const res = await snapshot(w, s);
    expect(res.status).toBe(202);
    fork = ((await res.json()) as { snapshotId: string }).snapshotId;
    await w.settle();
    expect([...w.jobs.jobs.values()][0]?.status).toBe('failed');
    expect(w.driver.stageOf(store(fork, 'GRAPH'))).toBeUndefined();
    expect(w.driver.stageOf(store(fork, 'DOCS'))).toBeUndefined();

    const refused = await snapshot(w, s, { snapshotId: fork });
    expect(refused.status).toBe(422);
    expect(w.jobs.jobs.size).toBe(0);
    expect(await statusOf(fork)).toBe('provisioning');
    expect(w.driver.callsOf('substrat.commit-stage')).toBe(0);
    expect((await snapshot(w, s, { snapshotId: fork })).status).toBe(404);

    w.driver.intercept(() => undefined);
    const again = await snapshot(w, s);
    expect(again.status).toBe(202);
    expect(((await again.json()) as { snapshotId: string }).snapshotId).not.toBe(fork);
  });

  it('a job whose source holds a settings row a write would be refused for fails at that page without a retry, naming the store and the namespace (D-100)', async () => {
    const w = world();
    const s = await install();
    // 33 levels: one past what a write may send.
    const refused: ScopeDumpTable = {
      name: STORE_SETTINGS_TABLE,
      ddl: `CREATE TABLE ${STORE_SETTINGS_TABLE} (namespace TEXT PRIMARY KEY, document TEXT NOT NULL)`,
      columns: [...STORE_SETTINGS_COLUMNS],
      rows: [['index', '{"a":'.repeat(32) + '{}' + '}'.repeat(32)]],
    };
    w.driver.put(store(s, 'GRAPH'), 25);
    w.driver.load(store(s, 'GRAPH'), [...w.driver.tablesOf(store(s, 'GRAPH')), refused]);
    w.driver.put(store(s, 'DOCS'), 3);
    const res = await snapshot(w, s);
    expect(res.status).toBe(202);
    const fork = ((await res.json()) as { snapshotId: string }).snapshotId;
    await w.settle();
    const message = `scope store 'GRAPH': substrat.stage-page refused a page that holds a ${STORE_SETTINGS_TABLE} row for the namespace 'index' whose document is refused: a settings document nests no deeper than 32 levels. Nothing was sent.`;
    expect([...w.jobs.jobs.values()].map((job) => [job.status, job.faults, job.error])).toEqual([['failed', 0, { status: 422, message }]]);
    expect(w.driver.stageOf(store(fork, 'GRAPH'))).toBeUndefined();
    expect(w.driver.stageOf(store(fork, 'DOCS'))).toBeUndefined();
    const answered = await snapshot(w, s, { snapshotId: fork });
    expect(answered.status).toBe(422);
    expect(JSON.stringify(await answered.json())).toContain(message);
    expect(w.driver.callsOf('substrat.commit-stage')).toBe(0);
  });

  it('a done job left past its stages\' age is given up: its stages dropped, nothing committed, the fork never activated', async () => {
    const w = world();
    const { s, fork } = await started(w);
    await w.settle();
    const [id, job] = [...w.jobs.jobs.entries()][0]!;
    w.jobs.jobs.set(id, { ...job, updatedAt: job.updatedAt - 8 * 3_600_000 });
    const lapsed = await snapshot(w, s, { snapshotId: fork });
    expect(lapsed.status).toBe(409);
    expect(JSON.stringify(await lapsed.json())).toMatch(/left too long/);
    expect(w.driver.stageOf(store(fork, 'GRAPH'))).toBeUndefined();
    expect(w.driver.stageOf(store(fork, 'DOCS'))).toBeUndefined();
    expect(w.driver.callsOf('substrat.commit-stage')).toBe(0);
    expect(await statusOf(fork)).toBe('provisioning');
    expect(w.jobs.jobs.size).toBe(0);
  });

  it('a fork is unknown under another source scope or another tenant, and the job is left as it was', async () => {
    const w = world();
    const { fork } = await started(w);
    const other = await install();
    const elsewhere = await install(u);
    for (const res of [await snapshot(w, other, { snapshotId: fork }), await snapshot(w, elsewhere, { snapshotId: fork }, u)]) {
      expect(res.status).toBe(404);
    }
    expect((await snapshot(w, other, { snapshotId: scopeId.parse(ulid()) })).status).toBe(404);
    expect([...w.jobs.jobs.values()].map((job) => job.status)).toEqual(['copying']);
  });

  describe('a snapshot starts in a job only for an exact tenant and app pair, and a pair taken out strands nothing (#2854)', () => {
    /** A source of tenant `tenant` whose GRAPH store is past the budget. */
    const big = async (w: World, tenant: TenantId = t) => {
      const s = await install(tenant);
      w.driver.put(store(s, 'GRAPH', tenant), 25);
      return s;
    };
    const forksOf = async (w: World, s: string, tenant: string = t) =>
      ((await (await w.app.request(`/tenants/${tenant}/scopes/${s}/snapshots`, { headers: auth })).json()) as unknown[]).length;

    it('starts for the pair it names, and refuses as before for the app under another tenant, another app, a refused value and none', async () => {
      const w = world({ switched: snapshotStoreJobStarts(`${t}:${VERTICAL}`) });
      expect((await snapshot(w, await big(w))).status).toBe(202);
      const elsewhere = await big(w, u);
      expect((await snapshot(w, elsewhere, {}, u)).status).toBe(409);
      expect(w.jobs.jobs.size).toBe(1);
      for (const setting of [`${t}:otherapp`, `${t}:${VERTICAL},all`, `${t}:${VERTICAL},${u}`, undefined]) {
        const off = world({ switched: snapshotStoreJobStarts(setting, () => undefined) });
        const s = await big(off);
        expect((await snapshot(off, s)).status).toBe(409);
        expect(off.jobs.jobs.size).toBe(0);
        // As switched off: refused with nothing staged or committed (the provisioning row is the GC sweep's).
        expect(off.driver.callsOf('substrat.commit-stage')).toBe(0);
      }
    });

    it('with starts off, a call naming a fork no job is making is unknown and takes no snapshot', async () => {
      const w = world({ switched: false });
      const s = await big(w);
      expect((await snapshot(w, s, { snapshotId: scopeId.parse(ulid()) })).status).toBe(404);
      expect(await forksOf(w, s)).toBe(0);
      expect(w.jobs.jobs.size).toBe(0);
    });

    it('a pair taken out while its job runs: the job is still read, continued and finished, no new one starts, and its fork stays its source\'s', async () => {
      let starts = snapshotStoreJobStarts(`${t}:${VERTICAL}`);
      const w = world({ switched: (tenantId, app) => starts(tenantId, app) });
      const { s, fork } = await started(w);
      starts = snapshotStoreJobStarts(undefined);

      expect((await (await status(w, s, fork)).json()) as object).toMatchObject({ state: 'copying' });
      expect((await snapshot(w, s, { snapshotId: fork })).status).toBe(202);
      const other = await big(w);
      expect((await snapshot(w, other)).status).toBe(409);
      expect((await snapshot(w, other, { snapshotId: fork })).status).toBe(404);
      expect((await status(w, other, fork)).status).toBe(404);
      expect(w.jobs.jobs.size).toBe(1);

      await w.settle();
      expect((await (await status(w, s, fork)).json()) as object).toMatchObject({ state: 'staged' });
      const finished = await snapshot(w, s, { snapshotId: fork });
      expect(finished.status, await finished.clone().text()).toBe(201);
      expect(await finished.json()).toMatchObject({ id: fork, status: 'active', verticalVersionId: versionId });
      expect(await statusOf(fork)).toBe('active');
      expect((await snapshot(w, s, { snapshotId: fork })).status).toBe(201);
    });
  });

  describe('a status read reports where a snapshot is and changes nothing (#2854)', () => {
    /** Every call on the job store the route makes that could change a job, counted; and the world as it was. */
    const watched = (w: World) => {
      const changes: string[] = [];
      for (const name of ['start', 'claim', 'forget'] as const) {
        const call = w.jobs[name].bind(w.jobs) as (...args: unknown[]) => Promise<unknown>;
        (w.jobs as unknown as Record<string, unknown>)[name] = async (...args: unknown[]) => {
          changes.push(name);
          return call(...args);
        };
      }
      const before = async (fork: string) => ({
        jobs: structuredClone([...w.jobs.jobs.entries()]),
        storeCalls: w.driver.calls.length,
        fork: await host.admin.getScopeRecord(staff, t, fork as ScopeId),
      });
      return { changes, before };
    };
    const read = async (w: World, s: string, fork: string, watch: ReturnType<typeof watched>) => {
      const was = await watch.before(fork);
      const res = await status(w, s, fork);
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await watch.before(fork)).toEqual(was);
      expect(watch.changes).toEqual([]);
      return (await res.json()) as Record<string, unknown>;
    };

    it('with no job store there is nothing to report; with one, a fork no job names is unknown whether or not starts are on', async () => {
      const s = await install();
      expect((await status(world({ jobs: false }), s, scopeId.parse(ulid()))).status).toBe(501);
      expect((await status(world({ switched: false }), s, scopeId.parse(ulid()))).status).toBe(404);
    });

    it('reads copying, then staged, then finished, and never claims, steps or finishes the job', async () => {
      const w = world();
      const { s, fork } = await started(w);
      const watch = watched(w);
      expect(await read(w, s, fork, watch)).toMatchObject({ snapshotId: fork, sourceScopeId: s, state: 'copying', stores: 2, scope: { status: 'provisioning' } });
      await w.settle();
      const staged = await read(w, s, fork, watch);
      expect(staged).toMatchObject({ state: 'staged', finishing: false, storesMoved: 2 });
      expect(Date.parse(staged.finishableUntil as string)).toBeGreaterThan(Date.now());
      expect(w.driver.callsOf('substrat.commit-stage')).toBe(0);

      expect((await snapshot(w, s, { snapshotId: fork })).status).toBe(201);
      watch.changes.length = 0;
      expect(await read(w, s, fork, watch)).toMatchObject({ state: 'finished', scope: { status: 'active', verticalVersionId: versionId } });
    });

    it('a failure the job holds, and a job whose steps stopped, read as failed without the job being given up', async () => {
      const w = world();
      const s = await install();
      w.driver.put(store(s, 'GRAPH'), 25);
      let fork = '';
      w.driver.intercept((call) => call.operation === 'substrat.stage-page' && call.objectName === store(fork, 'GRAPH') && (call.input as { seq: number }).seq === 2
        ? Response.json({ error: { code: 'validation_failed', status: 422 } })
        : undefined);
      fork = ((await (await snapshot(w, s)).json()) as { snapshotId: string }).snapshotId;
      await w.settle();
      const watch = watched(w);
      expect(await read(w, s, fork, watch)).toMatchObject({ state: 'failed', error: { status: 422 } });

      const stalled = await started(w);
      const [id, job] = [...w.jobs.jobs.entries()].find(([, held]) => held.spec.place.scopeId === stalled.fork)!;
      w.jobs.jobs.set(id, { ...job, updatedAt: job.updatedAt - 3_600_000 });
      watch.changes.length = 0;
      expect(await read(w, stalled.s, stalled.fork, watch)).toMatchObject({ state: 'failed', stalled: true, error: { status: 504 } });
      expect(w.jobs.jobs.get(id)?.status).toBe('copying');

      // A step that lands while the route reads the fork and its ledger is judged on the record it left.
      const get = w.jobs.get.bind(w.jobs);
      let reads = 0;
      w.jobs.get = async (jobId) => {
        const held = await get(jobId);
        if (jobId === id && reads++ === 0) w.jobs.jobs.set(id, { ...job, updatedAt: Date.now() });
        return held;
      };
      watch.changes.length = 0;
      expect(await status(w, stalled.s, stalled.fork).then((res) => res.json())).toMatchObject({ state: 'copying' });
      expect(reads).toBe(2);
    });

    it('a fork no job names any more is unknown, never failed, unless its row says it was activated', async () => {
      const w = world();
      const { s, fork } = await started(w);
      // The record goes as a host restart or a forget would take it; the fork stays provisioning.
      w.jobs.jobs.clear();
      const watch = watched(w);
      expect(await read(w, s, fork, watch)).toMatchObject({ state: 'unknown', scope: { status: 'provisioning' }, copies: [] });

      // A snapshot that fit one request has no job, and its fork reads as finished.
      const small = await install();
      w.driver.put(store(small, 'GRAPH'), 3);
      const taken = await snapshot(w, small);
      expect(taken.status).toBe(201);
      const { id: smallFork } = (await taken.json()) as { id: string };
      expect(await read(w, small, smallFork, watch)).toMatchObject({ state: 'finished' });
    });

    it('a fork is unknown under another source scope or another tenant, and an id that is no fork of the scope is unknown', async () => {
      const w = world();
      const { s, fork } = await started(w);
      const other = await install();
      const elsewhere = await install(u);
      for (const res of [
        await status(w, other, fork),
        await status(w, elsewhere, fork, u),
        await status(w, s, scopeId.parse(ulid())),
        await status(w, s, other),
      ]) {
        expect(res.status).toBe(404);
      }
      expect([...w.jobs.jobs.values()].map((job) => job.status)).toEqual(['copying']);
    });
  });

  describe('the job holds the copy lease of the script the fork was copied into (#1722)', () => {
    const place = (fork: string) => ({ tenantId: t, scopeId: fork, vertical: VERTICAL });
    const snapshotJob = (source: string, fork: string) => newStoreMoveJob({
      id: storeMoveJobId('store-snapshot', t, fork),
      kind: 'store-snapshot',
      place: place(fork),
      actor: staff,
      snapshot: { sourceScopeId: source, versionId, sourceServingRef: null, move: { moveId: 'm1', ref: 'script-a', servingRef: 'script-a', leaseMs: 60_000 } },
    }, newStoreMovePlan([{ binding: 'GRAPH', driver: 'graph' }]));

    it('renews the lease at every step, and stages from the source into the fork', async () => {
      const driver = fakeStoreDriver({ pageRows: 10 });
      const [source, fork] = [ulid(), ulid()];
      driver.put(store(source, 'GRAPH'), 25);
      const renewed: string[] = [];
      const admin = { renewScopeScriptCopy: async (_a: unknown, _t: unknown, s: string, moveId: string) => {
        renewed.push(`${s}/${moveId}`);
        return { renewedAt: Date.now(), leaseUntil: new Date(Date.now() + 60_000).toISOString() };
      } };
      let job = snapshotJob(source, fork);
      for (let steps = 0; job.status === 'copying'; steps++) {
        if (steps > 20) throw new Error('the job did not end');
        job = await advanceStoreMoveJob({ stores: platformOver(driver), admin }, job, { stepMs: 0 });
      }
      expect(job.status).toBe('done');
      expect(renewed.length).toBeGreaterThanOrEqual(3);
      expect(new Set(renewed)).toEqual(new Set([`${fork}/m1`]));
      expect(driver.stageOf(store(fork, 'GRAPH'))?.pages).toHaveLength(3);
      expect(driver.idsOf(store(fork, 'GRAPH'))).toEqual([]);
    });

    it.each([
      ['a lease a sweep settled', { renewScopeScriptCopy: async () => null }, 409],
      ['no ledger to renew it in', undefined, 501],
    ])('fails on %s and drops the stage it made', async (_, admin, status) => {
      const driver = fakeStoreDriver({ pageRows: 10 });
      const [source, fork] = [ulid(), ulid()];
      driver.put(store(source, 'GRAPH'), 25);
      const first = await advanceStoreMoveJob(
        { stores: platformOver(driver), admin: { renewScopeScriptCopy: async () => ({ renewedAt: 0, leaseUntil: '' }) } },
        snapshotJob(source, fork), { stepMs: 0 },
      );
      expect(driver.stageOf(store(fork, 'GRAPH'))).toBeDefined();
      const failed = await advanceStoreMoveJob({ stores: platformOver(driver), ...(admin ? { admin } : {}) }, first, { stepMs: 0 });
      expect(failed).toMatchObject({ status: 'failed', error: { status } });
      expect(driver.stageOf(store(fork, 'GRAPH'))).toBeUndefined();
    });
  });
});
