import type { SqlExec } from './introspect.js';
import type { People } from './people.js';
import { erasePlatformRequestsTo } from './platform-requests.js';

/**
 * Deleting a person (#3346): everything that identifies them, in an order the store accepts.
 *
 * Better Auth's own `admin/remove-user` cannot do this, and it used to be what the console
 * called. It deletes `session`, then `account`, then `user`, as three statements with no
 * transaction — and `@better-auth/oauth-provider`'s tables reference `user(id)` WITHOUT
 * `ON DELETE CASCADE`. Both runtimes enforce foreign keys, so for anybody who had ever signed in
 * to a relying party the last statement was refused after the first two had committed: a 500,
 * a person with no way in who was still listed, and a refresh token that went on minting tokens
 * for them at every app they had used. The plugin declares those keys, so the fix is the order
 * here rather than a schema change; `scim.ts` and `account-merge.ts` already deleted this way.
 *
 * What goes, and why each row:
 *  - `oauth_access_token`, `oauth_refresh_token` — revocation, not tidying. `userinfo`,
 *    introspection and the refresh grant each authenticate a token against its own row, so a
 *    row outliving the person is a credential that still works. Access first: it references its
 *    refresh token.
 *  - `oauth_consent` — a standing "yes" for an app, and a row naming the person.
 *  - `session` — the cookie is looked up on every request (no cookie cache), so the person's
 *    browser is signed out on its next request.
 *  - `account` — every sign-in method: the password hash, the upstreams' subjects and tokens,
 *    the BankID personal number.
 *  - `verification` — the person's pending one-time rows, each matched to them exactly by the
 *    shape its flow writes (`verificationsOf`). Never by substring: an imported id is any
 *    string the previous issuer used, so a short one is part of other people's keys and values.
 *  - `place_member` — which apps bound this `sub`. The binding is the app's to drop; this is
 *    only the issuer's index of it, and an index of a person who is gone is a row about them.
 *  - `user_activity`, `user_client_activity`, `scim_user` — cascade from `user` already, and
 *    deleted by name anyway, so the erasure does not depend on a runtime enforcing them.
 *  - `platform_request` rows addressed to them (#3374) — the mail the issuer asked the platform to
 *    send them, pending or settled: a settled row keeps the address it went to. A pending one is
 *    thereby cancelled; a drain that already read it settles nothing.
 *
 * What stays, and why:
 *  - `oauth_client` a person registered keeps existing with `user_id` cleared. The client
 *    belongs to whoever runs the app; deleting it would break that app for everybody else.
 *  - `sign_in_attempt` rows keep what happened and lose who: `user_id` is cleared. The log is
 *    the operator's record of the issuer's behaviour, its counts are the Overview's chart, and it
 *    prunes itself after `SIGN_IN_LOG_RETENTION` anyway.
 *
 * A JWT access token (one minted for a registered API) is self-contained: a resource server
 * that verifies it locally, without introspection, accepts it until it expires. Nothing an
 * issuer stores can recall one; the row deleted here is what makes introspection refuse it.
 *
 * Run inside one transaction: a throw anywhere must leave the person as they were.
 */
export function eraseUser(sql: SqlExec, userId: string): void {
  const subject = erasureSubject(sql, userId);
  if (!subject) return;
  // The issuer's own rows first: a client or a log row still naming the person would hold the
  // `user` row, which nothing cascades from them.
  eraseIssuerRowsOf(sql, userId, subject.email);
  // Before the sessions go: a phone challenge is keyed by the session, not the person.
  const owned = verificationsOf(sql, userId, subject.sessions);
  eraseVerifications(sql, owned.ids, owned.steps);
  erasePersonRows(sql, userId);
}

/*
 * The same erasure, step by step, for an issuer whose people are in partitions (K-71): each step
 * is the rows ONE store holds, run where they are. `eraseUser` above composes them on one store in
 * one transaction; `erasePerson` below composes them across stores, one transaction each.
 */

/** What the other steps need to know about the person, read before anything goes. */
export interface ErasureSubject {
  email: string | null;
  sessions: string[];
  /** The sign-in methods, by provider: each holds a claim on a partitioned issuer. */
  accounts: { provider_id: string; account_id: string }[];
  /** The `userName` a SCIM master provisioned them under, which holds a claim too. */
  scimUserName: string | null;
}

