/**
 * K-69 (#3540): what the intent drain's net (`INTENT_DRAIN_NET`) costs in a day, counted and limited, and whether the
 * index can be trusted to list every scope with an intent pending.
 *
 * Two counts per UTC day, kept in the evidence table under a source of their own ({@link SCOPE_DUE_DAY_SOURCE}), each
 * with its own limit:
 *
 * - `calls`: the scopes the pass asks for their intents on the net's account (the overdue rows, and the daily canary),
 *   and the calls it makes to scopes' drain objects to bring the index's rows up to date, which only the net makes.
 *   Reserved before they are made, and the asks corrected to what was made at the pass's end, so a pass that is killed
 *   leaves the count too high, never too low. A reservation is let through while the day's count is under the limit,
 *   whatever its size, so a day ends at most ONE pass's reservation over it, overlapping passes included: it is added
 *   in the turn that judged the limit, so the next one already sees it.
 * - `indexWrites`: the notes and clears that changed a scope's row, counted in the transaction that changed it. Never
 *   over its limit.
 *
 * While a limit holds, every pass walks every scope and the net's own counts stand still, though such a day costs what a
 * day without the net costs. `limitWalks` counts those passes, whichever limit it was.
 *
 * At the writes limit a note is refused, and from the first refusal the index is INCOMPLETE: a scope may hold work no row
 * lists. That is one row of the same table, kept under a day that never comes ({@link INCOMPLETE_DAY}), so neither an
 * eviction nor the 90-day retention drops it, and a new day's budget does not lift it. Only a whole walk does, and only
 * one that had every scope noted: the walk claims the mark before it starts, a note refused meanwhile takes the claim
 * back, and the mark goes only for the claim that still holds it.
 */

/** The evidence source the day's counts are kept and read under. */
export const SCOPE_DUE_DAY_SOURCE = 'intent-drain-net-day';
/** The most calls the net makes into scopes in a UTC day, plus at most one pass's. */
export const SCOPE_DUE_CALLS_PER_DAY = 10_000;
/** The most notes and clears that change a scope's row in a UTC day. */
export const SCOPE_DUE_WRITES_PER_DAY = 10_000;

const CALLS = 'calls';
const WRITES = 'indexWrites';
const INCOMPLETE = 'incomplete';
const WALKED = 'limitWalks';
/** Later than any day, so the retention (`day < ?`) never takes the row, and no day's reading shows it. */
const INCOMPLETE_DAY = '9999-12-31';
/** The mark's value while no walk has claimed it. A claim is a time, so always above it. */
const UNCLAIMED = 1;

export interface ScopeDueDayLimits {
  /** Default {@link SCOPE_DUE_CALLS_PER_DAY}. */
  scopeDueCallsPerDay?: number;
  /** Default {@link SCOPE_DUE_WRITES_PER_DAY}. */
  scopeDueWritesPerDay?: number;
}

/** What a pass may do with the net. */
export interface ScopeDuePassAnswer {
  /**
   * `trusted`: the calls are reserved and the index lists every scope it was told of. `calls-limit`: the day's calls are
   * used, nothing was reserved. `incomplete`: a note was refused since the last whole walk, nothing was reserved.
   */
  state: 'trusted' | 'calls-limit' | 'incomplete';
  /** `incomplete` with writes left today: what this pass's whole walk hands back to `completeScopeDue`. */
  claim?: number;
}

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

function read(sql: SqlStorage, day: string, key: string): number {
  return sql.exec<{ value: number }>(
    `SELECT value FROM tenant_due_evidence WHERE day = ? AND source = ? AND key = ?`, day, SCOPE_DUE_DAY_SOURCE, key,
  ).toArray()[0]?.value ?? 0;
}

function add(sql: SqlStorage, day: string, key: string, value: number): void {
  sql.exec(
    `INSERT INTO tenant_due_evidence (day, source, key, value) VALUES (?, ?, ?, ?)
     ON CONFLICT (day, source, key) DO UPDATE SET value = value + excluded.value`,
    day, SCOPE_DUE_DAY_SOURCE, key, value,
  );
}

function mark(sql: SqlStorage, value: number): void {
  sql.exec(
    `INSERT INTO tenant_due_evidence (day, source, key, value) VALUES (?, ?, ?, ?)
     ON CONFLICT (day, source, key) DO UPDATE SET value = excluded.value`,
    INCOMPLETE_DAY, SCOPE_DUE_DAY_SOURCE, INCOMPLETE, value,
  );
}

