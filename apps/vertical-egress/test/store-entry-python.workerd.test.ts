import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { generateScopeStoreKeyPair, issueScopeStoreEnvelope, type ScopeStoreActor } from '@substrat-run/contracts/scope-store-envelope';
import { withPythonStoreEntry } from '@substrat-run/control-plane-api';
import { expectFencedSettings, expectSettingsContract, SETTINGS_UNKNOWN } from './store-settings-contract.js';

/**
 * The fence (D-71) on the Python entry, running: the entry and the counter driver as the upload builds
 * them, on workerd through Miniflare, with real storage. packages/store-entry-python/probe.mjs runs the
 * whole entry under `pywrangler dev` in its own workflow; this needs no pywrangler and no uv, so it
 * sits in the gate and runs on a checkout that cannot start one.
 *
 * Under two SDKs, because they hand the entry different objects. The runtime's own gives a JavaScript
 * `ctx`. `workers-runtime-sdk`, at the version the package's `uv.lock` pins, gives a
 * `DurableObjectContext`, whose `.storage` reaches JavaScript as a proxy destroyed when the call
 * returns, so a fence given it fails every call. The wheel comes from the URL and digest in `uv.lock`,
 * kept under `node_modules/.cache`. A wheel that cannot be fetched fails here, by name: skipping would
 * leave the shape that broke untested.
 *
 * Over the workerd test budget, and on purpose: a Python worker boots in 2–4 s, which each block pays in
 * its `beforeAll` and the restart test pays once more inside its own `it`. The timeout is far over 3x the
 * slowest of them on CI, because a boot is also the one step that can wait on the network (below).
 *
 * D-99: a second store worker is the same upload with the model gate's binding, in front of a stand-in
 * gate that records each claim. Its driver finds `EMBED`, bound to the verified name, and reads the
 * answer's Float32Array with one `to_bytes()`.
 *
 * D-100: a third store worker carries the Python settings fixture, held to the two settings operations'
 * whole contract; the counter takes no namespace.
 */
const TIMEOUT_MS = 60_000;

const PACKAGE = fileURLToPath(new URL('../../../packages/store-entry-python/', import.meta.url).href);
const SCRIPT = 'substrat-store-counter-docs';
const CACHE = fileURLToPath(new URL('../node_modules/.cache/store-entry-python/', import.meta.url).href);

/** The model gate's stand-in: it records each claim, the texts and the binding's props, and answers two float32 values per text. */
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

/**
 * workerd, given no disk cache, downloads the Pyodide bundle (17 MB, from pyodide-capnp-bin.edgeworker.net)
 * every time it starts, and Miniflare gives it none. This file starts workerd four times, so a run made
 * four downloads, and one slow or reset download was a 60 s timeout or a runtime that "failed to start"
 * (#3266). Miniflare takes no extra workerd arguments, only another binary, so the binary it runs is a
 * wrapper adding the cache: one download on a fresh checkout, none after. Windows runs workerd uncached,
 * since a `.cmd` cannot be spawned without a shell.
 */
function workerdWithBundleCache(): string | undefined {
  if (process.platform === 'win32') return undefined;
  const workerd = (createRequire(fileURLToPath(import.meta.resolve('miniflare')))('workerd') as { default: string }).default;
  const bundles = join(CACHE, 'pyodide');
  mkdirSync(bundles, { recursive: true });
  const quoted = (s: string) => `'${s.replaceAll('\'', '\'\\\'\'')}'`;
  const wrapper = join(CACHE, 'workerd');
  // Written aside and renamed, so a run beside this one never executes a half-written script.
  const draft = `${wrapper}.${process.pid}`;
  writeFileSync(draft, `#!/bin/sh\nexec ${quoted(workerd)} "$@" ${quoted(`--pyodide-bundle-disk-cache-dir=${bundles}`)}\n`, { mode: 0o755 });
  renameSync(draft, wrapper);
  return wrapper;
}

beforeAll(() => {
  const wrapper = workerdWithBundleCache();
  if (wrapper) vi.stubEnv('MINIFLARE_WORKERD_PATH', wrapper);
});
afterAll(() => {
  vi.unstubAllEnvs();
});

