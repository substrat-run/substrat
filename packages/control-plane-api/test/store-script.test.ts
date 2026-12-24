import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { STORE_DRIVER_PLATFORM_REPOSITORY, storeDriverReleaseDigest, type StoreDriverRegistration } from '@substrat-run/contracts';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import type { StoreDriverApprovalRecord } from '@substrat-run/kernel';
import { createScopeStoreEnsurer, createStoreCanaryEnsurer, STORE_BUILD_VAR, STORE_RELEASE_VAR, type StoreDriverApprovals } from '../src/store-script.js';
import {
  STORE_DRIVER_CODE_MODULE,
  STORE_ISOLATION_BINDING,
  STORE_LOADER_BINDING,
  STORE_SUPERVISOR_MODULE,
  STORE_ENTRY_PYTHON_MODULE,
  STORE_ENTRY_PYTHON_VERIFIER_SOURCE,
  STORE_OBJECT_CLASS,
  STORE_PYTHON_COMPATIBILITY_DATE,
  STORE_VERIFIER_MODULE,
} from '../src/store-entry.generated.js';

/**
 * The store script upload (#2210, D-63), against a Cloudflare that keeps what was PUT and
 * answers its settings. What the upload builds is `withPythonStoreEntry` (store-entry.test.ts);
 * this holds what it sends, when, and what it refuses.
 */
afterEach(() => vi.unstubAllGlobals());

/**
 * A refusal as a plain `{ status, message }`, matched with `expect.stringMatching`. A bare RegExp as a
 * `toMatchObject` value asserts nothing: subset equality reads it as an object with no keys, so
 * `{ message: /x/ }` matches any message. A promise that resolves fails here.
 */
async function refusal(p: Promise<unknown>): Promise<{ status?: number; message: string }> {
  return p.then(
    () => {
      throw new Error('expected a refusal, and the call resolved');
    },
    (e: Error & { status?: number }) => ({ status: e.status, message: e.message }),
  );
}


const bytes = (text: string) => new TextEncoder().encode(text);
const artifact = (source: string) => ({
  entry: 'driver_counter/store.py',
  sourceCommit: 'f'.repeat(40),
  modules: [
    { name: 'driver_counter/store.py', content: bytes(source) },
    // Not UTF-8: a module goes up as the bytes it is.
    { name: 'driver_counter/blob.py', content: new Uint8Array([0x23, 0xff, 0xfe, 0x0a]) },
    // The canary's fixture (#2814): judged before a canary upload, and never uploaded itself.
    { name: 'driver_counter/substrat_canary.json', content: bytes('{"tables":[{"name":"n","ddl":"CREATE TABLE n (id)","columns":["id"],"rows":[[1]]}]}') },
  ],
});
const v1 = artifact('class Store:\n    pass\n');
const v2 = artifact('class Store:\n    version = 2\n');

const GRAPH: StoreDriverRegistration = { driver: 'graph', isolationBasis: { kind: 'writtenInRepo' }, dumpPageMaxBytes: 900_000 };

/** One approved release, as the facts its approval fixed: live unless `revoked`. */
type Approved = { sha256: string; schema: number; className?: string; revoked?: true; repository?: string };

/** A driver's approvals as a request reads them (D-65): one row per approved release. */
function approvalsOf(approved: readonly Approved[]): StoreDriverApprovals {
  return {
    registration: GRAPH,
    records: approved.map((a, i): StoreDriverApprovalRecord => ({
      approvalId: `approval-${i}`,
      driver: 'graph',
      sha256: a.sha256,
      sourceCommit: 'f'.repeat(40),
      approvedBy: 'staff',
      approvedAt: '2026-10-01T00:00:00.000Z',
      reason: 'reviewed',
      sourceReferences: [{ repository: a.repository ?? STORE_DRIVER_PLATFORM_REPOSITORY, commit: 'f'.repeat(40) }],
      isolationReview: {},
      schema: a.schema,
      className: a.className ?? 'Store',
      operations: ['read'],
      revokedBy: a.revoked ? 'staff' : null,
      revokedAt: a.revoked ? '2026-10-02T00:00:00.000Z' : null,
      revokedReason: a.revoked ? 'withdrawn' : null,
      revokedEmergency: a.revoked ? false : null,
    })),
  };
}

