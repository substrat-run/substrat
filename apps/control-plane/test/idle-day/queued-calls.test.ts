/**
 * D-90 (§5), the whole way in workerd: a scope queues a write in another app, its broker delivers it through
 * the control plane that ships, and the target's own deployment answers. Nothing between them is stubbed
 * (`queued-calls-world.ts`); the clock is the idle day's, so the real passes, returns and retries of every
 * simulated minute run, and each call is committed with the router's kick beside it.
 *
 * Each call is delivered once, whatever the target does meanwhile, and its receipt says by whom. While the
 * switch gives the calls to the broker, one that settles within the drain's hold is the broker's. One open for
 * longer is the broker's only where the scope's drain is retired (`DELIVERY_DRAIN_RETIRED`) and its version is
 * recorded as one whose broker sees a call to its end.
 */
import { createExecutionContext, env, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { principalId, scopeId, tenantId, platformActorId, type ScopeId } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, VerticalClient } from '@substrat-run/control-plane-api';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts/wire-headers';
import { brokerName, INERT_SCOPE_REASON, previewScopeSlug, ulid } from '@substrat-run/kernel';
import { kickCoalescerName } from '@substrat-run/adapter-cloudflare';
import { BROKER_PEER_RETURNED_KICK } from '../../src/delivery-broker-switch.js';
import type { PeerRetirement } from '../../src/peer-retirement-read.js';
import controlPlane, { RouterKicks } from '../../src/worker.js';
import { bindings, endDays, INSTALLED, MINUTE, run, settle, startPlatform, type Use } from './day.js';
import { appHost, asks, CALLER, deployment, TARGET, target } from './queued-calls-world.js';
import { track } from './worker.js';

const tenant = tenantId.parse(ulid());
const owner = principalId.parse(ulid());
const caller = scopeId.parse(ulid());
const receiving = scopeId.parse(ulid());
const PAIR = `${tenant}:${CALLER}`;
/** The caller's versions: one recorded at push as seeing a queued call to its end, one that is not, and one with no broker. */
const [finishing, unrecorded, brokerless] = [ulid(), ulid(), ulid()];
const targetVersion = ulid();
const serveCaller = (versionId: string) => host.admin.setVerticalServing(staff, CALLER, { versionId, ref: 'caller-serving', doClasses: [], migrationTag: 'v1' } as never);
const staff = platformActorId.parse(ulid());
let host: Awaited<ReturnType<typeof startPlatform>>;
let now = INSTALLED;
let logs: MockInstance<typeof console.log>;

const advance = async (ms: number, uses: readonly Use[] = []) => {
  await run(now, now + ms, uses);
  now += ms;
};
const rows = <T>(binding: string, scope: ScopeId, sql: string) =>
  runInDurableObject((bindings[binding] as DurableObjectNamespace).get((bindings[binding] as DurableObjectNamespace).idFromName(scope)), (_i, state) => state.storage.sql.exec(sql).toArray() as T[]);

/** What became of a call: its state and who delivered it, from the caller's journal, and how often the target wrote it. */
const fate = async (id: string, call: string, from = caller, to = receiving) => {
  const [row] = await rows<{ status: string; result: string | null }>('QUEUE_CALLER', from, `SELECT status, result FROM _substrat_platform_requests WHERE id = '${id}'`);
  const [wrote] = await rows<{ n: number }>('QUEUE_TARGET', to, `SELECT COUNT(*) AS n FROM target_lines WHERE line = '${call}'`);
  return { status: row!.status, by: ((JSON.parse(row!.result ?? 'null') ?? {}) as { deliveryPath?: string }).deliveryPath ?? null, wrote: wrote!.n };
};
const attemptsOf = async (id: string) => (await rows<{ attempts: number }>('QUEUE_CALLER', caller, `SELECT attempts FROM _substrat_platform_requests WHERE id = '${id}'`))[0]!.attempts;

/** The calls the caller's drain object comes back for by name. */
const followedByName = () => {
  const ns = bindings.PLATFORM_DRAIN_KICK as DurableObjectNamespace;
  return runInDurableObject(ns.get(ns.idFromName(kickCoalescerName(tenant, caller))), async (_i, state) =>
    ((await state.storage.get<{ later?: { wants: string[] } }>('state'))?.later?.wants ?? []).flatMap((w) => (w.startsWith(BROKER_PEER_RETURNED_KICK) ? [w.slice(BROKER_PEER_RETURNED_KICK.length)] : [])));
};

