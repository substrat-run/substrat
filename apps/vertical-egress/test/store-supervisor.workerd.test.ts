import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Miniflare, type MiniflareOptions } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scopeStoreObjectName, scopeStoreScriptName } from '@substrat-run/contracts';
import { generateScopeStoreKeyPair, issueScopeStoreEnvelope } from '@substrat-run/contracts/scope-store-envelope';
import { storeScriptAsUploaded, supervisedStoreScriptAsUploaded } from '../../../tools/workerd-as-uploaded.mjs';

/**
 * D-70, part 1 (#4596): the supervised store entry on workerd, as the supervised upload builds it. The
 * driver (`store-supervisor-driver.ts`) is written to reach past its object, and is loaded inert through
 * the Worker Loader into an isolate per object, with no network and an empty env, as a facet with its own
 * storage. It cannot reach the network, the verifier's env, the supervisor's nonces or fence, or another
 * object's isolate. Bytes that are not the pinned release are never loaded.
 *
 * Then the storage of a store that exists: one object served by today's entry, then the same script
 * moved to the supervised entry, then back. Its data is never moved, copied or hidden by the move: the
 * supervisor refuses it and writes nothing, and today's entry, back again, serves it as it was. An
 * object the supervisor served is refused by today's entry, rather than served empty.
 */

const SCRIPT = scopeStoreScriptName('docs', 'probe');
const tenant = '01JTESTATTACHTENANT000000A';
const name = (scope: string) => scopeStoreObjectName(tenant, 'docs', scope, 'GRAPH');
const ONE = name('01J00000000000000000000S01');
const TWO = name('01J00000000000000000000S02');
const LEGACY = name('01J00000000000000000000S03');
const FENCED = name('01J00000000000000000000S04');
const FRESH = name('01J00000000000000000000S05');
const ALARM = name('01J00000000000000000000S06');
const FAILING = name('01J00000000000000000000S07');
const FENCED_ALARM = name('01J00000000000000000000S08');
const RESTARTED = name('01J00000000000000000000S09');
const MOVED_IN = name('01J00000000000000000000S10');
const ROLLED = name('01J00000000000000000000S11');
// Cross-tenant: the same vertical, scope id and binding under another tenant. Only the tenant differs.
const OTHER_TENANT = '01JTESTATTACHTENANT000000B';
const SAME_SCOPE = '01J00000000000000000000S12';
const TENANT_A = name(SAME_SCOPE);
const TENANT_B = scopeStoreObjectName(OTHER_TENANT, 'docs', SAME_SCOPE, 'GRAPH');

const CONTROL_PLANE_API = fileURLToPath(new URL('../../../packages/control-plane-api/', import.meta.url).href);
const persist = mkdtempSync(join(tmpdir(), 'store-supervisor-'));

let mf: Miniflare;
let callerKey = '';
let platformKey = '';
let supervised: MiniflareOptions;
/** The same script at the driver's next release, as a rollout uploads it (part 3). */
let supervisedV2: MiniflareOptions;
let classic: MiniflareOptions;