let pins: Approved[];
let caller: string;
let platform: string;
beforeAll(async () => {
  pins = [
    { sha256: await storeDriverReleaseDigest(v1), schema: 0 },
    { sha256: await storeDriverReleaseDigest(v2), schema: 0 },
  ];
  caller = (await generateScopeStoreKeyPair()).publicKey;
  platform = (await generateScopeStoreKeyPair()).publicKey;
});

type Put = { script: string; meta: Record<string, any>; parts: Map<string, { type: string; bytes: Uint8Array }> };

/** A dispatch namespace: scripts by name, their bindings readable back through settings. */
function cloudflare(options: { settingsStatus?: number; putStatus?: number } = {}) {
  const scripts = new Map<string, { name: string; text?: string }[]>();
  const puts: Put[] = [];
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: { method?: string; body?: FormData }) => {
      const script = decodeURIComponent(url.split('/scripts/')[1]!.split('/')[0]!);
      if (url.endsWith('/settings')) {
        calls.push(`GET ${script}`);
        if (options.settingsStatus) return new Response('{}', { status: options.settingsStatus });
        const bindings = scripts.get(script);
        return bindings ? Response.json({ result: { bindings } }) : new Response('{}', { status: 404 });
      }
      calls.push(`PUT ${script}`);
      const form = init!.body!;
      const parts = new Map<string, { type: string; bytes: Uint8Array }>();
      for (const [name, value] of form.entries()) {
        if (name === 'metadata' || typeof value === 'string') continue;
        parts.set(name, { type: value.type, bytes: new Uint8Array(await value.arrayBuffer()) });
      }
      const meta = JSON.parse(await (form.get('metadata') as File).text());
      puts.push({ script, meta, parts });
      if (options.putStatus) return new Response('{}', { status: options.putStatus });
      scripts.set(script, meta.bindings);
      return new Response('{}', { status: 200 });
    }),
  );
  return { scripts, puts, calls };
}

const keys = () => ({ accountId: 'acct', namespace: 'ns', apiToken: 'tok', callerPublicKeys: [caller], platformPublicKeys: [platform], drivers: [GRAPH] });

function ensurer(input: {
  rolledOut?: ReturnType<typeof artifact> | undefined;
  stored?: ReturnType<typeof artifact>[];
  callerKeys?: string[];
  approved?: Approved[];
  asked?: { sha256?: string }[];
  loadedIsolates?: boolean;
}) {
  return createScopeStoreEnsurer({
    ...keys(),
    ...(input.loadedIsolates ? { loadedIsolates: true } : {}),
    callerPublicKeys: input.callerKeys ?? [caller],
    approvals: approvalsOf(input.approved ?? pins),
    loadRelease: async ({ sha256 }) => {
      input.asked?.push({ ...(sha256 ? { sha256 } : {}) });
      if (sha256 === undefined) return 'rolledOut' in input ? input.rolledOut : v1;
      for (const candidate of input.stored ?? [v1, v2]) {
        if ((await storeDriverReleaseDigest(candidate)) === sha256) return candidate;
      }
      return undefined;
    },
  });
}

const need = { vertical: 'acme/crm', stores: [{ binding: 'GRAPH', driver: 'graph' as const }] };
const SCRIPT = 'substrat-store-graph-acme_crm';
const text = (put: Put, name: string) => (put.meta.bindings as { name: string; text?: string }[]).find((b) => b.name === name)?.text;

