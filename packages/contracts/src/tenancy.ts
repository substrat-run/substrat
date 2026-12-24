import { z } from 'zod';
import { instant, orgId, scopeId, slug, tenantId } from './ids.js';
import { SCOPE_STORE_SCRIPT_PREFIX } from './script-names.js';

export const tenantStatus = z.enum([
  'active',
  'suspended',
  // The reversible grace state before deletion (control-plane.md §4.1/§4.8): `getScope`
  // fails closed for every scope under the tenant exactly as `suspended` does, so the
  // tenant is inert, but no data has been reclaimed yet. `active` again (an un-delete)
  // restores it. A tenant sits here until a staff reap or the retention window elapses.
  'deleting',
  // Terminal, past `deleting` (control-plane.md §4.8): every scope's DO storage has been
  // reaped and the tenant's PII/config directory rows cleared, but the `tenants` row
  // survives as a tombstone (audit history + burned slug) and `_substrat_admin_log` is
  // kept whole (the compliance witness — never swept). Unlike `deleting` this is NOT
  // reversible — the bytes are gone. Read gates fail closed on it exactly like a missing
  // tenant. Reached only from `deleting` via the audited `reapTenant` action.
  'reaped',
]);
export type TenantStatus = z.infer<typeof tenantStatus>;

export const tenant = z.object({
  id: tenantId,
  slug,
  name: z.string().min(1),
  status: tenantStatus,
  createdAt: instant,
  // When the tenant last entered `deleting`, or null when it is not being deleted. The
  // reap sweep ages a tenant off this to decide when the grace window has elapsed
  // (control-plane.md §4.8) — mirrors `scope.archivedAt`. Cleared on un-delete.
  deletingAt: instant.nullable(),
  // Provenance (#412): the tenant that PROVISIONED this one — set only when a manager
  // vertical created it via the `provision-tenant` platform intent, so the value is the
  // manager's own tenant id (a FK to another `tenants` row, guaranteed to exist). Null
  // for a tenant created directly by staff (console/CLI). Distinguishes first-class
  // tenants from app-provisioned customer accounts, and is the ownership key #412
  // invariant 2 bounds `set-entitlements` on. Host-stamped at creation, never mutated.
  provisionedByTenant: tenantId.nullable(),
});
export type Tenant = z.infer<typeof tenant>;

// What the caller supplies to createTenant (control-plane.md §4.1); `status` (active)
// and `createdAt` are stamped host-side, never caller-supplied. `provisionedByTenant`
// is optional: the provisioning drain supplies the manager tenant id, a direct staff
// create omits it (→ null).
export const createTenantInput = tenant
  .pick({ id: true, slug: true, name: true })
  .extend({
    // L20: every vertical this tenant owns has a script stem starting with its slug, so a slug
    // inside the scope-store script name space could register nothing. Refused at the claim, on
    // the input only: a stored tenant is read back with the plain `tenant` schema.
    slug: slug.refine((value) => !`${value}-`.startsWith(SCOPE_STORE_SCRIPT_PREFIX), {
      message: `a tenant slug cannot start with '${SCOPE_STORE_SCRIPT_PREFIX}': that script name space is the platform's`,
    }),
    provisionedByTenant: tenantId.nullable().optional(),
  });
export type CreateTenantInput = z.infer<typeof createTenantInput>;

/**
 * An organization inside a tenant (K-22) — who membership tuples point at and what
 * `grantToOrg` targets. Portal customers, staff groups, partner companies.
 *
 * `slug` and `name` are **attributes, not identity**: the id is a ULID, so renaming an
 * org cannot silently orphan the tuples and grants that reference it. `tenantId` on the
 * row is also kernel-design §4.3's required `orgId ↔ tenantId` join — *"an explicit,
 * stable directory row, one per tenant, never reconstructed from names or slugs"* —
 * which is why the identity adapter's org sync hangs off this record rather than a
 * string convention.
 *
 * No lifecycle status yet, deliberately: nothing consumes one, and adding a nullable
 * column later is additive. The branded id is the part that is brutal to retrofit.
 */
export const org = z.object({
  id: orgId,
  tenantId,
  slug, // unique within the tenant
  name: z.string().min(1),
  createdAt: instant,
});
export type Org = z.infer<typeof org>;

