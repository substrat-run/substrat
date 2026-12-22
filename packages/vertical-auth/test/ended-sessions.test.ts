import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { SESSION_MAXAGE, mintSession, SESSION_COOKIE, type SessionRef } from '@substrat-run/oidc-rp';
import {
  ENDED_SESSION_DDL,
  ENDED_SESSION_MAX_AGE_MS,
  sqlEndedSessions,
  type SqlEndedSessionsOptions,
} from '../src/ended-sessions.js';
import { AUTH_CONFIG_KEY, instanceAuthFor } from '../src/instance-auth.js';
import type { RegistrySql } from '../src/site-registry.js';

/** What the issuer said has ended (OIDC Back-Channel Logout 1.0), and which of our sessions that is. */

const ISSUER = 'https://issuer.test';
const at = (seconds: number) => new Date(Date.UTC(2026, 11, 1) + seconds * 1000).toISOString();

function storeAt(options: Omit<SqlEndedSessionsOptions, 'now'> = {}) {
  const db = new Database(':memory:');
  for (const stmt of ENDED_SESSION_DDL) db.exec(stmt);
  const sql: RegistrySql = {
    exec(query, ...params) {
      const stmt = db.prepare(query);
      if (stmt.reader) return stmt.all(...params) as Record<string, unknown>[];
      stmt.run(...params);
      return [];
    },
  };
  const clock = { ms: Date.parse(at(100)) };
  const store = sqlEndedSessions(sql, { ...options, now: () => new Date(clock.ms) });
  const values = () => (db.prepare('SELECT value FROM ended_session ORDER BY value').all() as { value: string }[]).map((r) => r.value);
  return { store, clock, values };
}

const ann = (over: Partial<SessionRef> = {}): SessionRef => ({ sub: 'ann', issuedAt: at(10), issuerSid: 's-1', ...over });
const unnamed = (issuedAt = at(10)): SessionRef => ({ sub: 'ann', issuedAt });

describe('which sessions a logout ends', () => {
  const one = { issuer: ISSUER, sid: 's-1', sub: 'ann', issuedAt: at(50) };
  const all = { issuer: ISSUER, sub: 'ann', issuedAt: at(50) };
  it.each<[string, typeof all, SessionRef, boolean]>([
    ['a sid: the session signed in from it', one, ann(), true],
    ['a sid: that session, whenever it was made', one, ann({ issuedAt: at(60) }), true],
    ['a sid: not the same person\'s other session', one, ann({ issuerSid: 's-2' }), false],
    ['a sid: a session of theirs that cannot say which it is', one, unnamed(), true],
    ['a sid: but not one made after it', one, unnamed(at(51)), false],
    ['a sid: not another person\'s that cannot say', one, { ...unnamed(), sub: 'bo' }, false],
    ['a sid alone: a session that cannot say stands', { issuer: ISSUER, sid: 's-1', issuedAt: at(50) } as never, unnamed(), false],
    ['a person: any session of theirs', all, ann({ issuerSid: 's-2' }), true],
    ['a person: one that cannot say which it is', all, unnamed(), true],
    ['a person: one made in the same second', all, ann({ issuedAt: at(50) }), true],
    ['a person: not one made after', all, ann({ issuedAt: at(51) }), false],
    ['a person: not somebody else\'s', all, ann({ sub: 'bo' }), false],
  ])('%s', (_name, token, session, ended) => {
    const { store } = storeAt();
    store.record(token);
    expect(store.endedBy(session)).toEqual(ended ? [ISSUER] : []);
  });

  it('keeps a person and a session apart when their ids are the same text', () => {
    const { store } = storeAt();
    store.record({ issuer: ISSUER, sid: 'ann', issuedAt: at(50) });
    expect(store.endedBy(ann())).toEqual([]);
  });

  it('is not moved back by an older logout delivered late, nor on by a repeated one', () => {
    const { store } = storeAt();
    store.record(all);
    store.record(all);
    store.record({ ...all, issuedAt: at(20) });
    expect(store.endedBy(ann({ issuedAt: at(50) }))).toEqual([ISSUER]);
    expect(store.endedBy(ann({ issuedAt: at(51) }))).toEqual([]);
  });

  it('names each issuer that ended it', () => {
    const { store } = storeAt();
    store.record(all);
    store.record({ ...all, issuer: 'https://other.test' });
    expect(store.endedBy(ann()).sort()).toEqual([ISSUER, 'https://other.test']);
  });
});

