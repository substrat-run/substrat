import { KEPT_ADDRESSES_ENTITLEMENT, RESERVED_LABEL_SEPARATOR } from '@substrat-run/contracts';
import type { SwitchSql } from './system-switch.js';

/**
 * A platform address an archived app keeps.
 *
 * Archiving an app must not give its platform name to whoever asks next, so the binding's row
 * stays: a `hostnames` row on an archived or reaped scope IS the hold. It routes nowhere (the
 * router asks for an active scope), only the same team can bind the name again, and unarchiving
 * serves it as before.
 *
 * Held means all of:
 *  - the binding is `active`, so it did serve the app;
 *  - no custom-hostname object stands behind it, so it is a name in the platform's own zone;
 *  - its first label carries no `--`, so it is not a preview's or a snapshot's;
 *  - its scope is being archived, archived or reaped, and is not a fork.
 *
 * `heldHostnameSql` and `hostnameIsHeld` are the two spellings of that one rule.
 */

/** How long a reaped team's archived addresses stay kept, counted from the archive. */
export const HOLD_AFTER_TEAM_REAPED_MONTHS = 12;

/**
 * What an unbind did: `removed` the binding, `kept` a held one, or found nothing it was asked to
 * remove (`absent`: unknown, another holder, or a release of a name that is not held).
 */
export type HostnameUnbindOutcome = 'removed' | 'kept' | 'absent';

const DEAD: readonly string[] = ['archiving', 'archived', 'reaped'];

/** SQL that is true of a held row of `hostnames`, named `row`. It reads `scopes` in the same database. */
export function heldHostnameSql(row: string): string {
  return (
    `(${row}.status = 'active' AND ${row}.custom_hostname_id IS NULL`
    + ` AND instr(substr(${row}.hostname, 1, instr(${row}.hostname || '.', '.') - 1), '${RESERVED_LABEL_SEPARATOR}') = 0`
    + ` AND EXISTS (SELECT 1 FROM scopes held_scope WHERE held_scope.scope_id = ${row}.scope_id`
    + ` AND held_scope.tenant_id = ${row}.tenant_id AND held_scope.forked_from IS NULL`
    + ` AND held_scope.status IN (${DEAD.map((s) => `'${s}'`).join(', ')})))`
  );
}

/** Whether `row` is held, given the record of the scope it names (undefined when there is none). */
export function hostnameIsHeld(
  row: { hostname: string; status: string; custom_hostname_id?: string | null },
  holder: { status: string; forked_from?: string | null } | undefined,
): boolean {
  return (
    row.status === 'active'
    && !row.custom_hostname_id
    && !row.hostname.split('.')[0]!.includes(RESERVED_LABEL_SEPARATOR)
    && holder !== undefined
    && !holder.forked_from
    && DEAD.includes(holder.status)
  );
}

/**
 * Whether a held name may be taken by another team again: only once its team is reaped and
 * `HOLD_AFTER_TEAM_REAPED_MONTHS` have passed since the archive. With no archive date it stays held.
 */
export function hostnameHoldLapsed(tenantStatus: string | undefined, archivedAt: string | null | undefined, now: Date): boolean {
  if (tenantStatus !== 'reaped' || !archivedAt) return false;
  const until = new Date(archivedAt);
  until.setUTCMonth(until.getUTCMonth() + HOLD_AFTER_TEAM_REAPED_MONTHS);
  return now.getTime() >= until.getTime();
}

// -- how many one team keeps (#5796) ----------------------------------------

/** How many addresses one team keeps, unless staff raised it (`KEPT_ADDRESSES_ENTITLEMENT`'s quota). */
export const KEPT_ADDRESS_LIMIT = 20;

/** What a team keeps and may keep, and what archiving the named apps now would release. */
export interface KeptAddresses {
  kept: number;
  limit: number;
  /** Oldest first. Empty unless an app to archive was named. */
  releases: string[];
}

/** What an archive did beside the archive itself. */
export interface ArchiveScopeOutcome {
  /** The kept addresses released to stay within the team's limit, oldest first. */
  released: string[];
}

/** One held row, as a release needs it. */
export interface HeldHostnameRow {
  hostname: string;
  scope_id: string;
  status: string;
  vertical_slug: string | null;
}

/** The states `archiveScope` takes a scope from: what a child must be in to be archived with its parent. */
const ARCHIVABLE = "('provisioning', 'active', 'suspended')";

