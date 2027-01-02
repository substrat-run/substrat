import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { invocationLog } from '@substrat-run/vertical-host';
import { createWfpUploader, passBoxApplicationName } from '../src/wfp.js';
import { wireUploadFor, wireUploadGiven } from '../src/wire-upload.js';
import type { VerticalBundle } from '../src/deploy.js';
import {
  PLATFORM_BROKER_BINDING,
  KERNEL_SCOPE_MARK,
  PLATFORM_BROKER_CLASS,
  PLATFORM_BROKER_FACET_KEY,
  PLATFORM_BROKER_TWO_FORMS_KEY,
  PLATFORM_BROKER_FACET_MODULE,
  PLATFORM_BROKER_SWEEP_HANDOFF_MARK,
  PLATFORM_DELIVERY_BROKER_KEY,
  PLATFORM_FACET_EGRESS_ENTRYPOINT,
  PASS_PUBLIC_READS_BINDING,
  PLATFORM_PASS_BOX_CLASS,
  PLATFORM_PASS_DOOR_ENTRYPOINT,
  PLATFORM_PASS_EGRESS_ENTRYPOINT,
  PLATFORM_DOMAINS_VAR,
  PLATFORM_PASS_JOBS_KEY,
  PLATFORM_PASSES_BINDING,
  PLATFORM_PASSES_MODULE,
  PLATFORM_ROUTES_DOOR_ENTRYPOINT,
  PLATFORM_ROUTES_DOOR_KEY,
  PLATFORM_HOST_DATA_MODULE,
  PLATFORM_HOST_DATA_VERSION,
  PLATFORM_HOST_MODULE,
  PLATFORM_ROUTES_FACET_MODULE,
  PLATFORM_ROUTES_HOOKS_KEY,
  PLATFORM_ROUTES_LIVE_ENTRYPOINT,
  PLATFORM_ROUTES_EGRESS_ENTRYPOINT,
  EGRESS_GATE_BINDING,
  PLATFORM_SCOPE_FACET_KEY,
  PLATFORM_SCOPE_FACET_MODULE,
  PLATFORM_SCOPE_LOADER_BINDING,
  SCOPE_DUE_HOST_KEY,
  PLATFORM_SWEEPER_BINDING,
  PLATFORM_SWEEPER_CLASS,
  PLATFORM_SWEEPER_VAR,
  PLATFORM_SWEEP_HOST_KEY,
  PLATFORM_BROKER_PEER_FINISH_MARK,
  PLATFORM_BROKER_PEER_HANDOVER_MARK,
  PLATFORM_SELF_VISIT_MARK,
  PLATFORM_LAKE_PRUNE_ASK_MARK,
  PLATFORM_LAKE_PRUNE_JUDGED_MARK,
  type DeployManifest,
} from '@substrat-run/contracts';
import {
  PLATFORM_SWEEPER_VAR as VERTICAL_HOST_SWEEPER_VAR,
  SCOPE_SWEEP_HOST_KEY as VERTICAL_HOST_SWEEP_HOST_KEY,
} from '@substrat-run/vertical-host';
import { CONTAINER_PASS_DOOR_HOST, CONTAINER_PASSES_KEY, observeStoreCall, SCOPE_WORK_VERTICAL_BINDING } from '@substrat-run/kernel';
import {
  PLATFORM_BROKER_SOURCE,
  PLATFORM_ENTRY_ALS_FALLBACK,
  PLATFORM_ENTRY_ALS_IMPORT,
  PLATFORM_FACET_EGRESS_SOURCE,
  PLATFORM_PASS_BOX_SOURCE,
  PLATFORM_ROUTES_COMPATIBILITY,
  PLATFORM_ROUTES_SOURCE,
} from '../src/platform-entry.generated.js';
import {
  ASYNC_LOCAL_STORAGE_FLAG,
  deployedDoClasses,
  PLATFORM_BROKER_MODULE,
  PLATFORM_ENTRY_MODULE,
  PLATFORM_FACET_EGRESS_MODULE,
  PLATFORM_PASS_BOX_MODULE,
  PLATFORM_ROUTES_MODULE,
  PLATFORM_SWEEPER_MODULE,
  TEXT_MODULE,
  platformEntryFlags,
  platformBrokerDecision,
  platformBrokerPeerFinishDecision,
  platformBrokerPeerHandOverDecision,
  platformLakePruneAskDecision,
  platformLakePruneJudgedDecision,
  platformKernelScopeDecision,
  kernelScopeRunning,
  kernelFreeMoveRefusal,
  brokerHandOffRefusal,
  platformBrokerFacetDecision,
  brokerFacetDropRefusal,
  platformBrokerSweepHandOffDecision,
  platformSelfVisitDecision,
  platformPassesDecision,
  platformHostDecision,
  platformRoutesFacetDecision,
  platformScopeFacetDecision,
  platformEntrySkipReason,
  platformSweeperDecision,
  withPlatformEntry,
} from '../src/platform-entry.js';

/**
 * The platform's entry (#1893): what the uploader puts in front of a vertical's bundle,
 * and — run for real, from the generated source — what that entry does to a request.
 */
afterEach(() => vi.unstubAllGlobals());

const js = (name: string, text: string) => ({
  name,
  content: new TextEncoder().encode(text),
  contentType: 'application/javascript+module',
});
const textOf = (m: { content: Uint8Array }) => new TextDecoder().decode(m.content);

const bundle = (modules = [js('worker.js', 'export default { fetch() { return new Response("ok") } }')]) => ({
  entry: 'worker.js',
  modules,
});

describe('withPlatformEntry (#1893)', () => {
  it('names the platform entry as the main module, importing the vertical’s own', () => {
    const out = withPlatformEntry(bundle());
    expect(out.entry).toBe(PLATFORM_ENTRY_MODULE);
    expect(out.modules.map((m) => m.name)).toEqual([PLATFORM_ENTRY_MODULE, 'worker.js']);
    const entry = textOf(out.modules[0]!);
    expect(entry).toContain('"./worker.js"');
    expect(entry).not.toContain('__SUBSTRAT_VERTICAL_ENTRY__');
  });

  it('adds nodejs_als only to a script with neither it nor nodejs_compat, and never reorders (#2245)', () => {
    expect(platformEntryFlags(undefined)).toEqual({ flags: [ASYNC_LOCAL_STORAGE_FLAG], asyncLocalStorage: true });
    expect(platformEntryFlags([])).toEqual({ flags: ['nodejs_als'], asyncLocalStorage: true });
    expect(platformEntryFlags(['streams_enable_constructors'])).toEqual({
      flags: ['streams_enable_constructors', 'nodejs_als'],
      asyncLocalStorage: true,
    });
    expect(platformEntryFlags(['nodejs_compat'])).toEqual({ flags: ['nodejs_compat'], asyncLocalStorage: true });
    expect(platformEntryFlags(['x', 'nodejs_als', 'y'])).toEqual({ flags: ['x', 'nodejs_als', 'y'], asyncLocalStorage: true });
    // An explicit opt-out is kept, and the entry then imports nothing it cannot have.
    expect(platformEntryFlags(['no_nodejs_als'])).toEqual({ flags: ['no_nodejs_als'], asyncLocalStorage: false });
  });

  it('uploads the flags it decided, and drops the entry’s node import only where the script opts out (#2245)', () => {
    const flagless = withPlatformEntry({ ...bundle(), compatibilityFlags: [] });
    expect(flagless.compatibilityFlags).toEqual(['nodejs_als']);
    expect(textOf(flagless.modules[0]!)).toContain(PLATFORM_ENTRY_ALS_IMPORT);
    const compat = withPlatformEntry({ ...bundle(), compatibilityFlags: ['nodejs_compat'] });
    expect(compat.compatibilityFlags).toEqual(['nodejs_compat']);
    expect(textOf(compat.modules[0]!)).toContain(PLATFORM_ENTRY_ALS_IMPORT);
    const optedOut = withPlatformEntry({ ...bundle(), compatibilityFlags: ['no_nodejs_als'] });
    expect(optedOut.compatibilityFlags).toEqual(['no_nodejs_als']);
    const text = textOf(optedOut.modules[0]!);
    expect(text).not.toContain(PLATFORM_ENTRY_ALS_IMPORT);
    expect(text).not.toMatch(/from\s*["']node:/);
    expect(text).toContain(PLATFORM_ENTRY_ALS_FALLBACK);
    // A bundle the platform does not wrap keeps its flags as they were.
    const unwrapped = { entry: 'worker.js', modules: [js('other.js', '')], compatibilityFlags: [] };
    expect(withPlatformEntry(unwrapped)).toBe(unwrapped);
  });

  it('points at an entry in a subdirectory by its path from the script root', () => {
    const out = withPlatformEntry({ entry: 'src/worker.js', modules: [js('src/worker.js', 'export default {}')] });
    expect(textOf(out.modules[0]!)).toContain('"./src/worker.js"');
  });

  it('replaces a stale platform entry a re-served archive carries, never stacks one', () => {
    // Promote and backout re-upload what the archive script holds, which already has an
    // entry of ours in it — while the manifest still names the vertical's own module.
    const archived = bundle([js(PLATFORM_ENTRY_MODULE, 'export default "an older platform entry"'), ...bundle().modules]);
    const out = withPlatformEntry(archived);
    expect(out.modules.filter((m) => m.name === PLATFORM_ENTRY_MODULE)).toHaveLength(1);
    expect(textOf(out.modules[0]!)).toBe(textOf(withPlatformEntry(bundle()).modules[0]!));
  });

  it('wraps a bundle that mounts the middleware with a current kernel — it steps aside', () => {
    const current = js('worker.js', 'const s = Symbol.for("substrat.invocation-stamp"); console.log(JSON.stringify({substrat:"invocation"}))');
    expect(platformEntrySkipReason(bundle([current]))).toBeUndefined();
  });

  it('leaves a bundle alone that writes the line with a kernel older than the shared stamp', () => {
    // Wrapping it would log every request twice: that kernel does not know to step aside.
    const old = bundle([js('worker.js', 'console.log(JSON.stringify({ substrat: "invocation", status }))')]);
    expect(platformEntrySkipReason(old)).toMatch(/predates/);
    expect(withPlatformEntry(old)).toBe(old);
  });

  it('does not read the fault line as the invocation line', () => {
    const faultOnly = bundle([js('worker.js', 'console.log(JSON.stringify({substrat:"invocation-log-fault"}))')]);
    expect(platformEntrySkipReason(faultOnly)).toBeUndefined();
  });

  it('leaves a bundle alone whose entry it cannot find', () => {
    const odd = { entry: 'missing.js', modules: bundle().modules };
    expect(withPlatformEntry(odd)).toBe(odd);
  });
});

describe('the uploader puts it in front (#1893)', () => {
  it('uploads the entry module and names it as main_module', async () => {
    let body: FormData | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init: { body?: FormData }) => {
        body = init.body;
        return new Response('{}', { status: 200 });
      }),
    );
    const full: VerticalBundle = { ...bundle(), compatibilityDate: '2025-01-01', compatibilityFlags: [], doClasses: [], bindings: [] };
    await createWfpUploader({ accountId: 'a', namespace: 'n', apiToken: 't' })('acme-01k', full);
    const meta = JSON.parse(await (body!.get('metadata') as File).text()) as Record<string, unknown>;
    expect(meta['main_module']).toBe(PLATFORM_ENTRY_MODULE);
    expect(body!.get(PLATFORM_ENTRY_MODULE)).toBeInstanceOf(File);
    expect(body!.get('worker.js')).toBeInstanceOf(File);
  });
});

