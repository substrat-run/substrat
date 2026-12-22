import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { SEND_EMAIL_KIND, type PlatformRequest } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import { EndedHere, MAX_PENDING_SIGN_OUTS, MAX_PENDING_SIGN_OUTS_PER_APP, noteClientOrigin, writeLogouts } from '../src/app-logouts.js';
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

const write = async (note: (ended: EndedHere) => Promise<void>, sign: (claims: Record<string, unknown>) => Promise<string> = async (c) => JSON.stringify(c)) => {
  const ended = new EndedHere({ ofUser: () => { throw new Error('not read here'); } } as never);
  await note(ended);
  return writeLogouts({ sql, tenantId: 't', issuerOf: (o) => o ?? 'here', sign, now: () => T0 }, ended);
};
const reader = (clients: string[]) => ({ ofUser: async () => clients }) as never;
const signOut = async (n: number, clients: string[]) => {
  const ended = new EndedHere(reader(clients));
  await ended.sessionEnded({ id: `session-${n}`, userId: 'person-1' });
  return writeLogouts({ sql, tenantId: 't', issuerOf: (o) => o ?? 'here', sign: async (c) => JSON.stringify(c), now: () => T0 }, ended);
};
const waiting = () => (db.prepare(`SELECT count(*) AS n FROM platform_request WHERE status = 'pending' AND kind = 'deliver-logout'`).get() as { n: number }).n;
/** Fill the journal with logouts for apps of nobody here. */
const fill = (n: number, scope: (i: number) => string = (i) => `other-${i}`) => {
  for (let i = 0; i < n; i++) enqueuePlatformRequest(sql, { kind: 'deliver-logout', payload: { scopeId: scope(i), logoutToken: 'x' } }, T0);
};

describe('no room left', () => {
  it('drops the logout, says so for the app and never for the person, and leaves mail its room', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fill(MAX_PENDING_LOGOUTS - 1);
    // The last place goes to the first app of the first person; everything after it is dropped.
    expect(await write(async (e) => { await e.personEnded('person-1', ['desk', 'shop']); await e.personEnded('person-2', ['shop']); })).toBe(1);
    expect(waiting()).toBe(MAX_PENDING_LOGOUTS);
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0]![0]);
    expect(JSON.parse(line)).toMatchObject({ appScope: SCOPE.shop, dropped: 2 });
    expect(line).not.toContain('person-');

    for (let i = 0; i < MAX_PENDING_ISSUER_REQUESTS; i++) enqueuePlatformRequest(sql, { kind: SEND_EMAIL_KIND, payload: {} }, T0);
    expect(() => enqueuePlatformRequest(sql, { kind: SEND_EMAIL_KIND, payload: {} }, T0)).toThrow(String(MAX_PENDING_ISSUER_REQUESTS));
  });

  it.each([
    ['one app’s share', MAX_PENDING_SIGN_OUTS_PER_APP, () => SCOPE.desk, 1],
    ['every sign-out’s share', MAX_PENDING_SIGN_OUTS, (i: number) => `other-${i}`, 0],
  ] as const)('sign-outs stop at %s, and a person shut out is still told of', async (_which, taken, scope, told) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fill(taken - 1, scope);
    expect(await signOut(1, ['desk'])).toBe(1);
    expect(await signOut(2, ['desk', 'shop'])).toBe(told);
    expect(await write((e) => e.personEnded('person-1', ['desk', 'shop']))).toBe(2);
  });
});

it('a token that cannot be signed fails nobody’s sign-out, and the other app is told', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(await write((e) => e.personEnded('person-1', ['desk', 'shop']), async (c) => {
    if (c.aud === 'desk') throw new Error('no key');
    return 'signed';
  })).toBe(1);
  expect(error).toHaveBeenCalledTimes(1);
  // Nor one whose apps could not be read.
  const ended = new EndedHere({ ofUser: async () => { throw new Error('partition away'); } } as never);
  await expect(ended.personEnded('person-1')).resolves.toBeUndefined();
});

// An app ends the sessions it made up to `iat`, to the second and by its own clock: 0.8 s ahead on the platform (#4971).
it('a session an app made just before the end is not newer than it, with the app’s clock a second ahead', async () => {
  await write((e) => e.personEnded('person-1', ['desk']));
  const [row] = pendingPlatformRequests(sql) as PlatformRequest[];
  const { iat } = JSON.parse((row!.payload as { logoutToken: string }).logoutToken) as { iat: number };
  const ahead = iat - T0.getTime() / 1000;
  expect(ahead).toBeGreaterThan(1);
  // And a sign-in soon after the end is not taken for one before it.
  expect(ahead).toBeLessThan(5);
});

it.each(['done', 'failed'] as const)('a logout settled %s keeps which app it was for, and no token', async (status) => {
  await write((e) => e.personEnded('person-1', ['desk']));
  const [row] = pendingPlatformRequests(sql) as PlatformRequest[];
  settlePlatformRequest(sql, row!.id, { status: 'pending', lastError: 'app is down' }, T0);
  expect((pendingPlatformRequests(sql) as PlatformRequest[])[0]!.payload).toMatchObject({ logoutToken: expect.stringContaining('person-1') });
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

it('two sign-outs that sign at the same time do not both take an app’s last place', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  fill(MAX_PENDING_SIGN_OUTS_PER_APP - 1, () => SCOPE.desk);
  expect((await Promise.all([signOut(1, ['desk']), signOut(2, ['desk'])])).sort()).toEqual([0, 1]);
  expect(waiting()).toBe(MAX_PENDING_SIGN_OUTS_PER_APP);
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
