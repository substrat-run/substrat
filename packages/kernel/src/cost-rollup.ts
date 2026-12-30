import {
  CONNECTOR_SCRIPT_PREFIX,
  PLATFORM_SCRIPT_NAMES,
  COST_UNNAMED_LABEL,
  R2_CLASS_B_ACTIONS,
  R2_FREE_ACTIONS,
  SCOPE_STORE_SCRIPT_PREFIX,
  SUPERVISED_SCOPE_CLASS,
  ULID_PATTERN,
  addDecimal,
  cloudflareUsageDay,
  costDay,
  requestRollupDay,
  verticalScriptStem,
  type CloudflareUsageDay,
  type CostAttribution,
  type CostDay,
  type CostDimension,
  type RequestRollupDay,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import type { RedactionSql } from './subject-redaction.js';
import { assertRowLimit } from './retention.js';
import { assertUtcDay, pruneBillingDays, pushDayWindow } from './billing-retention.js';

/**
 * The daily Cloudflare cost rollup (#3316, #3311), as statements both adapters run against their
 * directory, beside the request rollup (`request-rollup.ts`).
 *
 * Cloudflare's GraphQL Analytics answer for 90 days. This keeps one row per (UTC day, script,
 * scope, Durable Object class, billed dimension), so the history outlives them. The rows are COST
 * INPUTS ONLY: quantities in the analytics' own units, never a price. A markup schedule prices them
 * at read.
 *
 * Attribution happens HERE, in the transaction that records the day, through the directory and
 * never through a script name's prefix: a Durable Object maps to a scope by the object id recorded
 * for it (`_substrat_scope_objects`), and a script to its vertical, version and owner by the
 * `verticals`, `vertical_versions` and `_substrat_vertical_owners` rows. The scheduled pass and the
 * backfill loader hand the same raw day (`CloudflareUsageDay`) to the same code, so a loaded day
 * and a read day cannot be attributed by different rules.
 *
 * `_substrat_cost_day_reads` is the request rollup's day ledger, for the same reason: a day without
 * a successful read has no rows to say anything with, except the catalog's script count, which needs
 * no analytics (`catalogOnly`). Empty strings stand for "none" in the key
 * columns (`scope_id`, `object_class`, `object_id`), which a primary key cannot hold as NULL.
 *
 * Every per-object row keeps its object id, so a day read before its scopes' ids were recorded
 * (a pass that ran before a vertical could answer, a loaded snapshot) is attributed when they are:
 * recording an id re-attributes that object's `unmapped`, `unknown` and `copy` rows in the same
 * transaction.
 *
 * An object no id was recorded for, in a preview script, is attributed through the copy ledger
 * (`scope_script_copies`, #1722) instead, when the ledger names one tenant's copies in that script
 * (`copy`, #3353). A reaped preview script can no longer answer for its objects; the ledger outlives
 * it. Rows stored `unmapped` before the ledger could be read are attributed by the same rule with
 * every day the rollup records, so history since the rollup began reaches the tenant too.
 *
 * `_substrat_scope_objects` is the directory's record of each scope's Durable Object ids (one, or
 * two in an app that runs both scope classes, #3466, both billed to the scope): the hex id
 * Cloudflare reports, which is `SCOPE.idFromName(scopeId)` inside the script that holds the scope's
 * data and cannot be computed anywhere else. It keeps the scope's tenant, vertical and kind beside
 * the id, so an object stays attributable after its scope is reaped. `_substrat_scope_object_reads`
 * holds the last failed attempt per (scope, script), so a deployment that predates the read is
 * asked again a day later, not every pass.
 */
export const COST_ROLLUP_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_cost_days (
    day TEXT NOT NULL,
    script TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    object_class TEXT NOT NULL,
    object_id TEXT NOT NULL,
    dimension TEXT NOT NULL,
    attribution TEXT NOT NULL,
    tenant_id TEXT,
    vertical TEXT,
    kind TEXT NOT NULL,
    version_id TEXT,
    preview_tag TEXT,
    quantity TEXT NOT NULL,
    lower TEXT,
    upper TEXT,
    PRIMARY KEY (day, script, scope_id, object_class, object_id, dimension)
  );
  CREATE INDEX IF NOT EXISTS _substrat_cost_days_tenant ON _substrat_cost_days (tenant_id, day);
  CREATE INDEX IF NOT EXISTS _substrat_cost_days_object ON _substrat_cost_days (object_id, attribution);
  CREATE TABLE IF NOT EXISTS _substrat_cost_day_reads (
    day TEXT PRIMARY KEY,
    attempted_at TEXT NOT NULL,
    read_at TEXT,
    row_count INTEGER,
    error TEXT,
    failing_since TEXT,
    failing_count INTEGER
  );
  CREATE TABLE IF NOT EXISTS _substrat_scope_objects (
    object_id TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    script TEXT NOT NULL,
    vertical TEXT NOT NULL,
    kind TEXT NOT NULL,
    version_id TEXT,
    preview_tag TEXT,
    recorded_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS _substrat_scope_objects_scope ON _substrat_scope_objects (scope_id, script);
  CREATE TABLE IF NOT EXISTS _substrat_scope_object_reads (
    scope_id TEXT NOT NULL,
    script TEXT NOT NULL,
    attempted_at TEXT NOT NULL,
    error TEXT NOT NULL,
    PRIMARY KEY (scope_id, script)
  );
`;

/**
 * How many days back the cost rollup reaches. Cloudflare answers for 90 days ("cannot request data
 * older than 12w6d"); this stays inside them with a margin, so no day is read while it ages out.
 */
export const COST_ROLLUP_LOOKBACK_DAYS = 85;
/** The furthest back a lookback may be set: inside the 90 days with a day's margin for the first day's start. */
export const COST_ROLLUP_MAX_LOOKBACK_DAYS = 88;
/**
 * How long after a day ends it may be read. The periodic Durable Object dataset is an aggregate
 * Cloudflare writes after the fact, so this waits longer than the request rollup does: the first
 * pass after 03:00 UTC takes the day before.
 */
export const COST_ROLLUP_SETTLE_MS = 3 * 3_600_000;
/** How long a day whose read failed waits before it is tried again. */
export const COST_ROLLUP_RETRY_MS = 3_600_000;
/** How long one day's read (several GraphQL pages and the namespace list) may take. */
export const COST_ROLLUP_READ_TIMEOUT_MS = 60_000;
/** The most days one pass reads. A first pass catches up over several. */
export const COST_ROLLUP_DAYS_PER_PASS = 3;
/** How many rows one `pruneCostDays` call deletes, by default. */
export const COST_ROLLUP_PRUNE_BATCH = 500;
/** The most rows one `listCostDays` call returns, and its default. */
export const COST_ROLLUP_LIMIT_MAX = 10_000;
export const COST_ROLLUP_LIMIT_DEFAULT = 1_000;

/** How many scopes one pass asks for their object id. Asking wakes no object: it is `idFromName`. */
export const SCOPE_OBJECTS_PER_PASS = 100;
/** How long a scope whose object id could not be read waits before it is asked again. */
export const SCOPE_OBJECT_RETRY_MS = 86_400_000;

/** One attempt to roll up a day: the raw usage the analytics answered, or why the read failed. */
export type CostDayReadInput =
  // `catalogOnly`: the usage holds the catalog's script count and no analytics, which were out of reach.
  | { day: string; attemptedAt: string; usage: CloudflareUsageDay; catalogOnly?: boolean }
  | { day: string; attemptedAt: string; error: string; failingSince?: string; failingCount?: number };

/** Filter for `listCostDays`: inclusive UTC days, at most `limit` rows, in key order. */
export interface CostDayFilter {
  tenantId?: TenantId;
  scopeId?: ScopeId;
  vertical?: string;
  attribution?: CostAttribution;
  since?: string;
  until?: string;
  limit?: number;
  /**
   * Resume after this row, as `costDayKeyOf` names it: only rows with a larger key are returned. A
   * page that returned `limit` rows is continued with its last row's key, so a window larger than
   * one page is read whole, also when a single day holds more rows than a page.
   */
  after?: CostDayKey;
}

/** A cost row's primary key in key order: day, script, scope, class, object, dimension (absent ones as ''). */
export type CostDayKey = readonly [string, string, string, string, string, string];

/** The key a cost row is ordered and resumed by. */
export const costDayKeyOf = (r: Pick<CostDay, 'day' | 'script' | 'scopeId' | 'objectClass' | 'objectId' | 'dimension'>): CostDayKey => [
  r.day,
  r.script,
  r.scopeId ?? '',
  r.objectClass ?? '',
  r.objectId ?? '',
  r.dimension,
];

/** Whether key `a` sorts after `b`, as the table's own order does (binary, field by field). */
export const costDayKeyAfter = (a: CostDayKey, b: CostDayKey): boolean => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
};

/** Filter for `listCostRollupDays`: inclusive UTC days. */
export interface CostRollupDayFilter {
  since?: string;
  until?: string;
}

// -- attribution --------------------------------------------------------------

/** A scope's recorded Durable Object, as attribution reads it. */
export interface ScopeObjectRecord {
  scopeId: string;
  tenantId: string;
  script: string;
  vertical: string;
  kind: 'live' | 'preview';
  versionId: string | null;
  previewTag: string | null;
}

/** What the directory knows that attribution needs, for one day. Built by `readCostDirectory`. */
export interface CostDirectory {
  /** Object id → the scope it was recorded for. */
  objects: ReadonlyMap<string, ScopeObjectRecord>;
  /** A stable script name (its stem, its serving ref, a jurisdiction script) → the vertical's slug. */
  slugByScript: ReadonlyMap<string, string>;
  /** A per-version script name → the version. */
  versionByScript: ReadonlyMap<string, { slug: string; versionId: string }>;
  /** A version id → its vertical, for a per-version script whose deployment ref was never stored. */
  versionById: ReadonlyMap<string, { slug: string; versionId: string }>;
  /** Who owned each slug on the day; null for a platform-owned vertical. */
  ownerBySlug: ReadonlyMap<string, string | null>;
  /** The scripts that hold some non-preview scope's data: a per-version script among them is live. */
  liveScripts: ReadonlySet<string>;
  /**
   * A script the copy ledger names → the one tenant whose copies it holds, or null when it names
   * several. Read only for a preview script: a live one also holds scopes provisioned into it, which
   * the ledger never names, so one tenant's copy there says nothing about its other objects.
   */
  copyTenantByScript: ReadonlyMap<string, string | null>;
  /**
   * #3358: every scope the directory holds → its tenant, so a log line's own `tenantId` and `scopeId`
   * fields are believed only as a pair the directory recorded. Optional: a directory read for
   * containers alone has no lines to judge.
   */
  tenantByScope?: ReadonlyMap<string, string>;
  /**
   * Every tenant the directory holds, so an object the platform named `tenant:<id>` is attributed
   * only to a tenant that exists here (`object`). Optional: a directory read for containers alone.
   */
  tenants?: ReadonlySet<string>;
  /**
   * A script the directory records scopes in → the one tenant they belong to, or null when they
   * belong to several (`installation`). Optional, as `tenants` is.
   */
  installationTenantByScript?: ReadonlyMap<string, string | null>;
  /** #3316: each tenant file bucket the ledger records (`blob_stores.ref`) → its tenant and vertical. Optional, as `tenants` is. */
  bucketOwners?: ReadonlyMap<string, { tenantId: string; vertical: string }>;
}

/** The classes whose objects hold a scope: an object of one is attributed by its recorded id, never by its script. */
export const SCOPE_OBJECT_CLASSES: ReadonlySet<string> = new Set(['ScopeDO', SUPERVISED_SCOPE_CLASS]);

/** The name the platform gives a tenant's own object (`TenantDirectoryDO`): `tenant:<tenant id>`. */
const TENANT_OBJECT_NAME = /^tenant:([0-9A-HJKMNP-TV-Z]{26})$/;

/** The builder studio's script: platform code, whose objects serve one team each (#3316). */
const BUILDER_SCRIPT = 'substrat-builder';
/**
 * A team's `BuilderAgent` is named after it, or after it and one of its scopes (`studioAgentName`):
 * `<tenant id>` or `scope:<tenant id>:<scope id>`.
 */
const BUILDER_AGENT_NAME = /^(?:([0-9A-HJKMNP-TV-Z]{26})|scope:([0-9A-HJKMNP-TV-Z]{26}):[0-9A-HJKMNP-TV-Z]{26})$/;
/** The builder's classes whose object is a container instance, so the container's label names its team. */
const BUILDER_SANDBOX_CLASSES: ReadonlySet<string> = new Set(['Sandbox', 'BuildSandbox']);

interface ScriptInfo {
  attribution: 'script' | 'platform' | 'unknown' | 'test';
  vertical: string | null;
  versionId: string | null;
  kind: 'live' | 'preview';
  tenantId: string | null;
}

const ULID_SUFFIX = /^(.+)-([0-9a-hjkmnp-tv-z]{26})$/;
/** A container row's `script`: its Containers application, which is not a Worker script. */
export const CONTAINER_SCRIPT_PREFIX = 'container:';
/** A container row's `objectClass`; its `objectId` is the container instance. */
export const CONTAINER_OBJECT_CLASS = 'Container';
/** The script a day's dispatch-namespace script count is recorded under: the platform's, with no tenant. */
export const DISPATCH_SCRIPTS_SCRIPT = 'dispatch-namespace';

/** The pseudo script a day's count of dispatch-namespace scripts is kept under (`wfp_script_days`), by stem and kind. */
export const WFP_SCRIPT_COUNT_PREFIX = 'script-count:';
/** The same count from the platform's own catalog (`wfp_catalog_script_days`), kept under its own pseudo script. */
export const WFP_CATALOG_COUNT_PREFIX = 'catalog-count:';
/** An R2 row's `script`: its bucket, which is not a Worker script. */
const R2_SCRIPT_PREFIX = 'r2:';
/** The pseudo script a day's `r2_read` marker is kept under. */
const R2_READ_SCRIPT = 'r2-read';
/** An R2 row's `objectClass`. */
const R2_OBJECT_CLASS = 'R2Bucket';
/** The name `blobStoreBucketName` gives a tenant's file bucket when it fits: `blob-…-<tenant id, lowercased>`. */
const TENANT_BUCKET_NAME = /^blob-.+-([0-9a-hjkmnp-tv-z]{26})$/;
const GIB = 1024 ** 3;
const GB = 1_000_000_000;

/** Which vertical, version and owner a script is, by the directory alone. */
function scriptInfoOf(script: string, dir: CostDirectory, otherEnvironment?: ReadonlySet<string>): ScriptInfo {
  const none = { vertical: null, versionId: null, kind: 'live' as const, tenantId: null };
  // The other environment's platform workers: the `-test` names the wrangler configs give them. This
  // does not know which environment is reading: a plane whose own workers carry the suffix would
  // read them as `test`, so such a plane leaves the cost rollup unset.
  if (PLATFORM_SCRIPT_NAMES.has(script) && script.endsWith('-test')) return { attribution: 'test', ...none };
  if (script === COST_UNNAMED_LABEL || PLATFORM_SCRIPT_NAMES.has(script) || script.startsWith(SCOPE_STORE_SCRIPT_PREFIX) || script.startsWith(CONNECTOR_SCRIPT_PREFIX)) {
    return { attribution: 'platform', ...none };
  }
  let version = dir.versionByScript.get(script);
  if (!version) {
    const m = ULID_SUFFIX.exec(script);
    const byId = m ? dir.versionById.get(m[2]!.toUpperCase()) : undefined;
    // The id alone is not enough: the stem has to be the version's own vertical's.
    if (byId && verticalScriptStem(byId.slug) === m![1]) version = byId;
  }
  if (version) {
    return {
      attribution: 'script',
      vertical: version.slug,
      versionId: version.versionId,
      kind: dir.liveScripts.has(script) ? 'live' : 'preview',
      tenantId: dir.ownerBySlug.get(version.slug) ?? null,
    };
  }
  // An environment's serving script (`<stem>_e<ulid>`) and a major's (`<stem>_m<N>`) belong to the stem's app.
  const suffixed = /^(.+)(?:_e[0-9a-hjkmnp-tv-z]{26}|_m\d+)$/.exec(script);
  const slug = dir.slugByScript.get(script) ?? (suffixed ? dir.slugByScript.get(suffixed[1]!) : undefined);
  if (slug !== undefined) {
    return { attribution: 'script', vertical: slug, versionId: null, kind: 'live', tenantId: dir.ownerBySlug.get(slug) ?? null };
  }
  // A script this directory does not know, that the other environment's namespace lists and ours does not.
  if (otherEnvironment?.has(script)) return { attribution: 'test', ...none };
  return { attribution: 'unknown', ...none };
}

/** A non-negative analytics number as a decimal string, at most 6 places. */
function decimalOf(n: number): string {
  if (!Number.isFinite(n) || n < 0) throw new Error(`a usage figure must be a non-negative number, got ${String(n)}`);
  if (Number.isInteger(n) && n <= Number.MAX_SAFE_INTEGER) return String(n);
  const fixed = n.toFixed(6);
  return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
}

const addBound = (a: string | null, b: string | null): string | null => (a !== null && b !== null ? addDecimal(a, b) : null);

/**
 * Attribute one day of raw usage through the directory (#3316). Pure: the rows it returns are what
 * `recordCostDayRows` writes. Rows that land on one key are summed, their intervals too. A figure
 * of zero writes no row: a read day with no row for a dimension had none of it.
 */
export function attributeCostDay(usage: CloudflareUsageDay, dir: CostDirectory): CostDay[] {
  const byKey = new Map<string, CostDay>();
  const add = (
    row: Omit<CostDay, 'day' | 'quantity' | 'lower' | 'upper' | 'dimension'>,
    dimension: CostDimension,
    value: number,
    interval?: { lower?: number | undefined; upper?: number | undefined },
  ) => {
    // A zero is no usage and gets no row, except the namespace's count: a list that answered empty
    // is a reading, and a day without the row says the list was not read.
    if (value === 0 && dimension !== 'dispatch_scripts') return;
    const quantity = decimalOf(value);
    const sampled = interval?.lower !== undefined && interval.upper !== undefined;
    const lower = sampled ? decimalOf(Math.max(0, interval.lower!)) : null;
    const upper = sampled ? decimalOf(Math.max(0, interval.upper!)) : null;
    const key = [row.script, row.scopeId ?? '', row.objectClass ?? '', row.objectId ?? '', dimension].join('\u0000');
    const prior = byKey.get(key);
    if (prior) {
      byKey.set(key, { ...prior, quantity: addDecimal(prior.quantity, quantity), lower: addBound(prior.lower, lower), upper: addBound(prior.upper, upper) });
    } else {
      byKey.set(key, { day: usage.day, ...row, dimension, quantity, lower, upper });
    }
  };

  // A name in both namespaces' lists is not told apart by the lists, so it stays unknown.
  const ours = new Set((usage.scripts ?? []).map((x) => x.script));
  const otherEnvironment = usage.scripts === undefined ? undefined : new Set((usage.otherEnvironmentScripts ?? []).map((x) => x.script).filter((x) => !ours.has(x)));
  const scriptRow = (script: string, objectClass: string | null) => {
    const info = scriptInfoOf(script, dir, otherEnvironment);
    return {
      script,
      scopeId: null,
      objectClass,
      objectId: null,
      attribution: info.attribution,
      tenantId: info.tenantId as TenantId | null,
      vertical: info.vertical,
      kind: info.kind,
      versionId: info.versionId,
      previewTag: null,
    };
  };

  // Namespace → script and class: Cloudflare's list first, the day's invocations for a namespace
  // the list no longer holds (a reaped per-version script's).
  const namespaces = new Map<string, { script: string | null; objectClass: string | null }>();
  for (const n of usage.namespaces) namespaces.set(n.id, { script: n.script, objectClass: n.class });
  for (const i of usage.doInvocations) {
    const known = namespaces.get(i.namespaceId);
    if (!known) namespaces.set(i.namespaceId, { script: i.script, objectClass: null });
    else if (known.script === null) namespaces.set(i.namespaceId, { ...known, script: i.script });
  }

  for (const w of usage.workers) add(scriptRow(w.script, null), 'worker_cpu_us', w.cpuTimeUs, w);
  for (const i of usage.doInvocations) {
    add(scriptRow(i.script, namespaces.get(i.namespaceId)?.objectClass ?? null), 'do_requests', i.requests, i);
  }
  // A builder sandbox's object is its container instance, whose label the platform set to the team.
  const containerTenant = new Map<string, string>();
  for (const c of usage.containers ?? []) if (c.tenant !== null && dir.tenants?.has(c.tenant)) containerTenant.set(c.instanceId, c.tenant);

  for (const o of usage.doObjects) {
    const ns = namespaces.get(o.namespaceId);
    const scope = dir.objects.get(o.objectId);
    let row: Omit<CostDay, 'day' | 'quantity' | 'lower' | 'upper' | 'dimension'>;
    if (scope) {
      row = {
        script: ns?.script ?? scope.script,
        scopeId: scope.scopeId as ScopeId,
        objectClass: ns?.objectClass ?? null,
        objectId: o.objectId,
        attribution: 'scope',
        tenantId: scope.tenantId as TenantId,
        vertical: scope.vertical,
        kind: scope.kind,
        versionId: scope.versionId,
        previewTag: scope.previewTag,
      };
    } else {
      // An object the directory recorded for no scope is reported apart: its script's vertical is a
      // fact, whose it is is not, so it carries no tenant. Its id stays, for when it is recorded.
      // In a preview script the copy ledger says whose it is, when it names one tenant (#3353).
      const base = scriptRow(ns?.script ?? '', ns?.objectClass ?? null);
      const copyTenant = base.attribution === 'script' && base.kind === 'preview' ? dir.copyTenantByScript.get(base.script) ?? null : null;
      // The platform names a tenant's own object after it (#3316 follow-up): only platform code
      // runs in a platform script, so the name is the platform's, and the tenant must be one the
      // directory holds. Any other platform object serves every tenant and stays `platform`.
      const named = base.attribution === 'platform' && o.name !== undefined ? TENANT_OBJECT_NAME.exec(o.name)?.[1] : undefined;
      // The builder's objects each serve one team (#3316): an agent by the name the platform gave
      // it, a sandbox by its container's label that day. Named, never billed, as a tenant's object is.
      const builder = base.attribution === 'platform' && base.script === BUILDER_SCRIPT ? base.objectClass : null;
      const builderTenant =
        builder === 'BuilderAgent' && o.name !== undefined
          ? ((m) => m?.[1] ?? m?.[2])(BUILDER_AGENT_NAME.exec(o.name))
          : builder !== null && BUILDER_SANDBOX_CLASSES.has(builder)
            ? containerTenant.get(o.objectId)
            : undefined;
      const objectTenant =
        named !== undefined && dir.tenants?.has(named) ? named : builderTenant !== undefined && dir.tenants?.has(builderTenant) ? builderTenant : null;
      // A vertical script's object of a class that holds no scope is the installation's when the
      // directory records one tenant's scopes in that script. A scope class's object is not: its id
      // is recorded later, and an object of an unknown class may be one.
      const installationTenant =
        base.attribution === 'script' && base.objectClass !== null && !SCOPE_OBJECT_CLASSES.has(base.objectClass)
          ? dir.installationTenantByScript?.get(base.script) ?? null
          : null;
      row = copyTenant !== null
        ? { ...base, objectId: o.objectId, attribution: 'copy', tenantId: copyTenant as TenantId }
        : objectTenant !== null
          ? { ...base, objectId: o.objectId, attribution: 'object', tenantId: objectTenant as TenantId }
          : installationTenant !== null
            ? { ...base, objectId: o.objectId, attribution: 'installation', tenantId: installationTenant as TenantId }
            : { ...base, objectId: o.objectId, attribution: base.attribution === 'script' ? 'unmapped' : base.attribution, tenantId: null };
    }
    add(row, 'do_rows_read', o.rowsRead);
    add(row, 'do_rows_written', o.rowsWritten);
    add(row, 'do_storage_write_units', o.storageWriteUnits);
    add(row, 'do_duration_gb_s', o.duration);
  }

  // Containers (#3316): Cloudflare names an application and an instance, never a tenant, so the
  // label the platform set at start is the only attribution there is. A container with no label is
  // the platform's own; one whose label is not a tenant id is reported apart, never guessed at.
  for (const c of usage.containers ?? []) {
    const tenant = c.tenant !== null && ULID_PATTERN.test(c.tenant) ? (c.tenant as TenantId) : null;
    const row = {
      script: `${CONTAINER_SCRIPT_PREFIX}${c.applicationId}`,
      scopeId: null,
      objectClass: CONTAINER_OBJECT_CLASS,
      objectId: c.instanceId,
      attribution: tenant !== null ? ('container' as const) : c.tenant === null ? ('platform' as const) : ('unknown' as const),
      tenantId: tenant,
      vertical: tenant !== null ? c.app : null,
      kind: 'live' as const,
      versionId: null,
      previewTag: null,
    };
    add(row, 'container_cpu_s', c.cpuTimeSec);
    add(row, 'container_memory_gib_s', c.allocatedMemory / GIB);
    add(row, 'container_disk_gb_s', c.allocatedDisk / GB);
    add(row, 'container_egress_bytes', c.txBytes);
  }

  // The dispatch namespace's script count: one platform row a day, no tenant, no object.
  if (usage.dispatchScripts !== undefined) {
    add(
      { script: DISPATCH_SCRIPTS_SCRIPT, scopeId: null, objectClass: null, objectId: null, attribution: 'platform', tenantId: null, vertical: null, kind: 'live', versionId: null, previewTag: null },
      'dispatch_scripts',
      usage.dispatchScripts,
    );
  }

  // Dispatch-namespace scripts: one count per (stem, kind), not one row per script, since a namespace
  // holds thousands of per-version and preview scripts that differ by a ULID alone. The stem and the
  // kind sit in the row's script (`script-count:<stem>:<kind>`), which is also what keeps the two kinds
  // on separate keys; who owns it is the stem's own, as for CPU. The list Cloudflare returned
  // (`wfp_script_days`) and the one the catalog holds (`wfp_catalog_script_days`) take the same path.
  const countScripts = (list: readonly { script: string }[] | undefined, prefix: string, dimension: CostDimension) => {
    const stems = new Map<string, { info: ScriptInfo; stem: string; count: number }>();
    const seen = new Set<string>();
    for (const { script } of list ?? []) {
      if (seen.has(script)) continue;
      seen.add(script);
      const info = scriptInfoOf(script, dir, otherEnvironment);
      const stem = ULID_SUFFIX.exec(script)?.[1] ?? script;
      const key = `${stem}\u0000${info.attribution}\u0000${info.kind}\u0000${info.tenantId ?? ''}`;
      const held = stems.get(key);
      if (held) held.count += 1;
      else stems.set(key, { info, stem, count: 1 });
    }
    for (const { info, stem, count } of stems.values()) {
      add(
        {
          script: `${prefix}${stem}:${info.kind}`,
          scopeId: null,
          objectClass: null,
          objectId: null,
          attribution: info.attribution,
          tenantId: info.tenantId as TenantId | null,
          vertical: info.vertical,
          kind: info.kind,
          versionId: null,
          previewTag: null,
        },
        dimension,
        count,
      );
    }
  };
  countScripts(usage.scripts, WFP_SCRIPT_COUNT_PREFIX, 'wfp_script_days');
  countScripts(usage.catalogScripts, WFP_CATALOG_COUNT_PREFIX, 'wfp_catalog_script_days');

  // Observability volume (#3358): a script's log lines and spans. A line on a vertical's script is
  // that installation's (`line`) only when it names a scope the directory holds AND that scope's own
  // tenant: both are fields a line carries, so neither is believed alone, and a vertical's own line
  // cannot charge a tenant by naming it. Everything else is the script's, as CPU is: the vertical's
  // owner, or the platform for its own scripts. So a row's key (script, scope) decides its tenant and
  // attribution, and rows summed under one key never mix two of either: a `line` row always names
  // its scope, and a script row never does.
  for (const o of usage.observability ?? []) {
    const base = scriptRow(o.script, null);
    const scopeTenant = o.scopeId !== null ? dir.tenantByScope?.get(o.scopeId) : undefined;
    const row = base.attribution === 'script' && scopeTenant !== undefined && scopeTenant === o.tenantId
      ? { ...base, attribution: 'line' as const, tenantId: scopeTenant as TenantId, scopeId: o.scopeId as ScopeId }
      : base;
    add(row, o.signal === 'logs' ? 'log_events' : 'span_events', o.events);
    if (o.bytes !== null) add(row, o.signal === 'logs' ? 'log_bytes' : 'span_bytes', o.bytes);
  }
  // R2 (#3316): a bucket is a tenant's when the platform minted it as that tenant's file store
  // (`bucket`), and the platform's otherwise. One row per bucket and dimension; a free action, none.
  const bucketRow = (bucket: string) => {
    const ledgered = dir.bucketOwners?.get(bucket);
    const named = ledgered ? undefined : TENANT_BUCKET_NAME.exec(bucket)?.[1]?.toUpperCase();
    const tenant = ledgered?.tenantId ?? (named !== undefined && dir.tenants?.has(named) ? named : null);
    return {
      script: `${R2_SCRIPT_PREFIX}${bucket}`,
      scopeId: null,
      objectClass: R2_OBJECT_CLASS,
      objectId: null,
      attribution: tenant !== null ? ('bucket' as const) : bucket.startsWith('blob-') ? ('unknown' as const) : ('platform' as const),
      tenantId: tenant as TenantId | null,
      vertical: ledgered?.vertical ?? null,
      kind: 'live' as const,
      versionId: null,
      previewTag: null,
    };
  };
  // The marker that the day's R2 was read, so a day with no R2 is told from one whose R2 is unknown.
  if (usage.r2) {
    add(
      { script: R2_READ_SCRIPT, scopeId: null, objectClass: null, objectId: null, attribution: 'platform', tenantId: null, vertical: null, kind: 'live', versionId: null, previewTag: null },
      'r2_read',
      1,
    );
  }
  for (const b of usage.r2?.storage ?? []) add(bucketRow(b.bucket), 'r2_storage_bytes', b.payloadBytes + b.metadataBytes);
  for (const o of usage.r2?.operations ?? []) {
    if (R2_FREE_ACTIONS.has(o.actionType)) continue;
    add(bucketRow(o.bucket), R2_CLASS_B_ACTIONS.has(o.actionType) ? 'r2_class_b_ops' : 'r2_class_a_ops', o.requests);
  }
  return [...byKey.values()];
}


/**
 * The directory as attribution reads it for `day`: every recorded object, every vertical and
 * version, who owned each slug that day, and which scripts hold live scopes' data. Whole tables,
 * never an `IN` list, so no statement nears a Durable Object's parameter limit.
 */
export function readCostDirectory(sql: RedactionSql, day: string): CostDirectory {
  const start = `${assertUtcDay('day', day)}T00:00:00.000Z`;
  const end = new Date(Date.parse(start) + 86_400_000).toISOString();
  const objects = new Map<string, ScopeObjectRecord>();
  for (const r of sql(
    `SELECT object_id, scope_id, tenant_id, script, vertical, kind, version_id, preview_tag FROM _substrat_scope_objects`,
    [],
  ) as { object_id: string; scope_id: string; tenant_id: string; script: string; vertical: string; kind: string; version_id: string | null; preview_tag: string | null }[]) {
    objects.set(r.object_id, {
      scopeId: r.scope_id,
      tenantId: r.tenant_id,
      script: r.script,
      vertical: r.vertical,
      kind: r.kind === 'preview' ? 'preview' : 'live',
      versionId: r.version_id,
      previewTag: r.preview_tag,
    });
  }
  const slugByScript = new Map<string, string>();
  for (const v of sql('SELECT slug, serving_ref FROM verticals', []) as { slug: string; serving_ref: string | null }[]) {
    const stem = verticalScriptStem(v.slug);
    for (const name of [stem, `${stem}-eu`, `${stem}-us`]) slugByScript.set(name, v.slug);
    if (v.serving_ref) slugByScript.set(v.serving_ref, v.slug);
  }
  const versionByScript = new Map<string, { slug: string; versionId: string }>();
  const versionById = new Map<string, { slug: string; versionId: string }>();
  for (const v of sql('SELECT id, vertical_slug, deployment_ref FROM vertical_versions', []) as {
    id: string;
    vertical_slug: string;
    deployment_ref: string | null;
  }[]) {
    const version = { slug: v.vertical_slug, versionId: v.id };
    versionById.set(v.id.toUpperCase(), version);
    if (v.deployment_ref && !slugByScript.has(v.deployment_ref)) versionByScript.set(v.deployment_ref, version);
  }
  // Each slug's owner on the day: the latest period that overlaps it.
  const ownerBySlug = new Map<string, string | null>();
  for (const o of sql(
    `SELECT slug, owner FROM _substrat_vertical_owners
      WHERE since < ? AND (until IS NULL OR until > ?) ORDER BY since`,
    [end, start],
  ) as { slug: string; owner: string | null }[]) {
    ownerBySlug.set(o.slug, o.owner);
  }
  // A slug with no period (a directory older than the history) falls back to who owns it now.
  for (const v of sql('SELECT slug, owner_tenant FROM verticals', []) as { slug: string; owner_tenant: string | null }[]) {
    if (!ownerBySlug.has(v.slug)) ownerBySlug.set(v.slug, v.owner_tenant);
  }
  const liveScripts = new Set<string>();
  for (const r of sql(
    `SELECT DISTINCT COALESCE(s.serving_ref, vv.deployment_ref) AS script
       FROM scopes s LEFT JOIN vertical_versions vv ON vv.id = s.vertical_version_id
      WHERE COALESCE(s.kind, '') <> 'preview'`,
    [],
  ) as { script: string | null }[]) {
    if (r.script) liveScripts.add(r.script);
  }
  for (const r of sql('SELECT DISTINCT script FROM _substrat_scope_objects WHERE kind = ?', ['live']) as { script: string }[]) {
    liveScripts.add(r.script);
  }
  const copyTenantByScript = new Map<string, string | null>();
  for (const r of sql(COPY_TENANTS_SQL, []) as { script_ref: string; tenant_id: string; tenants: number }[]) {
    copyTenantByScript.set(r.script_ref, r.tenants === 1 ? r.tenant_id : null);
  }
  const tenantByScope = new Map<string, string>();
  for (const r of sql('SELECT scope_id, tenant_id FROM scopes', []) as { scope_id: string; tenant_id: string }[]) {
    tenantByScope.set(r.scope_id, r.tenant_id);
  }
  const tenants = new Set<string>();
  for (const r of sql('SELECT tenant_id FROM tenants', []) as { tenant_id: string }[]) tenants.add(r.tenant_id);
  const installationTenantByScript = new Map<string, string | null>();
  for (const r of sql(INSTALLATION_TENANTS_SQL, []) as { script: string; tenant_id: string; tenants: number }[]) {
    installationTenantByScript.set(r.script, r.tenants === 1 ? r.tenant_id : null);
  }
  const bucketOwners = new Map<string, { tenantId: string; vertical: string }>();
  for (const r of sql('SELECT ref, tenant_id, vertical FROM blob_stores', []) as { ref: string; tenant_id: string; vertical: string }[]) {
    bucketOwners.set(r.ref, { tenantId: r.tenant_id, vertical: r.vertical });
  }
  return { objects, slugByScript, versionByScript, versionById, ownerBySlug, liveScripts, copyTenantByScript, tenantByScope, tenants, installationTenantByScript, bucketOwners };
}

/**
 * Each script the directory records scopes in, with one of their tenants and how many there are:
 * the scopes it holds now (their serving ref, or their bound version's own script) and the objects
 * recorded for scopes in it, which outlive a reaped scope.
 */
const INSTALLATION_TENANTS_SQL = `
  SELECT script, MIN(tenant_id) AS tenant_id, COUNT(DISTINCT tenant_id) AS tenants FROM (
    SELECT COALESCE(s.serving_ref, vv.deployment_ref) AS script, s.tenant_id
      FROM scopes s LEFT JOIN vertical_versions vv ON vv.id = s.vertical_version_id
    UNION ALL
    SELECT script, tenant_id FROM _substrat_scope_objects
  ) WHERE script IS NOT NULL GROUP BY script`;

/**
 * Attribute the stored `unmapped` rows of non-scope objects by the installation rule
 * `attributeCostDay` applies to a day it reads, so the days read before the rule reach their tenant
 * too. Only a row with a known class that holds no scope; one statement, never an `IN` list.
 */
function attributeStoredInstallationRows(sql: RedactionSql): void {
  const classes = [...SCOPE_OBJECT_CLASSES];
  sql(
    `UPDATE _substrat_cost_days SET attribution = 'installation', tenant_id = i.tenant_id
       FROM (${INSTALLATION_TENANTS_SQL}) AS i
      WHERE _substrat_cost_days.script = i.script AND i.tenants = 1
        AND _substrat_cost_days.attribution = 'unmapped' AND _substrat_cost_days.object_id <> ''
        AND _substrat_cost_days.object_class <> '' AND _substrat_cost_days.object_class NOT IN (${classes.map(() => '?').join(', ')})`,
    classes,
  );
}

/** Each script the copy ledger names, with one of its tenants and how many there are. */
const COPY_TENANTS_SQL = `
  SELECT script_ref, MIN(tenant_id) AS tenant_id, COUNT(DISTINCT tenant_id) AS tenants
    FROM scope_script_copies GROUP BY script_ref`;

/**
 * Attribute the stored `unmapped` rows of preview scripts the copy ledger names one tenant for, by
 * the rule `attributeCostDay` applies to a day it reads (#3353). For the days read before that rule:
 * a preview's copy is written to the ledger before its data, so a day read since finds it there.
 * One statement over the rows, never an `IN` list.
 */
function attributeStoredCopyRows(sql: RedactionSql): void {
  sql(
    `UPDATE _substrat_cost_days SET attribution = 'copy', tenant_id = c.tenant_id
       FROM (${COPY_TENANTS_SQL}) AS c
      WHERE _substrat_cost_days.script = c.script_ref AND c.tenants = 1
        AND _substrat_cost_days.attribution = 'unmapped' AND _substrat_cost_days.kind = 'preview'`,
    [],
  );
}

// -- the day ledger -----------------------------------------------------------

/**
 * Record one attempt. A successful read is attributed through the directory, replaces the day's
 * rows in the caller's transaction, and marks the day read. A `catalogOnly` one writes its rows and
 * leaves the day unread, so its analytics are still asked for; the script count it took stands when
 * they arrive, being the one taken nearest the day. A failed one records only the attempt:
 * the day's rows and its last successful read stay as they were. The raw day is parsed, and every
 * row it attributes to, before anything is written. Returns how many rows were written.
 */
export function recordCostDayRows(sql: RedactionSql, input: CostDayReadInput): number {
  const day = assertUtcDay('day', input.day);
  const attemptedAt = new Date(input.attemptedAt).toISOString();
  if ('error' in input) {
    const count = input.failingCount ?? 1;
    if (!(Number.isInteger(count) && count >= 1)) {
      throw new Error(`failingCount must be a whole number, at least one, got ${String(count)}`);
    }
    sql(
      `INSERT INTO _substrat_cost_day_reads (day, attempted_at, read_at, row_count, error, failing_since, failing_count)
       VALUES (?, ?, NULL, NULL, ?, ?, ?)
       ON CONFLICT (day) DO UPDATE SET
         attempted_at = excluded.attempted_at, error = excluded.error,
         failing_since = excluded.failing_since, failing_count = excluded.failing_count`,
      [day, attemptedAt, input.error || 'the read failed', new Date(input.failingSince ?? attemptedAt).toISOString(), count],
    );
    return 0;
  }
  const usage = cloudflareUsageDay.parse(input.usage);
  if (usage.day !== day) throw new Error(`the usage is for ${usage.day}, not ${day}`);
  // The kept count is written again with the rest: the lake's reader takes a day's rows from its last read.
  const kept = sql(
    `SELECT d.script, d.scope_id AS scopeId, d.object_class AS objectClass, d.object_id AS objectId, d.dimension,
            d.attribution, d.tenant_id AS tenantId, d.vertical, d.kind, d.version_id AS versionId,
            d.preview_tag AS previewTag, d.quantity, d.lower, d.upper
       FROM _substrat_cost_days d JOIN _substrat_cost_day_reads r ON r.day = d.day
      WHERE d.day = ? AND d.dimension = 'wfp_catalog_script_days' AND r.read_at IS NULL`,
    [day],
  ) as CostDay[];
  const attributed = attributeCostDay(usage, readCostDirectory(sql, day)).map((r) => costDay.parse(r));
  const rows = kept.length > 0 ? attributed.filter((r) => r.dimension !== 'wfp_catalog_script_days') : attributed;
  sql('DELETE FROM _substrat_cost_days WHERE day = ?', [day]);
  insertCostRows(sql, day, [...kept, ...rows]);
  attributeStoredCopyRows(sql);
  attributeStoredInstallationRows(sql);
  sql(
    `INSERT INTO _substrat_cost_day_reads (day, attempted_at, read_at, row_count, error, failing_since, failing_count)
     VALUES (?, ?, ?, ?, NULL, NULL, NULL)
     ON CONFLICT (day) DO UPDATE SET
       attempted_at = excluded.attempted_at, read_at = excluded.read_at, row_count = excluded.row_count,
       error = NULL, failing_since = NULL, failing_count = NULL`,
    [day, attemptedAt, input.catalogOnly ? null : attemptedAt, kept.length + rows.length],
  );
  return rows.length;
}

function insertCostRows(sql: RedactionSql, day: string, rows: readonly CostDay[]): void {
  for (const r of rows) {
    sql(
      `INSERT INTO _substrat_cost_days
         (day, script, scope_id, object_class, object_id, dimension, attribution, tenant_id, vertical, kind, version_id, preview_tag, quantity, lower, upper)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        day,
        r.script,
        r.scopeId ?? '',
        r.objectClass ?? '',
        r.objectId ?? '',
        r.dimension,
        r.attribution,
        r.tenantId,
        r.vertical,
        r.kind,
        r.versionId,
        r.previewTag,
        r.quantity,
        r.lower,
        r.upper,
      ],
    );
  }
}

