import type { HeldScopeCopy, ScopeId, TenantId } from '@substrat-run/contracts';
import type { ScopeCopyMoveConfirmation, ScopeScriptCopy } from './scope-host.js';

/**
 * The directory's copy ledger (#1722), in the one SQL grammar both adapters run: the pure
 * adapter's directory and the control-plane Durable Object build the same `scope_script_copies`
 * table (`lint:spine-ddl` holds them to it), so the statements that lease, confirm and claim
 * its entries live here rather than being spelled twice.
 *
 * A pending entry belongs to the move that recorded it until its lease runs out. Two things
 * read that lease, and they are what make crash recovery safe against a move that is merely
 * slow rather than dead:
 *
 * - The bind that routes the scope onto the move's destination (`COPY_MOVE_LIVE_PREDICATE`)
 *   lands only while every entry of the move is pending, unclaimed and inside its lease, and
 *   settles them in the same write (`COPY_MOVE_CONFIRM_SQL`).
 * - A sweep claims only an entry whose lease has run out (`COPY_EXPIRED_SQL` then
 *   `COPY_CLAIM_SQL`), which no bind can confirm any more.
 *
 * So exactly one of them acts on a move: the bind before the lease ends, or the sweep after.
 */

/** Appended to a conditional bind's `UPDATE scopes … WHERE`. Params: `copyMoveLiveParams`. */
export const COPY_MOVE_LIVE_PREDICATE = `
  AND EXISTS (SELECT 1 FROM scope_script_copies AS move
    WHERE move.tenant_id = scopes.tenant_id AND move.scope_id = scopes.scope_id AND move.move_id = ?)
  AND NOT EXISTS (SELECT 1 FROM scope_script_copies AS move
    WHERE move.tenant_id = scopes.tenant_id AND move.scope_id = scopes.scope_id AND move.move_id = ?
      AND (move.state <> 'pending' OR move.lease_owner IS NOT NULL
        OR move.lease_until IS NULL OR move.lease_until <= ?))`;

/** The mark of the move `moveId` on its scope (`HostAdmin.markScopeMove`): the id its ledger entries, its seal and its bind carry too. */
export const moveMarkOf = (moveId: string): string => `move:${moveId}`;

/** Past every lease: judged at this time, no entry is live. */
const NO_LEASE_REACHES = '9999-12-31T23:59:59.999Z';

/** `now` is what the leases are judged at. A confirmation past its own `notAfter` is judged where no lease reaches. */
export const copyMoveLiveParams = (confirm: ScopeCopyMoveConfirmation, now: string): string[] =>
  [confirm.moveId, confirm.moveId, confirm.notAfter !== undefined && now >= confirm.notAfter ? NO_LEASE_REACHES : now];

/**
 * Run in the bind's own transaction once its row update landed: the destination is now the
 * route, and the source becomes the state the confirmation names, with the marker its export
 * read. An adopt or rebind names `eligible`, so the sweep wipes the old copy under its fence
 * (the old copy is no backout; rollback is a snapshot taken first). A carry names `retained`
 * and promotes the source itself once it has ruled out an overtaken destination. A source on a
 * deployment that cannot fence a wipe stays `retained`. Params: `copyMoveConfirmParams`.
 */
export const COPY_MOVE_CONFIRM_SQL = `
  UPDATE scope_script_copies SET
    state = CASE role WHEN 'destination' THEN 'done' ELSE ? END,
    load_stamp = CASE role WHEN 'destination' THEN load_stamp ELSE ? END,
    revision = CASE role WHEN 'destination' THEN revision ELSE ? END,
    last_attempt_at = ?
  WHERE tenant_id = ? AND scope_id = ? AND move_id = ? AND state = 'pending'`;

export const copyMoveConfirmParams = (
  confirm: ScopeCopyMoveConfirmation, tenantId: string, scopeId: string, now: string,
): (string | null)[] => [
  confirm.source, confirm.sourceMarker?.loadStamp ?? null, confirm.sourceMarker?.revision ?? null,
  now, tenantId, scopeId, confirm.moveId,
];