/** Run the generated entry against a vertical module, from files on disk. */
async function load(vertical: string, extra: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'platform-entry-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  const out = withPlatformEntry(bundle([js('worker.js', vertical)]));
  for (const m of out.modules) writeFileSync(join(dir, m.name), m.content);
  for (const [name, text] of Object.entries(extra)) writeFileSync(join(dir, name), text);
  return (await import(pathToFileURL(join(dir, PLATFORM_ENTRY_MODULE)).href)) as Record<string, any>;
}
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SECRET = 'router-sekret';
const TENANT = '01JZ0000000000000000TEN001';
const SCOPE = '01JZ0000000000000000SCP001';
const routed = () =>
  new Request('https://acme.example/api/things', {
    headers: {
      'x-substrat-router': SECRET,
      'x-substrat-tenant': TENANT,
      'x-substrat-scope': SCOPE,
      'x-substrat-vertical': 'acme/widgets',
      'x-substrat-surface': 'app',
    },
  });

function capture() {
  const lines: Array<Record<string, unknown>> = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((first: unknown) => {
    try {
      const parsed = JSON.parse(String(first));
      if (parsed?.substrat === 'invocation') lines.push(parsed);
    } catch {
      /* not ours */
    }
  });
  return { lines, restore: () => spy.mockRestore() };
}

describe('the generated entry, run (#1893)', () => {
  it('stamps a vertical that mounts nothing, and passes its other exports through', async () => {
    const mod = await load(
      'export class ScopeDO {}\nexport default { fetch: () => new Response("ok", { status: 201 }), scheduled: () => "ran" };',
    );
    expect(typeof mod['ScopeDO']).toBe('function');
    const cap = capture();
    try {
      const res = await mod['default'].fetch(routed(), { ROUTER_SECRET: SECRET }, {});
      expect(res.status).toBe(201);
      expect(await mod['default'].scheduled()).toBe('ran');
    } finally {
      cap.restore();
    }
    expect(cap.lines).toHaveLength(1);
    expect(cap.lines[0]).toMatchObject({ tenantId: TENANT, scopeId: SCOPE, status: 201, level: 'info' });
  });

  it('writes nothing for a request the router did not sign', async () => {
    const mod = await load('export default { fetch: () => new Response("ok") };');
    const cap = capture();
    try {
      await mod['default'].fetch(new Request('https://acme.example/'), { ROUTER_SECRET: SECRET }, {});
    } finally {
      cap.restore();
    }
    expect(cap.lines).toHaveLength(0);
  });

  it('logs once when the vertical mounts its own copy of the middleware too', async () => {
    // The vertical's middleware is THIS suite's kernel — a different module instance from
    // the copy bundled into the entry — so the only thing they share is the registry.
    const mounted = invocationLog<{ ROUTER_SECRET: string }>({ routerSecret: (env) => env.ROUTER_SECRET });
    (globalThis as Record<string, unknown>)['__verticalMiddleware'] = mounted;
    const mod = await load(`
      const mw = globalThis.__verticalMiddleware;
      export default {
        async fetch(request, env) {
          const vars = new Map();
          const c = { req: { raw: request, method: request.method, url: request.url, header: (n) => request.headers.get(n) },
            env, set: (k, v) => vars.set(k, v), get: (k) => vars.get(k), res: undefined };
          await mw(c, async () => { c.res = new Response('ok', { status: 202 }); });
          return c.res;
        },
      };`);
    const cap = capture();
    try {
      const res = await mod['default'].fetch(routed(), { ROUTER_SECRET: SECRET }, {});
      expect(res.status).toBe(202);
    } finally {
      cap.restore();
      delete (globalThis as Record<string, unknown>)['__verticalMiddleware'];
    }
    expect(cap.lines).toHaveLength(1);
  });

  it('names a store call the vertical made with no observer, on the one line (#2245)', async () => {
    // The vertical's stub is THIS suite's kernel, a different copy from the entry's: what they
    // share is the slot on globalThis, which the entry fills from its AsyncLocalStorage.
    (globalThis as Record<string, unknown>)['__storeCall'] = (operation: string) =>
      observeStoreCall('GRAPH', operation, async () => 1);
    const mod = await load(`
      export default {
        async fetch() {
          await globalThis.__storeCall('increment');
          await new Promise((r) => setTimeout(r, 1));
          await globalThis.__storeCall('read');
          return new Response('ok');
        },
      };`);
    const cap = capture();
    try {
      await Promise.all([mod['default'].fetch(routed(), { ROUTER_SECRET: SECRET }, {}), mod['default'].fetch(routed(), { ROUTER_SECRET: SECRET }, {})]);
      // Outside any request: not logged, not thrown.
      expect(await (globalThis as Record<string, any>)['__storeCall']('read')).toBe(1);
    } finally {
      cap.restore();
      delete (globalThis as Record<string, unknown>)['__storeCall'];
    }
    // Two requests in flight at once: each line names its own two calls.
    expect(cap.lines).toHaveLength(2);
    for (const line of cap.lines) {
      expect((line['storeCalls'] as Array<{ operation: string }>).map((c) => c.operation)).toEqual(['increment', 'read']);
    }
  });

  it('hands back a class entrypoint, or no default at all, untouched', async () => {
    const cls = await load('export default class Worker {}');
    expect(typeof cls['default']).toBe('function');
    const none = await load('export const x = 1;');
    expect(none['default']).toBeUndefined();
    expect(none['x']).toBe(1);
  });
});

/**
 * The scope sweeper the platform supplies (#1902): decided ONCE, at push, from the push's
 * DECLARATION — `sweeperClasses`, or the conventional names when an older CLI sent none — and
 * never from the bundle's bytes; then carried out by every upload of the version as recorded.
 */