/** One day's container usage for `recordCostContainerRows`: the rows `CloudflareUsageDay.containers` carries. */
export interface CostContainersInput {
  day: string;
  containers: NonNullable<CloudflareUsageDay['containers']>;
}

/**
 * What `recordCostContainerRows` did: the rows it added, or why it added none. `not-read`: the
 * rollup has not read the day, and will read its containers itself. `already-recorded`: the day
 * has container rows, from its own read or an earlier backfill.
 */
export type CostContainersResult = { recorded: number } | { refused: 'not-read' | 'already-recorded' };

/**
 * Add a day's container rows to a day the rollup read before it read Containers (#3316), from a
 * snapshot taken while Cloudflare still kept them. Never touches the day's other rows, and never a
 * day it would read itself. Attribution is `attributeCostDay`'s, so a loaded row and a read one
 * cannot differ; the day's `row_count` grows by what was added.
 */
export function recordCostContainerRows(sql: RedactionSql, input: CostContainersInput): CostContainersResult {
  const day = assertUtcDay('day', input.day);
  const read = sql('SELECT read_at FROM _substrat_cost_day_reads WHERE day = ?', [day]) as { read_at: string | null }[];
  if (read[0]?.read_at == null) return { refused: 'not-read' };
  const held = sql('SELECT 1 FROM _substrat_cost_days WHERE day = ? AND object_class = ? LIMIT 1', [day, CONTAINER_OBJECT_CLASS]);
  if (held.length > 0) return { refused: 'already-recorded' };
  const usage = cloudflareUsageDay.parse({ day, workers: [], doInvocations: [], doObjects: [], namespaces: [], containers: input.containers });
  const empty: CostDirectory = { objects: new Map(), slugByScript: new Map(), versionByScript: new Map(), versionById: new Map(), ownerBySlug: new Map(), liveScripts: new Set(), copyTenantByScript: new Map() };
  const rows = attributeCostDay(usage, empty).map((r) => costDay.parse(r));
  insertCostRows(sql, day, rows);
  sql('UPDATE _substrat_cost_day_reads SET row_count = COALESCE(row_count, 0) + ? WHERE day = ?', [rows.length, day]);
  return { recorded: rows.length };
}