/**
 * Renew a move's lease (#2450): every entry of the move at once, or none. Only while each is still
 * pending, unclaimed and inside its lease, which is exactly what a confirming bind requires
 * (`COPY_MOVE_LIVE_PREDICATE`), so a renewal never reaches an entry a sweep could have claimed: the
 * sweep claims an entry only once its lease has run out, and a lease renewed in time never does. A
 * lease only grows. For a copy that runs longer than one lease (a scope copied a page at a time in
 * the background), renewed at every step. Params: `copyMoveRenewParams`.
 */
export const COPY_MOVE_RENEW_SQL = `
  UPDATE scope_script_copies SET lease_until = MAX(lease_until, ?)
  WHERE tenant_id = ? AND scope_id = ? AND move_id = ? AND state = 'pending'
    AND NOT EXISTS (SELECT 1 FROM scope_script_copies AS move
      WHERE move.tenant_id = scope_script_copies.tenant_id AND move.scope_id = scope_script_copies.scope_id
        AND move.move_id = scope_script_copies.move_id
        AND (move.state <> 'pending' OR move.lease_owner IS NOT NULL
          OR move.lease_until IS NULL OR move.lease_until <= ?))`;

export const copyMoveRenewParams = (
  tenantId: string, scopeId: string, moveId: string, leaseUntil: string, now: string,
): string[] => [leaseUntil, tenantId, scopeId, moveId, now];

/**
 * The moves of a scope that may still land: pending, in their lease, and not claimed by a sweep. Params: tenantId,
 * scopeId, now. Read in the unit that records a move's first entry, for `otherMoveUntil`. One whose source is settled has
 * ended: no bind confirms it, and its target stays pending only until a load nobody answered can no longer land.
 */
export const COPY_OPEN_MOVES_SQL = `
  SELECT move_id, lease_until FROM scope_script_copies AS open
  WHERE tenant_id = ? AND scope_id = ? AND state = 'pending' AND lease_owner IS NULL AND lease_until > ?
    AND NOT EXISTS (SELECT 1 FROM scope_script_copies AS source
      WHERE source.tenant_id = open.tenant_id AND source.scope_id = open.scope_id AND source.move_id = open.move_id
        AND source.role = 'source' AND source.state <> 'pending')`;

/** When the last of `open` that is not one of the caller's `own` moves has ended at the latest, or null for none. */
export const otherMoveUntil = (
  open: readonly { move_id: string; lease_until: string }[], own: readonly string[],
): string | null => open.filter((m) => !own.includes(m.move_id)).reduce<string | null>(
  (last, m) => (last === null || m.lease_until > last ? m.lease_until : last), null);

/** A preview poll's deadline compare-and-set. The whole move must still be live at write time. */
export const PENDING_COPY_KEEP_ALIVE_SQL = `
  UPDATE scopes SET expires_at = ?
  WHERE tenant_id = ? AND scope_id = ? AND status = ? AND expires_at IS ?
    AND reap_claimed_at IS NULL
    ${COPY_MOVE_LIVE_PREDICATE}`;

export const pendingCopyKeepAliveParams = (expiresAt: string | null, tenantId: string, scopeId: string,
  status: string, expectedExpiresAt: string | null, moveId: string, now: string): (string | null)[] =>
  [expiresAt, tenantId, scopeId, status, expectedExpiresAt, moveId, moveId, now];

/** Pending entries whose lease ran out before `?` (or that never had one), oldest first, `LIMIT ?`. */
export const COPY_EXPIRED_SQL = `
  SELECT tenant_id, scope_id, script_ref, move_id FROM scope_script_copies
  WHERE state = 'pending' AND (lease_until IS NULL OR lease_until <= ?)
  ORDER BY lease_until, tenant_id, scope_id, script_ref, move_id LIMIT ?`;

/**
 * K-69 (#3650): `COPY_EXPIRED_SQL` for one tenant, for the tenant's own alarm, so a tenant's claim
 * never takes another tenant's entries. Params: now, tenantId, limit.
 */
