/**
 * The dependent's half of the person contract, against a real SQLite through the directory's
 * `exec` seam: what a login is answered from, when the master is asked, and what a changed
 * answer does to the roles a person holds here.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { substratError, type PersonResolveInput, type PersonResolveOutput } from '@substrat-run/contracts';
import {
  PEOPLE_DDL,
  PEOPLE_TTL_SECONDS,
  admitDelegated,
  admitPerson,
  erasePerson,
  migratePeople,
  sqlPeopleStore,
  type DelegatedDoor,
  type PeopleDeps,
} from '../src/people.js';
import type { AuthSubject } from '../src/provider.js';
import type { RegistrySql } from '../src/site-registry.js';

const SCOPE = '01SCOPENOTES';
const BJORN = '01JZ0000000000000000BJ0RN0';
const login = (sub: string): PersonResolveInput => ({ issuer: 'https://issuer.test', sub, verifiedEmail: `${sub}@example.com` });

function sqlOver(db: InstanceType<typeof Database>): RegistrySql {
  return {
    exec(query, ...params) {
      const stmt = db.prepare(query);
      if (stmt.reader) return stmt.all(...params) as Record<string, unknown>[];
      stmt.run(...params);
      return [];
    },
  };
}

/** A master whose answer and reachability a test sets, and a record of what the door did. */
function world() {
  const db = new Database(':memory:');
  for (const stmt of PEOPLE_DDL) db.exec(stmt);
  const state = {
    now: Date.UTC(2026, 10, 13),
    answer: { person: { id: BJORN, status: 'active', roles: ['member'] } } as unknown,
    down: false,
    ambiguous: false,
    asked: 0,
    inputs: [] as PersonResolveInput[],
    bound: [] as string[],
    seats: [] as { add: string[]; remove: string[] }[],
  };
  const deps: PeopleDeps = {
    resolve: async (input) => {
      state.asked += 1;
      state.inputs.push(input);
      if (state.down) throw new Error('master unreachable');
      // What `peerClient` throws for the router's 409: the tenant runs several masters and binds none.
      if (state.ambiguous) throw substratError('conflict', 'a call cannot pick one; bind the instance first');
      return state.answer;
    },
    store: sqlPeopleStore(sqlOver(db)),
    roles: (master) => master.flatMap((role) => (role === 'member' ? ['writer'] : role === 'guest' ? ['reader'] : [])),
    bind: async (sub, principal) => void state.bound.push(`${sub}=${principal}`),
    seat: async (_principal, change) => void state.seats.push(change),
    now: () => new Date(state.now),
  };
  const later = (seconds: number) => void (state.now += seconds * 1000);
  const rows = () => ({
    logins: db.prepare('SELECT scope_id, sub, principal, status, expires_at FROM person_login').all(),
    seats: db.prepare('SELECT scope_id, principal, roles FROM person_seat').all(),
  });
  return { state, deps, later, rows };
}

let w: ReturnType<typeof world>;
beforeEach(() => {
  w = world();
});

