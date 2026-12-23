import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { decodeJwt } from 'jose';
import { DELIVER_LOGOUT_WINDOW_MS, SEND_EMAIL_KIND, type PlatformRequest } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import {
  CLOCK_ALLOWANCE_S, EndedHere, MAX_PENDING_LOGOUTS_PER_APP, MAX_PENDING_SIGN_OUTS, MAX_PENDING_SIGN_OUTS_PER_APP, MAX_WAITING_SESSIONS,
  WAITING_LIFETIME_MS, handOver, keepWaiting, noteClientOrigin, storeLogouts, waitAgain, type LogoutWriter,
} from '../src/app-logouts.js';
import type { SqlExec } from '../src/introspect.js';
import type { People } from '../src/people.js';
import { peopleScimStore } from '../src/scim-store.js';
import { adminErasePerson } from '../src/user-erasure.js';
import { MAX_PENDING_ISSUER_REQUESTS, MAX_PENDING_LOGOUTS, enqueuePlatformRequest, pendingPlatformRequests, platformRequestHistory, settlePlatformRequest } from '../src/platform-requests.js';

/**
 * What happens to a logout when there is no room for it, when it cannot be signed, and once it is
 * settled. Which event tells whom what is driven on the real issuer (`test/workerd/app-logouts.test.ts`).
 */

const SCOPE = { desk: ulid(), shop: ulid() };
const T0 = new Date('2026-11-30T10:00:00.000Z');
let db: Database.Database;
let sql: SqlExec;

beforeEach(() => {
  db = new Database(':memory:');
  for (const statement of SCHEMA_STATEMENTS) db.exec(statement);
  sql = {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = db.prepare(query);
      const rows = stmt.reader ? (stmt.all(...(bindings as [])) as Record<string, unknown>[]) : (stmt.run(...(bindings as [])), []);
      return { columnNames: [], toArray: () => rows, raw: () => [][Symbol.iterator]() };
    },
  };
  for (const app of ['desk', 'shop'] as const) {
    db.prepare(`INSERT INTO oauth_client (id, client_id, redirect_uris, enable_end_session) VALUES (?, ?, '[]', 1)`).run(app, app);
    db.prepare(`INSERT INTO platform_client_redirects (app_scope_id, client_id, hostnames, updated_at) VALUES (?, ?, '[]', 1)`).run(SCOPE[app], app);
  }
});
afterEach(() => { vi.restoreAllMocks(); });

const HOUR = 60 * 60_000;
type Sign = LogoutWriter['sign'];
const encoded = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const signed: Sign = async (c) => `${encoded({ alg: 'none' })}.${encoded(c)}.x`;
let now: Date;
beforeEach(() => { now = T0; });
const later = (ms: number) => { now = new Date(now.getTime() + ms); };
const writer = (sign: Sign = signed): LogoutWriter => ({ sql, tenantId: 't', sign, transaction: (fn) => db.transaction(fn)(), now: () => now });
const reader = (clients: string[]) => ({ ofUser: async () => clients }) as never;
/** One request that ends something, and the drain's read that it asks for. */
const write = async (note: (ended: EndedHere) => Promise<void>, sign?: Sign, clients = ['desk', 'shop']) => {
  const ended = new EndedHere(reader(clients));
  await note(ended);
  const any = storeLogouts(writer(sign), ended, 'https://here.test');
  await handOver(writer(sign));
  return any;
};
const shutOut = (id: string, clients: string[]) => write((e) => e.personEnded(id, clients));
const signOut = (sid: string, clients: string[], person = 'person-1', sign?: Sign) =>
  write((e) => e.sessionEnded({ id: sid, userId: person }), sign, clients);
