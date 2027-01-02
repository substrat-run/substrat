import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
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
import { drainScopeScriptCopies, reapSignInRecords, sweepScopeScriptCopies } from '../src/scope-copy-cleanup.js';
import { markErasedBeforeLoad, markErasedSignIns } from '../src/erased-in-old-copies.js';
import { dropPeopleLeft, leftRecordsOf, markPeopleLeft } from '../src/sign-in-move.js';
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
        const res = await mf.dispatchFetch(req.url, { method: req.method, headers: Object.fromEntries(req.headers), ...(req.body ? { body: await req.text() } : {}) });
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

  it('takes the team’s sessions with its last two apps there, removed at the same time', async () => {
    const served = script('overlap');
    const { t, sc: first } = await installed();
    const version = await versionOn(served);
    const both = [first, await anApp(t)];
    for (const sc of both) {
      await host.admin.bindScopeVersion(staff, t, sc, version);
      await signedIn(served, t, sc);
      await host.admin.archiveScope(staff, t, sc);
    }
    // Neither clears before both have judged whether the other is still there.
    let judged = 0;
    let go = () => {};
    const together = new Promise<void>((done) => { go = done; });
    const signInRecords: VerticalClient['signInRecords'] = async (op, ...rest) => {
      if (op === 'clear') {
        if (++judged === both.length) go();
        await together;
      }
      return served.client.signInRecords(op, ...rest);
    };
    const on = api(answering(served, { signInRecords }));
    expect((await Promise.all(both.map((sc) => reapScope(on, t, sc)))).map((res) => res.status)).toEqual([200, 200]);
    for (const sc of both) expect(await counts(served, t, sc)).toEqual(nothing);
  });

  it('keeps them for an app put back after its removal failed', async () => {
    const served = script('put-back');
    const { t, sc: back } = await installed();
    const version = await versionOn(served);
    const removed = await anApp(t);
    for (const sc of [back, removed]) {
      await host.admin.bindScopeVersion(staff, t, sc, version);
      await signedIn(served, t, sc);
      await host.admin.archiveScope(staff, t, sc);
    }
    await host.admin.beginScopeScriptReap(staff, t, back);
    await host.admin.unarchiveScope(staff, t, back);
    expect((await reapScope(api(served), t, removed)).status).toBe(200);
    expect((await rows(served, t, back, [...SCOPED, ...TENANT_WIDE])).every((n) => n > 0)).toBe(true);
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

  // Every script is one of these until it is pushed again, and nobody ever signs in to a snapshot.
  it.each([
    ['nothing is filed or owed for a snapshot that never had a name', false, true, []],
    ['a copy that had one is named, its names gone by now', true, false, ['sign-in-records-left']],
  ])('%s, and an erasure owes a mark there as its removal would', async (_what, named, gone, filed) => {
    const { t, sc } = await installed();
    const copy = await host.snapshotScope(staff, t, sc);
    if (named) {
      const hostname = `fork-${copy.slice(-8).toLowerCase()}.example`;
      await host.admin.bindHostname(staff, { hostname, tenantId: t, scopeId: copy, surface: 'app', region: 'eu', canonical: true });
      await host.admin.unbindHostname(staff, hostname);
    }
    const holder = { signInRecords: async () => { throw new SignInRecordsRefused(409, 'no-answer', 'x'); } };
    expect(await reapSignInRecords({ admin: host.admin, actor: staff }, t, copy, holder as never, 'never-pushed-again', [])).toBe(gone);
    expect((await host.admin.listOpsFailures(staff, { scopeId: copy })).map((f) => f.stage)).toEqual(filed);
    expect((await ledger(t, copy)).map(([, state]) => state)).toEqual(gone ? [] : ['eligible']);
    const erased = markErasedSignIns({ admin: host.admin, actor: staff }, (await host.admin.getScopeRecord(staff, t, copy))!, 'P-ann',
      new Map([['never-pushed-again', holder as never]]));
    if (gone) await erased;
    else await expect(erased).rejects.toMatchObject({ status: 502 });
  });

  it('reads once more where the rows changed between the read and the clear', async () => {
    let clears = 0;
    const holder = { signInRecords: async (op: string) => {
      if (op === 'clear' && (clears += 1) === 1) throw new SignInRecordsRefused(409, 'changed', 'x');
      return { rows: {}, digest: 'd', empty: false, marks: { arrived: null, left: null }, ended: [], sites: [] };
    } };
    expect(await reapSignInRecords({ admin: host.admin, actor: staff }, TENANT, SCOPE, holder as never, null, [])).toBe(true);
    expect(clears).toBe(2);
  });
});