describe('admitPerson', () => {
  it('asks the master once, seats the mapped roles, and answers from the copy until it expires', async () => {
    expect(await admitPerson(w.deps, SCOPE, login('bjorn'))).toEqual({ admitted: true, principal: BJORN });
    expect(w.state.bound).toEqual([`bjorn=${BJORN}`]);
    expect(w.state.seats).toEqual([{ add: ['writer'], remove: [] }]);

    w.later(PEOPLE_TTL_SECONDS - 1);
    expect(await admitPerson(w.deps, SCOPE, login('bjorn'))).toEqual({ admitted: true, principal: BJORN });
    expect(w.state.asked).toBe(1);

    w.later(1);
    await admitPerson(w.deps, SCOPE, login('bjorn'));
    expect(w.state.asked).toBe(2);
    // Nothing changed at the master, so nothing is seated again.
    expect(w.state.seats).toHaveLength(1);
  });

  // K-63: a dependency may shorten the kept time and never lengthen it, whatever its wiring asks.
  it.each<[string, number, number]>([
    ['600 s is kept 300', 600, PEOPLE_TTL_SECONDS],
    ['60 s is kept 60', 60, 60],
  ])('a wiring asking %s', async (_name, asked, kept) => {
    const deps = { ...w.deps, ttlSeconds: asked };
    await admitPerson(deps, SCOPE, login('bjorn'));
    w.later(kept - 1);
    await admitPerson(deps, SCOPE, login('bjorn'));
    expect(w.state.asked).toBe(1);
    w.later(1);
    await admitPerson(deps, SCOPE, login('bjorn'));
    expect(w.state.asked).toBe(2);
  });

  it('a copy kept under a longer setting, before the cap, is asked about again', async () => {
    await w.deps.store.saveLogin(SCOPE, 'bjorn', {
      principal: BJORN, status: 'active', expiresAt: new Date(w.state.now + 600_000).toISOString(),
    });
    w.state.answer = { person: { id: BJORN, status: 'blocked', roles: [] } };
    expect(await admitPerson(w.deps, SCOPE, login('bjorn'))).toEqual({ admitted: false, reason: 'blocked' });
    expect(w.state.asked).toBe(1);
  });

  it.each<[string, PersonResolveOutput, 'blocked' | null, { add: string[]; remove: string[] }]>([
    ['blocked', { person: { id: BJORN, status: 'blocked', roles: ['member'] } }, 'blocked', { add: [], remove: ['writer'] }],
    ['a changed role', { person: { id: BJORN, status: 'active', roles: ['guest'] } }, null, { add: ['reader'], remove: ['writer'] }],
    ['no role the door maps', { person: { id: BJORN, status: 'active', roles: ['auditor'] } }, null, { add: [], remove: ['writer'] }],
  ])('a person the master now answers as %s is re-seated at the next refresh', async (_name, answer, refusal, change) => {
    await admitPerson(w.deps, SCOPE, login('bjorn'));
    w.state.answer = answer;
    w.later(PEOPLE_TTL_SECONDS);

    expect(await admitPerson(w.deps, SCOPE, login('bjorn'))).toEqual(
      refusal ? { admitted: false, reason: refusal } : { admitted: true, principal: BJORN },
    );
    expect(w.state.seats.at(-1)).toEqual(change);
  });

  it('fails closed: a copy past its time with no answer admits nobody, and keeps what was seated', async () => {
    await admitPerson(w.deps, SCOPE, login('bjorn'));
    w.state.down = true;
    w.later(PEOPLE_TTL_SECONDS);

    expect(await admitPerson(w.deps, SCOPE, login('bjorn'))).toEqual({ admitted: false, reason: 'unavailable' });
    expect(w.state.seats).toHaveLength(1);

    // The master is back: the same person is let in again without anything being re-seated.
    w.state.down = false;
    expect(await admitPerson(w.deps, SCOPE, login('bjorn'))).toEqual({ admitted: true, principal: BJORN });
    expect(w.state.seats).toHaveLength(1);
  });

  it.each<[string, PersonResolveOutput, 'unknown' | 'invited']>([
    ['nobody', { person: null }, 'unknown'],
    ['an invited person', { person: { id: BJORN, status: 'invited', roles: ['member'] } }, 'invited'],
  ])('%s is refused, bound to nothing, and not asked about again inside the time', async (_name, answer, reason) => {
    w.state.answer = answer;
    expect(await admitPerson(w.deps, SCOPE, login('dan'))).toEqual({ admitted: false, reason });
    expect(await admitPerson(w.deps, SCOPE, login('dan'))).toEqual({ admitted: false, reason });
    expect(w.state).toMatchObject({ asked: 1, bound: [], seats: [] });
  });

  it.each([
    ['not the contract', { person: { id: BJORN, status: 'suspended', roles: [] } }],
    ['an id that is no principal', { person: { id: 'bjorn', status: 'active', roles: [] } }],
  ])('an answer that is %s is the master not answering', async (_name, answer) => {
    w.state.answer = answer;
    expect(await admitPerson(w.deps, SCOPE, login('bjorn'))).toEqual({ admitted: false, reason: 'unavailable' });
    expect(w.state.bound).toEqual([]);
  });

  // K-63: the name is the platform's copy, renewed with the answer, and never authorisation.
  it('keeps the master\'s answer to the profile question, and lets the person in when it fails', async () => {
    let profile: unknown = { profile: { name: 'Björn', email: 'bjorn@example.com' } };
    const deps: PeopleDeps = {
      ...w.deps,
      profile: async () => {
        if (profile instanceof Error) throw profile;
        return profile;
      },
    };
    await admitPerson(deps, SCOPE, login('bjorn'));
    expect(await w.deps.store.profile(SCOPE, BJORN)).toEqual({ name: 'Björn', email: 'bjorn@example.com' });

    profile = new Error('master did not answer for a name');
    w.later(PEOPLE_TTL_SECONDS);
    expect(await admitPerson(deps, SCOPE, login('bjorn'))).toEqual({ admitted: true, principal: BJORN });
    expect(await w.deps.store.profile(SCOPE, BJORN)).toEqual({ name: 'Björn', email: 'bjorn@example.com' });

    // The copy is the master's latest answer: an address it no longer gives is not kept.
    profile = { profile: { name: 'Björn' } };
    w.later(PEOPLE_TTL_SECONDS);
    await admitPerson(deps, SCOPE, login('bjorn'));
    expect(await w.deps.store.profile(SCOPE, BJORN)).toEqual({ name: 'Björn' });

    profile = { profile: null };
    w.later(PEOPLE_TTL_SECONDS);
    await admitPerson(deps, SCOPE, login('bjorn'));
    expect(await w.deps.store.profile(SCOPE, BJORN)).toBeNull();
  });

  it('gives a profile table made before the address its column, once', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE person_profile (scope_id TEXT NOT NULL, principal TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (scope_id, principal))');
    db.prepare("INSERT INTO person_profile VALUES ('s', 'p', 'Björn')").run();
    for (const stmt of PEOPLE_DDL) db.exec(stmt);
    migratePeople(sqlOver(db));
    migratePeople(sqlOver(db));
    expect(db.prepare('SELECT name, email FROM person_profile').all()).toEqual([{ name: 'Björn', email: null }]);
  });

  it('seats a person once for two logins', async () => {
    await admitPerson(w.deps, SCOPE, login('bjorn'));
    expect(await admitPerson(w.deps, SCOPE, login('bjorn-work'))).toEqual({ admitted: true, principal: BJORN });
    expect(w.state.bound).toEqual([`bjorn=${BJORN}`, `bjorn-work=${BJORN}`]);
    expect(w.state.seats).toHaveLength(1);
  });
});