describe('a store script is put in place before the vertical (#2210, D-63)', () => {
  it('the first upload is the Python entry, its verifier and the release, byte for byte', async () => {
    const cf = cloudflare();
    const asked: { sha256?: string }[] = [];
    await ensurer({ asked })(need);
    expect(asked).toEqual([{}]);
    expect(cf.puts).toHaveLength(1);
    const [put] = cf.puts as [Put];
    expect(put.script).toBe(SCRIPT);
    expect(put.meta).toMatchObject({
      main_module: STORE_ENTRY_PYTHON_MODULE,
      compatibility_date: STORE_PYTHON_COMPATIBILITY_DATE,
      compatibility_flags: ['python_workers', 'disallow_importable_env', 'disable_ctx_exports'],
      migrations: { new_tag: 'v1', new_sqlite_classes: [STORE_OBJECT_CLASS] },
    });
    expect((put.meta.bindings as { name: string }[]).map((b) => b.name)).toEqual([
      'SUBSTRAT_STORE',
      'SUBSTRAT_STORE_SCRIPT',
      'SUBSTRAT_STORE_CALLER_KEYS',
      'SUBSTRAT_STORE_PLATFORM_KEYS',
      STORE_RELEASE_VAR,
      STORE_BUILD_VAR,
    ]);
    expect(text(put, 'SUBSTRAT_STORE_SCRIPT')).toBe(SCRIPT);
    expect(text(put, STORE_RELEASE_VAR)).toBe(pins[0]!.sha256);
    expect([...put.parts.keys()]).toEqual([STORE_ENTRY_PYTHON_MODULE, STORE_VERIFIER_MODULE, 'driver_counter/store.py', 'driver_counter/blob.py']);
    const entry = new TextDecoder().decode(put.parts.get(STORE_ENTRY_PYTHON_MODULE)!.bytes);
    expect(entry).toContain('from driver_counter.store import Store as StoreDriver');
    const verifier = put.parts.get(STORE_VERIFIER_MODULE)!;
    expect(verifier.type).toBe('application/javascript+module');
    expect(new TextDecoder().decode(verifier.bytes)).toBe(STORE_ENTRY_PYTHON_VERIFIER_SOURCE);
    expect(put.parts.get('driver_counter/blob.py')).toEqual({ type: 'text/x-python', bytes: v1.modules[1]!.content });
  });

  it('builds the entry on the class the release\'s approval names (D-65)', async () => {
    const cf = cloudflare();
    await ensurer({ approved: [{ ...pins[0]!, className: 'GraphStore' }] })(need);
    const entry = new TextDecoder().decode(cf.puts[0]!.parts.get(STORE_ENTRY_PYTHON_MODULE)!.bytes);
    expect(entry).toContain('from driver_counter.store import GraphStore as StoreDriver');
  });

  it('a script built from the same inputs is left alone, and a push never moves its release', async () => {
    const cf = cloudflare();
    await ensurer({})(need);
    const asked: { sha256?: string }[] = [];
    // The publish flow has since rolled v2 out. A push still finds the script at v1 and keeps it.
    await ensurer({ rolledOut: v2, asked })(need);
    expect(asked).toEqual([{ sha256: pins[0]!.sha256 }]);
    expect(cf.calls).toEqual([`GET ${SCRIPT}`, `PUT ${SCRIPT}`, `GET ${SCRIPT}`]);
  });

  it('refuses (422) a push over a script whose release was revoked, even with nothing to upload', async () => {
    const cf = cloudflare();
    await ensurer({})(need);
    // The same script, built the same way: without the approval check this push is a no-op.
    expect(await refusal(ensurer({ approved: [{ ...pins[0]!, revoked: true }, pins[1]!] })(need))).toMatchObject({
      status: 422,
      message: expect.stringMatching(/no live approval/),
    });
    expect(cf.puts).toHaveLength(1);
  });

  it('does not count an approval naming another repository under a written-in-repo basis', async () => {
    const cf = cloudflare();
    const approved = [{ ...pins[0]!, repository: 'https://github.com/other-org/graph' }];
    expect(await refusal(ensurer({ approved })(need))).toMatchObject({ status: 422, message: expect.stringMatching(/no live approval/) });
    expect(cf.puts).toEqual([]);
  });

  it('a rotated key list rebuilds the script at the release it runs, with no second migration', async () => {
    const cf = cloudflare();
    await ensurer({})(need);
    const next = (await generateScopeStoreKeyPair()).publicKey;
    await ensurer({ rolledOut: v2, callerKeys: [caller, next] })(need);
    expect(cf.puts).toHaveLength(2);
    const [first, second] = cf.puts as [Put, Put];
    expect(text(second, STORE_RELEASE_VAR)).toBe(pins[0]!.sha256);
    expect(text(second, 'SUBSTRAT_STORE_CALLER_KEYS')).toBe(`${caller},${next}`);
    expect(text(second, STORE_BUILD_VAR)).not.toBe(text(first, STORE_BUILD_VAR));
    expect(second.meta.migrations).toBeUndefined();
  });

  it('a script built from anything else (an older entry, say) is rebuilt at its release', async () => {
    const cf = cloudflare();
    await ensurer({})(need);
    const bindings = cf.scripts.get(SCRIPT)!;
    cf.scripts.set(SCRIPT, bindings.map((b) => (b.name === STORE_BUILD_VAR ? { ...b, text: 'an older build' } : b)));
    await ensurer({ rolledOut: v2 })(need);
    expect(cf.puts).toHaveLength(2);
    expect(text(cf.puts[1]!, STORE_RELEASE_VAR)).toBe(pins[0]!.sha256);
  });

  it('refuses (422) a release whose bytes have no approval, before anything is sent', async () => {
    const cf = cloudflare();
    expect(await refusal(ensurer({ approved: [pins[1]!] })(need))).toMatchObject({ status: 422, message: expect.stringMatching(/no live approval/) });
    // One byte more than the approved release is another release.
    const tampered = { ...v1, modules: [{ ...v1.modules[0]!, content: bytes('class Store:\n    pass\n ') }, v1.modules[1]!] };
    expect(await refusal(ensurer({ rolledOut: tampered })(need))).toMatchObject({ status: 422, message: expect.stringMatching(/no live approval/) });
    expect(cf.puts).toEqual([]);
  });

  it('refuses (422) a recorded release that loads as other bytes', async () => {
    const cf = cloudflare();
    await ensurer({})(need);
    cf.scripts.set(SCRIPT, cf.scripts.get(SCRIPT)!.map((b) => (b.name === STORE_BUILD_VAR ? { ...b, text: 'stale' } : b)));
    const swapped = createScopeStoreEnsurer({ ...keys(), approvals: approvalsOf(pins), loadRelease: async () => v2 });
    expect(await refusal(swapped(need))).toMatchObject({ status: 422, message: expect.stringMatching(/loaded as other bytes/) });
    expect(cf.puts).toHaveLength(1);
  });

  it('refuses (422) the approved modules under another entry: the entry is part of the digest', async () => {
    const cf = cloudflare();
    // The same bytes, with the entry importing another of them: not the release that was approved.
    const moved = { ...v1, entry: 'driver_counter/blob.py' };
    expect(await refusal(ensurer({ rolledOut: moved })(need))).toMatchObject({ status: 422, message: expect.stringMatching(/no live approval/) });
    // And a script that runs v1 is not rebuilt onto the other entry under v1's sha256, even by a
    // loader that hands back v1's bytes with it.
    await ensurer({})(need);
    cf.puts.length = 0;
    cf.scripts.set(SCRIPT, cf.scripts.get(SCRIPT)!.map((b) => (b.name === STORE_BUILD_VAR ? { ...b, text: 'stale' } : b)));
    const entryMoved = createScopeStoreEnsurer({ ...keys(), approvals: approvalsOf(pins), loadRelease: async () => moved });
    expect(await refusal(entryMoved(need))).toMatchObject({ status: 422, message: expect.stringMatching(/loaded as other bytes/) });
    expect(cf.puts).toEqual([]);
  });

  it('sends the bytes it hashed, whatever the loader does with its own afterwards', async () => {
    const cf = cloudflare();
    const held = artifact('class Store:\n    pass\n');
    const original = new Uint8Array(held.modules[0]!.content);
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    // The loader rewrites the array it handed over as soon as the hash starts.
    vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm, data) => {
      held.modules[0]!.content.fill(0x21);
      return digest(algorithm, data);
    });
    try {
      await ensurer({ rolledOut: held })(need);
    } finally {
      vi.restoreAllMocks();
    }
    expect(cf.puts[0]!.parts.get('driver_counter/store.py')!.bytes).toEqual(original);
  });

  it('refuses (422) a release whose modules break the module rule', async () => {
    const cf = cloudflare();
    const bad = { ...v1, modules: [...v1.modules, { name: 'workers.py', content: bytes('') }] };
    const approved = [{ sha256: await storeDriverReleaseDigest(bad), schema: 0 }];
    expect(await refusal(ensurer({ rolledOut: bad, approved })(need))).toMatchObject({ status: 422, message: expect.stringMatching(/workers\.py/) });
    expect(cf.puts).toEqual([]);
  });

  it('refuses (409) when there is no release to run, and a script that records none', async () => {
    const cf = cloudflare();
    expect(await refusal(ensurer({ rolledOut: undefined })(need))).toMatchObject({ status: 409, message: expect.stringMatching(/no release rolled out/) });
    cf.scripts.set(SCRIPT, [{ name: 'SUBSTRAT_STORE' }]);
    expect(await refusal(ensurer({})(need))).toMatchObject({ status: 409, message: expect.stringMatching(/records no release/) });
    cf.scripts.set(SCRIPT, [{ name: STORE_RELEASE_VAR, text: 'a'.repeat(64) }]);
    expect(await refusal(ensurer({})(need))).toMatchObject({ status: 409, message: expect.stringMatching(/is not stored/) });
    expect(cf.puts).toEqual([]);
  });

  it("answers the runtime's own failures as 502", async () => {
    cloudflare({ settingsStatus: 500 });
    expect(await refusal(ensurer({})(need))).toMatchObject({ status: 502, message: expect.stringMatching(/settings failed/) });
    cloudflare({ putStatus: 500 });
    expect(await refusal(ensurer({})(need))).toMatchObject({ status: 502, message: expect.stringMatching(/upload failed/) });
  });
});

