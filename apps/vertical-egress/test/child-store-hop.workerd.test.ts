import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { scopeStoreObjectName, scopeStoreScriptName } from '@substrat-run/contracts';
import { generateScopeStoreKeyPair, issueScopeStoreEnvelope } from '@substrat-run/contracts/scope-store-envelope';
import { storeScriptAsUploaded } from '../../../tools/workerd-as-uploaded.mjs';
import { TEST_ROUTER_KEY } from './router-key.js';

/**
 * A child scope's store, from a deployed app (K-64, #2995), on workerd:
 *
 *   the app (the real host over its own scope objects) → the real egress worker → the router's
 *   production `ScopeStoreCalls` over a real directory object → the store script as uploaded.
 *
 * The contract suites run a child's store in process, and so passed while the router refused every
 * scope but the dispatched one. Nothing here is in process: the store object is read back with a call
 * of its own.
 */
const compatibilityDate = '2025-01-01';
const AT = '2026-12-10T00:00:00.000Z';
const APP = 'clinic';
const SERVING = 'clinic-serving';
const STORE_SCRIPT = scopeStoreScriptName(APP, 'graph');
const TENANT = '01JTESTATTACHTENANT000000A';
const STRANGER = '01JTESTATTACHTENANT000000B';
const OWNER = '01J0000000000000000000P001';
const PARENT = '01J00000000000000000000S01';
const CHILD = '01J00000000000000000000S02';
const SIBLING = '01J00000000000000000000S03';
const SIBLINGS_CHILD = '01J00000000000000000000S04';
const SUSPENDED = '01J00000000000000000000S05';
const ARCHIVED = '01J00000000000000000000S06';
const ELSEWHERE = '01J00000000000000000000S07';
const OTHER_APP = '01J00000000000000000000S08';
const FOREIGN = '01J00000000000000000000S09';
const GRANDCHILD = '01J00000000000000000000S0A';

let mf: Miniflare;
let callerKey = '';

const bundle = async (entry: string) =>
  (
    await build({
      entryPoints: [fileURLToPath(new URL(entry, import.meta.url).href)],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      conditions: ['workerd', 'worker', 'import'],
      mainFields: ['module', 'main'],
      external: ['cloudflare:workers', 'node:*'],
      write: false,
    })
  ).outputFiles[0]!.text;
const module = (contents: string) => [{ type: 'ESModule' as const, path: 'worker.mjs', contents }];

/** A scope as the directory records it. */
const row = (scope: string, parent: string | null, over: { tenant?: string; app?: string; status?: string; serving?: string } = {}): [string, ...unknown[]] => [
  `INSERT INTO scopes (scope_id, tenant_id, slug, kind, name, vertical, scope_type, parent_scope_id, status, serving_ref, created_at)
   VALUES (?, ?, ?, 'install', 'S', ?, ?, ?, ?, ?, ?)`,
  scope, over.tenant ?? TENANT, scope.toLowerCase(), over.app ?? APP, parent ? 'record' : 'home', parent, over.status ?? 'active', over.serving ?? SERVING, AT,
];

const post = async (worker: string, body: unknown) => {
  const res = await (await mf.getWorker(worker)).fetch('https://suite/', { method: 'POST', body: JSON.stringify(body) });
  return { status: res.status, text: await res.text() };
};

/** What the store object of `scope` counts, read by a call signed straight at the store script. */
async function counted(scope: string, tenant = TENANT, app = APP): Promise<string> {
  const name = scopeStoreObjectName(tenant, app, scope, 'NOTES');
  const body = JSON.stringify({ objectName: name, operation: 'read' });
  const issued = await issueScopeStoreEnvelope({ privateKey: callerKey, aud: 'caller', script: STORE_SCRIPT, name, op: 'read', body, actor: 'app' });
  const res = await (await mf.getWorker(STORE_SCRIPT)).fetch('https://store/invoke', {
    method: 'POST',
    headers: { 'x-substrat-store-envelope': issued.header, 'x-substrat-store-signature': issued.signature },
    body,
  });
  return res.text();
}

