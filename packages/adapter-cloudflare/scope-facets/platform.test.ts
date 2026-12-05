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
 *   - a commit whose handoff ran before that pin (the pinning call's own) is handed off once by the
 *     existing durable alarm after it, across a reset, and never where the pin cannot be established.
 *
 * Every scope is fresh: storage carries across `it`s in this pool.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts/wire-headers';
import { brokerName, ulid, type BrokerCountDay, type HandoffMarks } from '@substrat-run/kernel';
import type { HandoffState } from '../src/delivery-handoff.js';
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
  handoffNow(): Promise<{ state: HandoffState | null; events: number }>;
}
const stub = (s: ScopeId) => e.PLATFORM_SCOPE.get(e.PLATFORM_SCOPE.idFromName(s)) as DurableObjectStub & PlatformStub;
const sweeper = () => e.FACET_SWEEPER.get(e.FACET_SWEEPER.idFromName(SCOPE_SWEEPER_NAME)) as unknown as ScopeSweeperDo;
const brokerMarks = (t: TenantId, s: ScopeId): Promise<HandoffMarks> =>
  (e.FACET_BROKER.get(e.FACET_BROKER.idFromName(brokerName(t, PLATFORM_APP))) as unknown as {
    marks(t: string, s: string): Promise<HandoffMarks>;
  }).marks(t, s);

/** What the scope's broker took in from it: its intake count, under no receiver. */
const brokerReceived = async (t: TenantId, s: ScopeId): Promise<number> => {
  const days = await (e.FACET_BROKER.get(e.FACET_BROKER.idFromName(brokerName(t, PLATFORM_APP))) as unknown as {
    counts(): Promise<BrokerCountDay[]>;
  }).counts();
  return days.filter((c) => c.scopeId === s && c.receiver === '' && c.outcome === 'received').reduce((n, c) => n + c.n, 0);
};

/** Reset the whole object, facet included, as a crash or an eviction would. */
const reset = (s: ScopeId) =>
  runInDurableObject(stub(s) as DurableObjectStub, (_instance, state) => {
    state.abort('scope-facets platform test: reset');
  }).catch(() => undefined);

async function freshScope(): Promise<{ t: TenantId; s: ScopeId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  return { t, s };
}

const invoke = async (t: TenantId, s: ScopeId, op: string, input: unknown) =>
  (await host.getScope(owner, t, s)).invoke(op, input);

/** A provisioned scope whose tenant the platform's own call has pinned: its first invoke. */
async function pinnedScope(): Promise<{ t: TenantId; s: ScopeId }> {
  const scope = await freshScope();
  await invoke(scope.t, scope.s, 'facets/touch', { noteId: 'first' });
  return scope;
}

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

describe('a supervised scope reaches the platform through its supervisor (#3466)', () => {
  beforeAll(() => {
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== PLATFORM_CONTROL_PLANE_URL) return realFetch(input, init);
      kicks.push({ secret: new Headers(init?.headers).get(PLATFORM_SECRET_HEADER), body: JSON.parse(String(init?.body)) as WakeKick });
      return Response.json({ drained: 0, done: 0, failed: 0, pending: 0, drain: 'deferred', wake: { platformRequests: 'pass', events: 'pass' } });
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
    const { t, s } = await pinnedScope();
    await invoke(t, s, 'facets/touch', { noteId: 'second' });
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
    const pinned = await pinnedScope();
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

  // The pinning call's own commit hands off inside the call, before the supervisor reads the reply
  // that pins the tenant, so that handoff is refused. What carries it is the existing durable retry:
  // the facet keeps it in storage and arms its wake by it, and the supervisor's alarm runs it.
  it("hands a commit made before the tenant's pin off once, by the alarm after the pin, across a reset", async () => {
    const { t, s } = await freshScope();
    await invoke(t, s, 'facets/touch', { noteId: 'first' });
    // Refused before the pin: the broker has nothing, and the retry waits under the facet's own ids.
    expect((await brokerMarks(t, s)).event).toBeUndefined();
    const waiting = await stub(s).handoffNow();
    expect(waiting.state).toEqual(expect.objectContaining({ tenantId: t, scopeId: s, retries: 1, due: expect.any(Number) }));
    expect(waiting.events).toBeGreaterThan(0);

    // The object resets; the pin, the retry and the alarm armed for it are all durable.
    await reset(s);
    await runDurableObjectAlarm(stub(s) as DurableObjectStub);
    expect((await until(() => brokerMarks(t, s), (m) => m.event !== undefined)).event).toEqual(expect.any(String));
    expect(await brokerReceived(t, s)).toBe(waiting.events);

    // Once: the retry is cleared, and another alarm hands nothing off again, to this tenant's broker or any other.
    const after = await stub(s).handoffNow();
    expect(after.state?.due).toBeUndefined();
    await runDurableObjectAlarm(stub(s) as DurableObjectStub);
    expect(await brokerReceived(t, s)).toBe(waiting.events);
    expect((await brokerMarks(tenantId.parse(ulid()), s)).event).toBeUndefined();
  });

  it.each([
    [
      'a call whose receipt names another tenant',
      async () => {
        const { t, s } = await freshScope();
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