export const COPY_EXPIRED_FOR_TENANT_SQL = `
  SELECT tenant_id, scope_id, script_ref, move_id FROM scope_script_copies
  WHERE state = 'pending' AND (lease_until IS NULL OR lease_until <= ?) AND tenant_id = ?
  ORDER BY lease_until, tenant_id, scope_id, script_ref, move_id LIMIT ?`;

/** Use the same lease selection in both adapters. A scope filter always carries its tenant. */
export function expiredScopeCopiesQuery(
  { now, tenantId, scopeId }: { now: string; tenantId?: string; scopeId?: string },
  limit: number,
): { sql: string; params: (string | number)[] } {
  if (scopeId !== undefined) {
    if (tenantId === undefined) throw new TypeError('a scope copy claim requires the tenant');
    return {
      sql: `SELECT tenant_id, scope_id, script_ref, move_id FROM scope_script_copies
        WHERE state = 'pending' AND (lease_until IS NULL OR lease_until <= ?) AND tenant_id = ? AND scope_id = ?
        ORDER BY lease_until, tenant_id, scope_id, script_ref, move_id LIMIT ?`,
      params: [now, tenantId, scopeId, limit],
    };
  }
  return tenantId === undefined
    ? { sql: COPY_EXPIRED_SQL, params: [now, limit] }
    : { sql: COPY_EXPIRED_FOR_TENANT_SQL, params: [now, tenantId, limit] };
}

/** Claim one expired entry, re-checked in the write. Params: owner, leaseUntil, the key, now. */
export const COPY_CLAIM_SQL = `
  UPDATE scope_script_copies SET lease_owner = ?, lease_until = ?
  WHERE tenant_id = ? AND scope_id = ? AND script_ref = ? AND move_id = ?
    AND state = 'pending' AND (lease_until IS NULL OR lease_until <= ?)`;

/** The move id every backfilled entry carries (#1722), which names it as one in a listing. */
export const BACKFILL_MOVE_ID = 'backfill:1722';

/**
 * Record a copy made before the ledger existed, as `retained` (#1722). Never pending, so no move's
 * confirmation and no lease sweep ever acts on it; never `eligible`, because a historic copy has
 * no recorded load stamp for a fenced wipe to compare. Refused under a reap claim, like any new
 * entry, and skipped when the ledger already names the script for this scope in any state: from
 * that entry on the ledger tracks that store, historic data in it included.
 * Params: `copyBackfillParams`.
 */
export const COPY_BACKFILL_SQL = `
  INSERT INTO scope_script_copies (tenant_id, scope_id, script_ref, move_id, state, last_attempt_at)
  SELECT tenant_id, scope_id, ?, ?, 'retained', strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM scopes
  WHERE tenant_id = ? AND scope_id = ? AND reap_claimed_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM scope_script_copies AS copy
      WHERE copy.tenant_id = scopes.tenant_id AND copy.scope_id = scopes.scope_id AND copy.script_ref = ?)`;

export const copyBackfillParams = (tenantId: string, scopeId: string, scriptRef: string): string[] =>
  [scriptRef, BACKFILL_MOVE_ID, tenantId, scopeId, scriptRef];

/** What a backfill insert did: wrote the entry, found the script already ledgered, or was refused. */
export type ScopeCopyBackfillResult = 'recorded' | 'ledgered' | 'reaping' | 'missing';

/**
 * Settle the scope's backfilled entries a tracked entry has taken over (#1722, review r1). The
 * backfill records a script only while no move names it; once a move's own entry for the same
 * script is `done`, that store was wiped under the move's fence or is the scope's route, so the
 * historic data the backfilled entry stood for is gone or reached. Leaving the entry `retained`
 * would send every later reap and erasure to a store that refuses writes behind its tombstone.
 * Run in the same transaction as every write that settles an entry `done`: a settle and a
 * confirming bind, on both adapters. Params: tenantId, scopeId.
 */