const pending = () => (pendingPlatformRequests(sql) as PlatformRequest[]).filter((r) => r.kind === 'deliver-logout');
/** What a pending request tells its app: `desk person-1`, or with the session. */
const says = (r: PlatformRequest) => {
  const c = decodeJwt((r.payload as { logoutToken: string }).logoutToken);
  return [c.aud, ...(c.sub ? [c.sub] : []), ...(c.sid ? [c.sid] : [])].join(' ');
};
const queued = () => db.prepare('SELECT user_id, session_id, clients FROM waiting_logout ORDER BY user_id, session_id').all() as { user_id: string; session_id: string; clients: string }[];
/** The platform's drain, for as many passes as find anything: `down` apps answer nothing. */
const drain = async (down: string[] = []) => {
  const told: string[] = [];
  for (;;) {
    await handOver(writer());
    const rows = pending().filter((r) => !down.some((app) => says(r).startsWith(app)));
    if (!rows.length) return told;
    for (const r of rows) { told.push(says(r)); settlePlatformRequest(sql, r.id, { status: 'done' }, now); }
  }
};
/** Fill the journal with logouts for apps of nobody here. */
const fill = (n: number, scope: (i: number) => string = (i) => `other-${i}`) => {
  for (let i = 0; i < n; i++) enqueuePlatformRequest(sql, { kind: 'deliver-logout', payload: { scopeId: scope(i), logoutToken: 'x' } }, T0);
};

describe('more than there is room for', () => {
  it('waits, one row for a person, and every app is told while one of them is down', async () => {
    const people = Array.from({ length: MAX_PENDING_LOGOUTS + 50 }, (_, i) => `p${String(i).padStart(3, '0')}`);
    expect(await write(async (e) => { for (const id of people) await e.personEnded(id, ['desk', 'shop']); })).toBe(true);
    expect(pending()).toHaveLength(2 * MAX_PENDING_LOGOUTS_PER_APP);
    expect(queued()).toHaveLength(people.length - MAX_PENDING_LOGOUTS_PER_APP);
    // Mail has its own room, all of it.
    for (let i = 0; i < MAX_PENDING_ISSUER_REQUESTS; i++) enqueuePlatformRequest(sql, { kind: SEND_EMAIL_KIND, payload: {} }, T0);
    expect(() => enqueuePlatformRequest(sql, { kind: SEND_EMAIL_KIND, payload: {} }, T0)).toThrow(String(MAX_PENDING_ISSUER_REQUESTS));

    expect((await drain(['shop'])).sort()).toEqual(people.map((id) => `desk ${id}`));
    expect(new Set(queued().map((r) => r.clients))).toEqual(new Set(['["shop"]']));
    expect((await drain()).sort()).toEqual(people.map((id) => `shop ${id}`));
    expect(queued()).toEqual([]);
  });

  it.each([
    ['one app’s share', MAX_PENDING_SIGN_OUTS_PER_APP, () => SCOPE.desk, ['desk']],
    ['every sign-out’s share', MAX_PENDING_SIGN_OUTS, (i: number) => `other-${i}`, ['desk', 'shop']],
  ] as const)('a sign-out past %s waits, and a person shut out goes before it', async (_which, taken, scope, full) => {
    fill(taken, scope);
    await signOut('s1', ['desk', 'shop'], 'early');
    expect(queued()).toEqual([{ user_id: 'early', session_id: 's1', clients: JSON.stringify(full) }]);
    later(1000);
    await shutOut('late', ['desk']);
    expect(pending().slice(taken).map(says)).toEqual([...(full.length === 1 ? ['shop early s1'] : []), 'desk late']);
  });

  it('of those waiting, the people shut out go first', async () => {
    fill(MAX_PENDING_LOGOUTS);
    await signOut('s1', ['desk'], 'early');
    await shutOut('late', ['desk']);
    expect(queued()).toHaveLength(2);
    db.prepare('DELETE FROM platform_request').run();
    expect(await drain()).toEqual(['desk late', 'desk early s1']);
  });

  it('room that opens goes to whoever waited first, not to the request that comes next', async () => {
    fill(MAX_PENDING_LOGOUTS);
    await shutOut('first', ['desk']);
    db.prepare('DELETE FROM platform_request WHERE rowid = (SELECT min(rowid) FROM platform_request)').run();
    later(1000);
    await shutOut('next', ['desk']);
    expect(pending().slice(-1).map(says)).toEqual(['desk first']);
    expect(queued().map((r) => r.user_id)).toEqual(['next']);
  });

  it('a row past its lifetime adds nothing to a later end, nor counts as a waiting session', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fill(MAX_PENDING_LOGOUTS);
    await shutOut('p', ['desk']);
    for (let i = 0; i < MAX_WAITING_SESSIONS; i++) await signOut(`s${i}`, ['desk'], 'q');
    later(WAITING_LIFETIME_MS + 1);
    const ended = new EndedHere(reader(['desk']));
    await ended.personEnded('p', ['shop']);
    await ended.sessionEnded({ id: 'new', userId: 'q' });
    storeLogouts(writer(), ended, 'https://here.test');
    await handOver(writer());
    expect(queued()).toEqual([{ user_id: 'p', session_id: '', clients: '["shop"]' }, { user_id: 'q', session_id: 'new', clients: '["desk"]' }]);
  });

  it('a person’s row takes in their waiting sessions, and stands for them past the limit', async () => {
    fill(MAX_PENDING_LOGOUTS);
    for (let i = 0; i < MAX_WAITING_SESSIONS; i++) await signOut(`s${i}`, ['desk']);
    expect(queued()).toHaveLength(MAX_WAITING_SESSIONS);
    await signOut('one-more', ['shop']);
    expect(queued()).toEqual([{ user_id: 'person-1', session_id: '', clients: '["shop","desk"]' }]);
    // A session that ended after that is a new one.
    await signOut('new', ['desk']);
    expect(queued()).toHaveLength(2);
    await shutOut('person-1', []);
    expect(queued()).toEqual([{ user_id: 'person-1', session_id: '', clients: '["shop","desk"]' }]);
  });

  it('is signed when it is handed over, for the time it ended, and forgotten once the app sessions have run out', async () => {
    fill(MAX_PENDING_LOGOUTS);
    await shutOut('gone', ['desk']);
    db.prepare('DELETE FROM platform_request').run();
    later(3 * 24 * HOUR);
    await handOver(writer());
    const claims = decodeJwt((pending()[0]!.payload as { logoutToken: string }).logoutToken);
    expect(claims.iat).toBe(T0.getTime() / 1000 + CLOCK_ALLOWANCE_S);
    // The platform's whole window is still ahead of it.
    expect(claims.exp! * 1000 - now.getTime()).toBeGreaterThan(DELIVER_LOGOUT_WINDOW_MS);
    expect(queued()).toEqual([]);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fill(MAX_PENDING_LOGOUTS - 1);
    await shutOut('late', ['desk']);
    later(WAITING_LIFETIME_MS + 1);
    await handOver(writer());
    expect(queued()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).not.toContain('late');
  });

  it('a client removed while its logout waits is let go', async () => {
    fill(MAX_PENDING_LOGOUTS);
    await shutOut('p', ['desk', 'shop']);
    db.prepare(`DELETE FROM oauth_client WHERE client_id = 'desk'`).run();
    db.prepare('DELETE FROM platform_request').run();
    expect(await drain()).toEqual(['shop p']);
    expect(queued()).toEqual([]);
  });
});