describe('admitDelegated', () => {
  /** A token the plugin's `resolveOnBehalf` read: Björn, the master acting for him within `scope`. */
  const delegated: AuthSubject = {
    sub: 'bjorn',
    email: 'bjorn@example.com',
    emailVerified: true,
    name: 'Björn',
    delegation: { actor: 'todo-client', scope: ['notes:read'] },
  };
  const door = (subject: AuthSubject | null): DelegatedDoor & { verified: string[] } => {
    const verified: string[] = [];
    return { master: 'todo', issuer: 'https://issuer.test', verified, verify: async (token) => (verified.push(token), subject) };
  };
  const call = { token: 'peer-token', callerVertical: 'todo' };

  it('admits the person the master answers for, with the scope as a cap that is written nowhere', async () => {
    expect(await admitDelegated(w.deps, SCOPE, call, door(delegated))).toEqual({
      admitted: true,
      principal: BJORN,
      scope: ['notes:read'],
      actor: 'todo-client',
      roles: ['writer'],
    });
    // A login never seen here reaches the master with the address the issuer verified.
    expect(w.state.inputs).toEqual([{ issuer: 'https://issuer.test', sub: 'bjorn', verifiedEmail: 'bjorn@example.com' }]);
  });

  it.each<[string, Partial<AuthSubject>]>([
    ['unverified', { emailVerified: false }],
    ['not asserted either way', { emailVerified: undefined }],
    ['absent', { email: null }],
  ])('asks the master with no address when the token\'s is %s', async (_name, over) => {
    await admitDelegated(w.deps, SCOPE, call, door({ ...delegated, ...over }));
    expect(w.state.inputs).toEqual([{ issuer: 'https://issuer.test', sub: 'bjorn', verifiedEmail: null }]);
  });

  it('binds no login and seats nothing, and keeps each install\'s answer for its own calls alone (D-96)', async () => {
    const ANNA = '01JZ0000000000000000ANNA00';
    const at = (install: string) => admitDelegated(w.deps, SCOPE, { ...call, install }, door(delegated));
    expect(await at('install-a')).toMatchObject({ admitted: true, principal: BJORN, roles: ['writer'] });
    expect([w.state.bound, w.state.seats, w.rows()]).toEqual([[], [], { logins: [], seats: [] }]);
    // Another install of the master names the same login another person: asked, never answered from the first's copy.
    w.state.answer = { person: { id: ANNA, status: 'active', roles: ['guest'] } };
    expect(await at('install-b')).toMatchObject({ admitted: true, principal: ANNA, roles: ['reader'] });
    expect(await at('install-a')).toMatchObject({ admitted: true, principal: BJORN, roles: ['writer'] });
    expect(w.state.asked).toBe(2);
    // That install's erasure refuses its person in its calls, and the other's stand.
    await erasePerson({ store: w.deps.store, seat: w.deps.seat, unbind: async () => {} }, SCOPE, ANNA as never);
    expect(await at('install-b')).toEqual({ admitted: false, reason: 'unknown' });
    expect(await at('install-a')).toMatchObject({ admitted: true, principal: BJORN });
  });

  it("refuses an erased person from a fresh call copy that a failed erasure left behind, roles and all", async () => {
    expect(await admitDelegated(w.deps, SCOPE, call, door(delegated))).toMatchObject({ admitted: true, roles: ['writer'] });
    const failing = { store: w.deps.store, seat: w.deps.seat, unbind: async () => Promise.reject(new Error('directory unavailable')) };
    await expect(erasePerson(failing, SCOPE, BJORN as never)).rejects.toThrow('directory unavailable');
    expect(await admitDelegated(w.deps, SCOPE, call, door(delegated))).toEqual({ admitted: false, reason: 'unknown' });
    expect(w.state.asked).toBe(1);
  });

  it('refuses a caller that is not the master before reading the token', async () => {
    const d = door(delegated);
    expect(await admitDelegated(w.deps, SCOPE, { ...call, callerVertical: 'tasks' }, d)).toEqual({ admitted: false, reason: 'not-master' });
    expect(d.verified).toEqual([]);
    expect(w.state.asked).toBe(0);
  });

  it.each<[string, AuthSubject | null]>([
    ['a token that does not verify', null],
    ['a subject nobody acts for', { ...delegated, delegation: undefined }],
  ])('refuses %s without asking the master', async (_name, subject) => {
    expect(await admitDelegated(w.deps, SCOPE, call, door(subject))).toEqual({ admitted: false, reason: 'token-refused' });
    expect(w.state.asked).toBe(0);
  });

  it.each<[string, () => void, 'blocked' | 'unavailable' | 'master-conflict']>([
    ['blocked', () => void (w.state.answer = { person: { id: BJORN, status: 'blocked', roles: ['member'] } }), 'blocked'],
    ['unreachable', () => void (w.state.down = true), 'unavailable'],
    ['ambiguous', () => void (w.state.ambiguous = true), 'master-conflict'],
  ])('answers with the person refusal when the master says %s', async (_name, arrange, reason) => {
    arrange();
    expect(await admitDelegated(w.deps, SCOPE, call, door(delegated))).toEqual({ admitted: false, reason });
  });
});

