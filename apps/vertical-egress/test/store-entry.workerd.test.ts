import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STORE_CALL_MAX_BYTES, scopeStoreBodyBytes, scopeStoreObjectName, scopeStoreScriptName } from '@substrat-run/contracts';
import {
  bytesToBase64Url,
  base64UrlToBytes,
  generateScopeStoreKeyPair,
  issueScopeStoreEnvelope,
  type ScopeStoreActor,
} from '@substrat-run/contracts/scope-store-envelope';
import { storeScriptAsUploaded } from '../../../tools/workerd-as-uploaded.mjs';
import { expectFencedSettings, expectSettingsContract, SETTINGS_UNKNOWN } from './store-settings-contract.js';

/**
 * The counter driver behind the platform's store entry, on workerd, uploaded as the platform
 * uploads it (#2289). L4: each refusal leaves the counter where it was. L5: an object is bound
 * to the id of the name it was addressed by, so a valid envelope for another name does not
 * open it, a used object or a fresh one. The driver is handed the exact body the entry verified,
 * and an env without the entry's own bindings. A body over STORE_CALL_MAX_BYTES is 413 at the entry
 * and at the object (#2811), before the driver is reached. D-99: with the model gate's binding the
 * driver finds `EMBED`, bound to the verified name, and never the binding. D-100: the two settings
 * operations reach a driver only from the platform; the counter takes no namespace, and the settings
 * fixture, uploaded behind the same entry, is held to the operations' whole contract.
 */

const SCRIPT = scopeStoreScriptName('docs', 'counter');
const NAME = scopeStoreObjectName('01JTESTATTACHTENANT000000A', 'docs', '01J00000000000000000000S01', 'GRAPH');
const OTHER = scopeStoreObjectName('01JTESTATTACHTENANT000000A', 'docs', '01J00000000000000000000S02', 'GRAPH');
const FRESH = scopeStoreObjectName('01JTESTATTACHTENANT000000A', 'docs', '01J00000000000000000000S03', 'GRAPH');
const SETTINGS_SCRIPT = scopeStoreScriptName('docs', 'settings');

/**
 * The model gate's stand-in: it records each claim, the texts, the model and the binding's props, and
 * answers two float32 values per text. `GET /` answers what it recorded.
 */
const GATE = `import { WorkerEntrypoint } from 'cloudflare:workers';
const seen = [];
export class ModelGate extends WorkerEntrypoint {
  async embed(claim, request) {
    seen.push({ claim, texts: request.texts, model: request.model, props: this.ctx.props });
    const n = request.texts.length;
    return { ok: true, model: 'cloudflare:@cf/baai/bge-m3', dimensions: 2, vectors: Float32Array.from({ length: n * 2 }, (_, i) => i + 0.5), usage: { texts: n, bytes: 0, inputTokens: null } };
  }
}
export default { fetch: () => Response.json(seen) };`;

let mf: Miniflare;
let callerKey = '';
let platformKey = '';
let callerKid = '';
let platformKid = '';

const compatibilityDate = '2025-01-01';

beforeAll(async () => {
  const caller = await generateScopeStoreKeyPair();
  const platform = await generateScopeStoreKeyPair();
  callerKey = caller.privateKey;
  platformKey = platform.privateKey;
  callerKid = caller.kid;
  platformKid = platform.kid;
  const uploaded = await storeScriptAsUploaded(fileURLToPath(new URL('../../../packages/control-plane-api/', import.meta.url).href), {
    driverMain: 'store-entry/counter.ts',
    className: 'CounterStore',
    script: SCRIPT,
    callerPublicKeys: [caller.publicKey],
    platformPublicKeys: [platform.publicKey],
  });
  const modulesOf = (paths: string[]) =>
    paths.map((path: string) => ({
      type: 'ESModule' as const,
      path: basename(path),
      contents: readFileSync(path),
    }));
  const modules = modulesOf(uploaded.modules);
  // D-100: contract-tests' settings fixture behind the same entry, built where its own source lives.
  const settings = await storeScriptAsUploaded(fileURLToPath(new URL('../../../packages/contract-tests/', import.meta.url).href), {
    driverMain: 'src/settings-fixture-driver.ts',
    className: 'SettingsFixtureStore',
    script: SETTINGS_SCRIPT,
    callerPublicKeys: [caller.publicKey],
    platformPublicKeys: [platform.publicKey],
  });
  // The same script built with the model gate's binding (D-99): only its bindings differ.
  const gated = await storeScriptAsUploaded(fileURLToPath(new URL('../../../packages/control-plane-api/', import.meta.url).href), {
    driverMain: 'store-entry/counter.ts',
    className: 'CounterStore',
    script: SCRIPT,
    callerPublicKeys: [caller.publicKey],
    platformPublicKeys: [platform.publicKey],
    models: { service: 'gate', app: 'docs', driver: 'counter' },
  });
  mf = new Miniflare({
    workers: [
      {
        name: 'store',
        modules,
        compatibilityDate,
        compatibilityFlags: uploaded.compatibilityFlags,
        bindings: uploaded.text,
        durableObjects: { [uploaded.binding]: { className: uploaded.className, useSQLite: true } },
      },
      {
        // The same upload with one key listed for both audiences: the entry refuses everything.
        name: 'misconfigured',
        modules,
        compatibilityDate,
        compatibilityFlags: uploaded.compatibilityFlags,
        bindings: { ...uploaded.text, SUBSTRAT_STORE_PLATFORM_KEYS: caller.publicKey },
        durableObjects: { [uploaded.binding]: { className: uploaded.className, useSQLite: true } },
      },
      {
        // The same upload at a compatibility date where ctx.exports is on by default (2025-11-17).
        name: 'current',
        modules,
        compatibilityDate: '2026-03-01',
        compatibilityFlags: uploaded.compatibilityFlags,
        bindings: uploaded.text,
        durableObjects: { [uploaded.binding]: { className: uploaded.className, useSQLite: true } },
      },
      {
        // The twin: the same, without the upload's disable_ctx_exports, to show the probe sees it.
        name: 'exported',
        modules,
        compatibilityDate: '2026-03-01',
        compatibilityFlags: uploaded.compatibilityFlags.filter((flag) => flag !== 'disable_ctx_exports'),
        bindings: uploaded.text,
        durableObjects: { [uploaded.binding]: { className: uploaded.className, useSQLite: true } },
      },
      {
        // The same upload without its script name: the entry cannot compare the script line.
        name: 'unnamed',
        modules,
        compatibilityDate,
        compatibilityFlags: uploaded.compatibilityFlags,
        bindings: Object.fromEntries(Object.entries(uploaded.text).filter(([name]) => name !== 'SUBSTRAT_STORE_SCRIPT')),
        durableObjects: { [uploaded.binding]: { className: uploaded.className, useSQLite: true } },
      },
      {
        name: 'models',
        modules,
        compatibilityDate,
        compatibilityFlags: gated.compatibilityFlags,
        bindings: gated.text,
        serviceBindings: Object.fromEntries(
          Object.entries(gated.services).map(([binding, { service, entrypoint, props }]) => [binding, { name: service, entrypoint, props }]),
        ),
        durableObjects: { [gated.binding]: { className: gated.className, useSQLite: true } },
      },
      { name: 'gate', modules: true, script: GATE, compatibilityDate },
      {
        name: 'settings',
        modules: modulesOf(settings.modules),
        compatibilityDate,
        compatibilityFlags: settings.compatibilityFlags,
        bindings: settings.text,
        durableObjects: { [settings.binding]: { className: settings.className, useSQLite: true } },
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
        compatibilityDate,
        durableObjects: { SUBSTRAT_STORE: { className: uploaded.className, scriptName: 'store', useSQLite: true } },
      },
      {
        // The same, onto the objects of the store uploaded with the model gate's binding.
        name: 'models-probe',
        modules: true,
        script: `export default { async fetch(request, env) {
          const name = new URL(request.url).searchParams.get('name') ?? '';
          const object = env.SUBSTRAT_STORE.get(env.SUBSTRAT_STORE.idFromName(name));
          return object.fetch(new Request(request.url, { method: 'POST', headers: request.headers, body: await request.arrayBuffer() }));
        } }`,
        compatibilityDate,
        durableObjects: { SUBSTRAT_STORE: { className: gated.className, scriptName: 'models', useSQLite: true } },
      },
    ],
  });
}, 60_000);

