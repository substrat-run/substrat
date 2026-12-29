import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, RUNTIME_BASELINE, scopeId, tenantId } from '@substrat-run/contracts';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import { WIRE_AUDIENCE_VAR, WIRE_PLATFORM_KEYS_VAR, WIRE_ROUTER_KEYS_VAR, WIRE_STATE_VAR } from '@substrat-run/contracts/wire-signing';
import { ulid } from '@substrat-run/kernel';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import type { VerticalBundle } from '../src/deploy.js';
import { platformSignedFetch } from '../src/platform-wire.js';
import { VerticalClient } from '../src/vertical-client.js';
import { withPlatformEntry } from '../src/platform-entry.js';

/**
 * What an app's identity store holds of a scope after the control plane's reap, on workerd: the script is
 * what `withPlatformEntry` uploads, its delete door is `workerDoor`'s own behind `mountPlatformSurface`,
 * as a generated entry wires it, and the reap calls it through the control plane's own client.
 */
const path = (p: string) => JSON.stringify(fileURLToPath(new URL(p, import.meta.url)));
const APP = `
import { Hono } from 'hono';
import { CloudflareScopeHost, defineScopeDO } from ${path('../../adapter-cloudflare/src/index.ts')};
import { mountPlatformSurface } from ${path('../../vertical-host/src/index.ts')};
import { IdentityDO as Store, workerDoor } from ${path('../../vertical-host/src/worker-door.ts')};
export const ScopeDO = defineScopeDO([], {});
export class IdentityDO extends Store {
  async run(query, params) { return [...this.ctx.storage.sql.exec(query, ...params)]; }
}
const hostFor = (env) => new CloudflareScopeHost({ scope: env.SCOPE });
const door = workerDoor({
  directory: (env, node) => env.AUTH.get(env.AUTH.idFromName(node.tenantId)),
  nodeFor: () => { throw new Error('no routed request in this test'); },
  hostFor,
  envSpec: [],
});
const app = new Hono();
app.post('/test', async (c) => {
  const { tenant, method, args } = await c.req.json();
  const store = c.env.AUTH.get(c.env.AUTH.idFromName(tenant));
  return Response.json((await store[method](...args)) ?? null);
});
mountPlatformSurface(app, {
  platformSecret: (env) => env.PLATFORM_SECRET,
  hostFor,
  roles: [],
  ownerRoleKey: 'admin',
  ...door.platform,
});
export default app;`;

const PLATFORM_VALUE = 'platform-legacy-value';
const ORIGIN = 'https://vertical';
const staff = platformActorId.parse(ulid());
const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
const encoder = new TextEncoder();

