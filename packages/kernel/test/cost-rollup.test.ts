import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { COST_UNNAMED_LABEL, platformActorId, R2_ACCOUNT_BUCKET, UNBILLED_ATTRIBUTIONS, type CloudflareUsageDay } from '@substrat-run/contracts';
import { runPlatformSweep, type PlatformSweepOptions } from '../src/platform-sweep.js';
import {
  attributeCostDay,
  COST_ROLLUP_DDL,
  listCostDayRows,
  listCostRollupDayRows,
  pruneCostDayRows,
  costR2DueRows,
  readCostDirectory,
  recordCostDayRows,
  recordCostR2Rows,
  recordScopeObjectRow,
  scopeObjectsDueRows,
  type ScopeObjectTarget,
} from '../src/cost-rollup.js';
import { VERTICAL_OWNERS_DDL } from '../src/vertical-owners.js';
import type { RedactionSql } from '../src/subject-redaction.js';
import type { FetchLike } from '../src/connector-transport.js';
import type { ScopeHost } from '../src/scope-host.js';

/**
 * The daily Cloudflare cost rollup and the scope-object ledger (#3316), through the real SQL on a
 * directory holding the tables attribution reads. The sweep phases drive it as the hosted pass does.
 */

const ACTOR = platformActorId.parse('01JZ00000000000000000000SV');
const FETCH = (() => Promise.reject(new Error('unused'))) as unknown as FetchLike;

const OWNER_THEN = '01J00000000000000000000T02';
const OWNER = '01J00000000000000000000T01';
const INSTALLER = '01J00000000000000000000T03';
const LIVE = '01J00000000000000000000S01';
const PREVIEW = '01J00000000000000000000S02';
const VERSION = '01KQ0000000000000000000V01';
const STABLE = 'tenant-a-crm';
const PER_VERSION = `tenant-a-crm-${VERSION.toLowerCase()}`;
const hex = (c: string) => c.repeat(64);

