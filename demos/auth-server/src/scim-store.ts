import type { EndedHere } from './app-logouts.js';
import { wholeOrNotDone } from './erasure-mark.js';
import type { SqlExec } from './introspect.js';
import { claimKey } from './partition-claims.js';
import { randomAlphanumeric } from './partitioned-adapter.js';
import { carryingBucket, hashedBucket, type Claim } from './partition-route.js';
import type { People } from './people.js';
import { erasePerson, eraseUser } from './user-erasure.js';

/**
 * Where SCIM (`scim.ts`) reads and writes people. The protocol, its checks and its three rules stay
 * in `scim.ts`; this is only the store underneath, so the same checks run on an issuer that is one
 * object and on one whose people are in partitions (K-71), through `People` (`peopleScimStore`).
 *
 * A write is judged first, by reads, and then applied as ONE `apply` or `erase`: whatever store it
 * lands in, the person's rows change together or not at all.
 *
 * A dry run (`dryRunStore`) writes nothing. It keeps what each write would have done in memory, in
 * front of the real store, so the next operation of the same request reads it as the real run
 * would: a conflict only an earlier operation causes, a PATCH of a user an earlier POST created.
 */

/** `ban_reason` of a ban SCIM set, which is the only kind `active: true` lifts. */
export const SCIM_BAN_REASON = 'Deactivated by SCIM provisioning';

/** A person as SCIM reads them: their `user` row, their `scim_user` row if provisioned, whether a BankID is linked. */
export interface ScimPerson {
  id: string;
  email: string;
  name: string;
  created_at: number;
  updated_at: number;
  banned: number | null;
  ban_reason: string | null;
  role: string | null;
  user_name: string | null;
  external_id: string | null;
  given_name: string | null;
  family_name: string | null;
  client_id: string | null;
  bankid: boolean;
}

/** A judged write: the state it leaves. Without an `id` it is a create, and the store mints one. */
export interface ScimWrite {
  id?: string;
  name: string;
  email: string;
  /** A changed address is a claim, so it is stored unverified. A create always is. */
  emailChanged: boolean;
  user_name: string;
  external_id: string | null;
  given_name: string | null;
  family_name: string | null;
  /** The provisioning client: recorded on a create, never changed after. */
  client_id: string;
  /** A personal number to link as the person's BankID. */
  personalNumber?: string;
  /** `ban` blocks the account and ends its sign-ins; `lift` lifts a ban SCIM set. */
  active: 'keep' | 'ban' | 'lift';
  now: number;
}

export interface ScimStore {
  person(id: string): Promise<ScimPerson | undefined>;
  /** Who was provisioned under this `userName` (stored lowercased). */
  byUserName(lowered: string): Promise<string | undefined>;
  /** Everyone with this exact address. */
  byEmail(email: string): Promise<string[]>;
  /** Everyone a master gave this `externalId`, by id. */
  byExternalId(externalId: string): Promise<string[]>;
  /** Whose BankID this personal number (normalized) is. */
  byPersonalNumber(personalNumber: string): Promise<string | undefined>;
  count(): Promise<number>;
  /** Ids in creation order, for `GET /Users` without a filter. */
  page(offset: number, count: number): Promise<string[]>;
  /** Apply a judged write; answers the person's id. */
  apply(write: ScimWrite): Promise<string>;
  /** The console's erasure (`user-erasure.ts`). */
  erase(id: string): Promise<void>;
  /**
   * Run `fn` as the only write of person `id` (`People.exclusive`): a change, from its first read to
   * its last release, so it cannot interleave with another change or an erasure (`erasePerson`
   * holds the same lock). Not re-entrant: `erase` takes it itself, so it is never called inside.
   */
  exclusive<T>(id: string, fn: () => Promise<T>): Promise<T>;
}

const SELECT_USER = `SELECT u.id, u.email, u.name, u.created_at, u.updated_at, u.banned, u.ban_reason, u.role,
  s.user_name, s.external_id, s.given_name, s.family_name, s.client_id
  FROM user u LEFT JOIN scim_user s ON s.user_id = u.id`;

/** A person, as one store holds them. */
export function scimPerson(sql: SqlExec, id: string): ScimPerson | undefined {
  const row = sql.exec(`${SELECT_USER} WHERE u.id = ?`, id).toArray()[0] as unknown as Omit<ScimPerson, 'bankid'> | undefined;
  if (!row) return undefined;
  const bankid = sql.exec(`SELECT 1 FROM account WHERE user_id = ? AND provider_id = 'bankid'`, id).toArray().length > 0;
  return { ...row, bankid };
}