describe('D-70: the loaded-isolate switch (#4596)', () => {
  it('on, a new script is supervised: the driver goes up as data beside a loader, and stays supervised with the switch off', async () => {
    const cf = cloudflare();
    await ensurer({ loadedIsolates: true })(need);
    const [put] = cf.puts as [Put];
    expect(put.meta.main_module).toBe(STORE_SUPERVISOR_MODULE);
    expect(put.meta.migrations).toEqual({ new_tag: 'v1', new_sqlite_classes: [STORE_OBJECT_CLASS] });
    expect(put.meta.bindings).toContainEqual({ type: 'worker_loader', name: STORE_LOADER_BINDING });
    expect(text(put, STORE_ISOLATION_BINDING)).toBe('loaded');
    expect(text(put, STORE_RELEASE_VAR)).toBe(pins[0]!.sha256);
    // Every module of the release, the canary fixture too since the digest covers it, as inert data.
    expect([...put.parts.keys()]).toEqual([STORE_SUPERVISOR_MODULE, STORE_DRIVER_CODE_MODULE, ...v1.modules.map((m) => m.name)]);
    for (const module of v1.modules) expect(put.parts.get(module.name)).toEqual({ type: 'application/octet-stream', bytes: module.content });
    expect(new TextDecoder().decode(put.parts.get(STORE_SUPERVISOR_MODULE)!.bytes)).not.toMatch(/driver_counter/);

    // A rotated key list rebuilds it with the switch off: still supervised, since its data is in facets.
    const next = (await generateScopeStoreKeyPair()).publicKey;
    await ensurer({ callerKeys: [caller, next] })(need);
    expect(cf.puts).toHaveLength(2);
    expect(cf.puts[1]!.meta.main_module).toBe(STORE_SUPERVISOR_MODULE);
    expect(cf.puts[1]!.meta).not.toHaveProperty('migrations');
  });

  it('on, a script that exists keeps the entry it has', async () => {
    const cf = cloudflare();
    await ensurer({})(need);
    const next = (await generateScopeStoreKeyPair()).publicKey;
    await ensurer({ loadedIsolates: true, callerKeys: [caller, next] })(need);
    expect(cf.puts.map((put) => put.meta.main_module)).toEqual([STORE_ENTRY_PYTHON_MODULE, STORE_ENTRY_PYTHON_MODULE]);
    expect(text(cf.puts[1]!, STORE_ISOLATION_BINDING)).toBeUndefined();
  });
});

