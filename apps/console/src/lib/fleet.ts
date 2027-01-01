import { AUTO_ADMISSION_NOTE, PLATFORM_BUILD_ADMISSION_NOTE } from '@substrat-run/contracts';
import { SCOPE_MIGRATION_UNKNOWN_REASONS, type ScopeMigrationStatus } from '@substrat-run/control-plane-api/browser';
import type { EntitlementGrant, HeldScopeAcknowledgement, HeldScopeCopy, HostnameBinding, Scope, ScopeStatus, Tenant, TenantId, VerticalVersion } from '@substrat-run/contracts';
import type { RequestState } from '@substrat-run/ui';

/**
 * Effective vs stored scope status — the one place the console is allowed to
 * disagree with the directory, and the reason it must be a named function
 * instead of a condition inlined into a table cell.
 *
 * Suspending a TENANT does not touch its scopes' rows. The kernel fails
 * `getScope` closed by checking the tenant first (control-plane.md §4.1), so a
 * scope under a suspended tenant is stored `active` while being, in every way a
 * user can observe, suspended. The console must show what is true, not what is
 * stored — otherwise a tenant-wide outage renders as a healthy fleet.
 *
 * The consequence to remember: `effectiveStatus` counts will NOT match
 * `listScopes({ status: 'suspended' })`. That is correct. The filter reads rows;
 * this reads reality.
 */
export type EffectiveStatus = ScopeStatus | 'suspended-via-tenant';

/**
 * Only an `active` scope can be cascaded. A scope that is already suspended or
 * archived carries its own status: those are its own lifecycle, and reporting an
 * archived scope as "suspended via tenant" would hide the more specific truth.
 */
export function effectiveStatus(scope: Scope, tenant: Tenant | undefined): EffectiveStatus {
  if (scope.status === 'active' && tenant && tenant.status !== 'active') {
    return 'suspended-via-tenant';
  }
  return scope.status;
}

export function isSuspended(s: EffectiveStatus): boolean {
  return s === 'suspended' || s === 'suspended-via-tenant';
}

export type BadgeTone = 'success' | 'info' | 'warning' | 'danger' | 'neutral';

/**
 * The handoff's mapping, over exactly the five states the contract defines —
 * there is no "failed" scope status. A cascade reads as a warning like any other
 * suspension; the "via tenant" note beside it carries the distinction.
 */
export function statusTone(s: EffectiveStatus): BadgeTone {
  switch (s) {
    case 'active':
      return 'success';
    case 'provisioning':
      return 'info';
    case 'suspended':
    case 'suspended-via-tenant':
      return 'warning';
    case 'archiving':
    case 'archived':
    case 'reaped':
      return 'neutral';
  }
}

export function statusLabel(s: EffectiveStatus): string {
  return s === 'suspended-via-tenant' ? 'Suspended' : s[0]!.toUpperCase() + s.slice(1);
}

export function tenantTone(status: Tenant['status']): BadgeTone {
  return status === 'active' ? 'success' : status === 'suspended' ? 'warning' : 'danger';
}

/**
 * Effective vs stored ADMISSION — the second place the console must disagree with the
 * directory, and for the same reason `effectiveStatus` above exists.
 *
 * A private vertical's push lands `admitted` straight away (builder-plane.md §4-revised)
 * carrying {@link AUTO_ADMISSION_NOTE}: serving-eligible, but read by nobody except its
 * author. That distinction is invisible in the `admission` field alone, and it is exactly
 * what the ONE remaining staff seam turns on — `setVerticalListed` refuses while prod
 * points at such a version, because listing is the moment other tenants start trusting
 * the code.
 *
 * Rendering the bare `admitted` badge therefore told an operator the version was vouched
 * for while the platform disagreed: List failed, and nothing on the page said why. Show
 * what is true, not what is stored.
 *
 * Owner decision 2026-12-21: with bundle admission enforced, a release the platform built from
 * a source revision lands `admitted` carrying {@link PLATFORM_BUILD_ADMISSION_NOTE}. It may be
 * listed and serve a listed app's prod, but nobody has read it either: staff review a listed app
 * at its listing, here, so it must not wear the badge of a staff vouch. `platform-built`.
 */
export type EffectiveAdmission = VerticalVersion['admission'] | 'auto-admitted' | 'platform-built';

export function effectiveAdmission(
  v: Pick<VerticalVersion, 'admission' | 'admissionNote'>,
): EffectiveAdmission {
  if (v.admission !== 'admitted') return v.admission;
  if (v.admissionNote === AUTO_ADMISSION_NOTE) return 'auto-admitted';
  if (v.admissionNote === PLATFORM_BUILD_ADMISSION_NOTE) return 'platform-built';
  return 'admitted';
}

