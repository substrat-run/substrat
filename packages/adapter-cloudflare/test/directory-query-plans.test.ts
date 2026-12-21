import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { tenantOwnerOf, ulid } from '@substrat-run/kernel';
import { registryStub, tenantDirectoryStub, type TenantDirectoryDO } from '../src/directory-objects.js';
import { ensureDirectorySummaryProjection, type DirectorySummaryConfig } from '../src/directory-object-summary.js';
import { appInstallIndexStub, ensureInstallProjection, type InstallProjectionConfig } from '../src/app-install-index.js';
import { offendingSteps, planned, SqlWatch } from './sql-plan-guard.js';
import { seed } from './directory-split-fixture.js';

/**
 * K-68 step A1 (a): every statement the dual-write, its claims, the backfill, the comparison, the tenant
 * summary and the install index run, planned by SQLite, and none may read a table whole or sort one that
 * no index orders. #4927 found two such reads by their bill (60 USD a day, 2.5 billion rows an hour):
 * this finds the next one by its plan, in the PR that adds it. A scenario runs each component against
 * objects that hold rows, the statements it ran are the ones planned, so a statement added later is judged
 * without anyone listing it.
 */
const MINUTE = 60_000;

/**
 * What a plan may still do, each entry with the reason it is allowed. Two kinds, and they are not equal:
 * `bounded` is small by construction (a row per owner or per mirrored table, a queue that is empty at rest,
 * one tenant's own object), so reading it whole costs what the fleet is, not what time makes it; `finding`
 * is a read whose cost grows with a table that grows, found by this test the day it was written, and kept
 * here so that the next one fails instead of joining it. A finding leaves this list by getting an index
 * (or a page that is read once), never by widening an entry. An entry that matches nothing fails the test:
 * the list cannot outlive the statement it excused.
 */
interface Allowed {
  id: string;
  kind: 'bounded' | 'finding';
  /** Which statements: the component that ran it and a test of its normalized text. */
  component?: string;
  query: RegExp;
  /** The tables a page read of `query` may be of (a new table has to be named here, on purpose). */
  tables?: readonly string[];
  reason: string;
}

/** The mirrored tables a tenant's backfill/comparison page reads by `tenant_id` (or a join to it) and sorts for every page. */
const SORTED_TENANT_PAGES = [
  '_substrat_markup_schedule', 'scope_studio_admissions', 'orgs', '_substrat_model_usage', '_substrat_build_usage',
  'lifecycle_revisions', 'peer_bindings', '_substrat_connect_links', '_substrat_findings', '_substrat_finding_rules',
  '_substrat_support_grants', '_substrat_scope_storage', '_substrat_scope_attachment_storage', '_substrat_scope_store_storage',
] as const;
/** …and the ones it walks in index order of the key while the filter on `tenant_id` rejects other tenants' rows on the way. */
const FILTERED_TENANT_PAGES = [
  'scope_reconcile_marks', 'pass_receipt_priors', 'hostnames', '_substrat_connections', '_substrat_connection_grants',
  '_substrat_subject_keys', '_substrat_scope_storage_attempts', '_substrat_scope_objects', '_substrat_meter_days_woken',
] as const;

