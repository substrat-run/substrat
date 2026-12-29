import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, RUNTIME_BASELINE, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import { WIRE_AUDIENCE_VAR, WIRE_PLATFORM_KEYS_VAR, WIRE_ROUTER_KEYS_VAR, WIRE_STATE_VAR } from '@substrat-run/contracts/wire-signing';
import { SIGN_IN_RECORDS_MOVE_ID, ulid } from '@substrat-run/kernel';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import type { VerticalBundle } from '../src/deploy.js';
import { platformSignedFetch } from '../src/platform-wire.js';
import { VerticalClient } from '../src/vertical-client.js';
import { withPlatformEntry } from '../src/platform-entry.js';
import { reapSignInRecords, sweepScopeScriptCopies } from '../src/scope-copy-cleanup.js';
import { markErasedInOldCopies } from '../src/erased-in-old-copies.js';
import { leftRecordsOf } from '../src/sign-in-move.js';
import { SignInRecordsRefused } from '../src/sign-in-records.js';
import { ControlPlaneError } from '@substrat-run/control-plane-client';

/**
 * What an app's identity store holds of a scope after the control plane's reap, on workerd: each script is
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
const TENANT = tenantId.parse(ulid());
const SCOPE = scopeId.parse(ulid());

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

/**
 * One script of the app, uploaded as the platform uploads it, and the control plane's client of it. `old`: one
 * uploaded before the platform's identity module, which is what a manifest declaring no store gets.
 */
