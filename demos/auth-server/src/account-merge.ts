import type { SqlExec } from './introspect.js';
import { isPlaceholderAddress } from './placeholder-address.js';
import { randomAlphanumeric } from './partitioned-adapter.js';
import { carriedBucket, carryingBucket } from './partition-route.js';
import type { People } from './people.js';
import { membershipsOf, placesNamed } from './places.js';
import { foldActivity } from './user-activity.js';

/**
 * Joining a BankID placeholder account to the account the same person holds under a real
 * address (#2940). Callers have the person's proof of BOTH sides before they get here; this
 * module only decides which account survives, and does the moving.
 *
 * `sub` is `user.id`, so one `sub` retires, and which one is a question about who already knows
 * this person. `place_member` answers it: a retired `sub` that an app has bound would leave that
 * app holding a principal nobody can sign in to. So the bound side survives, whichever side it
 * is, and it takes the address with it. Both sides bound is two principals with their own data,
 * which only a rebind in the vertical could join, so that is refused and the apps are named.
 *
 * `place_member` holds what verticals report, for apps registered as places, so a binding in an
 * app that is not one cannot be seen here.
 */

export interface AccountFacts {
  id: string;
  email: string;
  email_verified: number | null;
  role: string | null;
  banned: number | null;
  phone_number: string | null;
}

export type MergeOutcome = { survivor: string } | { refused: string };

const factsOf = (sql: SqlExec, id: string): AccountFacts | undefined =>
  sql.exec('SELECT id, email, email_verified, role, banned, phone_number FROM user WHERE id = ?', id).toArray()[0] as AccountFacts | undefined;

const appsOf = (sql: SqlExec, sub: string): string[] =>
  (
    sql
      .exec('SELECT a.name FROM place_member m JOIN place_app a ON a.app_scope_id = m.app_scope_id WHERE m.sub = ? ORDER BY a.name', sub)
      .toArray() as { name: string }[]
  ).map((row) => row.name);

/**
 * Merge `placeholderId` and `otherId`. Run inside one transaction: a throw anywhere must leave
 * both accounts as they were. Everything the retired account was signed in with ends here, and
 * no role is carried over, so a merge cannot widen anybody.
 */
export function mergeAccounts(sql: SqlExec, placeholderId: string, otherId: string, nowMs: number): MergeOutcome {
  const decided = mergeDecision(factsOf(sql, placeholderId), factsOf(sql, otherId), (sub) => appsOf(sql, sub));
  if ('refused' in decided) return decided;
  moveAccount(sql, decided.survivor, decided.retired, nowMs);
  return { survivor: decided.survivor.id };
}

type Decision = { survivor: AccountFacts; retired: AccountFacts } | { refused: string };

/** Which of a placeholder and another account survives a join, or why they may not be joined. */
function mergeDecision(
  placeholder: AccountFacts | undefined,
  other: AccountFacts | undefined,
  apps: (sub: string) => string[],
): Decision {
  if (!placeholder || !other || placeholder.id === other.id || !isPlaceholderAddress(placeholder.email)) {
    return { refused: 'These accounts cannot be joined' };
  }
  if (placeholder.banned || other.banned) return { refused: 'These accounts cannot be joined' };

  const placeholderApps = apps(placeholder.id);
  const otherApps = apps(other.id);
  if (placeholderApps.length && otherApps.length) {
    return {
      refused: `Both accounts are in use (${[...new Set([...placeholderApps, ...otherApps])].sort().join(', ')}). Ask an administrator to join them.`,
    };
  }
  const survivor = placeholderApps.length ? placeholder : other;
  const retired = placeholderApps.length ? other : placeholder;
  if (retired.role === 'admin') return { refused: 'These accounts cannot be joined' };
  return { survivor, retired };
}