/** One ask for the caller's drain, as the router makes it, or a broker. */
const kick = async (over: object = {}, from = caller) => {
  const ctx = createExecutionContext();
  await track(new RouterKicks(ctx, env as never).fetch(new Request('https://control-plane/internal/drain-scope', {
    method: 'POST', body: JSON.stringify({ tenantId: tenant, scopeId: from, platformRequests: true, ...over }),
  })));
  await waitOnExecutionContext(ctx);
  await settle();
};
const send = async (operation: string, call: string, from = caller, by = 'caller/send'): Promise<string> => {
  const stub = await appHost(bindings, CALLER).getScope(owner, tenant, from);
  const { id } = (await stub.invoke(by, { operation, call })) as { id: string };
  // The router's kick for the response that committed it.
  await kick({}, from);
  return id;
};

let serve: Record<'caller' | 'target', ReturnType<typeof deployment>>;
/** The app materializes the scope and seats its owner. */
const provisionInApp = async (name: 'caller' | 'target', scope: ScopeId) => {
  const ctx = createExecutionContext();
  const provisioned = await serve[name](new Request('https://app/internal/provision', {
    method: 'POST', headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: bindings.PLATFORM_SECRET as string },
    body: JSON.stringify({ tenantId: tenant, scopeId: scope, owner }),
  }), ctx);
  expect(provisioned.status, await provisioned.clone().text()).toBe(201);
  await waitOnExecutionContext(ctx);
};