function script(aud: string, { old = false } = {}) {
  const options = (withStore: boolean) => {
  const uploaded = withPlatformEntry({
    entry: 'worker.js',
    modules: [{ name: 'worker.js', content: encoder.encode(app), contentType: 'application/javascript+module' }],
    bindings: [
      { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' },
      ...(withStore ? [{ type: 'durable_object_namespace', name: 'AUTH', class_name: 'IdentityDO' }] : []),
    ] as VerticalBundle['bindings'],
    compatibilityFlags: ['nodejs_compat'],
  });
  return {
    modules: uploaded.modules.map((m) => ({ type: 'ESModule' as const, path: m.name, contents: new TextDecoder().decode(m.content) })),
    modulesRoot: '/',
    compatibilityDate: RUNTIME_BASELINE,
    compatibilityFlags: uploaded.compatibilityFlags,
    bindings: { PLATFORM_SECRET: PLATFORM_VALUE, ROUTER_SECRET: 'router-value', ...keys, [WIRE_AUDIENCE_VAR]: aud, [WIRE_STATE_VAR]: 'dual' },
    durableObjects: { SCOPE: { className: 'ScopeDO', useSQLite: true }, AUTH: { className: 'IdentityDO', useSQLite: true } },
  };
  };
  const mf = new Miniflare(options(!old));
  runtimes.push(mf);
  return {
    ref: aud,
    client: new VerticalClient({
      scriptRef: aud,
      baseUrl: ORIGIN,
      platformSecret: PLATFORM_VALUE,
      fetch: platformSignedFetch({ sign: 'on', key: platformKey, log: () => {} }, aud, (async (input: Request | string, init?: RequestInit) => {
        const req = new Request(input, init);
        const res = await mf.dispatchFetch(req.url, { method: req.method, headers: Object.fromEntries(req.headers), body: await req.text() });
        return new Response(await res.text(), { status: res.status, headers: Object.fromEntries(res.headers) });
      }) as typeof fetch),
    }),
    /** The same script uploaded anew, over the same storage. */
    pushAgain: () => mf.setOptions(options(true)),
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

/** A signed-in owner, an open invite, a person and a session of the scope, in the script's store for the team. */
async function signedIn(s: Script, t: TenantId, sc: ScopeId): Promise<void> {
  const sql = (query: string, ...params: unknown[]) => s.store(t, 'run', query, params);
  await s.store(t, 'setPendingOwner', sc, 'P-owner');
  expect(await s.store(t, 'resolvePrincipal', sc, 'sub|owner')).toBe('P-owner');
  await s.store(t, 'setScopeConfig', sc, [{ key: 'GREETING', value: 'hello' }]);
  await s.store(t, 'recordSite', sc, 'desk', 'Desk');
  await sql('INSERT INTO invite (token_hash, scope_id, principal, role_key, email) VALUES (?, ?, ?, ?, ?)', `hash-${sc}`, sc, 'P-invited', 'editor', 'invited@acme.example');
  await sql('INSERT INTO person_seat (scope_id, principal, roles) VALUES (?, ?, ?)', sc, 'P-ann', '["reader"]');
  await sql('INSERT INTO person_profile (scope_id, principal, name) VALUES (?, ?, ?)', sc, 'P-ann', 'Ann');
  await sql('INSERT INTO person_login (scope_id, sub, principal, status, expires_at) VALUES (?, ?, ?, ?, ?)', sc, 'sub|ann', 'P-ann', 'in', '2027-01-01');
  await sql('INSERT OR IGNORE INTO session_refresh (sid, sub, refresh_token, updated_at) VALUES (?, ?, ?, ?)', 'sid', 'sub|owner', 'refresh', '2026-12-29T00:00:00.000Z');
  await sql('INSERT OR IGNORE INTO ended_session (kind, value, issuer, ended_at, recorded_at) VALUES (?, ?, ?, ?, ?)', 'sid', 'old', 'https://issuer.example', '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z');
  await sql("INSERT OR IGNORE INTO config (key, value) VALUES ('session_secret', 's')");
  for (const n of Object.values(await counts(s, t, sc))) expect(n).toBeGreaterThan(0);
}

/** An app of the team, signed into in each of `scripts`. */
async function anApp(t: TenantId, ...scripts: Script[]): Promise<ScopeId> {
  const sc = scopeId.parse(ulid());
  await host.provisionScope(staff, { tenantId: t, scopeId: sc, vertical: 'app' });
  await host.admin.activateScope(staff, t, sc);
  for (const s of scripts) await signedIn(s, t, sc);
  return sc;
}

async function installed(...scripts: Script[]) {
  const t = tenantId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `biz-${t.slice(-8).toLowerCase()}`, name: 'Acme' });
  return { t, sc: await anApp(t, ...scripts) };
}

/** A version of the app that runs `on`, which is what routes a scope bound to it there. */
async function versionOn(on: Script): Promise<string> {
  const id = ulid();
  await host.admin.publishVersion(staff, {
    id, verticalSlug: 'app', version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: on.ref,
  });
  await host.admin.admitVersion(staff, id);
  return id;
}

/** A copy a move left in `left`, as the ledger names it: settled `retained` unless the move is still running. */
async function movedFrom(t: TenantId, sc: ScopeId, left: Script, running = false): Promise<void> {
  await host.admin.recordScopeScriptCopy(staff, t, sc, left.ref, 'M1', { role: 'source' });
  if (!running) await host.admin.settleScopeScriptCopy(staff, t, sc, left.ref, 'M1', 'retained');
}
const ledger = async (t: TenantId, sc: ScopeId) =>
  (await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sc })).map((c) => [c.scriptRef, c.state, c.strandedClass]);

/** The control plane, the app served from `served` and each script reached by its name. */
const api = (served: Script, ...others: Script[]) =>
  createControlPlaneApi({
    host,
    authenticate: UNSAFE_devPlatformActorAuth(),
    verticals: { app: served.client },
    resolveVerticalRef: async (ref) => [served, ...others].find((s) => s.ref === ref)?.client,
  });
const reapScope = (on: ReturnType<typeof api>, t: string, sc: string) =>
  on.request(`/tenants/${t}/scopes/${sc}/reap`, { method: 'POST', headers: auth, body: JSON.stringify({ backup: false }) });

const reapTenant = (on: ReturnType<typeof api>, t: string) =>
  on.request(`/tenants/${t}/reap`, { method: 'POST', headers: auth, body: '{}' });