/**
 * An administrator joining two accounts by hand: `retiredId`'s sign-in methods move to
 * `survivorId`, and `retiredId` is removed. The operator picks the survivor, so nothing here
 * chooses one; what it refuses is a join that would lose something nobody asked to lose.
 *
 *  - A retired `sub` an app has bound: that app would hold a principal nobody can sign in to.
 *    Merging the other way keeps it, and the refusal says so.
 *  - A retired admin: removing an admin is a decision of its own, not a side effect.
 *  - Two passwords, or two BankIDs: Better Auth reads one `credential` row per user, and two
 *    personal numbers on one account is two people.
 */
export function adminMergeAccounts(sql: SqlExec, survivorId: string, retiredId: string, nowMs: number): MergeOutcome {
  const decided = adminMergeDecision(factsOf(sql, survivorId), factsOf(sql, retiredId), (sub) => appsOf(sql, sub), (id) => providersOf(sql, id));
  if ('refused' in decided) return decided;
  moveAccount(sql, decided.survivor, decided.retired, nowMs);
  return { survivor: decided.survivor.id };
}

function adminMergeDecision(
  survivor: AccountFacts | undefined,
  retired: AccountFacts | undefined,
  apps: (sub: string) => string[],
  providers: (id: string) => string[],
): Decision {
  if (!survivor || !retired) return { refused: 'unknown user' };
  if (survivor.id === retired.id) return { refused: 'an account cannot be merged into itself' };
  if (survivor.banned || retired.banned) return { refused: 'unban the account before merging it' };
  if (retired.role === 'admin') return { refused: `${retired.email} is an administrator — remove the role first, or merge the other way` };
  const retiredApps = apps(retired.id);
  if (retiredApps.length) {
    return { refused: `${retired.email} is in use (${retiredApps.join(', ')}); merging would strand it there — merge the other way` };
  }
  const theirs = new Set(providers(retired.id));
  const clash = [...new Set(providers(survivor.id))].filter((p) => (p === 'credential' || p === 'bankid') && theirs.has(p));
  if (clash.length) {
    return { refused: `both accounts have ${clash.map((p) => (p === 'credential' ? 'a password' : 'a BankID')).join(' and ')} — remove one first` };
  }
  return { survivor, retired };
}

const providersOf = (sql: SqlExec, id: string): string[] =>
  (sql.exec('SELECT provider_id FROM account WHERE user_id = ?', id).toArray() as { provider_id: string }[]).map((r) => r.provider_id);

/** Move everything `retired` signs in with to `survivor`, and remove `retired`. */
function moveAccount(sql: SqlExec, survivor: AccountFacts, retired: AccountFacts, nowMs: number): void {
  // A password row is keyed on the user's own id (`user-import.ts` writes the same shape).
  sql.exec(
    `UPDATE account SET user_id = ?, account_id = CASE WHEN provider_id = 'credential' THEN ? ELSE account_id END, updated_at = ?
     WHERE user_id = ?`,
    survivor.id, survivor.id, nowMs, retired.id,
  );
  sql.exec('UPDATE oauth_client SET user_id = ? WHERE user_id = ?', survivor.id, retired.id);
  // Before the delete below, which cascades `retired`'s activity away.
  foldActivity(sql, survivor.id, retired.id);
  // The OAuth tables do not cascade from `user`, and an access token references its refresh token.
  for (const table of ['oauth_access_token', 'oauth_refresh_token', 'oauth_consent', 'session']) {
    sql.exec(`DELETE FROM ${table} WHERE user_id = ?`, retired.id);
  }
  sql.exec('DELETE FROM user WHERE id = ?', retired.id);
  // After the delete: `user.email` is unique, and the retired row held the address until now.
  // A survivor with a placeholder takes the retired account's real address.
  if (isPlaceholderAddress(survivor.email) && !isPlaceholderAddress(retired.email)) {
    sql.exec(
      'UPDATE user SET email = ?, email_verified = ?, phone_number = COALESCE(phone_number, ?), updated_at = ? WHERE id = ?',
      retired.email, retired.email_verified ? 1 : 0, retired.phone_number, nowMs, survivor.id,
    );
  }
}