describe('an app that did not answer for the whole window', () => {
  const giveUp = (r: PlatformRequest) => { waitAgain(sql, 't', r.id, now); settlePlatformRequest(sql, r.id, { status: 'failed', lastError: 'gave up' }, now); };

  it('a person shut out waits again, from when they were, until their app sessions have run out', async () => {
    await shutOut('p', ['desk']);
    later(DELIVER_LOGOUT_WINDOW_MS - HOUR / 2);
    // Signed in again since, and out: that end is not part of the first.
    fill(MAX_PENDING_LOGOUTS - 1);
    await signOut('since', ['desk'], 'p');
    giveUp(pending().find((r) => r.requestedAt === T0.toISOString() && (r.payload as { scopeId: string }).scopeId === SCOPE.desk)!);
    expect(db.prepare('SELECT session_id, ended_at FROM waiting_logout ORDER BY session_id').all())
      .toEqual([{ session_id: '', ended_at: T0.getTime() }, { session_id: 'since', ended_at: now.getTime() }]);

    db.prepare('DELETE FROM platform_request').run();
    db.prepare(`DELETE FROM waiting_logout WHERE session_id = 'since'`).run();
    await handOver(writer());
    expect(pending().map(says)).toEqual(['desk p']);
    later(WAITING_LIFETIME_MS);
    giveUp(pending()[0]!);
    expect(queued()).toEqual([]);
  });

  it('one the app refused at once is over, and so is a sign-out', async () => {
    await shutOut('p', ['desk']);
    giveUp(pending()[0]!);
    await signOut('s', ['desk']);
    later(DELIVER_LOGOUT_WINDOW_MS);
    giveUp(pending()[0]!);
    expect([queued(), pending()]).toEqual([[], []]);
  });
});