const deleting = async (on: ReturnType<typeof api>, t: string) => {
  const res = await on.request(`/tenants/${t}/status`, { method: 'PATCH', headers: auth, body: JSON.stringify({ status: 'deleting' }) });
  expect(res.status, await res.text()).toBe(200);
};
const status = async (t: TenantId) => (await host.admin.getTenant(staff, t))?.status;
/** `of`, with some of what it answers replaced. */
const answering = (of: Script, client: Partial<VerticalClient>): Script => ({ ...of, client: Object.assign(Object.create(of.client), client) });

const nothing = Object.fromEntries([...SCOPED, ...TENANT_WIDE].map((table) => [table, 0]));
const rows = async (on: Script, t: TenantId, sc: ScopeId, tables: string[]) =>
  Object.values(Object.fromEntries(Object.entries(await counts(on, t, sc)).filter(([table]) => tables.includes(table))));

describe('an app’s sign-in records when the control plane removes its scope', () => {
  it('app removal takes them out of the script that serves it and the one a move left', async () => {
    const [served, left] = [script('scope-served'), script('scope-left')];
    const { t, sc } = await installed(served, left);
    await movedFrom(t, sc, left);
    await host.admin.archiveScope(staff, t, sc);
    const res = await reapScope(api(served, left), t, sc);
    expect(res.status, await res.text()).toBe(200);
    for (const s of [served, left]) expect(await counts(s, t, sc)).toEqual(nothing);
    expect(await ledger(t, sc)).toEqual([[left.ref, 'done', undefined]]);
  });

  it('keeps the team’s sessions in a script until its last app there goes', async () => {
    const served = script('shared');
    const { t, sc: first } = await installed();
    const version = await versionOn(served);
    const second = await anApp(t);
    for (const sc of [first, second]) {
      await host.admin.bindScopeVersion(staff, t, sc, version);
      await signedIn(served, t, sc);
      await host.admin.archiveScope(staff, t, sc);
    }
    const on = api(served);
    expect((await reapScope(on, t, first)).status).toBe(200);
    expect(await rows(served, t, first, SCOPED)).toEqual(SCOPED.map(() => 0));
    expect((await rows(served, t, second, [...SCOPED, ...TENANT_WIDE])).every((n) => n > 0)).toBe(true);
    expect((await reapScope(on, t, second)).status).toBe(200);
    expect(await counts(served, t, second)).toEqual(nothing);
  });

  it('a script that cannot hand them over keeps them, named and asked again until it can', async () => {
    const [served, left] = [script('old-served'), script('old-left', { old: true })];
    const { t, sc } = await installed(served, left);
    await movedFrom(t, sc, left);
    await host.admin.archiveScope(staff, t, sc);
    const res = await reapScope(api(served, left), t, sc);
    expect(res.status).toBe(200);
    const answered = await res.json();
    expect(answered).toMatchObject({ signInRecordsLeft: [left.ref] });
    // The scope's own storage is gone there; only the records are left.
    expect(answered).not.toHaveProperty('storageStranded');
    expect(await counts(served, t, sc)).toEqual(nothing);
    expect((await counts(left, t, sc))['identity']).toBe(1);
    const entries = async () => (await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sc }))
      .map((c) => [c.moveId, c.state]).sort();
    expect(await entries()).toEqual([['M1', 'done'], [SIGN_IN_RECORDS_MOVE_ID, 'eligible']]);
    expect((await host.admin.listOpsFailures(staff, { scopeId: sc })).map((f) => f.stage)).toEqual(['sign-in-records-left']);
    const sweep = () => sweepScopeScriptCopies(
      { admin: host.admin, actor: staff, resolveRef: async (ref) => (ref === left.ref ? left.client : undefined) }, { tenantId: t });
    expect(await sweep()).toMatchObject({ retried: 1, failed: 0 });
    expect((await entries())[1]).toEqual([SIGN_IN_RECORDS_MOVE_ID, 'eligible']);
    await left.pushAgain();
    expect(await sweep()).toMatchObject({ retried: 1, failed: 0 });
    expect(await entries()).toEqual([['M1', 'done'], [SIGN_IN_RECORDS_MOVE_ID, 'done']]);
    expect(await counts(left, t, sc)).toEqual(nothing);
  });
});

