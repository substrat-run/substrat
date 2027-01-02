/**
 * Where each of the directory's tables goes when the directory splits (K-68, directory split;
 * rfc/tenant-scale.md §3 and §7.1), and the DDL the two new objects run.
 *
 * Step 3a only: the registry and the tenant directory object are created EMPTY, with these tables,
 * and nothing writes them yet. Dual-write (3b), backfill (3c), verify (3d) and the cut-overs (3e,
 * 3f) come after step 2.
 *
 * The DDL is not a copy. Each object runs the directory's own statements (`DIRECTORY_DDL_PLAN`),
 * filtered to the tables placed in it, then the columns and indexes `ensureDirectoryColumns` adds to
 * a directory after its first shape. So a table in a new object has the column set the directory's
 * table has, and 3b and 3c copy a row by column name with nothing to translate. The column and index
 * half IS a copy (it lives in a method of `ControlPlaneDO`), and `test/directory-objects.test.ts`
 * holds it to a freshly built directory, table by table: a column added to the directory and not
 * here is red there.
 *
 * `to`:
 * - `registry`: the one global object (rfc §7.1: what must be unique or the same for every tenant).
 * - `tenant`: each tenant's directory object.
 * - `both`: the table exists in each. Which rows go where is the RFC row quoted beside it.
 * - `lake`: in neither object. Shipped to the lake by step 2 and read there (K-70).
 *
 * `ambiguous` names a placement the RFC leaves open or does not cover, and what this PR assumed.
 * The PR lists every one of them for the owner.
 */
import { APP_ENVIRONMENT_CONNECTOR_RECORDINGS_COLUMNS, APP_ENVIRONMENT_EARLIER_MAJORS_COLUMNS, APP_ENVIRONMENT_EFFECTS_COLUMNS, APP_ENVIRONMENT_PEER_PAIRS_COLUMNS, APP_ENVIRONMENT_PEER_RECORDINGS_COLUMNS, APP_ENVIRONMENT_SERVING_COLUMNS, APP_ENVIRONMENT_SETTINGS_COLUMNS, DIRECTORY_CLAIMS_DDL, DIRECTORY_CROSSINGS_DDL, executableSqlStatements } from '@substrat-run/kernel';
import { ACCESS_LOG_ACTOR_INDEX_DROP, DIRECTORY_DDL_PLAN } from './control-plane-do.js';

export type DirectoryObjectKind = 'registry' | 'tenant';
export type Placement = DirectoryObjectKind | 'both' | 'lake';

export interface TablePlacement {
  to: Placement;
  /** The RFC's "goes to" for the table, in its words. */
  rfc: string;
  ambiguous?: string;
}