it('a token that cannot be signed fails nobody’s sign-out, the other app is told, and it waits', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  await write((e) => e.personEnded('person-1', ['desk', 'shop']), async (c) => {
    if (c.aud === 'desk') throw new Error('no key');
    return signed(c);
  });
  expect(pending().map(says)).toEqual(['shop person-1']);
  expect(error).toHaveBeenCalledTimes(1);
  expect(String(error.mock.calls[0]![0])).not.toContain('person-1');
  expect(await drain()).toEqual(['shop person-1', 'desk person-1']);
  // Nor one whose apps could not be read.
  const ended = new EndedHere({ ofUser: async () => { throw new Error('partition away'); } } as never);
  await expect(ended.personEnded('person-1')).resolves.toBeUndefined();
});

it('an end during the signing of an earlier one is not lost with it', async () => {
  let again = true;
  await write((e) => e.personEnded('p', ['desk']), async (c) => {
    if (again) { again = false; later(5000); keepWaiting(sql, 't', { sub: 'p', clients: ['desk', 'shop'], othersStay: false }, now.getTime(), 'https://here.test'); }
    return signed(c);
  });
  expect(pending().map(says).sort()).toEqual(['desk p', 'shop p']);
  for (const r of pending()) expect(decodeJwt((r.payload as { logoutToken: string }).logoutToken).iat).toBe(now.getTime() / 1000 + CLOCK_ALLOWANCE_S);
});

it('a person whose rows are gone is stored as they are noted, not when the request ends', async () => {
  const ended = new EndedHere(reader([]), (end) => keepWaiting(sql, 't', end, T0.getTime(), 'https://here.test'));
  await ended.personEnded('p', ['desk']);
  await ended.personEnded('no-apps', []);
  expect(queued().map((r) => r.user_id)).toEqual(['p']);
  expect([[...ended.kept], ended.ends()]).toEqual([['p'], []]);
  // The platform is still asked to come for them.
  expect(storeLogouts(writer(), ended, 'https://here.test')).toBe(true);
});

// An app ends the sessions it made up to `iat`, to the second and by its own clock: 0.8 s ahead on the platform (#4971).
it('a session an app made just before the end is not newer than it, with the app’s clock a second ahead', async () => {
  await write((e) => e.personEnded('person-1', ['desk']));
  const [row] = pendingPlatformRequests(sql) as PlatformRequest[];
  const { iat } = decodeJwt((row!.payload as { logoutToken: string }).logoutToken);
  const ahead = iat! - T0.getTime() / 1000;
  expect(ahead).toBeGreaterThan(1);
  // And a sign-in soon after the end is not taken for one before it.
  expect(ahead).toBeLessThan(5);
});

it.each(['done', 'failed'] as const)('a logout settled %s keeps which app it was for, and no token', async (status) => {
  await write((e) => e.personEnded('person-1', ['desk']));
  const [row] = pendingPlatformRequests(sql) as PlatformRequest[];
  settlePlatformRequest(sql, row!.id, { status: 'pending', lastError: 'app is down' }, T0);
  expect((pendingPlatformRequests(sql) as PlatformRequest[])[0]!.payload).toHaveProperty('logoutToken');
  settlePlatformRequest(sql, row!.id, { status }, T0);
  const [settled] = platformRequestHistory(sql, {}) as PlatformRequest[];
  expect(settled!.payload).toMatchObject({ scopeId: SCOPE.desk, _substratCleared: { fields: ['logoutToken'] } });
  expect(JSON.stringify(settled)).not.toContain('person-1');
});

