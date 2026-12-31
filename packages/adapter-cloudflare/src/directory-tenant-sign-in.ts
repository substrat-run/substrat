/**
 * K-67 / #4134: the hold on one sign-in delivery per scope (`scope_sign_in_holds`) and the record of a
 * detached delivery in flight (`scope_sign_in_detached`), judged over whichever store holds the scope's
 * row: the directory's for a tenant whose scopes are written there, the tenant's own object for one cut
 * over (K-68 step 3e). The holds sit beside the row they record on, in the same transaction, and are
 * never mirrored (`directory-mirror.ts`): neither side ever reads the other's.
 *
 * **A flip moves them, and leaves the old side's behind.** A delivery that took its hold before the flip
 * records after it on the side that does not know its token, and records null, as a lapsed hold does.
 * What the new side cannot see is a live hold, or a detached delivery, on the old one: so for
 * `SIGN_IN_HOLD_MS + SIGN_IN_TAINT_MS` after the tenant's last flip (`flipUntil`, from the flag's
 * `changed_at`) every hold is taken tainted and every version counts as one a detached delivery may still
 * land in. That is the window the old side's own rows would have kept: a hold taken just before the flip
 * lives `SIGN_IN_HOLD_MS`, and left unreleased taints `SIGN_IN_TAINT_MS` after.
 *
 * Every function takes the time it judges at (`now`, ms), so one unit judges at one instant.
 */
import { moveMarkOf, ulid } from '@substrat-run/kernel';
import type { ScopeSignIn } from './directory-tenant-scopes.js';

/**
 * K-67: how long one sign-in delivery holds its scope (`beginScopeSignIn`). Longer than a delivery
 * with its retries takes; a hold past it is taken by the next delivery, which records null.
 */
export const SIGN_IN_HOLD_MS = 60_000;
/**
 * K-67: how long after a hold was left unreleased (`SIGN_IN_HOLD_MS` passed, or the delivery
 * abandoned) every delivery records null: that delivery may still land at the instance. The sign-in
 * delivery's own deadline (45 s) bounds the request; this bounds an instance that applies it late.
 */
export const SIGN_IN_TAINT_MS = 10 * 60_000;
/**
 * #4134: the mark of a detached hold, the one `beginScopeSignIn` answers a delivery into a version the
 * scope does not serve. It holds nobody back; its row (`scope_sign_in_detached`) only makes that version,
 * once served, record null while the delivery may still land in it, and a move onto that version clears
 * the sign-in recorded (`moveScopeRow`), so the router trusts none whether or not a later delivery records.
 */
export const DETACHED_SIGN_IN_HOLD = 'detached:';

/**
 * The delivery lock of one scope: marks in `scope_sign_in_detached` that name no version, so no sign-in's
 * judgement ever meets one. A settings delivery under way (`markSettingsIn`: any delivery the control plane
 * makes to an instance, or a change to its people, whether or not it carries a sign-in) shares the scope with
 * every other; a move of the scope to another script (`markMoveIn`) shares it with nobody. Each is judged and
 * written in one unit of the store that holds the scope's row, at that store's own time.
 */
export const SETTINGS_MARK = 'settings:';
/** What every move's mark starts with. */
const MOVE_MARK = moveMarkOf('');
/**
 * How long a mark stands when it is not released: past the longest call made under one (`AUDITED_CALL_DEADLINE_MS`,
 * 60 s). A delivery without an answer is never released and stands this long, since it may still land. One that
 * lands later still is caught only when the copy left behind is compared with what was read from it, right before
 * it is removed (`keepOrWipeSource` in control-plane-api): the marks do not make that comparison superfluous.
 */
export const SCOPE_MARK_MS = 90_000;

/** A settings mark, with the version and the script the scope was bound to as it was given; or why none was. */
export type SettingsMarked = { mark: string; versionId: string | null; servingRef: string | null } | { refused: 'moving' | 'not_found' };
/** A move's mark, or why none was given: a delivery or another move is under way, or no such scope. */
export type MoveMarked = { mark: string } | { refused: 'delivering' | 'moving' | 'not_found' };

/** K-67: a sign-in delivery's hold, or why none was taken. */
export type SignInBegun = { hold: string } | { refused: 'busy' | 'not_found' | 'recorded' };

/** K-67: what a scope records, and (#4134) the version it is bound to. */
export type RecordedSignIn = { signIn: ScopeSignIn | null; versionId: string | null };

/** The end of the window after the tenant's last flip, dated by its flag's `changed_at`; null for a tenant never flipped. */
export const signInFlipUntil = (changedAt: string | null | undefined): string | null =>
  changedAt ? new Date(Date.parse(changedAt) + SIGN_IN_HOLD_MS + SIGN_IN_TAINT_MS).toISOString() : null;