beforeAll(async () => {
  host = await startPlatform();
  serve = { caller: deployment(bindings, CALLER), target: deployment(bindings, TARGET) };
  bindings.DISPATCH = {
    get: (ref: string) => ({
      fetch: (input: string | Request, init?: RequestInit) =>
        track((async () => {
          const ctx = createExecutionContext();
          const answer = await serve[ref.startsWith('caller') ? 'caller' : 'target'](new Request(input as string, init), ctx);
          await waitOnExecutionContext(ctx);
          return answer;
        })()),
    }),
  };
  vi.spyOn(console, 'log').mockImplementation(() => {});
  bindings.DELIVERY_BROKER_PEER = PAIR;
  bindings.ALLOW_DEV_ACTOR = 'true';
  await host.admin.createTenant(staff, { id: tenant, slug: 'acme', name: 'Acme' });
  for (const [app, scope, name] of [[CALLER, caller, 'caller'], [TARGET, receiving, 'target']] as const) {
    const version = app === CALLER ? finishing : targetVersion;
    await host.admin.registerVertical(staff, { slug: app, name, source: 'cli', ownerTenant: tenant });
    const publish = (id: string, record: object) => host.admin.publishVersion(staff, {
      id, verticalSlug: app, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${name}-v1`, manifestJson: JSON.stringify({ platformBroker: true, platformBrokerSweepHandOff: true, ...record }), ...(app === CALLER ? { calls: [TARGET] } : {}),
    } as never);
    if (app === CALLER) await publish(unrecorded, {});
    if (app === CALLER) await publish(brokerless, { platformBroker: false, platformBrokerSweepHandOff: false });
    await publish(version, { platformBrokerPeerFinish: true });
    await host.admin.setVerticalServing(staff, app, { versionId: version, ref: `${name}-serving`, doClasses: [], migrationTag: 'v1' });
    await host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: app });
    await host.admin.activateScope(staff, tenant, scope);
    await provisionInApp(name, scope);
  }
  await settle();
  // The scope hears that its calls are its broker's on the answer to its first ask.
  const first = await send('target/write', 'first');
  await advance(MINUTE);
  expect((await fate(first, 'first')).status).toBe('done');
}, 120_000);
afterAll(endDays);

/** The scope's drain, as it is by default or retired. */
const retire = (on: boolean) => {
  bindings.DELIVERY_DRAIN_RETIRED = on ? PAIR : undefined;
};
const reading = async (): Promise<PeerRetirement> => {
  const answer = await controlPlane.fetch(
    new Request(`https://control-plane/api/delivery-broker/peer-retirement?tenantId=${tenant}&app=${CALLER}`, { headers: { [DEV_ACTOR_HEADER]: ulid() } }),
    env as never, createExecutionContext());
  expect(answer.status, await answer.clone().text()).toBe(200);
  return answer.json();
};
/** The pass's last line about the calls it left alone. */
const passLine = () => logs.mock.calls.filter(([name]) => name === 'delivery-drain-retired').at(-1)?.[1];

/** How many calls the scope's drain object took because the broker held none of them. */
const taken = () => logs.mock.calls.filter(([name]) => name === 'peer-calls-taken').reduce((n, [, line]) => n + (JSON.parse(line as string) as { calls: number }).calls, 0);

// Each case is about half an hour of simulated passes and alarms, a few tenths of a second of CPU.
describe.each([{ retired: false }, { retired: true }])('with the drain retired: $retired', ({ retired }) => {
  beforeAll(() => retire(retired));

  it.each([
    { health: 'refusing', minutes: 3 }, { health: 'refusing', minutes: 12 },
    { health: 'losing', minutes: 3 }, { health: 'losing', minutes: 12 },
    { health: 'away', minutes: 3 }, { health: 'away', minutes: 12 },
  ] as const)('a target $health for $minutes min writes the call once, and the plain one behind it', async ({ health, minutes }) => {
    const call = `${health}-${minutes}-${retired}`;
    target.health = health;
    target.asked = 0;
    const id = await send('target/write', call);
    await advance(minutes * MINUTE);
    expect((await fate(id, call)).status).toBe('pending');
    // Every attempt spent reached the target: no drain of the pass spent one beside the broker's.
    expect(await attemptsOf(id)).toBe(target.asked);
    target.health = 'well';
    const plain = await send('target/write', `${call}-plain`);
    await advance(20 * MINUTE);
    expect(await fate(plain, `${call}-plain`)).toEqual({ status: 'done', by: 'broker', wrote: 1 });
    expect(await fate(id, call)).toEqual({ status: 'done', by: retired || minutes < 10 ? 'broker' : 'drain', wrote: 1 });
  }, 30_000);

  it('a process that runs for 25 min is followed to its end, and its call settles once', async () => {
    const call = `process-${retired}`;
    target.asked = 0;
    const id = await send('target/start', call);
    await advance(25 * MINUTE);
    expect(await fate(id, call)).toEqual({ status: 'pending', by: null, wrote: 0 });
    const host = appHost(bindings, TARGET);
    await (await host.getScope(owner, tenant, receiving)).invoke('target/sign', { call });
    await host.runDueJobs(tenant, receiving);
    await advance(20 * MINUTE);
    expect(await fate(id, call)).toMatchObject({ status: 'done', wrote: 1, ...(retired ? { by: 'broker' } : {}) });
    expect(target.asked).toBe(1);
  }, 30_000);
});

describe('a version not recorded as seeing a call to its end, its drain named as retired', () => {
  beforeAll(async () => {
    retire(true);
    await serveCaller(unrecorded);
  });
  afterAll(() => serveCaller(finishing));

  // An older broker asks for the drain without naming the call it hands back, and asks for nothing else.
  it.each([{ version: 'unrecorded', by: 'broker-kick' }, { version: 'finishing', by: null }])('$version: its broker\'s unnamed ask runs a call past the hold: $by', async ({ version, by }) => {
    if (version === 'finishing') await serveCaller(finishing);
    target.health = 'away';
    const call = `unnamed-${version}`;
    const id = await send('target/write', call);
    await advance(12 * MINUTE);
    expect(await reading()).toMatchObject({ ready: by === null, scopes: [{ owner: 'broker', brokerFinishes: by === null, retired: by === null }] });
    target.health = 'well';
    await kick({ broker: true });
    await advance(MINUTE);
    expect(await fate(id, call)).toMatchObject({ by, wrote: by === null ? 0 : 1 });
    await advance(20 * MINUTE);
    expect(await fate(id, call)).toEqual({ status: 'done', by: by ?? 'broker', wrote: 1 });
  }, 30_000);
});

describe('with calls pending', () => {
  beforeAll(() => retire(true));
  beforeEach(() => {
    logs = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('the switch taken off hands each to the drain once, and given back takes the next', async () => {
    target.health = 'away';
    const long = await send('target/write', 'off-long');
    await advance(12 * MINUTE);
    const short = await send('target/write', 'off-short');
    await advance(MINUTE);
    // The drain stays retired: a call the broker hands back is run all the same.
    bindings.DELIVERY_BROKER_PEER = undefined;
    await advance(MINUTE);
    target.health = 'well';
    const after = await send('target/write', 'off-after');
    await advance(20 * MINUTE);
    for (const [id, call] of [[long, 'off-long'], [short, 'off-short'], [after, 'off-after']] as const) {
      const end = await fate(id, call);
      expect(end, call).toMatchObject({ status: 'done', wrote: 1 });
      expect(end.by, call).not.toBe('broker');
    }
    expect(passLine()).toMatchObject({ scopes: 1, heldIntents: 0, overdueIntents: 0, overduePeerCalls: 0 });

    bindings.DELIVERY_BROKER_PEER = PAIR;
    // The scope hears it on its next ask, which the first call makes.
    await send('target/write', 'on-first');
    await advance(MINUTE);
    const again = await send('target/write', 'on-again');
    await advance(MINUTE);
    expect(await fate(again, 'on-again')).toEqual({ status: 'done', by: 'broker', wrote: 1 });
  }, 30_000);

  it('a call that settled is followed by name no more, while a process beside it still is', async () => {
    bindings.DELIVERY_BROKER_PEER = undefined;
    const process = await send('target/start', 'open-process');
    await advance(MINUTE);
    for (let i = 0; i < 6; i++) {
      const id = await send('target/write', `beside-${i}`);
      await advance(MINUTE);
      expect(await fate(id, `beside-${i}`)).toMatchObject({ status: 'done', wrote: 1 });
    }
    expect((await followedByName()).filter((id) => id !== process)).toEqual([]);
    const at = appHost(bindings, TARGET);
    await (await at.getScope(owner, tenant, receiving)).invoke('target/sign', { call: 'open-process' });
    await at.runDueJobs(tenant, receiving);
    await advance(75 * MINUTE);
    expect(await fate(process, 'open-process')).toMatchObject({ status: 'done', wrote: 1 });
    bindings.DELIVERY_BROKER_PEER = PAIR;
    // The scope hears it on its next ask, which this call makes.
    await send('target/write', 'beside-last');
    await advance(MINUTE);
  }, 30_000);

  it('the one the broker lost is taken by name, and the one it holds is left to it', async () => {
    target.health = 'away';
    const held = await send('target/write', 'read-held');
    const lost = await send('target/write', 'read-lost');
    await advance(MINUTE);
    const broker = (bindings.QUEUE_BROKER as DurableObjectNamespace).get((bindings.QUEUE_BROKER as DurableObjectNamespace).idFromName(brokerName(tenant, CALLER)));
    await advance(12 * MINUTE);
    expect(await reading()).toMatchObject({ ready: true, gaps: [], scopes: [{ scopeId: caller, owner: 'broker', retired: true, pending: 2, atBroker: 2, needs: [] }] });
    await runInDurableObject(broker, (_i, state) => {
      for (const [table, column] of [['broker_deliveries', 'message_id'], ['broker_messages', 'id']]) state.storage.sql.exec(`DELETE FROM ${table} WHERE ${column} = ?`, lost);
    });
    expect(await reading()).toMatchObject({
      ready: false, needs: { 'not-at-broker': 1 },
      scopes: [{ pending: 2, atBroker: 1, needs: [{ id: lost, why: 'not-at-broker', followsProcess: false }] }],
    });
    target.health = 'well';
    await advance(75 * MINUTE);
    expect(await fate(held, 'read-held')).toEqual({ status: 'done', by: 'broker', wrote: 1 });
    expect(await fate(lost, 'read-lost')).toEqual({ status: 'done', by: 'broker-kick', wrote: 1 });
    expect(taken()).toBe(1);
    expect(await reading()).toMatchObject({ ready: true, scopes: [{ retired: true, pending: 0, needs: [] }] });
  }, 30_000);

  it('one open while the switch is taken off and given back is still run, once', async () => {
    target.health = 'away';
    const id = await send('target/write', 'off-and-on');
    await advance(MINUTE);
    bindings.DELIVERY_BROKER_PEER = undefined;
    await advance(13 * MINUTE);
    bindings.DELIVERY_BROKER_PEER = PAIR;
    await advance(2 * MINUTE);
    expect(await fate(id, 'off-and-on')).toMatchObject({ status: 'pending', wrote: 0 });
    target.health = 'well';
    await advance(75 * MINUTE);
    expect(await fate(id, 'off-and-on')).toEqual({ status: 'done', by: 'broker-kick', wrote: 1 });
    // Its name was kept from when the broker handed it back: nobody had to find it.
    expect(taken()).toBe(0);
  }, 30_000);

  it('one its broker let go of, told by mistake that the scope is not live, is taken by name', async () => {
    target.health = 'away';
    const id = await send('target/write', 'let-go');
    await advance(MINUTE);
    Object.assign(asks, { decline: true, declined: 0 });
    await advance(6 * MINUTE);
    asks.decline = false;
    // The peer receiver's ask and the live receiver's: after both, the broker holds nothing of it.
    expect(asks.declined).toBeGreaterThanOrEqual(2);
    target.health = 'well';
    await advance(75 * MINUTE);
    expect(await fate(id, 'let-go')).toEqual({ status: 'done', by: 'broker-kick', wrote: 1 });
    expect(taken()).toBe(1);
  }, 30_000);

  it('one pending as the scope goes live is handed to its broker by the scope itself, its one ask lost or not', async () => {
    target.health = 'away';
    await serveCaller(brokerless);
    const older = await send('target/write', 'not-live-yet');
    await advance(3 * MINUTE);
    const id = await send('target/write', 'live-ask-lost');
    await advance(MINUTE);
    Object.assign(asks, { loseLive: true, lostLive: 0 });
    await serveCaller(finishing);
    await advance(12 * MINUTE);
    asks.loseLive = false;
    expect(asks.lostLive).toBe(1);
    expect(await fate(id, 'live-ask-lost')).toMatchObject({ status: 'pending', wrote: 0 });
    target.health = 'well';
    await advance(75 * MINUTE);
    expect(await fate(id, 'live-ask-lost')).toEqual({ status: 'done', by: 'broker', wrote: 1 });
    // The older one was past the hold before the scope woke and handed both over, so a drain had taken it by name. It ran once.
    expect(taken()).toBe(1);
    expect(await fate(older, 'not-live-yet')).toMatchObject({ status: 'done', wrote: 1 });
  }, 30_000);

  it('a suspended scope\'s call waits at the broker, and goes once the scope is back', async () => {
    target.health = 'away';
    const id = await send('target/write', 'suspended');
    await advance(MINUTE);
    await host.admin.suspendScope(staff, tenant, caller);
    target.health = 'well';
    await advance(40 * MINUTE);
    expect(await fate(id, 'suspended')).toMatchObject({ status: 'pending', wrote: 0 });
    expect(await reading()).toMatchObject({ ready: true, scopes: expect.arrayContaining([expect.objectContaining({ scopeId: caller, pending: 1, atBroker: 1 })]) });
    await host.admin.unsuspendScope(staff, tenant, caller);
    await advance(40 * MINUTE);
    expect(await fate(id, 'suspended')).toEqual({ status: 'done', by: 'broker', wrote: 1 });
    expect(taken()).toBe(0);
  }, 30_000);

  it('a failure of the control plane\'s own is the broker\'s to retry, and hands nothing back', async () => {
    const read = vi.spyOn(VerticalClient.prototype, 'getPendingPlatformRequest').mockRejectedValueOnce(new Error('the read failed'));
    const id = await send('target/write', 'own-failure');
    await advance(5 * MINUTE);
    expect(read.mock.calls.length).toBeGreaterThan(1);
    read.mockRestore();
    expect(await fate(id, 'own-failure')).toEqual({ status: 'done', by: 'broker', wrote: 1 });
  }, 30_000);
});

describe("a named environment's calls, to the same environment of the target", () => {
  const [staging, stagingTarget] = [scopeId.parse(ulid()), scopeId.parse(ulid())];
  /** What the router was asked to place. It dispatches to the target's environment, as the directory pairs them. */
  const placed: string[] = [];
  const effects = (to: 'none' | 'own-connections') => host.admin.setEnvironmentEffects(staff, { tenantId: tenant, vertical: CALLER, name: 'staging' }, to);

  beforeAll(async () => {
    retire(true);
    logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    for (const [app, name, scope, version] of [[CALLER, 'caller', staging, finishing], [TARGET, 'target', stagingTarget, targetVersion]] as const) {
      await host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: app, kind: 'preview', slug: previewScopeSlug(app, 'staging') });
      await host.admin.activateScope(staff, tenant, scope);
      await host.admin.bindScopeVersion(staff, tenant, scope, version);
      await host.admin.defineEnvironment(staff, { tenantId: tenant, vertical: app, name: 'staging' });
      await provisionInApp(name, scope);
    }
    bindings.PEER_CALLS = {
      invoke: async (from: { vertical: string; scopeId: string }, request: { operation: string; input?: unknown; idempotencyKey: string }) => {
        placed.push(request.idempotencyKey);
        const ctx = createExecutionContext();
        try {
          const answer = await serve.target(new Request('https://vertical/internal/vertical-invoke', {
            method: 'POST', headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: bindings.PLATFORM_SECRET as string },
            body: JSON.stringify({
              caller: { vertical: from.vertical, scope: from.scopeId }, tenantId: tenant, scopeId: stagingTarget,
              operation: request.operation, input: request.input, idempotencyKey: request.idempotencyKey,
            }),
          }), ctx);
          return answer.ok ? { ok: true, result: ((await answer.json()) as { result: unknown }).result } : { ok: false, status: answer.status, code: 'unavailable', message: '' };
        } catch {
          return { ok: false, status: 503, code: 'unavailable', message: '' };
        } finally {
          await waitOnExecutionContext(ctx);
        }
      },
    };
  }, 60_000);

  it.each(['none', 'own-connections'] as const)('with its effects %s: the environment\'s own broker takes each to its end, past the drain\'s hold, and production is never asked', async (given) => {
    await effects(given);
    target.health = 'well';
    // The scope hears whose its calls are on its next ask, which the first call makes.
    const first = await send('target/write', `env-${given}-first`, staging);
    await advance(MINUTE);
    // Held before the scope was live, and handed over by the scope itself: no drain ran it.
    expect(await fate(first, `env-${given}-first`, staging, stagingTarget)).toEqual({ status: 'done', by: 'broker', wrote: 1 });
    target.health = 'away';
    const long = `env-${given}-long`;
    const id = await send('target/write', long, staging);
    await advance(12 * MINUTE);
    expect(await reading()).toMatchObject({
      ready: true, gaps: [], scopes: expect.arrayContaining([expect.objectContaining({ scopeId: staging, environment: 'staging', owner: 'broker', brokerFinishes: true, retired: true, pending: 1, atBroker: 1 })]),
    });
    target.health = 'well';
    await advance(20 * MINUTE);
    expect(await fate(id, long, staging, stagingTarget)).toEqual({ status: 'done', by: 'broker', wrote: 1 });
    expect(await rows('QUEUE_TARGET', receiving, `SELECT line FROM target_lines WHERE line = '${long}'`)).toEqual([]);
    expect(placed).toContain(id);
  }, 30_000);

  it('one its own broker lost is taken by name, and production\'s broker is not the one asked', async () => {
    target.health = 'away';
    const id = await send('target/write', 'env-lost', staging);
    await advance(MINUTE);
    const broker = bindings.QUEUE_BROKER as DurableObjectNamespace;
    await runInDurableObject(broker.get(broker.idFromName(brokerName(tenant, CALLER, 'staging'))), (_i, state) => {
      expect(state.storage.sql.exec(`DELETE FROM broker_deliveries WHERE message_id = ?`, id).rowsWritten).toBeGreaterThan(0);
      state.storage.sql.exec(`DELETE FROM broker_messages WHERE id = ?`, id);
    });
    target.health = 'well';
    await advance(75 * MINUTE);
    expect(await fate(id, 'env-lost', staging, stagingTarget)).toEqual({ status: 'done', by: 'broker-kick', wrote: 1 });
  }, 30_000);

  it('given no connections, whatever else it queues is settled inert, as before', async () => {
    await effects('none');
    const mail = await send('', '', staging, 'caller/mail');
    await advance(12 * MINUTE);
    const [row] = await rows<{ status: string; last_error: string }>('QUEUE_CALLER', staging, `SELECT status, last_error FROM _substrat_platform_requests WHERE id = '${mail}'`);
    expect(row).toEqual({ status: 'failed', last_error: INERT_SCOPE_REASON });
  }, 30_000);
});