function directory() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE tenants (tenant_id TEXT PRIMARY KEY);
    CREATE TABLE scopes (scope_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, vertical TEXT, kind TEXT, slug TEXT,
      vertical_version_id TEXT, serving_ref TEXT, created_at TEXT NOT NULL);
    CREATE TABLE verticals (slug TEXT PRIMARY KEY, owner_tenant TEXT, serving_ref TEXT, created_at TEXT NOT NULL);
    CREATE TABLE vertical_versions (id TEXT PRIMARY KEY, vertical_slug TEXT NOT NULL, deployment_ref TEXT);
    CREATE TABLE scope_script_copies (tenant_id TEXT NOT NULL, scope_id TEXT NOT NULL, script_ref TEXT NOT NULL,
      move_id TEXT NOT NULL, state TEXT NOT NULL, PRIMARY KEY (tenant_id, scope_id, script_ref, move_id));
    CREATE TABLE blob_stores (tenant_id TEXT NOT NULL, vertical TEXT NOT NULL, binding TEXT NOT NULL, kind TEXT NOT NULL,
      ref TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (tenant_id, vertical, binding));
    ${VERTICAL_OWNERS_DDL}
    ${COST_ROLLUP_DDL}
  `);
  // The slug changed hands before the day read: the day is the new owner's.
  db.exec(`
    INSERT INTO tenants VALUES ('${OWNER_THEN}'), ('${OWNER}'), ('${INSTALLER}');
    INSERT INTO verticals VALUES ('tenant-a/crm', '${OWNER}', '${STABLE}', '2026-11-10T00:00:00.000Z');
    INSERT INTO _substrat_vertical_owners VALUES ('tenant-a/crm', '${OWNER_THEN}', '2026-09-01T00:00:00.000Z', '2026-11-09T00:00:00.000Z');
    INSERT INTO _substrat_vertical_owners VALUES ('tenant-a/crm', '${OWNER}', '2026-11-10T00:00:00.000Z', NULL);
    INSERT INTO vertical_versions VALUES ('${VERSION}', 'tenant-a/crm', '${PER_VERSION}');
    INSERT INTO scopes VALUES ('${LIVE}', '${INSTALLER}', 'tenant-a/crm', NULL, 'crm', NULL, '${STABLE}', '2026-11-10T00:00:00.000Z');
    INSERT INTO scopes VALUES ('${PREVIEW}', '${OWNER}', 'tenant-a/crm', 'preview', 'crm--pr-7', '${VERSION}', NULL, '2026-11-19T00:00:00.000Z');
  `);
  const sql: RedactionSql = (q, p) => db.prepare(q).all(...(p as (string | number | null)[]));
  const admin: Record<string, unknown> = {
    listScopes: async () => [],
    listConnections: async () => [],
    listScopeObjectsDue: async (_a: unknown, input: { limit: number; retryMs: number }) =>
      scopeObjectsDueRows(sql, { nowMs: Date.now(), ...input }),
    recordScopeObject: async (_a: unknown, input: Parameters<typeof recordScopeObjectRow>[1]) => recordScopeObjectRow(sql, input),
    listCostRollupDays: async () => listCostRollupDayRows(sql),
    recordCostDay: async (_a: unknown, input: Parameters<typeof recordCostDayRows>[1]) => ({ recorded: recordCostDayRows(sql, input) }),
    listCostR2Due: async (_a: unknown, window: Parameters<typeof costR2DueRows>[1]) => costR2DueRows(sql, window),
    recordCostR2: async (_a: unknown, input: Parameters<typeof recordCostR2Rows>[1]) => recordCostR2Rows(sql, input),
    pruneCostDays: async (_a: unknown, limit: number, months: number | null) => pruneCostDayRows(sql, Date.now(), limit, months),
  };
  const host = { admin, drainDue: async () => ({ attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 }) } as unknown as ScopeHost;
  return { db, sql, host };
}

const sweep = (host: ScopeHost, extra: Partial<PlatformSweepOptions>) =>
  runPlatformSweep(host, { actor: ACTOR, fetch: FETCH, sweepers: {}, drainRetries: false, ...extra });

const DAY = '2026-11-20';
const NOW = '2026-11-21T04:00:00.000Z';
const USAGE: CloudflareUsageDay = {
  day: DAY,
  workers: [
    { script: STABLE, cpuTimeUs: 1500, lower: 1400.4, upper: 1599.6 },
    { script: 'substrat-router', cpuTimeUs: 99 },
    { script: 'not-in-this-directory', cpuTimeUs: 5 },
  ],
  doInvocations: [
    { namespaceId: 'ns-live', script: STABLE, requests: 10, lower: 9, upper: 11 },
    // The preview script is reaped: Cloudflare's list no longer has its namespace, the invocations do.
    { namespaceId: 'ns-preview', script: PER_VERSION, requests: 4 },
  ],
  doObjects: [
    { namespaceId: 'ns-live', objectId: hex('a'), rowsRead: 100, rowsWritten: 20, storageWriteUnits: 0, duration: 1.5 },
    { namespaceId: 'ns-preview', objectId: hex('b'), rowsRead: 0, rowsWritten: 1_700_000, storageWriteUnits: 0, duration: 0.25 },
    { namespaceId: 'ns-identity', objectId: hex('c'), rowsRead: 5, rowsWritten: 0, storageWriteUnits: 0, duration: 0.1 },
    { namespaceId: 'ns-identity', objectId: hex('d'), rowsRead: 7, rowsWritten: 0, storageWriteUnits: 0, duration: 0.1000004 },
  ],
  namespaces: [
    { id: 'ns-live', script: STABLE, class: 'ScopeDO' },
    { id: 'ns-identity', script: STABLE, class: 'IdentityDO' },
  ],
};
const objectIdOf = (t: ScopeObjectTarget) => Promise.resolve(t.scopeId === LIVE ? hex('a') : hex('b'));
const costs = (read: (day: string) => Promise<CloudflareUsageDay>) => ({ read, lookbackDays: 1, now: () => NOW });

describe('the Cloudflare cost rollup', () => {
  it('records each scope object, then attributes a day through the directory', async () => {
    const { sql, host } = directory();
    const report = await sweep(host, { scopeObjects: { read: objectIdOf }, cloudflareCosts: costs(async () => USAGE) });
    expect(report.scopeObjects).toEqual({ asked: 2, recorded: 2, failed: 0, failures: [] });
    expect(report.cloudflareCosts).toMatchObject({ due: 1, read: 1, failed: 0, recorded: 14 });
    expect(report.errors).toEqual([]);

    const line = (r: ReturnType<typeof listCostDayRows>[number]) =>
      [r.script, r.scopeId ?? '-', r.objectClass ?? '-', r.dimension, r.attribution, r.tenantId ?? '-', r.kind, r.versionId ?? '-',
        r.previewTag ?? '-', r.quantity, r.lower ?? '-', r.upper ?? '-'].join(' ');
    expect(listCostDayRows(sql).map(line)).toEqual([
      `not-in-this-directory - - worker_cpu_us unknown - live - - 5 - -`,
      `substrat-router - - worker_cpu_us platform - live - - 99 - -`,
      // The script-grain CPU is the vertical's owner on the day, never the owner before.
      `${STABLE} - - worker_cpu_us script ${OWNER} live - - 1500 1400.4 1599.6`,
      // A non-scope object in a script holding one tenant's scopes is that installation's, one row per object.
      `${STABLE} - IdentityDO do_duration_gb_s installation ${INSTALLER} live - - 0.1 - -`,
      `${STABLE} - IdentityDO do_rows_read installation ${INSTALLER} live - - 5 - -`,
      `${STABLE} - IdentityDO do_duration_gb_s installation ${INSTALLER} live - - 0.1 - -`,
      `${STABLE} - IdentityDO do_rows_read installation ${INSTALLER} live - - 7 - -`,
      `${STABLE} - ScopeDO do_requests script ${OWNER} live - - 10 9 11`,
      // A listed vertical's scope is the installing tenant's, not the owner's. Zeros write no row.
      `${STABLE} ${LIVE} ScopeDO do_duration_gb_s scope ${INSTALLER} live - - 1.5 - -`,
      `${STABLE} ${LIVE} ScopeDO do_rows_read scope ${INSTALLER} live - - 100 - -`,
      `${STABLE} ${LIVE} ScopeDO do_rows_written scope ${INSTALLER} live - - 20 - -`,
      `${PER_VERSION} - - do_requests script ${OWNER} preview ${VERSION} - 4 - -`,
      `${PER_VERSION} ${PREVIEW} - do_duration_gb_s scope ${OWNER} preview ${VERSION} pr-7 0.25 - -`,
      `${PER_VERSION} ${PREVIEW} - do_rows_written scope ${OWNER} preview ${VERSION} pr-7 1700000 - -`,
    ]);
    expect(listCostRollupDayRows(sql)).toMatchObject([{ day: DAY, rows: 14, error: null, saturated: false }]);
  });

  it("tells the other environment's scripts by name, and leaves a script that fits no rule unknown, with every total unchanged", () => {
    const empty = { objects: new Map(), slugByScript: new Map(), versionByScript: new Map(), versionById: new Map(), ownerBySlug: new Map(), liveScripts: new Set<string>(), copyTenantByScript: new Map() };
    const base: CloudflareUsageDay = {
      day: DAY,
      workers: [
        { script: 'substrat-router', cpuTimeUs: 1 },
        { script: 'substrat-router-test', cpuTimeUs: 2 },
        { script: 'other-app', cpuTimeUs: 4 },
        { script: 'both-app', cpuTimeUs: 8 },
        { script: 'stray-app', cpuTimeUs: 16 },
      ],
      doInvocations: [],
      doObjects: [],
      namespaces: [],
      scripts: [{ script: 'both-app' }],
    };
    const by = (rows: ReturnType<typeof attributeCostDay>) => Object.fromEntries(rows.filter((r) => r.dimension === 'worker_cpu_us').map((r) => [r.script, r.attribution]));
    // Without the other namespace's list only the -test suffix rule applies.
    expect(by(attributeCostDay(base, empty))).toEqual({
      'substrat-router': 'platform',
      'substrat-router-test': 'test',
      'other-app': 'unknown',
      'both-app': 'unknown',
      'stray-app': 'unknown',
    });
    const listed = attributeCostDay({ ...base, otherEnvironmentScripts: [{ script: 'other-app' }, { script: 'both-app' }] }, empty);
    // A name both namespaces list is not told apart; a name neither lists stays unknown; no tenant either way.
    expect(by(listed)).toMatchObject({ 'other-app': 'test', 'both-app': 'unknown', 'stray-app': 'unknown' });
    expect(listed.every((r) => r.tenantId === null)).toBe(true);
    // The sum before is the sum after: only the attribution moved.
    const sum = (rows: ReturnType<typeof attributeCostDay>) => rows.reduce((t, r) => t + Number(r.quantity), 0);
    expect(sum(listed)).toBe(sum(attributeCostDay(base, empty)));
  });

  it('charges a labelled container to its tenant, and an unlabelled one to the platform (#3316)', () => {
    const empty = { objects: new Map(), slugByScript: new Map(), versionByScript: new Map(), versionById: new Map(), ownerBySlug: new Map(), liveScripts: new Set<string>(), copyTenantByScript: new Map() };
    const box = { applicationId: 'app-1', cpuTimeSec: 2, allocatedMemory: 3 * 1024 ** 3, allocatedDisk: 4e9, txBytes: 0 };
    const rows = attributeCostDay(
      {
        day: DAY, workers: [], doInvocations: [], doObjects: [], namespaces: [],
        containers: [
          { ...box, instanceId: 'i-1', tenant: OWNER, app: 'tenant-a/crm' },
          { ...box, instanceId: 'i-2', tenant: null, app: null },
          // A label that is not a tenant id names no one.
          { ...box, instanceId: 'i-3', tenant: 'not-a-tenant', app: 'tenant-a/crm' },
        ],
      },
      empty,
    );
    expect(rows.map((r) => [r.objectId, r.dimension, r.attribution, r.tenantId ?? '-', r.vertical ?? '-', r.quantity].join(' '))).toEqual([
      // Memory and disk in the units Cloudflare prices them in; a zero writes no row.
      `i-1 container_cpu_s container ${OWNER} tenant-a/crm 2`,
      `i-1 container_memory_gib_s container ${OWNER} tenant-a/crm 3`,
      `i-1 container_disk_gb_s container ${OWNER} tenant-a/crm 4`,
      'i-2 container_cpu_s platform - - 2',
      'i-2 container_memory_gib_s platform - - 3',
      'i-2 container_disk_gb_s platform - - 4',
      'i-3 container_cpu_s unknown - - 2',
      'i-3 container_memory_gib_s unknown - - 3',
      'i-3 container_disk_gb_s unknown - - 4',
    ]);
    expect(new Set(rows.map((r) => `${r.script} ${r.objectClass}`))).toEqual(new Set(['container:app-1 Container']));
  });

  it('charges an installation only the lines naming its own scope and tenant; every other line and span is the owner’s (#3358)', () => {
    const { sql } = directory();
    const dir = readCostDirectory(sql, DAY);
    const lines = (o: Partial<NonNullable<CloudflareUsageDay['observability']>[number]>) =>
      ({ signal: 'logs' as const, script: STABLE, tenantId: null, scopeId: null, events: 1, bytes: 100, ...o });
    const observability = [
      lines({ tenantId: INSTALLER, scopeId: LIVE, events: 10, bytes: 4000 }),
      // The same installation again: one identity, so one row.
      lines({ tenantId: INSTALLER, scopeId: LIVE, events: 5, bytes: 1000 }),
      // A tenant with no scope, two tenants with no scope, a scope paired with another tenant, a
      // malformed tenant, and an unstamped line: none is a pair the directory recorded, so all are
      // the script's — whatever order they arrive in.
      lines({ tenantId: INSTALLER }),
      lines({ tenantId: OWNER }),
      lines({ tenantId: OWNER, scopeId: LIVE }),
      lines({ tenantId: 'not-a-tenant', scopeId: LIVE }),
      lines({}),
      // A span carries no tenant, and a size the backend did not report is no bytes row, never 0.
      lines({ signal: 'spans', script: PER_VERSION, events: 40, bytes: null }),
      // The platform's own scripts stay the platform's, whoever's request a line was about.
      lines({ script: 'substrat-router', tenantId: INSTALLER, scopeId: LIVE, events: 2, bytes: 500 }),
    ];
    const attributed = (order: typeof observability) =>
      attributeCostDay({ day: DAY, workers: [], doInvocations: [], doObjects: [], namespaces: [], observability: order }, dir)
        .map((r) => [r.script, r.scopeId ?? '-', r.dimension, r.attribution, r.tenantId ?? '-', r.vertical ?? '-', r.kind, r.quantity].join(' '))
        .sort();
    const rows = attributed(observability);
    expect(rows).toEqual([
      'substrat-router - log_bytes platform - - live 500',
      'substrat-router - log_events platform - - live 2',
      `${STABLE} - log_bytes script ${OWNER} tenant-a/crm live 500`,
      `${STABLE} - log_events script ${OWNER} tenant-a/crm live 5`,
      `${STABLE} ${LIVE} log_bytes line ${INSTALLER} tenant-a/crm live 5000`,
      `${STABLE} ${LIVE} log_events line ${INSTALLER} tenant-a/crm live 15`,
      `${PER_VERSION} - span_events script ${OWNER} tenant-a/crm preview 40`,
    ]);
    expect(attributed([...observability].reverse())).toEqual(rows);
  });

  it("charges a tenant's platform object by its name, and a script's non-scope objects to its one installation", async () => {
    const { sql, db } = directory();
    const object = (namespaceId: string, c: string, name?: string) =>
      ({ namespaceId, objectId: hex(c), ...(name ? { name } : {}), rowsRead: 10, rowsWritten: 0, storageWriteUnits: 0, duration: 0 });
    const day: CloudflareUsageDay = {
      day: DAY, workers: [], doInvocations: [],
      doObjects: [
        object('ns-dir', '1', `tenant:${INSTALLER}`),
        // A tenant this directory does not hold (another environment's), and the registry every tenant shares.
        object('ns-dir', '2', 'tenant:01J00000000000000000000T99'),
        object('ns-reg', '3', 'registry'),
        // A vertical cannot charge a tenant by naming an object after it: its script is not the platform's.
        object('ns-sweep', '4', `tenant:${OWNER}`),
        // A scope class's object whose id is not recorded yet waits for it.
        object('ns-live', '5', LIVE),
        // A preview script holding only the owner's preview: its broker is the owner's.
        object('ns-broker', '6', `${OWNER}/tenant-a-crm`),
      ],
      namespaces: [
        { id: 'ns-dir', script: 'substrat-control-plane', class: 'TenantDirectoryDO' },
        { id: 'ns-reg', script: 'substrat-control-plane', class: 'DirectoryRegistryDO' },
        { id: 'ns-sweep', script: STABLE, class: 'SweeperDO' },
        { id: 'ns-live', script: STABLE, class: 'ScopeDO' },
        { id: 'ns-broker', script: PER_VERSION, class: 'SubstratDeliveryBrokerDO' },
      ],
    };
    const rows = () => listCostDayRows(sql).map((r) => `${r.objectId!.slice(0, 1)} ${r.objectClass} ${r.attribution} ${r.tenantId ?? '-'}`);
    recordCostDayRows(sql, { day: DAY, attemptedAt: NOW, usage: day });
    expect(rows()).toEqual([
      '3 DirectoryRegistryDO platform -',
      `1 TenantDirectoryDO object ${INSTALLER}`,
      '2 TenantDirectoryDO platform -',
      '5 ScopeDO unmapped -',
      `4 SweeperDO installation ${INSTALLER}`,
      `6 SubstratDeliveryBrokerDO installation ${OWNER}`,
    ]);

    // A second tenant's scope in the live script: its non-scope objects are not guessed at.
    db.exec(`INSERT INTO scopes VALUES ('01J00000000000000000000S03', '${OWNER}', 'tenant-a/crm', NULL, 'crm2', NULL, '${STABLE}', '2026-11-20T00:00:00.000Z')`);
    recordCostDayRows(sql, { day: DAY, attemptedAt: NOW, usage: day });
    expect(rows()).toContain('4 SweeperDO unmapped -');

    // Back to one installation: the next day read attributes the stored row, a scope class's still waits.
    db.exec(`DELETE FROM scopes WHERE scope_id = '01J00000000000000000000S03'`);
    recordCostDayRows(sql, { day: '2026-11-21', attemptedAt: NOW, usage: { ...day, day: '2026-11-21', doObjects: [] } });
    expect(rows()).toContain(`4 SweeperDO installation ${INSTALLER}`);
    expect(rows()).toContain('5 ScopeDO unmapped -');
  });

  it("names the team each builder object serves, an agent by its name and a sandbox by its container's label, and bills nothing more (#3316)", () => {
    const object = (namespaceId: string, c: string, name?: string) =>
      ({ namespaceId, objectId: hex(c), ...(name ? { name } : {}), rowsRead: 10, rowsWritten: 3, storageWriteUnits: 0, duration: 0.5 });
    const box = { applicationId: 'app-1', cpuTimeSec: 2, allocatedMemory: 0, allocatedDisk: 0, txBytes: 0 };
    const day = (builderScript: string): CloudflareUsageDay => ({
      day: DAY, workers: [], doInvocations: [],
      doObjects: [
        object('ns-agent', '1', OWNER),
        object('ns-agent', '2', `scope:${INSTALLER}:${LIVE}`),
        // A tenant this directory does not hold, the old shared agent, and names the builder never gives.
        object('ns-agent', '3', '01J00000000000000000000T99'),
        object('ns-agent', '4', 'studio'),
        object('ns-agent', '5', `${OWNER}:${LIVE}`),
        object('ns-agent', '6', `scope:${OWNER}`),
        // Sandboxes: one whose container ran that day labelled, one whose container ran unlabelled, one
        // whose container did not run, and one labelled with a tenant this directory does not hold.
        object('ns-sandbox', '7'),
        object('ns-sandbox', '8'),
        object('ns-sandbox', '9'),
        object('ns-build', 'e', 'build:x'),
        object('ns-sandbox', 'f'),
        // The studio's own scope serves every team.
        object('ns-studio', '0', 'studio-scope'),
        // A vertical's object of a sandbox class, its id a labelled container's: a vertical script is not the
        // builder's, so the label is not read and the installation rule stands.
        object('ns-vertical', '7'),
      ],
      namespaces: [
        { id: 'ns-agent', script: builderScript, class: 'BuilderAgent' },
        { id: 'ns-sandbox', script: builderScript, class: 'Sandbox' },
        { id: 'ns-build', script: builderScript, class: 'BuildSandbox' },
        { id: 'ns-studio', script: builderScript, class: 'ScopeDO' },
        { id: 'ns-vertical', script: STABLE, class: 'Sandbox' },
      ],
      containers: [
        { ...box, instanceId: hex('7'), tenant: OWNER, app: 'tenant-a/crm' },
        { ...box, instanceId: hex('8'), tenant: null, app: null },
        { ...box, instanceId: hex('e'), tenant: INSTALLER, app: null },
        { ...box, instanceId: hex('f'), tenant: '01J00000000000000000000T99', app: null },
      ],
    });
    // The day as main read it: the same objects in another platform script, where no builder rule applies.
    const before = { sql: directory(), usage: day('substrat-control-plane') };
    const after = { sql: directory(), usage: day('substrat-builder') };
    const read = ({ sql: { db, sql }, usage }: typeof before) => {
      let statements = 0;
      let rowsReturned = 0;
      const counted: RedactionSql = (q, p) => {
        const rows = sql(q, p);
        statements += 1;
        rowsReturned += rows.length;
        return rows;
      };
      const changes = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
      const start = changes();
      recordCostDayRows(counted, { day: DAY, attemptedAt: NOW, usage });
      return { rows: listCostDayRows(sql), statements, rowsReturned, rowsWritten: changes() - start };
    };
    const was = read(before);
    const is = read(after);

    const agentsAndSandboxes = is.rows
      .filter((r) => r.script === 'substrat-builder' && r.dimension === 'do_rows_read')
      .map((r) => `${r.objectId!.slice(0, 1)} ${r.objectClass} ${r.attribution} ${r.tenantId ?? '-'}`);
    expect(agentsAndSandboxes).toEqual([
      `e BuildSandbox object ${INSTALLER}`,
      `1 BuilderAgent object ${OWNER}`,
      `2 BuilderAgent object ${INSTALLER}`,
      '3 BuilderAgent platform -',
      '4 BuilderAgent platform -',
      '5 BuilderAgent platform -',
      '6 BuilderAgent platform -',
      `7 Sandbox object ${OWNER}`,
      '8 Sandbox platform -',
      '9 Sandbox platform -',
      'f Sandbox platform -',
      '0 ScopeDO platform -',
    ]);
    expect(is.rows.find((r) => r.script === STABLE && r.objectClass === 'Sandbox')).toMatchObject({ attribution: 'installation', tenantId: INSTALLER });
    // Every builder row named a tenant is one billing leaves out.
    expect(is.rows.filter((r) => r.script === 'substrat-builder' && r.tenantId !== null).every((r) => UNBILLED_ATTRIBUTIONS.has(r.attribution))).toBe(true);

    // What a team is billed for is what it was billed for: the same billed rows, so the same sum per dimension.
    const billed = (rows: typeof is.rows) =>
      rows
        .filter((r) => r.tenantId !== null && !UNBILLED_ATTRIBUTIONS.has(r.attribution))
        .map((r) => [r.script, r.objectClass, r.objectId, r.dimension, r.attribution, r.tenantId, r.quantity].join(' '))
        .sort();
    expect(billed(is.rows)).toEqual(billed(was.rows));
    expect(billed(is.rows).length).toBeGreaterThan(0);
    // The budget: the same rows written (a tenant set where it was null is no extra row, and no extra
    // index entry: both tables' keys hold no tenant), the same rows read, the same statements.
    expect(is.rows.length).toBe(was.rows.length);
    expect({ statements: is.statements, rowsReturned: is.rowsReturned, rowsWritten: is.rowsWritten }).toEqual({
      statements: was.statements,
      rowsReturned: was.rowsReturned,
      rowsWritten: was.rowsWritten,
    });
  });

  it('counts the dispatch scripts per stem and kind, each count going to the stem owner (wfp_script_days)', () => {
    const { sql } = directory();
    const dir = readCostDirectory(sql, DAY);
    const other = `tenant-a-crm-${'01KQ0000000000000000000V02'.toLowerCase()}`;
    const rows = attributeCostDay(
      {
        day: DAY,
        workers: [],
        doInvocations: [],
        doObjects: [],
        namespaces: [],
        scripts: [{ script: STABLE }, { script: PER_VERSION }, { script: other }, { script: 'substrat-router' }, { script: 'unknown-app' }],
      },
      dir,
    )
      .map((r) => [r.script, r.dimension, r.attribution, r.tenantId ?? '-', r.kind, r.quantity].join(' '))
      .sort();
    expect(rows).toEqual([
      'script-count:substrat-router:live wfp_script_days platform - live 1',
      `script-count:${STABLE}:live wfp_script_days script ${OWNER} live 2`,
      `script-count:${STABLE}:preview wfp_script_days script ${OWNER} preview 1`,
      'script-count:unknown-app:live wfp_script_days unknown - live 1',
    ]);
  });

  it("counts the catalog's scripts the same way, under its own dimension and key (wfp_catalog_script_days)", () => {
    const { sql } = directory();
    const rows = attributeCostDay(
      { day: DAY, workers: [], doInvocations: [], doObjects: [], namespaces: [], catalogScripts: [{ script: STABLE }, { script: PER_VERSION }, { script: PER_VERSION }, { script: 'unknown-app' }, { script: `${STABLE}_e01kq00000000000000000000v2` }] },
      readCostDirectory(sql, DAY),
    )
      .map((r) => [r.script, r.dimension, r.tenantId ?? '-', r.kind, r.quantity].join(' '))
      .sort();
    // A script named twice is one script.
    expect(rows).toEqual([
      `catalog-count:${STABLE}:live wfp_catalog_script_days ${OWNER} live 1`,
      `catalog-count:${STABLE}:preview wfp_catalog_script_days ${OWNER} preview 1`,
      `catalog-count:${STABLE}_e01kq00000000000000000000v2:live wfp_catalog_script_days ${OWNER} live 1`,
      'catalog-count:unknown-app:live wfp_catalog_script_days - live 1',
    ]);
  });

  it('attributes a day read before its scopes were known once their object ids are recorded', async () => {
    const { sql, host } = directory();
    await sweep(host, { cloudflareCosts: costs(async () => USAGE) });
    const preview = () => listCostDayRows(sql).filter((r) => r.objectId === hex('b'));
    expect(preview().map((r) => `${r.attribution} ${r.tenantId} ${r.scopeId} ${r.previewTag}`)).toEqual([
      'unmapped null null null',
      'unmapped null null null',
    ]);
    // The ids arrive on a later pass; the day is not read again, its rows are attributed in place.
    const later = await sweep(host, { scopeObjects: { read: objectIdOf }, cloudflareCosts: costs(async () => Promise.reject(new Error('unused'))) });
    expect(later.cloudflareCosts).toMatchObject({ due: 0, read: 0 });
    expect(preview().map((r) => `${r.attribution} ${r.tenantId} ${r.scopeId} ${r.previewTag}`)).toEqual([
      `scope ${OWNER} ${PREVIEW} pr-7`,
      `scope ${OWNER} ${PREVIEW} pr-7`,
    ]);
  });

  it('charges a preview script\'s unrecorded objects to the one tenant the copy ledger names (#3353)', async () => {
    const { sql, host, db } = directory();
    // The preview's copy, and a copy into the live script: a live script also holds scopes provisioned
    // into it, which the ledger never names, so its identity objects are the installation's, not the copy's.
    db.exec(`
      INSERT INTO scope_script_copies VALUES ('${OWNER}', '${PREVIEW}', '${PER_VERSION}', 'm1', 'done');
      INSERT INTO scope_script_copies VALUES ('${INSTALLER}', '${LIVE}', '${STABLE}', 'm2', 'retained');
    `);
    await sweep(host, { cloudflareCosts: costs(async () => USAGE) });
    const objects = (rows: { objectId: string | null; attribution: string; tenantId: string | null; scopeId: string | null }[]) =>
      rows.filter((r) => r.objectId !== null && r.objectId !== hex('a')).map((r) => `${r.objectId!.slice(0, 1)} ${r.attribution} ${r.tenantId ?? '-'} ${r.scopeId ?? '-'}`);
    // The ledger names the scopes copied into a script, not which object is which: no scope.
    expect(objects(listCostDayRows(sql))).toEqual([
      `c installation ${INSTALLER} -`, `c installation ${INSTALLER} -`, `d installation ${INSTALLER} -`, `d installation ${INSTALLER} -`,
      `b copy ${OWNER} -`, `b copy ${OWNER} -`,
    ]);
    // A script holding two tenants' copies names neither.
    db.exec(`INSERT INTO scope_script_copies VALUES ('${INSTALLER}', '01J00000000000000000000S09', '${PER_VERSION}', 'm3', 'done')`);
    expect(objects(attributeCostDay(USAGE, readCostDirectory(sql, DAY))).filter((l) => l.startsWith('b'))).toEqual(['b unmapped - -', 'b unmapped - -']);
  });

  it('attributes rows stored unmapped by the copy ledger on the next day read, and a recorded object id still wins', async () => {
    const { sql, host, db } = directory();
    await sweep(host, { cloudflareCosts: costs(async () => USAGE) });
    const preview = () => listCostDayRows(sql).filter((r) => r.objectId === hex('b')).map((r) => `${r.attribution} ${r.tenantId} ${r.scopeId}`);
    expect(preview()).toEqual(['unmapped null null', 'unmapped null null']);
    db.exec(`INSERT INTO scope_script_copies VALUES ('${OWNER}', '${PREVIEW}', '${PER_VERSION}', 'm1', 'done')`);
    const next = { day: '2026-11-21', workers: [], doInvocations: [], doObjects: [], namespaces: [] };
    recordCostDayRows(sql, { day: next.day, attemptedAt: NOW, usage: next });
    expect(preview()).toEqual([`copy ${OWNER} null`, `copy ${OWNER} null`]);
    await sweep(host, { scopeObjects: { read: objectIdOf }, cloudflareCosts: costs(async () => Promise.reject(new Error('unused'))) });
    expect(preview()).toEqual([`scope ${OWNER} ${PREVIEW}`, `scope ${OWNER} ${PREVIEW}`]);
  });

  it('records both objects of a scope in an app that runs both scope classes, one recorded before it did included (#3466)', async () => {
    const { sql, host } = directory();
    const supervised: CloudflareUsageDay = {
      ...USAGE,
      doObjects: [...USAGE.doObjects, { namespaceId: 'ns-both', objectId: hex('e'), rowsRead: 0, rowsWritten: 9, storageWriteUnits: 0, duration: 0 }],
      namespaces: [...USAGE.namespaces, { id: 'ns-both', script: STABLE, class: 'SupervisedScopeDO' }],
    };
    const due = (retryMs: number) => scopeObjectsDueRows(sql, { nowMs: Date.now(), retryMs, limit: 10 }).map((t) => t.scopeId);
    const moved = () => listCostDayRows(sql).filter((r) => r.objectId === hex('e')).map((r) => `${r.attribution} ${r.tenantId} ${r.scopeId} ${r.quantity}`);
    // Recorded while the app ran one class. Nothing is asked again before a bill names an object of the second.
    await sweep(host, { scopeObjects: { read: objectIdOf }, cloudflareCosts: costs(async () => USAGE) });
    expect(due(0)).toEqual([]);
    recordCostDayRows(sql, { day: DAY, attemptedAt: NOW, usage: supervised });
    expect(moved()).toEqual(['unmapped null null 9']);
    // Then the scopes in that script are, and only past the retry: an app that still names one is asked daily at most.
    expect([due(86_400_000), due(0)]).toEqual([[], [LIVE]]);

    const asked = await sweep(host, { scopeObjects: { read: async () => [hex('a'), hex('e')], retryMs: 0 } });
    expect(asked.scopeObjects).toMatchObject({ asked: 1, recorded: 2, failed: 0 });
    expect(moved()).toEqual([`scope ${INSTALLER} ${LIVE} 9`]);
    // With both recorded it is not due, though the script still bills one the ledger cannot name.
    recordCostDayRows(sql, { day: DAY, attemptedAt: NOW, usage: { ...supervised, doObjects: supervised.doObjects.map((o) => (o.objectId === hex('e') ? { ...o, objectId: hex('f') } : o)) } });
    expect(due(0)).toEqual([]);
  });

  it('counts a day from the catalog alone once, leaves it unread, and keeps that count when the analytics are read', async () => {
    const { sql, host } = directory();
    const counted = () => listCostDayRows(sql).filter((r) => r.dimension === 'wfp_catalog_script_days').map((r) => r.script);
    let asked = 0;
    const catalogOnly = {
      ...costs(async () => (asked++, { day: DAY, workers: [], doInvocations: [], doObjects: [], namespaces: [], catalogScripts: [{ script: STABLE }] })),
      catalogOnly: true,
      retryMs: 0,
    };
    await sweep(host, { cloudflareCosts: catalogOnly });
    await sweep(host, { cloudflareCosts: catalogOnly });
    expect(asked).toBe(1);
    expect(listCostRollupDayRows(sql)).toMatchObject([{ day: DAY, readAt: null, rows: 1, error: null }]);
    // The credential is back: the day is still due, and the catalog has moved on since it was counted.
    const later = await sweep(host, { cloudflareCosts: { ...costs(async () => ({ ...USAGE, catalogScripts: [{ script: PER_VERSION }] })), retryMs: 0 } });
    expect(later.cloudflareCosts).toMatchObject({ due: 1, read: 1 });
    expect(counted()).toEqual([`catalog-count:${STABLE}:live`]);
    expect(listCostRollupDayRows(sql)).toMatchObject([{ day: DAY, readAt: NOW, rows: 15 }]);
  });

  it('counts the days from the catalog while the analytics fail, and keeps that count when they are read later', async () => {
    const { sql, host } = directory();
    const EARLIER = '2026-11-19';
    const usageOf = (day: string, script: string) => ({ day, workers: [], doInvocations: [], doObjects: [], namespaces: [], catalogScripts: [{ script }] });
    const failing = {
      ...costs(async () => Promise.reject(new Error('GraphQL: not authorized'))),
      count: async (day: string) => usageOf(day, STABLE),
      lookbackDays: 2,
      retryMs: 0,
    };
    const first = await sweep(host, { cloudflareCosts: failing });
    expect(first.errors).toEqual([{ kind: 'cost-rollup', id: EARLIER, error: 'GraphQL: not authorized' }]);
    expect(listCostRollupDayRows(sql)).toMatchObject([
      { day: EARLIER, readAt: null, rows: 1, error: 'GraphQL: not authorized' },
      { day: DAY, readAt: null, rows: 1, error: null },
    ]);
    // The same failure again is the same standing one: the counts beside it did not end the run.
    const second = await sweep(host, { cloudflareCosts: failing });
    expect(second.errors).toEqual([]);
    expect(second.cloudflareCosts).toMatchObject({ repeated: 1, streak: { failures: 2 } });
    // Read late, when the directory no longer names what it did: the count taken then stands.
    await sweep(host, { cloudflareCosts: { ...costs(async (day) => usageOf(day, PER_VERSION)), lookbackDays: 2, retryMs: 0 } });
    expect(listCostDayRows(sql).map((r) => `${r.day} ${r.script}`)).toEqual([`${EARLIER} catalog-count:${STABLE}:live`, `${DAY} catalog-count:${STABLE}:live`]);
    expect(listCostRollupDayRows(sql)).toMatchObject([{ day: EARLIER, readAt: NOW, rows: 1 }, { day: DAY, readAt: NOW, rows: 1 }]);
  });

  it('keeps a failed day unread and its rows untouched, and asks a failed scope again only after the retry', async () => {
    const { sql, host, db } = directory();
    const failing = await sweep(host, {
      scopeObjects: { read: async () => Promise.reject(new Error('this deployment predates the route')) },
      cloudflareCosts: costs(async () => Promise.reject(new Error('GraphQL: not authorized'))),
    });
    expect(failing.scopeObjects).toMatchObject({ asked: 2, recorded: 0, failed: 2 });
    expect(failing.errors).toEqual([{ kind: 'cost-rollup', id: DAY, error: 'GraphQL: not authorized' }]);
    expect(listCostRollupDayRows(sql)).toMatchObject([{ day: DAY, readAt: null, rows: null, error: 'GraphQL: not authorized', failingCount: 1 }]);
    // Within the retry nobody is asked; past it (retryMs 0) both are, and both are recorded.
    expect(scopeObjectsDueRows(sql, { nowMs: Date.now(), retryMs: 86_400_000, limit: 10 })).toEqual([]);
    const healed = await sweep(host, {
      scopeObjects: { read: objectIdOf, retryMs: 0 },
      cloudflareCosts: { ...costs(async () => USAGE), retryMs: 0 },
    });
    expect(healed.scopeObjects).toMatchObject({ recorded: 2 });
    expect(healed.cloudflareCosts).toMatchObject({ read: 1, streak: null });
    expect(listCostRollupDayRows(sql)).toMatchObject([{ day: DAY, error: null, rows: 14 }]);
    // A scope whose data moves to another script holds a new object, so it is due again; the
    // preview fork comes first, newest.
    db.exec(`UPDATE scopes SET serving_ref = 'tenant-a-crm-eu' WHERE scope_id = '${LIVE}'`);
    expect(scopeObjectsDueRows(sql, { nowMs: Date.now(), retryMs: 0, limit: 10 })).toEqual([
      { tenantId: INSTALLER, scopeId: LIVE, script: 'tenant-a-crm-eu', vertical: 'tenant-a/crm', kind: 'live', versionId: null, previewTag: null },
    ]);
  });

  it("tells D-88's serving ceiling each day it records, and a throw there unrecords nothing (#3186)", async () => {
    const { sql, host } = directory();
    const told: string[] = [];
    const report = await sweep(host, {
      scopeObjects: { read: objectIdOf },
      cloudflareCosts: { ...costs(async () => USAGE), onRecorded: async (day) => { told.push(day); throw new Error('directory busy'); } },
    });
    expect(told).toEqual([DAY]);
    expect(report.cloudflareCosts).toMatchObject({ read: 1, failed: 0, recorded: 14 });
    expect(report.errors).toEqual([{ kind: 'cost-rollup', id: `${DAY}:after`, error: 'directory busy' }]);
    expect(listCostRollupDayRows(sql)).toMatchObject([{ day: DAY, error: null, rows: 14 }]);
  });
});

describe('the dispatch namespace script count (#3316)', () => {
  it('is one platform row a day with no tenant, and none when the day carries no count', () => {
    const base = { day: '2026-11-20', workers: [], doInvocations: [], doObjects: [], namespaces: [] };
    const dir = readCostDirectory(directory().sql, '2026-11-20');
    const rows = attributeCostDay({ ...base, dispatchScripts: 1_200 }, dir);
    expect(rows).toMatchObject([{ script: 'dispatch-namespace', dimension: 'dispatch_scripts', attribution: 'platform', tenantId: null, quantity: '1200' }]);
    expect(attributeCostDay(base, dir)).toEqual([]);
    // An empty namespace is a reading, not a list that was never read.
    expect(attributeCostDay({ ...base, dispatchScripts: 0 }, dir)).toMatchObject([{ dimension: 'dispatch_scripts', quantity: '0' }]);
  });
});

describe('R2 (#3316)', () => {
  it("charges a tenant's own file bucket to it by the ledger or the name the platform gave it, and every other bucket to the platform", () => {
    const { db, sql } = directory();
    const ledgered = `blob-tenant-a-crm-files-${INSTALLER.toLowerCase()}`;
    db.exec(`INSERT INTO blob_stores VALUES ('${INSTALLER}', 'tenant-a/crm', 'FILES', 'r2', '${ledgered}', '2026-11-10T00:00:00.000Z')`);
    // A tenant whose ledger moved to its own directory object: the name still says whose it is.
    const named = `blob-tenant-a-crm-files-${OWNER.toLowerCase()}`;
    // A hashed long name in no ledger here: a tenant's, but not one this directory can name.
    const hashed = 'blob-some-very-long-vertical-name-with-a-long-bin-0123456789abcdef';
    const rows = attributeCostDay(
      {
        day: DAY, workers: [], doInvocations: [], doObjects: [], namespaces: [],
        r2: {
          storage: [
            { bucket: ledgered, payloadBytes: 2_000_000_000, metadataBytes: 1_000 },
            { bucket: named, payloadBytes: 5, metadataBytes: 0 },
            { bucket: hashed, payloadBytes: 7, metadataBytes: 0 },
            { bucket: 'substrat-scope-backups', payloadBytes: 9_000, metadataBytes: 100 },
          ],
          operations: [
            { bucket: ledgered, actionType: 'PutObject', requests: 3 },
            { bucket: ledgered, actionType: 'ListObjects', requests: 2 },
            { bucket: ledgered, actionType: 'GetObject', requests: 40 },
            { bucket: ledgered, actionType: 'HeadObject', requests: 1 },
            // Free: no row.
            { bucket: ledgered, actionType: 'DeleteObject', requests: 6 },
            { bucket: 'substrat-scope-backups', actionType: 'UploadPart', requests: 11 },
          ],
        },
      },
      readCostDirectory(sql, DAY),
    );
    expect(rows.map((r) => [r.script, r.objectClass ?? '-', r.dimension, r.attribution, r.tenantId ?? '-', r.vertical ?? '-', r.quantity].join(' '))).toEqual([
      // The day's R2 was read: what tells a day with no R2 from a day whose R2 was not read.
      'r2-read - r2_read platform - - 1',
      `r2:${ledgered} R2Bucket r2_storage_bytes bucket ${INSTALLER} tenant-a/crm 2000001000`,
      `r2:${named} R2Bucket r2_storage_bytes bucket ${OWNER} - 5`,
      `r2:${hashed} R2Bucket r2_storage_bytes unknown - - 7`,
      'r2:substrat-scope-backups R2Bucket r2_storage_bytes platform - - 9100',
      `r2:${ledgered} R2Bucket r2_class_a_ops bucket ${INSTALLER} tenant-a/crm 5`,
      `r2:${ledgered} R2Bucket r2_class_b_ops bucket ${INSTALLER} tenant-a/crm 41`,
      'r2:substrat-scope-backups R2Bucket r2_class_a_ops platform - - 11',
    ]);
  });

  it("counts the requests no bucket owns in the account's own platform share, never on a tenant, and the day's total is what was reported", () => {
    const rows = attributeCostDay(
      {
        day: DAY, workers: [], doInvocations: [], doObjects: [], namespaces: [],
        r2: {
          storage: [{ bucket: R2_ACCOUNT_BUCKET, payloadBytes: 10, metadataBytes: 5 }],
          operations: [
            { bucket: R2_ACCOUNT_BUCKET, actionType: 'ListBuckets', requests: 4 },
            { bucket: R2_ACCOUNT_BUCKET, actionType: 'PutBucket', requests: 1 },
            { bucket: R2_ACCOUNT_BUCKET, actionType: 'UsageSummary', requests: 6 },
          ],
        },
      },
      readCostDirectory(directory().sql, DAY),
    );
    const account = rows.filter((r) => r.script === `r2:${R2_ACCOUNT_BUCKET}`);
    expect(account.map((r) => [r.dimension, r.attribution, r.tenantId, r.quantity].join(' '))).toEqual([
      'r2_storage_bytes platform  15',
      'r2_class_a_ops platform  5',
      'r2_class_b_ops platform  6',
    ]);
    expect(rows.filter((r) => r.tenantId !== null)).toEqual([]);
  });

  it('counts every unnamed script, object and container in the platform share, never on a tenant', () => {
    const U = COST_UNNAMED_LABEL;
    const rows = attributeCostDay(
      {
        day: DAY, namespaces: [],
        workers: [{ script: U, cpuTimeUs: 7 }],
        doInvocations: [{ namespaceId: U, script: U, requests: 3 }],
        doObjects: [{ namespaceId: U, objectId: U, rowsRead: 4, rowsWritten: 0, storageWriteUnits: 0, duration: 0 }],
        containers: [{ applicationId: U, instanceId: U, tenant: null, app: null, cpuTimeSec: 2, allocatedMemory: 0, allocatedDisk: 0, txBytes: 9 }],
      },
      readCostDirectory(directory().sql, DAY),
    );
    expect(rows.every((r) => r.tenantId === null)).toBe(true);
    expect(rows.filter((r) => r.script === U).map((r) => [r.dimension, r.attribution, r.quantity].join(' '))).toEqual(['worker_cpu_us platform 7', 'do_requests platform 3', 'do_rows_read platform 4']);
    expect(rows.map((r) => r.attribution)).not.toContain('scope');
    expect(rows.find((r) => r.dimension === 'container_egress_bytes')).toMatchObject({ attribution: 'platform', quantity: '9' });
  });

  it('marks a day whose R2 was read even when it holds no bucket, and no day whose R2 was not', () => {
    const dir = readCostDirectory(directory().sql, DAY);
    const base = { day: DAY, workers: [], doInvocations: [], doObjects: [], namespaces: [] };
    expect(attributeCostDay({ ...base, r2: { storage: [], operations: [] } }, dir).map((r) => r.dimension)).toEqual(['r2_read']);
    expect(attributeCostDay(base, dir)).toEqual([]);
  });

  it('adds R2 alone to a read day without it, once, and leaves the day\'s other rows as they were', () => {
    const { sql } = directory();
    const day = '2026-11-20';
    expect(recordCostR2Rows(sql, { day, r2: { storage: [], operations: [] } })).toEqual({ refused: 'not-read' });
    recordCostDayRows(sql, { day, attemptedAt: NOW, usage: USAGE });
    const before = listCostDayRows(sql).length;
    expect(costR2DueRows(sql, { since: '2026-11-01', until: '2026-11-30' })).toEqual([day]);
    expect(costR2DueRows(sql, { since: '2026-11-21', until: '2026-11-30' })).toEqual([]);
    const r2 = { storage: [{ bucket: 'substrat-lake', payloadBytes: 10, metadataBytes: 0 }], operations: [] };
    expect(recordCostR2Rows(sql, { day, r2 })).toEqual({ recorded: 2 });
    expect(listCostDayRows(sql)).toHaveLength(before + 2);
    expect(costR2DueRows(sql, { since: '2026-11-01', until: '2026-11-30' })).toEqual([]);
    expect(recordCostR2Rows(sql, { day, r2 })).toEqual({ refused: 'already-recorded' });
    expect(listCostRollupDayRows(sql)).toMatchObject([{ day, rows: before + 2 }]);
  });

  it('re-reads R2 for a read day without it on a later pass, after a failure, within the 31 days R2 answers for', async () => {
    const { sql, host } = directory();
    // Read without R2, as a refused R2 query leaves it; and a day older than R2 keeps, read the same way.
    recordCostDayRows(sql, { day: DAY, attemptedAt: NOW, usage: USAGE });
    recordCostDayRows(sql, { day: '2026-10-01', attemptedAt: NOW, usage: { ...USAGE, day: '2026-10-01' } });
    const asked: string[] = [];
    const pass = (r2: (day: string) => Promise<NonNullable<CloudflareUsageDay['r2']>>) =>
      sweep(host, { cloudflareCosts: { ...costs(async () => { throw new Error('every day was read'); }), readR2: async (day) => { asked.push(day); return r2(day); } } });
    const failed = await pass(async () => { throw new Error('unknown field bucketName_gt'); });
    expect(failed.cloudflareCosts?.r2).toEqual({ due: 1, read: 0, failed: 1, failure: `${DAY}: unknown field bucketName_gt` });
    expect(costR2DueRows(sql, { since: '2026-10-01', until: DAY })).toEqual(['2026-10-01', DAY]);
    const read = await pass(async () => ({ storage: [], operations: [] }));
    expect(read.cloudflareCosts?.r2).toEqual({ due: 1, read: 1, failed: 0, failure: null });
    expect(asked).toEqual([DAY, DAY]);
    expect(costR2DueRows(sql, { since: '2026-10-21', until: DAY })).toEqual([]);
  });
});