describe('a rollout moves a store script with `to`, and canaries in the platform script (#2300)', () => {
  it('moves the script to `to`, re-hashing it, and a second run with the same `to` uploads nothing', async () => {
    const cf = cloudflare();
    const ensure = ensurer({});
    await ensure(need);
    expect(text(cf.puts[0]!, STORE_RELEASE_VAR)).toBe(pins[0]!.sha256);
    const asked: { sha256?: string }[] = [];
    await ensurer({ asked })({ ...need, to: pins[1]!.sha256 });
    expect(asked).toEqual([{ sha256: pins[1]!.sha256 }]);
    expect(cf.puts).toHaveLength(2);
    expect(text(cf.puts[1]!, STORE_RELEASE_VAR)).toBe(pins[1]!.sha256);
    // Not a first upload: no class migration a second time.
    expect(cf.puts[1]!.meta.migrations).toBeUndefined();
    await ensurer({})({ ...need, to: pins[1]!.sha256 });
    expect(cf.puts).toHaveLength(2);
    // A push afterwards rebuilds at the release the script now records, not the current one.
    const pushAsked: { sha256?: string }[] = [];
    await ensurer({ asked: pushAsked })(need);
    expect(pushAsked).toEqual([{ sha256: pins[1]!.sha256 }]);
    expect(cf.puts).toHaveLength(2);
  });

  it('refuses (422) a `to` the loader answers with other bytes, and a stored release with no approval', async () => {
    const cf = cloudflare();
    // The store holds v2's bytes under v1's key.
    const swapped = createScopeStoreEnsurer({ ...keys(), approvals: approvalsOf(pins), loadRelease: async () => v2 });
    expect(await refusal(swapped({ ...need, to: pins[0]!.sha256 }))).toMatchObject({ status: 422, message: expect.stringMatching(/loaded as other bytes/) });
    // A loader's own claim is held too, for a script that does not exist yet.
    const claimed = createScopeStoreEnsurer({ ...keys(), approvals: approvalsOf(pins), loadRelease: async () => ({ ...v2, sha256: pins[0]!.sha256 }) });
    expect(await refusal(claimed(need))).toMatchObject({ status: 422, message: expect.stringMatching(/loaded as other bytes/) });
    expect(await refusal(ensurer({ approved: [pins[0]!] })({ ...need, to: pins[1]!.sha256 }))).toMatchObject({ status: 422, message: expect.stringMatching(/no live approval/) });
    expect(cf.puts).toEqual([]);
  });

  it("uploads the canary to the platform's own script, approved and built like a vertical's", async () => {
    const cf = cloudflare();
    const canary = createStoreCanaryEnsurer({
      ...keys(),
      approvals: approvalsOf(pins),
      loadRelease: async ({ sha256 }) => (sha256 === pins[1]!.sha256 ? v2 : undefined),
    });
    // The fleet rebuild (#2309) creates no canary script where there is none.
    expect(await canary({ driver: 'graph', existingOnly: true })).toEqual({ scriptName: 'substrat-store-graph--canary', uploaded: false });
    expect(cf.puts).toEqual([]);
    const fixture = v2.modules[2]!.content;
    expect(await canary({ driver: 'graph', to: pins[1]!.sha256 })).toEqual({ scriptName: 'substrat-store-graph--canary', uploaded: true, fixture });
    expect(cf.puts.map((p) => p.script)).toEqual(['substrat-store-graph--canary']);
    // Rebuilt where it is, built the same way: nothing is uploaded again.
    expect(await canary({ driver: 'graph', existingOnly: true })).toEqual({ scriptName: 'substrat-store-graph--canary', uploaded: false, fixture });
    expect(cf.puts).toHaveLength(1);
    expect(text(cf.puts[0]!, 'SUBSTRAT_STORE_SCRIPT')).toBe('substrat-store-graph--canary');
    expect(text(cf.puts[0]!, STORE_RELEASE_VAR)).toBe(pins[1]!.sha256);
    expect(await refusal(canary({ driver: 'graph', to: 'a'.repeat(64) }))).toMatchObject({ status: 409 });
    expect(await refusal(canary({ driver: 'nodriver', to: pins[1]!.sha256 }))).toMatchObject({ status: 403 });
    // D-70, part 3: with the switch off the supervised canary script is neither read nor written.
    expect(cf.calls.filter((c) => c.includes('canary-loaded'))).toEqual([]);
  });

  it('with the loaded-isolate switch on, puts the same release in a supervised canary script beside it (D-70)', async () => {
    const cf = cloudflare();
    const canary = createStoreCanaryEnsurer({
      ...keys(),
      loadedIsolates: true,
      approvals: approvalsOf(pins),
      loadRelease: async ({ sha256 }) => (sha256 === pins[1]!.sha256 ? v2 : sha256 === pins[0]!.sha256 ? v1 : undefined),
    });
    // The rebuild creates neither where there is none.
    expect(await canary({ driver: 'graph', existingOnly: true })).toEqual({ scriptName: 'substrat-store-graph--canary', uploaded: false });
    const fixture = v2.modules[2]!.content;
    expect(await canary({ driver: 'graph', to: pins[1]!.sha256 })).toEqual({
      scriptName: 'substrat-store-graph--canary',
      uploaded: true,
      fixture,
      supervisedScriptName: 'substrat-store-graph--canary-loaded',
    });
    const [today, supervised] = cf.puts as [Put, Put];
    expect([today.script, supervised.script]).toEqual(['substrat-store-graph--canary', 'substrat-store-graph--canary-loaded']);
    expect(today.meta.main_module).toBe(STORE_ENTRY_PYTHON_MODULE);
    expect(supervised.meta.main_module).toBe(STORE_SUPERVISOR_MODULE);
    expect(text(supervised, STORE_ISOLATION_BINDING)).toBe('loaded');
    expect(text(supervised, 'SUBSTRAT_STORE_SCRIPT')).toBe('substrat-store-graph--canary-loaded');
    expect(text(supervised, STORE_RELEASE_VAR)).toBe(pins[1]!.sha256);
    // Moved together, and rebuilt where they are.
    await canary({ driver: 'graph', to: pins[0]!.sha256 });
    expect(cf.puts.slice(2).map((p) => [p.script, text(p, STORE_RELEASE_VAR), p.meta.main_module])).toEqual([
      ['substrat-store-graph--canary', pins[0]!.sha256, STORE_ENTRY_PYTHON_MODULE],
      ['substrat-store-graph--canary-loaded', pins[0]!.sha256, STORE_SUPERVISOR_MODULE],
    ]);
    expect(await canary({ driver: 'graph', existingOnly: true })).toMatchObject({ uploaded: false, supervisedScriptName: 'substrat-store-graph--canary-loaded' });
    expect(cf.puts).toHaveLength(4);
  });
});