/** The wheel `uv.lock` pins for the SDK: its URL and SHA-256. */
function lockedSdkWheel(): { url: string; sha256: string } {
  const lock = readFileSync(join(PACKAGE, 'uv.lock'), 'utf8');
  const block = lock.slice(lock.indexOf('name = "workers-runtime-sdk"\n'.replace('\n', lock.includes('\r\n') ? '\r\n' : '\n')));
  const wheel = /wheels = \[\s*\{ url = "([^"]+\.whl)", hash = "sha256:([0-9a-f]{64})"/.exec(block);
  if (!wheel) throw new Error('uv.lock names no wheel for workers-runtime-sdk');
  return { url: wheel[1]!, sha256: wheel[2]! };
}

async function fetchedWheel(): Promise<Buffer> {
  const { url, sha256 } = lockedSdkWheel();
  const path = join(CACHE, `${sha256}.whl`);
  const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  if (existsSync(path)) {
    const held = readFileSync(path);
    if (digest(held) === sha256) return held;
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`the SDK wheel ${url} answered ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (digest(bytes) !== sha256) throw new Error(`the SDK wheel ${url} is not what uv.lock pins`);
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(path, bytes);
  return bytes;
}

/** The files of a zip, by its central directory: stored or deflated, which is all a wheel uses. */
function unzipped(zip: Buffer): { name: string; content: Buffer }[] {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const files: { name: string; content: Buffer }[] = [];
  for (let i = 0; i < count; i++) {
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + size);
    if (!name.endsWith('/')) files.push({ name, content: method === 0 ? raw : inflateRawSync(raw) });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

/** The SDK's modules, as `python_modules/` holds them under `pywrangler dev`. */
const sdkModules = (wheel: Buffer) =>
  unzipped(wheel)
    .filter(({ name }) => !name.includes('.dist-info/') && !name.endsWith('.pyi') && !name.endsWith('.pth') && !name.endsWith('py.typed'))
    .map(({ name, content }) => ({ type: 'Data' as const, path: `python_modules/${name}`, contents: content }));

const filesUnder = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    if (name === '__pycache__') return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });

describe.each([
  ['the runtime\'s own SDK', false],
  ['workers-runtime-sdk as uv.lock pins it', true],
] as const)('the Python entry, its fence (D-71) and the actor it hands the driver (K-67), under %s', (_label, vendored) => {
  let mf: Miniflare;
  let persist: string;
  let caller: Awaited<ReturnType<typeof generateScopeStoreKeyPair>>;
  let platform: Awaited<ReturnType<typeof generateScopeStoreKeyPair>>;
  let start: () => Miniflare;

  beforeAll(async () => {
    caller = await generateScopeStoreKeyPair();
    platform = await generateScopeStoreKeyPair();
    const driverRoot = join(PACKAGE, 'src');
    const releaseOf = (driver: string) => ({
      entry: `${driver}/store.py`,
      modules: filesUnder(join(driverRoot, driver)).map((path) => ({
        name: relative(driverRoot, path).replaceAll('\\', '/'),
        content: readFileSync(path),
      })),
    });
    const release = releaseOf('driver_counter');
    const options = { className: 'CounterStore', script: SCRIPT, callerPublicKeys: [caller.publicKey], platformPublicKeys: [platform.publicKey] };
    const sdk = vendored ? sdkModules(await fetchedWheel()) : [];
    const worker = (name: string, built: ReturnType<typeof withPythonStoreEntry>) => {
      const bindings = built.bindings as readonly {
        type: string;
        name: string;
        text?: string;
        class_name?: string;
        service?: string;
        entrypoint?: string;
        props?: Record<string, unknown>;
      }[];
      return {
        name,
        compatibilityDate: built.compatibilityDate,
        compatibilityFlags: built.compatibilityFlags,
        modules: [
          ...built.modules.map((module) => ({
            type: module.contentType === 'text/x-python' ? ('PythonModule' as const) : ('ESModule' as const),
            path: module.name,
            contents: module.content,
          })),
          ...sdk,
        ],
        bindings: Object.fromEntries(bindings.filter((b) => b.type === 'plain_text').map((b) => [b.name, b.text!])),
        serviceBindings: Object.fromEntries(
          bindings.filter((b) => b.type === 'service').map((b) => [b.name, { name: b.service!, entrypoint: b.entrypoint, props: b.props }]),
        ),
        durableObjects: Object.fromEntries(
          bindings.filter((b) => b.type === 'durable_object_namespace').map((b) => [b.name, { className: b.class_name!, useSQLite: true }]),
        ),
      };
    };
    const workers = [
      worker('store', withPythonStoreEntry(release, options)),
      worker('models', withPythonStoreEntry(release, { ...options, models: { service: 'gate', app: 'docs', driver: 'counter' } })),
      worker('settings', withPythonStoreEntry(releaseOf('driver_settings_fixture'), { ...options, className: 'SettingsFixtureStore' })),
      { name: 'gate', modules: true, script: GATE, compatibilityDate: '2025-01-01' },
    ];
    persist = mkdtempSync(join(tmpdir(), 'store-fence-python-'));
    start = () => new Miniflare({ workers, durableObjectsPersist: persist });
    mf = start();
    // The boot is setup: a runtime that cannot start fails here, not in whichever `it` asks first.
    await mf.ready;
  }, TIMEOUT_MS);

  afterAll(async () => {
    await mf?.dispose();
    // Windows may hold a SQLite file a moment longer. The directory is the system's temp.
    try { rmSync(persist, { recursive: true, force: true }); } catch { /* left to the system */ }
  }, TIMEOUT_MS);

  let serial = 0;
  const newObject = () => `tenant/docs/${vendored ? 'vendored' : 'runtime'}-${Date.now()}-${serial++}/GRAPH`;

  async function signedCall(name: string, operation: string, aud: 'caller' | 'platform' = 'caller', actor?: ScopeStoreActor, input?: unknown) {
    const body = JSON.stringify({ operation, objectName: name, ...(input === undefined ? {} : { input }) });
    const issued = await issueScopeStoreEnvelope({
      privateKey: aud === 'platform' ? platform.privateKey : caller.privateKey, aud, script: SCRIPT, name, op: operation, body,
      actor: actor ?? (aud === 'platform' ? 'platform' : 'app'),
    });
    return { body, headers: { 'content-type': 'application/json', 'x-substrat-store-envelope': issued.header, 'x-substrat-store-signature': issued.signature } };
  }
  async function deliver(call: { readonly body: string; readonly headers: Record<string, string> }, worker?: 'models' | 'settings') {
    const init = { method: 'POST', headers: call.headers, body: call.body };
    const response = worker ? await (await mf.getWorker(worker)).fetch('http://store/invoke', init) : await mf.dispatchFetch('http://store/invoke', init);
    const text = await response.text();
    return { status: response.status, text };
  }
  const ask = async (name: string, operation: string, aud: 'caller' | 'platform' = 'caller') => deliver(await signedCall(name, operation, aud));
  const result = (answer: { text: string }) => (JSON.parse(answer.text) as { result: unknown }).result;
  const expectFenced = (answer: { status: number; text: string }) => {
    expect(answer.status, answer.text).toBe(410);
    expect((JSON.parse(answer.text) as { error: { code: string } }).error.code).toBe('store_fenced');
  };

  it('a live object writes; a fence wipes it through the driver, and refuses a caller and a stage from then on', { timeout: TIMEOUT_MS }, async () => {
    const name = newObject();
    expect(result(await ask(name, 'increment'))).toBe(1);
    expect(result(await ask(name, 'increment'))).toBe(2);
    const signedBefore = await signedCall(name, 'increment');
    const fenced = await ask(name, 'substrat.fence', 'platform');
    expect(fenced.status, fenced.text).toBe(200);
    expect(result(fenced)).toEqual({});
    expectFenced(await deliver(signedBefore));
    expectFenced(await ask(name, 'increment'));
    expectFenced(await ask(name, 'substrat.stage-page', 'platform'));
    expectFenced(await ask(name, 'substrat.commit-stage', 'platform'));
    // The mark survived the driver's deleteAll(), and the wipe really ran.
    expect(result(await ask(name, 'substrat.size', 'platform'))).toBe(0);
    expect((await ask(name, 'substrat.fence', 'platform')).status).toBe(200);
    expectFenced(await ask(name, 'increment'));
  });

  it('an alarm reaches the driver of a live object, and not of a fenced one', { timeout: TIMEOUT_MS }, async () => {
    const alarms = async (name: string) => (result(await ask(name, 'substrat.erase', 'platform')) as { alarms: number }).alarms;
    const live = newObject();
    await ask(live, 'substrat.selfcheck', 'platform');
    await expect.poll(() => alarms(live), { timeout: 5000, interval: 100 }).toBe(1);
    const fenced = newObject();
    await ask(fenced, 'substrat.fence', 'platform');
    // Set after the fence, as the wipe's deleteAll() would take one set before it.
    await ask(fenced, 'substrat.selfcheck', 'platform');
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(await alarms(fenced)).toBe(0);
  });

  it('hands the driver the signed actor, and never one the caller sent', { timeout: TIMEOUT_MS }, async () => {
    const person = `person:3q2-7wAAAAA:${'5f'.repeat(32)}` as const;
    const name = newObject();
    const plain = await signedCall(name, 'actor');
    const smuggled = { body: plain.body, headers: { ...plain.headers, 'x-substrat-store-actor': person } };
    expect([
      result(await deliver(await signedCall(name, 'actor', 'caller', 'app'))),
      result(await deliver(await signedCall(name, 'actor', 'caller', person))),
      result(await deliver(smuggled)),
    ]).toEqual(['app', person, 'app']);
  });

  it('lets a driver tie a session to the actor on first use, and refuse another actor on it (K-67)', { timeout: TIMEOUT_MS }, async () => {
    const person = `person:3q2-7wAAAAA:${'5f'.repeat(32)}` as const;
    const other = `person:3q2-7wAAAAA:${'6e'.repeat(32)}` as const;
    const name = newObject();
    const session = async (id: string, actor?: ScopeStoreActor): Promise<unknown> => {
      const answer = await deliver(await signedCall(name, 'session', 'caller', actor, { session: id }));
      const parsed = JSON.parse(answer.text) as { result?: unknown; error?: { code: string } };
      return answer.status === 200 ? parsed.result : `${answer.status} ${parsed.error?.code}`;
    };
    expect([
      await session('k67-person', person),
      await session('k67-person', person),
      await session('k67-person', other),
      await session('k67-person', 'app'),
      await session('k67-app', 'app'),
      await session('k67-app', person),
    ]).toEqual(['bind', 'admit', '403 session.other_actor', '403 session.other_actor', 'bind', '403 session.other_actor']);
    // A platform erasure naming the person's actor drops the session bound to it, and no other (K-67).
    const erased = await deliver(await signedCall(name, 'substrat.erase', 'platform', undefined, { subjectId: 'subject-1', actors: [person] }));
    expect((result(erased) as { erased: number }).erased).toBe(1);
    expect([await session('k67-person', other), await session('k67-app', other)]).toEqual(['bind', '403 session.other_actor']);
  });

  // D-100: the counter takes no settings namespace; the settings fixture is held to the whole contract.
  const platformTo = (worker?: 'settings') => async (name: string, operation: string, input?: unknown) =>
    deliver(await signedCall(name, operation, 'platform', undefined, input), worker);

  it('the counter answers settings_unknown to both settings operations, and a fence refuses the write and not the read (D-100)', { timeout: TIMEOUT_MS }, async () => {
    const platform = platformTo();
    const name = newObject();
    const write = () => platform(name, 'substrat.write-settings', { namespace: 'index', document: '{}', ifRevision: null });
    const read = () => platform(name, 'substrat.read-settings', { namespace: 'index' });
    for (const answer of [await write(), await read()]) expect({ status: answer.status, body: JSON.parse(answer.text) as unknown }).toEqual({ status: 404, body: SETTINGS_UNKNOWN });
    expect((await ask(name, 'substrat.fence', 'platform')).status).toBe(200);
    expectFenced(await write());
    expect(JSON.parse((await read()).text)).toEqual(SETTINGS_UNKNOWN);
  });

  it('the settings fixture judges a write by namespace, stored bytes, ifRevision and content, and carries its documents in the dump (D-100)', { timeout: TIMEOUT_MS }, async () => {
    await expectSettingsContract(platformTo('settings'), newObject());
  });

  it('the settings fixture, fenced, refuses the write and answers the read (D-100)', { timeout: TIMEOUT_MS }, async () => {
    await expectFencedSettings(platformTo('settings'), newObject());
  });

  // D-99: the store worker uploaded with the model gate's binding, and the gate's stand-in.
  type GateSeen = { claim: { tenantId: string; scopeId: string; app: string }; texts: string[]; model: unknown; props: unknown };
  const gateSaw = async () => (await (await mf.getWorker('gate')).fetch('http://gate/')).json() as Promise<GateSeen[]>;
  const scopeOf = (name: string) => name.split('/')[2]!;
  const embedding = async (name: string, operation: string, input?: unknown) =>
    deliver(await signedCall(name, operation, 'caller', undefined, input), 'models');

  it("gives the driver EMBED and never the gate's binding; a call claims the verified name's scope, and the vectors read with to_bytes (D-99)", { timeout: TIMEOUT_MS }, async () => {
    const name = newObject();
    expect(result(await embedding(name, 'given'))).toEqual(['EMBED']);
    const answered = { ok: true, model: 'cloudflare:@cf/baai/bge-m3', dimensions: 2, values: [0.5, 1.5, 2.5, 3.5] };
    expect(result(await embedding(name, 'embed', { texts: ['alpha', 'beta'] }))).toEqual(answered);
    // A Python list handed over as it is, not converted first, arrives as the same texts.
    expect(result(await embedding(name, 'embed', { texts: ['alpha', 'beta'], raw: true }))).toEqual(answered);
    const sent = { claim: { tenantId: 'tenant', scopeId: scopeOf(name), app: 'docs' }, texts: ['alpha', 'beta'], model: null, props: { app: 'docs', driver: 'counter' } };
    // A text that is not a string, and a model that is not a catalog id, are the driver's to fix: refused
    // before anything leaves the object.
    const refused = { ok: false, status: 400, code: 'bad-request', retryAfter: null };
    expect(result(await embedding(name, 'embed-odd'))).toEqual({ bytes: refused, 'dict-model': refused });
    expect((await gateSaw()).filter((s) => s.claim.scopeId === scopeOf(name))).toEqual([sent, sent]);
    // Uploaded without the binding, the driver finds no EMBED.
    expect(result(await ask(newObject(), 'embed'))).toBe('absent');
  });

  // It restarts the runtime the others share, as the last test does: a Python object is not evicted on request.
  it('after a restart an alarm binds EMBED from the stored name, and a stored name the driver rewrote binds nothing (D-99)', { timeout: TIMEOUT_MS }, async () => {
    const kept = newObject();
    const rewritten = newObject();
    const other = newObject();
    expect((await embedding(kept, 'embed')).status).toBe(200);
    // Due once the runtime is down, so each alarm runs on an instance that has served no call; the
    // rewritten object's first, since nothing outside it shows when its alarm has run.
    expect((await embedding(rewritten, 'arm-embed', { name: other, after: 2000 })).status).toBe(200);
    expect((await embedding(kept, 'arm-embed', { after: 4000 })).status).toBe(200);

    await mf.dispose();
    mf = start();

    // Asked only once the gate has the kept object's alarm call, so no call of the test binds a fresh
    // instance first; were one to, `fetchesBefore` would say so.
    await expect
      .poll(async () => (await gateSaw()).filter((s) => s.texts[0] === 'alarm').map((s) => s.claim.scopeId), { timeout: 20_000, interval: 100 })
      .toEqual([scopeOf(kept)]);
    const alarmEmbed = async (name: string) => {
      await expect.poll(async () => result(await embedding(name, 'alarm-embed')), { timeout: 10_000, interval: 100 }).not.toBeNull();
      return result(await embedding(name, 'alarm-embed'));
    };
    expect(await alarmEmbed(rewritten)).toEqual({ answer: { ok: false, status: 503, code: 'not-offered', retryAfter: null }, fetchesBefore: 0 });
    expect(await alarmEmbed(kept)).toEqual({ answer: { ok: true, model: 'cloudflare:@cf/baai/bge-m3', dimensions: 2, values: [0.5, 1.5] }, fetchesBefore: 0 });
    expect((await gateSaw()).filter((s) => [scopeOf(rewritten), scopeOf(other)].includes(s.claim.scopeId))).toEqual([]);
  });

  // Last in this block: it restarts the runtime the others share.
  it('after a restart the mark is what refuses, on a written object and on one never written', { timeout: TIMEOUT_MS }, async () => {
    const written = newObject();
    expect((await ask(written, 'increment')).status).toBe(200);
    expect((await ask(written, 'substrat.fence', 'platform')).status).toBe(200);
    const neverWritten = newObject();
    expect((await ask(neverWritten, 'substrat.fence', 'platform')).status).toBe(200);
    const live = newObject();
    expect(result(await ask(live, 'increment'))).toBe(1);

    await mf.dispose();
    mf = start();

    expectFenced(await ask(written, 'increment'));
    expectFenced(await ask(written, 'substrat.stage-page', 'platform'));
    expectFenced(await ask(neverWritten, 'increment'));
    expect(result(await ask(live, 'increment'))).toBe(2);
  });
});