// K-63 (#3624): the master erased the person, and the platform asks this door to remove them.
describe('erasePerson', () => {
  it('takes back the seated roles, unbinds the logins and removes the rows, and repeats as a no-op', async () => {
    await admitPerson(w.deps, SCOPE, login('bjorn'));
    await admitPerson(w.deps, SCOPE, login('bjorn-work'));
    const unbound: string[] = [];
    const deps = { store: w.deps.store, seat: w.deps.seat, unbind: async (p: string) => void unbound.push(p) };

    expect(await erasePerson(deps, SCOPE, BJORN as never)).toEqual({ logins: 2, seats: 1, profiles: 0 });
    expect(w.state.seats.at(-1)).toEqual({ add: [], remove: ['writer'] });
    expect(unbound).toEqual([BJORN]);
    expect(w.rows()).toEqual({ logins: [], seats: [] });

    // A retry after it landed: nothing left to take back, and nothing removed.
    expect(await erasePerson(deps, SCOPE, BJORN as never)).toEqual({ logins: 0, seats: 0, profiles: 0 });
    expect(w.state.seats).toHaveLength(2);
  });

  it('keeps the rows when unseating fails, so the retry finds the person', async () => {
    await admitPerson(w.deps, SCOPE, login('bjorn'));
    const deps = {
      store: w.deps.store,
      seat: async () => {
        throw new Error('scope unavailable');
      },
      unbind: async () => undefined,
    };
    await expect(erasePerson(deps, SCOPE, BJORN as never)).rejects.toThrow('scope unavailable');
    expect(w.rows().logins).toHaveLength(1);
    expect(w.rows().seats).toHaveLength(1);
  });
});