/** One day's R2 for `recordCostR2Rows`: what `CloudflareUsageDay.r2` carries. */
export interface CostR2Input {
  day: string;
  r2: NonNullable<CloudflareUsageDay['r2']>;
}

/** What `recordCostR2Rows` did: the rows it added (the marker among them), or why it added none. */
export type CostR2Result = { recorded: number } | { refused: 'not-read' | 'already-recorded' };

/**
 * The read days in `[since, until]` that hold no R2 reading (#3316): read before R2 was, or whose R2
 * read failed while the rest of the day was read. Oldest first. The sweep reads R2 alone for them.
 */
export function costR2DueRows(sql: RedactionSql, window: { since: string; until: string }): string[] {
  const rows = sql(
    `SELECT r.day FROM _substrat_cost_day_reads r
      WHERE r.read_at IS NOT NULL AND r.day >= ? AND r.day <= ?
        AND NOT EXISTS (SELECT 1 FROM _substrat_cost_days d WHERE d.day = r.day AND d.dimension = 'r2_read')
      ORDER BY r.day`,
    [assertUtcDay('since', window.since), assertUtcDay('until', window.until)],
  ) as { day: string }[];
  return rows.map((r) => r.day);
}

/**
 * Add a day's R2 rows and its `r2_read` marker to a day the rollup read without them (#3316),
 * attributed through the directory as `recordCostDayRows` attributes a whole day. Only R2's rows are
 * added: re-reading the whole day would lose what Cloudflare no longer answers for (observability
 * volume, the dispatch list). Refused for a day not read yet, or one that holds its R2 already, so a
 * day's R2 is never counted twice.
 */
