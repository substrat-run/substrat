/**
 * The two routes an install needs (`/internal/provision`, `/internal/configure`): who may call them, what they keep,
 * what they never say, and how a delivered change reaches a session that is already open (the README's revoke).
 */
import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ImapHandler } from '@substrat-run/imap-server';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts';
import { raw, serve, type TestHost } from './host.js';
import { memorySql } from './sql.js';
import { Delivered, type Kv } from '../src/delivered.js';
import { trialDeps, type TrialApi } from '../src/deps.js';
import { mountInternal } from '../src/internal.js';
import { readSettings, SETTING } from '../src/settings.js';
import { SqlSessions, migrateSessions } from '../src/sessions.js';
import { SqlAttemptStore, migrateAttempts } from '../src/sql-attempts.js';

const SECRET = 'platform-secret-for-the-test';
const TENANT = '01J0000000000000000000000T';
const SCOPE = '01J0000000000000000000000S';
const OTHER = '01J0000000000000000000000X';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const PASSWORD = 'a-long-random-app-password';
const ALL = (hash = sha(PASSWORD)) => [
  { key: SETTING.switch, value: 'on' },
  { key: SETTING.url, value: 'https://app.example.test/imap-bridge' },
  { key: SETTING.keys, value: JSON.stringify([{ keyId: 'a', jwk: { kty: 'OKP', crv: 'Ed25519', x: 'A'.repeat(43) } }]) },
  { key: SETTING.user, value: 'trial@example.test' },
  { key: SETTING.hash, value: hash },
];

/** A Durable Object's key-value storage, in memory: the part `Delivered` uses. */
function memoryKv(): Kv {
  const m = new Map<string, unknown>();
  return {
    get: async (k) => m.get(k) as never,
    put: async (k, v) => void m.set(k, v),
    delete: async (keys) => void [keys].flat().forEach((k) => m.delete(k)),
    list: async ({ prefix }) => new Map([...m].filter(([k]) => k.startsWith(prefix))) as never,
  };
}

let delivered: Delivered;
let app: Hono<{ Bindings: { PLATFORM_SECRET?: string } }>;
beforeEach(() => {
  delivered = new Delivered(memoryKv());
  app = new Hono();
  mountInternal(app, {
    platformSecret: (env) => env.PLATFORM_SECRET,
    configure: async (_env, scope, entries) => delivered.apply(scope, entries),
    forget: async (_env, scope) => delivered.forget(scope),
  });
});

const call = (path: string, body: unknown, headers: Record<string, string> = { [PLATFORM_SECRET_HEADER]: SECRET }, env: { PLATFORM_SECRET?: string } = { PLATFORM_SECRET: SECRET }) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }, env);

describe('who may call', () => {
  it.each([
    ['no secret header', {}, { PLATFORM_SECRET: SECRET }],
    ['another secret', { [PLATFORM_SECRET_HEADER]: 'another' }, { PLATFORM_SECRET: SECRET }],
    ['a deployment with no platform secret', { [PLATFORM_SECRET_HEADER]: SECRET }, {}],
  ])('refuses %s on both routes, and keeps nothing', async (_n, headers, env) => {
    expect((await call('/internal/provision', { tenantId: TENANT, scopeId: SCOPE, owner: 'p' }, headers, env)).status).toBe(403);
    expect((await call('/internal/configure', { tenantId: TENANT, scopeId: SCOPE, entries: ALL() }, headers, env)).status).toBe(403);
    expect(await delivered.of(SCOPE)).toEqual({});
  });
});

describe('provision', () => {
  it('answers the ids it was given, 201, and writes nothing', async () => {
    const r = await call('/internal/provision', { tenantId: TENANT, scopeId: SCOPE, owner: 'p1' });
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ tenantId: TENANT, scopeId: SCOPE, owner: 'p1' });
    expect(await delivered.of(SCOPE)).toEqual({});
  });

  it('keeps the install form\'s settings, which ride with it', async () => {
    await call('/internal/provision', { tenantId: TENANT, scopeId: SCOPE, owner: 'p1', config: Object.fromEntries(ALL().map((e) => [e.key, e.value])) });
    expect(readSettings(await delivered.of(SCOPE))).not.toBeNull();
  });

  it.each([
    ['an address to reserve a seat for', { ownerEmail: 'someone@example.test' }, 501],
    ['a body with no owner', { owner: undefined }, 400],
    ['an id that is not one', { scopeId: 'not-an-id' }, 400],
  ])('refuses %s', async (_n, over, status) => {
    expect((await call('/internal/provision', { tenantId: TENANT, scopeId: SCOPE, owner: 'p1', ...over })).status).toBe(status);
  });
});

