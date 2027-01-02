import { assertNoPluginInside, PLUGIN_DATA_FIRST } from './scope-plugins.js';
import { SubstratError, type PlatformActorId, type Scope, type ScopeId, type Tenant, type TenantId } from '@substrat-run/contracts';
import { assertReapLeavesNoneManaged } from './managed-tenants.js';
import type { HostAdmin } from './scope-host.js';
import { SIGN_IN_RECORDS_MOVE_ID } from './scope-copy-ledger.js';

/**
 * K-69 (no scheduled walk over tenants), #3650: when a reap is due, said once, for the pass and for
 * the object whose alarm runs it instead.
 *
 * The sweep's three reap phases (an expired preview or fork, a scope past its archive retention, a
 * tenant past its delete grace) decide what is due with the predicates below, and so does the owning
 * object's alarm (`defineTenantDueWorkDO` in adapter-cloudflare) at the moment it would reap. A reap is
 * irreversible, so the alarm never trusts the due time it was armed for: it reads the record again
 * and asks the same question the pass asks, against its own clock. An expiry renewed, a fork pinned,
 * a scope unarchived, a tenant un-deleted or a retention window unset since the alarm was armed is
 * then not due, and nothing is reaped. Each comparison is the pass's own, ISO instants compared as
 * text, so the two can never disagree about the same record at the same instant.
 */

/** Which reap a due row is for. */
export type OwnedReapKind = 'snapshot' | 'retention' | 'tenant';

/** One reap the pass hands to its owner instead of running it (`PlatformSweepOptions.ownedReaps`). */
export interface OwnedReap {
  kind: OwnedReapKind;
  tenantId: TenantId;
  /** The scope reaped; absent for a tenant's reap. */
  scopeId?: ScopeId;
  /** When it is due, ISO 8601: the instant the predicates below first answer true. */
  dueAt: string;
}

/**
 * The pass's hand-over. With it, the reap phases reap nothing: every reap due by `horizonMs` from now
 * is handed to `ensure`, which makes sure the owner's alarm is armed for it. Reaps due later are not
 * handed over yet, so an owner is armed at most a horizon ahead and a preview that expires in a month
 * costs its owner nothing until its last hour.
 */
export interface OwnedReapsOptions {
  /** Default {@link OWNED_REAP_HORIZON_MS}. */
  horizonMs?: number;
  /** A throw is the pass's error (`reap-owner`); nothing is reaped in its place. */
  ensure(due: readonly OwnedReap[]): Promise<void>;
}

/**
 * How far ahead the pass hands a reap to its owner: an hour, four passes, so the owner is armed
 * before the reap is due even when a pass or two fails.
 */
export const OWNED_REAP_HORIZON_MS = 60 * 60_000;

const DAY_MS = 86_400_000;

/** The scope's expiry if it is a reapable shape (a fork, or a source-less preview), else null. */
export function snapshotReapDueAt(s: Pick<Scope, 'forkedFrom' | 'kind' | 'expiresAt'>): string | null {
  return (s.forkedFrom !== null || s.kind === 'preview') && s.expiresAt !== null ? s.expiresAt : null;
}

/** The snapshot GC's predicate (§3/§9): a fork or preview whose expiry is at or before `now`. */
export function isSnapshotReapDue(s: Pick<Scope, 'forkedFrom' | 'kind' | 'expiresAt'>, now: string): boolean {
  const at = snapshotReapDueAt(s);
  return at !== null && at <= now;
}

/**
 * The largest retention window read, in days: 10 000 years. Far past any policy, and far inside what a `Date` holds
 * either way round (now ± days), so the date arithmetic of a window that was read can never throw.
 */
export const MAX_RETENTION_DAYS = 3_650_000;

const WHOLE_DECIMAL = /^\s*\d+\s*$/;

/**
 * A retention window (`TENANT_RETENTION_DAYS`, `SCOPE_BACKUP_RETENTION_DAYS`, ...) as a count of days, `0` included,
 * or undefined for none. Only whole decimal digits count: a window arms a deletion, so `0x1e`, `0b11`, `0o7`, `1e1`,
 * `+5`, `1.0`, a fraction, a negative, a blank and anything garbled are no window, as is one past
 * {@link MAX_RETENTION_DAYS}. (`Number()` would have read the first five as a number of days.)
 */
export function retentionWindowDays(raw: string | undefined): number | undefined {
  if (raw === undefined || !WHOLE_DECIMAL.test(raw)) return undefined;
  const days = Number(raw);
  return days <= MAX_RETENTION_DAYS ? days : undefined;
}

/**
 * The archive retention window (`SCOPE_RETENTION_DAYS`) as a count of days, or undefined for none: whatever
 * {@link retentionWindowDays} reads as none, and `0`. The retention sweep takes no backup, so a window of `0` would
 * erase a scope on the pass after it is archived, with nothing to restore and no time to unarchive it: it reads as
 * no window. The control plane's sweep and the directory that arms the reap both read the setting through this one
 * function, so they cannot part.
 */
export function scopeRetentionDays(raw: string | undefined): number | undefined {
  const days = retentionWindowDays(raw);
  return days !== undefined && days >= 1 ? days : undefined;
}

/** The archive retention's cutoff: a scope archived at or before it is due (control-plane.md §4.4). */
export function retentionCutoff(days: number, nowMs: number): string {
  return new Date(nowMs - days * DAY_MS).toISOString();
}

/**
 * When an archived scope's retention reap is due, or null: not archived, or archived before the
 * column shipped (no knowable age, so never reaped automatically), or no retention configured.
 */
