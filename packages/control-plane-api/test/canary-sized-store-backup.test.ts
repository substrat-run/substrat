import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { storeDumpPages, ulid } from '@substrat-run/kernel';
import {
  platformActorId,
  scopeId,
  STORE_CANARY_FIXTURE_MAX_ROWS,
  storeDriverDumpPageBytes,
  tenantId,
  type ScopeBackup,
  type ScopeDumpTable,
  type ScopeId,
} from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  createR2BackupStore,
  DEV_ACTOR_HEADER,
  memoryStoreMoveJobs,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { canaryFixtureOf } from '../src/store-script.js';
import { STORE_REQUEST_BUDGET } from '../src/store-move.js';
import { fakeBucket } from './fake-r2-bucket.js';
import { fakeStoreDriver, platformOver, storeObject } from './helpers/store-fakes.js';

/**
 * A store the size of a canary fixture goes through a backup and a restore in pages (#2854, D-69).
 * The canary moves its fixture through stage, commit and export, but never through a backup to R2
 * and back. This takes a fixture at `STORE_CANARY_FIXTURE_MAX_ROWS` (above the old cap of 200, a
 * graph repository's 241 rows fit), backs it up and restores it through the routes, at the
 * production request budget and the graph driver's registered page size, and reads the store back
 * row for row. Nothing here sets a budget or a page size of its own.
 */