export function recordCostR2Rows(sql: RedactionSql, input: CostR2Input): CostR2Result {
  const day = assertUtcDay('day', input.day);
  const read = sql('SELECT read_at FROM _substrat_cost_day_reads WHERE day = ?', [day]) as { read_at: string | null }[];
  if (read[0]?.read_at == null) return { refused: 'not-read' };
  const held = sql(`SELECT 1 FROM _substrat_cost_days WHERE day = ? AND dimension = 'r2_read' LIMIT 1`, [day]);
  if (held.length > 0) return { refused: 'already-recorded' };
  const usage = cloudflareUsageDay.parse({ day, workers: [], doInvocations: [], doObjects: [], namespaces: [], r2: input.r2 });
  const rows = attributeCostDay(usage, readCostDirectory(sql, day)).map((r) => costDay.parse(r));
  insertCostRows(sql, day, rows);
  sql('UPDATE _substrat_cost_day_reads SET row_count = COALESCE(row_count, 0) + ? WHERE day = ?', [rows.length, day]);
  return { recorded: rows.length };
}

/** A cost-day row as the directory stores it, and as the lake's copy of it reads. */
export interface CostDayRow {
  day: string;
  script: string;
  scope_id: string;
  object_class: string;
  object_id: string;
  dimension: string;
  attribution: string;
  tenant_id: string | null;
  vertical: string | null;
  kind: string;
  version_id: string | null;
  preview_tag: string | null;
  quantity: string;
  lower: string | null;
  upper: string | null;
}