export const COPY_BACKFILL_SUPERSEDE_SQL = `
  UPDATE scope_script_copies SET state = 'done', last_attempt_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE tenant_id = ? AND scope_id = ? AND move_id = '${BACKFILL_MOVE_ID}' AND state <> 'done' AND state <> 'stranded'
    AND EXISTS (SELECT 1 FROM scope_script_copies AS tracked
      WHERE tracked.tenant_id = scope_script_copies.tenant_id AND tracked.scope_id = scope_script_copies.scope_id
        AND tracked.script_ref = scope_script_copies.script_ref AND tracked.move_id <> '${BACKFILL_MOVE_ID}'
        AND tracked.state = 'done')`;

/**
 * The scope row read in the backfill insert's own transaction: what explains an insert that wrote
 * nothing, and the erasure epoch a recorded entry was written under. An erasure claimed before the
 * insert moved the epoch past what it compared (its `shredSubject` row's `before`), so a subject
 * whose erasure's epoch is below this one never reached the recorded copy, whatever order their
 * audit rows landed in. Params: tenantId, scopeId.
 */
export const COPY_BACKFILL_SCOPE_SQL =
  'SELECT reap_claimed_at, COALESCE(erasure_epoch, 0) AS erasure_epoch FROM scopes WHERE tenant_id = ? AND scope_id = ?';

/**
 * What an erasure's `shredSubject` row records in `before` (#1722): the erasure epoch it ran under
 * and how it ran. `orchestrated` claimed the scope's copy inventory at that epoch and redacted every
 * copy in it; `direct` took no claim and redacted only the scope's own store, so it never reaches a
 * script copy whatever its epoch. The backfill orders erasures against the copies it records by it.
 * `copy`, for a suspended or archived scope: what was copied before the erasure, which migrates it.
 */
export interface ErasureEpochStamp { erasureEpoch: number; path: 'orchestrated' | 'direct'; copy?: HeldScopeCopy }

/**
 * What a subject erasure read before it erased anything, and requires to still hold when it
 * destroys the key (#1722, #2285). A bind, a promote, a rollback or a serving re-upload that
 * landed in between would run a version whose stores the erasure may not have reached (L19).
 */
export interface SubjectErasureFence {
  versionId: string | null;
  servingRef: string | null;
  epoch: number;
  copyCount: number;
  /**
   * The vertical's serving pointer as the erasure read it, for a scope with a serving pin: the
   * claim requires the vertical to hold exactly this pair, whether or not the scope was on it,
   * so a pointer that moves onto (or off) the scope's script is seen. `null` is no pointer.
   * Omitted, the pointer is not fenced: a scope with no pin does not run the pointer's version.
   */
  servingPointer?: { ref: string; versionId: string } | null;
  /**
   * With `servingPointer`, the version the earlier major served from the scope's own script ran as
   * the erasure read it (K-65, #3539), `null` (or omitted) for a script that is no earlier major's.
   * A release into an earlier major moves that major's entry of `earlier_majors` alone, never the
   * pointer, and its installs run the released version from that moment: the claim requires the
   * entry to still name this version, so such a release is seen as a promote of the newest is.
   */
  earlierMajorVersionId?: string | null;
  /** Not compared: recorded in the erasure's stamp (`ErasureEpochStamp.copy`). */
  copy?: HeldScopeCopy;
}

/**
 * The erasure claim (#1722, #2285): moves the erasure epoch, which every bind compares, only while
 * the scope still holds what the erasure read. Taken on both arms, the orchestrated finalize and the
 * direct shred, before the key goes. With a serving pin it fences both the newest major's pointer and
 * the earlier major's entry the scope's script is, if any (K-65). Params: `subjectErasureClaimParams`.
 */
