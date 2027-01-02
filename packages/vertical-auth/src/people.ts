/**
 * People owned by ANOTHER app of the same tenant: the dependent's half of the person contract
 * (`identity.person@1`, `@substrat-run/contracts`).
 *
 * A vertical normally owns who is in its scope: an owner claims the seat, members are invited,
 * and the identity directory maps each login to a principal. A DEPENDENT vertical, a plugin of
 * another app, owns none of that. The other app, the MASTER, decides who exists and what they
 * hold, and this door asks it.
 *
 * The copy is LAZY. Nothing is synchronised ahead of time: the first request from a login this
 * scope has not seen asks the master who it is, by a peer call, and the answer is kept for
 * `ttlSeconds`, at most 300 (K-63). Within that time a request costs one read here and no call. After it the
 * master is asked again, so a person blocked there, or one whose roles changed, is refused or
 * re-seated here within `ttlSeconds` of the change. That number is the revocation bound.
 *
 * Three rules hold it together:
 *
 * - **The master's id is the principal.** A person is one principal in the master's scope and
 *   the same one here, so what they did in either reads as the same person.
 * - **It fails closed.** A copy past its time with a master that cannot be reached admits
 *   nobody: the answer is `unavailable`, never the stale copy.
 * - **Roles are seated per person, copies are kept per login.** Two logins of one person share
 *   one set of roles, so one of them moving away takes nothing from the other.
 *
 * What is kept is a login's `sub`, principal and status, and a person's seated roles. The answer
 * carries no name and no address. A `sub` is still the issuer's identifier for a person, and a row
 * outlives its expiry, so erasing a person has to remove their rows here too. When the master erases
 * a person, the platform asks this door to (`erasePerson`, K-63).
 *
 * A person's NAME and ADDRESS are the contract's second question (`personProfileInput`), asked when
 * a wiring names it (`profile`), each time an admitted person's answer is renewed. The door keeps the
 * answer beside the login rows, in the platform's store and never the vertical's own tables: the
 * profile copy of K-63, which the same erasure removes. Module code reads it through the scope host
 * (`ctx.personProfile`) and has no way to write it. It is not authorisation. A master that does not
 * answer it leaves the copy as it was and lets the person in all the same.
 */
import {
  PEOPLE_TTL_SECONDS,
  errorCodeOf,
  keptPeopleSeconds,
  personResolveOutput,
  principalId,
  personProfileOutput,
  type PersonErasure,
  type PersonProfile,
  type PersonProfileInput,
  type PersonResolveInput,
  type PersonResolveOutput,
  type PersonStatus,
  type PrincipalId,
} from '@substrat-run/contracts';
import type { RegistrySql } from './site-registry.js';
import type { IdentityStub } from './identity-do.js';
import type { AuthSubject } from './provider.js';

/**
 * How long an answer from the master is kept: the bound on how late a block or a role change lands.
 * The contract's own (K-63), re-exported where the door's callers have always found it.
 */
export { PEOPLE_TTL_SECONDS };

/** Why a signed-in login is not let in. */
export type PersonRefusal =
  /** The master has nobody for this login. */
  | 'unknown'
  /** The master knows them and they have not arrived there yet. */
  | 'invited'
  /** The master refuses them. */
  | 'blocked'
  /** The copy is past its time and the master did not answer. */
  | 'unavailable'
  /**
   * The copy is past its time and the platform cannot tell which instance of the master to ask:
   * the tenant runs several and none is bound, or the bound one is gone (#3436). A configuration
   * gap a tenant admin settles, not an outage, so it is not `unavailable` and a retry does not help.
   */
  | 'master-conflict';

export type PersonAnswer =
  | { admitted: true; principal: PrincipalId }
  | { admitted: false; reason: PersonRefusal };

/** What is kept per login: who the master said it is, until when. */
export interface LoginCopy {
  /** The person's principal, or null for a login the master has nobody for. */
  principal: string | null;
  status: PersonStatus | 'unknown';
  /** ISO 8601. The copy answers until this instant and not after. */
  expiresAt: string;
}

/**
 * What is kept per login for calls one install of the master made (D-96): its answer, roles
 * included, since those roles are held for each call and seated nowhere.
 */
export interface CallLoginCopy extends LoginCopy {
  /** This app's own role keys, as {@link PeopleDeps.roles} mapped the install's answer. */
  roles: string[];
}