/** Read stored cost rows — see `CostDayFilter`. Every row is parsed on the way out. */
export function listCostDayRows(sql: RedactionSql, filter: CostDayFilter = {}): CostDay[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  for (const [column, value] of [
    ['tenant_id', filter.tenantId],
    ['scope_id', filter.scopeId],
    ['vertical', filter.vertical],
    ['attribution', filter.attribution],
  ] as const) {
    if (value === undefined) continue;
    where.push(`${column} = ?`);
    params.push(value);
  }
  pushDayWindow(filter, where, params);
  if (filter.after !== undefined) {
    if (filter.after.length !== 6 || filter.after.some((k) => typeof k !== 'string')) throw new Error('after: a cost row key is six strings');
    where.push('(day, script, scope_id, object_class, object_id, dimension) > (?, ?, ?, ?, ?, ?)');
    params.push(...filter.after);
  }
  params.push(Math.min(assertRowLimit('limit', filter.limit ?? COST_ROLLUP_LIMIT_DEFAULT), COST_ROLLUP_LIMIT_MAX));
  const rows = sql(
    `SELECT day, script, scope_id, object_class, object_id, dimension, attribution, tenant_id, vertical, kind, version_id, preview_tag, quantity, lower, upper
       FROM _substrat_cost_days
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY day, script, scope_id, object_class, object_id, dimension LIMIT ?`,
    params,
  ) as CostDayRow[];
  return rows.map(costDayOfRow);
}

