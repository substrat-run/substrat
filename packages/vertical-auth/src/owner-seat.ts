/**
 * The OWNER SEAT — how a provisioned scope gets its first human (#925).
 *
 * At provision the platform mints a principal for the installer and hands it to the
 * vertical as `owner`. It cannot hand over the login: the vertical authenticates at
 * whatever issuer the tenant bound, and the platform does not know what `sub` that
 * issuer will emit for this person. So the seat is minted EMPTY and bound later, by a
 * verified subject arriving to claim it. Three ways in, and the first two are what
 * closes the window this used to leave open:
 *
 *   1. **First sign-in, inside a window.** The install flow is "provision, then the
 *      installer opens the app and signs in" — seconds apart. That trust-on-first-use
 *      claim stays, but only for `FIRST_SIGN_IN_WINDOW_MS` after provision. Before, it
 *      was unbounded in time and audience: a CI-deployed instance whose issuer had open
 *      sign-up was a seat anyone could take, indefinitely, and nothing said so.
 *   2. **A claim link.** After the window (or instead of it), the platform asks the
 *      vertical for a short-lived claim link under the platform secret, and the
 *      dashboard hands the installer the link. Since #1686 the link is a `become`
 *      capability in the scope's own DO (expiry, one use, revocable, on the spine); this
 *      directory records which capability is the current link. Only hashes are stored;
 *      the secret rides one HTTP exchange and is never persisted anywhere.
 *   3. **Reconcile never re-opens.** A re-provision (the platform's reconciliation
 *      sweep, a retry) keeps whatever window the seat already has, and a seat already
 *      claimed is left claimed — before, `INSERT OR REPLACE` re-minted the pending seat
 *      on every re-provision, so a sweep could hand a claimed desk's ownership to the
 *      next stranger to sign in.
 *
 * A seat can also be RESERVED for one address (#3202, `recordAddressedOwnerSeat`): a manager that
 * provisions a tenant for the person who asked names the address that person's own sign-in
 * verified, and the seat opens no window at all. Only a sign-in whose issuer verified that same
 * address claims it (`claimOwnerByAddress`), and a claim link still works as it does for any seat.
 *
 * A CLOSED window is not a lost desk: `pending_owner` stays until a claim binds it, so
 * `needsSetup` keeps reporting the truth and a claim link always works. What a closed
 * window refuses is exactly the unbounded part — a stranger's plain sign-in.
 *
 * Plain functions over a minimal SQLite `exec` seam (the same shape as site-registry.ts)
 * so the rules are unit-tested against a real SQLite without standing up a Durable Object.
 * The IdentityDO's owner-seat methods delegate here.
 */

import type { z, ownerTransferAbandon, ownerTransferRecord } from '@substrat-run/contracts';
import { addressAdmits } from './address.js';
import type { RegistrySql } from './site-registry.js';

/** How long after provision a plain first sign-in still claims the seat. */
export const FIRST_SIGN_IN_WINDOW_MS = 15 * 60_000;
/** How long a minted claim link stays valid. */
export const OWNER_CLAIM_TTL_MS = 15 * 60_000;

/**
 * The tables. `identity` is the provider-agnostic directory (a verified `sub` → the
 * PrincipalId it maps to, per scope — K-22, the same login is a different principal in
 * each scope); it is also written by invites, which is why it lives here beside the seat
 * rather than in the DO alone: claiming IS writing it.
 */