/** The person, as the store holding them has them; `undefined` when it holds nobody by that id. */
export function erasureSubject(sql: SqlExec, userId: string): ErasureSubject | undefined {
  const row = sql.exec('SELECT email FROM user WHERE id = ?', userId).toArray()[0] as { email: unknown } | undefined;
  if (!row) return undefined;
  const sessions = (sql.exec('SELECT id FROM session WHERE user_id = ?', userId).toArray() as { id: string }[]).map((r) => r.id);
  const accounts = sql
    .exec('SELECT provider_id, account_id FROM account WHERE user_id = ?', userId)
    .toArray() as unknown as ErasureSubject['accounts'];
  const scim = sql.exec('SELECT user_name FROM scim_user WHERE user_id = ?', userId).toArray()[0] as { user_name: string } | undefined;
  return { email: typeof row.email === 'string' ? row.email : null, sessions, accounts, scimUserName: scim?.user_name ?? null };
}

/** The issuer's own rows that name the person: mail asked for them, clients they registered, the sign-in log. */
export function eraseIssuerRowsOf(sql: SqlExec, userId: string, email: string | null): void {
  if (email !== null) erasePlatformRequestsTo(sql, email);
  sql.exec('UPDATE oauth_client SET user_id = NULL WHERE user_id = ?', userId);
  sql.exec('UPDATE sign_in_attempt SET user_id = NULL WHERE user_id = ?', userId);
}

/** The person's own rows, in the store holding them. */
export function erasePersonRows(sql: SqlExec, userId: string): void {
  sql.exec(
    `DELETE FROM oauth_access_token
      WHERE user_id = ? OR refresh_id IN (SELECT id FROM oauth_refresh_token WHERE user_id = ?)`,
    userId,
    userId,
  );
  for (const table of ['oauth_refresh_token', 'oauth_consent', 'session', 'account']) {
    sql.exec(`DELETE FROM ${table} WHERE user_id = ?`, userId);
  }
  sql.exec('DELETE FROM place_member WHERE sub = ?', userId);
  for (const table of ['user_activity', 'user_client_activity', 'scim_user']) {
    sql.exec(`DELETE FROM ${table} WHERE user_id = ?`, userId);
  }
  sql.exec('DELETE FROM user WHERE id = ?', userId);
}

/**
 * `eraseUser` on an issuer whose people are in partitions: the issuer's own rows in its own store
 * (`issuer`, one transaction), the person's verifications in every partition, the claims their
 * rows hold (released as the partitioned adapter releases them), and last the person's rows
 * where they are. Answers whether there was anybody to erase.
 *
 * There is no one transaction across the stores. Each step deletes only what is still there, and
 * the person's own rows, which a retry finds them by, go last, so an erasure that fails at any
 * step is finished by running it again. A claim released while the rows still stand hands the
 * address to nobody: a new person with it would carry the same partition, whose `user.email` is
 * unique, so they cannot be written until the erased row is gone.
 *
 * `erased` is called once the person's rows are gone, ahead of the clean-up after them: a retry of an
 * erasure that failed in there finds nobody, so nothing later could still say it happened.
 */
export async function erasePerson(
  issuer: { sql: SqlExec; transaction: <T>(fn: () => T) => T },
  people: People,
  userId: string,
  erased?: () => Promise<void>,
): Promise<boolean> {
  // The person's lock (`People.exclusive`), as a SCIM change holds it: a change between reading what
  // to release and deleting the rows would leave a claim it took owned by nobody that exists.
  return people.exclusive(userId, async () => {
    const subject = await people.ofUser(userId, 'erasureSubject', userId);
    if (!subject) return false;
    issuer.transaction(() => eraseIssuerRowsOf(issuer.sql, userId, subject.email));
    const owned = await people.everywhere('verificationsOf', userId, subject.sessions);
    await people.everywhere(
      'eraseVerifications',
      owned.flatMap((o) => o.ids),
      owned.flatMap((o) => o.steps),
    );
    // The claims before the rows: the rows are what a retry finds the person by, and once they
    // are gone nothing else names the address, the sign-in methods or the SCIM name to release.
    if (subject.email !== null) await people.release('email', subject.email, userId);
    for (const a of subject.accounts) await people.release('provider-account', `${a.provider_id}:${a.account_id}`, userId);
    if (subject.scimUserName !== null) await people.release('scim-user-name', subject.scimUserName, userId);
    await people.ofUser(userId, 'erasePersonRows', userId);
    await erased?.();
    // Again: this erasure may have outlived its lock's lease (`person-locks.ts`), and a client
    // registered in that time found the person and names them. Now nobody finds them.
    issuer.transaction(() => eraseIssuerRowsOf(issuer.sql, userId, subject.email));
    return true;
  });
}