afterAll(async () => {
  await mf?.dispose();
});

interface Call {
  name?: string;
  op?: string;
  aud?: 'caller' | 'platform';
  key?: string;
  script?: string;
  iat?: number;
  /** The body as sent, when it differs from the body signed. */
  sent?: string;
  body?: string;
  headers?: (issued: { header: string; signature: string }) => Record<string, string>;
  /** The actor it signs (K-67). Unset, the one the audience has of its own: `app` or `platform`. */
  actor?: ScopeStoreActor;
  worker?: 'store' | 'misconfigured' | 'unnamed' | 'current' | 'exported' | 'models' | 'settings';
}

async function call(c: Call = {}): Promise<{ status: number; text: string }> {
  const name = c.name ?? NAME;
  const op = c.op ?? 'increment';
  const body = c.body ?? JSON.stringify({ operation: op, input: { by: 1 }, objectName: name });
  const issued = await issueScopeStoreEnvelope({
    privateKey: c.key ?? callerKey,
    aud: c.aud ?? 'caller',
    script: c.script ?? SCRIPT,
    name,
    op,
    body,
    iat: c.iat,
    actor: c.actor ?? (c.aud === 'platform' ? 'platform' : 'app'),
  });
  const headers = c.headers?.(issued) ?? { 'x-substrat-store-envelope': issued.header, 'x-substrat-store-signature': issued.signature };
  const res = await (await mf.getWorker(c.worker ?? 'store')).fetch('https://store/invoke', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: c.sent ?? body,
  });
  return { status: res.status, text: await res.text() };
}

/**
 * A call whose canonical lines are signed by hand with `key`: how a pair the issuer will not
 * mint, (caller, substrat.*) or (platform, a driver operation), reaches the store at all.
 */
async function signedByHand(key: string, aud: 'caller' | 'platform', op: string, kid: string): Promise<{ status: number; text: string }> {
  const body = JSON.stringify({ operation: op, objectName: NAME });
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const canonical = ['2', aud, kid, SCRIPT, NAME, op, aud === 'caller' ? 'app' : 'platform', digest, String(Math.floor(Date.now() / 1000)), 'AAAAAAAAAAAAAAAAAAAAAA'].join('\n');
  const pkcs8 = base64UrlToBytes(key)!;
  const signingKey = await crypto.subtle.importKey('pkcs8', pkcs8 as Uint8Array<ArrayBuffer>, { name: 'Ed25519' }, false, ['sign']);
  const signature = bytesToBase64Url(new Uint8Array(await crypto.subtle.sign('Ed25519', signingKey, new TextEncoder().encode(canonical))));
  const res = await (await mf.getWorker('store')).fetch('https://store/invoke', {
    method: 'POST',
    headers: { 'x-substrat-store-envelope': bytesToBase64Url(new TextEncoder().encode(canonical)), 'x-substrat-store-signature': signature },
    body,
  });
  return { status: res.status, text: await res.text() };
}

const counter = async () => JSON.parse((await call({ op: 'read' })).text) as { result: number };