describe('a team’s sign-in records when the control plane reaps the team', () => {
  it('takes them out of every script, and nothing while a move of one of its apps is running', async () => {
    const [served, left] = [script('team-served'), script('team-left')];
    const { t, sc: first } = await installed(left);
    const version = await versionOn(served);
    const second = await anApp(t);
    for (const sc of [first, second]) {
      await host.admin.bindScopeVersion(staff, t, sc, version);
      await signedIn(served, t, sc);
    }
    await movedFrom(t, first, left, true);
    const on = api(served, left);
    await deleting(on, t);
    const early = await reapTenant(on, t);
    expect(early.status, await early.text()).toBe(412);
    expect((await counts(served, t, first))['identity']).toBe(1);
    await host.admin.settleScopeScriptCopy(staff, t, first, left.ref, 'M1', 'retained');
    const res = await reapTenant(on, t);
    expect(res.status, await res.text()).toBe(200);
    for (const sc of [first, second]) expect(await counts(served, t, sc)).toEqual(nothing);
    expect(await counts(left, t, first)).toEqual(nothing);
    expect(await status(t)).toBe('reaped');
  });

  it('does not end while a script still holds them, and does once it has handed them over', async () => {
    const [served, left] = [script('held-served'), script('held-left', { old: true })];
    const { t, sc } = await installed(served, left);
    await movedFrom(t, sc, left);
    const on = api(served, left);
    await deleting(on, t);
    const early = await reapTenant(on, t);
    expect(early.status).toBe(412);
    expect(await early.json()).toMatchObject({ detail: expect.stringContaining(left.ref) });
    expect(await status(t)).toBe('deleting');
    await left.pushAgain();
    const res = await reapTenant(on, t);
    expect(res.status, await res.text()).toBe(200);
    expect(await counts(left, t, sc)).toEqual(nothing);
  });

  it.each([
    ['holds a copy staff kept', { keptCopy: async () => ({}) as never }, 'kept', 409],
    ['cannot delete a scope', { deleteScope: async () => { throw new ControlPlaneError(501, 'no delete here'); } }, 'retained', 501],
  ] as const)('refuses while a script %s, as one app’s reap with a copy or an old script does', async (_name, client, state, code) => {
    const [served, left] = [script(`refused-served-${code}`), script(`refused-left-${code}`)];
    const { t, sc } = await installed(served, left);
    await movedFrom(t, sc, left);
    if (state === 'kept') await host.admin.settleScopeScriptCopy(staff, t, sc, left.ref, 'M1', 'kept');
    const on = api(served, answering(left, client));
    await deleting(on, t);
    const res = await reapTenant(on, t);
    expect(res.status, await res.text()).toBe(code);
    expect((await counts(left, t, sc))['identity']).toBe(1);
    expect(await ledger(t, sc)).toEqual([[left.ref, state, undefined]]);
    expect(await status(t)).toBe('deleting');
  });
});

