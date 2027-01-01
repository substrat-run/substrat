import { RESERVED_LABEL_SEPARATOR } from '@substrat-run/contracts';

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