export const costDayOfRow = (r: CostDayRow): CostDay =>
  costDay.parse({
    day: r.day,
    script: r.script,
    scopeId: r.scope_id === '' ? null : r.scope_id,
    objectClass: r.object_class === '' ? null : r.object_class,
    objectId: r.object_id === '' ? null : r.object_id,
    dimension: r.dimension,
    attribution: r.attribution,
    tenantId: r.tenant_id,
    vertical: r.vertical,
    kind: r.kind,
    versionId: r.version_id,
    previewTag: r.preview_tag,
    quantity: r.quantity,
    lower: r.lower,
    upper: r.upper,
  });

/** Filter for `sumCostDays`: an inclusive window of UTC days, optionally one tenant's rows. */
export interface CostDayTotalsFilter {
  tenantId?: TenantId;
  since: string;
  until: string;
}

/** One group's summed quantity: the rows of one (day, tenant, attribution, vertical, kind, dimension). */
export interface CostDayTotal {
  day: string;
  tenantId: string | null;
  attribution: CostAttribution;
  vertical: string | null;
  kind: 'live' | 'preview';
  dimension: CostDimension;
  quantity: string;
  /** Only on a residual `unknown` or `test` row, so the report can name the script; every other group sums across scripts. */
  script?: string;
}

/** A scope the window's rows name, with the vertical and kind they attributed it to. */
export interface CostScope {
  scopeId: string;
  vertical: string | null;
  kind: 'live' | 'preview';
}

