/**
 * D-90 (§5), the whole way in workerd: a scope queues a write in another app, its broker delivers it through
 * the control plane that ships, and the target's own deployment answers. Nothing between them is stubbed
 * (`queued-calls-world.ts`); the clock is the idle day's, so the real passes, returns and retries of every
 * simulated minute run, and each call is committed with the router's kick beside it.
 *
 * Each call is delivered once, whatever the target does meanwhile, and its receipt says by whom. While the
 * switch gives the calls to the broker, one that settles within the drain's hold is the broker's. One open for
 * longer is the broker's only where the drain runs no peer call any more (`DELIVERY_DRAIN_PEER_RETIRED`).
 */
import { createExecutionContext, env, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { principalId, scopeId, tenantId, platformActorId, type ScopeId } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER } from '@substrat-run/control-plane-api';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts/wire-headers';
import { brokerName, ulid } from '@substrat-run/kernel';
import type { PeerRetirement } from '../../src/peer-retirement-read.js';
import controlPlane, { RouterKicks } from '../../src/worker.js';
import { bindings, endDays, INSTALLED, MINUTE, run, settle, startPlatform, type Use } from './day.js';
import { appHost, CALLER, deployment, TARGET, target } from './queued-calls-world.js';
import { track } from './worker.js';

const tenant = tenantId.parse(ulid());
const owner = principalId.parse(ulid());
const caller = scopeId.parse(ulid());
const receiving = scopeId.parse(ulid());
const PAIR = `${tenant}:${CALLER}`;
let now = INSTALLED;
let logs: MockInstance<typeof console.log>;

const advance = async (ms: number, uses: readonly Use[] = []) => {
  await run(now, now + ms, uses);
  now += ms;
};
const rows = <T>(binding: string, scope: ScopeId, sql: string) =>
  runInDurableObject((bindings[binding] as DurableObjectNamespace).get((bindings[binding] as DurableObjectNamespace).idFromName(scope)), (_i, state) => state.storage.sql.exec(sql).toArray() as T[]);

/** What became of a call: its state and who delivered it, from the caller's journal, and how often the target wrote it. */
const fate = async (id: string, call: string) => {
  const [row] = await rows<{ status: string; result: string | null }>('QUEUE_CALLER', caller, `SELECT status, result FROM _substrat_platform_requests WHERE id = '${id}'`);
  const [wrote] = await rows<{ n: number }>('QUEUE_TARGET', receiving, `SELECT COUNT(*) AS n FROM target_lines WHERE line = '${call}'`);
  return { status: row!.status, by: ((JSON.parse(row!.result ?? 'null') ?? {}) as { deliveryPath?: string }).deliveryPath ?? null, wrote: wrote!.n };
};
const attemptsOf = async (id: string) => (await rows<{ attempts: number }>('QUEUE_CALLER', caller, `SELECT attempts FROM _substrat_platform_requests WHERE id = '${id}'`))[0]!.attempts;

const send = async (operation: string, call: string): Promise<string> => {
  const stub = await appHost(bindings, CALLER).getScope(owner, tenant, caller);
  const { id } = (await stub.invoke('caller/send', { operation, call })) as { id: string };
  // The router's kick for the response that committed it.
  const ctx = createExecutionContext();
  await track(new RouterKicks(ctx, env as never).fetch(new Request('https://control-plane/internal/drain-scope', {
    method: 'POST', body: JSON.stringify({ tenantId: tenant, scopeId: caller, platformRequests: true }),
  })));
  await waitOnExecutionContext(ctx);
  await settle();
  return id;
};