export const DIRECTORY_PLACEMENT: Readonly<Record<string, TablePlacement>> = {
  // ── rfc §3.1, the tables written in DIRECTORY_DDL ──────────────────────────────────────────
  tenants: {
    to: 'both',
    rfc: 'G for id and slug uniqueness; D authoritative for name and status; X projection',
    ambiguous:
      'The uniqueness of id and slug is a claim in the registry (`_substrat_directory_claims`), not this table. ' +
      'The registry also keeps a `tenants` row as the projection §7.3 sends a status to ("projects to the registry ' +
      'and the index for lists"); K-68 leaves open whether the registry keeps it. Assumed: it does, and decides nothing from it.',
  },
  scopes: { to: 'tenant', rfc: 'D; the routing columns to KV' },
  scope_script_copies: { to: 'tenant', rfc: 'D, claimed by the tenant object’s alarm' },
  scope_sign_in_holds: {
    to: 'tenant',
    rfc: 'not covered (K-67, after the RFC)',
    ambiguous:
      'A transient hold on one scope’s sign-in delivery, beside the scope row it records on. Assumed: D, and never mirrored: ' +
      'a tenant whose scopes are cut over keeps its holds in its object, judged in one unit with the row (step 3e, #4133).',
  },
  outside_connector_starts: {
    to: 'registry',
    rfc: 'not covered (#2614, after the RFC)',
    ambiguous:
      'A lease row per call into an outside connector release in flight, beside the release approvals it is read against, which are ' +
      'platform-wide. Rows name a tenant’s connection, but a revoke reads them across every tenant by (provider, digest). ' +
      'Deleted when the call returns or the lease runs out. Assumed: G, and never mirrored.',
  },
  outside_connector_deliveries: {
    to: 'registry',
    rfc: 'not covered (#2614, after the RFC)',
    ambiguous:
      'The release stamped on each outside connector delivery still owed, read by a revoke across every tenant by (provider, digest), ' +
      'as it reads the connections that select a release. Deleted when the delivery settles. Assumed: G, and never mirrored.',
  },
  // K-70: each outside connector release's own record, where its approvals were read from: platform-wide, as its admin rows are.
  outside_connector_releases: { to: 'registry', rfc: 'G' },
  // K-70: a store driver's attestations and good rollouts, platform-wide as the drivers are.
  store_driver_attestations: { to: 'registry', rfc: 'G' },
  store_driver_good_rollouts: { to: 'registry', rfc: 'G' },
  scope_studio_admissions: {
    to: 'tenant',
    rfc: 'not covered (K-70, after the RFC)',
    ambiguous:
      'A live scope’s newest studio admission, taken from the admin rows of the tenant holding it and gone with the scope’s row. ' +
      'Written where those rows are written, in the same unit. Assumed: D, as the scope is. ' +
      'It moves to the tenant’s object with the admin log’s writer (step 3f, B5), never before: a projection of rows written in the directory, ' +
      'it is copied by the mirror as they change, and no flip freezes it in (`CUTOVER_TABLES`).',
  },
  scope_reconcile_marks: {
    to: 'tenant',
    rfc: 'not covered (K-70, after the RFC)',
    ambiguous:
      'A scope’s newest provision receipt or kill-switch row, taken from the admin rows of the tenant holding it. ' +
      'Written where those rows are written, in the same unit. Assumed: D, as the scope is. ' +
      'It moves to the tenant’s object with the admin log’s writer (step 3f, B5), never before: a projection of rows written in the directory, ' +
      'it is copied by the mirror as they change, and no flip freezes it in (`CUTOVER_TABLES`).',
  },
  pass_receipt_priors: {
    to: 'tenant',
    rfc: 'not covered (K-70, after the RFC)',
    ambiguous:
      'The row before each provision receipt the admin log still holds, taken when the receipt is written. ' +
      'Written where those rows are written, in the same unit. Assumed: D, as the scope is. ' +
      'It moves to the tenant’s object with the admin log’s writer (step 3f, B5), never before: a projection of rows written in the directory, ' +
      'it is copied by the mirror as they change, and no flip freezes it in (`CUTOVER_TABLES`).',
  },
  scope_sign_in_detached: {
    to: 'tenant',
    rfc: 'not covered (#4134, after the RFC)',
    ambiguous: 'A transient record of a detached sign-in delivery in flight, beside the holds, wherever they are. Assumed: D, and never mirrored.',
  },
  hostnames: {
    to: 'tenant',
    rfc: 'G owns uniqueness; D owns the binding; KV serves it',
    ambiguous:
      'Uniqueness is the registry’s `hostname` claim (hostname → tenant, scope); the binding row (surface, region, ' +
      'issuance state) is the tenant’s. §5.5 counts ≈150 K hostname rows in the registry: read as the claim rows.',
  },
  tenant_stores: { to: 'tenant', rfc: 'D' },
  blob_stores: { to: 'tenant', rfc: 'D' },
  verticals: { to: 'registry', rfc: 'G; per-version policy to KV keyed by version id' },
  vertical_versions: { to: 'registry', rfc: 'G, manifests to R2 by digest; per-version policy to KV' },
  vertical_channels: { to: 'registry', rfc: 'G' },
  vertical_channel_history: { to: 'registry', rfc: 'G' },
  orgs: { to: 'tenant', rfc: 'D' },
  _substrat_tenant_tuples: { to: 'tenant', rfc: 'D' },
  _substrat_roles: { to: 'tenant', rfc: 'D' },
  _substrat_entitlements: { to: 'tenant', rfc: 'D, projected to scopes as today' },
  _substrat_identity_pools: { to: 'registry', rfc: 'G' },
  _substrat_connections: { to: 'tenant', rfc: 'D' },
  _substrat_connection_secrets: { to: 'tenant', rfc: 'D, sealed as today' },
  _substrat_connection_keys: { to: 'tenant', rfc: 'D' },
  _substrat_connection_grants: { to: 'tenant', rfc: 'D' },
  // #4857: a connection grant narrowed to one entity of its scope, beside the family it rides with.
  _substrat_connection_entity_grants: { to: 'tenant', rfc: 'D' },
  _substrat_connector_state: { to: 'tenant', rfc: 'D' },
  _substrat_identities: { to: 'tenant', rfc: 'D; the cross-tenant "which tenants does this person belong to" read to X' },
  _substrat_access_log: { to: 'both', rfc: 'written in the object read (D or G), shipped to L' },
  _substrat_subject_keys: { to: 'tenant', rfc: 'D (never beside the scope’s own data)' },
  _substrat_secret_box_canary: {
    to: 'registry',
    rfc: 'not covered (#3464, after the RFC)',
    ambiguous:
      'One row per deployment: the canary proves the coordinator’s SecretBox holds the key every sealed row in the ' +
      'directory was sealed under, and that key is one per deployment, not per tenant. Assumed: the registry, beside ' +
      'nothing it decides; once sealed rows move to tenant objects, each seal still reads the one canary.',
  },
  _substrat_admin_log: { to: 'both', rfc: 'written in the object that changes (D or G), shipped to L; recent window kept in the object' },
  _substrat_ops_failures: { to: 'both', rfc: 'L (+ recent window in D, platform-level rows in G)' },
  _substrat_issues: { to: 'registry', rfc: 'G (platform operations), fed from L' },
  _substrat_sweep_runs: {
    to: 'tenant',
    rfc: 'the cadence guard’s last row in D; history to L',
    ambiguous:
      'Units that are not a tenant’s (a store driver walk, the directory’s own backfill) record sweep outcomes today. ' +
      'The RFC places the table in D only; such rows have no object until it says where.',
  },
  _substrat_model_usage: { to: 'tenant', rfc: 'D window + L' },
  _substrat_build_usage: { to: 'tenant', rfc: 'D window + L' },
  _substrat_markup_schedule: { to: 'both', rfc: 'G for defaults; per-tenant rows in D' },
  scope_lifecycle_receipts: { to: 'tenant', rfc: 'D' },
  scope_tenant_asks: { to: 'tenant', rfc: 'D' },
  scope_lifecycle_failures: { to: 'tenant', rfc: 'D' },
  lifecycle_revisions: {
    to: 'tenant',
    rfc: 'D (scope and tenant counters live with what they count)',
    ambiguous:
      'The table also holds `directory:epoch`, the history the whole directory is in (minted by every restore). ' +
      'Assumed: each tenant object keeps its own epoch, minted when it is restored, and a deployment orders a ' +
      'scope’s deliveries by its tenant object’s epoch. The RFC does not say.',
  },

  // ── rfc §3.2, the tables in kernel-owned fragments ─────────────────────────────────────────
  peer_bindings: {
    to: 'tenant',
    rfc: 'D (a cross-tenant one is a dependency, K-64, and lives in both)',
    ambiguous: '"Both" read as both tenants’ objects, never the registry.',
  },
  app_environments: {
    to: 'tenant',
    rfc: 'D (not in the rfc: D-83, #3530 step 3, added after it)',
    ambiguous: 'An environment is a name over one of the tenant’s own preview scopes, which are D, so it is D beside them.',
  },
  environment_secrets: {
    to: 'tenant',
    rfc: 'D (not in the rfc: D-83, #3530), sealed as a connection’s credential is, beside the environment that holds it',
  },
  store_driver_releases: { to: 'registry', rfc: 'G' },
  store_driver_approvals: { to: 'registry', rfc: 'G' },
  store_driver_revoke_walks: { to: 'registry', rfc: 'G' },
  store_driver_current: { to: 'registry', rfc: 'G' },
  store_driver_holds: { to: 'registry', rfc: 'G' },
  store_driver_rebuilds: { to: 'registry', rfc: 'G' },
  store_driver_rollouts: { to: 'registry', rfc: 'G' },
  store_driver_rollout_walks: { to: 'registry', rfc: 'G' },
  store_script_quiet: { to: 'registry', rfc: 'G (not in the rfc: D-70 option 1), beside the store driver it belongs to' },
  vertical_version_migrations: { to: 'registry', rfc: 'G, or R2 by version id' },
  vertical_scope_stores: { to: 'registry', rfc: 'G' },
  vertical_scope_store_versions: { to: 'registry', rfc: 'G' },
  vertical_scope_store_indexed: { to: 'registry', rfc: 'G' },
  vertical_wire_auth: { to: 'registry', rfc: 'G' },
  // K-70: the down channel the newest applied fleet walk gave, the fleet's one record (as the walk is).
  _substrat_wire_down_channel: { to: 'registry', rfc: 'G' },
  // K-70: the fleet walk's passes, platform-wide as the walk is.
  wire_walk_passes: { to: 'registry', rfc: 'G' },
  _substrat_connect_links: { to: 'tenant', rfc: 'D' },
  _substrat_impersonations: { to: 'tenant', rfc: 'D' },
  _substrat_system_switches: { to: 'tenant', rfc: 'D' },
  _substrat_peer_switches: { to: 'tenant', rfc: 'D' },
  _substrat_switch_owed: { to: 'tenant', rfc: 'D' },
  _substrat_dependent_erasures: {
    to: 'tenant',
    rfc: 'not in the rfc (K-63, #3624, after it)',
    ambiguous: 'An erasure owed to a dependent scope of the erased person’s tenant: both scopes are that tenant’s, so D.',
  },
  _substrat_owed_erasures: {
    to: 'tenant',
    rfc: 'not covered (#37, after the RFC)',
    ambiguous:
      'A subject erasure the platform owes at one of the tenant’s scopes, until every copy has answered: D, beside the dependents’ ' +
      'ledger. Mirrored as a copy only, and in no cut-over family yet: it is held, tried, claimed and read in the directory alone, and ' +
      'the tenant’s object copy is read by nothing, so that no reader of it is added before its writer moves. Each try is written with ' +
      'its admin row in one unit, so it moves to the tenant’s object with the admin log’s writer (step 3f, B5), never before, from a ' +
      'copy step 3d has compared. It holds only what is owed, so it does not grow with time.',
  },
  _substrat_membership_fences: { to: 'tenant', rfc: 'D' },
  _substrat_membership_copies: {
    to: 'tenant',
    rfc: 'not in the rfc (K-82, after it)',
    ambiguous:
      'The position of a person’s rollback copy from a scope whose roles are its own, per tenant, scope and person: D, beside ' +
      'the tenant’s roles it sets. The nineteenth cut-over family carries it, so a cut-over tenant’s copy writes its position ' +
      'and the roles it sets in one unit in the object.',
  },
  _substrat_findings: { to: 'tenant', rfc: 'D' },
  _substrat_finding_rules: { to: 'tenant', rfc: 'D' },
  _substrat_support_grants: {
    to: 'tenant',
    rfc: 'not covered (D-92 Q3, after the RFC)',
    ambiguous:
      'A tenant’s time-bound trace read for one app’s developer, given and revoked by the tenant: D. Every call names the ' +
      'granting tenant, so a read under one finds it in that tenant’s object. Giving one and each read also read the app’s ' +
      'owner team (`verticals.owner_tenant`, G), a read across objects that decides nothing in G. The nineteenth cut-over ' +
      'family carries it: the owner is read where G is and handed to the tenant’s object.',
  },
  _substrat_scope_storage: { to: 'tenant', rfc: 'D window + L' },
  _substrat_scope_storage_attempts: { to: 'tenant', rfc: 'D window + L' },
  _substrat_scope_attachment_storage: { to: 'tenant', rfc: 'D window + L' },
  _substrat_scope_store_storage: { to: 'tenant', rfc: 'D window + L' },
  _substrat_request_days: {
    to: 'lake',
    rfc: 'L (+ the meter’s window in D)',
    ambiguous: '"the meter’s window in D" read as `_substrat_meter_days`’s window; request days themselves go to the lake only (§7.4: "written to the lake").',
  },
  _substrat_request_day_reads: {
    to: 'registry',
    rfc: '(not named; the request rollup’s per-day read cursor)',
    ambiguous: 'The central daily read stays central (§7.4), and its per-day cursor goes with it: assumed the registry.',
  },
  _substrat_cost_days: { to: 'lake', rfc: 'L' },
  _substrat_cost_day_reads: {
    to: 'registry',
    rfc: '(not named; the cost rollup’s per-day read cursor)',
    ambiguous: 'As `_substrat_request_day_reads`: the central read’s cursor, assumed the registry.',
  },
  _substrat_scope_objects: { to: 'tenant', rfc: 'the object-id map in D and X' },
  _substrat_scope_object_reads: {
    to: 'tenant',
    rfc: '(not named; per-scope failures of the object-id map’s read)',
    ambiguous: 'Keyed by scope, so assumed beside the map it fails to fill, in D.',
  },
  _substrat_meter_days: { to: 'tenant', rfc: 'D window + L' },
  _substrat_meter_days_woken: {
    to: 'tenant',
    rfc: '(not named; the K-69 dual run of the meter snapshot)',
    ambiguous: 'The first wakes’ copy of `_substrat_meter_days`, kept beside the pass’s for one billing period (owner decision 2026-12-21) and dropped with the pass’s path. Placed with the rows it copies.',
  },
  _substrat_meter_day_takes: {
    to: 'registry',
    rfc: '(not named; the central meter snapshot’s per-day progress)',
    ambiguous:
      'Today one central pass snapshots every tenant per day. Under K-69 the tenant object writes its own on its ' +
      'first wake of a day and this table has nothing left to record. Assumed the registry until then.',
  },
  _substrat_stale_scopes: {
    to: 'registry',
    rfc: '§7.2 "Platform reports": G (platform operations)',
    ambiguous: 'Added by #3393 after §3 was written, so it has no §3 row; placed by §7.2.',
  },
  _substrat_stale_scope_takes: {
    to: 'registry',
    rfc: '§7.2 "Platform reports": G (platform operations)',
    ambiguous: 'Added by #3393 after §3 was written; placed by §7.2.',
  },
  _substrat_vertical_owners: { to: 'registry', rfc: 'G' },

  // ── #3403 (K-70 step 2), added after §3 was written ────────────────────────────────────────
  _substrat_directory_outbox: {
    to: 'both',
    rfc: '§12 step 2: "ship to the lake through an outbox in the directory"',
    ambiguous:
      'Added by #3403 after §3 was written. The data sets it ships (admin log, access log, ops failures) are written ' +
      'in both objects, and K-70 has each object ship its own; assumed every object keeps its own outbox.',
  },
  _substrat_directory_capture: {
    to: 'both',
    rfc: '(not named; #3403’s per-data-set capture switch)',
    ambiguous: 'Added by #3403. Goes with the outbox it switches: assumed one switch per object, set per object.',
  },
  _substrat_directory_archive: {
    to: 'both',
    rfc: '(not named; K-70’s record of where the admin archive began)',
    ambiguous: 'Added by K-70’s admin archive. Goes with the capture switch it is dropped with: one record per object.',
  },
  _substrat_directory_prune_cursor: {
    to: 'both',
    rfc: '(not named; K-70’s resume point for the admin log’s verified prune)',
    ambiguous: 'Added by K-70’s verified prune. Goes with the prune it resumes: one cursor per object, as each object prunes its own log.',
  },
  _substrat_admin_archive_keys: {
    to: 'both',
    rfc: '(not named; K-70’s admin archive, one key per owner)',
    ambiguous:
      'Added by K-70’s admin archive. A key is minted where an admin row is sealed, which is where it is shipped: ' +
      'assumed each object keeps the keys of the rows it ships, a tenant’s in its object and the platform’s in the ' +
      'registry. Under the split a shred must reach every object holding the owner’s key.',
  },
};