beforeAll(async () => {
  const caller = await generateScopeStoreKeyPair();
  const platform = await generateScopeStoreKeyPair();
  callerKey = caller.privateKey;
  platformKey = platform.privateKey;
  const keys = { script: SCRIPT, callerPublicKeys: [caller.publicKey], platformPublicKeys: [platform.publicKey] };
  const loaded = await supervisedStoreScriptAsUploaded({
    driverMain: fileURLToPath(new URL('./store-supervisor-driver.ts', import.meta.url).href),
    className: 'ProbeStore',
    compatibilityDate: '2026-07-01',
    ...keys,
  });
  const next = await supervisedStoreScriptAsUploaded({
    driverMain: fileURLToPath(new URL('./store-supervisor-driver-v2.ts', import.meta.url).href),
    className: 'ProbeStore',
    compatibilityDate: '2026-07-01',
    ...keys,
  });
  const today = await storeScriptAsUploaded(CONTROL_PLANE_API, { driverMain: 'store-entry/counter.ts', className: 'CounterStore', ...keys });
  const objects = { SUBSTRAT_STORE: { className: 'SubstratStoreObject', useSQLite: true } };
  supervised = {
    durableObjectsPersist: persist,
    workers: [
      {
        name: 'store',
        modules: loaded.modules,
        compatibilityDate: loaded.compatibilityDate,
        compatibilityFlags: loaded.compatibilityFlags,
        // The supervisor arms 1 s ahead before a call rather than 60 s, so a late alarm is seen in a test.
        bindings: { ...loaded.text, SUBSTRAT_STORE_PRE_ARM_MS: '1000' },
        workerLoaders: { [loaded.loader]: {} },
        durableObjects: objects,
      },
      {
        // Addresses the store's object class directly, under an id of its own choosing.
        name: 'probe',
        modules: true,
        script: `export default { async fetch(request, env) {
          const name = new URL(request.url).searchParams.get('name') ?? '';
          const object = env.SUBSTRAT_STORE.get(env.SUBSTRAT_STORE.idFromName(name));
          return object.fetch(new Request(request.url, { method: 'POST', headers: request.headers, body: await request.arrayBuffer() }));
        } }`,
        compatibilityDate: loaded.compatibilityDate,
        durableObjects: { SUBSTRAT_STORE: { className: 'SubstratStoreObject', scriptName: 'store', useSQLite: true } },
      },
      {
        // The same script, pinned to other bytes: the supervisor loads nothing.
        name: 'mispinned',
        modules: loaded.modules,
        compatibilityDate: loaded.compatibilityDate,
        compatibilityFlags: loaded.compatibilityFlags,
        bindings: { ...loaded.text, SUBSTRAT_STORE_RELEASE: '0'.repeat(64) },
        workerLoaders: { [loaded.loader]: {} },
        durableObjects: objects,
      },
    ],
  };
  const [first, ...others] = supervised.workers as [Record<string, unknown>, ...Record<string, unknown>[]];
  supervisedV2 = {
    ...supervised,
    workers: [{ ...first, modules: next.modules, bindings: { ...next.text, SUBSTRAT_STORE_PRE_ARM_MS: '1000' } }, ...others],
  } as MiniflareOptions;
  classic = {
    durableObjectsPersist: persist,
    workers: [
      {
        name: 'store',
        modules: today.modules.map((path: string) => ({ type: 'ESModule' as const, path: basename(path), contents: readFileSync(path) })),
        compatibilityDate: '2025-01-01',
        compatibilityFlags: today.compatibilityFlags,
        bindings: today.text,
        durableObjects: objects,
      },
    ],
  };
  mf = new Miniflare(supervised);
  await mf.ready;
}, 60_000);

afterAll(async () => {
  await mf?.dispose();
  rmSync(persist, { recursive: true, force: true });
});

async function call(objectName: string, op: string, opts: { aud?: 'caller' | 'platform'; worker?: string; addressed?: string } = {}) {
  const body = JSON.stringify({ operation: op, input: { by: 1 }, objectName });
  const aud = opts.aud ?? 'caller';
  const issued = await issueScopeStoreEnvelope({
    privateKey: aud === 'caller' ? callerKey : platformKey,
    aud,
    script: SCRIPT,
    name: objectName,
    op,
    body,
    actor: aud === 'platform' ? 'platform' : 'app',
  });
  const url = opts.addressed === undefined ? 'https://store/invoke' : `https://probe/invoke?name=${encodeURIComponent(opts.addressed)}`;
  const res = await (await mf.getWorker(opts.worker ?? (opts.addressed === undefined ? 'store' : 'probe'))).fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-substrat-store-envelope': issued.header, 'x-substrat-store-signature': issued.signature },
    body,
  });
  const text = await res.text();
  return { status: res.status, text, headers: res.headers, result: res.ok ? (JSON.parse(text) as { result: unknown }).result : undefined };
}