// `status`/`createdAt` are stamped host-side, never caller-supplied (as createTenantInput).
export const createOrgInput = org.pick({ id: true, tenantId: true, slug: true, name: true });
export type CreateOrgInput = z.infer<typeof createOrgInput>;

export const scopeStatus = z.enum([
  'provisioning',
  'active',
  'suspended',
  'archiving',
  'archived',
  // Terminal, past `archived`: the directory row survives as a tombstone (audit
  // history + burned slug, control-plane.md §4.4) but the scope DO's storage has been
  // reaped (`storage.deleteAll()`). Unlike `archived`, this is NOT reversible — the
  // bytes are gone, so there is no restore. Read gates fail closed on it exactly like a
  // missing scope. Reached only from `archived` via the audited `reapScope` action.
  'reaped',
]);
export type ScopeStatus = z.infer<typeof scopeStatus>;

/**
 * The directory's revision of a scope's lifecycle (#1713), compared in order:
 *
 * - `epoch`: which history of the directory this is. Every directory restore mints a newer one,
 *   so a restored directory, whose counters went back with it, still outranks everything the
 *   history it replaced delivered. 0 for a directory never restored.
 * - `scope` counts the scope's status transitions and `tenant` its tenant's status changes, each
 *   bumped in the same directory transaction as the change it counts.
 *
 * A deployment keeps a delivery from a newer epoch whatever its counters; within one epoch, only
 * one strictly newer on one counter and older on neither. Never a clock.
 */
export const lifecycleRevision = z.object({
  epoch: z.number().int().nonnegative(),
  scope: z.number().int().nonnegative(),
  tenant: z.number().int().nonnegative(),
});
export type LifecycleRevision = z.infer<typeof lifecycleRevision>;

/**
 * A scope's lifecycle as the directory holds it, delivered to the deployment that serves it
 * (#1713). A CP-less vertical has no directory to read, so the platform pushes this on every
 * transition and its heal sweep re-pushes any scope whose last delivered state differs. It is a
 * STATE, never a toggle, ordered by `revision`: the deployment keeps only a delivery strictly
 * newer than the one it holds, so a late delivery cannot undo a later one. `at` is when the
 * platform read the directory, kept for the reader and never compared.
 */
export const scopeLifecycle = z.object({
  scope: scopeStatus,
  tenant: tenantStatus,
  at: instant,
  revision: lifecycleRevision,
  /**
   * D-88 (owner, 2026-12-21): when the tenant's background pause lapses, absent when it is not
   * paused. Its payer has no card and its month reached the free allowance: the scope runs no
   * background work and takes no writes from a caller until then, and keeps answering reads.
   * A change of the pause is a change of the tenant's revision, so it is delivered as a status
   * change is; the lapse is judged against the scope's own clock and needs no delivery. A
   * deployment from before the field drops it and runs as it did.
   */
  pausedUntil: instant.optional(),
  /**
   * D-88's serving ceiling (#4280): when the tenant's serving hold lapses, absent when it is not
   * held. The router already refuses the team's traffic; this holds the scope's background work as
   * `pausedUntil` does (schedules, the due alarm, the sweeper's pass, retries, jobs), and refuses no
   * write. Delivered as the pause is, through the tenant's revision; judged against the scope's clock.
   * A deployment from before the field drops it and runs as it did.
   */
  heldUntil: instant.optional(),
});
export type ScopeLifecycle = z.infer<typeof scopeLifecycle>;

/**
 * A lifecycle as a scope may HOLD it: one delivered before revisions existed carries none, and is
 * older than any delivery that does. Its statuses still hold the scope.
 */
export const storedScopeLifecycle = scopeLifecycle.extend({ revision: lifecycleRevision.optional() });
export type StoredScopeLifecycle = z.infer<typeof storedScopeLifecycle>;

/**
 * What a deployment answers a lifecycle delivery with (#1713). `applied`: the delivery is now the
 * stored state (false when the scope already held one as new or newer). `changed`: whether the
 * scope's work is held now moved with it. `lifecycle`: what the scope holds after the call.
 */