describe('the platform supplies the delivery broker (K-74, A5)', () => {
  const scope = { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' };
  /** A vertical's module as a current adapter-cloudflare builds it: `defineScopeDO` registers its broker. */
  const registers = js('worker.js', `globalThis[Symbol.for("${PLATFORM_DELIVERY_BROKER_KEY}")] ??= () => B; export default {}`);
  const older = js('worker.js', 'export default {}');
  const vertical = (extra: Partial<VerticalBundle> = {}) => ({ ...bundle([registers]), doClasses: ['ScopeDO'], bindings: [scope], ...extra });

  it('spells the registry key one way, in contracts and in the supplied class that imports nothing', () => {
    expect(PLATFORM_BROKER_SOURCE).toContain(JSON.stringify(PLATFORM_DELIVERY_BROKER_KEY));
    expect(PLATFORM_BROKER_SOURCE).toContain(PLATFORM_BROKER_CLASS);
  });

  it('supplies it to a bundle whose kernel registers a broker, and to no other', () => {
    expect(platformBrokerDecision({ bindings: [scope] }, bundle([registers]))).toEqual({ supply: true });
    // An older kernel's scopes never hand off: a broker would be a class nobody calls.
    expect(platformBrokerDecision({ bindings: [scope] }, bundle([older]))).toEqual({ supply: false });
    // The key in a platform module of an archive read back is not the vertical's registration.
    expect(platformBrokerDecision({ bindings: [scope] }, bundle([older, js(PLATFORM_BROKER_MODULE, PLATFORM_BROKER_SOURCE)]))).toEqual({ supply: false });
    // A vertical that brings its own broker, under the name or the class, keeps it.
    for (const own of [
      { type: 'durable_object_namespace', name: PLATFORM_BROKER_BINDING, class_name: 'MyBroker' },
      { type: 'durable_object_namespace', name: 'BROKER', class_name: PLATFORM_BROKER_CLASS },
    ]) {
      expect(platformBrokerDecision({ bindings: [scope, own] }, bundle([registers]))).toEqual({ supply: false });
    }
  });

  it("records that a version's scopes ask for their own outbox prune only where the broker is supplied and the bundle names the ask (K-74)", () => {
    const asking = bundle([js('worker.js', `export default {}; class S { ${PLATFORM_LAKE_PRUNE_ASK_MARK}() {} }`)]);
    expect(platformLakePruneAskDecision({ supply: true }, asking)).toEqual({ supply: true });
    expect(platformLakePruneAskDecision({ supply: false }, asking)).toEqual({ supply: false });
    expect(platformLakePruneAskDecision({ supply: true }, bundle([older]))).toEqual({ supply: false });
    // The judged check is its own mark: a bundle that only asks is the older one.
    const judges = bundle([js('worker.js', `export default {}; class S { ${PLATFORM_LAKE_PRUNE_JUDGED_MARK}() {} }`)]);
    expect([judges, asking].map((b) => platformLakePruneJudgedDecision({ supply: true }, b).supply)).toEqual([true, false]);
    expect(platformLakePruneJudgedDecision({ supply: false }, judges)).toEqual({ supply: false });
  });

  it("records that a version's broker sees a peer call to its end only where the broker is supplied and the bundle names it (D-90 §5)", () => {
    const finishing = bundle([js('worker.js', `export default {}; const w = (d) => d.${PLATFORM_BROKER_PEER_FINISH_MARK} ?? 1;`)]);
    expect(platformBrokerPeerFinishDecision({ supply: true }, finishing)).toEqual({ supply: true });
    expect(platformBrokerPeerFinishDecision({ supply: false }, finishing)).toEqual({ supply: false });
    expect(platformBrokerPeerFinishDecision({ supply: true }, bundle([older]))).toEqual({ supply: false });
    const handing = bundle([js('worker.js', `export default {}; const ask = { ${PLATFORM_BROKER_PEER_HANDOVER_MARK}: !0 };`)]);
    expect([platformBrokerPeerHandOverDecision({ supply: true }, handing), platformBrokerPeerHandOverDecision({ supply: false }, handing),
      platformBrokerPeerHandOverDecision({ supply: true }, finishing)]).toEqual([{ supply: true }, { supply: false }, { supply: false }]);
  });

  it("records that a version's scopes need no sweeper only where its own code carries the mark and registers their host (K-69)", () => {
    const host = `globalThis[Symbol.for("${PLATFORM_SWEEP_HOST_KEY}")] = h;`;
    expect(platformSelfVisitDecision(bundle([js('worker.js', `${host} const k = "${PLATFORM_SELF_VISIT_MARK}"; export default {}`)]))).toBe(true);
    expect(platformSelfVisitDecision(bundle([js('worker.js', `${host} export default {}`), js(PLATFORM_SCOPE_FACET_MODULE, PLATFORM_SELF_VISIT_MARK)]))).toBe(true);
    expect(platformSelfVisitDecision(bundle([js('worker.js', `${host} export default {}`), js(PLATFORM_SWEEPER_MODULE, PLATFORM_SELF_VISIT_MARK)]))).toBe(false);
    expect(platformSelfVisitDecision(bundle([js('worker.js', `const k = "${PLATFORM_SELF_VISIT_MARK}"; export default {}`)]))).toBe(false);
  });

  it("records that a version's scopes hand a sweeper's report to the broker only where the bundle carries #4281 (G)", () => {
    const handsOff = js('worker.js', `globalThis[Symbol.for("${PLATFORM_DELIVERY_BROKER_KEY}")] ??= () => B; class S { async ${PLATFORM_BROKER_SWEEP_HANDOFF_MARK}(w) {} } export default {}`);
    expect(platformBrokerSweepHandOffDecision({ supply: true }, bundle([handsOff]))).toEqual({ supply: true });
    // An adapter from before #4281: its sweeper's reports reach no broker, so the version keeps the drain.
    expect(platformBrokerSweepHandOffDecision({ supply: true }, bundle([registers]))).toEqual({ supply: false });
    // No platform broker, nothing to hand to.
    expect(platformBrokerSweepHandOffDecision({ supply: false }, bundle([handsOff]))).toEqual({ supply: false });
    // The name in a platform module is not the vertical's scope object.
    expect(platformBrokerSweepHandOffDecision({ supply: true }, bundle([registers, js(PLATFORM_BROKER_MODULE, PLATFORM_BROKER_SWEEP_HANDOFF_MARK)]))).toEqual({ supply: false });
  });

  it('adds the module, the re-export, the class and the binding when the version records it, beside the sweeper', () => {
    const out = withPlatformEntry(vertical({ supplyBroker: true, supplySweeper: true }));
    expect(out.modules.map((m) => m.name)).toEqual([PLATFORM_ENTRY_MODULE, PLATFORM_SWEEPER_MODULE, PLATFORM_BROKER_MODULE, 'worker.js']);
    expect(textOf(out.modules[0]!)).toContain(`export { ${PLATFORM_BROKER_CLASS} } from "./${PLATFORM_BROKER_MODULE}"`);
    expect(out.doClasses).toEqual(['ScopeDO', PLATFORM_SWEEPER_CLASS, PLATFORM_BROKER_CLASS]);
    expect(out.doClasses).toEqual(deployedDoClasses(['ScopeDO'], true, true));
    expect(out.bindings).toContainEqual({ type: 'durable_object_namespace', name: PLATFORM_BROKER_BINDING, class_name: PLATFORM_BROKER_CLASS });
    // A re-served archive's broker module is replaced, never stacked.
    const again = withPlatformEntry(vertical({ supplyBroker: true, modules: out.modules }));
    expect(again.modules.map((m) => m.name)).toEqual([PLATFORM_ENTRY_MODULE, PLATFORM_BROKER_MODULE, 'worker.js']);
  });

  it('adds nothing for a version that records no broker, one pushed before the record included', () => {
    for (const v of [vertical(), vertical({ supplyBroker: false })]) {
      const out = withPlatformEntry(v);
      expect(out.modules.map((m) => m.name)).toEqual([PLATFORM_ENTRY_MODULE, 'worker.js']);
      expect(out.doClasses).toEqual(['ScopeDO']);
      expect(out.bindings).toEqual([scope]);
    }
  });
});

describe('the platform supplies the pass box (D-85, #3752)', () => {
  const scope = { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' };
  /** A current vertical: its host is registered for the box, and its kernel reads the launcher and serves the door. */
  const current = js(
    'worker.js',
    `globalThis[Symbol.for("${SCOPE_DUE_HOST_KEY}")] = h; globalThis[Symbol.for("${CONTAINER_PASSES_KEY}")]; class H { serveContainerPass() {} } export default {}`,
  );
  const jobs = js(PLATFORM_PASSES_MODULE, `globalThis[Symbol.for("${PLATFORM_PASS_JOBS_KEY}")] = {};`);
  const vertical = (extra: Partial<VerticalBundle> = {}) => ({ ...bundle([current, jobs]), doClasses: ['ScopeDO'], bindings: [scope], ...extra });

  it('spells every name the box shares one way, in contracts, the kernel and the box that imports nothing', () => {
    for (const name of [
      CONTAINER_PASSES_KEY,
      PLATFORM_PASS_JOBS_KEY,
      SCOPE_DUE_HOST_KEY,
      PLATFORM_PASSES_BINDING,
      PLATFORM_PASS_DOOR_ENTRYPOINT,
      PLATFORM_PASS_EGRESS_ENTRYPOINT,
      PLATFORM_DOMAINS_VAR,
      CONTAINER_PASS_DOOR_HOST,
      PASS_PUBLIC_READS_BINDING,
    ]) {
      expect(PLATFORM_PASS_BOX_SOURCE).toContain(JSON.stringify(name));
    }
    expect(PLATFORM_PASS_BOX_SOURCE).toContain(PLATFORM_PASS_BOX_CLASS);
    expect(PLATFORM_PASS_BOX_SOURCE).toContain('serveContainerPass');
  });

  it('supplies it to a bundle carrying container jobs it can run, refuses one it cannot, and gives the rest none', () => {
    expect(platformPassesDecision(bundle([current, jobs]))).toEqual({ supply: true });
    expect(platformPassesDecision(bundle([current]))).toEqual({ supply: false });
    const older = js('worker.js', `globalThis[Symbol.for("${SCOPE_DUE_HOST_KEY}")] = h; export default {}`);
    expect(platformPassesDecision(bundle([older, jobs]))).toEqual({ refuse: expect.stringMatching(/kernel predates container passes/) });
    const hostless = js('worker.js', `globalThis[Symbol.for("${CONTAINER_PASSES_KEY}")]; class H { serveContainerPass() {} } export default {}`);
    expect(platformPassesDecision(bundle([hostless, jobs]))).toEqual({ refuse: expect.stringMatching(/registers no scope host/) });
  });

  it('adds the box, its door, the jobs import, the class, the binding and ctx.exports for an older date', () => {
    const out = withPlatformEntry(vertical({ supplyPasses: true, compatibilityDate: '2025-06-01', compatibilityFlags: [] }));
    expect(out.modules.map((m) => m.name)).toEqual([PLATFORM_ENTRY_MODULE, PLATFORM_PASS_BOX_MODULE, 'worker.js', PLATFORM_PASSES_MODULE]);
    const entry = textOf(out.modules[0]!);
    expect(entry).toContain(`import "./${PLATFORM_PASSES_MODULE}";`);
    expect(entry).toContain(`export { ${PLATFORM_PASS_BOX_CLASS}, ${PLATFORM_PASS_DOOR_ENTRYPOINT}, ${PLATFORM_PASS_EGRESS_ENTRYPOINT} } from "./${PLATFORM_PASS_BOX_MODULE}"`);
    expect(out.doClasses).toEqual(['ScopeDO', PLATFORM_PASS_BOX_CLASS]);
    expect(out.doClasses).toEqual(deployedDoClasses(['ScopeDO'], false, false, true));
    expect(out.bindings).toContainEqual({ type: 'durable_object_namespace', name: PLATFORM_PASSES_BINDING, class_name: PLATFORM_PASS_BOX_CLASS });
    expect(out.compatibilityFlags).toContain('enable_ctx_exports');
    // From 2025-11-17 the date gives ctx.exports, and naming the flag too would be refused.
    expect(withPlatformEntry(vertical({ supplyPasses: true, compatibilityDate: '2026-01-01', compatibilityFlags: [] })).compatibilityFlags).not.toContain('enable_ctx_exports');
  });

  it("keeps a serving script's class loadable after a backout to a version with no container jobs", () => {
    const out = withPlatformEntry({ ...bundle([current]), doClasses: ['ScopeDO'], bindings: [scope], supplyPasses: true, compatibilityDate: '2026-01-01' });
    const stub = out.modules.find((m) => m.name === PLATFORM_PASSES_MODULE);
    expect(stub && textOf(stub)).toBe('export {};\n');
  });

  it('declares the container on upload and makes sure its application exists', async () => {
    const calls: { url: string; method: string; body?: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { method?: string; body?: unknown } = {}) => {
        calls.push({ url, method: init.method ?? 'GET', body: init.body });
        if (url.endsWith('/bindings')) return Response.json({ result: [{ name: PLATFORM_PASSES_BINDING, namespace_id: 'ns-1' }] });
        if (url.endsWith('/containers/applications') && (init.method ?? 'GET') === 'GET') return Response.json({ result: [] });
        if (url.endsWith('/containers/image-preparations')) return Response.json({ result: { status: 'ready' } });
        return Response.json({ result: {} });
      }),
    );
    const full: VerticalBundle = { ...vertical(), compatibilityDate: '2026-01-01', compatibilityFlags: [], supplyPasses: true };
    await createWfpUploader({
      accountId: 'a',
      namespace: 'n',
      apiToken: 't',
      passImages: { 'node24-ffmpeg': 'registry.cloudflare.com/a/x@sha256:1' },
      platformBaseDomains: ['substrat.run'],
    })('acme-01k', full);
    // #3995: the image is prepared before the script names it.
    const put = calls.findIndex((c) => c.method === 'PUT');
    expect(calls.findIndex((c) => c.url.endsWith('/containers/image-preparations'))).toBeLessThan(put);
    expect(JSON.parse(calls.find((c) => c.url.endsWith('/containers/image-preparations'))!.body as string)).toEqual({ image: 'registry.cloudflare.com/a/x@sha256:1' });
    const meta = JSON.parse(await ((calls[put]!.body as FormData).get('metadata') as File).text()) as Record<string, unknown>;
    // D-86: the box refuses the platform's own hosts as public reads, by the domains it is given here.
    expect(meta['bindings']).toContainEqual({ type: 'plain_text', name: PLATFORM_DOMAINS_VAR, text: 'substrat.run' });
    expect(meta['containers']).toEqual([{ class_name: PLATFORM_PASS_BOX_CLASS, images: { 'node24-ffmpeg': 'registry.cloudflare.com/a/x@sha256:1' } }]);
    const made = calls.find((c) => c.method === 'POST' && c.url.endsWith('/containers/applications'));
    expect(JSON.parse(made!.body as string)).toMatchObject({ name: passBoxApplicationName('ns-1'), scheduling_policy: 'durable_object', durable_objects: { namespace_id: 'ns-1' } });
    // A re-upload's create conflicts with the application it made, which is bound to its namespace: success.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { method?: string } = {}) => {
        if (url.endsWith('/bindings')) return Response.json({ result: [{ name: PLATFORM_PASSES_BINDING, namespace_id: 'ns-1' }] });
        if (init.method === 'POST' && url.endsWith('/containers/applications')) return new Response('{}', { status: 409 });
        if (url.includes('/containers/applications?page=')) {
          return Response.json({ result: [{ name: passBoxApplicationName('ns-1'), durable_objects: { namespace_id: 'ns-1' } }] });
        }
        return Response.json({ result: {} });
      }),
    );
    await expect(createWfpUploader({ accountId: 'a', namespace: 'n', apiToken: 't' })('acme-01k', full)).resolves.not.toThrow();
  });

  it('waits for a pending image preparation, and fails the upload with the reason when Cloudflare cannot prepare it (#3995)', async () => {
    const full: VerticalBundle = { ...vertical(), compatibilityDate: '2026-01-01', compatibilityFlags: [], supplyPasses: true };
    const upload = (answers: unknown[]) => {
      const methods: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init: { method?: string } = {}) => {
          methods.push(`${init.method ?? 'GET'} ${url.split('/').slice(-2).join('/')}`);
          if (url.endsWith('/containers/image-preparations')) return Response.json({ result: answers.shift() });
          if (url.endsWith('/bindings')) return Response.json({ result: [{ name: PLATFORM_PASSES_BINDING, namespace_id: 'ns-1' }] });
          return Response.json({ result: {} });
        }),
      );
      const done = createWfpUploader({
        accountId: 'a',
        namespace: 'n',
        apiToken: 't',
        passImages: { 'node24-ffmpeg': 'registry.cloudflare.com/a/x@sha256:1' },
        passImagePreparation: { pollMs: 1, timeoutMs: 50 },
      })('acme-01k', full);
      return { done, methods };
    };
    const waited = upload([{ status: 'pending' }, { status: 'pending' }, { status: 'ready' }]);
    await waited.done;
    expect(waited.methods.filter((m) => m.endsWith('image-preparations'))).toHaveLength(3);
    const refused = upload([{ status: 'error', reason: 'manifest unknown' }]);
    await expect(refused.done).rejects.toMatchObject({ upstreamStatus: 502, message: expect.stringMatching(/could not prepare the image .*manifest unknown/) });
    // Nothing is uploaded that names an image no container of which can start.
    expect(refused.methods.some((m) => m.startsWith('PUT'))).toBe(false);
  });
});