/**
 * Does this version still need the human vouch that publishing requires? True exactly
 * when a staff `admitVersion` would do something — it upgrades an auto-admission to a
 * manual one by clearing the note (audited), which is the only way to make the vertical
 * listable. The console offers the action on precisely this predicate, so the button is
 * present when it works and absent when it would be a no-op.
 */
export function awaitingStaffVouch(v: Pick<VerticalVersion, 'admission' | 'admissionNote'>): boolean {
  const a = effectiveAdmission(v);
  return a === 'auto-admitted' || a === 'platform-built';
}

/**
 * `auto-admitted` is INFO, not warning: unlike `pending` it is not blocking anything the
 * owner is waiting on — the version deploys and serves its own tenant perfectly well. The
 * only thing it withholds is publication, so it reads as a state, not a problem.
 */
export function admissionTone(a: EffectiveAdmission): BadgeTone {
  switch (a) {
    case 'admitted':
      return 'success';
    case 'auto-admitted':
    case 'platform-built':
      return 'info';
    case 'rejected':
      return 'danger';
    case 'pending':
      return 'warning';
  }
}

export function admissionLabel(a: EffectiveAdmission): string {
  if (a === 'auto-admitted') return 'Auto-admitted';
  if (a === 'platform-built') return 'Platform-built';
  return a[0]!.toUpperCase() + a.slice(1);
}

/** `{tenant.slug}/{scope.slug}` — the console's handle. Scope slugs are unique per tenant, not per fleet. */
export function scopeHandle(scope: Scope, tenants: Map<TenantId, Tenant>): string {
  return `${tenants.get(scope.tenantId)?.slug ?? '?'}/${scope.slug}`;
}

/**
 * The whole directory, as the console walks it on load: one read, so one answer. Held as a
 * `RequestState<Fleet>` rather than four `[]` defaults (#3244), because an empty array cannot
 * tell "no tenants" from "not read yet" or from "the read failed".
 */
export interface Fleet {
  tenants: Tenant[];
  scopes: Scope[];
  hostnames: HostnameBinding[];
  entitlements: Map<TenantId, EntitlementGrant[]>;
}

export interface SidebarCounts {
  tenantCount?: number;
  scopeCount?: number;
  hostnameCount?: number;
}

/**
 * The sidebar's badges: a count only once the directory has answered. While it is loading,
 * or after a first read that failed, there is no count to show, and a `0` would claim an
 * empty fleet. A failed re-read keeps the last answer (`settleFailure`), so its counts stay.
 */
export function sidebarCounts(fleet: RequestState<Fleet>): SidebarCounts {
  if (fleet.state !== 'ok') return {};
  const { tenants, scopes, hostnames } = fleet.value;
  return { tenantCount: tenants.length, scopeCount: scopes.length, hostnameCount: hostnames.length };
}

export interface FleetCounts {
  scopes: number;
  active: number;
  suspended: number;
  viaCascade: number;
  archived: number;
}

/** Only what the directory and entitlement store can actually answer (§5). */
export function fleetCounts(scopes: Scope[], tenants: Map<TenantId, Tenant>): FleetCounts {
  const counts: FleetCounts = { scopes: scopes.length, active: 0, suspended: 0, viaCascade: 0, archived: 0 };
  for (const s of scopes) {
    const e = effectiveStatus(s, tenants.get(s.tenantId));
    if (e === 'active') counts.active++;
    // `reaped` folds under Archived — it is a deleted app whose storage is now gone, the
    // terminal end of the same tombstone, so the Archived tab stays its home.
    if (e === 'archived' || e === 'archiving' || e === 'reaped') counts.archived++;
    if (isSuspended(e)) counts.suspended++;
    if (e === 'suspended-via-tenant') counts.viaCascade++;
  }
  return counts;
}

/**
 * Which lifecycle actions to render. Only legal transitions appear — the graph
 * is enforced below the seam and an illegal one is a 409, so offering it would
 * be drawing a button whose only purpose is to fail.
 *
 * A cascade-suspended scope gets NO per-scope unsuspend: its row is already
 * `active`, so `unsuspendScope` would be rejected as an illegal transition. The
 * lever is the tenant.
 */
/**
 * May this scope's provisioning be re-run?
 *
 * Deliberately NOT part of `availableActions`: that list is the status ladder, and every
 * entry on it is a transition the server would accept from the current status. Re-running
 * a provision changes no status at all — it re-delivers what a provision delivers
 * (entitlements, identity links, connection grants, and the vertical's own `onProvision`
 * hook) to a scope that already exists.
 *
 * Offered wherever there is something to provision INTO: a scope with a vertical whose
 * storage is still live. An archived scope's DO is dormant and a reaped one's is gone, so
 * neither can be repaired without being restored first; `archiving` is mid-flight.
 */