export const lifecycleDelivery = z.object({
  applied: z.boolean(),
  changed: z.boolean(),
  lifecycle: storedScopeLifecycle,
  /**
   * #2016: whether the scope holds a record of its tenant (`provisioned_for`) after the call. The
   * platform keeps delivering to a scope that answers false until it answers true. Absent from a
   * deployment built before it, which reads as not recorded.
   */
  tenantRecorded: z.boolean().optional(),
});
export type LifecycleDelivery = z.infer<typeof lifecycleDelivery>;

// §5.2 of the design doc: A = DO-embedded SQLite is primary; B = DO control plane + D1
export const storageShape = z.enum(['A', 'B']);
export type StorageShape = z.infer<typeof storageShape>;

// Fixed at provisioning; a DO can never relocate (design K-7). `global` is the
// honest name for an unconstrained scope — no regional subnamespace, placed near
// first access — which is what EVERY scope is today, so naming it renames nothing
// at runtime. It also ends the old `null`, which meant both "unconstrained" and
// "nobody decided" at once (K-32). `eu`/`us` name residency guarantees whose
// enforcement (DO jurisdiction subnamespace, Regional Services) is not built yet,
// so the provisioning boundary gates them — see `provisionableJurisdiction`.
//
// The full vocabulary ships now, ahead of enforcement, precisely BECAUSE this is
// immutable: a scope that took a value we could not name later would be a data
// migration rather than a config change. Widening what is ACCEPTED is additive;
// widening what can be STORED is not, so the storable set is complete from the start.
export const jurisdiction = z.enum(['eu', 'us', 'global']);
export type Jurisdiction = z.infer<typeof jurisdiction>;

// Which jurisdictions the provisioning boundary currently ACCEPTS — a subset of
// what `jurisdiction` can store. `eu`/`us` are absent until their enforcement
// exists (a US isn't even a Cloudflare DO jurisdiction — it's Regional Services +
// a D1 location hint), because accepting them would record a residency guarantee
// with no mechanism behind it, which is worse than not offering it. Widen THIS
// list — never `jurisdiction` — when enforcement lands. Gated the same way
// `STANDALONE` and `ALLOW_DEV_HEADER` are: the capability is absent, not present
// and checked (K-31).
export const provisionableJurisdiction = z.enum(['global']);
export type ProvisionableJurisdiction = z.infer<typeof provisionableJurisdiction>;

/**
 * A scope's last *failed* migration attempt (kernel-design §5.3), or null when the
 * last attempt succeeded and when none has run.
 *
 * Migrations fail closed per scope: `applyPendingMigrations` rolls back and throws,
 * so the scope serves nothing. Before this record existed the directory learned
 * nothing from that — `schemaVersion` is projected only on the success path, so a
 * half-migrated scope kept a stale value and rendered as healthy.
 *
 * Deliberately **not** a `scopeStatus` member: the scope already fails closed at the
 * migration layer, so nothing about lifecycle gating changes, and the §3.3 machine
 * (`provisioning → active → suspended ⇄ active → archiving → archived`) has no
 * sensible transition for it. (`archived → reaped` extends that machine at the terminal
 * end — a storage reap, K-34 §4.4 — but that is a real lifecycle transition, unlike a
 * migration failure.) Structured rather than a flag because the
 * reconciliation sweep (§5.3) retries with backoff and reports
 * "487/500 migrated, 13 pending, 0 failed" — which needs the attempt count and the
 * failing version, not a boolean.
 *
 * `attempts` counts *consecutive* failures and resets to 0 on a successful apply.
 */
export const migrationFailureRecord = z.object({
  version: z.string().min(1), // the `module@version` that threw
  error: z.string(),
  attempts: z.number().int().positive(), // ≥1: the record only exists after a failure
  lastAttemptAt: instant,
});
export type MigrationFailureRecord = z.infer<typeof migrationFailureRecord>;
export const migrationFailure = migrationFailureRecord.nullable();
export type MigrationFailure = z.infer<typeof migrationFailure>;