/** What a change of a person overwrote, read in the transaction that overwrote it. */
export interface ScimReplaced {
  email: string;
  user_name: string | null;
}

/**
 * Apply a judged write to the store holding the person, as `id` (minted by the caller for a
 * create). Synchronous; the caller owns the transaction. A change answers what it overwrote, read
 * here rather than when it was judged: another write on the same person may have landed between,
 * and the claims given back after must be the values this write replaced. A change of a person
 * who is gone (erased since it was judged) throws `ScimGone` and writes nothing.
 */
export function scimApply(sql: SqlExec, write: ScimWrite, id: string): ScimReplaced | undefined {
  let replaced: ScimReplaced | undefined;
  if (write.id === undefined) {
    sql.exec(
      `INSERT INTO user (id, name, email, email_verified, created_at, updated_at, role) VALUES (?, ?, ?, 0, ?, ?, 'user')`,
      id,
      write.name,
      write.email,
      write.now,
      write.now,
    );
    sql.exec(
      'INSERT INTO scim_user (user_id, user_name, external_id, given_name, family_name, client_id) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      write.user_name,
      write.external_id,
      write.given_name,
      write.family_name,
      write.client_id,
    );
  } else {
    replaced = sql
      .exec('SELECT u.email, s.user_name FROM user u LEFT JOIN scim_user s ON s.user_id = u.id WHERE u.id = ?', id)
      .toArray()[0] as ScimReplaced | undefined;
    if (!replaced) throw new ScimGone(`user ${id} is gone`);
    if (write.emailChanged) sql.exec('UPDATE user SET email = ?, email_verified = 0 WHERE id = ?', write.email, id);
    sql.exec('UPDATE user SET name = ?, updated_at = ? WHERE id = ?', write.name, write.now, id);
    sql.exec(
      'UPDATE scim_user SET user_name = ?, external_id = ?, given_name = ?, family_name = ? WHERE user_id = ?',
      write.user_name,
      write.external_id,
      write.given_name,
      write.family_name,
      id,
    );
  }
  if (write.personalNumber !== undefined) {
    // The row a BankID sign-in looks the person up by (`bankid-plugin.ts`).
    sql.exec(
      `INSERT INTO account (id, account_id, provider_id, user_id, created_at, updated_at) VALUES (?, ?, 'bankid', ?, ?, ?)`,
      crypto.randomUUID(),
      write.personalNumber,
      id,
      write.now,
      write.now,
    );
  }
  if (write.active === 'ban') {
    sql.exec('UPDATE user SET banned = 1, ban_reason = ?, ban_expires = NULL WHERE id = ?', SCIM_BAN_REASON, id);
    endSignIns(sql, id);
  } else if (write.active === 'lift') {
    sql.exec('UPDATE user SET banned = 0, ban_reason = NULL, ban_expires = NULL WHERE id = ?', id);
  }
  return replaced;
}

/**
 * End everything a person is signed in with: sessions, and the stored access and refresh tokens
 * the OAuth plugin issued. A JWT access token is not stored, so one already issued lives out its
 * hour; nothing new can be minted for a banned account.
 */
function endSignIns(sql: SqlExec, userId: string): void {
  // An access token references its refresh token, so it goes first.
  for (const table of ['oauth_access_token', 'oauth_refresh_token', 'session']) {
    sql.exec(`DELETE FROM ${table} WHERE user_id = ?`, userId);
  }
}

const ids = (rows: unknown[], key = 'id'): string[] => (rows as Record<string, string>[]).map((r) => r[key]!);

/*
 * The reads and the write above, as person operations (`person-ops.ts`): each over the store
 * holding the person, which on a partitioned issuer is the partition a claim or an id names.
 */

export const scimByUserName = (sql: SqlExec, lowered: string): string | undefined =>
  (sql.exec('SELECT user_id FROM scim_user WHERE user_name = ?', lowered).toArray()[0] as { user_id: string } | undefined)?.user_id;

export const scimByEmail = (sql: SqlExec, email: string): string[] => ids(sql.exec('SELECT id FROM user WHERE email = ?', email).toArray());

export const scimByExternalId = (sql: SqlExec, externalId: string): string[] =>
  ids(sql.exec('SELECT user_id FROM scim_user WHERE external_id = ? ORDER BY user_id', externalId).toArray(), 'user_id');

