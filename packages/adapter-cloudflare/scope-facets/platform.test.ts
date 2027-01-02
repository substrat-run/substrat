/**
 * #3466 (broker RFC §6.2): a supervised scope's platform switches reach its facet with each call,
 * and what reaches out goes through the supervisor, pinned to this scope. In local workerd, through
 * the platform's own `CloudflareScopeHost`, against a real delivery broker, a real scope sweeper, and
 * a control plane this suite answers itself (`PlatformScopeDO`, fixture/worker.ts).
 *
 * What it holds:
 *   - the facet holds the switches and a handle, and never the secret, the origin or a binding;
 *   - the K-69 kick leaves from the supervisor, with the secret the facet never saw;
 *   - a commit hands off to the broker of the scope's own (tenant, app);
 *   - purges due by event run through the sweeper the supervisor asks, behind its roster;
 *   - every request for another tenant's or scope's work is refused, and so is this scope's own
 *     until the platform's own call has pinned its tenant;
 *   - the broker's environment is pinned too: none until the control plane confirms one in its
 *     answer to the supervisor's own kick (production's from the start only where the scope hands off
 *     on every commit with no control plane), and a facet naming any other is refused;
 *   - in a standalone script, a commit whose handoff ran before that pin (the pinning call's own) is
 *     handed off once by the existing durable alarm after it, across a reset, and never where the pin
 *     cannot be established. A provision pins, so this is a scope provisioned before one did (`unpinned`).
 *
 * Every scope is fresh: storage carries across `it`s in this pool.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEV_NODE_SCOPE_ID,
  DEV_NODE_TENANT_ID,
  isUndecodablePlatformRequest,
  LOCAL_SERVE_MARKER,
  principalId,
  scopeId,
  tenantId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts/wire-headers';
import { brokerName, ulid, type BrokerCountDay, type HandoffMarks } from '@substrat-run/kernel';
import type { HandoffState } from '../src/delivery-handoff.js';
import { SCOPE_RPC_METHODS } from '../src/scope-facets.js';
import { BROKER_GUARD_CLEARED_BY, localServeStandalone, type ScopeSupervisorEnv } from '../src/scope-supervisor-do.js';
import { SCOPE_SWEEPER_NAME, type ScopeSweeperDo } from '../src/scope-sweeper-do.js';
import type { WakeKick } from '../src/scope-wake.js';
import { OWNER_ROLE_KEY } from './fixture/module.js';
import type { Walked } from './fixture/walk.js';
import { PLATFORM_ROLES } from './fixture/platform-module.js';
import {
  PLATFORM_APP,
  PLATFORM_CONTROL_PLANE_URL,
  PLATFORM_FIXTURE_SECRET,
  platformHost,
  type FixtureEnv,
} from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
const host = platformHost(e.PLATFORM_SCOPE);

interface Reach {
  envKeys: string[];
  ambientEnvKeys: string[];
  switches: unknown;
  handle: boolean;
}
interface PlatformStub {
  reach(): Promise<Reach>;
  walk(): Promise<{ walked: Walked; handleNames: string[]; handleCalls: Record<string, string> }>;
  misuse(tenantId: string, scopeId: string, other: string): Promise<{ what: string; error: string | null }[]>;
  wakeNow(): Promise<boolean>;
  wakeWithout(gone: 'intents' | 'events'): Promise<void>;
  wakeDue(): Promise<{ intents?: number; events?: number }>;
  backdate(binId: string, days: number): Promise<boolean>;
  purgeAlarm(): Promise<{ notBefore?: number } | null>;
  brokerAt(environment: string | null, tenantId: string, scopeId: string): Promise<string | null>;
  brokerAsk(method: 'marks' | 'handOff', tenantId: string, scopeId: string): Promise<{ value: unknown; error: string | null }>;
  handoffNow(): Promise<{ state: HandoffState | null; events: number }>;
}
const stubIn = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s)) as DurableObjectStub & PlatformStub;
const stub = (s: ScopeId) => stubIn(e.PLATFORM_SCOPE, s);
const sweeper = () => e.FACET_SWEEPER.get(e.FACET_SWEEPER.idFromName(SCOPE_SWEEPER_NAME)) as unknown as ScopeSweeperDo;
const brokerMarks = (t: TenantId, s: ScopeId, environment?: string): Promise<HandoffMarks> =>
  (e.FACET_BROKER.get(e.FACET_BROKER.idFromName(brokerName(t, PLATFORM_APP, environment))) as unknown as {
    marks(t: string, s: string): Promise<HandoffMarks>;
  }).marks(t, s);

/** What the scope's broker took in from it: its intake count, under no receiver. */
const brokerReceived = async (t: TenantId, s: ScopeId): Promise<number> => {
  const days = await (e.FACET_BROKER.get(e.FACET_BROKER.idFromName(brokerName(t, PLATFORM_APP))) as unknown as {
    counts(): Promise<BrokerCountDay[]>;
  }).counts();
  return days.filter((c) => c.scopeId === s && c.receiver === '' && c.outcome === 'received').reduce((n, c) => n + c.n, 0);
};

async function freshScope(on = host): Promise<{ t: TenantId; s: ScopeId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await on.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  return { t, s };
}

