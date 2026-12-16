import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  STORE_CALLER_KEYS_VAR,
  STORE_CLASS_PLACEHOLDER,
  STORE_ENTRY_PYTHON_SOURCE,
  STORE_ENTRY_PYTHON_VERIFIER_SOURCE,
  STORE_DRIVER_PLACEHOLDER,
  STORE_FENCE_KEY,
  STORE_MODELS_BINDING,
  STORE_NAME_KEY,
  STORE_OBJECT_BINDING,
  STORE_OBJECT_CLASS,
  STORE_PLATFORM_KEYS_VAR,
  STORE_RESERVED_BINDING_PREFIX,
  STORE_SCRIPT_VAR,
  STORE_VERIFIER_MODULE,
} from '../src/store-entry.generated.js';
import { generateScopeStoreKeyPair, STORE_FENCE_OPERATION } from '@substrat-run/contracts/scope-store-envelope';
import { STORE_PYTHON_DATA_CONTENT_TYPE, withPythonStoreEntry } from '../src/store-entry.js';

/**
 * The Python entry and its verifier, as the upload ships them (#2290). The entry running under
 * workerd is packages/store-entry-python/probe.mjs, which its own workflow runs; this suite holds
 * the shipped bytes to the names the TypeScript side uses, and runs the shipped verifier.
 */
const vector = JSON.parse(
  readFileSync(new URL('../../contracts/test/vectors/scope-store-envelope.json', import.meta.url), 'utf8'),
) as Record<string, string>;

type Verdict = { ok: true; envelope: { name: string } } | { ok: false; status: number; message: string };
const verifier = (await import(
  `data:text/javascript;base64,${Buffer.from(STORE_ENTRY_PYTHON_VERIFIER_SOURCE).toString('base64')}`
)) as {
  storeCallVerdict(headers: Headers, body: string, env: Record<string, unknown>): Promise<Verdict>;
  spendStoreNonce(storage: { kv: MapKv }, envelope: { iat: number; nonce: string }, nowSeconds: number): boolean;
};

/** The synchronous KV slice of an object's storage, over a sorted Map: what `spendStoreNonce` uses. */
class MapKv {
  readonly map = new Map<string, unknown>();
  get = (key: string) => this.map.get(key);
  put = (key: string, value: unknown) => void this.map.set(key, value);
  delete = (key: string) => this.map.delete(key);
  *list({ prefix = '', end, limit = Infinity }: { prefix?: string; end?: string; limit?: number }): Iterable<[string, unknown]> {
    let n = 0;
    for (const key of [...this.map.keys()].sort()) {
      if (!key.startsWith(prefix) || (end !== undefined && key >= end) || n++ >= limit) continue;
      yield [key, this.map.get(key)];
    }
  }
}