let app: string;
let platformKey: string;
let keys: Record<string, string>;
let dir: string;
let host: SqliteScopeHost;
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
  platformKey = p.privateKey;
  keys = { [WIRE_ROUTER_KEYS_VAR]: r.publicKey, [WIRE_PLATFORM_KEYS_VAR]: p.publicKey };
  dir = mkdtempSync(join(tmpdir(), 'cp-removal-records-'));
  host = new SqliteScopeHost({ dir });
  await host.admin.registerVertical(staff, { slug: 'app', name: 'App', source: 'builtin' });
});
afterAll(async () => {
  await Promise.all(runtimes.map((mf) => mf.dispose()));
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

/** One script of the app, uploaded as the platform uploads it, and the control plane's client of it. */
function script(aud: string) {
  const uploaded = withPlatformEntry({
    entry: 'worker.js',
    modules: [{ name: 'worker.js', content: encoder.encode(app), contentType: 'application/javascript+module' }],
    bindings: [
      { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' },
      { type: 'durable_object_namespace', name: 'AUTH', class_name: 'IdentityDO' },
    ] as VerticalBundle['bindings'],
    compatibilityFlags: ['nodejs_compat'],
  });
  const mf = new Miniflare({
    modules: uploaded.modules.map((m) => ({ type: 'ESModule' as const, path: m.name, contents: new TextDecoder().decode(m.content) })),
    modulesRoot: '/',
    compatibilityDate: RUNTIME_BASELINE,
    compatibilityFlags: uploaded.compatibilityFlags,
    bindings: { PLATFORM_SECRET: PLATFORM_VALUE, ROUTER_SECRET: 'router-value', ...keys, [WIRE_AUDIENCE_VAR]: aud, [WIRE_STATE_VAR]: 'dual' },
    durableObjects: { SCOPE: { className: 'ScopeDO', useSQLite: true }, AUTH: { className: 'IdentityDO', useSQLite: true } },
  });
  runtimes.push(mf);
  return {
    client: new VerticalClient({
      baseUrl: ORIGIN,
      platformSecret: PLATFORM_VALUE,
      fetch: platformSignedFetch({ sign: 'on', key: platformKey, log: () => {} }, aud, (async (input: Request | string, init?: RequestInit) => {
        const req = new Request(input, init);
        const res = await mf.dispatchFetch(req.url, { method: req.method, headers: Object.fromEntries(req.headers), body: await req.text() });
        return new Response(await res.text(), { status: res.status, headers: Object.fromEntries(res.headers) });
      }) as typeof fetch),
    }),
    /** One of the store's own methods, as the app calls it. */
    async store(tenant: string, method: string, ...args: unknown[]): Promise<any> {
      const res = await mf.dispatchFetch(`${ORIGIN}/test`, { method: 'POST', body: JSON.stringify({ tenant, method, args }) });
      return res.json();
    },
  };
}
type Script = ReturnType<typeof script>;

const SCOPED = ['identity', 'owner_of_record', 'invite', 'scope_config', 'site', 'person_login', 'person_seat', 'person_profile'];
const TENANT_WIDE = ['session_refresh', 'ended_session', 'config'];

async function counts(s: Script, t: string, sc: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of SCOPED) out[table] = (await s.store(t, 'run', `SELECT COUNT(*) AS n FROM ${table} WHERE scope_id = ?`, [sc]))[0].n;
  for (const table of TENANT_WIDE) out[table] = (await s.store(t, 'run', `SELECT COUNT(*) AS n FROM ${table}`, []))[0].n;
  return out;
}

/** A tenant with one scope of the app, a signed-in owner, an open invite, a person and a session. */
async function installed(s: Script) {
  const t = tenantId.parse(ulid());
  const sc = scopeId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `biz-${t.slice(-8).toLowerCase()}`, name: 'Acme' });
  await host.provisionScope(staff, { tenantId: t, scopeId: sc, vertical: 'app' });
  await host.admin.activateScope(staff, t, sc);
  const sql = (query: string, ...params: unknown[]) => s.store(t, 'run', query, params);
  await s.store(t, 'setPendingOwner', sc, 'P-owner');
  expect(await s.store(t, 'resolvePrincipal', sc, 'sub|owner')).toBe('P-owner');
  await s.store(t, 'setScopeConfig', sc, [{ key: 'GREETING', value: 'hello' }]);
  await s.store(t, 'recordSite', sc, 'desk', 'Desk');
  await sql('INSERT INTO invite (token_hash, scope_id, principal, role_key, email) VALUES (?, ?, ?, ?, ?)', 'hash', sc, 'P-invited', 'editor', 'invited@acme.example');
  await sql('INSERT INTO person_seat (scope_id, principal, roles) VALUES (?, ?, ?)', sc, 'P-ann', '["reader"]');
  await sql('INSERT INTO person_profile (scope_id, principal, name) VALUES (?, ?, ?)', sc, 'P-ann', 'Ann');
  await sql('INSERT INTO person_login (scope_id, sub, principal, status, expires_at) VALUES (?, ?, ?, ?, ?)', sc, 'sub|ann', 'P-ann', 'in', '2027-01-01');
  await sql('INSERT INTO session_refresh (sid, sub, refresh_token, updated_at) VALUES (?, ?, ?, ?)', 'sid', 'sub|owner', 'refresh', '2026-12-29T00:00:00.000Z');
  await sql('INSERT INTO ended_session (kind, value, issuer, ended_at, recorded_at) VALUES (?, ?, ?, ?, ?)', 'sid', 'old', 'https://issuer.example', '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z');
  await sql("INSERT OR IGNORE INTO config (key, value) VALUES ('session_secret', 's')");
  const before = await counts(s, t, sc);
  for (const n of Object.values(before)) expect(n).toBeGreaterThan(0);
  return { t, sc, before };
}

const api = (s: Script) =>
  createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { app: s.client } });

/** What the delete left: every row but the delivered settings, and the owner's login still resolves. */
async function expectRecordsLeft(s: Script, t: string, sc: string, before: Record<string, number>) {
  expect(await counts(s, t, sc)).toEqual({ ...before, scope_config: 0 });
  expect(await s.store(t, 'resolvePrincipal', sc, 'sub|owner')).toBe('P-owner');
}

describe('an app’s identity rows after the control plane removes its scope', () => {
  it('app removal (scope reap) leaves every row but the delivered settings', async () => {
    const s = script('script-scope');
    const { t, sc, before } = await installed(s);
    await host.admin.archiveScope(staff, t, sc);
    const res = await api(s).request(`/tenants/${t}/scopes/${sc}/reap`, { method: 'POST', headers: auth, body: JSON.stringify({ backup: false }) });
    expect(res.status, await res.text()).toBe(200);
    expect((await host.admin.getScopeRecord(staff, t, sc))?.status).toBe('reaped');
    await expectRecordsLeft(s, t, sc, before);
  });

  it('team deletion (tenant reap) leaves the same', async () => {
    const s = script('script-team');
    const { t, sc, before } = await installed(s);
    const deleting = await api(s).request(`/tenants/${t}/status`, { method: 'PATCH', headers: auth, body: JSON.stringify({ status: 'deleting' }) });
    expect(deleting.status, await deleting.text()).toBe(200);
    const res = await api(s).request(`/tenants/${t}/reap`, { method: 'POST', headers: auth, body: '{}' });
    expect(res.status, await res.text()).toBe(200);
    expect((await host.admin.getTenant(staff, t))?.status).toBe('reaped');
    await expectRecordsLeft(s, t, sc, before);
  });
});