/*
 * The same joins on an issuer whose people are in partitions (K-71). The two accounts may be in
 * different partitions, so a sign-in method moves by being copied to the survivor's partition
 * under an id carrying its bucket, its claim re-pointed, and the retired account erased after.
 */

/** What a join reads of one account, in the store holding it. */
export interface MergeSide {
  facts: AccountFacts;
  providers: string[];
  /** The apps that bound this `sub`, by scope: named from the issuer's registry (`placesNamed`). */
  memberships: string[];
}

export function mergeSide(sql: SqlExec, id: string): MergeSide | undefined {
  const facts = factsOf(sql, id);
  if (!facts) return undefined;
  return { facts, providers: providersOf(sql, id), memberships: membershipsOf(sql, id) };
}

/** A sign-in method as it moves: every column, re-keyed by the survivor's partition. */
type AccountRow = Record<string, unknown> & { id: string; provider_id: string; account_id: string };

/** What leaves with the retired account: its sign-in methods and its activity. */
export interface Departing {
  accounts: AccountRow[];
  activity: { last_login_at: number | null; logins_count: number } | undefined;
  clients: { client_id: string; last_token_at: number }[];
}

export function departing(sql: SqlExec, retiredId: string): Departing {
  return {
    accounts: sql.exec('SELECT * FROM account WHERE user_id = ?', retiredId).toArray() as AccountRow[],
    activity: sql.exec('SELECT last_login_at, logins_count FROM user_activity WHERE user_id = ?', retiredId).toArray()[0] as Departing['activity'],
    clients: sql.exec('SELECT client_id, last_token_at FROM user_client_activity WHERE user_id = ?', retiredId).toArray() as Departing['clients'],
  };
}

/**
 * Write what `departing` read onto the survivor, in the survivor's store: each sign-in method under
 * the id the caller minted for it, its activity folded in as `foldActivity` folds it. A method this
 * store already holds for either side is the survivor's after: the retired account's own row when
 * both are in one partition, or the copy a failed run left.
 */
export function arriving(sql: SqlExec, survivorId: string, retiredId: string, moving: Departing, ids: string[], nowMs: number): void {
  moving.accounts.forEach((row, i) => {
    const values: Record<string, unknown> = {
      ...row,
      id: ids[i],
      user_id: survivorId,
      // A password row is keyed on the user's own id (`user-import.ts` writes the same shape).
      account_id: row.provider_id === 'credential' ? survivorId : row.account_id,
      updated_at: nowMs,
    };
    const columns = Object.keys(values);
    sql.exec(
      `INSERT INTO account (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
       ON CONFLICT (provider_id, account_id) DO UPDATE SET user_id = excluded.user_id, updated_at = excluded.updated_at
       WHERE account.user_id IN (?, ?)`,
      ...columns.map((c) => values[c]),
      survivorId,
      retiredId,
    );
  });
  if (moving.activity) {
    sql.exec(
      `INSERT INTO user_activity (user_id, last_login_at, logins_count) VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET
         last_login_at = max(coalesce(last_login_at, 0), coalesce(excluded.last_login_at, 0)),
         logins_count = logins_count + excluded.logins_count`,
      survivorId,
      moving.activity.last_login_at,
      moving.activity.logins_count,
    );
  }
  for (const c of moving.clients) {
    sql.exec(
      `INSERT INTO user_client_activity (user_id, client_id, last_token_at) VALUES (?, ?, ?)
       ON CONFLICT (user_id, client_id) DO UPDATE SET last_token_at = max(last_token_at, excluded.last_token_at)`,
      survivorId,
      c.client_id,
      c.last_token_at,
    );
  }
}