/** Where the copies live: the identity directory hosted, a SQLite file on a dev server. */
export interface PeopleStore {
  login(scopeId: string, sub: string): Promise<LoginCopy | null>;
  saveLogin(scopeId: string, sub: string, copy: LoginCopy): Promise<void>;
  /** D-96: the copy kept from `install`'s answers about this login, for its calls. */
  callLogin(scopeId: string, install: string, sub: string): Promise<CallLoginCopy | null>;
  saveCallLogin(scopeId: string, install: string, sub: string, copy: CallLoginCopy): Promise<void>;
  /** The roles this door seated for a person, in this vertical's own keys. */
  seated(scopeId: string, principal: string): Promise<string[]>;
  saveSeated(scopeId: string, principal: string, roles: string[]): Promise<void>;
  /**
   * Remove a person's login rows and seat row in this scope (K-63, an erasure at the master), and
   * answer how many of each went. Safe to repeat: a second call removes nothing.
   */
  forget(scopeId: string, principal: string): Promise<PersonErasure>;
  /** Record that the master erased this person here (K-63). Kept: it is what refuses a late write. */
  markErased(scopeId: string, principal: string): Promise<void>;
  /** Whether the master erased this person here. */
  isErased(scopeId: string, principal: string): Promise<boolean>;
  /** The platform's copy of a person's profile here (K-63), or null when none is kept. */
  profile(scopeId: string, principal: string): Promise<PersonProfile | null>;
  /** Keep the master's latest answer for a person, or remove the copy when it is null. */
  saveProfile(scopeId: string, principal: string, profile: PersonProfile | null): Promise<void>;
}

export interface PeopleDeps {
  /** The master's resolve operation, by peer call. A throw is the master not answering. */
  resolve(login: PersonResolveInput): Promise<unknown>;
  /**
   * The master's profile operation, by peer call (K-63): asked about a person it let in, each time
   * their answer is renewed, and kept as the platform's profile copy. Absent, no copy is kept.
   */
  profile?(person: PersonProfileInput): Promise<unknown>;
  store: PeopleStore;
  /** Map the master's role keys onto this vertical's own. A key it does not name maps to nothing. */
  roles(masterRoles: readonly string[]): readonly string[];
  /**
   * Bind the login to the principal in this scope's identity directory. Safe to repeat. `false` where the directory
   * refused it, because the person is erased in the scope: the admission then ends with nothing written.
   */
  bind(sub: string, principal: PrincipalId): Promise<void | boolean>;
  /** Assign and unassign this vertical's roles for the principal in this scope. Safe to repeat. */
  seat(principal: PrincipalId, change: { add: string[]; remove: string[] }): Promise<void>;
  /**
   * Remove every binding of a login to the principal in this scope. Used to take back an admission
   * that raced an erasure (K-63); without it, such an admission throws rather than leave the person.
   */
  unbind?(principal: PrincipalId): Promise<void>;
  /** The door's clock, injected so a test moves time instead of waiting for it. */
  now(): Date;
  /**
   * How long an answer is kept. Defaults to {@link PEOPLE_TTL_SECONDS}, and is never more (K-63):
   * a longer value is clamped to it, so no wiring lengthens the revocation bound.
   */
  ttlSeconds?: number;
  /** Told when the master did not answer, or answered something that is not the contract. */
  onUnavailable?(error: unknown): void;
  /** Told when the master did not answer the profile question. The person is let in all the same. */
  onProfileUnavailable?(error: unknown): void;
}

const answerOf = (copy: LoginCopy): PersonAnswer => {
  if (copy.status === 'active' && copy.principal !== null) {
    return { admitted: true, principal: copy.principal as PrincipalId };
  }
  return { admitted: false, reason: copy.status === 'active' ? 'unknown' : copy.status };
};

/**
 * Who this login is here, from the copy while it is fresh and from the master otherwise.
 *
 * On a fresh answer the person's roles are brought to what the master now says, the login is
 * bound, and both are recorded, in that order: a failure part-way leaves the old record, so the
 * next request asks again and repeats steps that are safe to repeat.
 *
 * A person the master erased here (K-63) is refused and nothing is written for them. That is
 * checked before the writes, by the bind itself, and again after them: an erasure that lands while this admission is
 * writing is followed by the admission taking back what it wrote, roles included, so no erased
 * person's login, binding or seat outlives either order.
 */