export function retentionReapDueAt(s: Pick<Scope, 'status' | 'archivedAt'>, days: number | undefined): string | null {
  if (days === undefined || days < 0 || s.status !== 'archived' || s.archivedAt === null) return null;
  return new Date(Date.parse(s.archivedAt) + days * DAY_MS).toISOString();
}

/** The retention reap's predicate, the pass's own comparison. */
export function isRetentionReapDue(s: Pick<Scope, 'status' | 'archivedAt'>, days: number | undefined, nowMs: number): boolean {
  if (days === undefined || days < 0 || s.status !== 'archived' || s.archivedAt === null) return false;
  return s.archivedAt <= retentionCutoff(days, nowMs);
}

/** When a deleting tenant's reap is due (control-plane.md §4.8), or null. */
export function tenantReapDueAt(t: Pick<Tenant, 'status' | 'deletingAt'>, days: number | undefined): string | null {
  if (days === undefined || days < 0 || t.status !== 'deleting' || t.deletingAt === null) return null;
  return new Date(Date.parse(t.deletingAt) + days * DAY_MS).toISOString();
}

/** The tenant reap's predicate, the pass's own comparison. */
export function isTenantReapDue(t: Pick<Tenant, 'status' | 'deletingAt'>, days: number | undefined, nowMs: number): boolean {
  if (days === undefined || days < 0 || t.status !== 'deleting' || t.deletingAt === null) return false;
  return t.deletingAt <= retentionCutoff(days, nowMs);
}

/**
 * How many of a team's live connections one tenant reap revokes in its unit. Each is revoked through
 * the ordinary revoke's own statements, so a team with more is revoked over several calls: a call that
 * leaves some live commits the ones it revoked, with its audit row naming them, and is refused, and the
 * next reap continues where it stopped. A Durable Object's single transaction stays bounded however many
 * connections a team holds.
 */
export const REAP_CONNECTIONS_PER_UNIT = 500;

/** The refusal a reap that left live connections answers, so a caller knows to reap again. */
export const reapConnectionsLeftRefusal = (tenantId: string, revoked: number): string =>
  `tenant ${tenantId}: ${revoked} connection(s) revoked and more remain: reap it again`;

/** The tenant's `eligible` entries one look takes. A full page is not a proof of none, so it refuses too. */
const RECORDS_LEFT_PAGE = 1000;

/**
 * The team waits, its scopes already reaped, on a script that still holds sign-in records. Its own class so the
 * caller that retries can hold back instead of asking at its failure back-off.
 */
export class SignInRecordsLeft extends SubstratError {
  constructor(message: string) {
    super('precondition_failed', message);
  }
}

/**
 * A tenant does not end while a script still holds sign-in records of one of its removed scopes
 * (`SIGN_IN_RECORDS_MOVE_ID`): throws `SignInRecordsLeft`, naming the scripts, so it stays `deleting` and its
 * reap is tried again. Asked once every scope is reaped, before the tenant is.
 */
export async function assertNoSignInRecordsLeft(admin: HostAdmin, actor: PlatformActorId, tenantId: TenantId): Promise<void> {
  const eligible = await admin.listScopeScriptCopies(actor, { tenantId, state: 'eligible', limit: RECORDS_LEFT_PAGE });
  const scripts = [...new Set(eligible.filter((c) => c.moveId === SIGN_IN_RECORDS_MOVE_ID).map((c) => c.scriptRef))].sort();
  if (scripts.length === 0 && eligible.length < RECORDS_LEFT_PAGE) return;
  throw new SignInRecordsLeft(
    `tenant ${tenantId} was NOT reaped: sign-in records of its removed apps are still in ${scripts.map((r) => `'${r}'`).join(', ')}. ` +
      'Each script is asked again until it hands them over, which one uploaded before the platform could read them does once it is ' +
      'uploaded again; removing the script removes them. Reap the tenant again after that',
  );
}

/**
 * The tenant reap's default (§4.8): every one of the tenant's scopes through `reapOneScope`
 * (archived first where it is not, since a scope reap accepts only `archived`), then the tenant's
 * directory rows. A scope already `reaped` is skipped, so a reap that stopped part-way resumes.
 *
 * STRICT: `reapTenant` clears the tenant's directory, so a scope this loop stepped over would never
 * have its storage reaped and would lose the rows that find it. A row that does not parse fails the
 * reap instead, and the tenant waits for the row to be fixed.
 *
 * A tenant that still manages one that is not deleted is refused before the first scope is touched.
 */
export async function reapTenantThroughScopes(
  admin: HostAdmin,
  actor: PlatformActorId,
  tenantId: TenantId,
  reapOneScope: (tenantId: TenantId, scopeId: ScopeId) => Promise<void>,
  opts?: { deletingBy?: string },
): Promise<void> {
  await assertReapLeavesNoneManaged(admin, actor, tenantId);
  const scopes = await admin.listScopes(actor, { tenantId });
  // D-84: judged over all of them, so a tenant is never half gone while staff look at one app's plugin.
  await assertNoPluginInside(admin, actor, scopes, PLUGIN_DATA_FIRST);
  for (const listed of scopes) {
    if (listed.status === 'reaped') continue;
    // In the alarm, a parent's reap can finish a child that was still live in this listing.
    const current = opts?.deletingBy === undefined ? listed : await admin.getScopeRecord(actor, tenantId, listed.id);
    if (!current || current.status === 'reaped') continue;
    if (current.status !== 'archived') await admin.archiveScope(actor, tenantId, current.id);
    await reapOneScope(tenantId, current.id);
  }
  await assertNoSignInRecordsLeft(admin, actor, tenantId);
  await admin.reapTenant(actor, tenantId, opts);
}