const invoke = async (t: TenantId, s: ScopeId, op: string, input: unknown, on = host) =>
  (await on.getScope(owner, t, s)).invoke(op, input);

/** A provisioned scope, its tenant pinned, that has committed once: its first invoke. */
async function pinnedScope(on = host): Promise<{ t: TenantId; s: ScopeId }> {
  const scope = await freshScope(on);
  await invoke(scope.t, scope.s, 'facets/touch', { noteId: 'first' }, on);
  return scope;
}

/** `UnconfirmedScopeDO`'s scopes: handing off only under a mode a kick gave them. */
const unconfirmed = platformHost(e.UNCONFIRMED_SCOPE);
/** `StandaloneScopeDO`'s: handing off on every commit, with no control plane configured. */
const standalone = platformHost(e.STANDALONE_SCOPE);
/** `CredentialOnlyScopeDO`'s: every commit handed off, the platform credential bound, nothing else. */
const credentialOnly = platformHost(e.CREDENTIAL_ONLY_SCOPE);
/** `LocalServeScopeDO`'s: the same, with a local serve's marker. */
const localServe = platformHost(e.LOCAL_SERVE_SCOPE);

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 3_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Every K-69 kick that left this isolate for the control plane: only the supervisor can send one. */
const kicks: { secret: string | null; body: WakeKick }[] = [];
/** What the control plane adds to its wake answer for a scope: a delivery mode, its environment, who drains. */
type KickAnswer = { broker: 'off' | 'live'; brokerEnvironment?: string; events?: 'scope' | 'pass' };
const kickAnswers = new Map<string, KickAnswer>();
/** What a scope's calls do while its kick is out, once. */
const duringKick = new Map<string, () => Promise<unknown>>();

/** Reset the whole object, facet included, as a crash or an eviction would. */
const reset = (s: ScopeId, ns: DurableObjectNamespace = e.PLATFORM_SCOPE) =>
  runInDurableObject(stubIn(ns, s) as DurableObjectStub, (_instance, state) => {
    state.abort('scope-facets test: reset');
  }).catch(() => undefined);

/** A scope as one provisioned before a provision pinned its tenant is: its receipt written, no pin held. */
async function unpinnedScope(on = host, ns: DurableObjectNamespace = e.PLATFORM_SCOPE): Promise<{ t: TenantId; s: ScopeId }> {
  const scope = await freshScope(on);
  await runInDurableObject(stubIn(ns, scope.s) as DurableObjectStub, (_i, state) => {
    state.storage.sql.exec(`DELETE FROM _substrat_supervisor WHERE key = 'tenant'`);
  });
  await reset(scope.s, ns);
  return scope;
}

/**
 * A pinned scope the control plane has put in live delivery to `environment`'s broker (undefined:
 * production's), by its answer to the scope's own wake kick, which the supervisor makes and the facet
 * then applies.
 */
async function namedScope(environment: string | undefined, on = host, ns = e.PLATFORM_SCOPE): Promise<{ t: TenantId; s: ScopeId }> {
  const scope = await pinnedScope(on);
  await kickWith(scope, { broker: 'live', ...(environment === undefined ? {} : { brokerEnvironment: environment }) }, on, ns);
  return scope;
}

/** Run the scope's wake now, with the control plane answering its kick with `answer`. */
async function kickWith(
  scope: { t: TenantId; s: ScopeId },
  answer: KickAnswer,
  on = host,
  ns = e.PLATFORM_SCOPE,
): Promise<void> {
  kickAnswers.set(scope.s, answer);
  const before = kicks.filter((k) => k.body.scopeId === scope.s).length;
  await invoke(scope.t, scope.s, 'facets/touch', { noteId: ulid() }, on);
  expect(await stubIn(ns, scope.s).wakeNow()).toBe(true);
  await runDurableObjectAlarm(stubIn(ns, scope.s) as DurableObjectStub);
  // The pre-armed alarm may have fired by itself first, leaving nothing for the call above to run while its kick is still on its way.
  await until(async () => kicks.filter((k) => k.body.scopeId === scope.s).length, (n) => n > before, 5_000);
  expect(kicks.filter((k) => k.body.scopeId === scope.s).length).toBeGreaterThan(before);
}

/**
 * The supervisor's `broker_guard` row on an `UnconfirmedScopeDO` scope: planted (`true`) or removed
 * (`false`) first when asked, as a supervisor that has the pin, or an earlier one, would have left it.
 */
const guardRow = (s: ScopeId, set?: boolean, ns: DurableObjectNamespace = e.UNCONFIRMED_SCOPE) =>
  runInDurableObject(stubIn(ns, s) as DurableObjectStub, (_instance, state) => {
    const sql = state.storage.sql;
    if (set === true) sql.exec(`INSERT OR REPLACE INTO _substrat_supervisor (key, value) VALUES ('broker_guard', '1')`);
    if (set === false) sql.exec(`DELETE FROM _substrat_supervisor WHERE key = 'broker_guard'`);
    return sql.exec(`SELECT 1 FROM _substrat_supervisor WHERE key = 'broker_guard'`).toArray().length > 0;
  });