const placedIn = (object: DirectoryObjectKind) => (table: string): boolean => {
  const placement = DIRECTORY_PLACEMENT[table];
  if (!placement) throw new Error(`directory table ${table} has no placement: add it to DIRECTORY_PLACEMENT (K-68)`);
  return placement.to === object || placement.to === 'both';
};

/**
 * The table a directory DDL statement builds: a `CREATE TABLE`'s name, the table an index is on, or the
 * table a trigger fires on (K-70's `scope_studio_admissions_*`, which fire on `scopes`): a trigger is built
 * where its table is, and one whose body writes another table needs that table placed beside it.
 */
export function tableOfStatement(stmt: string): string {
  const table = /^\s*CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/i.exec(stmt);
  if (table) return table[1]!;
  const index = /^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+\S+\s+ON\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/i.exec(stmt);
  if (index) return index[1]!;
  const trigger = /^\s*CREATE\s+TRIGGER\s+IF\s+NOT\s+EXISTS\s+\S+\s+(?:BEFORE|AFTER|INSTEAD\s+OF)\s+(?:DELETE|INSERT|UPDATE(?:\s+OF\s+[A-Za-z_][A-Za-z0-9_]*(?:\s*,\s*[A-Za-z_][A-Za-z0-9_]*)*)?)\s+ON\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/i.exec(stmt);
  if (trigger) return trigger[1]!;
  throw new Error(`a directory DDL statement this placement cannot read: ${stmt.slice(0, 120)}`);
}