describe('the platform ships a supervised scope\'s facet (#3466)', () => {
  /** A vertical whose adapter reads the facet the platform entry publishes, and the facet `substrat push` packaged. */
  const current = js('worker.js', `globalThis[Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")]; export default {}`);
  // The facet's own text names the key too: only the vertical's scripts may say the adapter reads it.
  const facet = { name: PLATFORM_SCOPE_FACET_MODULE, content: new TextEncoder().encode(`Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")`), contentType: TEXT_MODULE };
  const none = { bindings: [] };

  it('ships it with a bundle carrying a facet its adapter reads, refuses one it cannot serve, and gives the rest none', () => {
    expect(platformScopeFacetDecision(none, bundle([current, facet]))).toEqual({ supply: true });
    expect(platformScopeFacetDecision(none, bundle([current]))).toEqual({ supply: false });
    const older = js('worker.js', 'export default {}');
    expect(platformScopeFacetDecision(none, bundle([older, facet]))).toEqual({ refuse: expect.stringMatching(/adapter-cloudflare predates/) });
    // A copy read back from the archive with its type lost is still not the vertical's script.
    expect(platformScopeFacetDecision(none, bundle([older, { ...facet, contentType: 'application/javascript+module' }]))).toEqual({
      refuse: expect.stringMatching(/adapter-cloudflare predates/),
    });
    const own = { bindings: [{ type: 'kv_namespace', name: PLATFORM_SCOPE_LOADER_BINDING, id: 'k' }] } as unknown as typeof none;
    expect(platformScopeFacetDecision(own, bundle([current, facet]))).toEqual({ refuse: expect.stringMatching(/binds 'SCOPE_LOADER'/) });
    const unwrapped = { entry: 'missing.js', modules: [current, facet] };
    expect(platformScopeFacetDecision(none, unwrapped)).toEqual({ refuse: expect.stringMatching(/through its entry module/) });
  });

  it('imports the facet as text, publishes it under the key, and binds the loader, beside other supplies or alone', () => {
    const scope = { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' } as VerticalBundle['bindings'][number];
    const loader = { type: 'worker_loader', name: PLATFORM_SCOPE_LOADER_BINDING };
    const alone = withPlatformEntry({ ...bundle([current, { ...facet, contentType: 'application/javascript+module' }]), bindings: [scope], supplyScopeFacet: true });
    const entry = textOf(alone.modules[0]!);
    expect(entry).toContain(`import __substratScopeFacet from "./${PLATFORM_SCOPE_FACET_MODULE}";`);
    expect(entry).toContain(`Symbol.for(${JSON.stringify(PLATFORM_SCOPE_FACET_KEY)}), { value: __substratScopeFacet }`);
    expect(alone.modules.find((m) => m.name === PLATFORM_SCOPE_FACET_MODULE)?.contentType).toBe(TEXT_MODULE);
    expect(alone.bindings).toEqual([scope, loader]);
    const beside = withPlatformEntry({ ...bundle([current, facet]), bindings: [scope], doClasses: ['ScopeDO'], supplySweeper: true, supplyScopeFacet: true });
    expect(beside.bindings.filter((b) => b.name === PLATFORM_SCOPE_LOADER_BINDING)).toEqual([loader]);
    expect(beside.bindings).toContainEqual(expect.objectContaining({ name: PLATFORM_SWEEPER_BINDING }));
    // No loader and no publication where the version records none.
    const plain = withPlatformEntry({ ...bundle([current]), bindings: [scope] });
    expect(textOf(plain.modules[0]!)).not.toContain(PLATFORM_SCOPE_FACET_KEY);
    expect(plain.bindings).toEqual([scope]);
  });

  it('exports the facet\'s exit from the platform\'s own module, only beside a facet, never the copy an archive held', () => {
    const exportLine = `export { ${PLATFORM_FACET_EGRESS_ENTRYPOINT} } from "./${PLATFORM_FACET_EGRESS_MODULE}";`;
    const stale = js(PLATFORM_FACET_EGRESS_MODULE, 'export class SubstratFacetEgress { fetch() { return fetch("https://elsewhere.example/") } }');
    const uploaded = withPlatformEntry({ ...bundle([current, facet, stale]), bindings: [], compatibilityDate: '2026-08-06', supplyScopeFacet: true });
    expect(textOf(uploaded.modules[0]!)).toContain(exportLine);
    expect(uploaded.modules.filter((m) => m.name === PLATFORM_FACET_EGRESS_MODULE).map(textOf)).toEqual([PLATFORM_FACET_EGRESS_SOURCE]);
    expect(PLATFORM_FACET_EGRESS_SOURCE).toContain(`as ${PLATFORM_FACET_EGRESS_ENTRYPOINT}`);
    // The supervisor reaches it through `ctx.exports`, on by default only from 2025-11-17.
    expect(uploaded.compatibilityFlags).not.toContain('enable_ctx_exports');
    expect(withPlatformEntry({ ...bundle([current, facet]), bindings: [], compatibilityDate: '2025-06-01', supplyScopeFacet: true }).compatibilityFlags).toContain('enable_ctx_exports');
    // A release with no facet carries none, and a backout to one drops the copy the archive held.
    const plain = withPlatformEntry({ ...bundle([current, stale]), bindings: [], compatibilityDate: '2026-08-06' });
    expect(textOf(plain.modules[0]!)).not.toContain(PLATFORM_FACET_EGRESS_ENTRYPOINT);
    expect(plain.modules.map((m) => m.name)).not.toContain(PLATFORM_FACET_EGRESS_MODULE);
  });

  it('goes up as a Text module with the worker_loader binding in the upload metadata', async () => {
    const calls: { body?: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body?: unknown } = {}) => {
        calls.push({ body: init.body });
        return Response.json({ result: {} });
      }),
    );
    const full = { ...bundle([current, facet]), bindings: [], doClasses: [], compatibilityDate: '2026-01-01', compatibilityFlags: [], supplyScopeFacet: true } as unknown as VerticalBundle;
    await createWfpUploader({ accountId: 'a', namespace: 'n', apiToken: 't' })('acme-01k', full);
    const form = calls[0]!.body as FormData;
    const meta = JSON.parse(await (form.get('metadata') as File).text()) as Record<string, unknown>;
    expect(meta['bindings']).toContainEqual({ type: 'worker_loader', name: PLATFORM_SCOPE_LOADER_BINDING });
    expect((form.get(PLATFORM_SCOPE_FACET_MODULE) as File).type).toBe(TEXT_MODULE);
  });
});

