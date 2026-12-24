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

const CONTROL_PLANE_API = fileURLToPath(new URL('../../../packages/control-plane-api/', import.meta.url).href);
const persist = mkdtempSync(join(tmpdir(), 'store-supervisor-'));

let mf: Miniflare;
let callerKey = '';
let platformKey = '';
let supervised: MiniflareOptions;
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
        bindings: loaded.text,
        workerLoaders: { [loaded.loader]: {} },
        durableObjects: objects,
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

async function call(objectName: string, op: string, opts: { aud?: 'caller' | 'platform'; worker?: string } = {}) {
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
  const res = await (await mf.getWorker(opts.worker ?? 'store')).fetch('https://store/invoke', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-substrat-store-envelope': issued.header, 'x-substrat-store-signature': issued.signature },
    body,
  });
  const text = await res.text();
  return { status: res.status, text, result: res.ok ? (JSON.parse(text) as { result: unknown }).result : undefined };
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