export const scimByPersonalNumber = (sql: SqlExec, personalNumber: string): string | undefined =>
  (sql.exec(`SELECT user_id FROM account WHERE provider_id = 'bankid' AND account_id = ?`, personalNumber).toArray()[0] as { user_id: string } | undefined)
    ?.user_id;

export const userCount = (sql: SqlExec): number => (sql.exec('SELECT count(*) AS n FROM user').toArray()[0] as { n: number }).n;

/** The first `n` people in creation order, as `GET /Users` pages them. */
export const scimPage = (sql: SqlExec, n: number): { id: string; created_at: number }[] =>
  sql.exec('SELECT id, created_at FROM user ORDER BY created_at, id LIMIT ?', n).toArray() as { id: string; created_at: number }[];

/** A write lost a race: between its judging and its applying, somebody else took one of its values. */
export class ScimConflict extends Error {}

/** A change lost a race to an erasure: the person was there when it was judged and is gone now. */
export class ScimGone extends Error {}

const byCreation = (a: { id: string; created_at: number }, b: { id: string; created_at: number }) =>
  a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Everyone `people` reaches. On an issuer that is one object every operation runs on its own SQLite,
 * one transaction each, as SCIM always has. Where its people are in partitions (K-71):
 *
 * - a person is found by their id, by the claim on their address or their `userName`
 *   (`scim-user-name`), or by their BankID's (`provider-account`, `bankid:<number>`);
 * - an `externalId` (not unique) and the unfiltered list ask every partition;
 * - a create is placed by its address, a BankID-only person by their placeholder's, and takes its
 *   claims before its rows are written, giving them back if the write fails; a change takes the
 *   new values' claims first and gives the old ones back after;
 * - an erasure is `erasePerson`'s.
 *
 * A deactivation and an erasure delete the sessions in SQL, where nothing else sees them go, so each
 * notes the person in `ended` for their apps to be told: with the apps read before the rows went, and as
 * soon as they have gone, since the clean-up after them can fail and a retry finds nothing to end.
 */
export function peopleScimStore(
  people: People,
  issuer: { sql: SqlExec; transaction: <T>(fn: () => T) => T; ended?: EndedHere },
): ScimStore {
  const { ended } = issuer;
  /** Read whose apps to tell; the answer notes the person shut out. */
  const shuttingOut = async (id: string) => {
    const clients = await ended?.clientsOf(id);
    return async () => { await ended?.personEnded(id, clients); };
  };
  const store: ScimStore = {
    person: (id) => people.ofUser(id, 'scimPerson', id),
    byUserName: (lowered) => people.ofClaim('scim-user-name', lowered, 'scimByUserName', lowered),
    byEmail: async (email) => (await people.ofClaim('email', email, 'scimByEmail', email)) ?? [],
    byExternalId: async (externalId) => (await people.everywhere('scimByExternalId', externalId)).flat().sort(),
    byPersonalNumber: (personalNumber) => people.ofClaim('provider-account', `bankid:${personalNumber}`, 'scimByPersonalNumber', personalNumber),
    count: async () => (await people.everywhere('userCount')).reduce((a, b) => a + b, 0),
    page: async (offset, count) =>
      (await people.everywhere('scimPage', offset + count))
        .flat()
        .sort(byCreation)
        .slice(offset, offset + count)
        .map((r) => r.id),
    async apply(write) {
      const shutOut = write.active === 'ban' && write.id !== undefined ? await shuttingOut(write.id) : undefined;
      if (people.inOneObject) {
        const id = write.id ?? crypto.randomUUID();
        await people.ofUser(id, 'scimApply', write, id);
        await shutOut?.();
        return id;
      }
      const id = write.id ?? carryingBucket(await hashedBucket(write.email), randomAlphanumeric());
      const before = write.id === undefined ? undefined : await store.person(write.id);
      const wanted: [Claim, string][] = [];
      if (!before || write.emailChanged) wanted.push(['email', write.email]);
      if (!before || before.user_name !== write.user_name) wanted.push(['scim-user-name', write.user_name]);
      if (write.personalNumber !== undefined) wanted.push(['provider-account', `bankid:${write.personalNumber}`]);
      // Only a claim this write wrote is its to give back: one this person already held stays
      // theirs, and one another person holds is refused, in their partition or this one.
      const taken: [Claim, string][] = [];
      let replaced: ScimReplaced | undefined;
      try {
        for (const [kind, value] of wanted) {
          const answer = await people.claim(kind, value, id);
          if (!answer) throw new ScimConflict(`${kind} is held by another account`);
          if (answer === 'taken') taken.push([kind, value]);
        }
        replaced = await people.ofUser(id, 'scimApply', write, id);
        await shutOut?.();
      } catch (error) {
        for (const [kind, value] of taken) await people.release(kind, value, id);
        // The partition's own unique index refused a value a concurrent write took after both judged it free.
        if (!(error instanceof ScimConflict) && /UNIQUE constraint failed/.test(String((error as Error)?.message))) {
          throw new ScimConflict('a value is held by another account');
        }
        throw error;
      }
      // What this write overwrote, as it found it: another change of the same person may have landed
      // since `before` was read, and the value it left is the one this write replaced.
      if (replaced && write.emailChanged && claimKey('email', replaced.email) !== claimKey('email', write.email)) {
        await people.release('email', replaced.email, id);
      }
      if (replaced?.user_name && replaced.user_name !== write.user_name) await people.release('scim-user-name', replaced.user_name, id);
      return id;
    },
    async erase(id) {
      const shutOut = await shuttingOut(id);
      if (!people.inOneObject) return void (await erasePerson(issuer, people, id, shutOut));
      wholeOrNotDone('deletion over SCIM', () => issuer.transaction(() => eraseUser(issuer.sql, id)));
      await shutOut();
    },
    exclusive: (id, fn) => people.exclusive(id, fn),
  };
  return store;
}