export const SUBJECT_ERASURE_CLAIM_SQL = `
  UPDATE scopes SET erasure_epoch = COALESCE(erasure_epoch, 0) + 1
  WHERE tenant_id = ? AND scope_id = ? AND vertical_version_id IS ?
    AND serving_ref IS ? AND COALESCE(erasure_epoch, 0) = ?
    AND NOT EXISTS (SELECT 1 FROM scope_script_copies AS copy
      WHERE copy.tenant_id = scopes.tenant_id AND copy.scope_id = scopes.scope_id
        AND copy.state = 'pending')
    AND (SELECT COUNT(*) FROM scope_script_copies AS copy
      WHERE copy.tenant_id = scopes.tenant_id AND copy.scope_id = scopes.scope_id) = ?
    AND (? = 0 OR (EXISTS (SELECT 1 FROM verticals
      WHERE verticals.slug = scopes.vertical
        AND verticals.serving_ref IS ? AND verticals.serving_version_id IS ?)
      AND (SELECT json_extract(em.value, '$.versionId') FROM verticals, json_each(verticals.earlier_majors) AS em
        WHERE verticals.slug = scopes.vertical AND json_extract(em.value, '$.ref') = scopes.serving_ref) IS ?))`;

/** `SUBJECT_ERASURE_CLAIM_SQL`'s parameters, in order. */
export const subjectErasureClaimParams = (
  tenantId: string, scopeId: string, fence: SubjectErasureFence,
): (string | number | null)[] => [
  tenantId, scopeId, fence.versionId, fence.servingRef, fence.epoch, fence.copyCount,
  fence.servingPointer === undefined ? 0 : 1,
  fence.servingPointer?.ref ?? null, fence.servingPointer?.versionId ?? null,
  fence.earlierMajorVersionId ?? null,
];

/** `COPY_BACKFILL_SCOPE_SQL`'s row. */
export interface CopyBackfillScopeRow { reap_claimed_at: string | null; erasure_epoch: number }

/** Read the outcome of a backfill insert that wrote nothing, from `COPY_BACKFILL_SCOPE_SQL`'s row. */
export const copyBackfillRefusal = (scope: CopyBackfillScopeRow | undefined): ScopeCopyBackfillResult =>
  !scope ? 'missing' : scope.reap_claimed_at !== null ? 'reaping' : 'ledgered';

/**
 * The fence a copy move's restore carries into the destination's own store (#1722). The vertical
 * that holds the destination has no reach to the directory, so the move's lease travels with
 * the restore instead: the store refuses the load, inside the load's own transaction, once
 * `notAfter` has passed, and writes nothing.
 *
 * `notAfter` sits a margin inside the move's lease (`copyRestoreFence`), and everything that could
 * make a late restore wrong waits for that lease to end first. A sweep claims an entry only once
 * its lease has run out. A reap claims the scope, and an erasure finalizes, only while no entry
 * of any move is pending, so for an unconfirmed move only after that sweep. A restore that is
 * not refused therefore committed before any of them, and one that would land after any of them
 * is refused. The margin absorbs clock skew between the directory and the destination, and
 * `moveId` and `erasureEpoch` name the move and the erasure state it was issued under.
 */
export interface CopyRestoreFence {
  moveId: string;
  notAfter: string;
  erasureEpoch: number;
}

/** How far inside the lease a restore must commit: five minutes, or a quarter of a short lease. */
const copyRestoreFenceMarginMs = (leaseMs: number): number => Math.min(5 * 60_000, Math.floor(leaseMs / 4));

/** The fence for a move whose entries were recorded no earlier than `recordedAt` (epoch ms). */
export const copyRestoreFence = (
  moveId: string, recordedAt: number, leaseMs: number, erasureEpoch: number,
): CopyRestoreFence => ({
  moveId,
  notAfter: new Date(recordedAt + leaseMs - copyRestoreFenceMarginMs(leaseMs)).toISOString(),
  erasureEpoch,
});

/** Whether what carries `fence`, a restore or a wipe, may no longer land at `now` (epoch ms). */
export const copyRestoreFenceLapsed = (fence: Pick<CopyRestoreFence, 'notAfter'>, now: number): boolean => now > Date.parse(fence.notAfter);

/** The refusal a lapsed fence answers with, the same words on every host. */
export const COPY_RESTORE_FENCE_LAPSED = "the copy move's lease ran out before its restore; nothing was loaded (#1722)";

/**
 * #5537: a copy a reap could not wipe, because the script holding it predates the delete call. The scope is
 * gone from the directory, so nothing routes to it and nothing can reach it through a platform verb; the row
 * is kept, unlike a `done` one, so that what is left stays named. It is no live copy: it holds no script
 * the way a pending, eligible, retained or kept copy does, and no move, erasure or reap acts on it.
 */