const iso = (ms: number): string => new Date(ms).toISOString();
const inWindow = (flipUntil: string | null, now: number): boolean => flipUntil !== null && flipUntil > iso(now);

/**
 * #4134: a detached hold whose version the scope now serves is recorded as a delivery without a hold
 * of null: the scope was rebound to it during the delivery, so what the instance applied last is not known.
 */
export function undetached(hold: string | undefined, signIn: ScopeSignIn | null): { hold: string | undefined; signIn: ScopeSignIn | null } {
  return hold?.startsWith(DETACHED_SIGN_IN_HOLD) ? { hold: undefined, signIn: null } : { hold, signIn };
}

/** K-67: two recorded sign-ins (or none) are the same. */
export function sameSignIn(a: ScopeSignIn | null, b: ScopeSignIn | null): boolean {
  return a?.issuer === b?.issuer && a?.clientId === b?.clientId;
}

/**
 * #4134: whether a detached delivery into `versionId` may still land there: a row of this store's, or
 * the window after a flip, in which the other side's rows are not seen. Never for a null version: every
 * detached delivery names the version it goes into, so there is none on either side to miss.
 */
export function detachedInFlightIn(sql: SqlStorage, scopeId: string, versionId: string | null, now: number, flipUntil: string | null): boolean {
  if (versionId === null) return false;
  if (inWindow(flipUntil, now)) return true;
  return sql.exec('SELECT 1 FROM scope_sign_in_detached WHERE scope_id = ? AND version_id = ? AND taint_until > ? LIMIT 1',
    scopeId, versionId, iso(now)).toArray().length > 0;
}

/**
 * #4134: a detached hold for a delivery into `versionId`, which the scope does not serve: held back by
 * nothing and holding nothing back, but recorded, so that version, once served, records null while this
 * delivery may still land in it. Rows past their window go as a new one is written.
 */
export function detachedSignInOfIn(sql: SqlStorage, tenantId: string, scopeId: string, versionId: string, now: number): string {
  const token = `${DETACHED_SIGN_IN_HOLD}${ulid()}`;
  sql.exec('DELETE FROM scope_sign_in_detached WHERE scope_id = ? AND taint_until <= ?', scopeId, iso(now));
  sql.exec(
    'INSERT INTO scope_sign_in_detached (token, scope_id, tenant_id, version_id, taint_until) VALUES (?, ?, ?, ?, ?)',
    token, scopeId, tenantId, versionId, iso(now + SIGN_IN_HOLD_MS + SIGN_IN_TAINT_MS),
  );
  return token;
}

/**
 * #4134: a delivery into `versionId`'s own deployment, recorded for a scope bound to another version:
 * true, having written nothing and released only its own hold (a detached one has none to release).
 * Undefined when the record is to be judged as before: no version named, the scope's own version, or
 * no such scope.
 */
export function signInElsewhereIn(
  sql: SqlStorage,
  served: RecordedSignIn | undefined,
  hold: string | undefined,
  versionId: string | undefined,
  now: number,
): true | undefined {
  // A detached delivery that records has finished delivering, so it can no longer land late: its row goes.
  if (hold?.startsWith(DETACHED_SIGN_IN_HOLD)) sql.exec('DELETE FROM scope_sign_in_detached WHERE token = ?', hold);
  if (versionId === undefined || served === undefined || served.versionId === versionId) return undefined;
  if (hold !== undefined && !hold.startsWith(DETACHED_SIGN_IN_HOLD)) {
    sql.exec('DELETE FROM scope_sign_in_holds WHERE token = ? AND (taint_until IS NULL OR taint_until <= ?)', hold, iso(now));
    sql.exec("UPDATE scope_sign_in_holds SET token = '', until = ? WHERE token = ?", iso(now), hold);
  }
  return true;
}

/** K-67: a delivery made without a hold may have replaced what any held one delivered: every hold of the scope is tainted. */
export function taintSignInHoldsIn(sql: SqlStorage, tenantId: string, scopeId: string): void {
  sql.exec('UPDATE scope_sign_in_holds SET tainted = 1 WHERE scope_id = ? AND tenant_id = ?', scopeId, tenantId);
}

/**
 * K-67: what a delivery under `hold` records (`signIn`, or null when the hold is not live and
 * untainted), and the hold's settlement: released, or every hold tainted for a delivery made without one.
 */