/**
 * One team's held rows, the longest archived first. CROSS JOIN holds the order: the team's scopes, then
 * each one's names by `hostnames_scope`, so no other team's row is read.
 */
function heldRowsOf(sql: SwitchSql, tenantId: string): HeldHostnameRow[] {
  return sql.all(
    `SELECT h.hostname, h.scope_id, h.status, h.vertical_slug
       FROM scopes s CROSS JOIN hostnames h INDEXED BY hostnames_scope ON h.scope_id = s.scope_id
      WHERE s.tenant_id = ? AND s.status IN (${DEAD.map((s) => `'${s}'`).join(', ')}) AND ${heldHostnameSql('h')}
      ORDER BY s.archived_at, h.hostname`,
    tenantId,
  ) as unknown as HeldHostnameRow[];
}

/** The team's limit at `now`. */
function keptAddressLimitOf(sql: SwitchSql, tenantId: string, now: string): number {
  const grant = sql.all(
    `SELECT quota FROM _substrat_entitlements
      WHERE tenant_id = ? AND entitlement_key = ? AND (expires_at IS NULL OR expires_at > ?)`,
    tenantId, KEPT_ADDRESSES_ENTITLEMENT, now,
  )[0] as { quota: number | null } | undefined;
  return Math.max(KEPT_ADDRESS_LIMIT, grant?.quota ?? 0);
}

/**
 * The rule: a team over its limit releases its oldest, never more than this archive added. A team already
 * over it is therefore never cut down to it, only held where it is: one in, one out.
 */
const oldestOver = <T>(older: readonly T[], added: number, limit: number): T[] =>
  older.slice(0, Math.max(0, Math.min(added, older.length + added - limit)));

/**
 * The held rows an archive releases, read in its own transaction AFTER it moved `archived` (the scopes this
 * call archived). Theirs are never among them, so undoing the archive finds every address it had. The
 * caller deletes each and records it.
 */
export function heldHostnamesToRelease(
  sql: SwitchSql, tenantId: string, archived: readonly string[], now: string,
): { rows: HeldHostnameRow[]; limit: number } {
  const limit = keptAddressLimitOf(sql, tenantId, now);
  const held = heldRowsOf(sql, tenantId);
  const older = held.filter((row) => !archived.includes(row.scope_id));
  return { rows: oldestOver(older, held.length - older.length, limit), limit };
}

/** The admin row's `after` for an address released because of the limit. */
export const keptLimitRelease = (limit: number, archivedScopeId: string) =>
  ({ freed: true, reason: 'kept-address-limit', limit, archivedScopeId });

/**
 * What `tenantId` keeps and what archiving each of `archiving` (and its children), one after the other in
 * that order, would release now. Several at once matter: each alone may fit where together they do not.
 */
export function keptAddressesIn(sql: SwitchSql, tenantId: string, archiving: readonly string[], now: string): KeptAddresses {
  const limit = keptAddressLimitOf(sql, tenantId, now);
  const held = heldRowsOf(sql, tenantId).map((row) => row.hostname);
  const kept = held.length;
  const releases: string[] = [];
  const seen = new Set<string>();
  for (const target of archiving) {
    const family = (sql.all(
      `SELECT scope_id, forked_from FROM scopes
        WHERE tenant_id = ? AND status IN ${ARCHIVABLE} AND (scope_id = ?
          OR (parent_scope_id = ? AND EXISTS (SELECT 1 FROM scopes p WHERE p.scope_id = ? AND p.tenant_id = ? AND p.status IN ${ARCHIVABLE})))`,
      tenantId, target, target, target, tenantId,
    ) as { scope_id: string; forked_from: string | null }[]).filter((scope) => !seen.has(scope.scope_id));
    const added: string[] = [];
    for (const scope of family) {
      seen.add(scope.scope_id);
      const names = sql.all('SELECT hostname, status, custom_hostname_id FROM hostnames WHERE scope_id = ? ORDER BY hostname', scope.scope_id) as
        { hostname: string; status: string; custom_hostname_id: string | null }[];
      added.push(...names.filter((name) => hostnameIsHeld(name, { status: 'archived', forked_from: scope.forked_from })).map((name) => name.hostname));
    }
    const out = oldestOver(held, added.length, limit);
    releases.push(...out);
    held.splice(0, out.length);
    held.push(...added.sort());
  }
  return { kept, limit, releases };
}