describe('a script never moves to a release with a lower schema than the one it runs (#2300)', () => {
  it('refuses (409) to move a script down, and moves it up or across', async () => {
    const cf = cloudflare();
    const ranked = [
      { ...pins[0]!, schema: 1 },
      { ...pins[1]!, schema: 0 },
    ];
    await ensurer({ approved: ranked })(need);
    expect(text(cf.puts[0]!, STORE_RELEASE_VAR)).toBe(pins[0]!.sha256);
    expect(await refusal(ensurer({ approved: ranked })({ ...need, to: pins[1]!.sha256 }))).toMatchObject({
      status: 409,
      message: expect.stringMatching(/runs schema 1; release .* has schema 0/),
    });
    expect(cf.puts).toHaveLength(1);
    // The same move is allowed when the schemas agree, or rise.
    await ensurer({ approved: [{ ...pins[0]!, schema: 1 }, { ...pins[1]!, schema: 1 }] })({ ...need, to: pins[1]!.sha256 });
    expect(text(cf.puts[1]!, STORE_RELEASE_VAR)).toBe(pins[1]!.sha256);
    await ensurer({ approved: [{ ...pins[0]!, schema: 2 }, { ...pins[1]!, schema: 1 }] })({ ...need, to: pins[0]!.sha256 });
    expect(text(cf.puts[2]!, STORE_RELEASE_VAR)).toBe(pins[0]!.sha256);
    // A script on a release that was never approved cannot be judged, so it is not moved.
    expect(await refusal(ensurer({ approved: [pins[1]!] })({ ...need, to: pins[1]!.sha256 }))).toMatchObject({ status: 409, message: expect.stringMatching(/never approved, so its schema/) });
    expect(cf.puts).toHaveLength(3);
  });

  it('judges the release a script leaves by its approval facts, revoked or not', async () => {
    const cf = cloudflare();
    await ensurer({ approved: [{ ...pins[0]!, schema: 1 }] })(need);
    // v1 is revoked now. Leaving it is still judged by the schema its approval fixed.
    const left = { ...pins[0]!, schema: 1, revoked: true as const };
    expect(await refusal(ensurer({ approved: [left, { ...pins[1]!, schema: 0 }] })({ ...need, to: pins[1]!.sha256 }))).toMatchObject({
      status: 409,
      message: expect.stringMatching(/runs schema 1; release .* has schema 0/),
    });
    await ensurer({ approved: [left, { ...pins[1]!, schema: 2 }] })({ ...need, to: pins[1]!.sha256 });
    expect(cf.puts.map((p) => text(p, STORE_RELEASE_VAR))).toEqual([pins[0]!.sha256, pins[1]!.sha256]);
  });

  it('lets the canary script move down: its objects are fresh and wiped', async () => {
    const cf = cloudflare();
    const ranked = [
      { ...pins[0]!, schema: 1 },
      { ...pins[1]!, schema: 0 },
    ];
    const canary = createStoreCanaryEnsurer({
      ...keys(),
      approvals: approvalsOf(ranked),
      loadRelease: async ({ sha256 }) => (sha256 === pins[0]!.sha256 ? v1 : v2),
    });
    await canary({ driver: 'graph', to: pins[0]!.sha256 });
    await canary({ driver: 'graph', to: pins[1]!.sha256 });
    expect(cf.puts.map((p) => text(p, STORE_RELEASE_VAR))).toEqual([pins[0]!.sha256, pins[1]!.sha256]);
  });

  it('answers how many scripts it uploaded', async () => {
    cloudflare();
    expect(await ensurer({})(need)).toEqual({ uploaded: 1 });
    expect(await ensurer({})(need)).toEqual({ uploaded: 0 });
  });
});