export function signInRecordOfIn(
  sql: SqlStorage,
  tenantId: string,
  scopeId: string,
  signIn: ScopeSignIn | null,
  hold: string | undefined,
  servedVersion: string | null,
  now: number,
  flipUntil: string | null,
): { next: ScopeSignIn | null; settle: () => void } {
  const at = iso(now);
  const held = hold === undefined ? undefined : sql.exec('SELECT token, until, tainted FROM scope_sign_in_holds WHERE scope_id = ? AND tenant_id = ?', scopeId, tenantId)
    .toArray()[0] as { token: string; until: string; tainted: number } | undefined;
  // #4134: a detached delivery into the served version that may still land there makes it unknown which came last.
  const next = (hold === undefined || (held?.token === hold && held.until > at && held.tainted === 0)) && !detachedInFlightIn(sql, scopeId, servedVersion, now, flipUntil)
    ? signIn
    : null;
  const settle = () => {
    if (hold === undefined) {
      taintSignInHoldsIn(sql, tenantId, scopeId);
      return;
    }
    // Released past its time: the window opens, as a takeover would have opened it.
    sql.exec(
      `UPDATE scope_sign_in_holds SET token = '', until = ?, tainted = 1, taint_until = MAX(COALESCE(taint_until, ''), ?)
        WHERE scope_id = ? AND token = ? AND until <= ?`,
      at, iso(now + SIGN_IN_TAINT_MS), scopeId, hold, at,
    );
    // Released. Inside a taint window the row stays, released (`token` empty) and lapsed, so the
    // deliveries after it record null until the window ends; otherwise it goes.
    sql.exec("UPDATE scope_sign_in_holds SET token = '', until = ? WHERE scope_id = ? AND token = ? AND taint_until > ?", at, scopeId, hold, at);
    sql.exec('DELETE FROM scope_sign_in_holds WHERE scope_id = ? AND token = ?', scopeId, hold);
  };
  return { next, settle };
}

/**
 * K-67: a new hold on the scope's sign-in, and its write; `busy` while another delivery's hold is live.
 * #4134: taken tainted while a detached delivery into `servedVersion` may still land there; and taken
 * tainted inside the window after a flip, when a live hold on the other side is not seen.
 */
export function signInHoldOfIn(
  sql: SqlStorage,
  tenantId: string,
  scopeId: string,
  servedVersion: string | null,
  now: number,
  flipUntil: string | null,
): { refused: 'busy' } | { hold: string; take: () => void } {
  const at = iso(now);
  const row = sql.exec('SELECT token, until, taint_until FROM scope_sign_in_holds WHERE scope_id = ?', scopeId)
    .toArray()[0] as { token: string; until: string; taint_until: string | null } | undefined;
  if (row && row.token !== '' && row.until > at) return { refused: 'busy' };
  const opened = row && row.token !== '' ? iso(now + SIGN_IN_TAINT_MS) : null;
  const taintUntil = [opened, row?.taint_until ?? null].filter((t): t is string => t !== null).sort().at(-1) ?? null;
  const tainted = (taintUntil !== null && taintUntil > at) || inWindow(flipUntil, now) || detachedInFlightIn(sql, scopeId, servedVersion, now, null);
  const hold = ulid();
  const take = () => void sql.exec(
    `INSERT INTO scope_sign_in_holds (scope_id, tenant_id, token, until, tainted, taint_until) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (scope_id) DO UPDATE SET tenant_id = excluded.tenant_id, token = excluded.token,
         until = excluded.until, tainted = excluded.tainted, taint_until = excluded.taint_until`,
    scopeId, tenantId, hold, iso(now + SIGN_IN_HOLD_MS), tainted ? 1 : 0, taintUntil,
  );
  return { hold, take };
}

/**
 * K-67: a delivery under `hold` failed. The hold lapses now and its row stays, so the next delivery may
 * start at once and, since this one may still land at the instance, opens a taint window. A token this
 * store does not hold (one taken on the other side of a flip) changes nothing: the flip's window covers it.
 */
export function abandonSignInIn(sql: SqlStorage, tenantId: string, scopeId: string, hold: string, now: number): void {
  sql.exec('UPDATE scope_sign_in_holds SET until = ? WHERE scope_id = ? AND tenant_id = ? AND token = ?', iso(0), scopeId, tenantId, hold);
  // #4134: an abandoned detached delivery may still land in its version: its row stands for the window from now.
  sql.exec('UPDATE scope_sign_in_detached SET taint_until = MAX(taint_until, ?) WHERE token = ? AND scope_id = ? AND tenant_id = ?',
    iso(now + SIGN_IN_TAINT_MS), hold, scopeId, tenantId);
}