export async function admitPerson(deps: PeopleDeps, scopeId: string, login: PersonResolveInput): Promise<PersonAnswer> {
  const now = deps.now().getTime();
  const held = await deps.store.login(scopeId, login.sub);
  // Fresh, and expiring within the bound from now (K-63). A copy this door writes always does; one
  // that expires later was kept under a longer setting, before the cap, and is asked about again,
  // so a change at the master lands within the bound whenever its copy was written.
  const expires = held ? Date.parse(held.expiresAt) : Number.NaN;
  if (held && expires > now && expires - now <= PEOPLE_TTL_SECONDS * 1000) return answerOf(held);

  let answer: PersonResolveOutput;
  let principal: PrincipalId | null;
  try {
    answer = personResolveOutput.parse(await deps.resolve(login));
    principal = answer.person ? principalId.parse(answer.person.id) : null;
  } catch (error) {
    deps.onUnavailable?.(error);
    // A peer call the platform refused as a conflict never reached the master (#3436).
    return { admitted: false, reason: errorCodeOf(error) === 'conflict' ? 'master-conflict' : 'unavailable' };
  }

  if (principal !== null && (await deps.store.isErased(scopeId, principal))) return { admitted: false, reason: 'unknown' };

  const status = answer.person?.status ?? 'unknown';
  if (principal !== null && answer.person) {
    // Only someone let in holds anything: a blocked or invited person is brought to no roles.
    const wanted = status === 'active' ? [...new Set(deps.roles(answer.person.roles))].sort() : [];
    const seated = await deps.store.seated(scopeId, principal);
    const add = wanted.filter((role) => !seated.includes(role));
    const remove = seated.filter((role) => !wanted.includes(role));
    // The first write of an admission. Refused, the person was erased since the check above, and no role, profile or copy
    // is written for them, so there is nothing to take back.
    if (status === 'active' && (await deps.bind(login.sub, principal)) === false) return { admitted: false, reason: 'unknown' };
    if (add.length > 0 || remove.length > 0) {
      await deps.seat(principal, { add, remove });
      await deps.store.saveSeated(scopeId, principal, wanted);
    }
    if (status === 'active') await keepProfile(deps, scopeId, principal);
  }

  const copy: LoginCopy = {
    // A login the master now has nobody for keeps the principal it was last answered as, refused all
    // the same (`answerOf` admits only `active`), so an erasure of that person still finds its `sub`.
    principal: principal ?? (held?.principal ?? null),
    status,
    expiresAt: new Date(now + keptPeopleSeconds(deps.ttlSeconds) * 1000).toISOString(),
  };
  await deps.store.saveLogin(scopeId, login.sub, copy);
  // An erasure that landed while this admission wrote: take back everything it wrote.
  if (principal !== null && (await deps.store.isErased(scopeId, principal))) {
    if (!deps.unbind) throw new Error('people: a person erased during their admission cannot be unbound by this door');
    await removePerson({ store: deps.store, seat: deps.seat, unbind: deps.unbind }, scopeId, principal);
    return { admitted: false, reason: 'unknown' };
  }
  return answerOf(copy);
}

/**
 * Renew the platform's profile copy of a person the master just let in (K-63). Before the login copy
 * is saved, so an erasure racing this admission removes it with the rest. A master that does not
 * answer, or answers off the contract, leaves the copy as it was: the profile is not authorisation.
 */
async function keepProfile(deps: PeopleDeps, scopeId: string, principal: PrincipalId): Promise<void> {
  if (!deps.profile) return;
  let profile: PersonProfile | null;
  try {
    profile = personProfileOutput.parse(await deps.profile({ id: principal })).profile;
  } catch (error) {
    deps.onProfileUnavailable?.(error);
    return;
  }
  await deps.store.saveProfile(scopeId, principal, profile);
}

/** What {@link erasePerson} needs: the store, and the scope's verbs to unseat and unbind a person. */
export interface ErasePersonDeps {
  store: PeopleStore;
  seat: PeopleDeps['seat'];
  /** Remove every binding of a login to the principal in this scope's identity directory. Safe to repeat. */
  unbind(principal: PrincipalId): Promise<void>;
}