it('keeps a row as long as a session lives, then sweeps it, a batch for each logout', () => {
  const { store, clock, values } = storeAt({ maxAgeMs: 1000, sweepBatch: 2 });
  const start = clock.ms;
  for (const sub of ['a', 'b', 'c']) store.record({ issuer: ISSUER, sub, issuedAt: at(50) });
  clock.ms = start + 1000;
  store.record({ issuer: ISSUER, sub: 'd', issuedAt: at(50) });
  expect(values()).toEqual(['a', 'b', 'c', 'd']);
  clock.ms = start + 1001;
  store.record({ issuer: ISSUER, sub: 'e', issuedAt: at(50) });
  expect(values()).toHaveLength(3);
  store.record({ issuer: ISSUER, sub: 'f', issuedAt: at(50) });
  expect(values()).toEqual(['d', 'e', 'f']);
});

it('keeps a row for exactly the life of a session', () => {
  expect(ENDED_SESSION_MAX_AGE_MS).toBe(SESSION_MAXAGE * 1000);
});

describe('asking through instanceAuthFor', () => {
  const SECRET = 'session-secret-000000000000000000000001';
  const config = { [AUTH_CONFIG_KEY]: JSON.stringify({ mode: 'oidc', issuer: ISSUER, clientId: 'app' }) };
  const cookieFor = async (id: string) =>
    new Headers({ cookie: `${SESSION_COOKIE}=${await mintSession({ OIDC_ISSUER: ISSUER, OIDC_CLIENT_ID: 'app', OIDC_CLIENT_SECRET: '', SESSION_SECRET: SECRET }, { id }, 3600, undefined, `s-${id}`)}` });
  /** A directory in which only ann's session has ended. */
  const directoryOf = (by = ISSUER) => {
    const endedBy = (s?: SessionRef) => (s?.issuerSid === 's-ann' ? [by] : []);
    return {
      authWiring: vi.fn(async (_scope: string, s?: SessionRef) => ({ config, sessionSecret: SECRET, endedBy: endedBy(s) })),
      sessionEndedBy: vi.fn(async (s: SessionRef) => endedBy(s)),
      recordLogout: vi.fn(async () => {}),
    };
  };
  const subOf = async (directory: Parameters<typeof instanceAuthFor>[0]['directory'], carried: Headers | undefined, asked: Headers) =>
    (await (await instanceAuthFor({ directory, scopeId: 'scope-1', envSpec: [], env: {}, ...(carried ? { headers: carried } : {}) })).provider().resolve(asked))?.sub;

  it('answers for the request\'s own session in the one call it makes anyway', async () => {
    for (const [who, expected] of [['ann', undefined], ['bo', 'bo']] as const) {
      const directory = directoryOf();
      const headers = await cookieFor(who);
      expect(await subOf(directory, headers, headers)).toBe(expected);
      expect(directory.authWiring).toHaveBeenCalledOnce();
      expect(directory.sessionEndedBy).not.toHaveBeenCalled();
    }
  });

  it('asks again where the request was not given, or was another\'s', async () => {
    for (const carried of [undefined, await cookieFor('bo')]) {
      const directory = directoryOf();
      expect(await subOf(directory, carried, await cookieFor('ann'))).toBeUndefined();
      expect(directory.sessionEndedBy).toHaveBeenCalledOnce();
    }
  });

  it('takes no other issuer\'s word for it', async () => {
    const headers = await cookieFor('ann');
    expect(await subOf(directoryOf('https://other.test'), headers, headers)).toBe('ann');
  });

  it('leaves a cookie nobody can read to be refused, not thrown at', async () => {
    const headers = new Headers({ cookie: `${SESSION_COOKIE}=%E0%A4%A` });
    await expect(instanceAuthFor({ directory: directoryOf(), scopeId: 'scope-1', envSpec: [], env: {}, headers })).resolves.toBeDefined();
  });

  it('keeps every session with a directory that records no logouts', async () => {
    const headers = await cookieFor('ann');
    expect(await subOf({ authWiring: async () => ({ config, sessionSecret: SECRET }) }, headers, headers)).toBe('ann');
  });
});
