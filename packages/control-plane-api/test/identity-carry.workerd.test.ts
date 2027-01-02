import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RUNTIME_BASELINE, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import {
  importWireSigningKey,
  signWireEnvelope,
  WIRE_AUDIENCE_VAR,
  WIRE_ENVELOPE_HEADER,
  WIRE_PLATFORM_KEYS_VAR,
  WIRE_ROUTER_KEYS_VAR,
  WIRE_SIGNATURE_HEADER,
  WIRE_STATE_VAR,
  wireRequestBinding,
  type WireSigningKey,
} from '@substrat-run/contracts/wire-signing';
import type { VerticalBundle } from '../src/deploy.js';
import { platformSignedFetch } from '../src/platform-wire.js';
import { VerticalClient } from '../src/vertical-client.js';
import { PLATFORM_ENTRY_MODULE, PLATFORM_IDENTITY_MODULE, PLATFORM_ROUTES_MODULE, withPlatformEntry } from '../src/platform-entry.js';

/**
 * The platform's identity routes, on workerd, over vertical-auth's own `IdentityDO`: each script is what
 * `withPlatformEntry` uploads, called with envelopes the entry verifies. The app reaches its store as an
 * app does, through its own class's methods, so what is carried is what the app then finds.
 */
const path = (p: string) => JSON.stringify(fileURLToPath(new URL(p, import.meta.url)));
const APP = `
import { CloudflareScopeHost, defineScopeDO } from ${path('../../adapter-cloudflare/src/index.ts')};
import { registerScopeSweepHost } from ${path('../../vertical-host/src/scope-sweep-host.ts')};
import { withInvocationLog } from ${path('../../vertical-host/src/invocation-log.ts')};
import { IdentityDO as Store } from ${path('../../vertical-auth/src/identity-do.ts')};
export const ScopeDO = defineScopeDO([], {});
registerScopeSweepHost((env) => new CloudflareScopeHost({ scope: env.SCOPE }));
/** The app's own class: the store, and the test's way to its SQL. */
export class IdentityDO extends Store {
  async run(query, params) { return [...this.ctx.storage.sql.exec(query, ...params)]; }
  /** Carry calls started in one turn, and then a write: each call has read the rows before any of them writes. */
  async atOnce(calls, query) {
    const under = calls.map(([op, input]) => this.substratIdentityCarry(op, input));
    if (query) this.ctx.storage.sql.exec(query);
    return Promise.all(under);
  }
}
export default withInvocationLog({
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/test') return new Response('the app answered ' + url.pathname);
    const { tenant, method, args } = await request.json();
    const store = env.PEOPLE.get(env.PEOPLE.idFromName(tenant));
    return Response.json((await store[method](...args)) ?? null);
  },
}, { routerSecret: (env) => env.ROUTER_SECRET });`;

const PLATFORM_VALUE = 'platform-legacy-value';
const TENANT = '01JZ0000000000000000TEN001';
const SCOPE = '01JZ0000000000000000SCP001';
const OTHER = '01JZ0000000000000000SCP002';
const ORIGIN = 'https://vertical';
const encoder = new TextEncoder();

let app: string;
let platform: WireSigningKey;
let platformKey: string;
let router: WireSigningKey;
let keys: Record<string, string>;
const runtimes: Miniflare[] = [];
beforeAll(async () => {
  const out = await build({
    stdin: { contents: APP, loader: 'ts', resolveDir: fileURLToPath(new URL('.', import.meta.url)) },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    conditions: ['workerd', 'worker', 'import'],
    mainFields: ['module', 'main'],
    external: ['cloudflare:*', 'node:*'],
    write: false,
  });
  app = out.outputFiles[0]!.text;
  const [r, p] = await Promise.all([generateScopeStoreKeyPair(), generateScopeStoreKeyPair()]);
  [router, platform] = await Promise.all([importWireSigningKey(r.privateKey), importWireSigningKey(p.privateKey)]);
  platformKey = p.privateKey;
  keys = { [WIRE_ROUTER_KEYS_VAR]: r.publicKey, [WIRE_PLATFORM_KEYS_VAR]: p.publicKey };
});
afterAll(async () => {
  await Promise.all(runtimes.map((mf) => mf.dispose()));
});