// K-63 (#3624): an erased person stays erased, whatever order an admission and the erasure run in.
describe('an erased person is not written back', () => {
  const eraseDeps = (unbound: string[] = []) => ({ store: w.deps.store, seat: w.deps.seat, unbind: async (p: string) => void unbound.push(p) });

  it('an admission that raced the erasure takes back what it wrote, roles included', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const unbound: string[] = [];
    const deps = {
      ...w.deps,
      bind: async () => gate, // the admission pauses after reading the seat, before writing anything
      unbind: async (p: string) => void unbound.push(p),
    };
    const admission = admitPerson(deps, SCOPE, login('bjorn'));
    await new Promise((r) => setTimeout(r, 0));
    expect(await erasePerson(eraseDeps(unbound), SCOPE, BJORN as never)).toEqual({ logins: 0, seats: 0, profiles: 0 });
    release();

    expect(await admission).toEqual({ admitted: false, reason: 'unknown' });
    expect(w.rows()).toEqual({ logins: [], seats: [] });
    expect(w.state.seats).toEqual([{ add: ['writer'], remove: [] }, { add: [], remove: ['writer'] }]);
    expect(unbound).toEqual([BJORN, BJORN]);
  });

  it('an admission whose bind the directory refuses ends there: no role, profile or copy is written, and nobody gets in', async () => {
    const store = { ...w.deps.store };
    // The process stops right after the bind: anything the admission does then fails.
    const stopped = async () => Promise.reject(new Error('stopped'));
    const deps: PeopleDeps = {
      ...w.deps, store, profile: async () => ({ profile: { name: 'Bjorn' } }),
      bind: async (_sub, principal) => {
        await w.deps.store.markErased(SCOPE, principal);
        Object.assign(store, { seated: stopped, saveSeated: stopped, saveProfile: stopped, saveLogin: stopped, isErased: stopped });
        return false;
      },
    };
    expect(await admitPerson(deps, SCOPE, login('bjorn'))).toEqual({ admitted: false, reason: 'unknown' });
    expect([w.rows(), w.state.seats]).toEqual([{ logins: [], seats: [] }, []]);
    expect(await admitPerson(w.deps, SCOPE, login('bjorn'))).toEqual({ admitted: false, reason: 'unknown' });
  });

  it('a person erased here is refused at their next sign-in, and nothing is written for them', async () => {
    await erasePerson(eraseDeps(), SCOPE, BJORN as never);
    expect(await admitPerson(w.deps, SCOPE, login('bjorn'))).toEqual({ admitted: false, reason: 'unknown' });
    expect(w.rows()).toEqual({ logins: [], seats: [] });
    expect(w.state.bound).toEqual([]);
  });

  // K-63: the bound the platform erases a plugin's own data once more after, where its door is missing.
  it('with no door asked, a sign-in answered before the erasure is let in until its copy expires, and no longer', async () => {
    await admitPerson(w.deps, SCOPE, login('bjorn'));
    w.state.answer = { person: null };
    w.later(PEOPLE_TTL_SECONDS - 1);
    expect(await admitPerson(w.deps, SCOPE, login('bjorn'))).toEqual({ admitted: true, principal: BJORN });
    w.later(1);
    expect(await admitPerson(w.deps, SCOPE, login('bjorn'))).toEqual({ admitted: false, reason: 'unknown' });
  });

  it('with its door asked, the same sign-in is refused at once', async () => {
    await admitPerson(w.deps, SCOPE, login('bjorn'));
    w.state.answer = { person: null };
    await erasePerson(eraseDeps(), SCOPE, BJORN as never);
    expect(await admitPerson(w.deps, SCOPE, login('bjorn'))).toEqual({ admitted: false, reason: 'unknown' });
  });

  it('a login the master stops answering for keeps its principal, so the erasure still removes it', async () => {
    await admitPerson(w.deps, SCOPE, login('bjorn'));
    w.state.answer = { person: null };
    w.later(PEOPLE_TTL_SECONDS);
    expect(await admitPerson(w.deps, SCOPE, login('bjorn'))).toEqual({ admitted: false, reason: 'unknown' });

    expect(await erasePerson(eraseDeps(), SCOPE, BJORN as never)).toEqual({ logins: 1, seats: 1, profiles: 0 });
    expect(w.rows()).toEqual({ logins: [], seats: [] });
  });
});