/**
 * The master erased this person (K-63): mark them erased here, then take back the roles seated for
 * them, unbind their logins, and remove their login and seat rows, in that order. The mark comes
 * first, so an admission writing at the same time either sees it before it writes or takes its
 * writes back after (`admitPerson`). A failure part-way leaves the rows, so the platform's retry
 * finds the person and repeats steps that are safe to repeat. Answers what was removed, for the
 * erasure's receipt.
 */
export async function erasePerson(deps: ErasePersonDeps, scopeId: string, principal: PrincipalId): Promise<PersonErasure> {
  await deps.store.markErased(scopeId, principal);
  return removePerson(deps, scopeId, principal);
}

async function removePerson(deps: ErasePersonDeps, scopeId: string, principal: PrincipalId): Promise<PersonErasure> {
  const seated = await deps.store.seated(scopeId, principal);
  if (seated.length > 0) await deps.seat(principal, { add: [], remove: seated });
  await deps.unbind(principal);
  return deps.store.forget(scopeId, principal);
}

/** Why a peer call made for a person is not let in as them. */
export type DelegatedRefusal = PersonRefusal | 'not-master' | 'token-refused';

export type DelegatedAnswer =
  /** `roles`: this app's roles the person holds for this one call (D-96), seated nowhere. */
  | { admitted: true; principal: PrincipalId; scope: string[]; actor: string; roles: string[] }
  | { admitted: false; reason: DelegatedRefusal };

/** The plugin's side of a delegated peer call: who it takes its people from, and how a token is read. */
export interface DelegatedDoor {
  /** The vertical slug of the app this plugin takes its people from. */
  master: string;
  /** The issuer the plugin's own sign-ins name, as {@link admitPerson} is handed it. */
  issuer: string | null;
  /** The provider's `resolveOnBehalf`: the token's person, with its delegation, or null. */
  verify(token: string): Promise<AuthSubject | null>;
}

/**
 * Who a PEER call is made for (#3161): the master app calling this plugin as a person signed in
 * to it, with a delegated token the issuer minted on the `peer` channel.
 *
 * Only the master may make one, and that is decided before the token is read: the transport
 * names the calling vertical, so another app of the tenant holding a token of the same person is
 * refused as `not-master` without verifying anything. The token must then verify (`door.verify`,
 * which admits nothing but a `peer` delegation minted for this app), or it is `token-refused`.
 *
 * The person is then admitted on the answer of the install that made the call (D-96,
 * {@link admitForCall}): kept for that install's calls alone, binding no login and seating
 * nothing. The roles in it come back with the principal and hold for this one call; only the
 * person's own sign-in seats roles here. The token's `scope` is returned beside them and NOT
 * written anywhere: it is the caller's ceiling for this one call, the way the MCP mount applies a
 * delegated token's scope.
 *
 * `verifiedEmail` is the token's address when the token says it is verified, so a master that
 * matches a login on its verified address (as the reference does) can answer for a login it has
 * never seen here. The issuer writes `email` and `email_verified` on a peer token from its own
 * record of the account, so this is the issuer's assertion, not the actor's word. It is used ONLY
 * to ask the master who the login is. It is not a K-61 proof for admitting an invite:
 * `verifiedEmailOf` stays null for a delegated subject, and nothing that reads it changes.
 */
export async function admitDelegated(
  deps: PeopleDeps,
  scopeId: string,
  /**
   * `install`: the scope of the master that made the call (D-96), whose answers this call is admitted
   * on and kept under. `deps.resolve` must ask that same install. Absent, the one install a dev
   * server runs.
   */
  call: { token: string; callerVertical: string; install?: string },
  door: DelegatedDoor,
): Promise<DelegatedAnswer> {
  if (call.callerVertical !== door.master) return { admitted: false, reason: 'not-master' };
  const subject = await door.verify(call.token);
  if (!subject?.delegation) return { admitted: false, reason: 'token-refused' };
  const verifiedEmail = subject.emailVerified === true && subject.email ? subject.email : null;
  const answer = await admitForCall(deps, scopeId, call.install ?? '', { issuer: door.issuer, sub: subject.sub, verifiedEmail });
  if (!answer.admitted) return answer;
  return { admitted: true, principal: answer.principal, scope: subject.delegation.scope, actor: subject.delegation.actor, roles: answer.roles };
}

/** A call's admission (D-96): the person, and the roles they hold for the call. */
export type CallAnswer = { admitted: true; principal: PrincipalId; roles: string[] } | { admitted: false; reason: PersonRefusal };