/** The person a judged write leaves, as a dry run keeps them. */
function afterWrite(write: ScimWrite, id: string, before: ScimPerson | undefined): ScimPerson {
  const banned = write.active === 'ban' ? 1 : write.active === 'lift' ? 0 : (before?.banned ?? null);
  const ban_reason = write.active === 'ban' ? SCIM_BAN_REASON : write.active === 'lift' ? null : (before?.ban_reason ?? null);
  return {
    id,
    email: write.email,
    name: write.name,
    created_at: before?.created_at ?? write.now,
    updated_at: write.now,
    banned,
    ban_reason,
    role: before?.role ?? 'user',
    user_name: write.user_name,
    external_id: write.external_id,
    given_name: write.given_name,
    family_name: write.family_name,
    client_id: before?.client_id ?? write.client_id,
    bankid: (before?.bankid ?? false) || write.personalNumber !== undefined,
  };
}

/**
 * `real`, with every write kept in memory instead: a dry run. A person this request wrote is read
 * from here, as the write left them (gone, if erased); everyone else from `real`. Lists are read
 * from `real` alone: no request both writes and lists.
 */
export function dryRunStore(real: ScimStore): ScimStore {
  /** A person this request wrote: as the write left them, or `null` once erased. */
  const written = new Map<string, ScimPerson | null>();
  const pnrs = new Map<string, string>();
  const live = () => [...written.values()].filter((p): p is ScimPerson => p !== null);
  /** `real`'s answer, less anybody this request wrote, whose state is here. */
  const unwritten = (found: (string | undefined)[]) => found.filter((id): id is string => id !== undefined && !written.has(id));
  const person = async (id: string) => (written.has(id) ? (written.get(id) ?? undefined) : real.person(id));
  return {
    person,
    byUserName: async (lowered) => live().find((p) => p.user_name === lowered)?.id ?? unwritten([await real.byUserName(lowered)])[0],
    byEmail: async (email) => [...live().filter((p) => p.email === email).map((p) => p.id), ...unwritten(await real.byEmail(email))],
    byExternalId: async (externalId) =>
      [...live().filter((p) => p.external_id === externalId).map((p) => p.id), ...unwritten(await real.byExternalId(externalId))].sort(),
    byPersonalNumber: async (personalNumber) => {
      const mine = pnrs.get(personalNumber);
      if (mine !== undefined && written.get(mine)) return mine;
      const theirs = await real.byPersonalNumber(personalNumber);
      // A linked number stays with its person until they are erased.
      return theirs !== undefined && written.get(theirs) !== null ? theirs : undefined;
    },
    count: () => real.count(),
    page: (offset, count) => real.page(offset, count),
    apply: async (write) => {
      const id = write.id ?? crypto.randomUUID();
      written.set(id, afterWrite(write, id, write.id === undefined ? undefined : await person(write.id)));
      if (write.personalNumber !== undefined) pnrs.set(write.personalNumber, id);
      return id;
    },
    erase: async (id) => {
      written.set(id, null);
    },
    // A dry run writes nothing, so it races nobody.
    exclusive: (_id, fn) => fn(),
  };
}