describe('the counter behind the store entry (#2289)', () => {
  it('admits a signed call, and the driver gets the exact body verified and none of the entry bindings', async () => {
    expect(await call()).toEqual({ status: 200, text: JSON.stringify({ result: 1 }) });
    // Spacing and key order a re-serialization would change: the driver sees the bytes as signed.
    const odd = `{ "objectName" : ${JSON.stringify(NAME)},"operation":"echo" , "input": {"é": 1} }`;
    const echoed = await call({ op: 'echo', body: odd });
    expect(echoed.status).toBe(200);
    expect((JSON.parse(echoed.text) as { result: string }).result).toBe(odd);
    const env = await call({ op: 'env' });
    expect(JSON.parse(env.text)).toEqual({ result: [] });
    // Nor through `import { env } from 'cloudflare:workers'`: the upload sets disallow_importable_env.
    const ambient = await call({ op: 'ambient' });
    expect(ambient.status).toBe(200);
    expect(JSON.parse(ambient.text)).toEqual({ result: [] });
  });

  it('at a current compatibility date the driver reaches nothing through ctx.exports, and the entry still admits', async () => {
    expect(await call({ worker: 'current', op: 'exports' })).toEqual({ status: 200, text: JSON.stringify({ result: [] }) });
    expect(await call({ worker: 'current', op: 'ambient' })).toEqual({ status: 200, text: JSON.stringify({ result: [] }) });
    expect(await call({ worker: 'current' })).toEqual({ status: 200, text: JSON.stringify({ result: 1 }) });
    // Without the flag, the same driver would hold a loopback to the entry's class and default export.
    expect(JSON.parse((await call({ worker: 'exported', op: 'exports' })).text)).toEqual({ result: ['SubstratStoreObject', 'default'] });
  });

  it('admits the platform audience for a reserved operation, and nothing else for it', async () => {
    const size = await call({ op: 'substrat.size', aud: 'platform', key: platformKey });
    expect(size.status).toBe(200);
    expect(JSON.parse(size.text)).toEqual({ result: { bytes: (await counter()).result } });
    const before = (await counter()).result;
    expect(await signedByHand(callerKey, 'caller', 'substrat.wipe', callerKid)).toEqual({ status: 401, text: 'unauthorized: audience' });
    expect(await signedByHand(platformKey, 'platform', 'increment', platformKid)).toEqual({ status: 401, text: 'unauthorized: audience' });
    expect((await counter()).result).toBe(before);
  });

  it('admits the two settings operations from the platform alone, and the counter takes no namespace (D-100)', async () => {
    for (const [op, input] of [
      ['substrat.read-settings', { namespace: 'index' }],
      ['substrat.write-settings', { namespace: 'index', document: '{}', ifRevision: null }],
    ] as const) {
      const answered = await call({ op, aud: 'platform', key: platformKey, body: JSON.stringify({ operation: op, input, objectName: NAME }) });
      expect({ status: answered.status, body: JSON.parse(answered.text) as unknown }, op).toEqual({ status: 404, body: SETTINGS_UNKNOWN });
      expect(await signedByHand(callerKey, 'caller', op, callerKid), op).toEqual({ status: 401, text: 'unauthorized: audience' });
    }
  });

  it('hands the driver the signed actor, and never one the caller sent (K-67)', async () => {
    const person = `person:3q2-7wAAAAA:${'5f'.repeat(32)}` as const;
    const actorOf = async (c: Call) => {
      const answer = await call({ op: 'actor', ...c });
      expect(answer.status).toBe(200);
      return (JSON.parse(answer.text) as { result: unknown }).result;
    };
    // A header the caller sends is not the driver's: the entry builds the driver's request itself.
    const smuggled = (issued: { header: string; signature: string }) => ({
      'x-substrat-store-envelope': issued.header,
      'x-substrat-store-signature': issued.signature,
      'x-substrat-store-actor': person,
    });
    expect([
      await actorOf({ actor: 'app' }),
      await actorOf({ actor: person }),
      await actorOf({ actor: 'app', headers: smuggled }),
    ]).toEqual(['app', person, 'app']);
  });

  it('lets a driver tie a session to the actor on first use, and refuse another actor on it (K-67)', async () => {
    const person = `person:3q2-7wAAAAA:${'5f'.repeat(32)}` as const;
    const other = `person:3q2-7wAAAAA:${'6e'.repeat(32)}` as const;
    const session = async (id: string, c: Call): Promise<unknown> => {
      const answer = await call({ op: 'session', body: JSON.stringify({ operation: 'session', input: { session: id }, objectName: NAME }), ...c });
      const parsed = JSON.parse(answer.text) as { result?: unknown; error?: { code: string } };
      return answer.status === 200 ? parsed.result : `${answer.status} ${parsed.error?.code}`;
    };
    expect([
      await session('k67-person', { actor: person }),
      await session('k67-person', { actor: person }),
      await session('k67-person', { actor: other }),
      await session('k67-person', { actor: 'app' }),
      await session('k67-app', { actor: 'app' }),
      await session('k67-app', { actor: person }),
    ]).toEqual(['bind', 'admit', '403 session.other_actor', '403 session.other_actor', 'bind', '403 session.other_actor']);
  });

  it("erases the sessions bound to the actors a platform erasure names, and those alone (K-67)", async () => {
    const person = `person:3q2-7wAAAAA:${'7a'.repeat(32)}` as const;
    const other = `person:3q2-7wAAAAA:${'8b'.repeat(32)}` as const;
    const session = async (id: string, actor: ScopeStoreActor) => {
      const answer = await call({ op: 'session', body: JSON.stringify({ operation: 'session', input: { session: id }, objectName: NAME }), actor });
      return answer.status === 200 ? (JSON.parse(answer.text) as { result: unknown }).result : answer.status;
    };
    expect([await session('k67-erased', person), await session('k67-kept', other)]).toEqual(['bind', 'bind']);
    const erase = await call({
      op: 'substrat.erase',
      aud: 'platform',
      key: platformKey,
      body: JSON.stringify({ operation: 'substrat.erase', input: { subjectId: 'subject-1', actors: [person] }, objectName: NAME }),
    });
    expect(erase).toEqual({ status: 200, text: JSON.stringify({ result: { erased: 1 } }) });
    // The erased session is gone, so another actor binds it afresh; the other person's session stands.
    expect([await session('k67-erased', other), await session('k67-kept', person)]).toEqual(['bind', 403]);
  });

  it('refuses each forged, stale, edited or misaddressed call before the driver runs', async () => {
    const before = (await counter()).result;
    const now = Math.floor(Date.now() / 1000);
    const refusals: [string, Call][] = [
      ['unauthorized: missing', { headers: () => ({}) }],
      ['unauthorized: missing', { headers: (i) => ({ 'x-substrat-store-envelope': i.header }) }],
      ['unauthorized: kid', { key: platformKey }],
      ['unauthorized: stale', { iat: now - 120 }],
      ['unauthorized: stale', { iat: now + 120 }],
      ['unauthorized: digest', { sent: JSON.stringify({ operation: 'increment', input: { by: 100 }, objectName: NAME }) }],
      ['unauthorized: body', { body: JSON.stringify({ operation: 'read', input: { by: 1 }, objectName: NAME }) }],
      ['unauthorized: body', { body: JSON.stringify({ operation: 'increment', input: { by: 1 }, objectName: OTHER }) }],
      ['unauthorized: script', { script: scopeStoreScriptName('docs', 'graph') }],
      [
        'unauthorized: signature',
        {
          headers: (i) => {
            const lines = new TextDecoder().decode(base64UrlToBytes(i.header)).split('\n');
            lines[5] = 'decrement';
            return { 'x-substrat-store-envelope': bytesToBase64Url(new TextEncoder().encode(lines.join('\n'))), 'x-substrat-store-signature': i.signature };
          },
        },
      ],
      [
        'unauthorized: malformed',
        {
          headers: (i) => {
            const lines = new TextDecoder().decode(base64UrlToBytes(i.header)).split('\n');
            // The retired version 1: nine lines, no actor (K-67).
            lines[0] = '1';
            lines.splice(6, 1);
            return { 'x-substrat-store-envelope': bytesToBase64Url(new TextEncoder().encode(lines.join('\n'))), 'x-substrat-store-signature': i.signature };
          },
        },
      ],
      ['this store script is not configured', { worker: 'misconfigured' }],
      ['this store script is not configured', { worker: 'unnamed' }],
    ];
    for (const [expected, c] of refusals) {
      const res = await call(c);
      expect(res.text, expected).toBe(expected);
      expect(res.status, expected).toBe(expected.startsWith('unauthorized') ? 401 : 503);
    }
    expect((await counter()).result).toBe(before);
  });

  it('an object answers only to the name whose id it has, used or fresh (L5)', async () => {
    const before = (await counter()).result;
    const probe = await mf.getWorker('probe');
    for (const addressed of [NAME, FRESH]) {
      const body = JSON.stringify({ operation: 'increment', input: { by: 1 }, objectName: OTHER });
      const issued = await issueScopeStoreEnvelope({ privateKey: callerKey, aud: 'caller', actor: 'app', script: SCRIPT, name: OTHER, op: 'increment', body });
      const res = await probe.fetch(`https://probe/invoke?name=${encodeURIComponent(addressed)}`, {
        method: 'POST',
        headers: { 'x-substrat-store-envelope': issued.header, 'x-substrat-store-signature': issued.signature },
        body,
      });
      expect(`${res.status} ${await res.text()}`).toBe('401 unauthorized: object');
    }
    expect((await counter()).result).toBe(before);
    // The twin: addressed by its own name's id, the probe is admitted.
    const body = JSON.stringify({ operation: 'read', objectName: NAME });
    const issued = await issueScopeStoreEnvelope({ privateKey: callerKey, aud: 'caller', actor: 'app', script: SCRIPT, name: NAME, op: 'read', body });
    const own = await probe.fetch(`https://probe/invoke?name=${encodeURIComponent(NAME)}`, {
      method: 'POST',
      headers: { 'x-substrat-store-envelope': issued.header, 'x-substrat-store-signature': issued.signature },
      body,
    });
    expect(own.status).toBe(200);
  });

  it('the object checks the call itself: unsigned, forged or stale, addressed by its own id, is refused', async () => {
    const before = (await counter()).result;
    const probe = await mf.getWorker('probe');
    const body = JSON.stringify({ operation: 'increment', input: { by: 1 }, objectName: NAME });
    const fresh = await issueScopeStoreEnvelope({ privateKey: callerKey, aud: 'caller', actor: 'app', script: SCRIPT, name: NAME, op: 'increment', body });
    const stale = await issueScopeStoreEnvelope({
      privateKey: callerKey, aud: 'caller', actor: 'app', script: SCRIPT, name: NAME, op: 'increment', body, iat: Math.floor(Date.now() / 1000) - 120,
    });
    const other = await issueScopeStoreEnvelope({ privateKey: callerKey, aud: 'caller', actor: 'app', script: SCRIPT, name: NAME, op: 'read', body: '{}' });
    const cases: [string, Record<string, string>][] = [
      ['unauthorized: missing', {}],
      ['unauthorized: signature', { 'x-substrat-store-envelope': fresh.header, 'x-substrat-store-signature': other.signature }],
      ['unauthorized: stale', { 'x-substrat-store-envelope': stale.header, 'x-substrat-store-signature': stale.signature }],
    ];
    for (const [expected, headers] of cases) {
      const res = await probe.fetch(`https://probe/invoke?name=${encodeURIComponent(NAME)}`, { method: 'POST', headers, body });
      expect(`${res.status} ${await res.text()}`, expected).toBe(`401 ${expected}`);
    }
    expect((await counter()).result).toBe(before);
  });

  it('admits an envelope once: the same envelope again is refused before the driver runs (K-59)', async () => {
    const body = JSON.stringify({ operation: 'increment', input: { by: 1 }, objectName: NAME });
    const issued = await issueScopeStoreEnvelope({ privateKey: callerKey, aud: 'caller', actor: 'app', script: SCRIPT, name: NAME, op: 'increment', body });
    const store = await mf.getWorker('store');
    const send = async () => {
      const res = await store.fetch('https://store/invoke', {
        method: 'POST',
        headers: { 'x-substrat-store-envelope': issued.header, 'x-substrat-store-signature': issued.signature },
        body,
      });
      return `${res.status} ${await res.text()}`;
    };
    const before = (await counter()).result;
    expect(await send()).toMatch(/^200 /);
    expect(await send()).toBe('401 unauthorized: nonce');
    expect((await counter()).result).toBe(before + 1);
  });

  it("forwards the object's alarm to the driver, which keeps one instance across calls", async () => {
    expect((await call({ op: 'arm' })).status).toBe(200);
    let alarms = 0;
    for (let i = 0; i < 100 && alarms === 0; i++) {
      alarms = (JSON.parse((await call({ op: 'alarmed' })).text) as { result: number }).result;
      if (alarms === 0) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(alarms).toBe(1);
    const seen = async () => (JSON.parse((await call({ op: 'seen' })).text) as { result: number }).result;
    const first = await seen();
    expect(first).toBeGreaterThan(1);
    expect(await seen()).toBe(first + 1);
  });

  describe('the limit on a call body (#2811)', () => {
    const TOO_LARGE = `payload too large: at most ${STORE_CALL_MAX_BYTES} bytes`;

    /** A body of exactly `bytes` UTF-8 bytes naming the operation and the object, padded with `fill`. */
    const bodyOf = (bytes: number, operation: string, fill = 'x', objectName = NAME): string => {
      const frame = (pad: string) => JSON.stringify({ operation, input: { pad }, objectName });
      const base = scopeStoreBodyBytes(frame(''));
      const count = Math.floor((bytes - base) / scopeStoreBodyBytes(fill));
      const body = frame(fill.repeat(count) + 'x'.repeat(bytes - base - count * scopeStoreBodyBytes(fill)));
      expect(scopeStoreBodyBytes(body)).toBe(bytes);
      return body;
    };
    const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
    const sign = (body: string, op: string, name = NAME) => issueScopeStoreEnvelope({ privateKey: callerKey, aud: 'caller', actor: 'app', script: SCRIPT, name, op, body });

    /**
     * A POST written by hand on a socket, so its `Content-Length` can be a size whose body is never
     * sent: the entry has to answer without waiting for it. Resolves with the status and body of
     * the answer, and rejects if none comes.
     */
    async function declared(length: number, partial: string): Promise<{ status: number; text: string }> {
      const issued = await sign(partial, 'put');
      const url = await mf.ready;
      return new Promise((resolve, reject) => {
        const socket = connect({ host: url.hostname, port: Number(url.port) });
        let received = '';
        const timer = setTimeout(() => {
          socket.destroy();
          reject(new Error('no answer before the body was sent'));
        }, 10_000);
        socket.on('data', (chunk) => {
          received += chunk.toString('utf8');
          const split = received.indexOf('\r\n\r\n');
          if (split < 0) return;
          const status = Number(received.slice(0, received.indexOf('\r\n')).split(' ')[1]);
          const lengthHeader = /content-length: (\d+)/i.exec(received.slice(0, split));
          const text = received.slice(split + 4);
          if (lengthHeader && text.length < Number(lengthHeader[1])) return;
          clearTimeout(timer);
          socket.destroy();
          resolve({ status, text });
        });
        socket.on('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
        socket.write(
          [
            'POST /invoke HTTP/1.1',
            'host: store',
            'content-type: application/json',
            `content-length: ${length}`,
            `x-substrat-store-envelope: ${issued.header}`,
            `x-substrat-store-signature: ${issued.signature}`,
            '',
            partial,
          ].join('\r\n'),
        );
      });
    }

    it('answers a Content-Length over the limit with 413 without waiting for the body', async () => {
      const before = (await counter()).result;
      const answer = await declared(STORE_CALL_MAX_BYTES + 1, '{"operation":"put"');
      expect(answer.status).toBe(413);
      expect(answer.text).toBe(TOO_LARGE);
      expect((await counter()).result).toBe(before);
    });

    it('answers a body over the limit sent without a Content-Length with 413, signed or not', async () => {
      const before = (await counter()).result;
      for (const signed of [true, false]) {
        const body = bodyOf(STORE_CALL_MAX_BYTES + 1, 'increment');
        const issued = await sign(body, 'increment');
        const encoded = new TextEncoder().encode(body);
        let at = 0;
        // A stream body goes out chunked, so the request has no Content-Length.
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (at >= encoded.length) return controller.close();
            controller.enqueue(encoded.slice(at, at + 256 * 1024));
            at += 256 * 1024;
          },
        });
        const res = await (await mf.getWorker('store')).fetch('https://store/invoke', {
          method: 'POST',
          headers: signed ? { 'x-substrat-store-envelope': issued.header, 'x-substrat-store-signature': issued.signature } : {},
          body: stream,
          duplex: 'half',
        });
        expect(res.status).toBe(413);
        expect(await res.text()).toBe(TOO_LARGE);
      }
      expect((await counter()).result).toBe(before);
    }, 30_000);

    it('admits a body at the limit and the driver receives the exact bytes, non-ASCII included', async () => {
      const body = bodyOf(STORE_CALL_MAX_BYTES, 'inspect', 'é€😀');
      const answer = await call({ op: 'inspect', body });
      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.text)).toEqual({ result: { bytes: STORE_CALL_MAX_BYTES, sha256: sha256(body) } });
      // A smaller body echoes back as the same text, so the digest it was signed under still holds.
      const small = bodyOf(2_000, 'echo', 'é€😀');
      const echoed = await call({ op: 'echo', body: small });
      expect(echoed.status).toBe(200);
      expect((JSON.parse(echoed.text) as { result: string }).result).toBe(small);
    }, 60_000);

    it('hands the driver only bytes that were signed: a BOM, an FF for a U+FFFD, a cut sequence are refused', async () => {
      const before = (await counter()).result;
      const text = JSON.stringify({ operation: 'increment', input: { s: 'a�bé' }, objectName: NAME });
      const good = new TextEncoder().encode(text);
      const issued = await sign(text, 'increment');
      const headers = { 'x-substrat-store-envelope': issued.header, 'x-substrat-store-signature': issued.signature };
      const at = good.findIndex((b, i) => b === 0xef && good[i + 1] === 0xbf && good[i + 2] === 0xbd);
      const lead = good.lastIndexOf(0xc3);
      const variants: [string, number[]][] = [
        ['a BOM', [0xef, 0xbb, 0xbf, ...good]],
        ['an FF for the U+FFFD', [...good.slice(0, at), 0xff, ...good.slice(at + 3)]],
        ['a cut sequence', [...good.slice(0, lead + 1), ...good.slice(lead + 2)]],
      ];
      const store = await mf.getWorker('store');
      for (const [label, bytes] of variants) {
        const res = await store.fetch('https://store/invoke', { method: 'POST', headers, body: Uint8Array.from(bytes) });
        expect(`${res.status} ${await res.text()}`, label).toBe('401 unauthorized: digest');
      }
      expect((await counter()).result).toBe(before);
      // The canonical body, a literal U+FFFD in it, is admitted and reaches the driver as signed.
      const echoed = await call({ op: 'echo', body: JSON.stringify({ operation: 'echo', input: { s: 'a�bé﻿' }, objectName: NAME }) });
      expect(echoed.status).toBe(200);
      expect((JSON.parse(echoed.text) as { result: string }).result).toContain('a�bé﻿');
    });

    it('refuses a body one byte over the limit at the object too, before the driver runs', async () => {
      const before = (await counter()).result;
      const probe = await mf.getWorker('probe');
      const body = bodyOf(STORE_CALL_MAX_BYTES + 1, 'increment');
      const issued = await sign(body, 'increment');
      const res = await probe.fetch(`https://probe/invoke?name=${encodeURIComponent(NAME)}`, {
        method: 'POST',
        headers: { 'x-substrat-store-envelope': issued.header, 'x-substrat-store-signature': issued.signature },
        body,
      });
      expect(res.status).toBe(413);
      expect(await res.text()).toBe(TOO_LARGE);
      expect((await counter()).result).toBe(before);
    }, 30_000);
  });
});