/**
 * A person's erasure on an `UnconfirmedScopeDO` scope, as the control plane's coordinator asks it
 * (`/internal/redact-subject`): null when it was answered, what refused it otherwise. Through the
 * scope's own method, never a fixture probe, since a method a deployment adds clears the guard.
 */
const erase = (s: ScopeId): Promise<string | null> =>
  unconfirmed.redactSubjectLocal(s, principalId.parse(ulid())).then(
    () => null,
    (err: unknown) => (err instanceof Error ? err.message : String(err)),
  );
const REFUSED_FOR_NOW = /refused for now: no trusted kick has confirmed/;

describe('a supervised scope reaches the platform through its supervisor (#3466)', () => {
  beforeAll(() => {
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== PLATFORM_CONTROL_PLANE_URL) return realFetch(input, init);
      const body = JSON.parse(String(init?.body)) as WakeKick;
      kicks.push({ secret: new Headers(init?.headers).get(PLATFORM_SECRET_HEADER), body });
      const meanwhile = duringKick.get(body.scopeId);
      duringKick.delete(body.scopeId);
      await meanwhile?.();
      const wake = { platformRequests: 'pass', events: 'pass', ...kickAnswers.get(body.scopeId) };
      return Response.json({ drained: 0, done: 0, failed: 0, pending: 0, drain: 'deferred', wake });
    });
  });
  afterAll(() => {
    vi.restoreAllMocks();
  });
  beforeEach(() => {
    kicks.length = 0;
  });

  it('the facet holds the switches and a handle with each call, never the secret, the origin or a binding', async () => {
    const { s } = await pinnedScope();
    const reach = await stub(s).reach();
    expect(reach).toEqual({
      // The two constants the supervisor compiles in, and nothing the platform binds.
      envKeys: ['SUBSTRAT_VERTICAL', 'SUBSTRAT_VERSION_ID'],
      ambientEnvKeys: [],
      switches: { broker: true, deliveryHandoff: 'always', purgeDue: 'event', sweeper: true, wake: true },
      handle: true,
    });
  });

  it("an app's facet holds no binding of the platform", async () => {
    const { s } = await pinnedScope();
    const { walked, handleNames, handleCalls } = await stub(s).walk();
    // The walk went everywhere it should have, and ended: from the facet, its context, the globals and the handle.
    expect(walked.capped).toBe(false);
    expect(walked.perRoot.self).toBeGreaterThan(100);
    expect(walked.perRoot.ctx).toBeGreaterThan(10);
    expect(walked.perRoot.globalThis).toBeGreaterThan(100);
    expect(walked.perRoot.handle).toBeGreaterThan(0);
    // Besides the facet's own class, which serves its own scope and no other, nothing reached is a scope
    // namespace or carries a scope's call methods.
    expect({ namespaces: walked.namespaces, calls: walked.calls }).toEqual({ namespaces: [], calls: ['self', 'self.constructor.prototype'] });
    // The one way out of the isolate is the handle the call carries, and the isolate exports its own class alone.
    expect(walked.stubs).toEqual([{ path: 'handle', kind: 'RpcStub' }]);
    expect({ ambientEnvKeys: walked.ambientEnvKeys, exportKeys: walked.exportKeys, exportHits: walked.exportHits }).toEqual({
      ambientEnvKeys: [],
      exportKeys: ['ScopeFacet'],
      exportHits: [],
    });
    expect(walked.fetched).toEqual({
      'https://example.com/': expect.stringMatching(/not permitted to access the internet/),
      'http://localhost/': expect.stringMatching(/not permitted to access the internet/),
      'http://127.0.0.1:8787/': expect.stringMatching(/not permitted to access the internet/),
      'https://control-plane.facets.test/': expect.stringMatching(/not permitted to access the internet/),
    });
    for (const [name, answer] of Object.entries(handleCalls)) expect(answer, name).not.toBe('answered');
    expect(handleNames).toEqual(['constructor', 'dup']);
  });

  it('the K-69 kick leaves from the supervisor, for this scope, with the secret the facet never saw', async () => {
    const { t, s } = await pinnedScope();
    await invoke(t, s, 'facets/touch', { noteId: 'second' });
    expect(await stub(s).wakeNow()).toBe(true);
    // The supervisor's own alarm runs the facet's: it is pre-armed after every call.
    await runDurableObjectAlarm(stub(s) as DurableObjectStub);
    const sent = await until(async () => kicks.filter((k) => k.body.scopeId === s), (k) => k.length > 0);
    expect(sent[0]).toEqual({
      secret: PLATFORM_FIXTURE_SECRET,
      body: expect.objectContaining({ tenantId: t, scopeId: s, source: 'scope' }),
    });
  });

  it.each(['intents', 'events'] as const)("%s committed while the kick for the other kind is out get a look of their own", async (made) => {
    const { t, s } = await pinnedScope();
    const leave = (kind: 'intents' | 'events') =>
      kind === 'intents' ? invoke(t, s, 'facets/request', { slug: 'cafe' }) : invoke(t, s, 'facets/touch', { noteId: ulid() });
    await leave('intents');
    duringKick.set(s, () => leave(made));
    await stub(s).wakeWithout(made);
    const before = Date.now();
    await runDurableObjectAlarm(stub(s) as DurableObjectStub);
    const sent = await until(async () => kicks.filter((k) => k.body.scopeId === s), (k) => k.length > 0, 5_000);
    expect(sent[0]!.body).toMatchObject({ platformRequests: made === 'events', events: made === 'intents' });
    const looks = await until(() => stub(s).wakeDue(), (due) => (due[made] ?? 0) > before);
    expect(looks[made]).toBeGreaterThan(before);
  });

  it('an intent a restore in place brings back gets a look, though the scope asked for it before', async () => {
    const { t, s } = await pinnedScope();
    await invoke(t, s, 'facets/request', { slug: 'cafe' });
    const dump = await host.exportScopeLocal(s);
    expect(await stub(s).wakeNow()).toBe(true);
    await runDurableObjectAlarm(stub(s) as DurableObjectStub);
    // Asked for, and the control plane said its pass takes it: no look is left.
    expect(await until(() => stub(s).wakeDue(), (due) => due.intents === undefined)).toEqual({});
    const before = Date.now();
    await host.restoreScopeLocal(s, dump, { tenantId: t, sourceScopeId: s });
    expect((await stub(s).wakeDue()).intents).toBeGreaterThan(before);
    // The supervisor holds the one alarm, and the facet's look is in it.
    const alarm = await runInDurableObject(stub(s) as DurableObjectStub, (_i, state) => state.storage.getAlarm());
    expect(alarm).toBeLessThanOrEqual(Date.now() + 2_000);
  });

  it('a look stored in the past with the alarm gone is run by the scope\'s next call: the supervisor pre-arms it', async () => {
    const { t, s } = await pinnedScope();
    await invoke(t, s, 'facets/touch', { noteId: 'second' });
    expect(await stub(s).wakeNow()).toBe(true);
    // What a failed wake left: the look due, and no alarm behind it.
    await runInDurableObject(stub(s) as DurableObjectStub, (_i, state) => state.storage.deleteAlarm());
    const before = kicks.filter((k) => k.body.scopeId === s).length;
    await invoke(t, s, 'facets/touch', { noteId: 'third' });
    await until(async () => kicks.filter((k) => k.body.scopeId === s).length, (n) => n > before, 5_000);
    expect(kicks.filter((k) => k.body.scopeId === s).length).toBeGreaterThan(before);
  });

  it('a commit hands off to the broker of this scope\'s own tenant and app, and no other tenant\'s', async () => {
    // Production's, as the control plane confirmed in its answer to the scope's kick.
    const { t, s } = await namedScope(undefined);
    await invoke(t, s, 'facets/touch', { noteId: 'third' });
    expect((await brokerMarks(t, s)).event).toEqual(expect.any(String));
    expect((await brokerMarks(tenantId.parse(ulid()), s)).event).toBeUndefined();
  });

  it('a purge due by event runs through the sweeper the supervisor asks, and only for a scope on its roster', async () => {
    const run = async (rostered: boolean) => {
      const { t, s } = await pinnedScope();
      if (rostered) await sweeper().noteScope(t, s);
      const binId = ulid();
      await invoke(t, s, 'bins/add', { binId });
      await invoke(t, s, 'bins/trash', { binId });
      // Armed in the facet by the commit that binned it, under the switches the call carried.
      expect(await stub(s).backdate(binId, 2)).toBe(true);
      await runDurableObjectAlarm(stub(s) as DurableObjectStub);
      return { t, s, binId };
    };
    const exists = async (t: TenantId, s: ScopeId, binId: string) =>
      ((await invoke(t, s, 'bins/exists', { binId })) as { exists: boolean }).exists;

    const on = await run(true);
    expect(await until(() => exists(on.t, on.s, on.binId), (x) => !x)).toBe(false);

    // Off the roster, the sweeper answers held: the bin stays, and the alarm waits a cadence.
    const off = await run(false);
    const held = await until(() => stub(off.s).purgeAlarm(), (a) => a?.notBefore !== undefined);
    expect(held?.notBefore).toBeGreaterThan(Date.now());
    expect(await exists(off.t, off.s, off.binId)).toBe(true);
  });

  it('refuses every request for another tenant\'s or scope\'s work, and this scope\'s own until its tenant is pinned', async () => {
    const other = ulid();
    // Its environment confirmed by a kick, so this scope's own broker call is admitted.
    const pinned = await namedScope(undefined);
    const asked = await stub(pinned.s).misuse(pinned.t, pinned.s, other);
    const own = asked.filter((a) => a.what.endsWith('this scope'));
    expect(own.map((a) => a.error)).toEqual([null, null]);
    for (const a of asked.filter((x) => !x.what.endsWith('this scope'))) {
      expect(a, a.what).toEqual({ what: a.what, error: expect.stringMatching(/refused/) });
    }

    const unpinned = await unpinnedScope();
    const early = await stub(unpinned.s).misuse(unpinned.t, unpinned.s, other);
    for (const a of early) expect(a, a.what).toEqual({ what: a.what, error: expect.stringMatching(/refused/) });
    expect(early.filter((a) => a.what.endsWith('this scope')).map((a) => a.error)).toEqual([
      expect.stringMatching(/no tenant is pinned/),
      expect.stringMatching(/no tenant is pinned/),
    ]);
  });

  it('refuses every broker call on a fresh scope, production\'s included, until a trusted kick confirms its environment', async () => {
    const { t, s } = await pinnedScope(unconfirmed);
    for (const environment of [null, 'prod', 'preview-a']) {
      expect(await stubIn(e.UNCONFIRMED_SCOPE, s).brokerAt(environment, t, s), String(environment)).toEqual(
        expect.stringMatching(/refused for now: no trusted kick has confirmed/),
      );
    }
  });

  it('answers a fresh scope\'s erasure, empty, before any kick, while a handoff and a marks read stay refused', async () => {
    const { t, s } = await pinnedScope(unconfirmed);
    // Guarded since its first call: every handoff refused, so no broker holds its messages.
    expect(await guardRow(s)).toBe(true);
    expect(await erase(s)).toBeNull();
    for (const method of ['marks', 'handOff'] as const) {
      expect(await stubIn(e.UNCONFIRMED_SCOPE, s).brokerAsk(method, t, s), method).toEqual({
        value: null,
        error: expect.stringMatching(REFUSED_FOR_NOW),
      });
    }
    // A method the deployment added to what is forwarded runs app code the platform cannot read, so
    // it counts as a load: the probe just made cleared the guard, and the erasure is refused now.
    expect(await guardRow(s)).toBe(false);
    expect(await erase(s)).toEqual(expect.stringMatching(REFUSED_FOR_NOW));
  });

  it('refuses the erasure of a scope an earlier supervisor served, with no guard, until a kick confirms', async () => {
    const { s } = await pinnedScope(unconfirmed);
    // A marker without the guard: written by a supervisor that handed off unchecked.
    expect(await guardRow(s, false)).toBe(false);
    expect(await erase(s)).toEqual(expect.stringMatching(REFUSED_FOR_NOW));
  });

  it('clears the guard on every forwarded call that brings in other data or older state, and misses none', async () => {
    // Every forwarded method of this shape is listed as clearing the guard, or as bringing nothing in:
    // the reads, and the cross-app event imports, whose own handoffs pass the pin like any other.
    // The forwarded surface is the written list (`SCOPE_RPC_METHODS`); a load's private helpers are
    // not forwarded, and a custom forward naming one is refused (`rpc-surface.test.ts`).
    const SHAPE = /dump|stag|copy|kept|carr|restore|rewind|seed|wipe|fork|load|import|snapshot|bookmark/i;
    const BRINGS_NOTHING_IN = new Set([
      'exportDump',
      'exportDumpPage',
      'exportDumpChanges',
      'exportDumpPagePlatform',
      'exportDumpChangesPlatform',
      'exportDumpStamped',
      'estimateDump',
      'endDumpCapture',
      // The object form's doors for a move's or a rollback's leftover copy: a facet refuses each, so nothing comes in.
      'noteFacetCopy',
      'wipeFacetCopy',
      'noteObjectCopy',
      'facetRollbackCopy',
      'wipeObjectCopy',
      'noteKeptCopy',
      // A second copy left in the object form: read, and emptied. A facet refuses both.
      'leftCopyRead',
      'emptyLeftCopy',
      'isCopy',
      'isCleanRoomCopy',
      'keptCopy',
      'rewindProbe',
      // Subject ids a coming restore owes, and no data: the load that names the stage clears the guard.
      'stageOwedErasures',
      'importStateRead',
      'importApply',
      'importPushed',
      'importCursorMove',
      'applyImport',
      'importContext',
      'handoffSeed',
      'stageHead',
      'stagedModuleObjects',
      'stagedRows',
      'loadStamp',
      'dumpObjects',
      'dumpPage',
      'dumpTableDefs',
      'isCopyRead',
      'migrationBookmarks',
      'migrationBookmarksIfHeld',
      'loadMarker',
      'loadMarkerPlatform',
      'keptCopyPlatform',
      // A watermark's move: it brings nothing in.
      'importCursorMovePlatform',
      'migrationBookmarksIfHeldPlatform',
      'endDumpCapturePlatform',
      // An attachment's links: a read, and a person's new upload, which is new work here, not older state.
      'downloadLinkResolveReply',
      'uploadLinkInspectReply',
      'attachmentRedeemUploadLinkReply',
      // A source upload's proof spent and its session moved on (#4315): new work here, not older state.
      'sourceUploadRedeemReply',
      'sourceUploadSettleReply',
    ]);
    const shaped = SCOPE_RPC_METHODS.filter((m) => SHAPE.test(m));
    expect(shaped.filter((m) => BROKER_GUARD_CLEARED_BY.has(m) === BRINGS_NOTHING_IN.has(m))).toEqual([]);
    for (const m of BROKER_GUARD_CLEARED_BY) expect(shaped, m).toContain(m);
    // Every RPC alias a snapshot load arrives under, and the carried and kept-copy rewrites, by name.
    for (const m of [
      'importDump',
      'importDumpChecked',
      'importDumpJudged',
      'importDumpProjected',
      'commitStagedDumpChecked',
      'commitStagedDumpJudged',
      'loadStagedStep',
      'wipeCarried',
      'releaseKeptCopy',
      'discardKeptCopy',
      'clearCopyMark',
    ]) {
      expect(BROKER_GUARD_CLEARED_BY.has(m), m).toBe(true);
    }

    const { s } = await pinnedScope(unconfirmed);
    const object = stubIn(e.UNCONFIRMED_SCOPE, s) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const threw: string[] = [];
    for (const m of BROKER_GUARD_CLEARED_BY) {
      expect(await guardRow(s, true), m).toBe(true);
      // No arguments: the facet refuses most of these, and the guard is cleared before it is asked,
      // so a forward that throws after the clear has still cleared it.
      if (await object[m]!().then(() => false, () => true)) threw.push(m);
      expect(await guardRow(s), m).toBe(false);
    }
    expect(threw).toContain('importDump');
    expect(await erase(s)).toEqual(expect.stringMatching(REFUSED_FOR_NOW));
  });

  it('keeps a confirmed environment through an off answer, and erases through its broker; an off answer confirms nothing', async () => {
    // Confirmed by a live answer, which records production, leaving the drain to the scope
    // (`events: 'scope'`) so its next wake kicks again and can carry the off answer.
    const confirmed = await pinnedScope(unconfirmed);
    await kickWith(confirmed, { broker: 'live', events: 'scope' }, unconfirmed, e.UNCONFIRMED_SCOPE);
    await kickWith(confirmed, { broker: 'off' }, unconfirmed, e.UNCONFIRMED_SCOPE);
    // No guard either, so only the confirmed broker can answer this erasure.
    expect(await guardRow(confirmed.s, false)).toBe(false);
    const ask = (scope: { t: TenantId; s: ScopeId }, method: 'marks') =>
      stubIn(e.UNCONFIRMED_SCOPE, scope.s).brokerAsk(method, scope.t, scope.s);
    expect(await erase(confirmed.s)).toBeNull();
    expect((await ask(confirmed, 'marks')).error).toBeNull();

    const fresh = await pinnedScope(unconfirmed);
    await kickWith(fresh, { broker: 'off' }, unconfirmed, e.UNCONFIRMED_SCOPE);
    expect((await ask(fresh, 'marks')).error).toEqual(expect.stringMatching(REFUSED_FOR_NOW));
  });

  it('admits only the broker a trusted kick confirmed: production\'s, or a named environment\'s', async () => {
    const prod = await namedScope(undefined, unconfirmed, e.UNCONFIRMED_SCOPE);
    const named = await namedScope('preview-a', unconfirmed, e.UNCONFIRMED_SCOPE);
    const at = (scope: { t: TenantId; s: ScopeId }, environment: string | null) => stubIn(e.UNCONFIRMED_SCOPE, scope.s).brokerAt(environment, scope.t, scope.s);
    expect(await at(prod, null)).toBeNull();
    expect(await at(prod, 'prod')).toBeNull();
    expect(await at(prod, 'preview-a')).toEqual(expect.stringMatching(/refused: it names another environment/));
    expect(await at(named, 'preview-a')).toBeNull();
    expect(await at(named, null)).toEqual(expect.stringMatching(/refused: it names another environment/));
  });

  it('in a standalone script, handing off on every commit with no control plane, production\'s broker answers from the start', async () => {
    const { t, s } = await freshScope(standalone);
    // Nothing is handed off before the first commit, so the guard still stands; the first handoff
    // that reaches production's broker removes it, so a later managed config cannot erase empty.
    expect(await guardRow(s, undefined, e.STANDALONE_SCOPE)).toBe(true);
    await invoke(t, s, 'facets/touch', { noteId: 'first' }, standalone);
    expect((await brokerMarks(t, s)).event).toEqual(expect.any(String));
    expect(await guardRow(s, undefined, e.STANDALONE_SCOPE)).toBe(false);
    expect(await stubIn(e.STANDALONE_SCOPE, s).brokerAt(null, t, s)).toBeNull();
    expect(await stubIn(e.STANDALONE_SCOPE, s).brokerAt('preview-a', t, s)).toEqual(expect.stringMatching(/refused: it names another environment/));
  });

  it('the platform credential alone, with no control plane, is an incomplete managed configuration: it waits for a trusted kick', async () => {
    const { t, s } = await pinnedScope(credentialOnly);
    expect(await stubIn(e.CREDENTIAL_ONLY_SCOPE, s).brokerAt(null, t, s)).toEqual(expect.stringMatching(/refused for now: no trusted kick has confirmed/));
  });

  it("a local serve's marker admits production's broker beside the credential only at the dev node, and a recorded pin still wins", async () => {
    const at = (scope: { t: TenantId; s: ScopeId }, environment: string | null) =>
      stubIn(e.LOCAL_SERVE_SCOPE, scope.s).brokerAt(environment, scope.t, scope.s);
    // Away from the dev node, the marker is no evidence.
    const away = await pinnedScope(localServe);
    expect(await at(away, null)).toEqual(expect.stringMatching(/refused for now: no trusted kick has confirmed/));

    // The dev node, pinned by the platform's own call: production's broker answers it, and takes its commits.
    const dev = { t: tenantId.parse(DEV_NODE_TENANT_ID), s: scopeId.parse(DEV_NODE_SCOPE_ID) };
    await localServe.provisionScopeLocal({ tenantId: dev.t, scopeId: dev.s, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    await invoke(dev.t, dev.s, 'facets/touch', { noteId: 'dev-first' }, localServe);
    expect(await at(dev, null)).toBeNull();
    expect(await at(dev, 'preview-a')).toEqual(expect.stringMatching(/refused: it names another environment/));
    await invoke(dev.t, dev.s, 'facets/touch', { noteId: 'dev-second' }, localServe);
    expect((await brokerMarks(dev.t, dev.s)).event).toEqual(expect.any(String));

    // An environment a trusted kick recorded prevails over the marker.
    await runInDurableObject(stubIn(e.LOCAL_SERVE_SCOPE, dev.s) as DurableObjectStub, (_instance, state) => {
      state.storage.sql.exec(`INSERT OR REPLACE INTO _substrat_supervisor (key, value) VALUES ('broker_environment', 'preview-a')`);
    });
    expect(await at(dev, 'preview-a')).toBeNull();
    expect(await at(dev, null)).toEqual(expect.stringMatching(/refused: it names another environment/));
  });

  it.each<[string, Partial<ScopeSupervisorEnv>, string | null, string]>([
    ['no marker beside the credential', { SUBSTRAT_LOCAL_SERVE: undefined }, DEV_NODE_TENANT_ID, DEV_NODE_SCOPE_ID],
    ['a control plane configured beside it, as a hosted script', { CONTROL_PLANE_URL: PLATFORM_CONTROL_PLANE_URL }, DEV_NODE_TENANT_ID, DEV_NODE_SCOPE_ID],
    ['a marker naming anything else', { SUBSTRAT_LOCAL_SERVE: `${DEV_NODE_TENANT_ID}/${ulid()}` }, DEV_NODE_TENANT_ID, DEV_NODE_SCOPE_ID],
    ['not every commit handed off', { SUBSTRAT_DELIVERY_HANDOFF: undefined }, DEV_NODE_TENANT_ID, DEV_NODE_SCOPE_ID],
    ['another tenant pinned', {}, ulid(), DEV_NODE_SCOPE_ID],
    ['no tenant pinned yet', {}, null, DEV_NODE_SCOPE_ID],
    ['another scope', {}, DEV_NODE_TENANT_ID, ulid()],
  ])("a local serve's marker is no evidence with %s", (_name, change, pinned, scope) => {
    const env = { SUBSTRAT_DELIVERY_HANDOFF: 'always', PLATFORM_SECRET: PLATFORM_FIXTURE_SECRET, SUBSTRAT_LOCAL_SERVE: LOCAL_SERVE_MARKER } as ScopeSupervisorEnv;
    expect(localServeStandalone(env, DEV_NODE_TENANT_ID, DEV_NODE_SCOPE_ID)).toBe(true);
    expect(localServeStandalone({ ...env, ...change } as ScopeSupervisorEnv, pinned, scope)).toBe(false);
  });

  it('handing off on every commit with a control plane configured still waits for a trusted kick', async () => {
    // `PlatformScopeDO`: `SUBSTRAT_DELIVERY_HANDOFF=always` beside a control plane's origin and secret.
    const { t, s } = await pinnedScope();
    expect(await stub(s).brokerAt(null, t, s)).toEqual(expect.stringMatching(/refused for now: no trusted kick has confirmed/));
    const confirmed = await namedScope(undefined);
    expect(await stub(confirmed.s).brokerAt(null, confirmed.t, confirmed.s)).toBeNull();
  });

  it('hands off to the environment the control plane named in its answer to the supervisor\'s kick, and refuses production\'s', async () => {
    const { t, s } = await namedScope('preview-a');
    await invoke(t, s, 'facets/touch', { noteId: 'third' });
    expect((await brokerMarks(t, s, 'preview-a')).event).toEqual(expect.any(String));
    expect(await stub(s).brokerAt('preview-a', t, s)).toBeNull();
    expect(await stub(s).brokerAt(null, t, s)).toEqual(expect.stringMatching(/refused: it names another environment/));
  });

  it('keeps the environment it was given through a reset of the object', async () => {
    const { t, s } = await namedScope('preview-a');
    await reset(s);
    // A call after the reset, so the facet holds a handle again.
    await invoke(t, s, 'facets/touch', { noteId: 'after-reset' });
    expect(await stub(s).brokerAt('preview-a', t, s)).toBeNull();
    expect(await stub(s).brokerAt(null, t, s)).toEqual(expect.stringMatching(/refused: it names another environment/));
  });

  // A managed configuration hands nothing off before its first trusted kick, and that kick's mode
  // starts the delivery window past what the scope holds then. What came before is the drain's: the
  // existing path, which lists the scope's pending intents and settles each, as the control plane does.
  it('leaves an intent from before the first trusted kick to the drain, once, and hands the broker only what follows', async () => {
    const scope = await pinnedScope(unconfirmed);
    const { t, s } = scope;
    const request = async (slug: string) => String(await invoke(t, s, 'facets/request', { slug }, unconfirmed));
    const runs: string[] = [];
    const drain = async (): Promise<void> => {
      for (const r of await unconfirmed.listPlatformRequests(t, s)) {
        if (isUndecodablePlatformRequest(r) || r.status !== 'pending') continue;
        runs.push(r.id);
        await unconfirmed.settlePlatformRequest(t, s, r.id, { status: 'done' });
      }
    };
    /** The intents the scope's production broker took in from it. */
    const brokerIntents = async (): Promise<number> => {
      const days = await (e.FACET_BROKER.get(e.FACET_BROKER.idFromName(brokerName(t, PLATFORM_APP))) as unknown as {
        counts(): Promise<BrokerCountDay[]>;
      }).counts();
      return days
        .filter((c) => c.scopeId === s && c.channel === 'intent' && c.receiver === '' && c.outcome === 'received')
        .reduce((n, c) => n + c.n, 0);
    };

    const before = await request('before');
    expect((await brokerMarks(t, s)).intent).toBeUndefined();

    // The first trusted kick, live: the window starts past `before`, which stays the drain's.
    await kickWith(scope, { broker: 'live' }, unconfirmed, e.UNCONFIRMED_SCOPE);
    expect(await brokerIntents()).toBe(0);
    await drain();
    expect(runs).toEqual([before]);

    // Work after the window reaches the broker, and nothing from before it is handed off.
    const live = await request('live');
    expect((await brokerMarks(t, s)).intent).toBe(live);
    expect(await brokerIntents()).toBe(1);
    expect(before < live).toBe(true);

    // Exactly once: `before` ran once, by the drain, and is settled; the broker never took it in.
    expect(runs.filter((id) => id === before)).toHaveLength(1);
    expect((await unconfirmed.listPlatformRequests(t, s)).map((r) => String(r.id))).not.toContain(before);
  });

  // The pinning call's own commit hands off inside the call, before the supervisor reads the reply
  // that pins the tenant, so that handoff is refused. What carries it is the existing durable retry:
  // the facet keeps it in storage and arms its wake by it, and the supervisor's alarm runs it. Shown on
  // a standalone script, the one that hands off before any kick: with a control plane bound, nothing is
  // handed off until a kick confirms the broker's environment, and that kick's mode starts its window.
  it("hands a commit made before the tenant's pin off once, by the alarm after the pin, across a reset", async () => {
    const ns = e.STANDALONE_SCOPE;
    const { t, s } = await unpinnedScope(standalone, ns);
    await invoke(t, s, 'facets/touch', { noteId: 'first' }, standalone);
    // Refused before the pin: the broker has nothing, and the retry waits under the facet's own ids.
    expect((await brokerMarks(t, s)).event).toBeUndefined();
    const waiting = await stubIn(ns, s).handoffNow();
    expect(waiting.state).toEqual(expect.objectContaining({ tenantId: t, scopeId: s, retries: 1, due: expect.any(Number) }));
    expect(waiting.events).toBeGreaterThan(0);

    // The object resets; the pin, the retry and the alarm armed for it are all durable.
    await reset(s, ns);
    await runDurableObjectAlarm(stubIn(ns, s) as DurableObjectStub);
    expect((await until(() => brokerMarks(t, s), (m) => m.event !== undefined)).event).toEqual(expect.any(String));
    expect(await brokerReceived(t, s)).toBe(waiting.events);

    // Once: the retry is cleared, and another alarm hands nothing off again, to this tenant's broker or any other.
    const after = await stubIn(ns, s).handoffNow();
    expect(after.state?.due).toBeUndefined();
    await runDurableObjectAlarm(stubIn(ns, s) as DurableObjectStub);
    expect(await brokerReceived(t, s)).toBe(waiting.events);
    expect((await brokerMarks(tenantId.parse(ulid()), s)).event).toBeUndefined();
  });

  it.each([
    [
      'a call whose receipt names another tenant',
      async () => {
        const { t, s } = await unpinnedScope();
        const other = tenantId.parse(ulid());
        const outcome = await invoke(other, s, 'facets/touch', { noteId: 'foreign' }).then(() => 'committed', () => 'refused');
        return { t, s, other, outcome };
      },
    ],
    [
      'a provision that throws',
      async () => {
        const t = tenantId.parse(ulid());
        const s = scopeId.parse(ulid());
        const provision = await host
          // A scope type the fixture's modules do not declare: the scope refuses it before any receipt.
          .provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY, scopeType: 'no-such-type' })
          .then(() => 'provisioned', () => 'refused');
        expect(provision).toBe('refused');
        const outcome = await invoke(t, s, 'facets/touch', { noteId: 'unprovisioned' }).then(() => 'committed', () => 'refused');
        return { t, s, other: t, outcome };
      },
    ],
  ])('pins nothing and hands nothing off after %s, even once a retry is due', async (_name, arrange) => {
    const { t, s, other, outcome } = await arrange();
    expect(outcome).toBe('refused');
    const own = (await stub(s).misuse(t, s, ulid())).filter((a) => a.what.endsWith('this scope'));
    expect(own.map((a) => a.error)).toEqual([expect.stringMatching(/no tenant is pinned/), expect.stringMatching(/no tenant is pinned/)]);
    await stub(s).handoffNow();
    await runDurableObjectAlarm(stub(s) as DurableObjectStub);
    expect((await brokerMarks(t, s)).event).toBeUndefined();
    expect((await brokerMarks(other, s)).event).toBeUndefined();
  });
});