export const STRANDED_COPY_STATE = 'stranded';

/**
 * Whether a ledger entry is a live copy: one a move, an erasure or a reap must still reach, and one that
 * keeps its script from being deleted. Neither a settled (`done`) entry nor a stranded one is.
 */
export function isLiveCopyState(state: string): boolean {
  return state !== 'done' && state !== STRANDED_COPY_STATE;
}

/**
 * The move id of a stranded entry written for a script no ledger entry named (#5537): the scope's route, or
 * the deployment a reap resolved by the scope's app. Like `BACKFILL_MOVE_ID`, it names such an entry in a listing.
 */
export const STRANDED_MOVE_ID = 'stranded:5537';

/**
 * The guard every settle carries (#1722, #5537): a `done` entry moves only to `done` again, and a `stranded`
 * one never moves, so nothing a settle does takes back what a reap recorded it could not wipe. Params: the
 * state settled to.
 */
export const COPY_SETTLE_GUARD_SQL = `(state <> 'done' OR ? = 'done') AND state <> 'stranded'`;

/**
 * A stranded entry for a script no ledger entry named, under `STRANDED_MOVE_ID` (#5537). Written when a
 * settle to `stranded` under that move id found no row; a row already there is left as it is.
 * Params: tenantId, scopeId, scriptRef, strandedClass.
 */
export const COPY_STRAND_INSERT_SQL = `
  INSERT INTO scope_script_copies (tenant_id, scope_id, script_ref, move_id, state, stranded_class, last_attempt_at)
  VALUES (?, ?, ?, '${STRANDED_MOVE_ID}', 'stranded', ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  ON CONFLICT (tenant_id, scope_id, script_ref, move_id) DO NOTHING`;

/**
 * The move id of an entry naming a script that may still hold a reaped scope's sign-in records (who signs in,
 * invites, the owner's seat): written `eligible` when that script could not be asked to clear them, so the copy
 * sweep asks again, and named in a listing by this id.
 */
export const SIGN_IN_RECORDS_MOVE_ID = 'sign-in-records';

/**
 * That entry, written under a reap claim, where no new entry is otherwise taken: when a settle to `eligible`
 * under `SIGN_IN_RECORDS_MOVE_ID` found no row. Params: tenantId, scopeId, scriptRef.
 */
export const COPY_SIGN_IN_RECORDS_INSERT_SQL = `
  INSERT INTO scope_script_copies (tenant_id, scope_id, script_ref, move_id, state, last_attempt_at)
  VALUES (?, ?, ?, '${SIGN_IN_RECORDS_MOVE_ID}', 'eligible', strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  ON CONFLICT (tenant_id, scope_id, script_ref, move_id) DO NOTHING`;

/** A ledger row as both adapters read it. */
export interface ScopeScriptCopyRow {
  tenant_id: string;
  scope_id: string;
  script_ref: string;
  move_id: string;
  state: string;
  load_stamp: string | null;
  revision: string | null;
  role: string | null;
  lease_until: string | null;
  stranded_class?: string | null;
}

/** The columns `ScopeScriptCopyRow` names, for a read that does not take `SELECT *`. */
export const SCOPE_SCRIPT_COPY_COLUMNS =
  'tenant_id, scope_id, script_ref, move_id, state, load_stamp, revision, role, lease_until, stranded_class';

export const scopeScriptCopyOf = (r: ScopeScriptCopyRow): ScopeScriptCopy => ({
  tenantId: r.tenant_id as TenantId,
  scopeId: r.scope_id as ScopeId,
  scriptRef: r.script_ref,
  moveId: r.move_id,
  state: r.state as ScopeScriptCopy['state'],
  loadStamp: r.load_stamp,
  revision: r.revision,
  role: r.role === 'source' || r.role === 'destination' ? r.role : null,
  leaseUntil: r.lease_until,
  ...(r.stranded_class ? { strandedClass: r.stranded_class } : {}),
});