/**
 * The columns `ensureDirectoryColumns` (`control-plane-do.ts`) ALTERs into a directory after its
 * first shape, in its order, plus the two `buildDirectorySchema` adds after #1764's statements.
 * A copy, held to a built directory by `test/directory-objects.test.ts`, which compares each table's
 * stored `CREATE` text (so column order too) and its indexes. Some entries are already in their
 * table's `CREATE` and are a tolerated duplicate on a fresh object, as they are on a fresh directory;
 * they are kept so the list reads line for line against `ensureDirectoryColumns`.
 */
const SCOPE_COLUMNS = [
  'parent_scope_id TEXT', 'slug TEXT', 'kind TEXT', 'name TEXT', 'vertical TEXT', 'vertical_version_id TEXT',
  'erasure_epoch INTEGER', 'reap_claimed_at TEXT', 'stores_fenced_at TEXT', 'provisioned_version_id TEXT',
  'retirements_finished_version_id TEXT', 'bound_shapes TEXT', 'migration_failed_version TEXT', 'migration_error TEXT',
  'migration_attempts INTEGER NOT NULL DEFAULT 0', 'migration_last_attempt_at TEXT', 'forked_from TEXT', 'forked_at TEXT',
  'expires_at TEXT', 'serving_ref TEXT', 'archived_at TEXT', 'archived_from_status TEXT', 'scope_type TEXT',
  // K-67: the sign-in a scope's instance was delivered.
  'sign_in_issuer TEXT', 'sign_in_client_id TEXT',
  // D-84: the plugins inside the app whose home scope it is.
  'plugins TEXT',
];
export const DIRECTORY_COLUMNS_ADDED: readonly (readonly [table: string, column: string])[] = [
  ...SCOPE_COLUMNS.map((c) => ['scopes', c] as const),
  ['tenants', 'deleting_at TEXT'],
  ['scope_lifecycle_receipts', 'tenant_recorded INTEGER'],
  ['scope_lifecycle_receipts', 'deployment TEXT'],
  ['tenants', 'provisioned_by_tenant TEXT REFERENCES tenants(tenant_id)'],
  ['tenants', 'serving_held_until TEXT'],
  ['tenants', 'serving_checked_at TEXT'],
  ['tenants', 'serving_notice TEXT'],
  ['tenants', 'background_paused_until TEXT'],
  ['tenants', 'egress_policies TEXT'],
  ['_substrat_scope_storage_attempts', 'error_code TEXT'],
  ['hostnames', 'custom_hostname_id TEXT'],
  ['hostnames', 'validation_records TEXT'],
  ['_substrat_tenant_tuples', 'revoked_at TEXT'],
  ['_substrat_admin_log', 'caused_by TEXT'],
  ['_substrat_admin_log', 'on_behalf_of TEXT'],
  ['_substrat_access_log', 'on_behalf_of TEXT'],
  ['_substrat_ops_failures', 'version TEXT'],
  ['_substrat_ops_failures', 'origin TEXT'],
  ['_substrat_ops_failures', 'code TEXT'],
  ['_substrat_ops_failures', 'fingerprint TEXT'],
  ['_substrat_issues', 'last_version TEXT'],
  ['_substrat_issues', 'resolved_version TEXT'],
  ['_substrat_issues', 'last_tenant_id TEXT'],
  ['_substrat_issues', 'last_owner_kind TEXT'],
  ['_substrat_sweep_runs', 'request_id TEXT'],
  ['_substrat_sweep_runs', 'event_type TEXT'],
  ['_substrat_sweep_runs', 'observed_at TEXT'],
  ['_substrat_sweep_runs', 'platform_requests TEXT'],
  ['_substrat_connections', 'owner_scope_id TEXT'],
  ['_substrat_connections', 'release_digest TEXT'],
  ['verticals', 'owner_tenant TEXT'],
  ['verticals', 'env_spec TEXT'],
  ['verticals', 'install_spec TEXT'],
  ['verticals', 'listed INTEGER NOT NULL DEFAULT 0'],
  ['verticals', 'publish_requested_at TEXT'],
  ['verticals', 'installs_blocked INTEGER NOT NULL DEFAULT 0'],
  ['verticals', 'tenant_provisioner INTEGER NOT NULL DEFAULT 0'],
  ['verticals', 'email_sender INTEGER NOT NULL DEFAULT 0'],
  ['verticals', 'built_for_scope TEXT'],
  ['verticals', 'trace_sampling REAL'],
  ['verticals', 'preview_trace_sampling REAL'],
  ['verticals', 'serving_ref TEXT'],
  ['verticals', 'serving_version_id TEXT'],
  ['verticals', 'serving_do_classes TEXT'],
  ['verticals', 'serving_migration_tag TEXT'],
  ['verticals', 'earlier_majors TEXT'],
  ['vertical_versions', 'manifest_json TEXT'],
  ['vertical_versions', 'origin_json TEXT'],
  ['vertical_versions', 'migration_count INTEGER'],
  ['vertical_versions', 'migrations_split INTEGER'],
  ['vertical_versions', 'migration_digest_derived INTEGER'],
  ['vertical_versions', 'migrations_extracted TEXT'],
  ['vertical_versions', 'bundle_digest TEXT'],
  ['vertical_versions', 'retires_at TEXT'],
  ['vertical_versions', 'bundle_pruned_at TEXT'],
  ['_substrat_entitlements', 'expires_at TEXT'],
  ['_substrat_entitlements', 'quota INTEGER'],
  ['_substrat_entitlements', 'plan TEXT'],
  ['_substrat_entitlements', 'granted_at TEXT'],
  ['_substrat_entitlements', 'granted_by TEXT'],
  // #3530 step 4: an environment's own serving script.
  ...APP_ENVIRONMENT_SERVING_COLUMNS.map((c) => ['app_environments', c] as const),
  ...APP_ENVIRONMENT_EFFECTS_COLUMNS.map((c) => ['app_environments', c] as const),
  ...APP_ENVIRONMENT_EARLIER_MAJORS_COLUMNS.map((c) => ['app_environments', c] as const),
  ...APP_ENVIRONMENT_PEER_RECORDINGS_COLUMNS.map((c) => ['app_environments', c] as const),
  ...APP_ENVIRONMENT_PEER_PAIRS_COLUMNS.map((c) => ['app_environments', c] as const),
  ...APP_ENVIRONMENT_SETTINGS_COLUMNS.map((c) => ['app_environments', c] as const),
  ...APP_ENVIRONMENT_CONNECTOR_RECORDINGS_COLUMNS.map((c) => ['app_environments', c] as const),
  // App contracts step 5: the contracts a contract binding was made for.
  ['peer_bindings', 'contracts TEXT'],
  // K-63: the tenant bound the target as the caller's people master.
  ['peer_bindings', 'people INTEGER'],
  // #5537: the storage class of the script a stranded copy is in.
  ['scope_script_copies', 'stranded_class TEXT'],
];
/** Added by `buildDirectorySchema` after #1764's held-back statements, which create the first table. */
const COLUMNS_ADDED_AFTER_HELD: readonly (readonly [string, string])[] = [
  ['vertical_version_migrations', 'declarations TEXT'],
  ['_substrat_roles', 'holder TEXT'],
  // #3321: a model-usage line counting something other than tokens.
  ['_substrat_model_usage', 'unit TEXT'],
  ['_substrat_model_usage', 'quantity INTEGER'],
  // #4724: the rate a unit line was priced at.
  ['_substrat_model_usage', 'list_usd_per_1t_units TEXT'],
];
/** The indexes `ensureDirectoryColumns` creates after its columns (a copy, held as the columns are). */
const INDEXES_ADDED: readonly string[] = [
  'CREATE INDEX IF NOT EXISTS _substrat_ops_failures_fingerprint ON _substrat_ops_failures (fingerprint, id)',
  "CREATE UNIQUE INDEX IF NOT EXISTS scopes_tenant_slug ON scopes (tenant_id, slug) WHERE status NOT IN ('archived', 'reaped')",
  'CREATE UNIQUE INDEX IF NOT EXISTS tenants_slug ON tenants (slug)',
  'CREATE UNIQUE INDEX IF NOT EXISTS orgs_tenant_slug ON orgs (tenant_id, slug)',
];