beforeAll(async () => {
  const caller = await generateScopeStoreKeyPair();
  const platform = await generateScopeStoreKeyPair();
  callerKey = caller.privateKey;
  const store = await storeScriptAsUploaded(fileURLToPath(new URL('../../../packages/control-plane-api/', import.meta.url).href), {
    driverMain: 'store-entry/counter.ts',
    className: 'CounterStore',
    script: STORE_SCRIPT,
    callerPublicKeys: [caller.publicKey],
    platformPublicKeys: [platform.publicKey],
  });
  mf = new Miniflare({
    workers: [
      {
        name: 'app',
        modules: module(await bundle('./child-store-app-entry.ts')),
        compatibilityDate,
        compatibilityFlags: ['nodejs_als'],
        durableObjects: { SCOPE: { className: 'ScopeDO', useSQLite: true } },
        outboundService: 'egress',
      },
      {
        name: 'egress',
        modules: module(await bundle('../src/worker.ts')),
        compatibilityDate,
        // What the router hands egress with the dispatch of PARENT, the calling scope of every case.
        bindings: { OUTBOUND_POLICY: { slug: APP, tenant: TENANT, scope: PARENT, deploymentRef: SERVING, stores: [{ binding: 'NOTES', driver: 'graph' }] } },
        serviceBindings: { STORE_CALLS: { name: 'router', entrypoint: 'ScopeStoreCalls' } },
      },
      {
        name: 'router',
        modules: module(await bundle('./child-store-router-entry.ts')),
        compatibilityDate,
        compatibilityFlags: ['nodejs_als'],
        bindings: { STORE_CALLER_KEY: callerKey, WIRE_ROUTER_KEY: TEST_ROUTER_KEY, STORE_SCRIPT, SERVING },
        durableObjects: { CONTROL_PLANE: { className: 'SeededControlPlaneDO', useSQLite: true } },
        serviceBindings: { STORE: STORE_SCRIPT, APP: 'app' },
      },
      {
        name: STORE_SCRIPT,
        modules: store.modules.map((path) => ({ type: 'ESModule' as const, path: basename(path), contents: readFileSync(path) })),
        compatibilityDate,
        compatibilityFlags: store.compatibilityFlags,
        bindings: store.text,
        durableObjects: { [store.binding]: { className: store.className, useSQLite: true } },
      },
    ],
  });
  const seeded = await post('router', {
    seed: [
      ...[TENANT, STRANGER].map((id) => [`INSERT INTO tenants (tenant_id, slug, name, created_at) VALUES (?, ?, 'T', ?)`, id, id.toLowerCase(), AT]),
      row(PARENT, null),
      row(CHILD, PARENT),
      row(SIBLING, null),
      row(SIBLINGS_CHILD, SIBLING),
      row(SUSPENDED, PARENT, { status: 'suspended' }),
      row(ARCHIVED, PARENT, { status: 'archived' }),
      row(ELSEWHERE, PARENT, { serving: 'clinic-v2' }),
      row(OTHER_APP, PARENT, { app: 'crm' }),
      row(FOREIGN, PARENT, { tenant: STRANGER }),
      row(GRANDCHILD, CHILD),
    ],
  });
  expect(seeded.status, seeded.text).toBe(204);
  for (const ask of [{ scopeId: PARENT }, { scopeId: CHILD, parentScopeId: PARENT }]) {
    const made = await post('app', { do: 'provision', tenantId: TENANT, owner: OWNER, ...ask });
    expect(made.status, made.text).toBe(200);
  }
}, 120_000);

afterAll(async () => {
  await mf?.dispose();
});

const increment = () => post('app', { do: 'child', tenantId: TENANT, parent: PARENT, child: CHILD, person: OWNER, operation: 'increment' });
/** A call written by code that skipped the host's door: whose scope it may name is the router's alone to say. */
const raw = (scopeId: string) =>
  post('app', { do: 'raw', body: { scopeId, binding: 'NOTES', operation: 'increment', input: { by: 5 }, proof: 'sbsp_' + 'A'.repeat(43) } });

it("a deployed app's call reaches its child's own store object, and a proof the child never minted is refused", async () => {
  // The right scope, and a made-up proof: the router asks the child, through the app, and it says no.
  expect(await raw(CHILD)).toMatchObject({ status: 403, text: expect.stringContaining('substrat.proof_required') as string });
  expect(await counted(CHILD)).toBe('{"result":0}');

  expect(await increment()).toEqual({ status: 200, text: JSON.stringify({ result: 3 }) });
  expect(await counted(CHILD)).toBe('{"result":3}');
  // The parent's own object is another one, and was not touched.
  expect(await counted(PARENT)).toBe('{"result":0}');
});

it.each<[string, string, string?, string?]>([
  ['a sibling install', SIBLING],
  ["a sibling's child", SIBLINGS_CHILD],
  ['a child of a child', GRANDCHILD],
  ['a suspended child', SUSPENDED],
  ['an archived child', ARCHIVED],
  ['a child on another script', ELSEWHERE],
  ["another app's scope under the same parent", OTHER_APP, TENANT, 'crm'],
  ["another tenant's scope naming this parent", FOREIGN, STRANGER],
  ['a scope the directory does not hold', '01J00000000000000000000SZZ'],
])('refuses %s, and nothing reaches its store', async (_name, scope, tenant, app) => {
  const answer = await raw(scope);
  expect(answer).toMatchObject({ status: 403, text: expect.stringContaining('substrat.scope_mismatch') as string });
  // Neither where the call would have landed, under the caller's own tenant and app, nor in the scope's own object.
  expect(await counted(scope)).toBe('{"result":0}');
  if (tenant) expect(await counted(scope, tenant, app)).toBe('{"result":0}');
});
