import { beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { SignJWT, compactVerify, generateKeyPair, type CryptoKey } from 'jose';
import {
  DELEGATION_ASSERTION_AUDIENCE,
  TOKEN_EXCHANGE_GRANT_TYPE,
  TOKEN_TYPE,
  mcpResourceOf,
  scopeId,
  tenantId,
} from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { oidcAuthProvider } from '@substrat-run/vertical-auth/oidc';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import type { SqlExec } from '../src/introspect.js';
import { grantFor, parseDelegationsEntry, syncDelegations } from '../src/delegations.js';
import { syncPlaceRegistrations } from '../src/places.js';
import { syncPlatformResources } from '../src/resources.js';
import { limitClientAuth, memoryStore, PERSON_EXCHANGE_RULE, personExchangeLimit, uncountedForClient, type ExactStore } from '../src/rate-limits.js';
import { consentReach, EXCHANGED_TOKEN_TTL_SECONDS, exchangeToken, reachesOtherAppsAsPerson, type TokenExchangeDeps } from '../src/token-exchange.js';

/**
 * Token exchange (#1824): the platform's delegation grants and the decision the token
 * endpoint makes over them, against a real SQLite carrying the issuer's real DDL.
 *
 * The registries are written by their own production code — `syncPlaceRegistrations`,
 * `syncPlatformResources`, `syncDelegations` — and the tokens are real JWS, signed and
 * verified with a real key pair. Only the client authentication is a table of secrets, and
 * the clock is a number: the real ones are the DO's, and the workerd suite drives those.
 */

const ISSUER = 'https://auth.acme.test';
const TEAM = tenantId.parse(ulid());
const OTHER_TEAM = tenantId.parse(ulid());
const DESK = scopeId.parse(ulid());
const HELP = scopeId.parse(ulid());
const CRM = scopeId.parse(ulid());
const ELSEWHERE = scopeId.parse(ulid());
const DESK_ORIGIN = 'https://desk.acme.test';
const HELP_ORIGIN = 'https://help.acme.test';
/** Spelled the one way the vertical's mount, the dashboard and the issuer all spell it. */
const DESK_MCP = mcpResourceOf(DESK_ORIGIN);
const CRM_MCP = mcpResourceOf('https://crm.acme.test');

const CLIENT = {
  desk: { id: 'desk-client', secret: 'desk-secret' },
  help: { id: 'help-client', secret: 'help-secret' },
  crm: { id: 'crm-client', secret: 'crm-secret' },
  elsewhere: { id: 'elsewhere-client', secret: 'elsewhere-secret' },
  /** Open DCR: authenticates, and is no place. */
  stranger: { id: 'stranger-client', secret: 'stranger-secret' },
  /** The help desk's client after a rotation: same app, new client. */
  helpRotated: { id: 'help-client-rotated', secret: 'help-rotated-secret' },
  /** Registered for Basic rather than the form body. */
  basicDesk: { id: 'basic-desk-client', secret: 'basic-desk-secret' },
} as const;

const T0 = 1_900_000_000;

function sqlExecOf(database: Database.Database): SqlExec {
  return {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = database.prepare(query);
      if (!stmt.reader) {
        stmt.run(...(bindings as []));
        return { columnNames: [], toArray: () => [], raw: () => [][Symbol.iterator]() };
      }
      const objects = stmt.all(...(bindings as [])) as Record<string, unknown>[];
      return {
        columnNames: stmt.columns().map((c) => c.name),
        toArray: () => objects,
        raw: () => (stmt.raw(true).all(...(bindings as [])) as unknown[][]).values(),
      };
    },
  };
}

let sql: SqlExec;
let now: number;
/** The issuer's `MCP_PERSON_EXCHANGE`, as the DO reads it: off unless a case turns it on. */
let personSwitch: boolean;
let logged: string[];
let issuerKey: { privateKey: CryptoKey; publicKey: CryptoKey };
let strangerKey: { privateKey: CryptoKey; publicKey: CryptoKey };
/** Bindings a case puts in place of `deps()`'s own, as the DO binds its real ones. */
let depsOver: Partial<TokenExchangeDeps>;

const signWith = (key: CryptoKey, payload: Record<string, unknown>) =>
  new SignJWT(payload as never).setProtectedHeader({ alg: 'EdDSA', kid: 'k1' }).sign(key);

function deps(): TokenExchangeDeps {
  const secrets = new Map<string, string>(Object.values(CLIENT).map((c) => [c.id, c.secret]));
  return {
    sql,
    issuer: ISSUER,
    personExchange: personSwitch,
    userinfoAudience: `${ISSUER}/api/auth/oauth2/userinfo`,
    nowSeconds: now,
    authenticate: async (id, secret) => secrets.get(id) === secret,
    verify: async (token) => {
      try {
        const { payload } = await compactVerify(token, issuerKey.publicKey);
        return JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
      } catch {
        return null;
      }
    },
    sign: (payload) => signWith(issuerKey.privateKey, payload),
    log: (line) => logged.push(line),
  };
}

const claimsOf = (token: string) => JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;

/** The user's id_token for a client, as the plugin mints one: `aud` the client, no `azp`. */
const idTokenFor = (clientId: string, extra: Record<string, unknown> = {}) =>
  signWith(issuerKey.privateKey, { iss: ISSUER, sub: 'user-ann', aud: clientId, iat: now, exp: now + 3600, ...extra });

type Client = { id: string; secret: string };

/** A token-exchange POST, authenticated in the body (`client_secret_post`). */
function exchange(client: Client | null, params: Record<string, string | string[]>, authorization: string | null = null) {
  const form = new URLSearchParams({ grant_type: TOKEN_EXCHANGE_GRANT_TYPE });
  if (client) {
    form.set('client_id', client.id);
    form.set('client_secret', client.secret);
  }
  for (const [k, v] of Object.entries(params)) for (const one of [v].flat()) form.append(k, one);
  return exchangeToken({ ...deps(), ...depsOver }, form, authorization);
}

const stageA = (subject: string, extra: Record<string, string | string[]> = {}, client: Client = CLIENT.desk) =>
  exchange(client, { subject_token: subject, subject_token_type: TOKEN_TYPE.idToken, audience: CLIENT.help.id, ...extra });

const stageB = (assertion: string, extra: Record<string, string | string[]> = {}, client: Client = CLIENT.help) =>
  exchange(client, { subject_token: assertion, subject_token_type: TOKEN_TYPE.jwt, resource: DESK_MCP, ...extra });

async function assertion(scope?: string): Promise<string> {
  const res = await stageA(await idTokenFor(CLIENT.desk.id), scope ? { scope } : {});
  expect(res.status).toBe(200);
  return res.body['access_token'] as string;
}

const register = (team: string, apps: { appScopeId: string; clientId: string; hostname: string }[]) =>
  syncPlaceRegistrations(
    sql,
    { tenantId: team, registrations: apps.map((a) => ({ ...a, appScopeId: scopeId.parse(a.appScopeId), name: a.hostname })) },
    now * 1000,
  );

const TEAM_APPS = [
  { appScopeId: DESK, clientId: CLIENT.desk.id, hostname: 'desk.acme.test' },
  { appScopeId: HELP, clientId: CLIENT.help.id, hostname: 'help.acme.test' },
  { appScopeId: CRM, clientId: CLIENT.crm.id, hostname: 'crm.acme.test' },
];

const delegate = (host: string, value: unknown) =>
  syncDelegations(sql, parseDelegationsEntry(`substrat:delegations:${host}`, typeof value === 'string' ? value : JSON.stringify(value)), now * 1000);