describe('a driver behind the supervised store entry (D-70)', () => {
  it('runs as a facet with its own storage, and cannot reach the network, the env or the supervisor', async () => {
    expect(await call(ONE, 'increment')).toMatchObject({ status: 200, result: 1 });
    expect(await call(ONE, 'increment')).toMatchObject({ status: 200, result: 2 });
    for (const op of ['fetch', 'connect']) {
      const { result } = await call(ONE, op);
      expect(result).toEqual({ ok: false, error: expect.stringMatching(/not permitted to access the internet/) });
    }
    // An empty env, by either door: no namespace, no keys, no loader, no release.
    expect((await call(ONE, 'env')).result).toEqual([]);
    expect((await call(ONE, 'ambient')).result).toEqual([]);
    expect((await call(ONE, 'exports')).result).toEqual([]);
    // Its storage holds its counter and nothing of the supervisor's: no nonce, no marker, no fence.
    expect((await call(ONE, 'storage')).result).toEqual({ keys: ['n'], tables: [] });
  });

  it('gives each object an isolate of its own', async () => {
    const one = (await call(ONE, 'mark')).result;
    expect((await call(ONE, 'mark')).result).toBe(one);
    expect((await call(TWO, 'mark')).result).not.toBe(one);
    expect((await call(TWO, 'read')).result).toBe(0);
  });

  it("keeps one tenant's object from another's, whatever the scope id they share (#2830)", async () => {
    expect(TENANT_A).not.toBe(TENANT_B);
    expect(await call(TENANT_A, 'increment')).toMatchObject({ status: 200, result: 1 });
    expect(await call(TENANT_A, 'increment')).toMatchObject({ status: 200, result: 2 });
    // Tenant B starts from nothing: no data of A's, and not A's isolate.
    expect((await call(TENANT_B, 'read')).result).toBe(0);
    expect((await call(TENANT_B, 'mark')).result).not.toBe((await call(TENANT_A, 'mark')).result);
    expect(await call(TENANT_B, 'increment')).toMatchObject({ status: 200, result: 1 });
    expect((await call(TENANT_A, 'read')).result).toBe(2);
  });

  it("refuses a call signed for tenant A's object at tenant B's, and writes nothing there (#2830)", async () => {
    const before = (await call(TENANT_B, 'read')).result;
    const forged = await call(TENANT_A, 'increment', { addressed: TENANT_B });
    expect(`${forged.status} ${forged.text}`).toBe('401 unauthorized: object');
    expect((await call(TENANT_B, 'read')).result).toBe(before);
    // The twin: the same call addressed to its own object is admitted.
    expect((await call(TENANT_A, 'read', { addressed: TENANT_A })).status).toBe(200);
  });

  it('loads nothing when the bytes are not the release the script is pinned to', async () => {
    const answer = await call(ONE, 'read', { worker: 'mispinned' });
    expect(answer).toMatchObject({ status: 500, text: expect.stringMatching(/not the release this script is pinned to/) });
  });

  it('fences through the facet (D-71): the driver wipes, and a caller is refused after', async () => {
    expect(await call(FENCED, 'increment')).toMatchObject({ status: 200, result: 1 });
    expect((await call(FENCED, 'substrat.fence', { aud: 'platform' })).status).toBe(200);
    expect((await call(FENCED, 'read')).status).toBe(410);
  });
});

/**
 * D-70, part 2 (#4596): a driver's own alarm, which a facet cannot hold. The driver calls
 * `ctx.storage.setAlarm` as it does today; the supervisor holds the object's one alarm and runs the
 * driver's when its time comes.
 */