beforeAll(async () => {
  const host = await startPlatform();
  const staff = platformActorId.parse(ulid());
  const serve = { caller: deployment(bindings, CALLER), target: deployment(bindings, TARGET) };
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
    const version = ulid();
    await host.admin.registerVertical(staff, { slug: app, name, source: 'cli', ownerTenant: tenant });
    await host.admin.publishVersion(staff, {
      id: version, verticalSlug: app, version: `1.0.${version.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${name}-v1`, manifestJson: JSON.stringify({ platformBroker: true, platformBrokerSweepHandOff: true }), ...(app === CALLER ? { calls: [TARGET] } : {}),
    } as never);
    await host.admin.setVerticalServing(staff, app, { versionId: version, ref: `${name}-serving`, doClasses: [], migrationTag: 'v1' });
    await host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: app });
    await host.admin.activateScope(staff, tenant, scope);
    const ctx = createExecutionContext();
    const provisioned = await serve[name](new Request('https://app/internal/provision', {
      method: 'POST', headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: bindings.PLATFORM_SECRET as string },
      body: JSON.stringify({ tenantId: tenant, scopeId: scope, owner }),
    }), ctx);
    expect(provisioned.status, await provisioned.clone().text()).toBe(201);
    await waitOnExecutionContext(ctx);
  }
  await settle();
  // The scope hears that its calls are its broker's on the answer to its first ask.
  const first = await send('target/write', 'first');
  await advance(MINUTE);
  expect((await fate(first, 'first')).status).toBe('done');
}, 120_000);
afterAll(endDays);

/** The drain's own part, left on (the default) or taken off. */
const retire = (on: boolean) => {
  bindings.DELIVERY_DRAIN_PEER_RETIRED = on ? PAIR : undefined;
};
const reading = async (): Promise<PeerRetirement> => {
  const answer = await controlPlane.fetch(
    new Request(`https://control-plane/api/delivery-broker/peer-retirement?tenantId=${tenant}&app=${CALLER}`, { headers: { [DEV_ACTOR_HEADER]: ulid() } }),
    env as never, createExecutionContext());
  expect(answer.status, await answer.clone().text()).toBe(200);
  return answer.json();
};
/** The pass's last line about the calls it left alone. */
const passLine = () => logs.mock.calls.filter(([name]) => name === 'delivery-drain-peer-retired').at(-1)?.[1];

// Each case is about half an hour of simulated passes and alarms, a few tenths of a second of CPU.
describe.each([{ retired: false }, { retired: true }])('with the drain\'s part retired: $retired', ({ retired }) => {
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
    // The retirement stays named: without the broker owning the calls it means nothing.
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
    expect(passLine()).toMatchObject({ scopes: 0, heldCalls: 0, heldScopes: 1 });

    bindings.DELIVERY_BROKER_PEER = PAIR;
    // The scope hears it on its next ask, which the first call makes.
    await send('target/write', 'on-first');
    await advance(MINUTE);
    const again = await send('target/write', 'on-again');
    await advance(MINUTE);
    expect(await fate(again, 'on-again')).toEqual({ status: 'done', by: 'broker', wrote: 1 });
  }, 30_000);

  it('staff read which ones would need the drain: none the broker holds, and by name the one it lost', async () => {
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
    target.health = 'well';
    // Past the hour after which the pass used to run what a broker left.
    await advance(75 * MINUTE);
    // Nobody's: the pass counted it and left it, and the reading names it.
    expect(await fate(held, 'read-held')).toEqual({ status: 'done', by: 'broker', wrote: 1 });
    expect(await fate(lost, 'read-lost')).toEqual({ status: 'pending', by: null, wrote: 0 });
    expect(passLine()).toEqual({ scopes: 1, heldCalls: 1, overdueScopes: 1, overdueCalls: 1, crowdedCalls: 0, heldScopes: 0 });
    expect(await reading()).toMatchObject({
      ready: false, needs: { 'not-at-broker': 1 },
      scopes: [{ pending: 1, atBroker: 0, needs: [{ id: lost, why: 'not-at-broker', followsProcess: false }] }],
    });
    // The way back: the entry removed, the next pass runs it.
    retire(false);
    await advance(20 * MINUTE);
    expect(await fate(lost, 'read-lost')).toEqual({ status: 'done', by: 'drain', wrote: 1 });
    expect(await reading()).toMatchObject({ ready: true, scopes: [{ retired: false, pending: 0, needs: [] }] });
  }, 30_000);
});
