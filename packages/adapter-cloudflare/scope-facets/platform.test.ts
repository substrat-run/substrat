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
 *     on every commit with no control plane), and a facet naming any other is refused.
 *
 * Every scope is fresh: storage carries across `it`s in this pool.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts/wire-headers';
import { brokerName, ulid, type HandoffMarks } from '@substrat-run/kernel';
import { SCOPE_SWEEPER_NAME, type ScopeSweeperDo } from '../src/scope-sweeper-do.js';
import type { WakeKick } from '../src/scope-wake.js';
import { OWNER_ROLE_KEY } from './fixture/module.js';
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
  misuse(tenantId: string, scopeId: string, other: string): Promise<{ what: string; error: string | null }[]>;
  wakeNow(): Promise<boolean>;
  backdate(binId: string, days: number): Promise<boolean>;
  purgeAlarm(): Promise<{ notBefore?: number } | null>;
  brokerAt(environment: string | null, tenantId: string, scopeId: string): Promise<string | null>;
  brokerAsk(method: 'marks' | 'handOff' | 'eraseSubject', tenantId: string, scopeId: string): Promise<{ value: unknown; error: string | null }>;
}
const stubIn = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s)) as DurableObjectStub & PlatformStub;
const stub = (s: ScopeId) => stubIn(e.PLATFORM_SCOPE, s);
const sweeper = () => e.FACET_SWEEPER.get(e.FACET_SWEEPER.idFromName(SCOPE_SWEEPER_NAME)) as unknown as ScopeSweeperDo;
const brokerMarks = (t: TenantId, s: ScopeId, environment?: string): Promise<HandoffMarks> =>
  (e.FACET_BROKER.get(e.FACET_BROKER.idFromName(brokerName(t, PLATFORM_APP, environment))) as unknown as {
    marks(t: string, s: string): Promise<HandoffMarks>;
  }).marks(t, s);

async function freshScope(on = host): Promise<{ t: TenantId; s: ScopeId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await on.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  return { t, s };
}

const invoke = async (t: TenantId, s: ScopeId, op: string, input: unknown, on = host) =>
  (await on.getScope(owner, t, s)).invoke(op, input);

/** A provisioned scope whose tenant the platform's own call has pinned: its first invoke. */
async function pinnedScope(on = host): Promise<{ t: TenantId; s: ScopeId }> {
  const scope = await freshScope(on);
  await invoke(scope.t, scope.s, 'facets/touch', { noteId: 'first' }, on);
  return scope;
}

/** `UnconfirmedScopeDO`'s scopes: handing off only under a mode a kick gave them. */
const unconfirmed = platformHost(e.UNCONFIRMED_SCOPE);
/** `StandaloneScopeDO`'s: handing off on every commit, with no control plane configured. */
const standalone = platformHost(e.STANDALONE_SCOPE);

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
/** What the control plane adds to its wake answer for a scope: a delivery mode and its environment. */
const kickAnswers = new Map<string, { broker: 'off' | 'shadow' | 'live'; brokerEnvironment?: string }>();

/** Reset the whole object, facet included, as a crash or an eviction would. */
const reset = (s: ScopeId) =>
  runInDurableObject(stub(s) as DurableObjectStub, (_instance, state) => {
    state.abort('scope-facets test: reset');
  }).catch(() => undefined);

/**
 * A pinned scope the control plane has put in live delivery to `environment`'s broker (undefined:
 * production's), by its answer to the scope's own wake kick, which the supervisor makes and the facet
 * then applies.
 */
async function namedScope(environment: string | undefined, on = host, ns = e.PLATFORM_SCOPE): Promise<{ t: TenantId; s: ScopeId }> {
  const scope = await pinnedScope(on);
  kickAnswers.set(scope.s, { broker: 'live', ...(environment === undefined ? {} : { brokerEnvironment: environment }) });
  await invoke(scope.t, scope.s, 'facets/touch', { noteId: 'second' }, on);
  expect(await stubIn(ns, scope.s).wakeNow()).toBe(true);
  await runDurableObjectAlarm(stubIn(ns, scope.s) as DurableObjectStub);
  expect(kicks.filter((k) => k.body.scopeId === scope.s)).not.toEqual([]);
  return scope;
}

describe('a supervised scope reaches the platform through its supervisor (#3466)', () => {
  beforeAll(() => {
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== PLATFORM_CONTROL_PLANE_URL) return realFetch(input, init);
      const body = JSON.parse(String(init?.body)) as WakeKick;
      kicks.push({ secret: new Headers(init?.headers).get(PLATFORM_SECRET_HEADER), body });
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

    const unpinned = await freshScope();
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

  it('answers a person\'s erasure, empty, before any kick, while a handoff and a marks read stay refused', async () => {
    const { t, s } = await pinnedScope(unconfirmed);
    const ask = (method: 'marks' | 'handOff' | 'eraseSubject') => stubIn(e.UNCONFIRMED_SCOPE, s).brokerAsk(method, t, s);
    // Every handoff was refused, so no broker holds this scope's messages: nothing to erase, and no refusal.
    expect(await ask('eraseSubject')).toEqual({ value: { messages: 0 }, error: null });
    for (const method of ['marks', 'handOff'] as const) {
      expect(await ask(method), method).toEqual({ value: null, error: expect.stringMatching(/refused for now: no trusted kick has confirmed/) });
    }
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
    const { t, s } = await pinnedScope(standalone);
    expect(await stubIn(e.STANDALONE_SCOPE, s).brokerAt(null, t, s)).toBeNull();
    expect(await stubIn(e.STANDALONE_SCOPE, s).brokerAt('preview-a', t, s)).toEqual(expect.stringMatching(/refused: it names another environment/));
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
});