/** The survivor takes the retired account's real address, as `moveAccount` gives it. */
export function takeAddress(sql: SqlExec, survivorId: string, retired: AccountFacts, nowMs: number): void {
  sql.exec(
    'UPDATE user SET email = ?, email_verified = ?, phone_number = COALESCE(phone_number, ?), updated_at = ? WHERE id = ?',
    retired.email,
    retired.email_verified ? 1 : 0,
    retired.phone_number,
    nowMs,
    survivorId,
  );
}

type Issuer = { sql: SqlExec; transaction: <T>(fn: () => T) => T };

/** `mergeAccounts` where the people are in partitions. */
export async function mergeAccountsAcross(issuer: Issuer, people: People, placeholderId: string, otherId: string, nowMs: number): Promise<MergeOutcome> {
  const [a, b] = await Promise.all([people.ofUser(placeholderId, 'mergeSide', placeholderId), people.ofUser(otherId, 'mergeSide', otherId)]);
  const decided = mergeDecision(a?.facts, b?.facts, (sub) => appsNamed(issuer, sub === placeholderId ? a : b));
  if ('refused' in decided) return decided;
  await moveAcross(issuer, people, decided.survivor, decided.retired, nowMs);
  return { survivor: decided.survivor.id };
}

/** `adminMergeAccounts` where the people are in partitions. */
export async function adminMergeAccountsAcross(issuer: Issuer, people: People, survivorId: string, retiredId: string, nowMs: number): Promise<MergeOutcome> {
  const [s, r] = await Promise.all([people.ofUser(survivorId, 'mergeSide', survivorId), people.ofUser(retiredId, 'mergeSide', retiredId)]);
  const side = (id: string) => (id === survivorId ? s : r);
  const decided = adminMergeDecision(s?.facts, r?.facts, (sub) => appsNamed(issuer, side(sub)), (id) => side(id)?.providers ?? []);
  if ('refused' in decided) return decided;
  await moveAcross(issuer, people, decided.survivor, decided.retired, nowMs);
  return { survivor: decided.survivor.id };
}

const appsNamed = (issuer: Issuer, side: MergeSide | undefined): string[] => placesNamed(issuer.sql, side?.memberships ?? []).map((p) => p.name);

/**
 * `moveAccount` across objects, one transaction each and none across them, in an order a re-run
 * finishes: the methods and activity are copied to the survivor (a method already there is kept),
 * their claims re-pointed, the clients the retired account registered handed over in the issuer's
 * object, the retired account erased with its sessions and tokens, and last the address.
 */
async function moveAcross(issuer: Issuer, people: People, survivor: AccountFacts, retired: AccountFacts, nowMs: number): Promise<void> {
  const moving = (await people.ofUser(retired.id, 'departing', retired.id))!;
  const bucket = carriedBucket(survivor.id)!;
  const ids = moving.accounts.map(() => carryingBucket(bucket, randomAlphanumeric()));
  await people.ofUser(survivor.id, 'arriving', survivor.id, retired.id, moving, ids, nowMs);
  for (const row of moving.accounts) {
    const before = `${row.provider_id}:${row.account_id}`;
    const after = `${row.provider_id}:${row.provider_id === 'credential' ? survivor.id : row.account_id}`;
    await people.claim('provider-account', after, survivor.id);
    if (after !== before) await people.release('provider-account', before, retired.id);
  }
  issuer.transaction(() => issuer.sql.exec('UPDATE oauth_client SET user_id = ? WHERE user_id = ?', survivor.id, retired.id));
  await people.ofUser(retired.id, 'erasePersonRows', retired.id);
  await people.release('email', retired.email, retired.id);
  if (isPlaceholderAddress(survivor.email) && !isPlaceholderAddress(retired.email)) {
    // Freed above; a sign-up that took the address in between keeps it, and the survivor keeps
    // their placeholder, which their BankID still signs in to.
    if (await people.claim('email', retired.email, survivor.id)) {
      await people.ofUser(survivor.id, 'takeAddress', survivor.id, retired, nowMs);
      await people.release('email', survivor.email, survivor.id);
    }
  }
}