export const OWNER_SEAT_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS identity (scope_id TEXT NOT NULL, sub TEXT NOT NULL, principal TEXT NOT NULL, PRIMARY KEY (scope_id, sub))`,
  `CREATE INDEX IF NOT EXISTS identity_by_principal ON identity (scope_id, principal, sub)`,
  // The owner seat waiting to be claimed: set at provision, consumed by the claim. `claim_until`
  // bounds the plain first-sign-in path (ms epoch); NULL — a row from before the column existed —
  // reads as CLOSED, since a seat that sat unclaimed across an upgrade is exactly the case.
  `CREATE TABLE IF NOT EXISTS pending_owner (scope_id TEXT PRIMARY KEY, principal TEXT NOT NULL, claim_until INTEGER)`,
  // The DURABLE owner of record: also set at provision, but NEVER consumed (#332). `pending_owner`
  // is gone the moment the owner claims, so it can't answer "who owns this scope" after that.
  // This can — it survives a scope-DO storage wipe, and the reconcile path re-grants from it.
  `CREATE TABLE IF NOT EXISTS owner_of_record (scope_id TEXT PRIMARY KEY, principal TEXT NOT NULL)`,
  // The scope's CURRENT claim link (#1686): a `become` capability in the scope's own DO, which
  // holds its secret's hash, expiry, single use and revocation. This row says which capability
  // is the live link — so a re-mint, which replaces it, retires the previous one here even if
  // revoking it in the scope DO did not land — and carries its hash, so a redemption can tell
  // a secret that is not this link from one that is BEFORE spending anybody's use.
  `CREATE TABLE IF NOT EXISTS owner_claim_capability (scope_id TEXT PRIMARY KEY, capability_id TEXT NOT NULL, token_hash TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  // The last owner hand-over (#1665): who handed to whom, and whether the platform's flow has
  // finished seating and revoking around it (`pending` → `done`), or staff abandoned it
  // (`pending` → `abandoned`). What tells a retry of THAT
  // hand-over, which must finish it, from any other request that merely finds the record naming
  // `to`, which must not revoke anybody.
  `CREATE TABLE IF NOT EXISTS owner_transfer (scope_id TEXT PRIMARY KEY, prev_principal TEXT NOT NULL, principal TEXT NOT NULL, state TEXT NOT NULL)`,
  // The address a pending seat is reserved for (#3202): a sign-in whose issuer verified it claims
  // the seat. A person's address, so it is kept no longer than it has a use: whichever claim binds
  // the seat first clears `email` (the row stays, NULL, to say the seat WAS reserved, so a re-run
  // of the provision still reports the reservation honoured), and deleting the scope deletes the
  // row (`forgetOwnerAddress`).
  `CREATE TABLE IF NOT EXISTS owner_address (scope_id TEXT PRIMARY KEY, email TEXT)`,
];

/**
 * Bring an owner seat from before today's DDL up to date. `CREATE TABLE IF NOT EXISTS` leaves an
 * existing table alone, so a DO whose storage predates `claim_until` needs the one `ALTER`; and
 * one that still carries #925's hash-only `owner_claim` table drops it — nothing has redeemed a
 * row there since the release after #1686, and every row in it expired `OWNER_CLAIM_TTL_MS` after
 * it was minted. Idempotent — run it after the DDL on every construction.
 */
export function migrateOwnerSeat(sql: RegistrySql): void {
  const columns = [...sql.exec('PRAGMA table_info(pending_owner)')].map((r) => r.name as string);
  if (!columns.includes('claim_until')) {
    sql.exec('ALTER TABLE pending_owner ADD COLUMN claim_until INTEGER');
  }
  sql.exec('DROP TABLE IF EXISTS owner_claim');
}