describe('a script that hands over no records', () => {
  const identity = { type: 'durable_object_namespace', name: 'AUTH', class_name: 'IdentityDO' };
  const store = { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' };

  it.each([
    ['binds no sign-in store, so there is nothing to name', [store], true],
    ['binds one, so what it holds is named', [store, identity], false],
  ])('%s', async (_name, bindings, gone) => {
    const rows: string[] = [];
    const admin = {
      getScopeRecord: async () => ({ vertical: 'app' }),
      verticalServing: async () => ({ ref: 'the-script', versionId: 'V1' }),
      versionManifest: async () => JSON.stringify({ bindings }),
      recordOpsFailure: async (row: { stage: string }) => void rows.push(row.stage),
      settleScopeScriptCopy: async () => {},
    };
    const holder = { signInRecords: async () => { throw new SignInRecordsRefused(409, 'no-answer', 'x'); } };
    expect(await reapSignInRecords({ admin, actor: staff } as never, TENANT, SCOPE, holder as never, 'the-script', [])).toBe(gone);
    expect(rows).toHaveLength(gone ? 0 : 1);
  });
});

describe('a person erased where an app runs, and a script a move left', () => {
  /** The subject erasure's own call for one person, for the scripts other than the one the scope runs on. */
  const erase = async (t: TenantId, sc: ScopeId, ...scripts: Script[]) => markErasedInOldCopies(
    { admin: host.admin, actor: staff, resolveRef: async (ref) => scripts.find((s) => s.ref === ref)?.client },
    (await host.admin.getScopeRecord(staff, t, sc))!, 'P-ann');
  const PERSON = ['person_seat', 'person_profile', 'person_login'];
  /** The app served from `served`, with `left` named in its ledger as the script a move read its records from. */
  async function moved(served: Script, left: Script): Promise<{ t: TenantId; sc: ScopeId }> {
    const { t, sc } = await installed(left);
    await host.admin.bindScopeVersion(staff, t, sc, await versionOn(served));
    await signedIn(served, t, sc);
    await movedFrom(t, sc, left);
    // The ledger names the script it runs on too, as after a move back.
    await host.admin.recordScopeScriptCopy(staff, t, sc, served.ref, 'M0', { role: 'source' });
    await host.admin.settleScopeScriptCopy(staff, t, sc, served.ref, 'M0', 'retained');
    return { t, sc };
  }
  /** What the move says in the script it left, and what the copy sweep later makes of those rows. */
  const leaving = async (left: Script, t: TenantId, sc: ScopeId) => {
    const { digest } = await left.client.signInRecords('read', t, sc, {});
    await left.client.signInRecords('look', t, sc, { digest, leaving: 'M1' });
  };
  const swept = async (served: Script, left: Script, t: TenantId, sc: ScopeId) => (await leftRecordsOf({
    admin: host.admin, actor: staff, copy: { tenantId: t, scopeId: sc, scriptRef: left.ref, moveId: 'M1' }, holder: left.client,
    primary: true, resolveRef: async () => served.client, route: served.ref,
  })).state;

  it.each([
    ['as the move read them', false, 'left'],
    ['changed since', true, 'changed'],
  ])('marks them erased there, and rows %s still read so to the sweep', async (_what, written, state) => {
    const [served, left] = [script(`erase-served-${written}`), script(`erase-left-${written}`)];
    const { t, sc } = await moved(served, left);
    await leaving(left, t, sc);
    if (written) await left.store(t, 'recordSite', sc, 'later', 'Later');
    await erase(t, sc, served, left);
    expect(await rows(left, t, sc, PERSON)).toEqual([0, 0, 0]);
    // The script it runs on is the people door's to tell.
    expect(await rows(served, t, sc, PERSON)).toEqual([1, 1, 1]);
    expect(await left.store(t, 'run', 'SELECT principal FROM person_erased WHERE scope_id = ?', [sc])).toEqual([{ principal: 'P-ann' }]);
    // Nobody else's rows there.
    expect((await rows(left, t, sc, ['identity', 'invite'])).every((n) => n === 1)).toBe(true);
    expect(await swept(served, left, t, sc)).toBe(state);
  });

  it('stays owed while the script cannot take the mark, and lands once it can', async () => {
    const [served, left] = [script('owed-served'), script('owed-left', { old: true })];
    const { t, sc } = await moved(served, left);
    await expect(erase(t, sc, served, left)).rejects.toMatchObject({ status: 502, message: expect.stringMatching(/'owed-left' \(no-answer\)$/) });
    expect((await rows(left, t, sc, PERSON)).every((n) => n === 1)).toBe(true);
    await left.pushAgain();
    await erase(t, sc, served, left);
    expect(await rows(left, t, sc, PERSON)).toEqual([0, 0, 0]);
  });
});