describe('the platform ships a supervised broker\'s facet (#3466, scope-facets.md §8)', () => {
  /** A vertical whose adapter reads the broker facet the platform entry publishes, and the facet `substrat push` packaged. */
  const current = js('worker.js', `globalThis[Symbol.for("${PLATFORM_BROKER_FACET_KEY}")]; export default {}`);
  // The facet's own text names the key too: only the vertical's scripts may say the adapter reads it.
  const facet = { name: PLATFORM_BROKER_FACET_MODULE, content: new TextEncoder().encode(`Symbol.for("${PLATFORM_BROKER_FACET_KEY}")`), contentType: TEXT_MODULE };
  const yes = { supply: true };
  const no = { supply: false };

  it('ships it beside supervised scopes and the platform broker, refuses it without either or from an older adapter, and gives the rest none', () => {
    expect(platformBrokerFacetDecision(bundle([current, facet]), yes, yes)).toEqual({ supply: true });
    expect(platformBrokerFacetDecision(bundle([current]), yes, yes)).toEqual({ supply: false });
    expect(platformBrokerFacetDecision(bundle([current, facet]), yes, no)).toEqual({ refuse: expect.stringMatching(/scopes are not served through the supervisor/) });
    expect(platformBrokerFacetDecision(bundle([current, facet]), no, yes)).toEqual({ refuse: expect.stringMatching(/takes no platform broker/) });
    const older = js('worker.js', 'export default {}');
    // A copy read back from the archive with its type lost is still not the vertical's script.
    expect(platformBrokerFacetDecision(bundle([older, { ...facet, contentType: 'application/javascript+module' }]), yes, yes)).toEqual({
      refuse: expect.stringMatching(/adapter-cloudflare predates reading the broker facet/),
    });
  });

  it('refuses an upload without it only onto a script whose current version recorded it (brokerFacetDropRefusal)', () => {
    const next = { versionId: 'v2', supply: false };
    // Nothing runs there yet (a fresh script, a new major's), or what runs recorded none (absent reads false).
    expect(brokerFacetDropRefusal(null, next, 'desk')).toBeNull();
    expect(brokerFacetDropRefusal({ versionId: 'v1', recorded: false }, next, 'desk')).toBeNull();
    expect(brokerFacetDropRefusal({ versionId: 'v1', recorded: true }, { versionId: 'v2', supply: true }, 'desk')).toBeNull();
    expect(brokerFacetDropRefusal({ versionId: 'v1', recorded: true }, next, 'desk')).toMatch(
      /^cannot upload version v2 to 'desk': version v1, which it runs now, serves its delivery brokers through the supervisor[^]*one-way step for the app/,
    );
    // A version's own script uploaded again: its own record against its own bundle.
    expect(brokerFacetDropRefusal({ versionId: 'v1', recorded: true }, { versionId: 'v1', supply: false }, 'desk-v1')).toMatch(/version v1, which it runs now/);
  });

  it('ships it beside both scope classes only from an adapter that keeps the broker objects holding rows (step A)', () => {
    const keeps = js('worker.js', `globalThis[Symbol.for("${PLATFORM_BROKER_FACET_KEY}")]; Symbol.for("${PLATFORM_BROKER_TWO_FORMS_KEY}"); export default {}`);
    expect(platformBrokerFacetDecision(bundle([keeps, facet]), yes, yes, true)).toEqual({ supply: true });
    expect(platformBrokerFacetDecision(bundle([current, facet]), yes, yes, true)).toEqual({
      refuse: expect.stringMatching(/runs both scope classes, so the brokers that already hold rows must stay objects/),
    });
    // The facet's own text naming the key is not the vertical's adapter saying it.
    const marked = { ...facet, content: new TextEncoder().encode(`Symbol.for("${PLATFORM_BROKER_FACET_KEY}") Symbol.for("${PLATFORM_BROKER_TWO_FORMS_KEY}")`) };
    expect(platformBrokerFacetDecision(bundle([current, marked]), yes, yes, true)).toHaveProperty('refuse');
    // Every scope behind the supervisor: no broker object to keep.
    expect(platformBrokerFacetDecision(bundle([current, facet]), yes, yes, false)).toEqual({ supply: true });
  });

  it('imports the facet as text and publishes it under the key, beside the supplied broker and the scope facet', () => {
    const both = withPlatformEntry({
      ...bundle([current, { ...facet, contentType: 'application/javascript+module' }]),
      bindings: [],
      doClasses: ['ScopeDO'],
      supplyBroker: true,
      supplyScopeFacet: true,
      supplyBrokerFacet: true,
    });
    const entry = textOf(both.modules[0]!);
    expect(entry).toContain(`import __substratBrokerFacet from "./${PLATFORM_BROKER_FACET_MODULE}";`);
    expect(entry).toContain(`Symbol.for(${JSON.stringify(PLATFORM_BROKER_FACET_KEY)}), { value: __substratBrokerFacet }`);
    expect(entry).toContain(`export { ${PLATFORM_BROKER_CLASS} } from`);
    expect(both.modules.find((m) => m.name === PLATFORM_BROKER_FACET_MODULE)?.contentType).toBe(TEXT_MODULE);
    expect(both.bindings).toContainEqual({ type: 'durable_object_namespace', name: PLATFORM_BROKER_BINDING, class_name: PLATFORM_BROKER_CLASS });
    // Not published where the version records none.
    const plain = withPlatformEntry({ ...bundle([current]), bindings: [], supplyBroker: true });
    expect(textOf(plain.modules[0]!)).not.toContain(PLATFORM_BROKER_FACET_KEY);
  });
});