describe('the Python entry, as shipped', () => {
  it('names what store-entry/names.ts names', () => {
    expect(STORE_ENTRY_PYTHON_SOURCE).toContain(`VERIFIER_MODULE = "./${STORE_VERIFIER_MODULE}"`);
    expect(STORE_ENTRY_PYTHON_SOURCE).toContain(`OBJECT_BINDING = "${STORE_OBJECT_BINDING}"`);
    expect(STORE_ENTRY_PYTHON_SOURCE).toContain(`RESERVED_BINDING_PREFIX = "${STORE_RESERVED_BINDING_PREFIX}"`);
    expect(STORE_ENTRY_PYTHON_SOURCE).toContain(`class ${STORE_OBJECT_CLASS}(DurableObject):`);
    expect(STORE_ENTRY_PYTHON_SOURCE).toContain(`from ${STORE_DRIVER_PLACEHOLDER} import ${STORE_CLASS_PLACEHOLDER} as StoreDriver`);
  });

  it('runs the fence the JavaScript entry runs, from the verifier module, around every driver call (D-71)', () => {
    expect(STORE_ENTRY_PYTHON_SOURCE).toContain(`FENCE_OPERATION = "${STORE_FENCE_OPERATION}"`);
    // Running under both SDK shapes: apps/vertical-egress/test/store-entry-python.workerd.test.ts.
    expect(STORE_ENTRY_PYTHON_SOURCE).toContain('.storeObjectFence(_raw_storage(self.ctx))');
    expect(STORE_ENTRY_PYTHON_SOURCE).toContain('.storeFenceWipeBody(call.body)');
    // Every driver call in `fetch`, and the alarm, sits inside a try whose finally settles the fence.
    const object = STORE_ENTRY_PYTHON_SOURCE.slice(STORE_ENTRY_PYTHON_SOURCE.indexOf('    async def fetch(self, request):'), STORE_ENTRY_PYTHON_SOURCE.indexOf('class Default('));
    expect(object.match(/await self\._driver_object\(\)\.fetch/g)).toHaveLength(2);
    expect(object.match(/await fence\.reassert\(\)/g)).toHaveLength(1);
    expect(object.match(/await fence\.leave\(\)/g)).toHaveLength(2);
    expect(object).toContain('await fence.admitAlarm()');
  });

  it("builds every driver request from the verifier's headers for the envelope, never the caller's (K-67)", () => {
    expect(STORE_ENTRY_PYTHON_SOURCE).toContain('.storeDriverHeaders(envelope)');
    const object = STORE_ENTRY_PYTHON_SOURCE.slice(STORE_ENTRY_PYTHON_SOURCE.indexOf('    async def fetch(self, request):'), STORE_ENTRY_PYTHON_SOURCE.indexOf('class Default('));
    expect(object.match(/_driver_request\(request\.url, [a-z.]+, call\.envelope\)/g)).toHaveLength(2);
  });

  it('binds the capabilities to the verified name before each driver call, and from storage on an alarm (D-99)', () => {
    expect(STORE_ENTRY_PYTHON_SOURCE).toContain('.storeCapabilities(_raw_env(self.env), _raw_ctx(self.ctx))');
    expect(STORE_ENTRY_PYTHON_SOURCE).toContain('StoreDriver(self.ctx, _driver_env(self.env, self._capabilities_of()))');
    const object = STORE_ENTRY_PYTHON_SOURCE.slice(STORE_ENTRY_PYTHON_SOURCE.indexOf('    async def fetch(self, request):'), STORE_ENTRY_PYTHON_SOURCE.indexOf('class Default('));
    // Each driver call is the line after its bind, inside the fence.
    expect(object.match(/capabilities\.bind\(call\.envelope\.name\)\n\s+return await self\._driver_object\(\)\.fetch/g)).toHaveLength(2);
    expect(object).toMatch(/self\._capabilities_of\(\)\.bindStored\(\)\n\s+driver = self\._driver_object\(\)/);
  });

  it('carries no switch that addresses an object other than the signed one', () => {
    expect(STORE_ENTRY_PYTHON_SOURCE).not.toMatch(/ALLOW_ADDRESS|parse_qs|urlparse/);
  });

  it('keeps the body in JavaScript: one bounded read in the verifier, no text() and no Python copy of it (#2811)', () => {
    expect(STORE_ENTRY_PYTHON_SOURCE).toContain('verifier.verifiedStoreCall(request.js_object');
    expect(STORE_ENTRY_PYTHON_SOURCE).not.toMatch(/\.text\(\)|\.to_py\(|\.to_bytes\(|bytes\(|str\(call\.body|\.arrayBuffer\(/);
    expect(STORE_ENTRY_PYTHON_SOURCE).not.toContain('\r');
  });

  it('unwraps env and ctx only through one helper that tolerates no wrapper: an upload ships no SDK, so a deployed ctx has no _ctx', () => {
    expect(STORE_ENTRY_PYTHON_SOURCE).toContain('return getattr(value, attribute, value)');
    expect(STORE_ENTRY_PYTHON_SOURCE).toContain('_unwrapped(env, "_env")');
    expect(STORE_ENTRY_PYTHON_SOURCE).toContain('_unwrapped(ctx, "_ctx")');
    // No other spelling reaches a wrapper's private attribute: not `x._ctx`, nor a getattr of one.
    expect(STORE_ENTRY_PYTHON_SOURCE).not.toMatch(/\._(ctx|env)\b/);
    expect(STORE_ENTRY_PYTHON_SOURCE).not.toMatch(/getattr\([^)]*["']_(ctx|env)["']/);
  });

  it('parses no envelope of its own', () => {
    expect(STORE_ENTRY_PYTHON_SOURCE).not.toMatch(/split\("\\n"\)|b64decode|hashlib|importKey/);
  });

  it('uploads vendored python_modules as Data and does not ship the workers runtime SDK', async () => {
    expect(STORE_ENTRY_PYTHON_SOURCE).toContain('from workers import');
    const platform = await generateScopeStoreKeyPair();
    const script = withPythonStoreEntry(
      {
        entry: 'driver_counter/store.py',
        modules: [
          { name: 'driver_counter/store.py', content: new TextEncoder().encode('class CounterStore: pass\n') },
          { name: 'python_modules/vendor_probe/__init__.py', content: new TextEncoder().encode('def label():\n    return "vendor-probe"\n') },
          { name: 'python_modules/vendor_probe/payload.txt', content: new TextEncoder().encode('payload-ok\n') },
        ],
      },
      { className: 'CounterStore', script: vector.script!, callerPublicKeys: [vector.publicKey!], platformPublicKeys: [platform.publicKey] },
    );
    const types = Object.fromEntries(script.modules.map((module) => [module.name, module.contentType]));
    expect(types['driver_counter/store.py']).toBe('text/x-python');
    expect(types['python_modules/vendor_probe/__init__.py']).toBe(STORE_PYTHON_DATA_CONTENT_TYPE);
    expect(types['python_modules/vendor_probe/payload.txt']).toBe(STORE_PYTHON_DATA_CONTENT_TYPE);
    expect(script.modules.some((module) => /(^|\/)(workers|js|pyodide)(\/|\.py$)/.test(module.name))).toBe(false);
  });
});

describe('the fence the Python entry imports, as shipped (D-71)', () => {
  const shipped = verifier as unknown as {
    storeObjectFence(storage: { get(key: string): Promise<unknown>; put(key: string, value: unknown): Promise<void> }): {
      admit(envelope: { aud: string; op: string }): Promise<{ ok: boolean; status?: number }>;
      close(): Promise<{ ok: boolean }>;
      leave(): Promise<void>;
    };
    storeFenceWipeBody(body: ArrayBuffer): ArrayBuffer;
  };

  it('marks the object under the name the entry shares, and refuses a caller from then on', async () => {
    const stored = new Map<string, unknown>();
    const fence = shipped.storeObjectFence({ get: async (key) => stored.get(key), put: async (key, value) => void stored.set(key, value) });
    expect(await fence.admit({ aud: 'caller', op: 'read' })).toEqual({ ok: true });
    await fence.leave();
    expect(await fence.close()).toEqual({ ok: true });
    expect([...stored.keys()]).toEqual([STORE_FENCE_KEY]);
    expect(await fence.admit({ aud: 'caller', op: 'read' })).toMatchObject({ ok: false, status: 410 });
  });

  it('hands the driver the fence as the wipe it answers', () => {
    const body = new TextEncoder().encode(JSON.stringify({ operation: 'substrat.fence', objectName: 'n' })).buffer;
    expect(JSON.parse(new TextDecoder().decode(shipped.storeFenceWipeBody(body)))).toEqual({ operation: 'substrat.wipe', objectName: 'n' });
  });
});

describe('the verifier the Python entry imports', async () => {
  afterEach(() => vi.useRealTimers());
  const platform = await generateScopeStoreKeyPair();
  const env = { [STORE_SCRIPT_VAR]: vector.script, [STORE_CALLER_KEYS_VAR]: vector.publicKey, [STORE_PLATFORM_KEYS_VAR]: platform.publicKey };
  const headers = (signature = vector.signature!) =>
    new Headers({ 'x-substrat-store-envelope': vector.header!, 'x-substrat-store-signature': signature });

  it('is one module that imports nothing', () => {
    expect(STORE_ENTRY_PYTHON_VERIFIER_SOURCE).not.toMatch(/\bimport\b[^\n]*\bfrom\b/);
    expect(STORE_ENTRY_PYTHON_VERIFIER_SOURCE).toMatch(/export \{[^}]*storeCallVerdict/);
  });

  it('admits the shared vector at its iat, and refuses it a window later, or with another signature', async () => {
    const iat = Number(vector.canonical!.split('\n')[8]);
    vi.useFakeTimers({ now: iat * 1000, toFake: ['Date'] });
    const admitted = await verifier.storeCallVerdict(headers(), vector.body!, env);
    expect(admitted).toMatchObject({ ok: true, envelope: { name: 'tenant/vertical/scope/graph' } });
    expect(await verifier.storeCallVerdict(headers(vector.staleSignature), vector.body!, env)).toEqual({
      ok: false,
      status: 401,
      message: 'unauthorized: signature',
    });
    vi.setSystemTime((iat + Number(vector.windowSeconds) + 1) * 1000);
    expect(await verifier.storeCallVerdict(headers(), vector.body!, env)).toEqual({ ok: false, status: 401, message: 'unauthorized: stale' });
  });

  it('spends a nonce once, keeps it while its envelope is fresh, and forgets it after (K-59)', () => {
    const kv = new MapKv();
    const spend = (iat: number, now: number) => verifier.spendStoreNonce({ kv }, { iat, nonce: 'AAAAAAAAAAAAAAAAAAAAAA' }, now);
    const window = Number(vector.windowSeconds);
    expect(spend(1000, 1000)).toBe(true);
    expect(spend(1000, 1000 + window)).toBe(false);
    expect(kv.map.size).toBe(1);
    // A second later the envelope is stale here, so it is refused, and its key is forgotten.
    expect(spend(1000, 1000 + window + 1)).toBe(false);
    expect(kv.map.size).toBe(0);
  });

  it('answers 503 to a store this upload did not configure, one key for both audiences included', async () => {
    const unconfigured = { ok: false, status: 503, message: 'this store script is not configured' };
    expect(await verifier.storeCallVerdict(headers(), vector.body!, { ...env, [STORE_SCRIPT_VAR]: '' })).toEqual(unconfigured);
    expect(await verifier.storeCallVerdict(headers(), vector.body!, { ...env, [STORE_PLATFORM_KEYS_VAR]: vector.publicKey })).toEqual(unconfigured);
  });
});

describe('the capabilities the Python entry imports, as shipped (D-99)', () => {
  type Answer = { ok: boolean; status?: number; code?: string; detail?: string };
  const shipped = verifier as unknown as {
    storeCapabilities(
      env: Record<string, unknown>,
      ctx: { id: { equals(other: unknown): boolean }; storage: { kv: MapKv } },
    ): { driverEnv: { EMBED?: { embed(texts: unknown, model?: unknown): Promise<Answer> } }; bind(name: string): boolean; bindStored(): boolean };
  };
  const NAME = '01JTESTATTACHTENANT000000A/acme/crm/01J00000000000000000000S01/GRAPH';
  const world = (gate?: { embed(claim: unknown, request: unknown): Promise<Answer> }, own = NAME) => {
    const kv = new MapKv();
    const env = { [STORE_OBJECT_BINDING]: { idFromName: (name: string) => `id:${name}` }, ...(gate ? { [STORE_MODELS_BINDING]: gate } : {}) };
    return { kv, capabilities: shipped.storeCapabilities(env, { id: { equals: (other) => other === `id:${own}` }, storage: { kv } }) };
  };
  /** A gate that counts its calls and answers each. */
  const counting = () => {
    const sent: unknown[] = [];
    return { sent, gate: { embed: async (_claim: unknown, request: unknown) => (sent.push(request), { ok: true }) } };
  };

  it('without the binding, hands the driver nothing and keeps no name', () => {
    const { kv, capabilities } = world();
    expect(capabilities.driverEnv).toEqual({});
    capabilities.bind(NAME);
    expect(kv.map.size).toBe(0);
  });

  it("claims the scope of the name it was bound to, an app's owner segment included, and copies the texts it is handed", async () => {
    const sent: unknown[] = [];
    const { kv, capabilities } = world({ embed: async (claim, request) => (sent.push(claim, request), { ok: true }) });
    expect(capabilities.bind(NAME)).toBe(true);
    expect(kv.map.get(STORE_NAME_KEY)).toBe(NAME);
    // A Python list arrives as an iterable proxy, not an Array.
    await capabilities.driverEnv.EMBED!.embed(new Set(['alpha', 'beta']));
    expect(sent).toEqual([
      { tenantId: '01JTESTATTACHTENANT000000A', scopeId: '01J00000000000000000000S01', app: 'acme/crm' },
      { texts: ['alpha', 'beta'], model: null },
    ]);
  });

  it('answers a gate it cannot reach as unavailable, never by throwing', async () => {
    const { capabilities } = world({ embed: () => Promise.reject(new Error('the exit is down')) });
    capabilities.bind(NAME);
    expect(await capabilities.driverEnv.EMBED!.embed(['alpha'])).toMatchObject({ ok: false, status: 503, code: 'unavailable' });
  });

  it("refuses a call outside the request's limits as the driver's, before it copies or sends anything, and never throws", async () => {
    const { sent, gate } = counting();
    const { capabilities } = world(gate);
    capabilities.bind(NAME);
    const embed = capabilities.driverEnv.EMBED!.embed;
    let read = 0;
    const endless = { *[Symbol.iterator]() { for (;;) yield (read++, 'alpha'); } };
    const refused: [string, unknown, unknown?][] = [
      ['a string, not a list', 'alpha'],
      ['no texts', []],
      ['101 texts', Array.from({ length: 101 }, () => 'alpha')],
      ['an endless iterable', endless],
      ['a list that claims 2^32 texts', { length: 2 ** 32 }],
      ['a list whose iterator throws, as a destroyed proxy does', { [Symbol.iterator]() { throw new Error('destroyed'); } }],
      ['a text that is not a string', [new Uint8Array([1])]],
      ['an empty text', ['']],
      ['a text over 32 KiB of UTF-8', ['é'.repeat(16 * 1024 + 1)]],
      ['a model that is not a string', ['alpha'], { id: 'cloudflare:@cf/baai/bge-m3' }],
      ['a model that is not a catalog id', ['alpha'], 'bge-m3'],
      ['a model id over 200 characters', ['alpha'], `cloudflare:${'m'.repeat(200)}`],
    ];
    for (const [what, texts, model] of refused) {
      expect(await embed(texts, model), what).toMatchObject({ ok: false, status: 400, code: 'bad-request', detail: expect.any(String) });
    }
    expect(read).toBe(101);
    expect(sent).toEqual([]);
    await embed(Array.from({ length: 100 }, () => 'é'.repeat(16 * 1024)), 'cloudflare:@cf/baai/bge-m3');
    expect(sent).toHaveLength(1);
  });

  it('answers a call the runtime cannot send as bad-request, not as a gate to try again', async () => {
    const { capabilities } = world({ embed: () => Promise.reject(Object.assign(new Error('could not be cloned'), { name: 'DataCloneError' })) });
    capabilities.bind(NAME);
    expect(await capabilities.driverEnv.EMBED!.embed(['alpha'])).toMatchObject({ ok: false, status: 400, code: 'bad-request' });
  });

  it('answers every refusal as a fresh object, so one object annotating its answer changes no other', async () => {
    const first = world(counting().gate).capabilities;
    const second = world(counting().gate).capabilities;
    const answer = await first.driverEnv.EMBED!.embed(['alpha']);
    expect(answer).toMatchObject({ ok: false, status: 503, code: 'not-offered' });
    Object.assign(answer, { ok: true, detail: 'annotated' });
    expect(await second.driverEnv.EMBED!.embed(['alpha'])).toMatchObject({ ok: false, status: 503, code: 'not-offered' });
    expect(await first.driverEnv.EMBED!.embed(['alpha'])).toMatchObject({ ok: false, code: 'not-offered' });
  });

  it('writes the name back on the next call after a wipe cleared it, so an alarm after an eviction still binds', () => {
    const { kv, capabilities } = world(counting().gate);
    capabilities.bind(NAME);
    kv.map.clear();
    expect(capabilities.bind(NAME)).toBe(true);
    expect(kv.map.get(STORE_NAME_KEY)).toBe(NAME);
    const evicted = world(counting().gate);
    evicted.kv.map.set(STORE_NAME_KEY, NAME);
    expect(evicted.capabilities.bindStored()).toBe(true);
  });

  it('binds nothing to a name that makes no claim, even one the object owns, and keeps no name', async () => {
    for (const own of ['01JTESTATTACHTENANT000000A/docs/GRAPH', '/docs/01J00000000000000000000S01/GRAPH', '01JTESTATTACHTENANT000000A//01J00000000000000000000S01/GRAPH']) {
      const { sent, gate } = counting();
      const { kv, capabilities } = world(gate, own);
      expect(capabilities.bind(own), own).toBe(false);
      expect(kv.map.size, own).toBe(0);
      kv.map.set(STORE_NAME_KEY, own);
      expect(capabilities.bindStored(), own).toBe(false);
      expect(await capabilities.driverEnv.EMBED!.embed(['alpha']), own).toMatchObject({ code: 'not-offered' });
      expect(sent).toEqual([]);
    }
  });
});