it('remembers where a platform app gets its tokens, for no other client, and forgets a removed one', () => {
  const kept = () => (db.prepare(`SELECT key, value FROM config ORDER BY key`).all() as { key: string; value: string }[]).map((r) => `${r.key} ${r.value}`);
  db.prepare(`INSERT INTO oauth_client (id, client_id, redirect_uris) VALUES ('stranger', 'stranger', '[]')`).run();
  for (const [client, origin] of [['desk', 'https://a.test'], ['stranger', 'https://a.test'], ['desk', 'https://b.test']] as const) noteClientOrigin(sql, client, origin);
  expect(kept()).toEqual(['client_origin:desk https://b.test']);
  db.prepare(`DELETE FROM oauth_client WHERE client_id = 'desk'`).run();
  noteClientOrigin(sql, 'shop', 'https://a.test');
  expect(kept()).toEqual(['client_origin:shop https://a.test']);
});

it('a place taken while a sign-out was signed is not given out twice', async () => {
  fill(MAX_PENDING_SIGN_OUTS_PER_APP - 1, () => SCOPE.desk);
  let once = true;
  await signOut('s1', ['desk'], 'one', async (c) => {
    if (once) { once = false; await shutOut('two', ['desk']); }
    return signed(c);
  });
  expect(pending().slice(-1).map(says)).toEqual(['desk two']);
  expect(queued().map((r) => r.user_id)).toEqual(['one']);
});

/**
 * People in partitions, where nothing makes the person's rows and what is tidied after them one
 * transaction. `lost` is the call that fails.
 */
describe('a clean-up that fails after the person’s rows went', () => {
  const world = (lost: string) => {
    const people = {
      inOneObject: false,
      exclusive: async (_id: string, fn: () => Promise<unknown>) => {
        const answer = await fn();
        if (lost === 'unlock') throw new Error('lost: unlock');
        return answer;
      },
      claim: async () => 'taken',
      release: async () => { if (lost === 'release') throw new Error('lost: release'); },
      everywhere: async () => [],
      ofUser: async (_id: string, op: string) => {
        if (op === lost) throw new Error(`lost: ${op}`);
        if (op === 'clientsOf') return ['desk'];
        if (op === 'roleOf') return { role: 'user' };
        if (op === 'erasureSubject') return { email: null, sessions: [], accounts: [], scimUserName: null };
        if (op === 'scimPerson') return { user_name: 'bo' };
        if (op === 'scimApply') return { email: 'old@example.com', user_name: 'bo' };
        return undefined;
      },
    } as unknown as People;
    const ended = new EndedHere(people);
    const issuer = { sql, transaction: <T,>(fn: () => T) => fn(), ended };
    return { people, ended, issuer, scim: peopleScimStore(people, issuer) };
  };
  const told = [{ clients: ['desk'], sub: 'bo', othersStay: false }];
  const ban = { id: 'bo', active: 'ban', email: 'new@example.com', emailChanged: true, user_name: 'bo' } as never;

  it.each([
    ['a SCIM erasure', 'unlock', told],
    ['a SCIM erasure', 'erasePersonRows', []],
    ['an administrator’s', 'unlock', told],
    ['an administrator’s', 'erasePersonRows', []],
    ['a SCIM ban', 'release', told],
    ['a SCIM ban', 'scimApply', []],
  ])('%s, failing at %s', async (what, lost, expected) => {
    const w = world(lost);
    const run = async () => {
      if (what === 'a SCIM ban') return w.scim.apply(ban);
      if (what === 'a SCIM erasure') return w.scim.erase('bo');
      const clients = await w.ended.clientsOf('bo');
      return adminErasePerson(w.issuer, w.people, 'bo', 'ann', () => w.ended.personEnded('bo', clients));
    };
    await expect(run()).rejects.toThrow(`lost: ${lost}`);
    expect(w.ended.ends()).toEqual(expected);
  });
});