/** What the platform (and the vertical's own first-run screen) can see of the seat. */
export interface OwnerSeat {
  /** `unknown` ⇒ this scope was never provisioned through this directory. */
  state: 'claimed' | 'unclaimed' | 'unknown';
  /** The owner of record — the principal the seat binds to. Null when unknown. */
  owner: string | null;
  /** While unclaimed: whether a plain first sign-in still claims it, and until when (ISO). */
  firstSignIn: { open: boolean; until: string | null } | null;
  /** While unclaimed: the outstanding claim link's expiry (ISO), or null when none is live. */
  claimLink: { expiresAt: string } | null;
  /**
   * Present (true) only while unclaimed and reserved for an address (#3202): a sign-in whose issuer
   * verified that address claims the seat, though `firstSignIn` is closed. The address itself is
   * never part of the answer: the seat is read by whoever opens the app, signed in or not.
   */
  addressReserved?: true;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * Record the seat at provision — both the transient `pending_owner` and the durable
 * `owner_of_record`. The FIRST write wins: a scope that already has an owner of record is
 * left exactly as it is, whatever principal a re-run names. The platform re-runs provision
 * on reconcile and retry with the owner it minted, so a same-owner re-run changes nothing
 * either way; a DIFFERENT owner reaching a seat that is already recorded would otherwise
 * re-point it — and re-open a claimed one for a stranger — which is the hole this closes.
 * A pending seat keeps the window it was given rather than getting a fresh one per re-run.
 */
export function recordOwnerSeat(
  sql: RegistrySql,
  scopeId: string,
  principal: string,
  now: number,
  windowMs: number = FIRST_SIGN_IN_WINDOW_MS,
): void {
  if (ownerOfRecord(sql, scopeId) !== null) return;
  sql.exec('INSERT INTO owner_of_record (scope_id, principal) VALUES (?, ?)', scopeId, principal);
  sql.exec(
    'INSERT INTO pending_owner (scope_id, principal, claim_until) VALUES (?, ?, ?)',
    scopeId,
    principal,
    now + windowMs,
  );
}

/**
 * Record the seat of a SIBLING scope (#2773) — one a running scope asked for (`provision-sibling`)
 * with its own principal as `owner`. That person has already signed in, at the parent, so the
 * seat is bound at provision to every subject the parent binds to `owner`, and no first-sign-in
 * window is opened: under `recordOwnerSeat` the new scope's seat went to whichever login reached
 * it first, which on an install with open sign-up need not be the person who asked for it, and
 * the asker who did not open it in time was locked out until a claim link. When the parent binds
 * nobody to `owner`, the seat is left pending with its window already CLOSED, so only a claim
 * link takes it. First write wins, as in `recordOwnerSeat`. `bind: false` leaves it pending the same way
 * without asking the parent: `principal` was erased in this scope, so no login is bound to them.
 */
export function recordSiblingOwnerSeat(
  sql: RegistrySql,
  scopeId: string,
  principal: string,
  parentScopeId: string,
  now: number,
  bind = true,
): void {
  if (ownerOfRecord(sql, scopeId) !== null) return;
  sql.exec('INSERT INTO owner_of_record (scope_id, principal) VALUES (?, ?)', scopeId, principal);
  if (bind) {
    sql.exec(
      'INSERT OR IGNORE INTO identity (scope_id, sub, principal) SELECT ?, sub, principal FROM identity WHERE scope_id = ? AND principal = ?',
      scopeId,
      parentScopeId,
      principal,
    );
  }
  const bound = [...sql.exec('SELECT 1 FROM identity WHERE scope_id = ? AND principal = ? LIMIT 1', scopeId, principal)];
  if (bound.length === 0) {
    sql.exec('INSERT INTO pending_owner (scope_id, principal, claim_until) VALUES (?, ?, ?)', scopeId, principal, now);
  }
}

/**
 * Record the seat of a tenant provisioned for one person (#3202): a manager's `provision-tenant`
 * naming `email`, the address that person's sign-in at the manager verified. No first-sign-in
 * window is opened — under `recordOwnerSeat` the business went to whichever login reached its
 * hostname first — and only a sign-in whose issuer verified `email` claims it
 * (`claimOwnerByAddress`). A claim link still binds it, as for any pending seat. First write wins,
 * as in `recordOwnerSeat`, so a re-run naming another address changes nothing.
 *
 * Answers whether the seat IS reserved for `email`: true when this call reserved it, and on a
 * re-run when it was reserved for that address (or for an address since claimed). False when the
 * seat was recorded some other way first — a first-sign-in window, a sibling's seat, or another
 * address — which the provision route reports as the reservation NOT honoured, so the platform
 * fails the request rather than calling a tenant with an open window the requester's.
 */
export function recordAddressedOwnerSeat(
  sql: RegistrySql,
  scopeId: string,
  principal: string,
  email: string,
  now: number,
): boolean {
  if (ownerOfRecord(sql, scopeId) !== null) {
    const reserved = reservedAddress(sql, scopeId);
    return reserved !== undefined && (reserved === null || addressAdmits(reserved, email));
  }
  sql.exec('INSERT INTO owner_of_record (scope_id, principal) VALUES (?, ?)', scopeId, principal);
  sql.exec('INSERT INTO pending_owner (scope_id, principal, claim_until) VALUES (?, ?, ?)', scopeId, principal, now);
  sql.exec('INSERT OR REPLACE INTO owner_address (scope_id, email) VALUES (?, ?)', scopeId, email);
  return true;
}

/**
 * The address a seat is reserved for: undefined when it never was, null when it was and a claim
 * has since bound it (the address itself is cleared then).
 */
function reservedAddress(sql: RegistrySql, scopeId: string): string | null | undefined {
  const row = [...sql.exec('SELECT email FROM owner_address WHERE scope_id = ?', scopeId)][0] as
    | { email: string | null }
    | undefined;
  return row === undefined ? undefined : row.email;
}

/**
 * Drop a scope's address reservation, claimed or not (#3202): the scope is being deleted, and a
 * person's address must not outlive the seat it was kept for.
 */
export function forgetOwnerAddress(sql: RegistrySql, scopeId: string): void {
  sql.exec('DELETE FROM owner_address WHERE scope_id = ?', scopeId);
}

/**
 * Claim a seat reserved for an address (#3202): `sub`, signed in with `verifiedEmail`, is bound
 * to the pending owner when the seat's reserved address is that one (`addressAdmits`, the rule a
 * member invite by address uses). Null, writing nothing, when the seat is not pending, is reserved
 * for no address or another one, or the issuer verified none. A subject already bound here gets
 * its own principal back and claims nothing.
 */
export function claimOwnerByAddress(
  sql: RegistrySql,
  scopeId: string,
  sub: string,
  verifiedEmail: string | null,
): string | null {
  const bound = boundPrincipal(sql, scopeId, sub);
  if (bound !== null) return bound;
  if (verifiedEmail === null) return null;
  const pending = pendingRow(sql, scopeId);
  if (!pending) return null;
  const reserved = reservedAddress(sql, scopeId);
  // `addressAdmits(null, …)` admits anyone (a bearer invite), so a cleared address is refused here.
  if (typeof reserved !== 'string' || !addressAdmits(reserved, verifiedEmail)) return null;
  return bindSeat(sql, scopeId, sub, pending.principal);
}

/** The scope's durable owner of record, or null if never provisioned through this directory. */
export function ownerOfRecord(sql: RegistrySql, scopeId: string): string | null {
  const row = [...sql.exec('SELECT principal FROM owner_of_record WHERE scope_id = ?', scopeId)][0] as
    | { principal: string }
    | undefined;
  return row?.principal ?? null;
}

/**
 * What `transferOwner` did — the contracts' `ownerTransferRecord`, which the platform parses it
 * with. `transferred` moved the record and opened the hand-over; `already` found THIS hand-over
 * still open (a retry, which the platform's flow finishes); `done` found it finished (a repeat,
 * which changes nothing). `refused` wrote nothing, and `reason` says why.
 */
export type OwnerTransfer = z.input<typeof ownerTransferRecord>;
/** What `abandonOwnerTransfer` did — the contracts' `ownerTransferAbandon`. */
export type OwnerTransferAbandon = z.infer<typeof ownerTransferAbandon>;

/**
 * Hand the owner of record from `from` to `to` (#1665) — the one write that moves
 * `owner_of_record`, which `recordOwnerSeat` never does after the first. The record is what a
 * reconcile's lockout repair re-seats (#1659), so without this a hand-over left it naming the
 * ORIGINAL owner, and revoking the successor later brought that owner back.
 *
 * It moves the record and opens the hand-over (`owner_transfer`, `pending`). Seating `to` in the
 * owner's role and revoking `from` are the scope host's writes, in another Durable Object; the
 * platform's flow runs them after this, then closes the hand-over with `completeOwnerTransfer`.
 * A record already naming `to` is `already` or `done` ONLY for this same `from → to`: the record
 * says who owns the scope now, not who handed it over, and answering a different `from` as a
 * retry would have the flow revoke that principal's owner role on nobody's hand-over.
 *
 * Refuses, writing nothing, when:
 * - the scope has no owner of record here (`unknown`);
 * - `from` and `to` are one principal (`same-principal`);
 * - the seat is still UNCLAIMED (`unclaimed`). `pending_owner` names the principal a claim binds
 *   to, so moving the record under it would leave a claim link that seats a stranger as a
 *   principal that is no longer the owner. Claim the seat first. A claimed seat stays claimed:
 *   this never writes `pending_owner` or `owner_claim_capability`.
 * - `from` is not the current record (`not-owner`) — a caller working from a stale view, or one
 *   naming a `from` other than the one this scope's record was handed over from;
 * - ANOTHER hand-over is still open (`in-flight`): its seat and revoke have not both run, and
 *   starting a second on top would let the two flows revoke across each other. Re-sending the
 *   open one finishes it, or staff abandon it (`abandonOwnerTransfer`); `inFlight` names it.
 * - THIS hand-over is open but can no longer finish (`wedged`): `to` has since lost its login or
 *   its role here. The check still refuses it, since finishing would seat as owner someone the
 *   scope removed; this only makes the refusal say which hand-over is stuck. Abandon it.
 * - `to` is not a member (`not-member`): no subject in this scope is bound to it, so nobody can
 *   sign in as that principal.
 * - `to` holds no role here (`no-role`): `toHoldsRole`, the host's read passed in by the
 *   platform's flow, says it holds no role the scope can expand. A member removed by revoking
 *   their role keeps the binding; so does one whose access is only entity-narrowed grants,
 *   which a role check does not count. Grant a role first.
 *
 * Synchronous over one DO's storage, so the read and the write cannot interleave with another
 * call; the `UPDATE` still carries `principal = from` so it can only ever move the record it read.
 */
export function transferOwner(
  sql: RegistrySql,
  scopeId: string,
  from: string,
  to: string,
  toHoldsRole: boolean,
): OwnerTransfer {
  const owner = ownerOfRecord(sql, scopeId);
  if (owner === null) return { outcome: 'refused', owner, reason: 'unknown' };
  if (from === to) return { outcome: 'refused', owner, reason: 'same-principal' };
  if (needsSetup(sql, scopeId)) return { outcome: 'refused', owner, reason: 'unclaimed' };
  const bound = isBound(sql, scopeId, to);
  const member = bound && toHoldsRole;
  const last = lastTransfer(sql, scopeId);
  // An open hand-over is judged first, so each refusal names the real state; the membership
  // check below still decides whether THIS one may finish.
  if (last?.state === 'pending') {
    const inFlight = { from: last.prev_principal, to: last.principal };
    if (last.prev_principal !== from || last.principal !== to) {
      return { outcome: 'refused', owner, reason: 'in-flight', inFlight };
    }
    if (!member) return { outcome: 'refused', owner, reason: 'wedged', inFlight };
    return { outcome: 'already', owner };
  }
  if (!bound) return { outcome: 'refused', owner, reason: 'not-member' };
  if (!toHoldsRole) return { outcome: 'refused', owner, reason: 'no-role' };
  if (owner === to) {
    // Only a FINISHED hand-over of this same pair is a repeat; an abandoned one is no retry.
    if (last?.prev_principal === from && last.principal === to && last.state === 'done') {
      return { outcome: 'done', owner };
    }
    return { outcome: 'refused', owner, reason: 'not-owner' };
  }
  if (owner !== from) return { outcome: 'refused', owner, reason: 'not-owner' };
  sql.exec('UPDATE owner_of_record SET principal = ? WHERE scope_id = ? AND principal = ?', to, scopeId, from);
  sql.exec(
    `INSERT OR REPLACE INTO owner_transfer (scope_id, prev_principal, principal, state) VALUES (?, ?, ?, 'pending')`,
    scopeId,
    from,
    to,
  );
  return { outcome: 'transferred', owner: to };
}

/**
 * Close the hand-over `from → to` (#1665) once the platform's flow has seated `to` and revoked
 * `from`: from then on a repeat of it answers `done` and the flow seats and revokes nothing, so
 * a stale retry cannot undo what the scope decided since. True when this call closed it; false
 * when it was already closed or is not the open hand-over.
 */
export function completeOwnerTransfer(sql: RegistrySql, scopeId: string, from: string, to: string): boolean {
  const last = lastTransfer(sql, scopeId);
  if (last?.state !== 'pending' || last.prev_principal !== from || last.principal !== to) return false;
  sql.exec(`UPDATE owner_transfer SET state = 'done' WHERE scope_id = ?`, scopeId);
  return true;
}

/**
 * Abandon the open hand-over `from → to` (#1665), staff's way out of one that can no longer
 * finish — `to` lost its login or role after step 1, so its resend is `wedged` and every other
 * hand-over `in-flight`. Closes it as `abandoned` and nothing else: no seat, no revoke, and the
 * record stays on `to`, from where staff hand over again. The original `from` keeps whatever
 * owner seat it still holds; the next owner removes it in the app.
 *
 * Only a WEDGED one: an open hand-over whose `to` still signs in and holds a role
 * (`toHoldsRole`, the host's read) answers `healthy` and changes nothing — resending it
 * finishes it. `not-open` when `from → to` is not the open hand-over.
 */
export function abandonOwnerTransfer(
  sql: RegistrySql,
  scopeId: string,
  from: string,
  to: string,
  toHoldsRole: boolean,
): OwnerTransferAbandon {
  const last = lastTransfer(sql, scopeId);
  if (last?.state !== 'pending' || last.prev_principal !== from || last.principal !== to) return 'not-open';
  if (toHoldsRole && isBound(sql, scopeId, to)) return 'healthy';
  sql.exec(`UPDATE owner_transfer SET state = 'abandoned' WHERE scope_id = ?`, scopeId);
  return 'abandoned';
}

function lastTransfer(
  sql: RegistrySql,
  scopeId: string,
): { prev_principal: string; principal: string; state: 'pending' | 'done' | 'abandoned' } | undefined {
  return [...sql.exec('SELECT prev_principal, principal, state FROM owner_transfer WHERE scope_id = ?', scopeId)][0] as
    | { prev_principal: string; principal: string; state: 'pending' | 'done' | 'abandoned' }
    | undefined;
}

/** Is some subject in this scope bound to `principal` — can anybody sign in as it? */
function isBound(sql: RegistrySql, scopeId: string, principal: string): boolean {
  return [...sql.exec('SELECT 1 FROM identity WHERE scope_id = ? AND principal = ? LIMIT 1', scopeId, principal)].length > 0;
}

/** Is the seat unclaimed? True whatever the window says — a closed window is still an empty seat. */
export function needsSetup(sql: RegistrySql, scopeId: string): boolean {
  return [...sql.exec('SELECT 1 FROM pending_owner WHERE scope_id = ?', scopeId)][0] !== undefined;
}

function pendingRow(sql: RegistrySql, scopeId: string): { principal: string; claim_until: number | null } | undefined {
  return [...sql.exec('SELECT principal, claim_until FROM pending_owner WHERE scope_id = ?', scopeId)][0] as
    | { principal: string; claim_until: number | null }
    | undefined;
}

/** Bind a subject to the pending seat and consume it — the one write every claim path shares. */
function bindSeat(sql: RegistrySql, scopeId: string, sub: string, principal: string): string {
  sql.exec('INSERT OR REPLACE INTO identity (scope_id, sub, principal) VALUES (?, ?, ?)', scopeId, sub, principal);
  sql.exec('DELETE FROM pending_owner WHERE scope_id = ?', scopeId);
  sql.exec('DELETE FROM owner_claim_capability WHERE scope_id = ?', scopeId);
  // The reservation is spent: the address goes, and the row stays to say the seat was reserved.
  sql.exec('UPDATE owner_address SET email = NULL WHERE scope_id = ?', scopeId);
  return principal;
}

/**
 * Close the seat an erased person had not claimed: the pending row goes, with the claim link and the address it was
 * reserved for, so no sign-in can become them. The owner of record stays, an id, and the seat reads as claimed, so a
 * new owner comes by the ordinary hand-over. A seat waiting for anybody else is left alone.
 */
export function closeErasedSeat(sql: RegistrySql, scopeId: string, principal: string): void {
  if (pendingRow(sql, scopeId)?.principal !== principal) return;
  sql.exec('DELETE FROM pending_owner WHERE scope_id = ?', scopeId);
  sql.exec('DELETE FROM owner_claim_capability WHERE scope_id = ?', scopeId);
  sql.exec('UPDATE owner_address SET email = NULL WHERE scope_id = ?', scopeId);
}

/** The scope's claim link (#1686), while it lives. */
function liveCapabilityClaim(
  sql: RegistrySql,
  scopeId: string,
  now: number,
): { capability_id: string; token_hash: string; expires_at: number } | undefined {
  const row = [
    ...sql.exec('SELECT capability_id, token_hash, expires_at FROM owner_claim_capability WHERE scope_id = ?', scopeId),
  ][0] as { capability_id: string; token_hash: string; expires_at: number } | undefined;
  return row && row.expires_at > now ? row : undefined;
}

/** The seat as the platform sees it. */
export function ownerSeat(sql: RegistrySql, scopeId: string, now: number): OwnerSeat {
  const owner = ownerOfRecord(sql, scopeId);
  if (!owner) return { state: 'unknown', owner: null, firstSignIn: null, claimLink: null };
  const pending = pendingRow(sql, scopeId);
  if (!pending) return { state: 'claimed', owner, firstSignIn: null, claimLink: null };
  const claim = liveCapabilityClaim(sql, scopeId, now);
  return {
    state: 'unclaimed',
    owner,
    firstSignIn: {
      open: pending.claim_until !== null && pending.claim_until > now,
      until: pending.claim_until === null ? null : iso(pending.claim_until),
    },
    claimLink: claim ? { expiresAt: iso(claim.expires_at) } : null,
    ...(typeof reservedAddress(sql, scopeId) === 'string' ? { addressReserved: true as const } : {}),
  };
}

/**
 * Map a verified subject to a principal in this scope. Bound ⇒ that principal. Unbound with
 * the seat pending AND the first-sign-in window open ⇒ claim it. Otherwise null — a valid
 * login with no seat has no access, and a closed window is "no seat" for THIS path (the
 * claim link is the other). The subject is verified by the configured OIDC issuer.
 */
export function resolvePrincipal(sql: RegistrySql, scopeId: string, sub: string, now: number): string | null {
  const bound = [...sql.exec('SELECT principal FROM identity WHERE scope_id = ? AND sub = ?', scopeId, sub)][0] as
    | { principal: string }
    | undefined;
  if (bound) return bound.principal;
  const pending = pendingRow(sql, scopeId);
  if (!pending) return null;
  if (pending.claim_until === null || pending.claim_until <= now) return null;
  return bindSeat(sql, scopeId, sub, pending.principal);
}

/** The principal `sub` is bound to here, or null. A read only: unlike `resolvePrincipal` it never claims the seat. */
export function boundPrincipal(sql: RegistrySql, scopeId: string, sub: string): string | null {
  const bound = [...sql.exec('SELECT principal FROM identity WHERE scope_id = ? AND sub = ?', scopeId, sub)][0] as
    | { principal: string }
    | undefined;
  return bound?.principal ?? null;
}

/**
 * Bind a persona of a seeded preview to the principal it was seated as (#3108). It leaves the owner
 * seat alone: a persona is someone the vertical's sample world names, not the install's owner.
 */
export function bindPersona(sql: RegistrySql, scopeId: string, sub: string, principal: string): void {
  sql.exec('INSERT OR REPLACE INTO identity (scope_id, sub, principal) VALUES (?, ?, ?)', scopeId, sub, principal);
}

/**
 * Bind a newcomer an open sign-up admitted (#3378), unless `sub` is already bound here: the first
 * write wins, so two first requests racing each other bind one principal and the loser's is bound
 * to nobody. Answers the principal `sub` is bound to now. Like `bindPersona`, it leaves the owner
 * seat alone.
 */
export function bindNewcomer(sql: RegistrySql, scopeId: string, sub: string, principal: string): string {
  sql.exec('INSERT OR IGNORE INTO identity (scope_id, sub, principal) VALUES (?, ?, ?)', scopeId, sub, principal);
  return boundPrincipal(sql, scopeId, sub) ?? principal;
}

/**
 * Unbind a subject from a scope (#1670) — the removal every "remove this member" path shares,
 * and the one write that takes a binding away. True when there was one to take.
 *
 * It removes only the binding. A role the principal holds at scope level is the vertical's to
 * revoke through the kernel; without a binding no login resolves to that principal, so the
 * grant authorizes nobody. It never re-opens the owner seat: unbinding the owner leaves the
 * seat claimed and the owner of record intact, and getting back in is a claim link's job.
 */
export function unbindSubject(sql: RegistrySql, scopeId: string, sub: string): boolean {
  const had = [...sql.exec('SELECT 1 FROM identity WHERE scope_id = ? AND sub = ?', scopeId, sub)].length > 0;
  sql.exec('DELETE FROM identity WHERE scope_id = ? AND sub = ?', scopeId, sub);
  return had;
}

/** Remove every subject bound to one principal in this scope (#1939). The directory owns
 * the whole lookup, so no caller's bounded scope scan can leave a second login live.
 * Return the removed subjects so the caller can report each absent place to its issuer. */
export function unbindPrincipal(sql: RegistrySql, scopeId: string, principal: string): string[] {
  const subs = [...sql.exec(
    'SELECT sub FROM identity WHERE scope_id = ? AND principal = ? ORDER BY sub',
    scopeId,
    principal,
  )].map((r) => r.sub as string);
  sql.exec('DELETE FROM identity WHERE scope_id = ? AND principal = ?', scopeId, principal);
  return subs;
}

/**
 * The subjects bound in a scope, at most `limit`, in a stable order — the whole set a places
 * repair reports (#1670). The caller asks for one more than it will send, so it can tell a
 * scope that fits from one it must refuse rather than truncate.
 */
export function subjectsOf(sql: RegistrySql, scopeId: string, limit: number): string[] {
  return [...sql.exec('SELECT sub FROM identity WHERE scope_id = ? ORDER BY sub LIMIT ?', scopeId, limit)].map(
    (r) => r.sub as string,
  );
}

/**
 * The subjects bound to one principal in this scope, at most `limit`, read and never removed (K-67):
 * the logins a person signs in with here, which an erasure turns into the store actor the router
 * signed for each, at the issuer the platform records for the scope. Rides the `identity_by_principal`
 * index, so it is a range read, never a scan.
 */
export function loginsOfPrincipal(sql: RegistrySql, scopeId: string, principal: string, limit: number): string[] {
  return [...sql.exec('SELECT sub FROM identity WHERE scope_id = ? AND principal = ? ORDER BY sub LIMIT ?', scopeId, principal, limit)].map(
    (r) => r.sub as string,
  );
}

/**
 * The principal a claim link for this scope binds — the pending owner — or null when the seat is
 * not pending (already claimed, or never provisioned here) and there is nothing to mint for. What
 * a mint reads before it asks the scope for a `become` capability naming that principal (#1686).
 */
export function ownerClaimTarget(sql: RegistrySql, scopeId: string): string | null {
  return pendingRow(sql, scopeId)?.principal ?? null;
}

/** A claim link as the directory records it (#1686): which capability, its secret's hash, its expiry. */
export interface OwnerClaimLinkRow {
  capabilityId: string;
  tokenHash: string;
  /** ms epoch — the capability's own expiry. */
  expiresAt: number;
}

/**
 * Record a freshly minted `become` capability as the scope's ONE claim link (#1686), replacing
 * whatever link was current. Returns the previous
 * capability id, which the caller revokes in the scope DO: "a new mint retires the old link"
 * holds here first, since a redemption must name the recorded capability, and the revoke makes it
 * hold in the scope's directory too.
 *
 * Null, writing nothing, when the seat is no longer pending for `principal` — claimed between the
 * caller's read and this write. The caller then revokes the capability it just minted.
 */
export function recordOwnerClaim(
  sql: RegistrySql,
  scopeId: string,
  principal: string,
  link: OwnerClaimLinkRow,
): { previous: string | null } | null {
  if (ownerClaimTarget(sql, scopeId) !== principal) return null;
  const prior = [...sql.exec('SELECT capability_id FROM owner_claim_capability WHERE scope_id = ?', scopeId)][0] as
    | { capability_id: string }
    | undefined;
  sql.exec(
    'INSERT OR REPLACE INTO owner_claim_capability (scope_id, capability_id, token_hash, expires_at) VALUES (?, ?, ?, ?)',
    scopeId,
    link.capabilityId,
    link.tokenHash,
    link.expiresAt,
  );
  return { previous: prior?.capability_id ?? null };
}

/**
 * Is `tokenHash` the scope's live claim link (#1686)? Asked BEFORE the secret is exchanged, so a
 * secret that is not this link — a stale one, or a `become` capability minted for something else —
 * is refused without spending its use. The exchange is still the authority: this only decides
 * whether to ask it.
 */
export function ownerClaimMatches(sql: RegistrySql, scopeId: string, tokenHash: string, now: number): boolean {
  if (!pendingRow(sql, scopeId)) return false;
  return liveCapabilityClaim(sql, scopeId, now)?.token_hash === tokenHash;
}

/**
 * Claim the seat with an exchanged `become` capability (#1686): the scope's directory has taken
 * the capability's one use and answered the principal it becomes. Binds the subject when the seat
 * is still pending, the capability is the recorded live link, and it names the pending principal.
 * Consumes the seat and the link. Null otherwise — one answer for every refusal, so a probe
 * learns nothing.
 */
export function claimOwnerByCapability(
  sql: RegistrySql,
  scopeId: string,
  sub: string,
  capabilityId: string,
  principal: string,
  now: number,
): string | null {
  const pending = pendingRow(sql, scopeId);
  if (!pending || pending.principal !== principal) return null;
  if (liveCapabilityClaim(sql, scopeId, now)?.capability_id !== capabilityId) return null;
  return bindSeat(sql, scopeId, sub, pending.principal);
}