const ALLOWED: readonly Allowed[] = [
  { id: 'mirror-tables', kind: 'bounded', query: /FROM directory_mirror_tables\b/, reason: 'one row per mirrored table (about sixty): when each was switched on' },
  { id: 'cutover-rows', kind: 'bounded', query: /FROM directory_mirror_cutover\b/, reason: 'one row per tenant that is or was cut over (3e), read by the drain: the fleet, not time. The write guards read it as well, as a subquery in the trigger of every mirrored table.' },
  { id: 'fill-owners', kind: 'bounded', query: /FROM directory_mirror_fill\b/, reason: 'the backfill’s own row per owner (a tenant, or the registry) in this run: tenants, not time' },
  { id: 'verify-owners', kind: 'bounded', query: /FROM directory_mirror_verify\b/, reason: 'the comparison’s own row per owner, read by the staff status page and the alarm: tenants, not time' },
  { id: 'claims-due', kind: 'bounded', query: /\bdirectory_mirror_claims_due\b/, reason: 'owners whose claims wait for the registry, drained by the flush: empty at rest, at most the tenants' },
  { id: 'tenant-count', kind: 'bounded', query: /^SELECT COUNT\(\*\) AS n FROM tenants$/, reason: 'a count off the covering index of one table that is the fleet, once per status read' },
  { id: 'unprocessed-versions', kind: 'bounded', query: /FROM vertical_versions WHERE (migrations_split|migration_digest_derived) IS NULL/, reason: 'a partial index of the versions not yet processed (vertical_versions_unsplit, …): empty at rest' },
  { id: 'epoch-marker', kind: 'bounded', component: 'tenant-object', query: /FROM "lifecycle_revisions" t WHERE NOT \(t\."subject" = 'directory:epoch'\) ORDER BY t\."subject" LIMIT \?$/, reason: 'a page in key order that leaves out one marker row, so it still ends at its LIMIT' },
  { id: 'registry-tenant-list', kind: 'bounded', component: 'registry', query: /FROM _substrat_registry_tenants WHERE/, reason: 'the staff team list searches every tenant summary: tenants, not time, and staff only' },
  {
    id: 'tenant-own-rows', kind: 'bounded', component: 'tenant-object',
    query: /FROM (hostnames|scopes|_substrat_directory_crossings|_substrat_install_projected)\b|^SELECT h\.tenant_id, h\.scope_id/,
    reason: 'a tenant’s directory object holds one tenant, so a table of it is that tenant’s rows',
  },
  { id: 'install-index-own-rows', kind: 'bounded', component: 'install-index', query: /FROM (scopes|_substrat_install_index_tenants)\b/, reason: 'an app’s index holds that app’s installs, and a fleet read of it is its answer: its size is the answer’s size' },
  { id: 'route-hostnames', kind: 'bounded', component: 'directory', query: /^SELECT h\.(hostname FROM hostnames h|tenant_id, h\.scope_id)/, reason: 'the route publication of one tenant or scope: its own hostnames' },
  {
    id: 'mirror-version-counts', kind: 'finding', query: /^SELECT COUNT\(\*\) AS n(, COALESCE\(SUM\(deleted\), 0\) AS d, MAX\(version\) AS v)? FROM directory_mirror_(rows|parked)$/,
    reason: 'an object’s status counts its whole version table (a row per mirrored row, tombstones for a day) and its parked changes. Staff status reads only, never an apply; in the registry the table is every global row.',
  },
  {
    id: 'outbox-reads', kind: 'finding', component: 'directory', query: /FROM directory_mirror_outbox\b/,
    reason: 'the dual-write queue has no index on its target. Empty at rest, so each read is cheap; during a burst the comparison reads it once per page (`queued`), so a burst of N queued rows costs N rows per page.',
  },
  {
    id: 'tenant-pages-sorted', kind: 'finding', component: 'directory', tables: SORTED_TENANT_PAGES, query: /^SELECT t\.\*, json_array/,
    reason: 'a tenant’s page of a table is read by `tenant_id` and sorted by the key, so every page sorts all of that tenant’s rows in the table: pages × rows, quadratic in a tenant’s rows. Needs an index on (tenant_id, key).',
  },
  {
    id: 'tenant-pages-filtered', kind: 'finding', component: 'directory', tables: FILTERED_TENANT_PAGES, query: /^SELECT t\.\*, json_array/,
    reason: 'a tenant’s page is read in the key’s index order while a filter on `tenant_id` rejects other tenants’ rows on the way, so a tenant late in key order reads the table up to its rows. Needs an index on (tenant_id, key).',
  },
  {
    id: 'tenant-pages-by-connection', kind: 'finding', component: 'directory', query: /^SELECT t\.\*, json_array\(.*WHERE \(\(t\."connection_id" IN \(SELECT c\.id FROM _substrat_connections c WHERE c\.tenant_id = \?\)\)\)/,
    tables: ['_substrat_connection_secrets', '_substrat_connection_keys', '_substrat_connector_state'],
    reason: 'a tenant’s page of a connection’s rows scans `_substrat_connections` to find the tenant’s connections, once per page, with no index on its tenant.',
  },
];

const tableOf = (query: string) => /FROM "(\w+)" t\b/.exec(query)?.[1];
const allows = (a: Allowed, p: { component: string; query: string }) =>
  (a.component === undefined || a.component === p.component) &&
  a.query.test(p.query) &&
  (a.tables === undefined || a.tables.includes(tableOf(p.query) ?? ''));

const tenantObject = (id: string) => tenantDirectoryStub(env.TENANT_DIRECTORY, id, 'global');

const dump = (offences: unknown) => JSON.stringify(offences, null, 2);

describe('directory statements plan on their indexes (K-68 step A1)', () => {
  it('no statement scans a table or sorts without an index', async () => {
    const watch = new SqlWatch();
    const directory = env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(`plans-${ulid()}`));
    const registry = registryStub(env.DIRECTORY_REGISTRY);
    await watch.watch('directory', directory);
    await watch.watch('registry', registry);

    const world = await runInDurableObject(directory, (_i, state) => seed(state.storage.sql));
    const [t, other] = [tenantObject(world.t), tenantObject(world.other)];
    await watch.watch('tenant-object', t);
    await watch.watch('tenant-object', other);

    // 3c and 3d: fill every owner, then compare every owner with its object.
    await directory.settleDirectoryBackfill();
    await directory.settleDirectoryVerify();
    // 3b: writes after the fill, through the triggers, and a hostname that moves (a release and a claim).
    await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      sql.exec(`UPDATE orgs SET name = 'Renamed' WHERE org_id = ?`, world.orgs[0]);
      sql.exec(`DELETE FROM orgs WHERE org_id = ?`, world.orgs[1]);
      sql.exec(`DELETE FROM hostnames WHERE hostname = ?`, world.hostname);
    });
    await directory.settleDirectoryMirror();
    await directory.settleDirectoryVerify();
    await directory.directoryMirrorStatus();
    await t.mirrorStatus();
    await registry.mirrorStatus();

    // The tenant summary and the install index run from the object's own alarm, switched on by injection.
    const at = new Date().toISOString();
    const vertical = `app-${ulid().toLowerCase()}`;
    const index = appInstallIndexStub(env.APP_INSTALL_INDEX, vertical);
    await watch.watch('install-index', index);
    await runInDurableObject(t, async (instance: TenantDirectoryDO, state) => {
      const sql = state.storage.sql;
      ensureDirectorySummaryProjection(sql);
      ensureInstallProjection(sql);
      Object.assign(instance, {
        summaryConfig: { send: (s) => registryStub(env.DIRECTORY_REGISTRY).applyTenantSummary(s), intervalMs: 0, retryMs: MINUTE } satisfies DirectorySummaryConfig,
        installConfig: { send: (i) => appInstallIndexStub(env.APP_INSTALL_INDEX, i.vertical).applyTenantInstalls(i), intervalMs: 0, retryMs: MINUTE } satisfies InstallProjectionConfig,
      });
      sql.exec(`INSERT INTO scopes (scope_id, tenant_id, vertical, created_at) VALUES (?, ?, ?, ?)`, `s-${ulid()}`, world.t, vertical, at);
      instance.recordCrossing(tenantOwnerOf(world.t), 'global', { crossingId: ulid(), kind: 'plans', namespace: 'hostname', key: `${ulid().toLowerCase()}.example`, holder: tenantOwnerOf(world.t) });
      await instance.alarm();
    });
    await index.status();
    await index.listScopes({ vertical });
    await registry.listTenantSummaries({ search: 'b-', limit: 10 });

    watch.release();
    const { plans, unplannable } = await planned(watch);
    const components = [...new Set(plans.map((p) => p.component))].sort();
    expect({ components, unplannable }).toEqual({ components: ['directory', 'install-index', 'registry', 'tenant-object'], unplannable: [] });
    const offending = plans.map((p) => ({ ...p, steps: offendingSteps(p) })).filter((o) => o.steps.length > 0);
    // Every statement the scenario ran is planned, and the scenario ran enough of them for this to be a gate.
    expect(plans.length).toBeGreaterThan(150);
    // What is not excused is a bug in this PR or a statement to excuse with a reason.
    const unexcused = offending.filter((o) => !ALLOWED.some((a) => allows(a, o)));
    expect(dump(unexcused.map((o) => ({ component: o.component, query: o.query.slice(0, 260), steps: o.steps })))).toBe(dump([]));
    // An entry nothing matches is stale: the statement it excused is gone, or has been fixed.
    expect(ALLOWED.filter((a) => !offending.some((o) => allows(a, o))).map((a) => a.id)).toEqual([]);
  // Over the 2 s workerd budget on purpose (about 3 s in CI): it is the whole scenario, one fill and two comparisons
  // of three owners, because every statement it plans is one the scenario ran. 30 s is 10× its duration.
  }, 30_000);
});