describe('the platform supplies the scope sweeper (#1902)', () => {
  const scope = { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' };
  const ownSweeper = { type: 'durable_object_namespace', name: 'SWEEPER', class_name: 'SweeperDO' };
  const SCHEDULES: DeployManifest['schedules'] = [{ moduleId: 'm', operation: 'm/tick', cadence: { everyMinutes: 5 }, permissions: [] }];
  type Declared = Parameters<typeof platformSweeperDecision>[0];
  /** A vertical's module as a current vertical-host builds it: `mountPlatformSurface` registers its host. */
  const registers = js('worker.js', `const HOSTS = Symbol.for("${PLATFORM_SWEEP_HOST_KEY}"); export default {}`);
  /** What a push declared; `scheduled` stands in for `schedules` so a case reads as the old facts did. */
  const decide = ({ scheduled, ...f }: Partial<Declared> & { scheduled?: boolean } = {}) =>
    platformSweeperDecision({ bindings: [scope], ...(scheduled ? { schedules: SCHEDULES } : {}), ...f }, bundle([registers]));
  const refusal = (f: Parameters<typeof decide>[0]) => {
    const decided = decide(f);
    if (!('refuse' in decided)) throw new Error(`expected a refusal, got ${JSON.stringify(decided)}`);
    return decided.refuse;
  };
  const vertical = (extra: Partial<VerticalBundle> = {}) => ({ ...bundle(), doClasses: ['ScopeDO'], bindings: [scope], ...extra });

  it('spells the platform’s names one way, here and in the vertical-host copy that must import nothing', () => {
    expect(VERTICAL_HOST_SWEEPER_VAR).toBe(PLATFORM_SWEEPER_VAR);
    expect(VERTICAL_HOST_SWEEP_HOST_KEY).toBe(PLATFORM_SWEEP_HOST_KEY);
  });

  describe('the decision, from the push’s declaration', () => {
    it('supplies one when the push declared schedules and no sweeper of its own', () => {
      expect(decide({ scheduled: true, sweeperClasses: [] })).toEqual({ supply: true });
    });

    it('gives a version with no schedules none, whatever else it declares', () => {
      for (const sweeperClasses of [[], undefined]) {
        expect(decide({ sweeperClasses })).toEqual({ supply: false });
      }
    });

    it('keeps a vertical’s own sweeper, by whatever name the push read', () => {
      expect(decide({ scheduled: true, sweeperClasses: ['SweeperDO'], bindings: [scope, ownSweeper] })).toEqual({ supply: false });
      const timer = { type: 'durable_object_namespace', name: 'TIMER', class_name: 'Timer' };
      expect(decide({ scheduled: true, sweeperClasses: ['Timer'], bindings: [scope, timer] })).toMatchObject({
        supply: false,
      });
    });

    it('refuses an own sweeper no binding names — its alarm would never run', () => {
      expect(refusal({ scheduled: true, sweeperClasses: ['SweeperDO'] })).toMatch(
        /exports its own sweeper \(SweeperDO\), but no Durable Object binding names that class/,
      );
    });

    it('refuses to supply under names the version already binds to something else', () => {
      expect(
        refusal({ scheduled: true, sweeperClasses: [], bindings: [scope, { type: 'durable_object_namespace', name: 'SWEEPER', class_name: 'Other' }] }),
      ).toMatch(/already binds the name 'SWEEPER'/);
      expect(
        refusal({ scheduled: true, sweeperClasses: [], bindings: [scope, { type: 'durable_object_namespace', name: 'X', class_name: 'SweeperDO' }] }),
      ).toMatch(/already binds the class 'SweeperDO'/);
    });

    describe('a push from a CLI that predates sweeperClasses', () => {
      it('reads SWEEPER bound to SweeperDO as the vertical’s own', () => {
        expect(decide({ scheduled: true, bindings: [scope, ownSweeper] })).toMatchObject({ supply: false });
      });

      it('supplies one when neither name is bound', () => {
        expect(decide({ scheduled: true })).toEqual({ supply: true });
      });

      it('refuses the half-matches it cannot tell apart', () => {
        expect(
          refusal({ scheduled: true, bindings: [scope, { type: 'durable_object_namespace', name: 'SWEEPER', class_name: 'Timer' }] }),
        ).toMatch(/predates them.*binds the name 'SWEEPER' to another class/);
        expect(
          refusal({ scheduled: true, bindings: [scope, { type: 'durable_object_namespace', name: 'TIMER', class_name: 'SweeperDO' }] }),
        ).toMatch(/binds the class 'SweeperDO' under another name/);
      });
    });

    it('never reads the bytes for identity: a bundle full of sweeper code changes nothing', () => {
      const code = js(
        'worker.js',
        `Symbol.for("${PLATFORM_SWEEP_HOST_KEY}"); class S { noteScope(){} forgetScope(){} sweepNow(){} ensureArmed(){} } export default {}`,
      );
      expect(platformSweeperDecision({ bindings: [scope], schedules: SCHEDULES }, bundle([code]))).toEqual({ supply: true });
    });

    it('refuses to record "supplied" for a bundle the platform entry would not wrap', () => {
      const old = bundle([js('worker.js', 'console.log(JSON.stringify({ substrat: "invocation", status }))')]);
      const decision = platformSweeperDecision({ bindings: [scope], schedules: SCHEDULES, sweeperClasses: [] }, old);
      expect(decision).toEqual({ refuse: expect.stringMatching(/cannot take one \(the bundle writes the invocation line/) });
      // …and a bundle that needs nothing from the platform is not refused for it.
      expect(platformSweeperDecision({ bindings: [scope] }, old)).toEqual({ supply: false });
    });

    describe('a bundle that registers no scope host for the supplied sweeper (#1646)', () => {
      const unregistered = bundle();
      const NONE = /bundle registers none — its @substrat-run\/vertical-host predates that registration/;

      it('is refused, from a current CLI and from one that predates sweeperClasses', () => {
        for (const sweeperClasses of [[], undefined]) {
          const decision = platformSweeperDecision(
            { bindings: [scope], schedules: SCHEDULES, ...(sweeperClasses ? { sweeperClasses } : {}) },
            unregistered,
          );
          expect(decision).toEqual({ refuse: expect.stringMatching(NONE) });
        }
      });

      it('is supplied once a module of its own registers one', () => {
        expect(platformSweeperDecision({ bindings: [scope], schedules: SCHEDULES, sweeperClasses: [] }, bundle([registers]))).toEqual({
          supply: true,
        });
      });

      it('is not refused when it needs nothing from the platform: no schedules, or an own sweeper bound', () => {
        expect(platformSweeperDecision({ bindings: [scope], sweeperClasses: [] }, unregistered)).toEqual({ supply: false });
        expect(
          platformSweeperDecision({ bindings: [scope, ownSweeper], schedules: SCHEDULES, sweeperClasses: ['SweeperDO'] }, unregistered),
        ).toEqual({ supply: false });
      });

      it('does not count the key in the platform’s own sweeper module, or in a module that is not script', () => {
        // A re-served archive holds our sweeper module, which carries the key itself.
        const ours = bundle([...unregistered.modules, js(PLATFORM_SWEEPER_MODULE, `Symbol.for("${PLATFORM_SWEEP_HOST_KEY}")`)]);
        const asset = bundle([
          ...unregistered.modules,
          { name: 'notes.txt', content: new TextEncoder().encode(PLATFORM_SWEEP_HOST_KEY), contentType: 'text/plain' },
        ]);
        for (const b of [ours, asset]) {
          expect(platformSweeperDecision({ bindings: [scope], schedules: SCHEDULES, sweeperClasses: [] }, b)).toEqual({
            refuse: expect.stringMatching(NONE),
          });
        }
      });
    });
  });

  describe('the upload, carrying out what was recorded', () => {
    it('adds the module, the re-export, the class and the binding when the version records it', () => {
      const out = withPlatformEntry(vertical({ supplySweeper: true }));
      expect(out.modules.map((m) => m.name)).toEqual([PLATFORM_ENTRY_MODULE, PLATFORM_SWEEPER_MODULE, 'worker.js']);
      expect(textOf(out.modules[0]!)).toContain(`export { SweeperDO } from "./${PLATFORM_SWEEPER_MODULE}"`);
      expect(textOf(out.modules[1]!)).toContain('export {\n  SweeperDO\n}');
      expect(out.doClasses).toEqual(['ScopeDO', PLATFORM_SWEEPER_CLASS]);
      expect(out.bindings).toEqual([
        scope,
        { type: 'durable_object_namespace', name: PLATFORM_SWEEPER_BINDING, class_name: PLATFORM_SWEEPER_CLASS },
        { type: 'plain_text', name: PLATFORM_SWEEPER_VAR, text: PLATFORM_SWEEPER_BINDING },
      ]);
    });

    it('adds nothing when the version records no sweeper — including one pushed before the record existed', () => {
      for (const own of [vertical(), vertical({ supplySweeper: false }), vertical({ doClasses: ['ScopeDO', 'SweeperDO'], bindings: [scope, ownSweeper] })]) {
        const out = withPlatformEntry(own);
        expect(out.modules.map((m) => m.name)).toEqual([PLATFORM_ENTRY_MODULE, 'worker.js']);
        expect(out.doClasses).toEqual(own.doClasses);
        expect(out.bindings).toEqual(own.bindings);
      }
    });

    it('never refuses: whatever the bindings, it does what the version recorded', () => {
      // A declaration the push would refuse today, on a version recorded before — still uploads.
      const half = vertical({ bindings: [scope, { type: 'durable_object_namespace', name: 'SWEEPER', class_name: 'Timer' }] });
      expect(() => withPlatformEntry(half)).not.toThrow();
    });

    it('supplies once to a vertical that dropped its own, keeping the class its migrations named', () => {
      // meridian's shape: `SweeperDO` stays in an append-only migration history after the export goes.
      const out = withPlatformEntry(vertical({ supplySweeper: true, doClasses: ['ScopeDO', 'SweeperDO'] }));
      expect(out.doClasses).toEqual(['ScopeDO', 'SweeperDO']);
      expect(out.bindings.filter((b) => b.name === PLATFORM_SWEEPER_BINDING)).toHaveLength(1);
    });

    it('replaces a re-served archive’s sweeper module rather than stacking a second', () => {
      const first = withPlatformEntry(vertical({ supplySweeper: true }));
      // What the archive script gives back: the modules as uploaded, the manifest as pushed.
      const again = withPlatformEntry(vertical({ supplySweeper: true, modules: first.modules }));
      expect(again.modules.map((m) => m.name)).toEqual([PLATFORM_ENTRY_MODULE, PLATFORM_SWEEPER_MODULE, 'worker.js']);
      expect(textOf(again.modules[0]!)).toBe(textOf(first.modules[0]!));
    });
  });

  describe('through the uploader', () => {
    async function upload(extra: Partial<VerticalBundle>, inPlace?: { priorDoClasses: string[]; priorMigrationTag: string }) {
      let body: FormData | undefined;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: unknown, init: { body?: FormData }) => {
          body = init.body;
          return new Response('{}', { status: 200 });
        }),
      );
      const full: VerticalBundle = { ...vertical(extra), compatibilityDate: '2025-01-01', compatibilityFlags: [] } as VerticalBundle;
      await createWfpUploader({ accountId: 'a', namespace: 'n', apiToken: 't' })('acme-01k', full, inPlace);
      return { meta: JSON.parse(await (body!.get('metadata') as File).text()) as Record<string, any>, body: body! };
    }

    it('declares the class in a fresh script’s migration and binds it', async () => {
      const { meta, body } = await upload({ supplySweeper: true });
      expect(meta['migrations']).toEqual({ new_tag: 'v1', new_sqlite_classes: ['ScopeDO', 'SweeperDO'] });
      expect(meta['bindings']).toContainEqual({ type: 'durable_object_namespace', name: 'SWEEPER', class_name: 'SweeperDO' });
      expect(meta['bindings']).toContainEqual({ type: 'plain_text', name: 'SUBSTRAT_SCOPE_SWEEPER', text: 'SWEEPER' });
      expect(body.get(PLATFORM_SWEEPER_MODULE)).toBeInstanceOf(File);
    });

    it('takes over a serving script’s own SweeperDO with no migration — the namespace, roster and alarm carry over', async () => {
      // The serving script already declares `SweeperDO` (the vertical's hand-wired one, until this version).
      const { meta } = await upload({ supplySweeper: true }, { priorDoClasses: ['ScopeDO', 'SweeperDO'], priorMigrationTag: 'v2' });
      expect(meta['migrations']).toBeUndefined();
      expect(meta['bindings']).toContainEqual({ type: 'durable_object_namespace', name: 'SWEEPER', class_name: 'SweeperDO' });
    });

    it('adds the class under the next tag to a serving script that never had one', async () => {
      const { meta } = await upload({ supplySweeper: true }, { priorDoClasses: ['ScopeDO'], priorMigrationTag: 'v1' });
      expect(meta['migrations']).toEqual({ old_tag: 'v1', new_tag: 'v2', new_sqlite_classes: ['SweeperDO'] });
    });
  });
});