describe('a canary-sized store through a paged backup and restore (#2854)', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const VERTICAL = 'canary-sized';
  const PAGE_BYTES = storeDriverDumpPageBytes('graph');
  const customers: ScopeDumpTable = { name: 'customers', ddl: 'CREATE TABLE customers (id TEXT)', columns: ['id'], objects: [], rows: [['c1']] };
  let dir: string;
  let host: SqliteScopeHost;
  let versionId: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-canary-sized-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: t, slug: 'acme-canary-sized', name: 'Acme' });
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
        // One store, so the request's whole budget is this store's.
        scopeStores: [{ binding: 'GRAPH', driver: 'graph' }],
      }),
    });
    await host.admin.admitVersion(staff, versionId);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /**
   * A graph-shaped fixture of `rows` rows, each padded with `pad` bytes: foundation rows, the
   * repository's first write, and a table with no rows, whose heading must travel too.
   */
  const fixture = (rows: number, pad: number): ScopeDumpTable[] => {
    const row = (prefix: string, i: number) => [`${prefix}${i}`, 'x'.repeat(pad)];
    const nodes = Math.min(200, rows - 1);
    return [
      { name: 'nodes', ddl: 'graph nodes', columns: ['id', 'pad'], rows: Array.from({ length: nodes }, (_, i) => row('n', i)) },
      { name: 'edges', ddl: 'graph edges', columns: ['id', 'pad'], rows: Array.from({ length: rows - nodes - 1 }, (_, i) => row('e', i)) },
      { name: 'writes', ddl: 'graph writes', columns: ['id', 'pad'], rows: [row('w', 0)] },
      { name: 'empty', ddl: 'graph empty', columns: ['id'], rows: [] },
    ];
  };
  const rowsIn = (tables: readonly ScopeDumpTable[]) => tables.reduce((n, table) => n + table.rows.length, 0);
  const shape = (tables: readonly ScopeDumpTable[]) => tables.map(({ name, ddl, columns, rows }) => ({ name, ddl, columns, rows }));

  const world = (pageRows: number | 'asked') => {
    const deployment = {
      exportScopePage: async () => ({ tables: [customers], next: null, loadStamp: null, revision: 'r0' }),
      exportScopeChanges: async () => ({ tables: [], final: true, revision: 'r0' }),
      endScopeCapture: async () => undefined,
      stageScopePage: async () => ({ staged: true }),
      stageScopeChanges: async () => ({ staged: true }),
      discardStagedScope: async () => undefined,
      restoreScope: async () => ({ tables: 1 }),
      snapshotScope: async () => ({ tables: 1 }),
      deleteScope: async () => undefined,
      exportScope: async () => [customers],
    };
    const driver = fakeStoreDriver({ pageRows });
    const { bucket, objects } = fakeBucket();
    const backups = createR2BackupStore(bucket);
    // A job is there to take a move past the budget, so a backup or restore answered in the request
    // (201, 200) is one that fit it, not one with nowhere else to go.
    const jobs = memoryStoreMoveJobs({ stores: platformOver(driver), backups }, { stepMs: 0 });
    const app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { [VERTICAL]: deployment as unknown as VerticalClient },
      scopeBackups: backups,
      platformScopeStores: platformOver(driver),
      storeDrivers: [{ driver: 'graph', isolationBasis: { kind: 'writtenInRepo' }, dumpPageMaxBytes: PAGE_BYTES }],
      storeMoveJobs: jobs,
    });
    return { app, driver, jobs, objects };
  };

  const install = async (): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: VERTICAL });
    await host.admin.activateScope(staff, t, s);
    await host.admin.bindScopeVersion(staff, t, s, versionId);
    return s;
  };

  /** The `store-page` entries a backup wrote for its one store, in order. */
  const storePages = (w: ReturnType<typeof world>, s: string, capturedAt: string) => {
    const manifest = JSON.parse(w.objects.get(`scopes/${t}/${s}/${capturedAt}.json`)!.body) as {
      storeEntries: { binding: string; stageId: string; entries: number }[];
    };
    const [entry] = manifest.storeEntries;
    expect(entry?.binding).toBe('GRAPH');
    return Array.from({ length: entry!.entries }, (_, seq) => {
      const body = w.objects.get(`scopes/${t}/${s}/${capturedAt}/${entry!.stageId}/${seq}.json`)!.body;
      return JSON.parse(body) as { kind: string; tables: ScopeDumpTable[] };
    });
  };

  it('the fixture is one a canary admits, and over the old cap of 200 rows', () => {
    const tables = fixture(STORE_CANARY_FIXTURE_MAX_ROWS, 8);
    expect(rowsIn(tables)).toBe(STORE_CANARY_FIXTURE_MAX_ROWS);
    expect(rowsIn(tables)).toBeGreaterThan(200);
    expect(rowsIn(canaryFixtureOf(new TextEncoder().encode(JSON.stringify({ tables }))).tables)).toBe(STORE_CANARY_FIXTURE_MAX_ROWS);
  });

  it.each([
    // Rows of 9 KB: the fixture is about 2.7 MB, so the driver's registered page size cuts it into several pages.
    ['cut at the page size the graph driver registers', 'asked' as const, 9_000],
    // The smallest page the contract allows, as the canary stages it: one row a page, a page for every row.
    ['cut a row a page', 1, 8],
  ])('backs up and restores %s, inside one request', async (_, pageRows, pad) => {
    const w = world(pageRows);
    const s = await install();
    const tables = fixture(STORE_CANARY_FIXTURE_MAX_ROWS, pad);
    const name = storeObject(t, VERTICAL, s, 'GRAPH');
    w.driver.load(name, tables);
    const expected = pageRows === 'asked' ? storeDumpPages(tables, PAGE_BYTES).length : STORE_CANARY_FIXTURE_MAX_ROWS;
    expect(expected).toBeGreaterThan(1);
    expect(expected).toBeLessThanOrEqual(STORE_REQUEST_BUDGET.pages);

    const taken = await w.app.request(`/tenants/${t}/scopes/${s}/backups`, { method: 'POST', headers: auth });
    expect(taken.status, await taken.clone().text()).toBe(201);
    const { capturedAt } = (await taken.json()) as ScopeBackup;
    const reads = w.driver.calls.filter((c) => c.operation === 'substrat.export-page');
    expect(reads).toHaveLength(expected);
    expect(reads.every((c) => (c.input as { maxBytes: number }).maxBytes === PAGE_BYTES)).toBe(true);
    const pages = storePages(w, s, capturedAt);
    expect(pages).toHaveLength(expected);
    expect(pages.every((page) => page.kind === 'store-page')).toBe(true);
    expect(Math.max(...pages.map((page) => new TextEncoder().encode(JSON.stringify(page.tables)).length))).toBeLessThanOrEqual(PAGE_BYTES);
    expect(rowsIn(pages.flatMap((page) => page.tables))).toBe(STORE_CANARY_FIXTURE_MAX_ROWS);

    // The store moves on, then the backup is restored over it.
    w.driver.put(name, 1);
    w.driver.calls.length = 0;
    const restored = await w.app.request(`/tenants/${t}/scopes/${s}/backups/${capturedAt}/restore`, { method: 'POST', headers: auth });
    expect(restored.status, await restored.clone().text()).toBe(200);
    expect(w.driver.callsOf('substrat.stage-page')).toBe(expected);
    expect(w.driver.callsOf('substrat.commit-stage')).toBe(1);
    expect(shape(w.driver.tablesOf(name))).toEqual(shape(tables));
    expect(w.jobs.jobs.size).toBe(0);
  });

  it('one row past the cap, a row a page, is past one request: the backup goes on in a job', async () => {
    const w = world(1);
    const s = await install();
    w.driver.load(storeObject(t, VERTICAL, s, 'GRAPH'), fixture(STORE_CANARY_FIXTURE_MAX_ROWS + 1, 8));
    const taken = await w.app.request(`/tenants/${t}/scopes/${s}/backups`, { method: 'POST', headers: auth });
    expect(taken.status, await taken.clone().text()).toBe(202);
    expect(w.jobs.jobs.size).toBe(1);
  });
});