/**
 * One scope the reconciliation sweep (kernel-design §5.3, #49) still owes a
 * migration: `pending` = behind the deployed frontier with no recorded failure
 * (typically never woken since the release), `failed` = its last attempt threw
 * and the scope fails closed. `flagged` marks a failed scope whose consecutive
 * attempts crossed the paging threshold — the "page past a threshold" signal.
 */
export const migrationStraggler = z.object({
  tenantId,
  scopeId,
  slug,
  vertical: z.string().min(1).nullable(),
  schemaVersion: z.string(),
  state: z.enum(['pending', 'failed']),
  failure: migrationFailure, // null exactly when state is 'pending'
  flagged: z.boolean(),
});
export type MigrationStraggler = z.infer<typeof migrationStraggler>;

/**
 * Fleet migration progress in the shape §5.3 names — "release N: X/Y migrated,
 * P pending, F failed" — computed from the directory alone (§5.4: fleet
 * questions never fan out). `release` is the deployed migration frontier's
 * label: the registered (module, version) count, the same number
 * `scope.schemaVersion` counts toward, so the comparison needs no second
 * bookkeeping. `stragglers` is capped by the producer (failed first).
 *
 * It only knows about the modules the computing host runs. A hosted app migrates
 * in its own deployment and writes neither `schemaVersion` nor `migrationFailure`,
 * so for one of those neither `complete` nor a zero `failed` says anything, and
 * neither may be used to decide that a destructive follow-up release can ship.
 */
export const migrationProgress = z.object({
  release: z.string(),
  total: z.number().int().nonnegative(),
  migrated: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  complete: z.boolean(),
  stragglers: z.array(migrationStraggler),
  summary: z.string(),
});
export type MigrationProgress = z.infer<typeof migrationProgress>;