export function canReprovision(
  scope: { vertical?: string | null },
  status: EffectiveStatus,
): boolean {
  if (!scope.vertical) return false;
  return status !== 'archived' && status !== 'reaped' && status !== 'archiving';
}

/**
 * The toast a re-run provision ends with, from the vertical's answer. `owner: null` (#2263) is the
 * ownerless reconcile of a vertical that keeps no owner of record: the grants its version declares
 * were seated and nothing else was re-delivered, so saying otherwise would tell staff a lockout or
 * a missing projection had been repaired.
 */
export function reprovisionedDetail(slug: string, answer: { owner?: string | null }): string {
  return answer.owner === null
    ? `${slug} · declared grants seated; owner, entitlements and identity links NOT re-sourced (the app keeps no owner of record)`
    : `${slug} · entitlements, identity links and the app's own provision hook re-delivered`;
}

export function availableActions(
  s: EffectiveStatus,
): ('suspend' | 'unsuspend' | 'archive' | 'unarchive' | 'reap')[] {
  switch (s) {
    case 'active':
      return ['suspend', 'archive'];
    case 'suspended':
      return ['unsuspend', 'archive'];
    // An archived scope can be restored (unarchive) OR reaped — the latter frees its DO
    // storage for good (§4.4), which is why it is the one destructive, unrestorable action.
    case 'archived':
      return ['unarchive', 'reap'];
    // Terminal: storage is gone, the row is a tombstone. Nothing to offer.
    case 'reaped':
      return [];
    // Provisioning is meant to be transient, but it stalls — a failed migration or a
    // dispatch gap can strand a scope here indefinitely (#49), and with nothing to offer
    // the console becomes a dead-end (#500). The server permits `provisioning → archived`
    // (host.ts archiveScope allows it) precisely so a stuck scope can be abandoned, then
    // reaped once archived; bulk Prune already relies on this edge. Offer it here too so a
    // single stranded scope has the same escape.
    case 'provisioning':
      return ['archive'];
    // `archiving` is genuinely mid-flight (it settles into `archived` on its own), and a
    // cascade-suspended scope's lever is the tenant, not the scope — its row is `active`,
    // so a per-scope action would either be an illegal transition or a wrong one. Both are
    // handled by an explanatory note in the detail view rather than a button.
    case 'archiving':
    case 'suspended-via-tenant':
      return [];
  }
}

/** What the scope page knows of the question it asked: nothing yet, no answer at all, or an answer. */
export type MigrationReading = ScopeMigrationStatus | 'loading' | 'unanswered';

/**
 * What the scope page says about migrations. A measured answer wins; without one, a count the
 * directory holds is shown (only a host that runs the app's modules records one), and '0' there is
 * no record, so it is never shown. `reading` is null for a scope that was not asked.
 */
export function migrationSummary(
  recorded: string,
  reading: MigrationReading | null,
): {
  row: { label: string; value: string } | null;
  missing: { moduleId: string; version: string }[];
  /** Why the row says unknown. */
  unknown: string | null;
} {
  const none = { missing: [], unknown: null };
  if (typeof reading === 'object' && reading?.known) {
    const version = reading.version ? ` · ${reading.version}` : '';
    return { row: { label: 'Migrations', value: `${reading.applied} of ${reading.total} applied${version}` }, missing: reading.missing, unknown: null };
  }
  if (recorded !== '0') return { ...none, row: { label: 'Schema', value: recorded } };
  if (reading === null) return { ...none, row: null };
  if (reading === 'loading') return { ...none, row: { label: 'Migrations', value: 'Asking the app…' } };
  return {
    missing: [],
    row: { label: 'Migrations', value: 'Unknown' },
    unknown: reading === 'unanswered' ? 'the control plane did not answer' : SCOPE_MIGRATION_UNKNOWN_REASONS[reading.reason],
  };
}

/** What a person accepts to make a suspended or archived app active all the same, in one dialog: every ask of the refusal. */
export function goOnWords(asks: readonly HeldScopeAcknowledgement[]): { says: string; confirm: string } {
  const [unchecked, uncopied] = [asks.includes('unverified'), asks.includes('withoutCopy')];
  return unchecked && uncopied
    ? { says: 'We could not check that the data is there, and no copy could be taken.', confirm: 'Go on unchecked and without a copy' }
    : unchecked
      ? { says: 'We could not check that the data is there.', confirm: 'Go on unchecked' }
      : { says: 'No copy could be taken.', confirm: 'Go on without a copy' };
}

/** K-79: what was copied before a suspended or archived app migrates, for the toast that says it is active again. */
export const copyWords = (copy: HeldScopeCopy | undefined): string =>
  copy === undefined || copy === 'not_needed' ? ''
  : typeof copy === 'string' ? ' · migrates without a copy'
  : ` · copied first, kept until ${copy.expiresAt.slice(0, 10)}`;