/**
 * The door fence (D-71), on real storage. The counter's wipe is `deleteAll()`, which takes the entry's
 * mark with everything else, so what these see is the mark the entry wrote back. The random
 * interleavings are `store-fence.model.test.ts`.
 */
describe('a fenced object', () => {
  const objectFor = (scope: string) => scopeStoreObjectName('01JTESTATTACHTENANT000000A', 'docs', scope, 'GRAPH');
  const platformCall = (name: string, op: string, input?: unknown) =>
    call({ name, op, aud: 'platform', key: platformKey, body: JSON.stringify({ operation: op, input, objectName: name }) });
  const fence = (name: string) => platformCall(name, 'substrat.fence');
  const FENCED = { error: { code: 'store_fenced', status: 410, body: { message: 'the scope this store belongs to is being deleted' } } };
  const refused = async (answer: { status: number; text: string }) => {
    expect(answer.status).toBe(410);
    expect(JSON.parse(answer.text)).toEqual(FENCED);
  };

  it('wipes through the driver, and refuses a caller from then on, a call signed before the fence included', async () => {
    const name = objectFor('01J00000000000000000000F01');
    expect((await call({ name })).status).toBe(200);
    expect((await call({ name })).status).toBe(200);
    // Signed now, delivered after the wipe, and fresh by its `iat`.
    const body = JSON.stringify({ operation: 'increment', input: { by: 1 }, objectName: name });
    const stale = await issueScopeStoreEnvelope({ privateKey: callerKey, aud: 'caller', actor: 'app', script: SCRIPT, name, op: 'increment', body });
    expect(await fence(name)).toEqual({ status: 200, text: JSON.stringify({ result: {} }) });
    const delivered = await (await mf.getWorker('store')).fetch('https://store/invoke', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-substrat-store-envelope': stale.header, 'x-substrat-store-signature': stale.signature },
      body,
    });
    await refused({ status: delivered.status, text: await delivered.text() });
    await refused(await call({ name }));
    expect(JSON.parse((await platformCall(name, 'substrat.size')).text)).toEqual({ result: { bytes: 0 } });
  });

  it('keeps the mark through an eviction, and an object fenced with no call ever made holds it too', async () => {
    const name = objectFor('01J00000000000000000000F02');
    expect((await fence(name)).status).toBe(200);
    await refused(await call({ name }));
    // Losing the instance loses what it held in memory: what refuses next is what storage kept.
    await platformCall(name, 'substrat.selfcheck', { abort: true }).catch(() => undefined);
    await refused(await call({ name }));
    // A retry of the fence, as after a lost answer, answers the same and keeps it.
    expect((await fence(name)).status).toBe(200);
    await refused(await call({ name }));
  });

  it('refuses a platform call that would write, and a plain wipe leaves it fenced', async () => {
    const name = objectFor('01J00000000000000000000F03');
    expect((await fence(name)).status).toBe(200);
    await refused(await platformCall(name, 'substrat.stage-page', { stageId: 'late', seq: 0, tables: [] }));
    await refused(await platformCall(name, 'substrat.commit-stage', { stageId: 'late' }));
    expect((await platformCall(name, 'substrat.wipe')).status).toBe(200);
    await refused(await call({ name }));
  });

  it('refuses a settings write and answers a settings read (D-100)', async () => {
    const name = objectFor('01J00000000000000000000F08');
    const write = () => platformCall(name, 'substrat.write-settings', { namespace: 'index', document: '{}', ifRevision: null });
    expect((await write()).status).toBe(404);
    expect((await fence(name)).status).toBe(200);
    await refused(await write());
    // The read is not a write: it reaches the counter, which takes no namespace.
    expect(JSON.parse((await platformCall(name, 'substrat.read-settings', { namespace: 'index' })).text)).toEqual(SETTINGS_UNKNOWN);
  });

  it('a plain wipe fences nothing, a restore after it writes, and another scope of the same script goes on', async () => {
    const wiped = objectFor('01J00000000000000000000F04');
    expect((await call({ name: wiped })).status).toBe(200);
    expect((await platformCall(wiped, 'substrat.wipe')).status).toBe(200);
    expect(JSON.parse((await platformCall(wiped, 'substrat.stage-page', { stageId: 'r', seq: 0, tables: [] })).text)).toEqual({ result: { staged: true } });
    expect(await call({ name: wiped })).toEqual({ status: 200, text: JSON.stringify({ result: 1 }) });
    const neighbour = objectFor('01J00000000000000000000F05');
    expect((await fence(objectFor('01J00000000000000000000F06'))).status).toBe(200);
    expect((await call({ name: neighbour })).status).toBe(200);
  });

  it('a caller signature does not open the fence, and a driver operation does not reach it', async () => {
    const name = objectFor('01J00000000000000000000F07');
    expect((await call({ name })).status).toBe(200);
    const signed = await signedByHandFor(name, 'caller', 'substrat.fence');
    expect(signed).toEqual({ status: 401, text: 'unauthorized: audience' });
    expect((await call({ name })).status).toBe(200);
  });

  const signedByHandFor = async (name: string, aud: 'caller', op: string) => {
    const body = JSON.stringify({ operation: op, objectName: name });
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const canonical = ['2', aud, callerKid, SCRIPT, name, op, 'app', digest, String(Math.floor(Date.now() / 1000)), 'AAAAAAAAAAAAAAAAAAAAAA'].join('\n');
    const signingKey = await crypto.subtle.importKey('pkcs8', base64UrlToBytes(callerKey)! as Uint8Array<ArrayBuffer>, { name: 'Ed25519' }, false, ['sign']);
    const signature = bytesToBase64Url(new Uint8Array(await crypto.subtle.sign('Ed25519', signingKey, new TextEncoder().encode(canonical))));
    const res = await (await mf.getWorker('store')).fetch('https://store/invoke', {
      method: 'POST',
      headers: { 'x-substrat-store-envelope': bytesToBase64Url(new TextEncoder().encode(canonical)), 'x-substrat-store-signature': signature },
      body,
    });
    return { status: res.status, text: await res.text() };
  };
});