/** `sumCostDays`: the window's totals per group, and the scopes behind them. */
export interface CostDayTotals {
  totals: CostDayTotal[];
  scopes: CostScope[];
}

/** The columns a sum reads, as stored. */
export type CostTotalRow = {
  day: string;
  tenant_id: string | null;
  attribution: CostAttribution;
  vertical: string | null;
  kind: 'live' | 'preview';
  dimension: CostDimension;
  quantity: string;
  script?: string;
};

/**
 * The fold `sumCostDays` answers with, a row at a time: what is held is the groups, never the rows, so
 * a window read from the lake page by page (K-70) is summed as the directory sums its own.
 */
export function costDayTotaller(): { add(row: CostTotalRow): void; done(): CostDayTotal[] } {
  const groups = new Map<string, CostDayTotal>();
  return {
    add: (r) => {
      const named = r.tenant_id === null && (r.attribution === 'unknown' || r.attribution === 'test') && r.script !== undefined ? r.script : undefined;
      const key = JSON.stringify([r.day, r.tenant_id, r.attribution, r.vertical, r.kind, r.dimension, named ?? null]);
      const held = groups.get(key);
      if (held) held.quantity = addDecimal(held.quantity, r.quantity);
      else
        groups.set(key, {
          day: r.day,
          tenantId: r.tenant_id,
          attribution: r.attribution,
          vertical: r.vertical,
          kind: r.kind,
          dimension: r.dimension,
          quantity: r.quantity,
          ...(named === undefined ? {} : { script: named }),
        });
    },
    done: () =>
      [...groups.values()].sort(
        (a, b) =>
          a.day.localeCompare(b.day) ||
          (a.tenantId ?? '').localeCompare(b.tenantId ?? '') ||
          a.attribution.localeCompare(b.attribution) ||
          (a.vertical ?? '').localeCompare(b.vertical ?? '') ||
          a.kind.localeCompare(b.kind) ||
          a.dimension.localeCompare(b.dimension) ||
          (a.script ?? '').localeCompare(b.script ?? ''),
      ),
  };
}

/**
 * The stored cost rows of a window, summed per (day, tenant, attribution, vertical, kind,
 * dimension) with `addDecimal` (#3316): what a priced read needs, without carrying every
 * per-object row across the RPC. Sums are exact; nothing is floated in SQL or here. Also the
 * distinct scopes the rows name, with their vertical and kind, so request and storage figures
 * kept per scope can be split the same way.
 */
export function sumCostDayRows(sql: RedactionSql, filter: CostDayTotalsFilter): CostDayTotals {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.tenantId !== undefined) {
    where.push('tenant_id = ?');
    params.push(filter.tenantId);
  }
  pushDayWindow(filter, where, params);
  const clause = `WHERE ${where.join(' AND ')}`;
  const rows = sql(
    `SELECT day, tenant_id, attribution, vertical, kind, dimension, quantity, script FROM _substrat_cost_days ${clause}`,
    params,
  ) as CostTotalRow[];
  const totals = costDayTotaller();
  for (const r of rows) totals.add(r);
  const scopes = sql(
    `SELECT scope_id, MAX(vertical) AS vertical, MAX(kind) AS kind FROM _substrat_cost_days ${clause} AND scope_id <> '' GROUP BY scope_id ORDER BY scope_id`,
    params,
  ) as { scope_id: string; vertical: string | null; kind: 'live' | 'preview' }[];
  return { totals: totals.done(), scopes: scopes.map((s) => ({ scopeId: s.scope_id, vertical: s.vertical, kind: s.kind })) };
}