beforeEach(async () => {
  const db = new Database(':memory:');
  for (const stmt of SCHEMA_STATEMENTS) db.exec(stmt);
  sql = sqlExecOf(db);
  now = T0;
  personSwitch = false;
  depsOver = {};
  logged = [];
  issuerKey = await generateKeyPair('EdDSA');
  strangerKey = await generateKeyPair('EdDSA');
  for (const c of Object.values(CLIENT)) {
    sql.exec(
      'INSERT INTO oauth_client (id, client_id, redirect_uris, token_endpoint_auth_method) VALUES (?, ?, ?, ?)',
      c.id,
      c.id,
      '["https://rp.acme.test/cb"]',
      c === CLIENT.basicDesk ? 'client_secret_basic' : 'client_secret_post',
    );
  }
  // The person every subject token names, as this issuer records them (exchanges A and C read it).
  sql.exec("INSERT INTO user (id, name, email, email_verified) VALUES ('user-ann', 'Ann', 'ann@acme.test', 1)");
  register(TEAM, TEAM_APPS);
  register(OTHER_TEAM, [{ appScopeId: ELSEWHERE, clientId: CLIENT.elsewhere.id, hostname: 'elsewhere.test' }]);
  syncPlatformResources(sql, { appScopeId: DESK, identifiers: [DESK_MCP] }, now * 1000);
  syncPlatformResources(sql, { appScopeId: CRM, identifiers: [CRM_MCP] }, now * 1000);
  delegate(DESK, [{ actor: HELP, permissions: ['tickets.read', 'tickets.comment'] }]);
});

describe('delegation grants, as the platform delivers them (#1824)', () => {
  const key = `substrat:delegations:${DESK}`;

  it('parses a host’s whole set, and reads "" and [] as delegating to nobody', () => {
    expect(parseDelegationsEntry(key, JSON.stringify([{ actor: HELP, permissions: ['a.read'] }]))).toEqual({
      hostAppScopeId: DESK,
      grants: [{ actor: HELP, permissions: ['a.read'] }],
    });
    expect(parseDelegationsEntry(key, '')).toEqual({ hostAppScopeId: DESK, grants: [] });
    expect(parseDelegationsEntry(key, '[]')).toEqual({ hostAppScopeId: DESK, grants: [] });
  });

  it.each([
    ['a host that is not a scope id', 'substrat:delegations:not-a-ulid', '[]'],
    ['a value that is not JSON', key, '{nope'],
    ['a value that is not an array', key, JSON.stringify({ actor: HELP, permissions: ['a'] })],
    ['an actor that is not a scope id', key, JSON.stringify([{ actor: 'help', permissions: ['a'] }])],
    ['an empty permission list', key, JSON.stringify([{ actor: HELP, permissions: [] }])],
    ['an empty permission', key, JSON.stringify([{ actor: HELP, permissions: [''] }])],
    ['a permission a scope string would split', key, JSON.stringify([{ actor: HELP, permissions: ['tickets read'] }])],
    ['a permission over 128 characters', key, JSON.stringify([{ actor: HELP, permissions: ['p'.repeat(129)] }])],
    ['65 permissions', key, JSON.stringify([{ actor: HELP, permissions: Array.from({ length: 65 }, (_, i) => `p${i}`) }])],
    ['an actor named twice', key, JSON.stringify([{ actor: HELP, permissions: ['a'] }, { actor: HELP, permissions: ['b'] }])],
    ['an unknown key', key, JSON.stringify([{ actor: HELP, permissions: ['a'], extra: true }])],
    ['an unknown channel', key, JSON.stringify([{ actor: HELP, permissions: ['a'], channels: ['email'] }])],
  ])('refuses %s', (_why, k, value) => {
    expect(() => parseDelegationsEntry(k, value)).toThrow();
  });

  it('makes one host’s rows exactly the delivered set: grants, updates, revokes, and leaves other hosts alone', () => {
    delegate(CRM, [{ actor: HELP, permissions: ['crm.read'] }]);
    expect(delegate(DESK, [{ actor: HELP, permissions: ['tickets.read'] }, { actor: CRM, permissions: ['tickets.read'] }])).toEqual({
      granted: [CRM],
      updated: [HELP],
      revoked: [],
    });
    expect(grantFor(sql, DESK, HELP)).toEqual({ permissions: ['tickets.read'], channels: ['mcp'] });
    expect(grantFor(sql, DESK, CRM)).toEqual({ permissions: ['tickets.read'], channels: ['mcp'] });

    expect(delegate(DESK, [{ actor: CRM, permissions: ['tickets.read'] }])).toEqual({ granted: [], updated: [], revoked: [HELP] });
    expect(grantFor(sql, DESK, HELP)).toBeUndefined();
    // A grant is directional: the CRM's own grant to the help desk is untouched.
    expect(grantFor(sql, CRM, HELP)).toEqual({ permissions: ['crm.read'], channels: ['mcp'] });

    expect(delegate(DESK, '')).toEqual({ granted: [], updated: [], revoked: [CRM] });
    expect(sql.exec('SELECT host_app_scope_id FROM delegation_grant').toArray()).toEqual([{ host_app_scope_id: CRM }]);
  });

  it('writes nothing when the same set is delivered again', () => {
    const before = sql.exec('SELECT * FROM delegation_grant').toArray();
    expect(delegate(DESK, [{ actor: HELP, permissions: ['tickets.read', 'tickets.comment'] }])).toEqual({
      granted: [],
      updated: [],
      revoked: [],
    });
    expect(sql.exec('SELECT * FROM delegation_grant').toArray()).toEqual(before);
  });

  it('a damaged row grants nothing', () => {
    sql.exec('UPDATE delegation_grant SET channels = ? WHERE host_app_scope_id = ?', '["email"]', DESK);
    expect(grantFor(sql, DESK, HELP)).toBeUndefined();
    sql.exec('UPDATE delegation_grant SET channels = ? WHERE host_app_scope_id = ?', 'not json', DESK);
    expect(grantFor(sql, DESK, HELP)).toBeUndefined();
    sql.exec('UPDATE delegation_grant SET channels = NULL, permissions = ? WHERE host_app_scope_id = ?', '[]', DESK);
    expect(grantFor(sql, DESK, HELP)).toBeUndefined();
    sql.exec('UPDATE delegation_grant SET permissions = ? WHERE host_app_scope_id = ?', 'not json', DESK);
    expect(grantFor(sql, DESK, HELP)).toBeUndefined();
  });

  it('a changed channel set is an update; the same set in another order, or by its default, is not (#3161)', () => {
    const permissions = ['tickets.read', 'tickets.comment'];
    expect(delegate(DESK, [{ actor: HELP, permissions, channels: ['mcp'] }])).toEqual({ granted: [], updated: [], revoked: [] });
    expect(delegate(DESK, [{ actor: HELP, permissions, channels: ['peer', 'mcp'] }])).toEqual({ granted: [], updated: [HELP], revoked: [] });
    expect(grantFor(sql, DESK, HELP)).toEqual({ permissions, channels: ['mcp', 'peer'] });
    expect(delegate(DESK, [{ actor: HELP, permissions, channels: ['mcp', 'peer'] }])).toEqual({ granted: [], updated: [], revoked: [] });
    expect(delegate(DESK, [{ actor: HELP, permissions, channels: ['peer'] }])).toEqual({ granted: [], updated: [HELP], revoked: [] });
    expect(grantFor(sql, DESK, HELP)).toEqual({ permissions, channels: ['peer'] });
  });

  it('a row from before the channels column reads as mcp alone, and delivering it again writes nothing', () => {
    // NULL is what `db/upgrade.ts` leaves on every row it adds the column to.
    sql.exec('UPDATE delegation_grant SET channels = NULL, updated_at = 1 WHERE host_app_scope_id = ?', DESK);
    expect(grantFor(sql, DESK, HELP)).toEqual({ permissions: ['tickets.read', 'tickets.comment'], channels: ['mcp'] });
    expect(delegate(DESK, [{ actor: HELP, permissions: ['tickets.read', 'tickets.comment'] }])).toEqual({
      granted: [],
      updated: [],
      revoked: [],
    });
    expect(sql.exec('SELECT channels, updated_at FROM delegation_grant WHERE host_app_scope_id = ?', DESK).toArray()).toEqual([
      { channels: null, updated_at: 1 },
    ]);
  });
});