export const scope = z.object({
  id: scopeId, // globally unique; APIs still take (tenantId, scopeId) and cross-check (K-3)
  tenantId,
  parentScopeId: scopeId.nullable(), // v1: always null; column ships so trees are additive (K-1)
  slug, // unique within tenant
  kind: z.string().min(1), // vertical vocabulary ('brf', 'filial'); kernel never branches on it
  name: z.string().min(1),
  status: scopeStatus,
  storageShape,
  jurisdiction,
  // Which vertical's deployment executes this scope (control-plane.md §1: the DO
  // class is the app binary). Nullable — a scope provisioned before the caller
  // names one, and the bare hosts in tests, carry null. It is what makes the
  // audit log's `vertical` target real for scope-lifecycle actions, and what
  // console item 1 means by "which vertical each scope runs".
  vertical: z.string().min(1).nullable(),
  /**
   * The registered version this scope runs (#31). Null for a scope provisioned
   * before the registry, or bound to a vertical we ship but have not versioned.
   *
   * Kept ALONGSIDE `vertical` rather than replacing it: the slug is what the audit
   * log's target and the console's filters read, and a denormalized label that
   * survives a version being superseded is worth more than one join.
   */
  verticalVersionId: z.string().min(1).nullable(),
  /**
   * The version this scope's PROVISION last ran against (#1172), or null for one
   * provisioned before the platform recorded it.
   *
   * Not the same fact as `verticalVersionId`, and the gap between them is the point. A
   * vertical's `onProvision` runs once per scope — at install — so anything the vertical
   * mints for ITSELF there (a service principal, a site registration) never reaches an
   * install that predates it: the new code deploys, and the thing it depends on was
   * never created. The two ids differing is exactly "this scope is serving code whose
   * provision hook has not run", which is what the sweep reconciles.
   *
   * Null reads as "unknown, so reconcile once" rather than "up to date": a scope from
   * before this field existed genuinely has no record of what it was provisioned
   * against, and assuming the optimistic answer would leave precisely the broken installs
   * this exists to heal.
   */
  provisionedVersionId: z.string().min(1).nullable(),
  /**
   * #2185: the version whose reconcile FINISHED every retirement it declares in this scope:
   * each key a bootstrap shape lists in `retired` (`retiredKeysOf`) has its run-once record
   * here, because the reconcile answered that it left none open, or because the version
   * retires nothing. Written in the same write as `provisionedVersionId`, and it counts only
   * while it EQUALS that receipt. Anything else (null, an older version, or absent from a
   * host that predates it) reads as "this install may still hold the keys its version retires".
   * A version rather than a flag, so a receipt rewritten by a control plane that predates the
   * column reads as not finished instead of inheriting the last version's answer.
   */
  retirementsFinishedVersionId: z.string().min(1).nullish(),
  /**
   * #2184: which binding shapes this scope has bound through a link, as the reconcile of
   * `versionId` reported them: the types of that version's bootstrap shapes with a table holder
   * that the scope's sticky `shape-bound` records name, sorted. Written in the same write as
   * `provisionedVersionId`, and it counts only while `versionId` EQUALS that receipt. Anything
   * else (null, an older version, or absent from a host that predates it) reads as unknown: the
   * binding-shape gate then counts every such shape of the version as bound.
   *
   * App contracts step 5b: `contracts` is the contract bindings that reconcile delivered to the scope,
   * one line per (calling install, contract); absent for none. It is compared with the directory's
   * list now, so an install whose bindings moved since is reconciled again.
   *
   * `entitlements` is the tenant's list that reconcile delivered, one line per grant, compared with the
   * directory's the same way. Absent reads as unknown, and the install is reconciled again.
   */
  boundShapes: z.object({
    versionId: z.string().min(1),
    types: z.array(z.string().min(1)),
    contracts: z.array(z.string().min(1)).optional(),
    entitlements: z.array(z.string().min(1)).optional(),
  }).nullish(),
  // The scope's migration state: the count of applied (module, version) pairs,
  // as a string. Written host-side after migrations apply — never caller-supplied —
  // and only by a host that runs the scope's modules: comparing it against that
  // host's registered total answers §5.4's "which scopes are behind". A hosted
  // app's scope stays at '0' with a null `migrationFailure` whatever ran or failed.
  schemaVersion: z.string(),
  migrationFailure,
  /**
   * Fork provenance (preview-and-snapshots.md §3). A scope created by `importScope`
   * records the scope it was copied FROM and WHEN; both null for a normally-
   * provisioned scope. `forkedFrom` being set is what marks a scope a fork (a
   * preview/archive) for the Snapshots view and TTL/GC — `kind` carries the
   * retention vocabulary, this carries the lineage.
   */
  forkedFrom: scopeId.nullable(),
  forkedAt: instant.nullable(),
  /**
   * When this scope stops being retained (preview-and-snapshots.md §3): the GC sweep
   * reaps a FORK whose expiry has passed. Null = no expiry (every normal scope, and a
   * deliberately-pinned archive). Only ever set on forks — retention is a snapshot
   * concept, and the reaper refuses non-forks regardless.
   */
  expiresAt: instant.nullable(),
  /**
   * The dispatch script this scope's data DO lives in (#286). Set when the scope is
   * born on (or adopted onto) its vertical's stable serving script; null = legacy
   * per-version dispatch, where the bound version's own script holds the data.
   * Routing and introspection follow THIS, not the bound version — rerouting a scope
   * away from the script that holds its Durable Objects resolves empty storage.
   */
  servingRef: z.string().min(1).nullish(),
  /**
   * When the scope last entered `archived` (§4.4). Null if it never archived (every
   * active scope) and cleared on unarchive. The reap sweep ages a scope off this — an
   * `archived` scope older than the retention window has its DO storage reaped and moves
   * to `reaped`. History-only for a `reaped` scope: the bytes are already gone.
   */
  archivedAt: instant.nullable(),
  /**
   * The status the scope was archived FROM (#1524), written when it enters `archived` and
   * cleared on unarchive. `provisioning` means it was archived before it ever held data (a
   * failed provision, an abandoned stuck scope), so it has no storage to meter. Null for a
   * scope that is not archived, or one archived before this was recorded. Optional, so a
   * host that predates it still produces a valid scope.
   */
  archivedFromStatus: scopeStatus.nullish(),
  /**
   * #2993: the declared scope type this scope was provisioned as (`scopeTypes` on the vertical's
   * permission surface), fixed for its life. Absent for a `home` scope, which every scope of a
   * vertical that declares no types is, so such a scope's record reads exactly as it did.
   */
  scopeType: z.string().min(1).optional(),
  createdAt: instant,
});
export type Scope = z.infer<typeof scope>;