export type AdminErasure = { erased: string } | { refused: string; status: 404 | 409 };

/**
 * An administrator deleting somebody. Two refusals, both about losing the ability to administer
 * the issuer at all:
 *
 *  - Not your own account. A console that lets you remove yourself is one misclick from an
 *    issuer you are no longer signed in to, and possibly one nobody can administer.
 *  - Not the last administrator. Through the console this follows from the first (the caller is
 *    an administrator, and is not the one being deleted), so it holds for any other door that
 *    reaches here with a caller who is not one — a machine caller, say.
 */
export function adminEraseUser(sql: SqlExec, userId: string, actorSub: string): AdminErasure {
  const refused = adminErasureRefusal(userId, actorSub, roleOf(sql, userId), () => adminsOtherThan(sql, userId));
  if (refused) return refused;
  eraseUser(sql, userId);
  return { erased: userId };
}

/** `adminEraseUser` on an issuer whose people are in partitions (`erasePerson`). */
export async function adminErasePerson(
  issuer: { sql: SqlExec; transaction: <T>(fn: () => T) => T },
  people: People,
  userId: string,
  actorSub: string,
  erased?: () => Promise<void>,
): Promise<AdminErasure> {
  const row = await people.ofUser(userId, 'roleOf', userId);
  // Counted only for an administrator, as on one object: it asks every partition.
  const others = row?.role === 'admin' ? (await people.everywhere('adminsOtherThan', userId)).reduce((a, b) => a + b, 0) : 0;
  const refused = adminErasureRefusal(userId, actorSub, row, () => others);
  if (refused) return refused;
  if (!(await erasePerson(issuer, people, userId, erased))) return { refused: `unknown user '${userId}'`, status: 404 };
  return { erased: userId };
}

/** Why an administrator may not delete `userId`, or nothing. `others` counts the other administrators. */
function adminErasureRefusal(
  userId: string,
  actorSub: string,
  row: { role: string | null } | undefined,
  others: () => number,
): AdminErasure | undefined {
  if (!row) return { refused: `unknown user '${userId}'`, status: 404 };
  if (userId === actorSub) {
    return { refused: 'you cannot delete your own account — another administrator has to', status: 409 };
  }
  if (row.role === 'admin' && others() === 0) {
    return { refused: 'this is the last administrator — make somebody else one first', status: 409 };
  }
  return undefined;
}

/** A person's role, as the store holding them has it. */
export function roleOf(sql: SqlExec, userId: string): { role: string | null } | undefined {
  return sql.exec('SELECT role FROM user WHERE id = ?', userId).toArray()[0] as { role: string | null } | undefined;
}

/**
 * Make `userId` this issuer's administrator, with their address taken as verified: the first
 * administrator's seat at setup (`seedAdmin` in `auth-do.ts`). Whether a row was there to change.
 */
export function makeAdministrator(sql: SqlExec, userId: string): boolean {
  return sql.exec("UPDATE user SET role = 'admin', email_verified = 1 WHERE id = ? RETURNING id", userId).toArray().length > 0;
}

/** How many administrators this store holds besides `userId`. */
export function adminsOtherThan(sql: SqlExec, userId: string): number {
  return (sql.exec("SELECT count(*) AS n FROM user WHERE role = 'admin' AND id != ?", userId).toArray()[0] as { n: number }).n;
}

interface VerificationRow {
  id: string;
  identifier: string;
  value: string;
}

/** A key whose VALUE is the person's id: a password reset (Better Auth's), an invitation. Only these —
 *  a bare value is no proof of ownership elsewhere: a phone attempt's value is the word `attempt`. */
const ID_VALUE_KEYS = ['reset-password:', 'account-invite:'];
/** A key a flow builds from the person's id alone. */
const ID_KEYS = ['invite-password:', 'phone-enrollment:', 'phone-send:'];
/**
 * A key a flow builds from the person's id and trailing counters. The id is compared whole and the
 * pattern covers only the counters, so no character an id may hold (a colon, a line break) can
 * shift where it ends: `phone-attempt:a:` followed by `1:5:0` is the person `a:1`, not `a`.
 */
const COUNTED_KEYS: [prefix: string, counters: RegExp][] = [
  ['phone-attempt:', /^\d+:\d+$/],
  ['bankid-email-skip:', /^\d+$/],
];