describe('configure', () => {
  it('keeps the five per scope, never says a value, and counts what it was given', async () => {
    const r = await call('/internal/configure', { tenantId: TENANT, scopeId: SCOPE, entries: ALL() });
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(JSON.parse(text)).toEqual({ scopeId: SCOPE, entries: 5 });
    expect(text).not.toContain(sha(PASSWORD));
    expect(readSettings(await delivered.of(SCOPE))).toMatchObject({ user: 'trial@example.test' });
  });

  it('leaves a setting as it is for an empty value (the Env tab sends a blank secret field so), ignores the platform\'s own entries and extra fields, and answers an empty list', async () => {
    await call('/internal/configure', { tenantId: TENANT, scopeId: SCOPE, entries: ALL() });
    const r = await call('/internal/configure', { tenantId: TENANT, scopeId: SCOPE, later: 'field', entries: [{ key: SETTING.hash, value: '', extra: 1 }, { key: 'substrat:auth', value: '{"x":1}' }, { key: 'SOMETHING_ELSE', value: 'x' }] });
    expect(r.status).toBe(200);
    expect((await delivered.of(SCOPE))[SETTING.hash]).toBe(sha(PASSWORD));
    expect(Object.keys(await delivered.of(SCOPE)).sort()).toEqual(Object.values(SETTING).sort());
    expect((await call('/internal/configure', { tenantId: TENANT, scopeId: SCOPE, entries: [] })).status).toBe(200);
  });

  it('turns the trial off by a value that does not hold, and a second install is not touched by the first', async () => {
    await call('/internal/configure', { tenantId: TENANT, scopeId: SCOPE, entries: ALL() });
    await call('/internal/configure', { tenantId: TENANT, scopeId: OTHER, entries: ALL(sha('the-other-password')) });
    await call('/internal/configure', { tenantId: TENANT, scopeId: SCOPE, entries: [{ key: SETTING.switch, value: 'off' }] });
    expect(readSettings(await delivered.of(SCOPE))).toBeNull(); // 404 for this install
    expect(readSettings(await delivered.of(OTHER))).toMatchObject({ hash: sha('the-other-password') });
    expect(await delivered.of('01J0000000000000000000000Z')).toEqual({}); // an install never configured reads nothing
  });
});

describe('uninstalling', () => {
  it('removes every key of that scope and no other', async () => {
    await call('/internal/configure', { tenantId: TENANT, scopeId: SCOPE, entries: ALL() });
    await call('/internal/configure', { tenantId: TENANT, scopeId: OTHER, entries: ALL() });
    const r = await call('/internal/delete-scope', { tenantId: TENANT, scopeId: SCOPE });
    expect(await r.json()).toEqual({ deleted: SCOPE });
    expect(await delivered.of(SCOPE)).toEqual({});
    expect(readSettings(await delivered.of(OTHER))).not.toBeNull();
    expect((await call('/internal/delete-scope', { scopeId: SCOPE }, {})).status).toBe(403);
  });
});

describe('a change reaches a session that is open', () => {
  let host: TestHost;
  let trial: TrialApi;
  beforeAll(async () => {
    const sql = memorySql();
    migrateAttempts(sql);
    migrateSessions(sql);
    const attempts = new SqlAttemptStore(sql);
    const sessions = new SqlSessions(sql);
    trial = {
      attempts: async (changes, now) => attempts.addSync(changes, now),
      claim: async (account, connection, max, now, ttl) => sessions.claim(account, connection, max, now, ttl),
      touch: async (connection, now, ttl) => sessions.touch(connection, now, ttl),
      release: async (connection) => sessions.release(connection),
    };
    // The settings are read from what was delivered, at every check, as the object's own are in the deployed app.
    host = await serve(() => new ImapHandler(trialDeps(async () => readSettings(await delivered.of(SCOPE)), trial, { watchMs: 50 })), { sleep: true });
  });
  afterAll(() => host.stop());

  const idling = async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send(`1 LOGIN trial@example.test ${PASSWORD}\r\n2 SELECT INBOX\r\n3 IDLE\r\n`);
    await s.until(/\+ idling/);
    return s;
  };

  it.each([
    ['a changed password hash', () => [{ key: SETTING.hash, value: sha('another-password') }]],
    ['another user name', () => [{ key: SETTING.user, value: 'someone-else@example.test' }]],
    ['the switch set to off', () => [{ key: SETTING.switch, value: 'off' }]],
  ])('%s ends it within a check, with a goodbye', async (_n, entries) => {
    await call('/internal/configure', { tenantId: TENANT, scopeId: SCOPE, entries: ALL() });
    const s = await idling();
    await new Promise((r) => setTimeout(r, 200));
    expect(s.text()).not.toContain('BYE');
    const t0 = Date.now();
    await call('/internal/configure', { tenantId: TENANT, scopeId: SCOPE, entries: entries() });
    await s.until(/\* BYE access to this account has ended/, 2000);
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});