/**
 * The indexes `ensureDirectoryColumns` drops, by table, so an object built before the drop loses them too.
 * K-73: the access log's index by actor, which no read outside the tests filtered on. A function, since
 * `control-plane-do.ts` imports this module too and its constants are not there yet when this one loads.
 */
const indexesDropped = (): readonly (readonly [table: string, statement: string])[] => [
  ['_substrat_access_log', ACCESS_LOG_ACTOR_INDEX_DROP],
];

/**
 * A foreign key the directory holds that names a row another object owns after the split. A tenant
 * object enforces its foreign keys (DO SQLite has them on), so it builds the column WITHOUT the
 * reference: a managed tenant's `provisioned_by_tenant` names its provisioner, whose `tenants` row
 * lives in the provisioner's own object and never in this one (step 3b's dual-write would park the
 * managed tenant's row for good). K-64's rule, applied to constraints: nothing crosses an object's
 * boundary in a transaction, so no constraint may either. The registry holds every tenant's row and
 * keeps the reference.
 */
export const CROSS_OBJECT_REFERENCES: readonly { object: DirectoryObjectKind; table: string; column: string; reference: string }[] = [
  { object: 'tenant', table: 'tenants', column: 'provisioned_by_tenant TEXT', reference: ' REFERENCES tenants(tenant_id)' },
];