/** The person named in a row's JSON value: a GitHub address step, a BankID email step or order, an OAuth link. */
function jsonOwner(value: string): unknown[] {
  if (!value.startsWith('{')) return [];
  try {
    const v = JSON.parse(value) as { userId?: unknown; linkUserId?: unknown; link?: { userId?: unknown } };
    return [v.userId, v.linkUserId, v.link?.userId];
  } catch {
    return [];
  }
}

function owns(row: VerificationRow, userId: string): boolean {
  if (row.value === userId && ID_VALUE_KEYS.some((prefix) => row.identifier.startsWith(prefix))) return true;
  if (ID_KEYS.some((prefix) => row.identifier === `${prefix}${userId}`)) return true;
  for (const [prefix, counters] of COUNTED_KEYS) {
    const start = `${prefix}${userId}:`;
    if (row.identifier.startsWith(start) && counters.test(row.identifier.slice(start.length))) return true;
  }
  return jsonOwner(row.value).includes(userId);
}

/** A store's verification rows that are the person's, and the steps among them whose followers may sit elsewhere. */
export interface OwnedVerifications {
  ids: string[];
  /** The identifiers of owned GitHub address and BankID email steps: `eraseVerifications` finds what hangs off them. */
  steps: string[];
}

/**
 * The `verification` rows in this store that are this person's, by row id. `instr` only narrows
 * the read to rows that mention the id somewhere — raw, or as JSON writes it inside a string, since
 * an imported id may hold a `"` or a `\`; `owns` is the decision, and it compares whole values. Then
 * the rows that never name the person: a phone challenge, keyed by one of their `sessions`.
 *
 * The rows hanging off an owned step — a GitHub address proof (its JSON names the step's key), a
 * BankID email challenge and its send counters (keyed by the step's token digest) — are found by
 * `eraseVerifications` from the step's identifier: on a partitioned issuer each row is placed by
 * its own identifier (`partition-route.ts`), so a follower need not be in the step's partition.
 */
export function verificationsOf(sql: SqlExec, userId: string, sessions: readonly string[]): OwnedVerifications {
  const owned = (
    sql
      .exec(
        'SELECT id, identifier, value FROM verification WHERE instr(value, ?) > 0 OR instr(value, ?) > 0 OR instr(identifier, ?) > 0',
        userId,
        JSON.stringify(userId).slice(1, -1),
        userId,
      )
      .toArray() as unknown as VerificationRow[]
  ).filter((row) => owns(row, userId));
  const ids = owned.map((row) => row.id);
  for (const id of sessions) ids.push(...byIdentifier(sql, `phone-challenge:${id}`));
  const steps = owned
    .map((row) => row.identifier)
    .filter((identifier) => identifier.startsWith('github-email:') || identifier.startsWith('bankid-email:'));
  return { ids: [...new Set(ids)], steps };
}

const byIdentifier = (sql: SqlExec, identifier: string): string[] =>
  (sql.exec('SELECT id FROM verification WHERE identifier = ?', identifier).toArray() as { id: string }[]).map((r) => r.id);

/** Delete the rows `verificationsOf` found, and those in this store that hang off its `steps`. */
export function eraseVerifications(sql: SqlExec, ids: readonly string[], steps: readonly string[]): void {
  const gone = new Set(ids);
  for (const step of steps) {
    if (step.startsWith('github-email:')) {
      const proofs = sql
        .exec("SELECT id, identifier, value FROM verification WHERE substr(identifier, 1, 19) = 'github-email-proof:' AND instr(value, ?) > 0", step)
        .toArray() as unknown as VerificationRow[];
      for (const proof of proofs) {
        try {
          if ((JSON.parse(proof.value) as { pendingKey?: unknown }).pendingKey === step) gone.add(proof.id);
        } catch {
          /* not a proof this step wrote */
        }
      }
    }
    if (step.startsWith('bankid-email:')) {
      const hash = step.slice('bankid-email:'.length);
      for (const id of byIdentifier(sql, `bankid-email-challenge:${hash}`)) gone.add(id);
      const sends = `bankid-email-sends:${hash}:`;
      for (const { id } of sql.exec('SELECT id FROM verification WHERE substr(identifier, 1, ?) = ?', sends.length, sends).toArray() as {
        id: string;
      }[]) {
        gone.add(id);
      }
    }
  }
  for (const id of gone) sql.exec('DELETE FROM verification WHERE id = ?', id);
}