/** A scope reaped or removed: its holds go with it, in whichever store holds its row. */
export function forgetSignInHoldsIn(sql: SqlStorage, scopeId: string): void {
  sql.exec('DELETE FROM scope_sign_in_holds WHERE scope_id = ?', scopeId);
  sql.exec('DELETE FROM scope_sign_in_detached WHERE scope_id = ?', scopeId);
}

/** What the scope is bound to, and the marks live on it; undefined for a scope the tenant does not hold, or one reaped. */
function markedScopeIn(sql: SqlStorage, tenantId: string, scopeId: string, now: number) {
  const row = sql.exec("SELECT vertical_version_id, serving_ref FROM scopes WHERE scope_id = ? AND tenant_id = ? AND status <> 'reaped'", scopeId, tenantId)
    .toArray()[0] as { vertical_version_id: string | null; serving_ref: string | null } | undefined;
  if (row === undefined) return undefined;
  const live = (sql.exec("SELECT token FROM scope_sign_in_detached WHERE scope_id = ? AND version_id = '' AND taint_until > ?", scopeId, iso(now))
    .toArray() as { token: string }[]).map((r) => r.token);
  return { row, moves: live.filter((token) => token.startsWith(MOVE_MARK)), delivering: live.some((token) => token.startsWith(SETTINGS_MARK)) };
}

/** Write `mark`, or give the one standing its full time again, and drop the scope's marks past theirs. */
function writeMarkIn(sql: SqlStorage, tenantId: string, scopeId: string, mark: string, now: number): string {
  sql.exec("DELETE FROM scope_sign_in_detached WHERE scope_id = ? AND version_id = '' AND taint_until <= ?", scopeId, iso(now));
  sql.exec(`INSERT INTO scope_sign_in_detached (token, scope_id, tenant_id, version_id, taint_until) VALUES (?, ?, ?, '', ?) ON CONFLICT (token) 
     DO UPDATE SET scope_id = excluded.scope_id, tenant_id = excluded.tenant_id, taint_until = excluded.taint_until`,
    mark, scopeId, tenantId, iso(now + SCOPE_MARK_MS));
  return mark;
}

/** Mark a settings delivery to the scope as under way: any number at once, none while the scope is being moved. */
export function markSettingsIn(sql: SqlStorage, tenantId: string, scopeId: string, now: number): SettingsMarked {
  const found = markedScopeIn(sql, tenantId, scopeId, now);
  if (found === undefined) return { refused: 'not_found' };
  if (found.moves.length > 0) return { refused: 'moving' };
  return { mark: writeMarkIn(sql, tenantId, scopeId, `${SETTINGS_MARK}${ulid()}`, now), versionId: found.row.vertical_version_id, servingRef: found.row.serving_ref };
}

/**
 * Mark the scope as being moved: refused while a delivery or another move is under way. `flippedAt` is the
 * tenant's last flip of its directory cut-over: for as long as a mark stands after it, a delivery marked on
 * the side it left may still be under way, so none is given. The mark is named after the move (`moveMarkOf`):
 * the move that holds it is given it again, so an answer that was lost leaves no mark its own move is refused for.
 */
export function markMoveIn(sql: SqlStorage, tenantId: string, scopeId: string, moveId: string, now: number, flippedAt: string | null): MoveMarked {
  const found = markedScopeIn(sql, tenantId, scopeId, now);
  if (found === undefined) return { refused: 'not_found' };
  if (found.moves.some((token) => token !== moveMarkOf(moveId))) return { refused: 'moving' };
  if (found.delivering || (flippedAt !== null && Date.parse(flippedAt) + SCOPE_MARK_MS > now)) return { refused: 'delivering' };
  return { mark: writeMarkIn(sql, tenantId, scopeId, moveMarkOf(moveId), now) };
}

/** Whether the bind of `moveId` may be written, where it says it is marked: its mark is this scope's, and stands at `now`. */
export function moveMarkStandsIn(sql: SqlStorage, tenantId: string, scopeId: string, moveId: string, now: number): boolean {
  return sql.exec(
    "SELECT 1 FROM scope_sign_in_detached WHERE token = ? AND scope_id = ? AND tenant_id = ? AND version_id = '' AND taint_until > ?",
    moveMarkOf(moveId), scopeId, tenantId, iso(now)).toArray().length > 0;
}

/** What `mark` stood for is over. A token that is no mark, or one this store does not hold, changes nothing. */
export function releaseMarkIn(sql: SqlStorage, tenantId: string, scopeId: string, mark: string): void {
  sql.exec("DELETE FROM scope_sign_in_detached WHERE token = ? AND scope_id = ? AND tenant_id = ? AND version_id = ''", mark, scopeId, tenantId);
}