/** A directory statement or column, as `object` builds it (`CROSS_OBJECT_REFERENCES`). */
export function withoutCrossObjectReferences(object: DirectoryObjectKind, table: string, text: string): string {
  let out = text;
  for (const r of CROSS_OBJECT_REFERENCES) {
    if (r.object === object && r.table === table) out = out.replaceAll(`${r.column}${r.reference}`, r.column);
  }
  return out;
}

/** One step of an object's schema: a statement, or a column it ALTERs in (tolerating one already there). */
export type SchemaStep = { exec: string } | { addColumn: readonly [table: string, column: string] };

/**
 * The schema of a new directory object, in the order the directory itself builds it: the placed
 * statements of the DDL's first pass, the placed columns, #1764's held-back statements, the two
 * later columns, the placed indexes, then the object's own crossing tables.
 */
export function directoryObjectSchema(object: DirectoryObjectKind): SchemaStep[] {
  const placed = placedIn(object);
  const statements = (stmts: readonly string[]): SchemaStep[] =>
    stmts.filter((s) => placed(tableOfStatement(s))).map((s) => ({ exec: withoutCrossObjectReferences(object, tableOfStatement(s), s) }));
  const columns = (list: readonly (readonly [string, string])[]): SchemaStep[] =>
    list.filter(([t]) => placed(t)).map(([t, c]) => ({ addColumn: [t, withoutCrossObjectReferences(object, t, c)] as const }));
  return [
    ...statements(DIRECTORY_DDL_PLAN.loop),
    ...columns(DIRECTORY_COLUMNS_ADDED),
    ...statements(DIRECTORY_DDL_PLAN.afterColumns),
    ...columns(COLUMNS_ADDED_AFTER_HELD),
    ...statements(INDEXES_ADDED),
    ...indexesDropped().filter(([t]) => placed(t)).map(([, exec]) => ({ exec })),
    ...executableSqlStatements(DIRECTORY_CROSSINGS_DDL).map((exec) => ({ exec })),
    ...(object === 'registry' ? executableSqlStatements(DIRECTORY_CLAIMS_DDL).map((exec) => ({ exec })) : []),
  ];
}

/** Every table the directory's DDL builds, in the order it builds them. */
export function directoryTables(): string[] {
  const tables = [...DIRECTORY_DDL_PLAN.loop, ...DIRECTORY_DDL_PLAN.afterColumns]
    .filter((s) => /^\s*CREATE\s+TABLE/i.test(s))
    .map(tableOfStatement);
  return [...new Set(tables)];
}