export function scopeDueDayLimits(limits: ScopeDueDayLimits = {}): Required<ScopeDueDayLimits> {
  const { scopeDueCallsPerDay = SCOPE_DUE_CALLS_PER_DAY, scopeDueWritesPerDay = SCOPE_DUE_WRITES_PER_DAY } = limits;
  for (const limit of [scopeDueCallsPerDay, scopeDueWritesPerDay]) {
    if (!isCount(limit)) throw new Error(`not a daily limit: ${String(limit)}`);
  }
  return { scopeDueCallsPerDay, scopeDueWritesPerDay };
}

/** Whether the day has no write left. */
export function scopeDueWritesUsed(sql: SqlStorage, at: number, limit: number): boolean {
  return read(sql, dayOf(at), WRITES) >= limit;
}

/** One note or clear that changed a row. Called in its transaction. */
export function countScopeDueWrite(sql: SqlStorage, at: number): void {
  add(sql, dayOf(at), WRITES, 1);
}

/**
 * A note was refused: the index is incomplete, and a walk under way no longer vouches for it. Writes only on a change,
 * so the notes refused after the first cost a read each. The day's `incomplete` counts the changes, for staff.
 */
export function markScopeDueIncomplete(sql: SqlStorage, at: number): void {
  if (read(sql, INCOMPLETE_DAY, INCOMPLETE) === UNCLAIMED) return;
  mark(sql, UNCLAIMED);
  add(sql, dayOf(at), INCOMPLETE, 1);
}

/**
 * A pass begins: may it leave scopes to the net, making at most `calls` calls. `calls` 0 (a pass that walks anyway)
 * reserves nothing. `on`: a pass that would leave scopes, so that an answer other than `trusted` is counted as a walk.
 */
export function beginScopeDuePass(sql: SqlStorage, pass: { at: number; calls: number; on: boolean }, limits: Required<ScopeDueDayLimits>): ScopeDuePassAnswer {
  if (!isCount(pass?.at) || !isCount(pass.calls)) throw new Error(`not a scope due pass: ${JSON.stringify(pass)}`);
  const held = read(sql, INCOMPLETE_DAY, INCOMPLETE);
  if (held > 0) {
    if (pass.on) add(sql, dayOf(pass.at), WALKED, 1);
    // With no write left today the walk could note nothing: it is not asked to, and the mark stays.
    if (scopeDueWritesUsed(sql, Date.now(), limits.scopeDueWritesPerDay)) return { state: 'incomplete' };
    // Later than any claim before it, so two passes never hold the same one and the earlier one's is void.
    const claim = Math.max(held + 1, pass.at);
    mark(sql, claim);
    return { state: 'incomplete', claim };
  }
  if (pass.calls === 0 || reserveScopeDueCalls(sql, pass, limits)) return { state: 'trusted' };
  if (pass.on) add(sql, dayOf(pass.at), WALKED, 1);
  return { state: 'calls-limit' };
}

/** Count `calls` on the day of `at` before they are made. False, and nothing counted: the day's are used. */
export function reserveScopeDueCalls(sql: SqlStorage, pass: { at: number; calls: number }, limits: Required<ScopeDueDayLimits>): boolean {
  if (!isCount(pass?.at) || !isCount(pass.calls)) throw new Error(`not a scope due pass: ${JSON.stringify(pass)}`);
  const day = dayOf(pass.at);
  if (read(sql, day, CALLS) >= limits.scopeDueCallsPerDay) return false;
  add(sql, day, CALLS, pass.calls);
  return true;
}

/** The pass's end: its reservation becomes what it made, on the day it was reserved on (`at`, the same as at its begin). */
export function endScopeDuePass(sql: SqlStorage, pass: { at: number; reserved: number; made: number }): void {
  if (!isCount(pass?.at) || !isCount(pass.reserved) || !isCount(pass.made)) throw new Error(`not a scope due pass: ${JSON.stringify(pass)}`);
  if (pass.made === pass.reserved) return;
  sql.exec(
    `UPDATE tenant_due_evidence SET value = MAX(0, value + ?) WHERE day = ? AND source = ? AND key = ?`,
    pass.made - pass.reserved, dayOf(pass.at), SCOPE_DUE_DAY_SOURCE, CALLS,
  );
}

/** A whole walk had every scope noted: the index is complete again, unless a note was refused or another walk began since the claim. */
export function completeScopeDue(sql: SqlStorage, claim: number): boolean {
  if (!Number.isSafeInteger(claim) || claim <= UNCLAIMED) throw new Error(`not a scope due claim: ${String(claim)}`);
  return sql.exec(
    `DELETE FROM tenant_due_evidence WHERE day = ? AND source = ? AND key = ? AND value = ?`,
    INCOMPLETE_DAY, SCOPE_DUE_DAY_SOURCE, INCOMPLETE, claim,
  ).rowsWritten > 0;
}