/** D-100: the settings fixture behind the JavaScript entry, held to the two operations' whole contract. */
describe('the settings fixture behind the store entry (D-100)', () => {
  const objectFor = (scope: string) => scopeStoreObjectName('01JTESTATTACHTENANT000000A', 'docs', scope, 'GRAPH');
  const platform = (name: string, op: string, input?: unknown) =>
    call({ worker: 'settings', script: SETTINGS_SCRIPT, name, op, aud: 'platform', key: platformKey, body: JSON.stringify({ operation: op, input, objectName: name }) });

  it('judges a write by namespace, stored bytes, ifRevision and content, and carries its documents in the dump', async () => {
    await expectSettingsContract(platform, objectFor('01J000000000000000000000T1'));
  });

  it('a fenced object refuses the write and answers the read', async () => {
    await expectFencedSettings(platform, objectFor('01J000000000000000000000T2'));
  });
});

/**
 * The `embeddings` capability (D-99), on the counter behind an entry uploaded with the model gate's
 * binding. Each object here is its own scope, so the gate's record tells them apart.
 */
describe('EMBED, bound to the verified name', () => {
  const TENANT = '01JTESTATTACHTENANT000000A';
  const objectFor = (scope: string) => scopeStoreObjectName(TENANT, 'docs', scope, 'GRAPH');
  type Seen = { claim: { tenantId: string; scopeId: string; app: string }; texts: string[]; model: unknown; props: unknown };
  const gateSaw = async () => (await (await mf.getWorker('gate')).fetch('http://gate/')).json() as Promise<Seen[]>;
  const on = (name: string, op: string, input?: unknown) =>
    call({ worker: 'models', name, op, body: JSON.stringify({ operation: op, input, objectName: name }) });
  const resultOf = (answer: { text: string }) => (JSON.parse(answer.text) as { result: unknown }).result;
  /** Lose the object's instance, and what it held in memory, as an eviction does. */
  const evict = (name: string) =>
    call({ worker: 'models', name, op: 'substrat.selfcheck', aud: 'platform', key: platformKey, body: JSON.stringify({ operation: 'substrat.selfcheck', input: { abort: true }, objectName: name }) }).catch(() => undefined);
  /** What the alarm `arm-embed` set got, once it has run. */
  const alarmEmbed = async (name: string) => {
    for (let i = 0; i < 100; i++) {
      const seen = resultOf(await on(name, 'alarm-embed'));
      if (seen !== null) return seen;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('the alarm did not run');
  };
  /** Once the gate has the claim the alarm `arm-embed` set on `scope`'s object made. */
  const alarmClaimed = (scope: string) =>
    expect.poll(async () => (await gateSaw()).filter((s) => s.texts[0] === 'alarm' && s.claim.scopeId === scope).length, { timeout: 5000, interval: 50 }).toBe(1);
  /** What the gate saw of these scopes. */
  const claimsOf = async (...scopes: string[]) => (await gateSaw()).filter((s) => scopes.includes(s.claim.scopeId));

  it("gives the driver EMBED, never the gate's binding, and a call claims the scope of the object's verified name", async () => {
    const name = objectFor('01J00000000000000000000E01');
    expect(resultOf(await on(name, 'env'))).toEqual(['EMBED']);
    expect(resultOf(await on(name, 'embed', { texts: ['alpha', 'beta'] }))).toEqual({
      ok: true,
      model: 'cloudflare:@cf/baai/bge-m3',
      dimensions: 2,
      float32: true,
      values: [0.5, 1.5, 2.5, 3.5],
    });
    expect((await gateSaw()).filter((s) => s.claim.scopeId === '01J00000000000000000000E01')).toEqual([
      {
        claim: { tenantId: TENANT, scopeId: '01J00000000000000000000E01', app: 'docs' },
        texts: ['alpha', 'beta'],
        model: null,
        props: { app: 'docs', driver: 'counter' },
      },
    ]);
    // Uploaded without the binding, the driver finds no EMBED.
    expect(resultOf(await call({ op: 'embed', body: JSON.stringify({ operation: 'embed', objectName: NAME }) }))).toBe('absent');
  });

  it('an alarm on an instance that has served no call binds from the stored name', async () => {
    const name = objectFor('01J00000000000000000000E02');
    expect((await on(name, 'embed')).status).toBe(200);
    expect((await on(name, 'arm-embed', { after: 300 })).status).toBe(200);
    await evict(name);
    // Read once the gate has its call, so no call of the test binds the fresh instance first.
    await alarmClaimed('01J00000000000000000000E02');
    expect(await alarmEmbed(name)).toEqual({ answer: expect.objectContaining({ ok: true, float32: true }), fetchesBefore: 0 });
  });

  it('a call after a wipe writes the name back, so an alarm after an eviction still binds', async () => {
    const name = objectFor('01J00000000000000000000E04');
    expect((await on(name, 'embed')).status).toBe(200);
    // The counter's wipe is deleteAll(), which takes the stored name with everything else.
    expect((await call({ worker: 'models', name, op: 'substrat.wipe', aud: 'platform', key: platformKey })).status).toBe(200);
    expect((await on(name, 'arm-embed', { after: 300 })).status).toBe(200);
    await evict(name);
    await alarmClaimed('01J00000000000000000000E04');
    expect(await alarmEmbed(name)).toEqual({ answer: expect.objectContaining({ ok: true, float32: true }), fetchesBefore: 0 });
  });

  it('a stored name the driver rewrote binds nothing: the alarm is refused and no claim is sent', async () => {
    const name = objectFor('01J00000000000000000000E03');
    const other = objectFor('01J00000000000000000000E09');
    const witness = objectFor('01J00000000000000000000E05');
    // Every call the entry admits writes the verified name back, so the rewrite loses the instance at once.
    await on(name, 'arm-embed', { name: other, after: 300, abort: true }).catch(() => undefined);
    // A later alarm that does bind, so the test knows the first has run without calling its object.
    expect((await on(witness, 'arm-embed', { after: 900 })).status).toBe(200);
    await evict(witness);
    await alarmClaimed('01J00000000000000000000E05');
    expect(await alarmEmbed(name)).toEqual({ answer: expect.objectContaining({ ok: false, status: 503, code: 'not-offered' }), fetchesBefore: 0 });
    expect(await claimsOf('01J00000000000000000000E03', '01J00000000000000000000E09')).toEqual([]);
  });

  it('a call refused at check 5 binds nothing, so the name its envelope names makes no claim', async () => {
    const name = objectFor('01J00000000000000000000E06');
    const named = objectFor('01J00000000000000000000E07');
    const witness = objectFor('01J00000000000000000000E08');
    // The stored name is not one, so only a bind on the fresh instance could make the alarm claim.
    await on(name, 'arm-embed', { name: 'not-a-name', after: 300, abort: true }).catch(() => undefined);
    expect((await on(witness, 'arm-embed', { after: 900 })).status).toBe(200);
    await evict(witness);
    const body = JSON.stringify({ operation: 'embed', objectName: named });
    const issued = await issueScopeStoreEnvelope({ privateKey: callerKey, aud: 'caller', actor: 'app', script: SCRIPT, name: named, op: 'embed', body });
    const refused = await (await mf.getWorker('models-probe')).fetch(`https://probe/invoke?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'x-substrat-store-envelope': issued.header, 'x-substrat-store-signature': issued.signature },
      body,
    });
    expect(`${refused.status} ${await refused.text()}`).toBe('401 unauthorized: object');
    await alarmClaimed('01J00000000000000000000E08');
    expect(await alarmEmbed(name)).toEqual({ answer: expect.objectContaining({ ok: false, status: 503, code: 'not-offered' }), fetchesBefore: 0 });
    expect(await claimsOf('01J00000000000000000000E06', '01J00000000000000000000E07')).toEqual([]);
  });
});