/**
 * Who this login is for a call `install` made (D-96): from that install's copy while it is fresh,
 * from that install otherwise. Nothing is bound and nothing is seated: the person's roles come back
 * with the answer and hold for the one call. What one install says is never used for another's call.
 *
 * An erased person is refused and nothing is written for them, checked before the write and again
 * after it, as {@link admitPerson} does. The profile copy (K-63) is renewed as on a sign-in.
 */
export async function admitForCall(
  deps: PeopleDeps,
  scopeId: string,
  install: string,
  login: PersonResolveInput,
): Promise<CallAnswer> {
  const now = deps.now().getTime();
  const held = await deps.store.callLogin(scopeId, install, login.sub);
  const expires = held ? Date.parse(held.expiresAt) : Number.NaN;
  if (held && expires > now && expires - now <= PEOPLE_TTL_SECONDS * 1000) {
    // The roles a copy carries authorize on their own, unlike a seat the erasure took back: an erasure
    // that stopped before it removed this copy still refuses the person.
    if (held.principal !== null && (await deps.store.isErased(scopeId, held.principal))) return { admitted: false, reason: 'unknown' };
    return callAnswerOf(held);
  }

  let answer: PersonResolveOutput;
  let principal: PrincipalId | null;
  try {
    answer = personResolveOutput.parse(await deps.resolve(login));
    principal = answer.person ? principalId.parse(answer.person.id) : null;
  } catch (error) {
    deps.onUnavailable?.(error);
    return { admitted: false, reason: errorCodeOf(error) === 'conflict' ? 'master-conflict' : 'unavailable' };
  }
  if (principal !== null && (await deps.store.isErased(scopeId, principal))) return { admitted: false, reason: 'unknown' };

  const status = answer.person?.status ?? 'unknown';
  if (principal !== null && status === 'active') await keepProfile(deps, scopeId, principal);
  const copy: CallLoginCopy = {
    principal: principal ?? (held?.principal ?? null),
    status,
    expiresAt: new Date(now + keptPeopleSeconds(deps.ttlSeconds) * 1000).toISOString(),
    // Only someone let in holds anything.
    roles: status === 'active' && answer.person ? [...new Set(deps.roles(answer.person.roles))].sort() : [],
  };
  await deps.store.saveCallLogin(scopeId, install, login.sub, copy);
  // An erasure that landed while this wrote: take back what it wrote. No binding or seat was made.
  if (principal !== null && (await deps.store.isErased(scopeId, principal))) {
    await deps.store.forget(scopeId, principal);
    return { admitted: false, reason: 'unknown' };
  }
  return callAnswerOf(copy);
}

const callAnswerOf = (copy: CallLoginCopy): CallAnswer => {
  const answer = answerOf(copy);
  return answer.admitted ? { ...answer, roles: copy.roles } : answer;
};