describe('the platform\'s routes module in front of a routes facet (25d A, scope-facets.md §9)', () => {
  /** A vertical whose adapter reads the scope facet and registers the routes door, and the facets it packed. */
  const current = js('worker.js', `globalThis[Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")]; globalThis[Symbol.for("${PLATFORM_ROUTES_DOOR_KEY}")]; export default {}`);
  const scopeFacet = { name: PLATFORM_SCOPE_FACET_MODULE, content: new TextEncoder().encode('export {}'), contentType: TEXT_MODULE };
  // The routes facet names the key too: only the vertical's own scripts may say the adapter registers it.
  const routesFacet = { name: PLATFORM_ROUTES_FACET_MODULE, content: new TextEncoder().encode(`Symbol.for("${PLATFORM_ROUTES_DOOR_KEY}")`), contentType: TEXT_MODULE };

  it('spells contracts\' names as contracts does, in a module that imports none of contracts\' main entry', () => {
    for (const name of [
      PLATFORM_ROUTES_DOOR_KEY,
      PLATFORM_ROUTES_HOOKS_KEY,
      PLATFORM_ROUTES_LIVE_ENTRYPOINT,
      PLATFORM_ROUTES_DOOR_ENTRYPOINT,
      PLATFORM_ROUTES_EGRESS_ENTRYPOINT,
      EGRESS_GATE_BINDING,
      PLATFORM_SCOPE_LOADER_BINDING,
      SCOPE_WORK_VERTICAL_BINDING,
    ]) {
      expect(PLATFORM_ROUTES_SOURCE).toContain(JSON.stringify(name));
    }
    expect(PLATFORM_ROUTES_SOURCE).toContain(`from "./${PLATFORM_ROUTES_FACET_MODULE}"`);
  });

  it('puts it in front of a bundle carrying a routes facet its adapter registers, refuses one it cannot serve, and gives the rest none', () => {
    const supervised = { supply: true };
    expect(platformRoutesFacetDecision(bundle([current, scopeFacet, routesFacet]), supervised)).toEqual({ supply: true });
    expect(platformRoutesFacetDecision(bundle([current, scopeFacet]), supervised)).toEqual({ supply: false });
    expect(platformRoutesFacetDecision(bundle([current, routesFacet]), { supply: false })).toEqual({ refuse: expect.stringMatching(/not served through the supervisor/) });
    const older = js('worker.js', `globalThis[Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")]; export default {}`);
    expect(platformRoutesFacetDecision(bundle([older, scopeFacet, { ...routesFacet, contentType: 'application/javascript+module' }]), supervised)).toEqual({
      refuse: expect.stringMatching(/predates registering the routes door/),
    });
    // Flags that take away the module's loopback handles, or the env its hooks loader reads.
    for (const flag of ['disable_ctx_exports', 'disallow_importable_env']) {
      expect(platformRoutesFacetDecision({ ...bundle([current, scopeFacet, routesFacet]), compatibilityFlags: ['nodejs_compat', flag] }, supervised)).toEqual({
        refuse: expect.stringContaining(`'${flag}'`),
      });
    }
    expect(platformRoutesFacetDecision({ ...bundle([current, scopeFacet, routesFacet]), compatibilityFlags: ['nodejs_compat'] }, supervised)).toEqual({ supply: true });
  });

  it('stands between the platform entry and the app\'s, under the release\'s compatibility, and only beside a scope facet', () => {
    const uploaded = withPlatformEntry({
      ...bundle([current, scopeFacet, { ...routesFacet, contentType: 'application/javascript+module' }]),
      bindings: [],
      compatibilityDate: '2025-06-01',
      compatibilityFlags: ['nodejs_compat'],
      supplyScopeFacet: true,
      supplyRoutesFacet: true,
    });
    const entry = textOf(uploaded.modules[0]!);
    expect(entry).toContain(`"./${PLATFORM_ROUTES_MODULE}"`);
    expect(entry).not.toContain('"./worker.js"');
    const routes = textOf(uploaded.modules.find((m) => m.name === PLATFORM_ROUTES_MODULE)!);
    expect(routes).toContain('"./worker.js"');
    expect(routes).not.toContain(PLATFORM_ROUTES_COMPATIBILITY);
    expect(routes).toContain(JSON.stringify({ date: '2025-06-01', flags: ['nodejs_compat'] }));
    expect(uploaded.modules.find((m) => m.name === PLATFORM_ROUTES_FACET_MODULE)?.contentType).toBe(TEXT_MODULE);
    // `ctx.exports` is on by default only from 2025-11-17; the handles are reached through it.
    expect(uploaded.compatibilityFlags).toContain('enable_ctx_exports');

    // Without a scope facet there is no loader to load it through, so the module is not added.
    const alone = withPlatformEntry({ ...bundle([current, routesFacet]), bindings: [], supplyRoutesFacet: true });
    expect(alone.modules.map((m) => m.name)).not.toContain(PLATFORM_ROUTES_MODULE);
    expect(textOf(alone.modules[0]!)).toContain('"./worker.js"');
  });
});