describe('token exchange: who is asking (#1824)', () => {
  it('refuses a request with no client authentication, and one with the wrong secret', async () => {
    const subject = await idTokenFor(CLIENT.desk.id);
    const none = await exchange(null, { subject_token: subject, subject_token_type: TOKEN_TYPE.idToken, audience: CLIENT.help.id });
    expect(none.status).toBe(401);
    expect(none.body['error']).toBe('invalid_client');
    const wrong = await stageA(subject, {}, { id: CLIENT.desk.id, secret: 'not-the-secret' });
    expect(wrong.status).toBe(401);
    expect(wrong.body['error']).toBe('invalid_client');
  });

  it('authenticates before reading any registry: a registered and an unknown client are refused alike', async () => {
    const subject = await idTokenFor(CLIENT.desk.id);
    const registered = await stageA(subject, {}, { id: CLIENT.desk.id, secret: 'wrong' });
    const unknown = await stageA(subject, {}, { id: 'no-such-client', secret: 'wrong' });
    expect(unknown).toEqual(registered);
  });

  it('takes HTTP Basic from a client registered for it, and says so on a failure', async () => {
    register(TEAM, [...TEAM_APPS.filter((a) => a.appScopeId !== DESK), { appScopeId: DESK, clientId: CLIENT.basicDesk.id, hostname: 'desk.acme.test' }]);
    const subject = await idTokenFor(CLIENT.basicDesk.id);
    const basic = (id: string, secret: string) => `Basic ${btoa(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`)}`;
    const params = { subject_token: subject, subject_token_type: TOKEN_TYPE.idToken, audience: CLIENT.help.id };
    const ok = await exchange(null, params, basic(CLIENT.basicDesk.id, CLIENT.basicDesk.secret));
    expect(ok.status).toBe(200);
    const bad = await exchange(null, params, basic(CLIENT.basicDesk.id, 'wrong'));
    expect(bad.status).toBe(401);
    expect(bad.wwwAuthenticate).toMatch(/^Basic/);
    // The other way round: a client registered for the form body presenting Basic.
    const mismatched = await exchange(null, { ...params, subject_token: await idTokenFor(CLIENT.desk.id) }, basic(CLIENT.desk.id, CLIENT.desk.secret));
    expect(mismatched.status).toBe(401);
    expect(mismatched.body['error']).toBe('invalid_client');
  });

  it('refuses two authentication methods at once', async () => {
    const res = await stageA(await idTokenFor(CLIENT.desk.id), {}, CLIENT.desk);
    expect(res.status).toBe(200);
    const both = await exchange(
      CLIENT.desk,
      { subject_token: await idTokenFor(CLIENT.desk.id), subject_token_type: TOKEN_TYPE.idToken, audience: CLIENT.help.id },
      `Basic ${btoa(`${CLIENT.desk.id}:${CLIENT.desk.secret}`)}`,
    );
    expect(both.body['error']).toBe('invalid_request');
  });

  it('refuses a client the platform never registered, however valid its credentials', async () => {
    const res = await stageA(await idTokenFor(CLIENT.stranger.id), {}, CLIENT.stranger);
    expect(res.status).toBe(400);
    expect(res.body['error']).toBe('unauthorized_client');
  });

  it('refuses a request without a subject token, and one with an actor token', async () => {
    const missing = await exchange(CLIENT.desk, { subject_token_type: TOKEN_TYPE.idToken, audience: CLIENT.help.id });
    expect(missing.body['error']).toBe('invalid_request');
    const actor = await stageA(await idTokenFor(CLIENT.desk.id), { actor_token: 'x', actor_token_type: TOKEN_TYPE.jwt });
    expect(actor.body['error']).toBe('invalid_request');
  });
});

describe('token exchange A: the host asks for an assertion addressed to the actor (#1824)', () => {
  it('issues a short-lived assertion for the actor, scoped to the grant', async () => {
    const res = await stageA(await idTokenFor(CLIENT.desk.id));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      issued_token_type: TOKEN_TYPE.jwt,
      token_type: 'N_A',
      expires_in: EXCHANGED_TOKEN_TTL_SECONDS,
      scope: 'tickets.read tickets.comment',
    });
    expect(res.body).not.toHaveProperty('refresh_token');
    const claims = claimsOf(res.body['access_token'] as string);
    expect(claims).toMatchObject({
      iss: ISSUER,
      sub: 'user-ann',
      aud: [CLIENT.help.id, DELEGATION_ASSERTION_AUDIENCE],
      scope: 'tickets.read tickets.comment',
      may_act: { iss: ISSUER, sub: CLIENT.help.id },
      substrat_delegation: { stage: 'assertion', host: DESK, actor: HELP, host_client: CLIENT.desk.id },
      iat: T0,
      exp: T0 + EXCHANGED_TOKEN_TTL_SECONDS,
    });
    expect(typeof claims['jti']).toBe('string');
  });

  /**
   * The assertion is handed to the actor, so it must be a bearer at NO vertical: if a vertical
   * took it as the user's own token, the actor (or anyone it leaked to) could act as the user
   * there, unscoped. A vertical on this issuer admits a bearer through `isOwnToken`
   * (`packages/vertical-auth/src/oidc.ts`), which is not exported; this drives the same check
   * through the provider every vertical mounts, `oidcAuthProvider`, configured as the host
   * and as the actor would be, each with its own MCP resource. Then the three structural
   * properties that fail `isOwnToken`'s three rules are asserted directly.
   */
  it('the assertion is a bearer at no vertical: refused by the host’s and the actor’s own bearer check', async () => {
    const minted = await assertion();
    const verifierFor = (clientId: string) =>
      oidcAuthProvider({ issuer: ISSUER, keys: async () => issuerKey.publicKey, clientId, resourceOf: mcpResourceOf });
    const bearer = (token: string) => new Headers({ authorization: `Bearer ${token}` });
    const host = verifierFor(CLIENT.desk.id);
    const actor = verifierFor(CLIENT.help.id);
    expect(await host.resolve(bearer(minted), `${DESK_ORIGIN}/api/tickets`)).toBeNull();
    expect(await host.resolve(bearer(minted), `${DESK_MCP}`)).toBeNull();
    expect(await actor.resolve(bearer(minted), `${HELP_ORIGIN}/api/tickets`)).toBeNull();
    // The twin: the same verifiers admit what is theirs, so the refusal above is about the claims.
    expect(await host.resolve(bearer(await idTokenFor(CLIENT.desk.id)), `${DESK_ORIGIN}/api/tickets`)).toMatchObject({ sub: 'user-ann' });
    expect(await actor.resolve(bearer(await idTokenFor(CLIENT.help.id)), `${HELP_ORIGIN}/api/tickets`)).toMatchObject({ sub: 'user-ann' });

    const claims = claimsOf(minted);
    // isOwnToken rule 2: no authorized party.
    expect(claims).not.toHaveProperty('azp');
    expect(claims).not.toHaveProperty('client_id');
    // Rule 3: `aud` is not single-valued.
    expect(Array.isArray(claims['aud']) && (claims['aud'] as unknown[]).length).toBe(2);
    // Rule 1: no resource in `aud` — nothing in it is a URL at all.
    for (const aud of claims['aud'] as string[]) expect(aud).not.toMatch(/^https?:/);
  });

  it('narrows to the requested scope, and refuses a scope the grant does not cover', async () => {
    const narrowed = await stageA(await idTokenFor(CLIENT.desk.id), { scope: 'tickets.read tickets.delete' });
    expect(narrowed.body['scope']).toBe('tickets.read');
    const outside = await stageA(await idTokenFor(CLIENT.desk.id), { scope: 'tickets.delete' });
    expect(outside.body['error']).toBe('invalid_scope');
  });

  it('refuses a subject token signed by another key, from another issuer, expired, or with no subject', async () => {
    const forged = await signWith(strangerKey.privateKey, { iss: ISSUER, sub: 'user-ann', aud: CLIENT.desk.id, exp: now + 60 });
    const foreign = await idTokenFor(CLIENT.desk.id, { iss: 'https://other.test' });
    const expired = await idTokenFor(CLIENT.desk.id, { exp: now });
    const early = await idTokenFor(CLIENT.desk.id, { nbf: now + 60 });
    const anonymous = await idTokenFor(CLIENT.desk.id, { sub: undefined });
    for (const subject of [forged, foreign, expired, early, anonymous, 'not-a-jwt']) {
      const res = await stageA(subject);
      expect(res.body['error']).toBe('invalid_grant');
    }
  });

  it('refuses a subject that is already delegated: no chaining', async () => {
    const acted = await idTokenFor(CLIENT.desk.id, { act: { sub: CLIENT.help.id } });
    expect((await stageA(acted)).body['error']).toBe('invalid_grant');
    // Another exchange's product, presented back at A by the host it names.
    const delegated = await idTokenFor(CLIENT.desk.id, { substrat_delegation: { stage: 'access', host: DESK, actor: HELP } });
    expect((await stageA(delegated)).body['error']).toBe('invalid_grant');
    const minted = await assertion();
    expect((await stageA(minted, { subject_token_type: TOKEN_TYPE.jwt })).body['error']).toBe('invalid_grant');
  });

  it('refuses a subject token that was not issued to the host', async () => {
    const cases = [
      await idTokenFor(CLIENT.crm.id),
      await idTokenFor(CLIENT.desk.id, { azp: CLIENT.crm.id }),
      await idTokenFor(CLIENT.desk.id, { client_id: CLIENT.crm.id }),
      // Every authorized party present must be the host, not merely one of them.
      await idTokenFor(CLIENT.desk.id, { azp: CLIENT.desk.id, client_id: CLIENT.crm.id }),
      await idTokenFor(CLIENT.desk.id, { aud: [CLIENT.desk.id, CLIENT.crm.id] }),
      await idTokenFor(CLIENT.desk.id, { aud: CRM_MCP }),
      // An MCP client's access token for the host's own endpoint is that client's, not the host's.
      await idTokenFor(CLIENT.desk.id, { aud: DESK_MCP, azp: CLIENT.stranger.id, client_id: CLIENT.stranger.id }),
    ];
    for (const subject of cases) expect((await stageA(subject)).body['error']).toBe('invalid_grant');
  });

  it('accepts the host’s own access token: issued to it, or with no party and one of its resources as audience', async () => {
    const issued = await idTokenFor(CLIENT.desk.id, { aud: 'https://anything.test', azp: CLIENT.desk.id, client_id: CLIENT.desk.id });
    expect((await stageA(issued, { subject_token_type: TOKEN_TYPE.accessToken })).status).toBe(200);
    const forResource = await idTokenFor(CLIENT.desk.id, { aud: [DESK_MCP, `${ISSUER}/api/auth/oauth2/userinfo`] });
    expect((await stageA(forResource, { subject_token_type: TOKEN_TYPE.accessToken })).status).toBe(200);
  });

  it('refuses an unsupported subject token type', async () => {
    const res = await stageA(await idTokenFor(CLIENT.desk.id), { subject_token_type: 'urn:ietf:params:oauth:token-type:saml2' });
    expect(res.body['error']).toBe('invalid_request');
  });

  it('refuses a missing audience, and one that is not a place of the same team', async () => {
    const subject = await idTokenFor(CLIENT.desk.id);
    const params = { subject_token: subject, subject_token_type: TOKEN_TYPE.idToken };
    expect((await exchange(CLIENT.desk, params)).body['error']).toBe('invalid_request');
    expect((await exchange(CLIENT.desk, { ...params, audience: [CLIENT.help.id, CLIENT.crm.id] })).body['error']).toBe('invalid_request');
    expect((await stageA(subject, { audience: CLIENT.stranger.id })).body['error']).toBe('invalid_target');
    // Another team's app, even with a grant naming its scope.
    delegate(DESK, [{ actor: HELP, permissions: ['tickets.read'] }, { actor: ELSEWHERE, permissions: ['tickets.read'] }]);
    const elsewhere = await stageA(subject, { audience: CLIENT.elsewhere.id });
    expect(elsewhere.body['error']).toBe('invalid_target');
  });

  it('refuses an actor whose grant names only the peer channel (#3161)', async () => {
    delegate(DESK, [{ actor: HELP, permissions: ['tickets.read'], channels: ['peer'] }]);
    const res = await stageA(await idTokenFor(CLIENT.desk.id));
    expect(res.body['error']).toBe('invalid_target');
  });

  it('refuses an actor the host does not delegate to — and a grant is one-directional', async () => {
    const res = await stageA(await idTokenFor(CLIENT.desk.id), { audience: CLIENT.crm.id });
    expect(res.body).toEqual({ error: 'invalid_target', error_description: `this client does not delegate to ${CLIENT.crm.id}` });
    // The help desk may act for the desk; the desk may not act for the help desk.
    const reverse = await stageA(await idTokenFor(CLIENT.help.id), { audience: CLIENT.desk.id }, CLIENT.help);
    expect(reverse.body['error']).toBe('invalid_target');
  });
});

describe('token exchange B: the actor asks for a token for the host’s MCP endpoint (#1824)', () => {
  it('issues an access token for the host’s resource, acting for the user', async () => {
    const minted = await assertion();
    now += 10;
    const res = await stageB(minted);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      issued_token_type: TOKEN_TYPE.accessToken,
      token_type: 'Bearer',
      scope: 'tickets.read tickets.comment',
      // Never past the assertion it came from.
      expires_in: EXCHANGED_TOKEN_TTL_SECONDS - 10,
    });
    expect(res.body).not.toHaveProperty('refresh_token');
    expect(claimsOf(res.body['access_token'] as string)).toMatchObject({
      iss: ISSUER,
      sub: 'user-ann',
      aud: DESK_MCP,
      azp: CLIENT.help.id,
      client_id: CLIENT.help.id,
      act: { iss: ISSUER, sub: CLIENT.help.id },
      substrat_delegation: { stage: 'access', host: DESK, actor: HELP },
      iat: T0 + 10,
      exp: T0 + EXCHANGED_TOKEN_TTL_SECONDS,
    });
  });

  it('scopes to what was asked, what the assertion carries, and what the grant allows NOW', async () => {
    const minted = await assertion('tickets.read tickets.comment');
    expect((await stageB(minted, { scope: 'tickets.comment' })).body['scope']).toBe('tickets.comment');
    expect((await stageB(minted, { scope: 'tickets.delete' })).body['error']).toBe('invalid_scope');
    delegate(DESK, [{ actor: HELP, permissions: ['tickets.read', 'tickets.delete'] }]);
    expect((await stageB(minted)).body['scope']).toBe('tickets.read');
    delegate(DESK, [{ actor: HELP, permissions: ['tickets.delete'] }]);
    expect((await stageB(minted)).body['error']).toBe('invalid_scope');
  });

  it('refuses once the grant is revoked, even for an assertion minted while it stood', async () => {
    const minted = await assertion();
    delegate(DESK, '');
    const res = await stageB(minted);
    expect(res.status).toBe(400);
    expect(res.body['error']).toBe('invalid_grant');
    // The twin: delivered again, the same assertion works.
    delegate(DESK, [{ actor: HELP, permissions: ['tickets.read'] }]);
    expect((await stageB(minted)).status).toBe(200);
  });

  it('refuses once the grant is re-delivered as peer alone, for an assertion minted while it named mcp (#3161)', async () => {
    const minted = await assertion();
    delegate(DESK, [{ actor: HELP, permissions: ['tickets.read', 'tickets.comment'], channels: ['peer'] }]);
    expect((await stageB(minted)).body['error']).toBe('invalid_grant');
  });

  it('refuses when the actor’s client has been re-registered to another app', async () => {
    const minted = await assertion();
    // The help desk's client now belongs to the CRM, and the help desk to a new client.
    register(TEAM, [
      TEAM_APPS[0]!,
      { appScopeId: HELP, clientId: 'help-client-2', hostname: 'help.acme.test' },
      { appScopeId: CRM, clientId: CLIENT.help.id, hostname: 'crm.acme.test' },
    ]);
    expect((await stageB(minted)).body['error']).toBe('invalid_grant');
  });

  it('refuses when the host’s client is no longer bound to the host', async () => {
    const minted = await assertion();
    register(TEAM, TEAM_APPS.filter((a) => a.appScopeId !== DESK));
    expect((await stageB(minted)).body['error']).toBe('invalid_grant');
  });

  it('refuses when the actor app has moved to another team since the assertion was minted', async () => {
    const minted = await assertion();
    // Same scope, same client, same grant row: only the team changed, which a later
    // delivery is allowed to do (`syncPlaceRegistrations`).
    register(TEAM, TEAM_APPS.filter((a) => a.appScopeId !== HELP));
    register(OTHER_TEAM, [TEAM_APPS[1]!]);
    expect((await stageB(minted)).body['error']).toBe('invalid_grant');
  });

  it('refuses an assertion addressed to another client, and one presented by the host itself', async () => {
    const minted = await assertion();
    delegate(DESK, [{ actor: HELP, permissions: ['tickets.read'] }, { actor: CRM, permissions: ['tickets.read'] }]);
    expect((await stageB(minted, {}, CLIENT.crm)).body['error']).toBe('invalid_grant');
    expect((await stageB(minted, {}, CLIENT.desk)).body['error']).toBe('invalid_grant');
  });

  it('refuses an assertion addressed to the actor app’s previous client', async () => {
    const minted = await assertion();
    // The help desk's client rotated in place: the app is the same, the client is not.
    register(TEAM, [TEAM_APPS[0]!, { appScopeId: HELP, clientId: CLIENT.helpRotated.id, hostname: 'help.acme.test' }, TEAM_APPS[2]!]);
    expect((await stageB(minted, {}, CLIENT.helpRotated)).body['error']).toBe('invalid_grant');
  });

  it('refuses an issuer-signed token that names the right apps but is not an assertion', async () => {
    const minted = claimsOf(await assertion());
    const access = await signWith(issuerKey.privateKey, {
      ...minted,
      substrat_delegation: { stage: 'access', host: DESK, actor: HELP },
    });
    expect((await stageB(access)).body['error']).toBe('invalid_grant');
    // The twin: the same claims as an assertion are accepted.
    expect((await stageB(await signWith(issuerKey.privateKey, minted))).status).toBe(200);
  });

  it('refuses an assertion without the assertion marker in its audience, or without its host client', async () => {
    const minted = claimsOf(await assertion());
    const unmarked = await signWith(issuerKey.privateKey, { ...minted, aud: CLIENT.help.id });
    expect((await stageB(unmarked)).body['error']).toBe('invalid_grant');
    const markerOnly = await signWith(issuerKey.privateKey, { ...minted, aud: [DELEGATION_ASSERTION_AUDIENCE] });
    expect((await stageB(markerOnly)).body['error']).toBe('invalid_grant');
    const delegation = minted['substrat_delegation'] as Record<string, unknown>;
    const hostless = await signWith(issuerKey.privateKey, {
      ...minted,
      azp: CLIENT.desk.id,
      substrat_delegation: { ...delegation, host_client: undefined },
    });
    expect((await stageB(hostless)).body['error']).toBe('invalid_grant');
    // The host binding is read from the claim, not from the token's parties.
    const otherHost = await signWith(issuerKey.privateKey, { ...minted, substrat_delegation: { ...delegation, host_client: CLIENT.crm.id } });
    expect((await stageB(otherHost)).body['error']).toBe('invalid_grant');
    // The twin: re-signed exactly as minted, it is accepted.
    expect((await stageB(await signWith(issuerKey.privateKey, minted))).status).toBe(200);
  });

  it('refuses an assertion that has expired, and a token of the right shape this issuer did not sign', async () => {
    const minted = await assertion();
    now += EXCHANGED_TOKEN_TTL_SECONDS;
    expect((await stageB(minted)).body['error']).toBe('invalid_grant');
    now = T0;
    const forged = await signWith(strangerKey.privateKey, claimsOf(minted));
    expect((await stageB(forged)).body['error']).toBe('invalid_grant');
  });

  it('refuses an access token presented as an assertion: B takes only A’s product', async () => {
    const access = (await stageB(await assertion())).body['access_token'] as string;
    const res = await stageB(access);
    expect(res.body['error']).toBe('invalid_grant');
  });

  it('refuses a subject token type other than jwt', async () => {
    const res = await stageB(await assertion(), { subject_token_type: TOKEN_TYPE.accessToken });
    expect(res.body['error']).toBe('invalid_request');
  });

  it('refuses a missing resource, two resources, and a resource that is not the host’s', async () => {
    const minted = await assertion();
    const params = { subject_token: minted, subject_token_type: TOKEN_TYPE.jwt };
    expect((await exchange(CLIENT.help, params)).body['error']).toBe('invalid_request');
    expect((await stageB(minted, { resource: [DESK_MCP, DESK_MCP] })).body['error']).toBe('invalid_target');
    expect((await stageB(minted, { resource: CRM_MCP })).body['error']).toBe('invalid_target');
    expect((await stageB(minted, { resource: 'https://nobody.test/api/mcp' })).body['error']).toBe('invalid_target');
  });
});

describe('token exchange C: the actor asks, in one step, for a token for the host itself (#3161)', () => {
  /** The help desk acting for the desk's users, on the peer channel as well as MCP. */
  beforeEach(() => {
    delegate(DESK, [{ actor: HELP, permissions: ['tickets.read', 'tickets.comment'], channels: ['mcp', 'peer'] }]);
  });

  /**
   * The person signed in at the actor: the actor's own id_token, `aud` the actor, no `azp`. It
   * carries an address that is NOT the issuer's record of Ann, so a token minted with it shows
   * where its address came from.
   */
  const actorLogin = (extra: Record<string, unknown> = {}) =>
    idTokenFor(CLIENT.help.id, { email: 'not-the-record@elsewhere.test', email_verified: false, ...extra });

  const stageC = (subject: string, extra: Record<string, string | string[]> = {}, client: Client = CLIENT.help) =>
    exchange(client, {
      subject_token: subject,
      subject_token_type: TOKEN_TYPE.idToken,
      requested_token_type: TOKEN_TYPE.accessToken,
      audience: CLIENT.desk.id,
      ...extra,
    });

  it('issues an access token for the host, acting for the person, scoped to the grant', async () => {
    const res = await stageC(await actorLogin());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      access_token: expect.any(String),
      issued_token_type: TOKEN_TYPE.accessToken,
      token_type: 'Bearer',
      expires_in: EXCHANGED_TOKEN_TTL_SECONDS,
      scope: 'tickets.read tickets.comment',
    });
    expect(claimsOf(res.body['access_token'] as string)).toEqual({
      iss: ISSUER,
      sub: 'user-ann',
      aud: CLIENT.desk.id,
      azp: CLIENT.help.id,
      client_id: CLIENT.help.id,
      scope: 'tickets.read tickets.comment',
      act: { iss: ISSUER, sub: CLIENT.help.id },
      substrat_delegation: { stage: 'peer', host: DESK, actor: HELP },
      email: 'ann@acme.test',
      email_verified: true,
      iat: T0,
      exp: T0 + EXCHANGED_TOKEN_TTL_SECONDS,
      jti: expect.any(String),
    });
    expect(logged).toEqual([
      `auth-server: token exchange ${JSON.stringify({ stage: 'peer', host: DESK, actor: HELP, scope: 'tickets.read tickets.comment' })}`,
    ]);
  });

  it('takes the actor’s own access token too', async () => {
    const access = await idTokenFor(CLIENT.desk.id, { aud: 'https://anything.test', azp: CLIENT.help.id, client_id: CLIENT.help.id });
    expect((await stageC(access, { subject_token_type: TOKEN_TYPE.accessToken })).status).toBe(200);
  });

  it('says what the issuer holds: unverified as false, a placeholder as nothing, and refuses a subject that is no user here', async () => {
    // An address the issuer has not verified is said to be unverified, not left out.
    sql.exec("UPDATE user SET email_verified = 0 WHERE id = 'user-ann'");
    expect(claimsOf((await stageC(await actorLogin({ email_verified: true }))).body['access_token'] as string)).toMatchObject({
      email: 'ann@acme.test',
      email_verified: false,
    });
    // A BankID placeholder (#2938) is no address, as userinfo also treats it.
    sql.exec("UPDATE user SET email = 'bankid-x@bankid.placeholder.invalid', email_verified = 0 WHERE id = 'user-ann'");
    const claims = claimsOf((await stageC(await actorLogin())).body['access_token'] as string);
    expect(claims).not.toHaveProperty('email');
    expect(claims).not.toHaveProperty('email_verified');
    expect((await stageC(await actorLogin({ sub: 'user-nobody' }))).body['error']).toBe('invalid_grant');
  });

  /**
   * A subject token, and the assertion A mints, are JWTs: issued just before a ban, they verify
   * after it. So each exchange judges the ban itself, in the no-user refusal's words.
   */
  it('acts for nobody banned at this issuer, at A, B or C, and a ban that has run out is no ban', async () => {
    const refusal = { error: 'invalid_grant', error_description: 'the subject is not a user of this issuer' };
    const minted = await assertion();
    const all = async () => [await stageC(await actorLogin()), await stageA(await idTokenFor(CLIENT.desk.id)), await stageB(minted)];

    sql.exec("UPDATE user SET banned = 1, ban_expires = NULL WHERE id = 'user-ann'");
    for (const res of await all()) expect(res).toMatchObject({ status: 400, body: refusal });
    sql.exec("UPDATE user SET ban_expires = ? WHERE id = 'user-ann'", (now + 60) * 1000);
    for (const res of await all()) expect(res).toMatchObject({ status: 400, body: refusal });

    sql.exec("UPDATE user SET ban_expires = ? WHERE id = 'user-ann'", (now - 60) * 1000);
    for (const res of await all()) expect(res.status).toBe(200);
    // And A, like C, acts for no subject that is not a user here.
    expect((await stageA(await idTokenFor(CLIENT.desk.id, { sub: 'user-nobody' }))).body).toMatchObject(refusal);
  });

  it('narrows to the requested scope, and refuses a scope the grant does not cover', async () => {
    expect((await stageC(await actorLogin(), { scope: 'tickets.read tickets.delete' })).body['scope']).toBe('tickets.read');
    expect((await stageC(await actorLogin(), { scope: 'tickets.delete' })).body['error']).toBe('invalid_scope');
  });

  /**
   * The token is presented to the host on a peer call, so by the ordinary rules it must be a
   * bearer at NO app: carrying `act`, it is admitted only where the host opted into a
   * delegated channel, never as the person's own token at the host's or the actor's API.
   */
  it('is a bearer at no app by the ordinary rules, and no exchange takes it as a subject', async () => {
    const minted = (await stageC(await actorLogin())).body['access_token'] as string;
    const verifierFor = (clientId: string) =>
      oidcAuthProvider({ issuer: ISSUER, keys: async () => issuerKey.publicKey, clientId, resourceOf: mcpResourceOf });
    const bearer = new Headers({ authorization: `Bearer ${minted}` });
    expect(await verifierFor(CLIENT.desk.id).resolve(bearer, `${DESK_ORIGIN}/api/tickets`)).toBeNull();
    expect(await verifierFor(CLIENT.help.id).resolve(bearer, `${HELP_ORIGIN}/api/tickets`)).toBeNull();

    // B takes only an assertion; C and A refuse a delegated subject (it has a delegation claim,
    // so it is read as B's, and refused there).
    expect((await stageB(minted)).body['error']).toBe('invalid_grant');
    expect((await stageC(minted, { subject_token_type: TOKEN_TYPE.accessToken })).body['error']).toBe('invalid_grant');
    expect((await stageA(minted, { subject_token_type: TOKEN_TYPE.accessToken }, CLIENT.desk)).body['error']).toBe('invalid_grant');
  });

  it('refuses a subject that is already delegated: no chaining', async () => {
    expect((await stageC(await actorLogin({ act: { sub: CLIENT.crm.id } }))).body['error']).toBe('invalid_grant');
  });

  /**
   * The check that keeps an app from acting for a person with a token ANOTHER app holds: the
   * host's own login of the person first, which the actor must not be able to trade.
   */
  it('refuses a subject token that was not issued to the actor', async () => {
    const cases = [
      await idTokenFor(CLIENT.desk.id),
      await actorLogin({ azp: CLIENT.desk.id }),
      await actorLogin({ client_id: CLIENT.crm.id }),
      await actorLogin({ azp: CLIENT.help.id, client_id: CLIENT.crm.id }),
      await actorLogin({ aud: [CLIENT.help.id, CLIENT.desk.id] }),
      // Unlike A, no MCP-resource token: one with no party is some MCP client's, not the actor's.
      await actorLogin({ aud: mcpResourceOf(HELP_ORIGIN) }),
    ];
    for (const subject of cases) expect((await stageC(subject)).body['error']).toBe('invalid_grant');
  });

  it('refuses a host whose grant names only mcp, and one that does not delegate to the actor at all', async () => {
    delegate(DESK, [{ actor: HELP, permissions: ['tickets.read'] }]);
    expect((await stageC(await actorLogin())).body['error']).toBe('invalid_target');
    expect((await stageC(await actorLogin(), { audience: CLIENT.crm.id })).body['error']).toBe('invalid_target');
  });

  it('refuses a host that is no place of the actor’s team, and the actor itself', async () => {
    delegate(ELSEWHERE, [{ actor: HELP, permissions: ['tickets.read'], channels: ['peer'] }]);
    // Even granted: the contract does not refuse an app delegating to itself, so this does.
    delegate(HELP, [{ actor: HELP, permissions: ['tickets.read'], channels: ['peer'] }]);
    for (const audience of [CLIENT.stranger.id, CLIENT.elsewhere.id, CLIENT.help.id]) {
      expect((await stageC(await actorLogin(), { audience })).body['error']).toBe('invalid_target');
    }
  });

  it.each([
    ['a resource', { resource: DESK_MCP }],
    ['no audience', { audience: [] }],
    ['two audiences', { audience: [CLIENT.desk.id, CLIENT.crm.id] }],
    ['an unsupported subject token type', { subject_token_type: 'urn:ietf:params:oauth:token-type:saml2' }],
  ])('refuses a request with %s', async (_why, extra) => {
    expect((await stageC(await actorLogin(), extra)).body['error']).toBe('invalid_request');
  });

  it('refuses a subject token that is not live', async () => {
    expect((await stageC(await actorLogin({ exp: now }))).body['error']).toBe('invalid_grant');
  });
});

describe("token exchange C for the host's MCP endpoint: the person exchange (#3360)", () => {
  const HELP_MCP = mcpResourceOf(HELP_ORIGIN);
  /** The MCP client the person uses at the help desk: no app of the team, any client at all. */
  const MCP_CLIENT = 'claude-desktop';

  beforeEach(() => {
    personSwitch = true;
    syncPlatformResources(sql, { appScopeId: HELP, identifiers: [HELP_MCP] }, now * 1000);
    delegate(DESK, [{ actor: HELP, permissions: ['tickets.read', 'tickets.comment'], channels: ['mcp', 'peer'] }]);
  });

  /** The person's bearer at the help desk's own MCP endpoint, as its MCP client holds it. */
  const bearerAtHelp = (extra: Record<string, unknown> = {}) =>
    signWith(issuerKey.privateKey, { iss: ISSUER, sub: 'user-ann', aud: HELP_MCP, azp: MCP_CLIENT, iat: now, exp: now + 3600, ...extra });

  const person = (subject: string, extra: Record<string, string | string[]> = {}, client: Client = CLIENT.help) =>
    exchange(client, {
      subject_token: subject,
      subject_token_type: TOKEN_TYPE.accessToken,
      requested_token_type: TOKEN_TYPE.accessToken,
      resource: DESK_MCP,
      ...extra,
    });

  it("issues a token for the host's MCP endpoint as the person, carrying the MCP client, which the host admits on its MCP channel", async () => {
    // The host's verifier judges `iat` by the real clock, so the issuer's is the real one here.
    now = Math.floor(Date.now() / 1000);
    const res = await person(await bearerAtHelp());
    expect(res.body).toEqual({
      access_token: expect.any(String),
      issued_token_type: TOKEN_TYPE.accessToken,
      token_type: 'Bearer',
      expires_in: EXCHANGED_TOKEN_TTL_SECONDS,
      scope: 'tickets.read tickets.comment',
    });
    const minted = res.body['access_token'] as string;
    expect(claimsOf(minted)).toMatchObject({
      sub: 'user-ann',
      aud: DESK_MCP,
      azp: CLIENT.help.id,
      client_id: CLIENT.help.id,
      act: { iss: ISSUER, sub: CLIENT.help.id },
      substrat_delegation: { stage: 'person', host: DESK, actor: HELP, client: MCP_CLIENT },
    });
    const desk = oidcAuthProvider({
      issuer: ISSUER,
      keys: async () => issuerKey.publicKey,
      clientId: CLIENT.desk.id,
      resourceOf: mcpResourceOf,
      delegation: { actors: [CLIENT.help.id] },
    });
    const subject = await desk.resolve(new Headers({ authorization: `Bearer ${minted}` }), DESK_MCP, { delegated: { resource: DESK_MCP } });
    expect(subject).toMatchObject({
      sub: 'user-ann',
      client: MCP_CLIENT,
      delegation: { actor: CLIENT.help.id, scope: ['tickets.read', 'tickets.comment'], client: MCP_CLIENT },
    });
  });

  it('is refused as a form this issuer does not take while the switch is off', async () => {
    personSwitch = false;
    expect((await person(await bearerAtHelp())).body['error']).toBe('invalid_request');
  });

  it('never outlives the bearer it came from', async () => {
    const res = await person(await bearerAtHelp({ exp: now + 40 }));
    expect(res.body['expires_in']).toBe(40);
    expect(claimsOf(res.body['access_token'] as string)['exp']).toBe(now + 40);
  });

  it("refuses a subject that is not the person's bearer at the actor's own endpoint", async () => {
    const cases = [
      // The host's own endpoint, another app's, two audiences, and the actor's own sign-in.
      await bearerAtHelp({ aud: DESK_MCP }),
      await bearerAtHelp({ aud: CRM_MCP }),
      await bearerAtHelp({ aud: [HELP_MCP, DESK_MCP] }),
      // Another issuer's userinfo is not this one's: only this issuer's own is set aside.
      await bearerAtHelp({ aud: [HELP_MCP, 'https://elsewhere.test/api/auth/oauth2/userinfo'] }),
      await idTokenFor(CLIENT.help.id),
      // Already delegated: no chaining.
      await bearerAtHelp({ act: { iss: ISSUER, sub: CLIENT.crm.id } }),
      // No client holds it, or two say they do.
      await bearerAtHelp({ azp: undefined }),
      await bearerAtHelp({ client_id: CLIENT.crm.id }),
    ];
    for (const subject of cases) expect((await person(subject)).body['error']).toBe('invalid_grant');
    // The twin: `client_id` naming the same client as `azp` is one client.
    expect((await person(await bearerAtHelp({ client_id: MCP_CLIENT }))).status).toBe(200);
    // A client that asked `openid` holds this issuer's userinfo as a second audience: still the person's bearer.
    expect((await person(await bearerAtHelp({ aud: [HELP_MCP, `${ISSUER}/api/auth/oauth2/userinfo`] }))).status).toBe(200);
  });

  it('refuses a grant naming only one of the two channels', async () => {
    delegate(DESK, [{ actor: HELP, permissions: ['tickets.read'], channels: ['mcp'] }]);
    expect((await person(await bearerAtHelp())).body['error']).toBe('invalid_target');
    delegate(DESK, [{ actor: HELP, permissions: ['tickets.read'], channels: ['peer'] }]);
    expect((await person(await bearerAtHelp())).body['error']).toBe('invalid_target');
  });

  it("refuses a resource of no app of the actor's team, of an app that grants nothing, and the actor's own", async () => {
    const ELSEWHERE_MCP = mcpResourceOf('https://elsewhere.test');
    syncPlatformResources(sql, { appScopeId: ELSEWHERE, identifiers: [ELSEWHERE_MCP] }, now * 1000);
    delegate(ELSEWHERE, [{ actor: HELP, permissions: ['tickets.read'], channels: ['mcp', 'peer'] }]);
    for (const resource of [ELSEWHERE_MCP, CRM_MCP, HELP_MCP, 'https://unknown.test/api/mcp']) {
      expect((await person(await bearerAtHelp(), { resource })).body['error']).toBe('invalid_target');
    }
  });

  it("carries the person's own keys as a marker with no scope, and a requested scope narrows it to a list", async () => {
    delegate(DESK, [{ actor: HELP, permissions: 'own', channels: ['mcp', 'peer'] }]);
    const res = await person(await bearerAtHelp());
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('scope');
    const claims = claimsOf(res.body['access_token'] as string);
    expect(claims).not.toHaveProperty('scope');
    expect(claims['substrat_delegation']).toEqual({ stage: 'person', host: DESK, actor: HELP, client: MCP_CLIENT, keys: 'own' });
    expect((await person(await bearerAtHelp(), { scope: 'tickets.read' })).body['scope']).toBe('tickets.read');
  });
});

describe('what the consent screen says an MCP connection reaches (#3360)', () => {
  const HELP_MCP = mcpResourceOf(HELP_ORIGIN);
  beforeEach(() => syncPlatformResources(sql, { appScopeId: HELP, identifiers: [HELP_MCP] }, now * 1000));

  it("says the app reaches other apps as the person only where the exchange would mint it a token", () => {
    // The default grant names the mcp channel alone: no person exchange.
    expect(reachesOtherAppsAsPerson(sql, HELP_MCP, true)).toBe(false);
    delegate(DESK, [{ actor: HELP, permissions: ['tickets.read'], channels: ['mcp', 'peer'] }]);
    expect(reachesOtherAppsAsPerson(sql, HELP_MCP, true)).toBe(true);
    // The switch off, a resource that is the host's own, or no platform resource at all.
    expect(reachesOtherAppsAsPerson(sql, HELP_MCP, false)).toBe(false);
    expect(reachesOtherAppsAsPerson(sql, DESK_MCP, true)).toBe(false);
    expect(reachesOtherAppsAsPerson(sql, 'https://unknown.test/api/mcp', true)).toBe(false);
    // A host of another team does not count, as the exchange refuses it.
    delegate(DESK, []);
    delegate(ELSEWHERE, [{ actor: HELP, permissions: ['tickets.read'], channels: ['mcp', 'peer'] }]);
    expect(reachesOtherAppsAsPerson(sql, HELP_MCP, true)).toBe(false);
  });

  it('answers only for a pending authorize request the issuer signed, and only for its own client and resource', async () => {
    delegate(DESK, [{ actor: HELP, permissions: ['tickets.read'], channels: ['mcp', 'peer'] }]);
    const query = (resource: string | string[], client: string | null = 'mcp-client') => {
      const params = new URLSearchParams({ response_type: 'code', exp: String(now + 600), sig: 'signed' });
      if (client !== null) params.set('client_id', client);
      for (const r of [resource].flat()) params.append('resource', r);
      return params.toString();
    };
    // The plugin's check, standing in: exactly the queries this issuer signed.
    const signed = new Set([query(HELP_MCP), query(DESK_MCP), query([HELP_MCP, DESK_MCP]), query(HELP_MCP, null)]);
    const verify = async (q: string) => signed.has(q);
    expect(await consentReach(sql, query(HELP_MCP), true, verify)).toBe(true);
    expect(await consentReach(sql, query(DESK_MCP), true, verify)).toBe(false);
    // Not signed by the issuer (or expired): no answer, whatever the resource.
    expect(await consentReach(sql, query(HELP_MCP, 'another-client'), true, verify)).toBe(false);
    expect(await consentReach(sql, query(HELP_MCP).replace('sig=signed', 'sig=forged'), true, verify)).toBe(false);
    // Signed, but not naming exactly one client and one resource.
    expect(await consentReach(sql, query([HELP_MCP, DESK_MCP]), true, verify)).toBe(false);
    expect(await consentReach(sql, query(HELP_MCP, null), true, verify)).toBe(false);
    // A bare resource, as the read once took it, is not an authorize request; nor is the switch off.
    expect(await consentReach(sql, HELP_MCP, true, verify)).toBe(false);
    expect(await consentReach(sql, { resource: HELP_MCP }, true, verify)).toBe(false);
    expect(await consentReach(sql, query(HELP_MCP), false, verify)).toBe(false);
  });
});

describe("the person exchange's own limit (#3360)", () => {
  const HELP_MCP = mcpResourceOf(HELP_ORIGIN);
  let store: ExactStore;

  beforeEach(() => {
    personSwitch = true;
    syncPlatformResources(sql, { appScopeId: HELP, identifiers: [HELP_MCP] }, now * 1000);
    delegate(DESK, [{ actor: HELP, permissions: ['tickets.read'], channels: ['mcp', 'peer'] }]);
    sql.exec("INSERT INTO user (id, name, email, email_verified) VALUES ('user-bob', 'Bob', 'bob@acme.test', 1)");
    // The issuer's own client check and its count, as the DO binds them: the plugin's introspect
    // answers 200 for a client's own secret, behind the limiter that counts clients.
    store = memoryStore(() => now * 1000);
    const secrets = new Map<string, string>(Object.values(CLIENT).map((c) => [c.id, c.secret]));
    const plugin = async (r: Request) => {
      const form = new URLSearchParams(await r.text());
      return new Response('{}', { status: secrets.get(form.get('client_id') ?? '') === form.get('client_secret') ? 200 : 401 });
    };
    const counted = limitClientAuth(plugin as never, { store, exact: store, clientIpHeader: 'cf-connecting-ip' }, '/api/auth');
    // The DO's `authenticateClient`: an introspect request carrying the client's own credentials.
    const check = (id: string, secret: string) =>
      new Request(`${ISSUER}/api/auth/oauth2/introspect`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: 'check', client_id: id, client_secret: secret }).toString(),
      });
    depsOver = {
      authenticate: async (id, secret, count) => {
        const r = check(id, secret);
        return (await counted((count === 'person' ? uncountedForClient(r as never) : r) as never)).status === 200;
      },
      personLimit: personExchangeLimit(store),
    };
  });

  const bearerOf = (sub: string) =>
    signWith(issuerKey.privateKey, { iss: ISSUER, sub, aud: HELP_MCP, azp: 'mcp-client', iat: now, exp: now + 3600 });
  const person = async (sub: string) =>
    exchange(CLIENT.help, {
      subject_token: await bearerOf(sub),
      subject_token_type: TOKEN_TYPE.accessToken,
      requested_token_type: TOKEN_TYPE.accessToken,
      resource: DESK_MCP,
    });
  const peerAsPerson = async () =>
    exchange(CLIENT.help, {
      subject_token: await idTokenFor(CLIENT.help.id),
      subject_token_type: TOKEN_TYPE.idToken,
      requested_token_type: TOKEN_TYPE.accessToken,
      audience: CLIENT.desk.id,
    });

  it('gives one person a token for each of more than a hundred apps in one go', async () => {
    for (let i = 0; i < 120; i++) expect((await person('user-ann')).status).toBe(200);
  });

  it("refuses one person past their own limit, and leaves another person's exchange and the app's peer calls as they were", async () => {
    for (let i = 0; i < PERSON_EXCHANGE_RULE.max; i++) expect((await person('user-ann')).status).toBe(200);
    const refused = await person('user-ann');
    expect(refused.status).toBe(429);
    expect(refused.body['error']).toBe('slow_down');
    expect(refused.retryAfter).toBeGreaterThan(0);
    expect((await person('user-bob')).status).toBe(200);
    expect((await peerAsPerson()).status).toBe(200);
  });

  it("spends nothing of the person's limit for a caller that cannot authenticate as the client", async () => {
    const bearer = await bearerOf('user-ann');
    const form = { subject_token: bearer, subject_token_type: TOKEN_TYPE.accessToken, requested_token_type: TOKEN_TYPE.accessToken, resource: DESK_MCP };
    for (let i = 0; i <= PERSON_EXCHANGE_RULE.max; i++) {
      expect((await exchange({ id: CLIENT.help.id, secret: 'not-the-secret' }, form)).body['error']).toBe('invalid_client');
    }
    expect((await person('user-ann')).status).toBe(200);
  });
});

describe("the person's own keys as a grant (#3360)", () => {
  beforeEach(() => {
    delegate(DESK, [{ actor: HELP, permissions: 'own', channels: ['mcp', 'peer'] }]);
  });

  it('is stored and read back as the form it is, never as a list of its letters', () => {
    expect(grantFor(sql, DESK, HELP)).toEqual({ permissions: 'own', channels: ['mcp', 'peer'] });
  });

  it('reaches the MCP channel through A and B, carried as a marker', async () => {
    const minted = await assertion();
    expect(claimsOf(minted)).not.toHaveProperty('scope');
    const res = await stageB(minted);
    expect(res.status).toBe(200);
    expect(claimsOf(res.body['access_token'] as string)['substrat_delegation']).toEqual({ stage: 'access', host: DESK, actor: HELP, keys: 'own' });
    // A grant narrowed to a list since the assertion was minted holds B to that list.
    delegate(DESK, [{ actor: HELP, permissions: ['tickets.read'] }]);
    expect((await stageB(minted)).body['scope']).toBe('tickets.read');
  });

  it('is refused on the peer channel, which carries a key list only', async () => {
    const res = await exchange(CLIENT.help, {
      subject_token: await idTokenFor(CLIENT.help.id),
      subject_token_type: TOKEN_TYPE.idToken,
      requested_token_type: TOKEN_TYPE.accessToken,
      audience: CLIENT.desk.id,
    });
    expect(res.body['error']).toBe('invalid_target');
  });
});

describe('token exchange: what a refusal leaves behind (#1824)', () => {
  const refusals = () => logged.filter((l) => l.startsWith('auth-server: token exchange refused '));
  const parsed = (line: string) => JSON.parse(line.slice('auth-server: token exchange refused '.length)) as Record<string, unknown>;

  it('logs one line per refusal: the stage, the error and the authenticated client, and nothing else', async () => {
    const subject = await idTokenFor(CLIENT.desk.id);
    await stageA(subject, { audience: CLIENT.crm.id });
    expect(refusals()).toHaveLength(1);
    expect(parsed(refusals()[0]!)).toEqual({ stage: 'assertion', error: 'invalid_target', client: CLIENT.desk.id });
    // No token, no subject, no description text.
    expect(refusals()[0]).not.toContain(subject);
    expect(refusals()[0]).not.toContain('user-ann');
    expect(refusals()[0]).not.toContain('delegate');

    const minted = await assertion();
    delegate(DESK, '');
    await stageB(minted);
    expect(parsed(refusals()[1]!)).toEqual({ stage: 'access', error: 'invalid_grant', client: CLIENT.help.id });
    expect(refusals()[1]).not.toContain(minted);
  });

  it('names no client that has not authenticated, and no stage before the subject is read', async () => {
    await stageA(await idTokenFor(CLIENT.desk.id), {}, { id: CLIENT.desk.id, secret: 'wrong' });
    expect(parsed(refusals()[0]!)).toEqual({ stage: null, error: 'invalid_client', client: null });
    await stageA('not-a-jwt');
    expect(parsed(refusals()[1]!)).toEqual({ stage: null, error: 'invalid_grant', client: CLIENT.desk.id });
  });

  it('names the peer stage on a refusal of exchange C (#3161)', async () => {
    await exchange(CLIENT.help, {
      subject_token: await idTokenFor(CLIENT.help.id),
      subject_token_type: TOKEN_TYPE.idToken,
      requested_token_type: TOKEN_TYPE.accessToken,
      audience: CLIENT.desk.id,
    });
    expect(parsed(refusals()[0]!)).toEqual({ stage: 'peer', error: 'invalid_target', client: CLIENT.help.id });
  });

  it('logs no refusal for an exchange that succeeds', async () => {
    await stageB(await assertion());
    expect(refusals()).toEqual([]);
  });
});