/** The rollup's record of each day it tried, in day order, in the request rollup's shape (never saturated). */
export function listCostRollupDayRows(sql: RedactionSql, filter: CostRollupDayFilter = {}): RequestRollupDay[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  pushDayWindow(filter, where, params);
  const rows = sql(
    `SELECT day, attempted_at, read_at, row_count, error, failing_since, failing_count
       FROM _substrat_cost_day_reads
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY day`,
    params,
  ) as {
    day: string;
    attempted_at: string;
    read_at: string | null;
    row_count: number | null;
    error: string | null;
    failing_since: string | null;
    failing_count: number | null;
  }[];
  return rows.map((r) =>
    requestRollupDay.parse({
      day: r.day,
      attemptedAt: r.attempted_at,
      readAt: r.read_at,
      rows: r.row_count,
      error: r.error,
      saturated: false,
      failingSince: r.failing_since,
      failingCount: r.failing_count,
    }),
  );
}

/** Delete at most `limit` cost rows past a retention of `months`, as `pruneRequestDayRows` does. */
export function pruneCostDayRows(sql: RedactionSql, nowMs: number, limit: number, months: number | null): number {
  return pruneBillingDays(sql, { rows: '_substrat_cost_days', records: '_substrat_cost_day_reads' }, nowMs, limit, months);
}

// -- scope object ids ---------------------------------------------------------

/** A scope whose Durable Object id is not recorded for the script that holds its data now. */
export interface ScopeObjectTarget {
  tenantId: TenantId;
  scopeId: ScopeId;
  /** The script that holds the scope's data: its serving ref, or its bound version's own script. */
  script: string;
  vertical: string;
  kind: 'live' | 'preview';
  /** The bound version, when the data lives in that version's own script (a preview, a legacy scope). */
  versionId: string | null;
  /** The tag that asked for a preview, from the scope's slug. */
  previewTag: string | null;
}

/** One answer for a target: its object id, or why it could not be read. */
export type ScopeObjectReadInput = ScopeObjectTarget & { attemptedAt: string } & ({ objectId: string } | { error: string });

const OBJECT_ID = /^[0-9a-f]{64}$/;

/**
 * The scopes whose object id is due, newest first (a preview fork is short-lived and the costliest
 * thing to lose): every scope with a vertical and a data script that has no object recorded for
 * that script, and no failed attempt within `retryMs`. A scope whose data moved to another script
 * is due again, because the new script holds a new object.
 *
 * An app that runs both scope classes (#3466) has two objects per scope in one script. A scope asked
 * before its app ran the second was recorded with one, so it is due again, once per `retryMs`, while
 * the newest day read bills an object of that class in its script to nobody.
 */
export function scopeObjectsDueRows(sql: RedactionSql, input: { nowMs: number; retryMs: number; limit: number }): ScopeObjectTarget[] {
  const retryBefore = new Date(input.nowMs - input.retryMs).toISOString();
  const rows = sql(
    `SELECT t.* FROM (
       SELECT s.scope_id, s.tenant_id, s.vertical, s.kind, s.slug, s.vertical_version_id, s.serving_ref, s.created_at,
              COALESCE(s.serving_ref, vv.deployment_ref) AS script
         FROM scopes s LEFT JOIN vertical_versions vv ON vv.id = s.vertical_version_id
        WHERE s.vertical IS NOT NULL) t
      WHERE t.script IS NOT NULL
        AND (NOT EXISTS (SELECT 1 FROM _substrat_scope_objects o WHERE o.scope_id = t.scope_id AND o.script = t.script)
          OR (t.script IN (SELECT script FROM _substrat_cost_days
                            WHERE day = (SELECT MAX(day) FROM _substrat_cost_day_reads WHERE read_at IS NOT NULL)
                              AND object_class = ? AND attribution = 'unmapped')
            AND (SELECT COUNT(*) FROM _substrat_scope_objects o
                  WHERE o.scope_id = t.scope_id AND o.script = t.script AND o.recorded_at <= ?) = 1))
        AND NOT EXISTS (SELECT 1 FROM _substrat_scope_object_reads r
                         WHERE r.scope_id = t.scope_id AND r.script = t.script AND r.attempted_at > ?)
      ORDER BY t.created_at DESC, t.scope_id LIMIT ?`,
    [SUPERVISED_SCOPE_CLASS, retryBefore, retryBefore, assertRowLimit('limit', input.limit)],
  ) as {
    scope_id: string;
    tenant_id: string;
    vertical: string;
    kind: string | null;
    slug: string | null;
    vertical_version_id: string | null;
    serving_ref: string | null;
    script: string;
  }[];
  return rows.map((r) => {
    const preview = r.kind === 'preview';
    return {
      tenantId: r.tenant_id as TenantId,
      scopeId: r.scope_id as ScopeId,
      script: r.script,
      vertical: r.vertical,
      kind: preview ? 'preview' : 'live',
      versionId: preview || r.serving_ref === null ? r.vertical_version_id : null,
      previewTag: preview ? (r.slug?.split('--').at(-1) || null) : null,
    };
  });
}

/**
 * Record one target's answer. An object id replaces whatever the id was recorded as before (the
 * same id is the same object), clears the target's failed attempt, and attributes every cost row
 * already stored for that object that named no scope, so a day read before the id was known is not
 * left without its tenant. A failure records only the attempt, so the target waits `retryMs`. An id
 * that is not Cloudflare's 64-hex shape is refused.
 */
export function recordScopeObjectRow(sql: RedactionSql, input: ScopeObjectReadInput): void {
  recordScopeObjectIdRow(sql, input);
  attributeScopeObjectCost(sql, input);
}

/** `recordScopeObjectRow`'s own rows: the id, or the failed attempt. */
export function recordScopeObjectIdRow(sql: RedactionSql, input: ScopeObjectReadInput): void {
  const attemptedAt = new Date(input.attemptedAt).toISOString();
  if ('error' in input) {
    sql(
      `INSERT INTO _substrat_scope_object_reads (scope_id, script, attempted_at, error) VALUES (?, ?, ?, ?)
       ON CONFLICT (scope_id, script) DO UPDATE SET attempted_at = excluded.attempted_at, error = excluded.error`,
      [input.scopeId, input.script, attemptedAt, input.error || 'the read failed'],
    );
    return;
  }
  if (!OBJECT_ID.test(input.objectId)) {
    throw new Error(`a Durable Object id is 64 lowercase hex characters, got ${JSON.stringify(input.objectId)}`);
  }
  sql(
    `INSERT INTO _substrat_scope_objects (object_id, scope_id, tenant_id, script, vertical, kind, version_id, preview_tag, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (object_id) DO UPDATE SET
       scope_id = excluded.scope_id, tenant_id = excluded.tenant_id, script = excluded.script, vertical = excluded.vertical,
       kind = excluded.kind, version_id = excluded.version_id, preview_tag = excluded.preview_tag, recorded_at = excluded.recorded_at`,
    [input.objectId, input.scopeId, input.tenantId, input.script, input.vertical, input.kind, input.versionId, input.previewTag, attemptedAt],
  );
  sql('DELETE FROM _substrat_scope_object_reads WHERE scope_id = ? AND script = ?', [input.scopeId, input.script]);
}

/** Its other half: the cost days stored for an object before its scope was known. */
export function attributeScopeObjectCost(sql: RedactionSql, input: ScopeObjectReadInput): void {
  if ('error' in input) return;
  sql(
    `UPDATE _substrat_cost_days
        SET attribution = 'scope', scope_id = ?, tenant_id = ?, vertical = ?, kind = ?, version_id = ?, preview_tag = ?
      WHERE object_id = ? AND attribution IN ('unmapped', 'unknown', 'test', 'copy', 'installation')`,
    [input.scopeId, input.tenantId, input.vertical, input.kind, input.versionId, input.previewTag, input.objectId],
  );
}