describe('a kept copy a team’s reap wipes', () => {
  // A script that cannot hand its records over has its kept entries settled, and a retry looks for them by those.
  it('is still named where the first try could not write its row', async () => {
    const [served, kept] = [script('named-served'), script('named-kept', { old: true })];
    const { t, sc } = await installed(served, kept);
    await host.admin.bindScopeVersion(staff, t, sc, await versionOn(served));
    await movedFrom(t, sc, kept);
    await host.admin.settleScopeScriptCopy(staff, t, sc, kept.ref, 'M1', 'kept');
    let failed = false;
    const admin = new Proxy(host.admin, { get(target, key) {
      if (key === 'recordKeptCopyResolution' && !failed) return async () => { failed = true; throw new Error('the directory did not take it'); };
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    const drain = () => drainScopeScriptCopies(
      { admin, actor: staff, resolveRef: async (ref) => [served, kept].find((x) => x.ref === ref)?.client }, t, sc, { recordKeptWiped: true });
    await expect(drain()).rejects.toThrow('did not take it');
    await drain();
    expect(await host.admin.auditLog(staff, { scopeId: sc, action: 'resolveKeptCopy' })).toMatchObject([{ before: { script: kept.ref }, after: { action: 'discard' } }]);
  });
});

describe('what an erasure asks of a script that cannot be told in full', () => {
  const held = (rows: Record<string, { principal: string }[]>, empty = false) => ({ rows, digest: 'd', empty, marks: { arrived: null, left: null }, ended: [], sites: [] });
  it.each([
    ['keeps nothing of the scope is not written to', held({}, true), null, 0],
    ['predates erasure marks and holds nothing about the person holds nothing up', held({ identity: [{ principal: 'P-bo' }] }), null, 1],
    ['predates erasure marks and still holds the person leaves it owed', held({ identity: [{ principal: 'P-ann' }] }), /'old' \(missing-table\)$/, 1],
  ])('a store that %s', async (_what, read, owed, writes) => {
    let appends = 0;
    const holder = { signInRecords: async (op: string) => {
      if (op !== 'append') return read;
      appends += 1;
      throw new SignInRecordsRefused(409, 'missing-table', 'x');
    } };
    const asked = markErasedSignIns({ admin: host.admin, actor: staff }, { id: SCOPE, tenantId: TENANT } as never, 'P-ann', new Map([['old', holder as never]]));
    if (owed) await expect(asked).rejects.toThrow(owed);
    else await asked;
    expect(appends).toBe(writes);
  });

  it.each([
    ['still waits for them', 'P-ann', false, /'old' \(not-stored\)$/],
    ['is closed with it', 'P-ann', true, null],
    ['waits for somebody else', 'P-bo', false, null],
  ])('a store that takes the mark, where the owner seat %s', async (_what, owner, closes, owed) => {
    const seat = { pending_owner: [{ principal: owner }] };
    let marked = false;
    const holder = { signInRecords: async (op: string) => {
      if (op === 'append') marked = true;
      return op === 'append' ? {} : held(marked && closes ? {} : seat);
    } };
    const asked = markErasedSignIns({ admin: host.admin, actor: staff }, { id: SCOPE, tenantId: TENANT } as never, 'P-ann', new Map([['old', holder as never]]));
    if (owed) await expect(asked).rejects.toThrow(owed);
    else await asked;
  });

  it('counts a script nothing reaches as not told', async () => {
    const asked = markErasedSignIns({ admin: host.admin, actor: staff }, { id: SCOPE, tenantId: TENANT } as never, 'P-ann', new Map([['gone', undefined]]));
    await expect(asked).rejects.toThrow(/'gone' \(not reached\)$/);
  });
});

describe('the records a preview leaves in its earlier version’s script', () => {
  it('keep its settings, and nobody they named gets in until they are let in anew', async () => {
    const left = script('preview-left');
    const { t, sc } = await installed(left);
    const sql = (query: string, ...params: unknown[]) => left.store(t, 'run', query, params);
    // Beside who signed in: a seat nobody claimed yet, open to whoever comes first, with its link and its address.
    await sql('INSERT INTO pending_owner (scope_id, principal, claim_until) VALUES (?, ?, ?)', sc, 'P-owner', 9e12);
    await sql('INSERT OR REPLACE INTO owner_address (scope_id, email) VALUES (?, ?)', sc, 'owner@acme.example');
    await sql('INSERT INTO owner_claim_capability (scope_id, capability_id, token_hash, expires_at) VALUES (?, ?, ?, ?)', sc, 'C-owner', 'h', 9e12);
    await sql('INSERT INTO person_call_login (scope_id, install, sub, principal, status, expires_at, roles) VALUES (?, ?, ?, ?, ?, ?, ?)', sc, 'i', 'sub|ann', 'P-ann', 'in', '2027-01-01', '[]');
    await sql('INSERT INTO owner_transfer (scope_id, prev_principal, principal, state) VALUES (?, ?, ?, ?)', sc, 'P-before', 'P-owner', 'open');
    await left.store(t, 'markPersonErased', sc, 'P-gone');
    const tables = (await sql("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"))
      .map((r: { name: string }) => r.name).filter((name: string) => !TENANT_WIDE.includes(name) && name !== 'substrat_scope_carry').sort();
    const holding = async () => {
      const found: string[] = [];
      for (const table of tables) if ((await sql(`SELECT 1 FROM ${table} WHERE scope_id = ? LIMIT 1`, sc)).length > 0) found.push(table);
      return found;
    };
    // Every table the store keeps by scope, so one added later has to be filled here and judged.
    expect(await holding()).toEqual(tables);
    const move = { tenantId: t, scopeId: sc, moveId: ulid() };
    await markPeopleLeft(left.client, move);
    await dropPeopleLeft(left.client, move);
    expect(await left.store(t, 'getScopeConfig', sc)).toEqual({ GREETING: 'hello' });
    expect(await holding()).toEqual(['person_erased', 'scope_config', 'site']);
    for (const sub of ['sub|owner', 'sub|ann', 'sub|stranger']) expect(await left.store(t, 'resolvePrincipal', sc, sub), sub).toBeNull();
    expect(await left.store(t, 'claimOwnerByAddress', sc, 'sub|again', 'owner@acme.example')).toBeNull();
    expect(await left.store(t, 'personErased', sc, 'P-gone')).toBe(true);
    await left.store(t, 'bindNewcomer', sc, 'sub|owner', 'P-new');
    expect(await left.store(t, 'resolvePrincipal', sc, 'sub|owner')).toBe('P-new');
  });
});

describe('a person erased, in the script an app runs on and one a move left', () => {
  it('is marked in the store of a copy before its data is there, and everybody else gets in to it as to a new one', async () => {
    const copy = script('copy-store');
    const { t, sc } = await installed();
    const scope = (await host.admin.getScopeRecord(staff, t, sc))!;
    const told = () => markErasedBeforeLoad({ admin: host.admin, actor: staff }, scope, copy.client, ['P-ann', 'P-bo']);
    const erased = () => Promise.all(['P-ann', 'P-bo', 'P-owner'].map((who) => copy.store(t, 'personErased', sc, who)));
    await told();
    expect(await erased()).toEqual([true, true, false]);

    // Settings land, and the owner's first sign-in takes the seat.
    await copy.store(t, 'setScopeConfig', sc, [{ key: 'GREETING', value: 'hello' }]);
    await copy.store(t, 'setPendingOwner', sc, 'P-owner');
    expect(await copy.store(t, 'resolvePrincipal', sc, 'sub|owner')).toBe('P-owner');
    // Invited again, the same login is somebody new, and being told once more of who was erased leaves them as they are.
    await copy.store(t, 'bindNewcomer', sc, 'sub|ann', 'P-ann-anew');
    await copy.store(t, 'savePersonSeated', sc, 'P-ann-anew', ['reader']);
    await told();
    expect([await copy.store(t, 'resolvePrincipal', sc, 'sub|ann'), await copy.store(t, 'personSeated', sc, 'P-ann-anew')]).toEqual(['P-ann-anew', ['reader']]);
    expect([await copy.store(t, 'resolvePrincipal', sc, 'sub|owner'), await copy.store(t, 'getScopeConfig', sc)]).toEqual(['P-owner', { GREETING: 'hello' }]);
    expect(await erased()).toEqual([true, true, false]);
  });

  /** The subject erasure's own call for one person, over the scripts it reached. */
  const erase = async (t: TenantId, sc: ScopeId, ...scripts: Script[]) => markErasedSignIns(
    { admin: host.admin, actor: staff },
    (await host.admin.getScopeRecord(staff, t, sc))!, 'P-ann', new Map(scripts.map((s) => [s.ref, s.client])));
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
    primary: true, resolveRef: async () => served.client, route: served.ref, routeNow: async () => served.ref,
  })).state;

  it.each([
    ['as the move read them', false, false, 'left'],
    ['changed since', true, false, 'changed'],
    ['as the move read them, their owner seat unclaimed,', false, true, 'left'],
  ])('marks them erased there, and rows %s still read so to the sweep', async (_what, written, open, state) => {
    const [served, left] = [script(`erase-served-${written}-${open}`), script(`erase-left-${written}-${open}`)];
    const { t, sc } = await moved(served, left);
    if (open) {
      await left.store(t, 'run', 'INSERT INTO pending_owner (scope_id, principal, claim_until) VALUES (?, ?, ?)', [sc, 'P-ann', 9e12]);
      await left.store(t, 'run', 'INSERT INTO owner_address (scope_id, email) VALUES (?, ?)', [sc, 'ann@acme.example']);
      await left.store(t, 'run', 'INSERT INTO owner_claim_capability (scope_id, capability_id, token_hash, expires_at) VALUES (?, ?, ?, ?)', [sc, 'C-ann', 'h', 9e12]);
    }
    await leaving(left, t, sc);
    if (written) await left.store(t, 'recordSite', sc, 'later', 'Later');
    await erase(t, sc, served, left);
    expect(await rows(left, t, sc, PERSON)).toEqual([0, 0, 0]);
    expect(await rows(served, t, sc, PERSON)).toEqual([0, 0, 0]);
    expect(await left.store(t, 'run', 'SELECT principal FROM person_erased WHERE scope_id = ?', [sc])).toEqual([{ principal: 'P-ann' }]);
    // Nobody else's rows there.
    expect((await rows(left, t, sc, ['identity', 'invite'])).every((n) => n === 1)).toBe(true);
    expect(await swept(served, left, t, sc)).toBe(state);
  });

  it('stays owed where a store from before erasure marks holds nothing of theirs but an unclaimed owner seat', async () => {
    const served = script('erase-old-seat');
    const { t, sc } = await installed();
    await host.admin.bindScopeVersion(staff, t, sc, await versionOn(served));
    await served.store(t, 'setPendingOwner', sc, 'P-ann');
    await served.store(t, 'run', 'DROP TABLE person_erased', []);
    await expect(erase(t, sc, served)).rejects.toThrow(/not erased yet/);
  });

  it('leaves rows something else wrote while the mark was taken reading as changed to the sweep', async () => {
    const [served, left] = [script('raced-served'), script('raced-left')];
    const { t, sc } = await moved(served, left);
    await leaving(left, t, sc);
    const raced = answering(left, { signInRecords: (async (op, tenantId, scopeId, input) => {
      const answer = await left.client.signInRecords(op, tenantId, scopeId, input);
      if (op === 'append') await left.store(t, 'recordSite', sc, 'later', 'Later');
      return answer;
    }) as VerticalClient['signInRecords'] });
    await erase(t, sc, served, raced);
    expect(await swept(served, left, t, sc)).toBe('changed');
  });

  it('is retried by asking that script alone, and the erasure is run once more when it takes the mark', async () => {
    const [served, left] = [script('again-served'), script('again-left', { old: true })];
    const { t, sc } = await moved(served, left);
    const on = api(served, left);
    const res = await on.request(`/tenants/${t}/scopes/${sc}/subjects/${ulid()}/shred`, { method: 'POST', headers: auth, body: '{}' });
    expect(res.status, await res.text()).toBe(202);
    const epoch = await host.admin.scopeErasureEpoch(staff, t, sc);
    const shreds = async () => (await host.admin.auditLog(staff, { tenantId: t, scopeId: sc, action: 'shredSubject' })).length;
    const owed = async () => (await host.admin.owedErasures!(staff, t)).erasures.length;
    let now = Date.now();
    const pass = () => on.retryOwedErasures({ actor: staff, now: new Date((now += 40 * 24 * 3_600_000)).toISOString() });
    // Asked for eight days ago, by the host's own clock.
    const db = new Database(join(dir, '_directory.sqlite'));
    const ago = new Date(Date.now() - 8 * 24 * 3_600_000).toISOString();
    db.prepare('UPDATE _substrat_owed_erasures SET first_at = ?, next_at = ? WHERE scope_id = ?').run(ago, ago, sc);
    db.close();
    await pass();
    await pass();
    expect([await host.admin.scopeErasureEpoch(staff, t, sc), await shreds(), await owed()]).toEqual([epoch, 1, 1]);
    // Told on the first day, and again once it has been owed a week.
    expect((await host.admin.listOpsFailures(staff, { scopeId: sc })).map((f) => f.stage).sort()).toEqual(['owed', 'sign-in-mark-owed']);
    await left.pushAgain();
    await pass();
    // The person could sign in and write until the mark landed.
    expect([await owed(), await shreds()]).toEqual([0, 2]);
  });

  // What a load that brought a person back, and could not erase them again, does: it holds them as owed.
  it.each([
    ['held again is erased whole by the pass', false, [1, []]],
    ['held while a mark that fails is being asked for stays owed whole', true, [0, ['not asked yet']]],
  ])('a row owed for the mark alone, %s', async (_what, during, after) => {
    const n = String(during);
    const [served, old] = [script(`held-served-${n}`), script(`held-left-${n}`, { old: true })];
    const { t, sc } = await moved(served, old);
    const subject = ulid();
    let redacted = 0;
    const redact = served.client.redactSubject.bind(served.client);
    let hold = false;
    const on = api(
      answering(served, { redactSubject: async (...a) => { redacted += 1; return redact(...a); } }),
      answering(old, { signInRecords: (async (op, tenantId, scopeId, input) => {
        if (hold) await host.admin.holdOwedErasure!(staff, t, sc, subject, null);
        return old.client.signInRecords(op, tenantId, scopeId, input);
      }) as VerticalClient['signInRecords'] }),
    );
    expect((await on.request(`/tenants/${t}/scopes/${sc}/subjects/${subject}/shred`, { method: 'POST', headers: auth, body: '{}' })).status).toBe(202);
    redacted = 0;
    if (during) hold = true;
    else {
      await old.pushAgain();
      await host.admin.holdOwedErasure!(staff, t, sc, subject, null);
    }
    await on.retryOwedErasures({ actor: staff, now: new Date(Date.now() + 40 * 24 * 3_600_000).toISOString() });
    expect([redacted, (await host.admin.owedErasures!(staff, t)).erasures.map((r) => r.reason)]).toEqual(after);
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

  /** Someone signed into the app, under an id an erasure takes, with an invite in their name. */
  async function known(on: Script, t: TenantId, sc: ScopeId, name: string): Promise<string> {
    const principal = ulid();
    await on.store(t, 'bindPersona', sc, `sub|${name}`, principal);
    await on.store(t, 'run', 'INSERT INTO invite (token_hash, scope_id, principal, role_key, email) VALUES (?, ?, ?, ?, ?)',
      [`hash-${principal}`, sc, principal, 'editor', `${name}@acme.example`]);
    return principal;
  }
  const shred = (on: ReturnType<typeof api>, t: TenantId, sc: ScopeId, principal: string) =>
    on.request(`/tenants/${t}/scopes/${sc}/subjects/${principal}/shred`, { method: 'POST', headers: auth, body: '{}' });

  it.each([
    ['routed to its version’s script', true],
    ['reached by its name', false],
  ])('through the erasure’s own door ends their login and their invite, where the app is %s', async (_how, routed) => {
    const served = script(`door-${routed}`);
    const { t, sc } = await installed(served);
    if (routed) await host.admin.bindScopeVersion(staff, t, sc, await versionOn(served));
    const gone = await known(served, t, sc, 'gone');
    const res = await shred(api(served), t, sc, gone);
    expect(res.status, await res.text()).toBe(200);
    expect(await served.store(t, 'resolvePrincipal', sc, 'sub|gone')).toBeNull();
    expect(await served.store(t, 'run', 'SELECT principal FROM invite WHERE principal = ?', [gone])).toEqual([]);
    // Nobody else's: the owner still signs in.
    expect(await served.store(t, 'resolvePrincipal', sc, 'sub|owner')).toBe('P-owner');
  });

  it('through that door owes no mark to an app reached by its name whose script keeps no sign-in store', async () => {
    const id = ulid();
    const served = script(`by-name-${id.toLowerCase()}`, { old: true });
    await host.admin.publishVersion(staff, {
      id, verticalSlug: 'app', version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: served.ref,
      manifestJson: JSON.stringify({ bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }] }),
    });
    const { t, sc } = await installed(served);
    const res = await shred(api(served), t, sc, ulid());
    expect(res.status, await res.text()).toBe(200);
  });

  it('through that door stays owed while the script the app runs on cannot take the mark, which the pass gives it', async () => {
    const served = script('door-old', { old: true });
    const { t, sc } = await installed(served);
    await host.admin.bindScopeVersion(staff, t, sc, await versionOn(served));
    const gone = await known(served, t, sc, 'gone');
    const on = api(served);
    const res = await shred(on, t, sc, gone);
    expect(res.status, await res.text()).toBe(202);
    expect(await host.admin.listOpsFailures(staff, { operation: 'subject-erasure', scopeId: sc })).toMatchObject([{ stage: 'sign-in-mark-owed' }]);
    const owed = async () => (await host.admin.owedErasures!(staff, t)).erasures.length;
    let now = Date.now();
    const pass = () => on.retryOwedErasures({ actor: staff, now: new Date((now += 40 * 24 * 3_600_000)).toISOString() });
    await served.pushAgain();
    // A move in flight can put records back in a script nothing names yet.
    await host.admin.recordScopeScriptCopy(staff, t, sc, 'elsewhere', 'M2', { role: 'source' });
    await pass();
    expect([await owed(), await served.store(t, 'resolvePrincipal', sc, 'sub|gone')]).toEqual([1, gone]);
    await host.admin.settleScopeScriptCopy(staff, t, sc, 'elsewhere', 'M2', 'done');
    await pass();
    expect([await owed(), await served.store(t, 'resolvePrincipal', sc, 'sub|gone')]).toEqual([0, null]);
  });
});