/** The tables behind {@link sqlPeopleStore}. */
export const PEOPLE_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS person_login (scope_id TEXT NOT NULL, sub TEXT NOT NULL, principal TEXT,
    status TEXT NOT NULL, expires_at TEXT NOT NULL, PRIMARY KEY (scope_id, sub))`,
  // D-96: what each install of the master answered for its calls, roles included, seated nowhere.
  `CREATE TABLE IF NOT EXISTS person_call_login (scope_id TEXT NOT NULL, install TEXT NOT NULL, sub TEXT NOT NULL,
    principal TEXT, status TEXT NOT NULL, expires_at TEXT NOT NULL, roles TEXT NOT NULL, PRIMARY KEY (scope_id, install, sub))`,
  `CREATE TABLE IF NOT EXISTS person_seat (scope_id TEXT NOT NULL, principal TEXT NOT NULL, roles TEXT NOT NULL,
    PRIMARY KEY (scope_id, principal))`,
  // K-63: who the master erased here. Pseudonymous ids only, and kept, as a subject key's tombstone is.
  `CREATE TABLE IF NOT EXISTS person_erased (scope_id TEXT NOT NULL, principal TEXT NOT NULL, PRIMARY KEY (scope_id, principal))`,
  // K-63: the platform's profile copy, the master's latest answer to the profile question for a person
  // it let in here: their name, and their address when the master gives one. Personal data: removed
  // with their login and seat rows when the master erases them. A table made before the address gets
  // its column from `migratePeople`.
  `CREATE TABLE IF NOT EXISTS person_profile (scope_id TEXT NOT NULL, principal TEXT NOT NULL, name TEXT NOT NULL,
    email TEXT, PRIMARY KEY (scope_id, principal))`,
];

const ERASED_HERE = 'person-erased-here';

const refuseErased = (name: string, when: string): string => `CREATE TRIGGER IF NOT EXISTS ${name} BEFORE ${when} ON identity
  WHEN EXISTS (SELECT 1 FROM person_erased WHERE scope_id = NEW.scope_id AND principal = NEW.principal)
  BEGIN SELECT RAISE(ABORT, '${ERASED_HERE}'); END`;

/**
 * No login is bound to a person erased in the scope, whatever writes the row, new or changed: an app's own statement, or
 * one that says `OR IGNORE` or `OR REPLACE`. Run after {@link PEOPLE_DDL} and the owner seat's, whose tables it names, so it is in
 * neither: a directory without `person_erased` runs the seat's alone. It judges each write; erasing removes the rows from before.
 * A change of `sub` alone is not judged, so a row from before the mark could be given another login: nothing here does that.
 */
export const ERASED_LOGIN_DDL = [
  refuseErased('identity_person_erased', 'INSERT'),
  refuseErased('identity_person_erased_moved', 'UPDATE OF principal, scope_id'),
];

/** What `write` answers, or `refused` when {@link ERASED_LOGIN_DDL} stopped it. `write` binds the login before it writes anything else. */
export function unlessErased<T>(write: () => T, refused: T): T {
  try {
    return write();
  } catch (error) {
    if (error instanceof Error && error.message.includes(ERASED_HERE)) return refused;
    throw error;
  }
}

/**
 * The column {@link PEOPLE_DDL} cannot add to a `person_profile` made before the address (K-63): run
 * after it, on every start. Safe to repeat.
 */
export function migratePeople(sql: RegistrySql): void {
  const columns = [...sql.exec('PRAGMA table_info(person_profile)')].map((r) => r.name as string);
  if (!columns.includes('email')) sql.exec('ALTER TABLE person_profile ADD COLUMN email TEXT');
}

/** `PeopleStore.markErased`, for a caller that writes more in the same transaction. */
export function writeErased(sql: RegistrySql, scopeId: string, principal: string): void {
  sql.exec('INSERT INTO person_erased (scope_id, principal) VALUES (?, ?) ON CONFLICT DO NOTHING', scopeId, principal);
}

/** A {@link PeopleStore} over the directory's own SQL seam. The caller runs {@link PEOPLE_DDL} first. */
export function sqlPeopleStore(sql: RegistrySql): PeopleStore {
  return {
    async login(scopeId, sub) {
      const row = [...sql.exec('SELECT principal, status, expires_at FROM person_login WHERE scope_id = ? AND sub = ?', scopeId, sub)][0];
      if (!row) return null;
      return {
        principal: (row.principal as string | null) ?? null,
        status: row.status as LoginCopy['status'],
        expiresAt: row.expires_at as string,
      };
    },
    async saveLogin(scopeId, sub, copy) {
      sql.exec(
        `INSERT INTO person_login (scope_id, sub, principal, status, expires_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(scope_id, sub) DO UPDATE SET principal = excluded.principal, status = excluded.status, expires_at = excluded.expires_at`,
        scopeId,
        sub,
        copy.principal,
        copy.status,
        copy.expiresAt,
      );
    },
    async callLogin(scopeId, install, sub) {
      const row = [...sql.exec(
        'SELECT principal, status, expires_at, roles FROM person_call_login WHERE scope_id = ? AND install = ? AND sub = ?',
        scopeId,
        install,
        sub,
      )][0];
      if (!row) return null;
      return {
        principal: (row.principal as string | null) ?? null,
        status: row.status as LoginCopy['status'],
        expiresAt: row.expires_at as string,
        roles: JSON.parse(row.roles as string) as string[],
      };
    },
    async saveCallLogin(scopeId, install, sub, copy) {
      sql.exec(
        `INSERT INTO person_call_login (scope_id, install, sub, principal, status, expires_at, roles) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(scope_id, install, sub) DO UPDATE SET principal = excluded.principal, status = excluded.status,
           expires_at = excluded.expires_at, roles = excluded.roles`,
        scopeId,
        install,
        sub,
        copy.principal,
        copy.status,
        copy.expiresAt,
        JSON.stringify(copy.roles),
      );
    },
    async seated(scopeId, principal) {
      const row = [...sql.exec('SELECT roles FROM person_seat WHERE scope_id = ? AND principal = ?', scopeId, principal)][0];
      return row ? (JSON.parse(row.roles as string) as string[]) : [];
    },
    async saveSeated(scopeId, principal, roles) {
      sql.exec(
        `INSERT INTO person_seat (scope_id, principal, roles) VALUES (?, ?, ?)
         ON CONFLICT(scope_id, principal) DO UPDATE SET roles = excluded.roles`,
        scopeId,
        principal,
        JSON.stringify(roles),
      );
    },
    async forget(scopeId, principal) {
      const count = (table: string) =>
        Number([...sql.exec(`SELECT COUNT(*) AS n FROM ${table} WHERE scope_id = ? AND principal = ?`, scopeId, principal)][0]?.n ?? 0);
      const removed = {
        logins: count('person_login') + count('person_call_login'),
        seats: count('person_seat'),
        profiles: count('person_profile'),
      };
      sql.exec('DELETE FROM person_login WHERE scope_id = ? AND principal = ?', scopeId, principal);
      sql.exec('DELETE FROM person_call_login WHERE scope_id = ? AND principal = ?', scopeId, principal);
      sql.exec('DELETE FROM person_seat WHERE scope_id = ? AND principal = ?', scopeId, principal);
      sql.exec('DELETE FROM person_profile WHERE scope_id = ? AND principal = ?', scopeId, principal);
      return removed;
    },
    async markErased(scopeId, principal) {
      writeErased(sql, scopeId, principal);
    },
    async isErased(scopeId, principal) {
      return [...sql.exec('SELECT 1 AS erased FROM person_erased WHERE scope_id = ? AND principal = ?', scopeId, principal)].length > 0;
    },
    async profile(scopeId, principal) {
      const row = [...sql.exec('SELECT name, email FROM person_profile WHERE scope_id = ? AND principal = ?', scopeId, principal)][0];
      if (!row) return null;
      const email = row.email as string | null;
      return email === null ? { name: row.name as string } : { name: row.name as string, email };
    },
    async saveProfile(scopeId, principal, profile) {
      if (profile === null) {
        sql.exec('DELETE FROM person_profile WHERE scope_id = ? AND principal = ?', scopeId, principal);
        return;
      }
      sql.exec(
        // The whole answer replaces the copy: an address the master no longer gives is not kept.
        `INSERT INTO person_profile (scope_id, principal, name, email) VALUES (?, ?, ?, ?)
         ON CONFLICT(scope_id, principal) DO UPDATE SET name = excluded.name, email = excluded.email`,
        scopeId,
        principal,
        profile.name,
        profile.email ?? null,
      );
    },
  };
}

/** A {@link PeopleStore} over the tenant's identity DO, for a hosted plugin. */
export function identityPeopleStore(
  directory: Pick<
    IdentityStub,
    | 'personLogin'
    | 'savePersonLogin'
    | 'personCallLogin'
    | 'savePersonCallLogin'
    | 'personSeated'
    | 'savePersonSeated'
    | 'forgetPerson'
    | 'markPersonErased'
    | 'personErased'
    | 'personProfile'
    | 'savePersonProfile'
  >,
): PeopleStore {
  return {
    login: (scopeId, sub) => directory.personLogin(scopeId, sub),
    saveLogin: (scopeId, sub, copy) => directory.savePersonLogin(scopeId, sub, copy),
    callLogin: (scopeId, install, sub) => directory.personCallLogin(scopeId, install, sub),
    saveCallLogin: (scopeId, install, sub, copy) => directory.savePersonCallLogin(scopeId, install, sub, copy),
    seated: (scopeId, principal) => directory.personSeated(scopeId, principal),
    saveSeated: (scopeId, principal, roles) => directory.savePersonSeated(scopeId, principal, roles),
    forget: (scopeId, principal) => directory.forgetPerson(scopeId, principal),
    markErased: (scopeId, principal) => directory.markPersonErased(scopeId, principal),
    isErased: (scopeId, principal) => directory.personErased(scopeId, principal),
    profile: (scopeId, principal) => directory.personProfile(scopeId, principal),
    saveProfile: (scopeId, principal, profile) => directory.savePersonProfile(scopeId, principal, profile),
  };
}