describe("a driver's alarm behind the supervised store entry (D-70)", () => {
  const alarms = async (objectName: string) => (await call(objectName, 'alarms')).result;

  it('runs when its time comes, is not run once deleted, and reads back as the driver set it', async () => {
    const armed = await call(ALARM, 'arm');
    expect(armed.result).toEqual(expect.any(Number));
    // The supervisor's header is its own: the caller never sees it.
    expect(armed.headers.has('x-substrat-store-alarm')).toBe(false);
    expect((await call(ALARM, 'alarm-at')).result).toBe(armed.result);
    await call(ALARM, 'disarm');
    expect((await call(ALARM, 'alarm-at')).result).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await alarms(ALARM)).toBe(0);

    await call(ALARM, 'arm');
    await expect.poll(() => alarms(ALARM), { timeout: 5000, interval: 100 }).toBe(1);
    expect((await call(ALARM, 'alarm-at')).result).toBeNull();
  });

  // A restart of the runtime: the alarm wakes a fresh supervisor, which has no envelope and loads the driver by the name it stored.
  it('runs after the object restarts before its time', async () => {
    await call(RESTARTED, 'arm');
    await mf.setOptions(supervised);
    await expect.poll(() => alarms(RESTARTED), { timeout: 5000, interval: 100 }).toBe(1);
  });

  // The review's case: armed far ahead, a call asks for a sooner time and the supervisor never follows
  // (the call fails after the driver's commit), then a restart. The pre-arm moved the alarm in, so the
  // driver's alarm is late by the pre-arm at most, not by the hour that was armed.
  it('runs a sooner time a failed call asked for, though an hour was armed, after a restart', async () => {
    await call(MOVED_IN, 'arm-far');
    // The driver's throw passes up through the supervisor, past its follow; Miniflare re-throws it here.
    await expect(call(MOVED_IN, 'arm-and-fail')).rejects.toThrow(/the call fails after the alarm was set/);
    await mf.setOptions(supervised);
    // No call until the pre-arm (1 s) has passed: a call's own follow would move the alarm in, and hide
    // the case. Then one read, which the alarm has already been run before.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(await alarms(MOVED_IN)).toBe(1);
  });

  // Over the workerd budget on purpose: the runtime retries a failed alarm after its own backoff, which this test waits out.
  it('is run again after it throws, on the runtime\'s retry', { timeout: 30_000 }, async () => {
    await call(FAILING, 'arm-failing');
    await expect.poll(() => alarms(FAILING), { timeout: 15_000, interval: 200 }).toBe(1);
  });

  it('does not reach the driver of a fenced object (D-71)', async () => {
    // The alarm is made due only after the fence, so no slow call can let it run first: any run is past the fence.
    expect((await call(FENCED_ALARM, 'substrat.fence', { aud: 'platform' })).status).toBe(200);
    expect((await call(FENCED_ALARM, 'substrat.selfcheck', { aud: 'platform' })).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect((await call(FENCED_ALARM, 'substrat.erase', { aud: 'platform' })).result).toEqual({ alarms: 0 });
  });
});

/**
 * D-70, part 3 (#4596): a rollout moves a supervised script to the driver's next release, as the
 * ensurer uploads it with `to`. The object's supervisor restarts under the new script, loads the new
 * bytes into a new isolate (the loader's id is the release's digest), and starts the facet again
 * under them: the facet's storage, and the alarm the supervisor holds, are kept. A rollback is the
 * same move back.
 */
describe('a rollout and a rollback under the supervised store entry (D-70)', () => {
  it("runs the new release's code on the data the old one wrote, keeps its alarm, and goes back", async () => {
    expect(await call(ROLLED, 'increment')).toMatchObject({ status: 200, result: 1 });
    expect((await call(ROLLED, 'version')).result).toBe(1);
    await call(ROLLED, 'arm');

    await mf.setOptions(supervisedV2);
    expect((await call(ROLLED, 'version')).result).toBe(2);
    expect((await call(ROLLED, 'read')).result).toBe(1);
    expect(await call(ROLLED, 'increment')).toMatchObject({ status: 200, result: 2 });
    await expect.poll(async () => (await call(ROLLED, 'alarms')).result, { timeout: 5000, interval: 100 }).toBe(1);

    // The way back: the previous release, on the same data.
    await mf.setOptions(supervised);
    expect((await call(ROLLED, 'version')).result).toBe(1);
    expect((await call(ROLLED, 'read')).result).toBe(2);
  });
});

describe('a store that exists, across the switch (D-70)', () => {
  it('is refused by the supervisor and left as it was, and an object the supervisor served is refused by today\'s entry', async () => {
    await mf.setOptions(classic);
    expect(await call(LEGACY, 'increment')).toMatchObject({ status: 200, result: 1 });
    expect(await call(LEGACY, 'increment')).toMatchObject({ status: 200, result: 2 });

    await mf.setOptions(supervised);
    const refused = await call(LEGACY, 'read');
    expect(refused).toMatchObject({ status: 409, text: expect.stringMatching(/serves new objects only/) });
    // An object new to this script is served.
    expect(await call(FRESH, 'increment')).toMatchObject({ status: 200, result: 1 });

    // The way back: today's entry serves the old object as it was, and refuses the supervised one.
    await mf.setOptions(classic);
    expect(await call(LEGACY, 'read')).toMatchObject({ status: 200, result: 2 });
    expect(await call(FRESH, 'read')).toMatchObject({ status: 409, text: expect.stringMatching(/supervised store entry/) });
  }, 60_000);
});