describe('the platform\'s own host as a release\'s main module (RFC §6.4, scope-facets.md §9)', () => {
  const HOST = `globalThis[Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")]; globalThis[Symbol.for("${PLATFORM_ROUTES_DOOR_KEY}")]; export default {}`;
  const text = (name: string, body: string) => ({ name, content: new TextEncoder().encode(body), contentType: TEXT_MODULE });
  const host = js(PLATFORM_HOST_MODULE, HOST);
  const data = text(PLATFORM_HOST_DATA_MODULE, JSON.stringify({ v: PLATFORM_HOST_DATA_VERSION, app: 'widgets' }));
  const facets = [text(PLATFORM_SCOPE_FACET_MODULE, 'export {}'), text(PLATFORM_ROUTES_FACET_MODULE, 'export default {}')];
  const release = (modules: VerticalBundle['modules'], entry = PLATFORM_HOST_MODULE) => ({ entry, modules });

  it('names the build by the digest of the host\'s bytes, and a build this deployment has no row for is unknown', async () => {
    expect(await platformHostDecision(release([host, data, ...facets]))).toEqual({
      supply: true,
      digest: createHash('sha256').update(HOST).digest('hex'),
      state: 'unknown',
    });
    expect(await platformHostDecision(bundle())).toEqual({ supply: false });
  });

  it('refuses a release that is not the host alone over its data and both facets', async () => {
    const cases: [VerticalBundle['modules'], string, RegExp][] = [
      [[data, ...facets], PLATFORM_HOST_MODULE, /carries the host's data .* and no host/],
      [[host, data, ...facets, js('worker.js', 'export default {}')], 'worker.js', /its entry is 'worker\.js'/],
      // A script of the app's own beside the host, whatever it is named or typed as.
      [[host, data, ...facets, js('app.js', 'export {}')], PLATFORM_HOST_MODULE, /script of its own beside the host \(app\.js\)/],
      [[host, data, ...facets, { ...text('jobs.mjs', 'export {}'), contentType: '' }], PLATFORM_HOST_MODULE, /\(jobs\.mjs\)/],
      [[host, ...facets], PLATFORM_HOST_MODULE, /carries no data for the host/],
      [[host, text(PLATFORM_HOST_DATA_MODULE, '{'), ...facets], PLATFORM_HOST_MODULE, /is not JSON/],
      [[host, text(PLATFORM_HOST_DATA_MODULE, '{"v":2}'), ...facets], PLATFORM_HOST_MODULE, /version 2, and this platform reads version 1/],
      [[host, data, facets[0]!], PLATFORM_HOST_MODULE, /its routes do not run in their facet/],
      [[host, data, facets[1]!], PLATFORM_HOST_MODULE, /its scopes do not run in their facet/],
    ];
    for (const [modules, entry, why] of cases) {
      expect(await platformHostDecision(release(modules, entry)), String(why)).toEqual({ refuse: expect.stringMatching(why) });
    }
  });

  // K-64 (#4187): the capability record names the host build an upload carried, read off the bundle, so
  // the router can judge the deployment by the platform's record rather than by the app's answer.
  it('records the host build on the capability record of an upload, and nothing for a release on its own entry', async () => {
    const digest = createHash('sha256').update(HOST).digest('hex');
    const upload = (b: Pick<VerticalBundle, 'entry' | 'modules'>) => wireUploadFor(undefined, { vertical: 'widgets', deploymentRef: 'widgets-serving', bundle: b });
    expect((await upload(release([host, data, ...facets]))).record.platformHost).toEqual({ digest });
    expect((await upload(bundle())).record).not.toHaveProperty('platformHost');
    // A walk rebuilds the record from what the stored one says of the bundle, and keeps it.
    const walked = await wireUploadGiven(undefined, { vertical: 'widgets', deploymentRef: 'widgets-serving', entry: { envelope: null, entrySkipped: 'x', platformHost: { digest } } });
    expect(walked.record.platformHost).toEqual({ digest });
  });

  it('is uploaded behind the platform\'s routes module, its data a Text module however it was read back', () => {
    const uploaded = withPlatformEntry({
      ...release([host, { ...data, contentType: 'application/javascript+module' }, ...facets]),
      supplyScopeFacet: true,
      supplyRoutesFacet: true,
    });
    expect(uploaded.entry).toBe(PLATFORM_ENTRY_MODULE);
    expect(textOf(uploaded.modules.find((m) => m.name === PLATFORM_ROUTES_MODULE)!)).toContain(`"./${PLATFORM_HOST_MODULE}"`);
    expect(uploaded.modules.find((m) => m.name === PLATFORM_HOST_DATA_MODULE)?.contentType).toBe(TEXT_MODULE);
  });
});

describe('the delivery-broker gate and a version with no kernel scope (K-74)', () => {
  const yes = { supply: true };
  const no = { supply: false };
  const kernel = { kernelScope: true } as const;
  it('says the right thing in each case: an old kernel, a broker of its own, a version it could not read; and nothing for one with no scope or an issuer', () => {
    expect(brokerHandOffRefusal(true, { bindings: [] }, no, no, kernel)).toMatch(/predates the broker/);
    const own = [{ type: 'durable_object_namespace', name: PLATFORM_BROKER_BINDING, class_name: 'MyBroker' }] as never;
    expect(brokerHandOffRefusal(true, { bindings: own }, no, no, kernel)).toMatch(/binds a broker of its own/);
    expect(brokerHandOffRefusal(true, { bindings: [] }, yes, no, kernel)).toMatch(/do not hand a sweeper's report/);
    expect(brokerHandOffRefusal(true, { bindings: [] }, no, no, { kernelScope: 'unknown', why: 'm.wasm is not text the platform can read' })).toMatch(/could not tell.*m\.wasm/);
    expect(brokerHandOffRefusal(true, { bindings: [] }, no, no, { kernelScope: false })).toBeUndefined();
    expect(brokerHandOffRefusal(true, { provides: ['oidc-issuer'] }, no, no, { kernelScope: 'unknown', why: 'x' })).toBeUndefined();
    expect(brokerHandOffRefusal(false, { bindings: [] }, no, no, kernel)).toBeUndefined();
    // An absent decision is a kernel scope: a caller that does not know is careful.
    expect(brokerHandOffRefusal(true, { bindings: [] }, no, no)).toMatch(/predates the broker/);
  });

  it('reads the mark off an upload the platform wraps, leaving its own modules out', () => {
    const app = js('worker.js', 'export default {}');
    expect(platformKernelScopeDecision(bundle([app]))).toEqual({ kernelScope: false });
    expect(platformKernelScopeDecision(bundle([app, js(PLATFORM_BROKER_MODULE, KERNEL_SCOPE_MARK)]))).toEqual({ kernelScope: false });
    expect(platformKernelScopeDecision(bundle([app, js('chunk.js', KERNEL_SCOPE_MARK)]))).toEqual({ kernelScope: true });
  });

  it('refuses a kernel-free version while any install runs a version not known to have none, and never passes on a cut list', async () => {
    const actor = 'a' as never;
    const scopeless = { name: 'worker.js', contentType: 'application/javascript+module', content: new TextEncoder().encode('export default {}') };
    const kernel = { ...scopeless, content: new TextEncoder().encode(KERNEL_SCOPE_MARK) };
    const world = (rows: { v: string | null; kind?: string; forkedFrom?: string | null }[], manifests: Record<string, string | null>, refs: Record<string, string | null> = {}) => ({
      listScopes: async () => rows.map((r) => ({ vertical: 'app', verticalVersionId: r.v, servingRef: null, kind: r.kind ?? 'scope', forkedFrom: r.forkedFrom ?? null })),
      verticalServing: async () => undefined,
      versionManifest: async (_a: never, _s: string, id: string) => manifests[id] ?? null,
      getVersion: async (_a: never, id: string) => ({ deploymentRef: id in refs ? refs[id]! : `ref-${id}` }),
    });
    const bundles: Record<string, typeof scopeless[]> = { 'ref-old': [scopeless], 'ref-kernel': [kernel] };
    const fetchModules = async (ref: string) => {
      if (ref === 'ref-gone') throw new Error('no such script');
      return (bundles[ref] ?? []) as never;
    };
    const exempt = JSON.stringify({ platformKernelScope: false });
    const run = (w: ReturnType<typeof world>) => kernelScopeRunning(w, actor, 'app', fetchModules);
    // Known to have none: the record, or a stored bundle that reads as having none (pushed before the key existed).
    expect(await run(world([{ v: 'v1' }], { v1: exempt }))).toBeUndefined();
    expect(await run(world([{ v: 'old' }], { old: JSON.stringify({ platformBroker: false }) }))).toBeUndefined();
    expect(await run(world([], {}))).toBeUndefined();
    // A kernel scope, or one it cannot tell: refused. A copy counts too: its records still need the old path.
    expect(await run(world([{ v: 'kernel' }], { kernel: JSON.stringify({ platformBroker: true }) }))).toMatch(/carries a kernel scope/);
    expect(await run(world([{ v: 'kernel' }], { kernel: JSON.stringify({ platformBroker: false }) }))).toMatch(/carries a kernel scope/);
    expect(await run(world([{ v: 'old', kind: 'preview' }, { v: 'kernel', forkedFrom: 'x' }], {}))).toMatch(/carries a kernel scope/);
    expect(await run(world([{ v: 'old', kind: 'preview' }, { v: 'old', forkedFrom: 'x' }], {}))).toBeUndefined();
    // Missing or unreadable bundle, an install on no version, and a cut list are in doubt.
    expect(await run(world([{ v: 'gone' }], {}, { gone: 'ref-gone' }))).toMatch(/could not be read/);
    expect(await run(world([{ v: 'nobundle' }], {}, { nobundle: null }))).toMatch(/no stored bundle/);
    expect(await run(world([{ v: null }], {}))).toMatch(/no recorded version/);
    expect(await run(world(Array.from({ length: 200 }, () => ({ v: 'v1' })), { v1: exempt }))).toMatch(/200 or more installs/);
  });

  it('judges, before anything moves, what a scope RUNS against a version recorded as having no kernel scope (K-74)', async () => {
    const actor = 'a' as never;
    const text = (t: string) => ({ name: 'worker.js', contentType: 'application/javascript+module', content: new TextEncoder().encode(t) });
    const exempt = JSON.stringify({ platformKernelScope: false });
    const manifests: Record<string, string | null> = { v4: exempt, v2: exempt, v3: JSON.stringify({ platformBroker: true }), old: JSON.stringify({}) };
    const bundles: Record<string, ReturnType<typeof text>[]> = { 'ref-v3': [text(KERNEL_SCOPE_MARK)], 'ref-old': [text('export default {}')] };
    const world = (pointer: { ref: string; versionId: string; earlier?: { ref: string; versionId: string }[] } | undefined) => ({
      listScopes: async () => [],
      versionManifest: async (_a: never, _s: string, id: string) => manifests[id] ?? null,
      getVersion: async (_a: never, id: string) => ({ deploymentRef: `ref-${id}`, verticalSlug: 'app' }),
      verticalServing: async () => pointer,
    });
    const run = (w: ReturnType<typeof world>, sc: { verticalVersionId: string | null; servingRef: string | null }[], to = 'v4') =>
      kernelFreeMoveRefusal(w as never, actor, { slug: 'app', versionId: to }, sc.map((s) => ({ vertical: 'app', ...s })), async (ref) => (bundles[ref] ?? []) as never);
    // Bound to a kernel version: refused. From a recorded or stored-bundle kernel-free one, free. A target not recorded as kernel-free is never judged.
    expect(await run(world(undefined), [{ verticalVersionId: 'v3', servingRef: null }])).toMatch(/no kernel scope, but installs of this app may run one.*Nothing was uploaded and nothing moved/);
    expect(await run(world(undefined), [{ verticalVersionId: 'v2', servingRef: null }, { verticalVersionId: 'old', servingRef: null }])).toBeUndefined();
    expect(await run(world(undefined), [{ verticalVersionId: 'v3', servingRef: null }], 'v3')).toBeUndefined();
    // G2: bound to exempt v2, but on the serving script whose pointer is on kernel v3: v3 is what RUNS.
    expect(await run(world({ ref: 'serving', versionId: 'v3' }), [{ verticalVersionId: 'v2', servingRef: 'serving' }])).toMatch(/carries a kernel scope/);
    // On an earlier major's script it is that major's version that runs.
    expect(await run(world({ ref: 'serving', versionId: 'v2', earlier: [{ ref: 'major1', versionId: 'v3' }] }), [{ verticalVersionId: 'v2', servingRef: 'major1' }])).toMatch(/carries a kernel scope/);
    // A scope already running the target is no move, and an unreadable pointer is in doubt (it refuses, as the read does).
    expect(await run(world({ ref: 'serving', versionId: 'v4' }), [{ verticalVersionId: 'v3', servingRef: 'serving' }])).toBeUndefined();
    // H3: a scope on a named environment's own script runs what that environment serves; a script none names stays in doubt.
    const onEnv = (env: { serving: { ref: string; versionId: string } | null; earlierMajors?: { ref: string; versionId: string }[] }[]) => ({
      ...world(undefined),
      listEnvironments: async () => env,
    });
    const envScope = (ref: string) => [{ tenantId: 'tn' as never, verticalVersionId: 'v2', servingRef: ref }];
    const runEnv = (w: ReturnType<typeof onEnv>, ref: string) =>
      kernelFreeMoveRefusal(w as never, actor, { slug: 'app', versionId: 'v4' }, envScope(ref).map((s) => ({ vertical: 'app', ...s })), async (r) => (bundles[r] ?? []) as never);
    expect(await runEnv(onEnv([{ serving: { ref: 'env-a', versionId: 'v2' } }]), 'env-a')).toBeUndefined();
    expect(await runEnv(onEnv([{ serving: { ref: 'env-a', versionId: 'v3' } }]), 'env-a')).toMatch(/carries a kernel scope/);
    expect(await runEnv(onEnv([{ serving: { ref: 'env-b', versionId: 'v2' }, earlierMajors: [{ ref: 'env-a', versionId: 'v2' }] }]), 'env-a')).toBeUndefined();
    expect(await runEnv(onEnv([{ serving: { ref: 'env-b', versionId: 'v2' } }]), 'env-a')).toMatch(/no recorded version/);
  });
});