const bindings = [
  { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' },
  { type: 'durable_object_namespace', name: 'PEOPLE', class_name: 'IdentityDO' },
] as VerticalBundle['bindings'];

/** One script of the app, uploaded as the platform uploads it. */
function script(aud: string, state: string = 'dual', { dir, declared = bindings, carry = (source) => source }: { dir?: string; declared?: VerticalBundle['bindings']; carry?: (source: string) => string } = {}) {
  const uploaded = withPlatformEntry({
    entry: 'worker.js',
    modules: [{ name: 'worker.js', content: encoder.encode(app), contentType: 'application/javascript+module' }],
    bindings: declared,
    compatibilityFlags: ['nodejs_compat'],
  });
  expect(uploaded.entry).toBe(PLATFORM_ENTRY_MODULE);
  const lines: string[] = [];
  const mf = new Miniflare({
    modules: uploaded.modules.map((m) => ({ type: 'ESModule' as const, path: m.name, contents: ((text) => (m.name === PLATFORM_IDENTITY_MODULE ? carry(text) : text))(new TextDecoder().decode(m.content)) })),
    modulesRoot: '/',
    ...(dir ? { durableObjectsPersist: dir } : {}),
    compatibilityDate: RUNTIME_BASELINE,
    compatibilityFlags: uploaded.compatibilityFlags,
    bindings: { PLATFORM_SECRET: PLATFORM_VALUE, ROUTER_SECRET: 'router-value', ...keys, [WIRE_AUDIENCE_VAR]: aud, [WIRE_STATE_VAR]: state },
    durableObjects: { SCOPE: { className: 'ScopeDO', useSQLite: true }, PEOPLE: { className: 'IdentityDO', useSQLite: true } },
    handleRuntimeStdio(stdout, stderr) {
      stdout.on('data', (c: Buffer) => lines.push(c.toString()));
      stderr.on('data', (c: Buffer) => lines.push(c.toString()));
    },
  });
  runtimes.push(mf);
  const signed = async (op: string, body: string, by: WireSigningKey = platform) => {
    const url = `${ORIGIN}/internal/identity-carry/${op}`;
    const iss = by === platform ? 'platform' : 'router';
    const issued = await signWireEnvelope(by, { actor: 'platform', iss, kind: 'call', aud, tenantId: TENANT, scopeId: SCOPE, ...wireRequestBinding({ method: 'POST', url }), body } as Parameters<typeof signWireEnvelope>[1]);
    return { [WIRE_ENVELOPE_HEADER]: issued.header, [WIRE_SIGNATURE_HEADER]: issued.signature };
  };
  const post = async (op: string, body: string, headers: Record<string, string>) => {
    const res = await mf.dispatchFetch(`${ORIGIN}/internal/identity-carry/${op}`, { method: 'POST', headers, body });
    const text = await res.text();
    return { status: res.status, text, cache: res.headers.get('cache-control'), body: (text.startsWith('{') ? JSON.parse(text) : {}) as Record<string, any> };
  };
  return {
    lines,
    /** Stop the script and leave its objects' storage where it is. */
    stop: async () => {
      runtimes.splice(runtimes.indexOf(mf), 1);
      await mf.dispose();
    },
    signed,
    post,
    /** The control plane's own client of this script, signing or on the shared credential alone. */
    client: (sign = 'on') => new VerticalClient({
      baseUrl: ORIGIN,
      platformSecret: PLATFORM_VALUE,
      fetch: platformSignedFetch({ sign, key: platformKey, log: () => {} }, aud, (async (input: Request | string, init?: RequestInit) => {
        const req = new Request(input, init);
        const res = await mf.dispatchFetch(req.url, { method: req.method, headers: Object.fromEntries(req.headers), body: await req.text() });
        return new Response(await res.text(), { status: res.status, headers: Object.fromEntries(res.headers) });
      }) as typeof fetch),
    }),
    /** One call the platform signed. */
    async call(op: string, input: Record<string, unknown>) {
      const body = JSON.stringify({ tenantId: TENANT, ...input });
      return post(op, body, await signed(op, body));
    },
    /** One of the store's own methods, as the app calls it. */
    async store(method: string, ...args: unknown[]): Promise<any> {
      const res = await mf.dispatchFetch(`${ORIGIN}/test`, { method: 'POST', body: JSON.stringify({ tenant: TENANT, method, args }) });
      return res.json();
    },
    sql(query: string, ...params: unknown[]): Promise<any> {
      return this.store('run', query, params);
    },
  };
}
type Script = ReturnType<typeof script>;

const AUTH = JSON.stringify({ mode: 'oidc', issuer: 'https://issuer.example', clientId: 'c1', clientSecret: 'the-client-secret' });

/** A scope with a claimed owner, an open invite, a delivered sign-in and people of another app. */
async function filled(s: Script, scopeId = SCOPE): Promise<void> {
  await s.store('setPendingOwner', scopeId, 'P-owner');
  expect(await s.store('resolvePrincipal', scopeId, 'sub|owner')).toBe('P-owner');
  await s.store('setScopeConfig', scopeId, [{ key: 'substrat:auth', value: AUTH }]);
  await s.store('recordSite', scopeId, `desk-${scopeId.slice(-1)}`, 'Desk');
  await s.sql('INSERT INTO invite (token_hash, scope_id, principal, role_key, email) VALUES (?, ?, ?, ?, ?)', `hash-${scopeId}`, scopeId, 'P-invited', 'editor', 'invited@acme.example');
  for (const principal of ['P-ann', 'P-bob']) {
    await s.sql('INSERT INTO person_seat (scope_id, principal, roles) VALUES (?, ?, ?)', scopeId, principal, '["reader"]');
    await s.sql('INSERT INTO person_profile (scope_id, principal, name) VALUES (?, ?, ?)', scopeId, principal, 'Name');
    await s.sql('INSERT INTO person_login (scope_id, sub, principal, status, expires_at) VALUES (?, ?, ?, ?, ?)', scopeId, `sub|${principal}`, principal, 'in', '2027-01-01');
  }
}
const read = async (s: Script, scopeId = SCOPE) => (await s.call('read', { scopeId })).body;
const carried = (rows: unknown, moveId: string, expect: unknown = { kind: 'none' }, scopeId = SCOPE) => ({ scopes: [{ scopeId, moveId, expect, rows }] });
const digest = expect.stringMatching(/^[0-9a-f]{64}$/);

describe('the platform’s identity routes, as uploaded', () => {
  let a: Script;
  beforeAll(async () => {
    a = script('script-a');
    await filled(a);
  });

  it('answer only a call the platform signed', async () => {
    const body = JSON.stringify({ tenantId: TENANT, scopeId: SCOPE });
    const shared = { 'x-substrat-platform': PLATFORM_VALUE };
    for (const headers of [{}, shared, { ...shared, ...(await a.signed('look', body)) }, { ...shared, ...(await a.signed('read', `${body} `)) }]) {
      const refused = await a.post('read', body, headers);
      expect(refused).toMatchObject({ status: 403, body: { reason: 'not-signed' } });
    }
    // A signature is not enough: the router's is not the platform's.
    expect((await a.post('read', body, { ...shared, ...(await a.signed('read', body, router)) })).status).toBe(403);
    const answered = await a.post('read', body, await a.signed('read', body));
    expect(answered).toMatchObject({ status: 200, cache: 'no-store' });
  });

  it('answer nothing on a script that checks no signature, whatever the call carries', async () => {
    const plain = script('script-plain', 'legacy-only');
    const body = JSON.stringify({ tenantId: TENANT, scopeId: SCOPE });
    expect(await plain.post('read', body, { 'x-substrat-platform': PLATFORM_VALUE, ...(await plain.signed('read', body)) })).toMatchObject({ status: 403, body: { reason: 'not-signed' } });
  });

  it('leave every other request to the app, and log nothing they hand out', async () => {
    expect((await a.call('write', {})).text).toBe('the app answered /internal/identity-carry/write');
    const { rows } = await read(a);
    expect(JSON.stringify(rows)).toContain('the-client-secret');
    await expect.poll(() => a.lines.join('')).toContain('signed-accepted');
    expect(a.lines.join('')).not.toMatch(/the-client-secret|invited@acme/);
  });

  it('read every table by scope but the short-lived logins, and refuse a call that names none', async () => {
    const got = await read(a);
    expect(Object.keys(got['rows']).sort()).toEqual(['identity', 'invite', 'owner_of_record', 'person_profile', 'person_seat', 'scope_config', 'site']);
    expect(got).toMatchObject({ digest, empty: false, marks: { arrived: null, left: null }, sites: [SCOPE], ended: [] });
    expect(await a.call('read', { scopeId: 'x' })).toMatchObject({ status: 400, body: { reason: 'invalid' } });
  });
});

describe('one scope’s identity rows, from one script to another', () => {
  it('the app finds its people there, the logins of another app are asked for again, and another scope is not touched', async () => {
    const [a, b] = [script('a1'), script('b1')];
    await filled(a);
    await filled(b, OTHER);
    const [source, others] = [await read(a), await read(b, OTHER)];
    // What a provision and a plugin's login may have left there.
    await b.sql('INSERT INTO person_login (scope_id, sub, principal, status, expires_at) VALUES (?, ?, ?, ?, ?)', SCOPE, 'sub|old', 'P-old', 'in', '2027-01-01');
    const put = await b.call('replace', carried(source['rows'], 'M1'));
    expect(put).toMatchObject({ status: 200, body: { scopes: [{ scopeId: SCOPE, digest: source['digest'] }] } });
    expect(await b.store('resolvePrincipal', SCOPE, 'sub|owner')).toBe('P-owner');
    expect(await b.store('getScopeConfig', SCOPE)).toEqual({ 'substrat:auth': AUTH });
    expect(await b.sql('SELECT 1 FROM person_login WHERE scope_id = ?', SCOPE)).toEqual([]);
    expect(await read(b)).toMatchObject({ rows: source['rows'], marks: { arrived: { moveId: 'M1', digest: source['digest'] }, left: null } });
    expect((await read(b, OTHER))['digest']).toBe(others['digest']);
  });

  it('the digest sees a change and not a login, and `left` is written only while it holds', async () => {
    const a = script('a2');
    await filled(a);
    const { digest: before } = await read(a);
    await a.sql("UPDATE person_login SET expires_at = '2028-01-01'");
    expect((await a.call('look', { scopeId: SCOPE, digest: before })).body).toEqual({ unchanged: true, digest: before });
    await a.store('setScopeConfig', SCOPE, [{ key: 'GREETING', value: 'hello' }]);
    expect((await a.call('look', { scopeId: SCOPE, digest: before, leaving: 'M1' })).body).toEqual({ unchanged: false, digest });
    const now = await read(a);
    expect(now['marks']).toEqual({ arrived: null, left: null });
    expect((await a.call('look', { scopeId: SCOPE, digest: now['digest'], leaving: 'M1' })).body['unchanged']).toBe(true);
    // Rows no move brought here: `left` says nothing about how they came.
    expect(await read(a)).toMatchObject({ digest: now['digest'], marks: { arrived: null, left: { moveId: 'M1', digest: now['digest'] } } });
  });

  it('a digest stored before a new column holds after it', async () => {
    const a = script('a3');
    await filled(a);
    const { digest: before } = await read(a);
    await a.call('look', { scopeId: SCOPE, digest: before, leaving: 'M1' });
    await a.sql('ALTER TABLE identity ADD COLUMN added TEXT');
    const b = script('b3');
    await filled(b);
    const back = await a.call('replace', carried((await read(b))['rows'], 'M2', { kind: 'left', moveId: 'M1', digest: before }));
    expect(back.status).toBe(200);
  });

  it('rows are replaced only when they are what the caller expects; otherwise nothing is written', async () => {
    const [a, b] = [script('a4'), script('b4')];
    await filled(a);
    await filled(b);
    await b.store('setScopeConfig', SCOPE, [{ key: 'ONLY_HERE', value: '1' }]);
    const [source, held] = [await read(a), await read(b)];
    const refused = async (expected: unknown) => {
      expect(await b.call('replace', carried(source['rows'], 'M2', expected))).toMatchObject({ status: 409, body: { reason: 'unexpected' } });
      expect(await read(b)).toEqual(held);
    };
    await refused({ kind: 'none' });
    await refused({ kind: 'arrived', moveId: 'M1' });
    await refused({ kind: 'left', moveId: 'M1', digest: held['digest'] });
    await refused({ kind: 'digest', digest: source['digest'] });
    // Two scopes in one call: the second is refused, so the first is not written either.
    const both = { scopes: [...carried({}, 'M2', { kind: 'none' }, OTHER).scopes, ...carried(source['rows'], 'M2').scopes] };
    expect((await b.call('replace', both)).status).toBe(409);
    expect((await read(b, OTHER))['marks']['arrived']).toBeNull();
    // A person who has seen them says which rows go.
    expect((await b.call('replace', carried(source['rows'], 'M2', { kind: 'digest', digest: held['digest'] }))).status).toBe(200);
  });

  it('rows that change while a call runs are not replaced and not removed', async () => {
    const [a, b] = [script('a10'), script('b10')];
    await filled(a);
    const { rows, digest: d } = await read(a);
    // Two moves at once, both told that the scope holds nothing here: one of them writes.
    const said = await b.store('atOnce', ['M1', 'M2'].map((moveId) => ['replace', { ...carried(rows, moveId), ended: [] }]));
    expect(said).toEqual([expect.objectContaining({ ok: true }), expect.objectContaining({ ok: false, reason: 'changed' })]);
    expect((await read(b))['marks']['arrived']).toEqual({ moveId: 'M1', digest: d });
    // The rows a clear was told to remove, and one written since.
    const cleared = await b.store('atOnce', [['clear', { scopeId: SCOPE, expect: { kind: 'digest', digest: d } }]],
      "INSERT INTO scope_config (scope_id, key, value) VALUES ('" + SCOPE + "', 'LATE', '1')");
    expect(cleared).toEqual([expect.objectContaining({ ok: false, reason: 'changed' })]);
    expect((await read(b))['rows']['scope_config']).toHaveLength(2);
  });

  it('a scope that arrived and is leaving again keeps both marks, so a move that failed takes nothing away', async () => {
    const [u, s] = [script('u5'), script('s5')];
    await filled(u);
    const { rows, digest: d } = await read(u);
    await u.call('look', { scopeId: SCOPE, digest: d, leaving: 'M1' });
    await s.call('replace', carried(rows, 'M1'));
    // The next move got as far as its last look, and its route change was refused.
    await s.call('look', { scopeId: SCOPE, digest: d, leaving: 'M2' });
    expect((await read(s))['marks']).toEqual({ arrived: { moveId: 'M1', digest: d }, left: { moveId: 'M2', digest: d } });
    // Written to after it left: a person decides which rows go.
    const back = () => u.call('replace', carried(rows, 'M3', { kind: 'left', moveId: 'M1', digest: d }));
    await u.store('setScopeConfig', SCOPE, [{ key: 'AFTER', value: '1' }]);
    expect(await back()).toMatchObject({ status: 409, body: { reason: 'unexpected' } });
    expect((await read(u))['rows']['scope_config']).toHaveLength(2);
    await u.sql("DELETE FROM scope_config WHERE key = 'AFTER'");
    // Back where it came from: those rows left with M1 and are unchanged.
    expect((await back()).status).toBe(200);
    expect((await read(u))['marks']).toEqual({ arrived: { moveId: 'M3', digest: d }, left: null });
    // The same move's next try finds what its first one brought, whatever was written there since.
    await u.store('setScopeConfig', SCOPE, [{ key: 'LATE', value: '1' }]);
    expect((await u.call('replace', carried(rows, 'M4', { kind: 'arrived', moveId: 'M3' }))).status).toBe(200);
    expect((await read(u))['digest']).toBe(d);
  });

  it('an erasure mark is only added, and takes what is held about the person with it', async () => {
    const [a, b] = [script('a6'), script('b6')];
    await filled(a);
    for (const principal of ['P-ann', 'P-bob']) {
      await a.sql('INSERT INTO identity (scope_id, sub, principal) VALUES (?, ?, ?)', SCOPE, `sub|${principal}`, principal);
      await a.sql('INSERT INTO invite (token_hash, scope_id, principal, role_key, email) VALUES (?, ?, ?, ?, ?)', `hash-${principal}`, SCOPE, principal, 'editor', 'person@acme.example');
    }
    await b.sql('INSERT INTO person_erased (scope_id, principal) VALUES (?, ?)', SCOPE, 'P-ann');
    const there = await read(b);
    const put = await b.call('replace', carried((await read(a))['rows'], 'M1', { kind: 'digest', digest: there['digest'] }));
    // One mark more than was sent is not a failed write: the digest is of what the store holds now.
    const now = await read(b);
    expect(put).toMatchObject({ status: 200, body: { scopes: [{ scopeId: SCOPE, digest: now['digest'] }] } });
    expect(now['marks']['arrived']).toEqual({ moveId: 'M1', digest: now['digest'] });
    const people = () =>
      b.sql(`SELECT principal FROM (${['person_seat', 'person_profile', 'person_login', 'identity', 'invite'].map((t) => `SELECT principal FROM ${t}`).join(' UNION ')}) WHERE principal IN ('P-ann', 'P-bob')`);
    expect(await people()).toEqual([{ principal: 'P-bob' }]);
    expect(await b.store('resolvePrincipal', SCOPE, 'sub|owner')).toBe('P-owner');
    expect((await b.call('append', { scopeId: SCOPE, erased: ['P-bob'] })).status).toBe(200);
    expect(await people()).toEqual([]);
    expect(await b.sql('SELECT principal FROM person_erased ORDER BY principal')).toEqual([{ principal: 'P-ann' }, { principal: 'P-bob' }]);
  });

  it('the store itself refuses a login of somebody marked, and nothing of the move is written, were the rows not filtered', async () => {
    const filter = 'PERSON_TABLES.includes(name) ? rows.filter';
    const a = script('a-unfiltered');
    const b = script('b-unfiltered', 'dual', {
      carry: (source) => {
        expect(source.split(filter)).toHaveLength(2);
        return source.replace(filter, 'name !== "identity" && PERSON_TABLES.includes(name) ? rows.filter');
      },
    });
    await filled(a);
    await a.sql('INSERT INTO identity (scope_id, sub, principal) VALUES (?, ?, ?)', SCOPE, 'sub|ann', 'P-ann');
    await b.sql('INSERT INTO person_erased (scope_id, principal) VALUES (?, ?)', SCOPE, 'P-ann');
    const before = await read(b);
    const put = await b.call('replace', carried((await read(a))['rows'], 'M1', { kind: 'digest', digest: before['digest'] }));
    expect(put.status).toBeGreaterThanOrEqual(400);
    expect(await read(b)).toEqual(before);
  });

  /** A seat nobody has claimed, with a claim link and the address it is reserved for. */
  const openSeat = async (s: Script, scopeId: string, principal: string) => {
    await s.store('setPendingOwner', scopeId, principal);
    await s.sql('INSERT INTO owner_address (scope_id, email) VALUES (?, ?)', scopeId, 'owner@acme.example');
    await s.sql('INSERT INTO owner_claim_capability (scope_id, capability_id, token_hash, expires_at) VALUES (?, ?, ?, ?)', scopeId, `C-${principal}`, 'h', 9e12);
  };
  const seats = async (s: Script) => ({
    pending: await s.sql('SELECT principal FROM pending_owner ORDER BY principal'),
    links: await s.sql('SELECT capability_id FROM owner_claim_capability ORDER BY capability_id'),
    addresses: await s.sql('SELECT scope_id, email FROM owner_address ORDER BY scope_id'),
  });
  const OTHER = `${SCOPE.slice(0, -1)}${SCOPE.endsWith('Z') ? 'Y' : 'Z'}`;

  it("an erasure mark closes an erased owner's unclaimed seat, and drops the tokens of a login nobody else holds", async () => {
    const b = script('b-seat');
    await openSeat(b, SCOPE, 'P-owner');
    await openSeat(b, OTHER, 'P-other');
    for (const [scopeId, sub, principal] of [[SCOPE, 'sub|ann', 'P-ann'], [SCOPE, 'sub|both', 'P-ann'], [OTHER, 'sub|both', 'P-x'], [SCOPE, 'sub|bob', 'P-bob']]) {
      await b.sql('INSERT INTO identity (scope_id, sub, principal) VALUES (?, ?, ?)', scopeId, sub, principal);
    }
    // A login already unbound here, which only the copy of the master's answer still names.
    await b.sql('INSERT INTO person_login (scope_id, sub, principal, status, expires_at) VALUES (?, ?, ?, ?, ?)', SCOPE, 'sub|cached', 'P-ann', 'in', '2027-01-01');
    for (const sub of ['sub|ann', 'sub|both', 'sub|cached', 'sub|bob']) {
      await b.sql('INSERT INTO session_refresh (sid, sub, refresh_token, updated_at) VALUES (?, ?, ?, ?)', `sid-${sub}`, sub, 'token', '2026-12-01');
    }
    // Erasing somebody else leaves the seat still waited for, its link and its address.
    const waiting = await seats(b);
    expect((await b.call('append', { scopeId: SCOPE, erased: ['P-gone'] })).status).toBe(200);
    expect(await seats(b)).toEqual(waiting);
    expect((await b.call('append', { scopeId: SCOPE, erased: ['P-owner', 'P-ann'] })).status).toBe(200);
    expect(await seats(b)).toEqual({
      pending: [{ principal: 'P-other' }],
      links: [{ capability_id: 'C-P-other' }],
      addresses: [{ scope_id: SCOPE, email: null }, { scope_id: OTHER, email: 'owner@acme.example' }].sort((x, y) => x.scope_id.localeCompare(y.scope_id)),
    });
    expect(await b.store('resolvePrincipal', SCOPE, 'sub|stranger')).toBeNull();
    expect(await b.sql('SELECT sub FROM session_refresh ORDER BY sub')).toEqual([{ sub: 'sub|bob' }, { sub: 'sub|both' }]);
  });

  it("a move does not bring an erased owner's unclaimed seat back", async () => {
    const [a, b] = [script('a-seat-move'), script('b-seat-move')];
    await openSeat(a, SCOPE, 'P-owner');
    await b.sql('INSERT INTO person_erased (scope_id, principal) VALUES (?, ?)', SCOPE, 'P-owner');
    const there = await read(b);
    expect((await b.call('replace', carried((await read(a))['rows'], 'M1', { kind: 'digest', digest: there['digest'] }))).status).toBe(200);
    expect(await seats(b)).toEqual({ pending: [], links: [], addresses: [{ scope_id: SCOPE, email: null }] });
    expect(await b.sql('SELECT principal FROM owner_of_record')).toEqual([{ principal: 'P-owner' }]);
    // Where somebody else is the erased one, the seat arrives whole.
    const c = script('c-seat-move');
    await c.sql('INSERT INTO person_erased (scope_id, principal) VALUES (?, ?)', SCOPE, 'P-gone');
    const empty = await read(c);
    expect((await c.call('replace', carried((await read(a))['rows'], 'M1', { kind: 'digest', digest: empty['digest'] }))).status).toBe(200);
    expect(await seats(c)).toEqual(await seats(a));
  });

  it('an ended session is added, and the later end wins from either side', async () => {
    const b = script('b7');
    const end = (value: string, ended_at: string, recorded_at: string) => ({ kind: 'sub', value, issuer: 'https://issuer.example', ended_at, recorded_at });
    await b.call('append', { scopeId: SCOPE, ended: [end('one', '2026-12-02', '2026-12-03'), end('two', '2026-12-02', '2026-12-02')] });
    await b.call('replace', { ...carried({}, 'M1'), ended: [end('one', '2026-12-01', '2026-12-04'), end('two', '2026-12-05', '2026-12-05'), end('three', '2026-12-01', '2026-12-01')] });
    const got = (await read(b))['ended'] as { value: string }[];
    expect(got.sort((x, y) => x.value.localeCompare(y.value))).toEqual([end('one', '2026-12-02', '2026-12-04'), end('three', '2026-12-01', '2026-12-01'), end('two', '2026-12-05', '2026-12-05')]);
  });

  it('refuses rows an older store has no place for, naming the column, and a store with rows it does not know', async () => {
    const [a, b] = [script('a8'), script('b8')];
    await filled(a);
    await a.sql('ALTER TABLE identity ADD COLUMN added TEXT');
    // A column that holds nothing loses nothing.
    expect((await b.call('replace', carried((await read(a))['rows'], 'M1'))).status).toBe(200);
    await a.sql("UPDATE identity SET added = 'x'");
    const { rows } = await read(a);
    const again = { kind: 'arrived', moveId: 'M1' };
    expect(await b.call('replace', carried(rows, 'M2', again))).toMatchObject({ status: 409, body: { reason: 'missing-column', detail: expect.stringContaining('identity.added') } });
    expect(await b.call('replace', carried({ badge: [{ scope_id: SCOPE, n: 1 }] }, 'M2', again))).toMatchObject({ body: { reason: 'missing-table', detail: expect.stringContaining('badge') } });
    await a.sql('CREATE TABLE audit_note (note TEXT)');
    expect((await a.call('read', { scopeId: SCOPE })).status).toBe(200);
    await a.sql("INSERT INTO audit_note VALUES ('private words')");
    const unknown = await a.call('read', { scopeId: SCOPE });
    expect(unknown).toMatchObject({ status: 409, body: { reason: 'unknown-table', detail: expect.stringContaining('audit_note') } });
    expect(unknown.text).not.toContain('private words');
    await a.sql('DROP TABLE audit_note');
    await a.sql("UPDATE identity SET added = x'00'");
    expect(await a.call('read', { scopeId: SCOPE })).toMatchObject({ status: 409, body: { reason: 'unsupported-value' } });
  });

  it('clear removes one scope with its marks, and the sessions only when told it was the last', async () => {
    const a = script('a9');
    await filled(a);
    await filled(a, OTHER);
    await a.sql("INSERT INTO session_refresh VALUES ('sid', 'sub', 'token', '2026-12-01')");
    const secret = async () => (await a.store('authWiring', SCOPE))['sessionSecret'];
    const first = await secret();
    const { digest: d } = await read(a);
    await a.call('look', { scopeId: SCOPE, digest: d, leaving: 'M1' });
    const expected = { kind: 'left', moveId: 'M1', digest: d };
    expect((await a.call('clear', { scopeId: SCOPE, expect: { ...expected, moveId: 'M9' } })).status).toBe(409);
    expect((await a.call('clear', { scopeId: SCOPE, expect: expected })).status).toBe(200);
    expect(await read(a)).toMatchObject({ rows: {}, empty: true, marks: { arrived: null, left: null }, sites: [OTHER] });
    expect(await secret()).toBe(first);
    const { digest: last } = await read(a, OTHER);
    expect((await a.call('clear', { scopeId: OTHER, expect: { kind: 'digest', digest: last }, sessions: true })).status).toBe(200);
    expect(await a.sql('SELECT 1 FROM session_refresh')).toEqual([]);
    expect(await secret()).not.toBe(first);
  });
});

describe('the control plane’s own client', () => {
  it('moves one scope’s rows from script to script, each call signed for it', async () => {
    const [a, b] = [script('a11'), script('b11')];
    await filled(a);
    const [from, to] = [a.client(), b.client()];
    const [tenant, scope] = [TENANT as TenantId, SCOPE as ScopeId];
    const held = await from.signInRecords('read', tenant, scope, {});
    await to.signInRecords('replace', tenant, scope, { scopes: [{ scopeId: SCOPE, moveId: 'M1', expect: { kind: 'none' }, rows: held.rows }], ended: held.ended });
    expect((await from.signInRecords('look', tenant, scope, { digest: held.digest, leaving: 'M1' })).unchanged).toBe(true);
    await to.signInRecords('append', tenant, scope, { ended: [], erased: ['P-ann'] });
    expect(await b.store('resolvePrincipal', SCOPE, 'sub|owner')).toBe('P-owner');
    await expect(from.signInRecords('clear', tenant, scope, { expect: { kind: 'left', moveId: 'M2', digest: held.digest } })).rejects.toMatchObject({ status: 409, why: 'unexpected' });
    await from.signInRecords('clear', tenant, scope, { expect: { kind: 'left', moveId: 'M1', digest: held.digest } });
    expect(await from.signInRecords('read', tenant, scope, {})).toMatchObject({ empty: true, marks: { left: null } });
  });

  it('is told apart from one that signs nothing, and from an app that answers in the platform’s place', async () => {
    const a = script('a12');
    const ask = (s: Script, sign?: string) => s.client(sign).signInRecords('read', TENANT as TenantId, SCOPE as ScopeId, {});
    await expect(ask(a, 'off')).rejects.toMatchObject({ why: 'not-signed' });
    // A bundle that binds no such store is given no such routes: the app answers, 200 and a page.
    await expect(ask(script('plain12', 'dual', { declared: bindings.slice(0, 1) }))).rejects.toMatchObject({ why: 'no-answer' });
  });
});

describe('the store as vertical-auth declares it today', () => {
  it('has no table the platform does not know, and no new column that must hold a value', async () => {
    const a = script('a10');
    const columns = (await a.sql(
      `SELECT m.name AS t, c.name AS c, c."notnull" AS n FROM sqlite_master m, pragma_table_info(m.name) c
        WHERE m.type = 'table' AND m.name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY m.name, c.cid`,
    )) as { t: string; c: string; n: number }[];
    const scoped = new Set(columns.filter((x) => x.c === 'scope_id').map((x) => x.t));
    // A tenant's own table is known to the platform's module by name: a new one there is refused once it holds rows.
    expect([...new Set(columns.map((x) => x.t))].filter((t) => !scoped.has(t))).toEqual(['config', 'ended_session', 'session_refresh']);
    // A digest is compared by a later version, and leaves NULLs out: add a column as nullable, never to this list.
    expect(columns.filter((x) => scoped.has(x.t) && x.n === 1 && x.c !== 'scope_id').map((x) => `${x.t}.${x.c}`)).toEqual([
      'identity.sub', 'identity.principal',
      'invite.principal', 'invite.role_key', 'invite.claimed', 'invite.created_at',
      'owner_claim_capability.capability_id', 'owner_claim_capability.token_hash', 'owner_claim_capability.expires_at',
      'owner_of_record.principal',
      'owner_transfer.prev_principal', 'owner_transfer.principal', 'owner_transfer.state',
      'pending_owner.principal',
      'person_call_login.install', 'person_call_login.sub', 'person_call_login.status', 'person_call_login.expires_at', 'person_call_login.roles',
      'person_erased.principal',
      'person_login.sub', 'person_login.status', 'person_login.expires_at',
      'person_profile.principal', 'person_profile.name',
      'person_seat.principal', 'person_seat.roles',
      'scope_config.key', 'scope_config.value',
      'site.slug', 'site.name', 'site.created_at',
    ]);
  });

  it('keeps what it held when the module first comes in front of it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'identity-carry-'));
    try {
      const before = script('a11', 'dual', { dir, declared: [] });
      await filled(before);
      await before.stop();
      const after = script('a11', 'dual', { dir });
      expect(await after.store('resolvePrincipal', SCOPE, 'sub|owner')).toBe('P-owner');
      expect(Object.keys((await read(after))['rows'])).toContain('invite');
      await after.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('which bundles carry the identity module', () => {
  const uploadedWith = (declared: unknown, more: object = {}) =>
    withPlatformEntry({
      entry: 'worker.js',
      modules: [{ name: 'worker.js', content: encoder.encode('export default {}'), contentType: 'application/javascript+module' }],
      bindings: declared as VerticalBundle['bindings'],
      ...more,
    }).modules;
  const modulesFor = (declared: unknown) => uploadedWith(declared).map((m) => m.name);

  it('it stands in front of the routes module where the release has one', () => {
    const modules = uploadedWith(bindings, { supplyScopeFacet: true, supplyRoutesFacet: true });
    const importsOf = (name: string) => [...new TextDecoder().decode(modules.find((m) => m.name === name)!.content).matchAll(/^import \* as vertical from "(.*)";$/gm)].map((m) => m[1]);
    expect([PLATFORM_ENTRY_MODULE, PLATFORM_IDENTITY_MODULE, PLATFORM_ROUTES_MODULE].map(importsOf)).toEqual([[`./${PLATFORM_IDENTITY_MODULE}`], [`./${PLATFORM_ROUTES_MODULE}`], ['./worker.js']]);
  });

  it('only one that binds the store’s class in its own script', () => {
    expect(modulesFor(bindings)).toContain(PLATFORM_IDENTITY_MODULE);
    expect(modulesFor([bindings[0]])).not.toContain(PLATFORM_IDENTITY_MODULE);
    expect(modulesFor([{ ...bindings[1], script_name: 'another' }])).not.toContain(PLATFORM_IDENTITY_MODULE);
  });
});
