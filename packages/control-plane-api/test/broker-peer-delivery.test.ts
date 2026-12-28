/**
 * D-90 (§5), end to end on the pure host, with the broker delivering the queued call instead of the drain.
 *
 * The same world as `queued-peer-write.test.ts` — a calling app queuing a write in contract-tests'
 * process app through `ctx.requestPlatform`, the target's real door (`mountPlatformSurface`) over a
 * `SqliteScopeHost`, a real `VerticalClient` — but the calling scope hands its intents to an
 * `InProcessDeliveryBroker`, and under the `peer` mode its queued call is owed the broker's peer receiver,
 * whose delivery is the platform's own (`brokerPeerDelivery`: the shared step and `peerInvokeHandler`).
 *
 * Pinned:
 * - the three outcomes are the drain's: a receipt at commit, `done` with the result and `peer-call.done`,
 *   a door's refusal `refused` with its code and `peer-call.refused` — and the drain is never asked;
 * - the authority is re-checked at delivery: a grant revoked after the call was queued refuses it;
 * - one effect through a crash between the target's write and the settle, and through the drain and the
 *   broker both delivering the same call: the target's write runs once and one outcome is written;
 * - a call held by the team's pause waits at the broker until the pause ends, never at the drain;
 * - a call that starts a process is settled accepted and followed by the broker to the run's end, without
 *   the drain, a run still going asked again after the wait; a run that never ends is ended refused at the
 *   platform's limit on following a process, on the broker path; a broker reset between the start and the
 *   follow, and a rollback to a broker that hands a started process to the drain, lose and double nothing;
 * - who delivered each call is on its receipt: `broker` when the broker did, the drain's own path when
 *   the drain did (`deliveryPath`), so the switch can be judged on what ran;
 * - the platform's switch flipped either way with calls in flight: a call owed the broker when the
 *   platform takes peer calls back goes to the drain, and one handed off before the scope was told
 *   `peer` stays the drain's after it is; each runs once and settles once, attributed to who ran it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { InProcessDeliveryBroker, SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { assertAllowed, DeliveryFailure, liveIntentReceiver, peerIntentReceiver, ulid, type DeliveryReceiver, type ScopeHost } from '@substrat-run/kernel';
import {
  isPlatformRequest,
  moduleManifest,
  PEER_CALL_DONE,
  PEER_CALL_REFUSED,
  PEER_INVOKE_KIND,
  peerInvokeAnswerOf,
  permissionKey,
  platformActorId,
  platformRequestId,
  principalId,
  scopeId,
  tenantId,
  type CommandAnswer,
  type PermissionKey,
  type PlatformRequestId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { PROCESS_MODULE_ID, PROCESS_WRITE_KEY, QUEUED_PROCESS_PEER, processMod, testOperations } from '@substrat-run/contract-tests';
import { mountPlatformSurface, type VerticalScopeHost } from '@substrat-run/vertical-host';
import { brokerPeerDelivery } from '../src/broker-peer-delivery.js';
import { drainScopePlatformRequests, PEER_PROCESS_FOLLOW_MAX_MS, peerInvokeHandler } from '../src/platform-drain.js';
import { VerticalClient } from '../src/vertical-client.js';

const TARGET = 'process-vertical';
/** The control plane's hold for a live scope's young intents (`BROKER_LIVE_HOLD_MS` in apps/control-plane). */
const BROKER_LIVE_HOLD_MS = 10 * 60_000;
const CALLER = QUEUED_PROCESS_PEER;
const SEND = permissionKey.parse('caller:send');
const SECRET = 'sekret';
type Env = { PLATFORM_SECRET: string };

const callerMod = {
  manifest: moduleManifest.parse({
    id: '@test/queued-caller',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: 'caller:send', description: 'queue a call to the process app, and read its answer' }],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'queued-caller',
  }),
  migrations: [],
  ...testOperations({
    'caller/send': async (ctx, raw) => {
      assertAllowed(await ctx.check(SEND));
      const { operation, input } = raw as { operation: string; input: unknown };
      return { id: ctx.requestPlatform({ kind: PEER_INVOKE_KIND, payload: { vertical: TARGET, operation, input } }) };
    },
    'caller/answer': async (ctx, raw) => {
      assertAllowed(await ctx.check(SEND));
      const { id } = raw as { id: string };
      const request = ctx.platformRequests({ kind: PEER_INVOKE_KIND, limit: 50 }).filter(isPlatformRequest).find((r) => r.id === id);
      return request ? peerInvokeAnswerOf(request) : null;
    },
  }),
};

describe('the broker delivers a queued write in another app (D-90 §5, switch on)', () => {
  const staff = platformActorId.parse(ulid());
  const person = principalId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let client: VerticalClient;
  const brokers = new Map<string, InProcessDeliveryBroker>();
  /** The brokers' clock: each pass moves it an hour on, so every retry is due. */
  let clock = Date.now();
  /** What the live receiver asked the drain to run. */
  const asks: string[] = [];
  /** The next settle by the broker throws, as a crash between the target's write and the settle. */
  let crashSettle = false;
  /** The control plane's switch, as the platform's half reads it at delivery (`DELIVERY_BROKER_PEER`). */
  let platformPeerOn = true;
  /** The live receiver's ask runs the real drain over the scope, as the hosted ask does, when set. */
  let driveRunsDrain = false;
  /** The target's deployment answers this many more calls with a 503, as a transient failure. */
  let failCalls = 0;
  /** The team's background work is paused until this instant (D-88), when set. */
  let pausedUntil: string | null = null;
  /** The platform's clock for following a process (`PeerInvokeDeps.now`), when set: epoch ms. */
  let peerNow: number | null = null;
  /** The broker runs as a build from before it followed a process (a rollback), when set. */
  let rolledBack = false;
  /** Each reset gives a tenant's broker a fresh, empty store. */
  let generation = 0;
  const retired: InProcessDeliveryBroker[] = [];
  const resetBroker = (t: TenantId) => {
    const b = brokers.get(t);
    if (b) retired.push(b);
    brokers.delete(t);
    generation++;
  };

  const contextOf = async (t: TenantId, s: ScopeId) => {
    const record = await host.admin.getScopeRecord(staff, t, s);
    if (!record) return null;
    return {
      tenantId: t,
      scopeId: s,
      vertical: CALLER,
      scope: { kind: record.kind, forkedFrom: record.forkedFrom ?? null },
      lifecycle: { scope: 'active' as const, tenant: 'active' as const },
    };
  };
  /** The platform's half: null (handed back to the drain) while its switch does not name the scope. */
  const brokerContextOf = async (t: TenantId, s: ScopeId) => (platformPeerOn ? contextOf(t, s) : null);
  const ids = (m: { tenantId: string; scopeId: string }) => ({ t: tenantId.parse(m.tenantId), s: scopeId.parse(m.scopeId) });
  const brokerOf = (tenant: string) => {
    let b = brokers.get(tenant);
    if (!b) {
      const live = liveIntentReceiver({
        state: (m) => host.intentDeliveryState(ids(m).t, ids(m).s, m.id),
        drive: async (m) => {
          asks.push(m.id);
          // The live receiver names a queued peer call it delivers: the recorded way back to the drain.
          if (driveRunsDrain) await brokerKick({ t: ids(m).t, caller: ids(m).s }, m.type === PEER_INVOKE_KIND ? [m.id] : []);
          return 'driven';
        },
        settleWaitsMs: [0],
        sleep: async () => {},
      });
      const deliver = brokerPeerDelivery({
        host: host as unknown as ScopeHost,
        actor: staff,
        resolveVerticalForScope: async () => client,
        contextOf: brokerContextOf,
        options: () => ({ backgroundPause: { pausedUntil: async () => pausedUntil } }),
        now: () => new Date(peerNow ?? Date.now()),
      });
      const read = (m: { tenantId: string; scopeId: string; id: string }) => host.getPendingPlatformRequest(ids(m).t, ids(m).s, m.id);
      const settle = async (m: { tenantId: string; scopeId: string; id: string }, outcome: Parameters<typeof host.settlePlatformRequest>[3]) => {
        if (crashSettle) {
          crashSettle = false;
          throw new Error('the broker stopped between the call and the settle');
        }
        await host.settlePlatformRequest(ids(m).t, ids(m).s, platformRequestId.parse(m.id), outcome);
      };
      const current = peerIntentReceiver({ read, deliver, settle, fallback: live });
      // A broker from before it followed a process: it reads `running` as the drain's (its strict wire knows
      // no such answer), and hands a call that started a process to the drain once it is settled accepted.
      const before: DeliveryReceiver = {
        deliver: async (m) => {
          const request = await read(m);
          if (request === null) return;
          const answer = await deliver(m, request);
          if ('owned' in answer || 'deferred' in answer || 'running' in answer) return live.deliver(m);
          await settle(m, answer.settle);
          if (answer.follow === true && answer.settle.status === 'pending') return live.deliver(m);
          if (answer.settle.status === 'pending') throw new DeliveryFailure(`peer call ${m.id} is still pending`, { status: 503 });
        },
      };
      b = new InProcessDeliveryBroker({
        file: join(dir, `broker-${tenant}-${generation}.sqlite`),
        now: () => clock,
        live: { receiver: live },
        peer: {
          receiver: { deliver: (m) => (rolledBack ? before : current).deliver(m) },
        },
      });
      brokers.set(tenant, b);
    }
    return b;
  };
  const deliverDue = async (t: TenantId) => {
    clock += 60 * 60_000;
    await brokerOf(t).deliverDue();
  };

  let worlds = 0;
  const world = async () => {
    const t = tenantId.parse(ulid());
    const caller = scopeId.parse(ulid());
    const target = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `acme-broker-${++worlds}`, name: 'Acme' });
    for (const key of ['process', 'queued-caller']) await host.admin.grantEntitlement(staff, t, key);
    for (const [s, vertical] of [[caller, CALLER], [target, TARGET]] as const) {
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
      await host.admin.activateScope(staff, t, s);
    }
    // The switch, on for the calling scope: its queued peer calls go to the broker's peer receiver.
    await host.applyDeliveryMode(t, caller, 'live', false, false, true);
    await host.admin.grant(staff, { principalId: person, permission: SEND, node: { tenantId: t, scopeId: caller }, grantedBy: person });
    const node = { tenantId: t, scopeId: target };
    await host.admin.grant(staff, { principalId: person, permission: PROCESS_WRITE_KEY as PermissionKey, node, grantedBy: person });
    await (await host.getScope(person, t, target)).invoke('proc/add-doc', { docId: 'd1', title: 'A' });
    return { t, caller, target };
  };

  const send = async (w: { t: TenantId; caller: ScopeId }, operation: string, input: unknown) =>
    ((await (await host.getScope(person, w.t, w.caller)).invoke('caller/send', { operation, input })) as { id: PlatformRequestId }).id;
  const answer = async (w: { t: TenantId; caller: ScopeId }, id: string) =>
    (await (await host.getScope(person, w.t, w.caller)).invoke('caller/answer', { id })) as CommandAnswer | null;
  const title = async (w: { t: TenantId; target: ScopeId }) =>
    ((await (await host.getScope(person, w.t, w.target)).invoke('proc/read-doc', { docId: 'd1' })) as { title: string }).title;
  const outcomes = async (w: { t: TenantId; caller: ScopeId }) =>
    (await host.admin.readUndrainedEvents(staff, w.t, w.caller, 500))
      .filter((e) => e.type === PEER_CALL_DONE || e.type === PEER_CALL_REFUSED)
      .map((e) => [e.type, e.entity.entityId, (e.payload as { code: string | null }).code]);
  /** Who delivered each settled call, as its receipt records it (`deliveryPath`), by id. */
  const paths = async (w: { t: TenantId; caller: ScopeId }) =>
    Object.fromEntries(
      (await host.listPlatformRequestHistory(w.t, w.caller))
        .filter((r) => isPlatformRequest(r) && r.kind === PEER_INVOKE_KIND && r.status !== 'pending')
        .map((r) => [r.id, ((r as { result?: { deliveryPath?: string } | null }).result ?? {}).deliveryPath ?? null]),
    );
  /**
   * One pass of the platform's drain over the calling scope: the default path, still there. `path` is
   * the drain's own trigger for a live app, as `drainOneScope` stamps it.
   */
  const drain = async (
    w: { t: TenantId; caller: ScopeId },
    path: 'drain' | 'broker-kick' = 'drain',
    options: Parameters<typeof drainScopePlatformRequests>[3] = undefined,
  ) => {
    const journal = {
      listPlatformRequests: (t: TenantId, s: ScopeId) => host.listPlatformRequests(t, s),
      settlePlatformRequest: (...args: Parameters<SqliteScopeHost['settlePlatformRequest']>) => host.settlePlatformRequest(...args),
    } as unknown as Parameters<typeof drainScopePlatformRequests>[0];
    return drainScopePlatformRequests(journal, { ...(await contextOf(w.t, w.caller))!, deliveryPath: path }, {
      [PEER_INVOKE_KIND]: peerInvokeHandler({ host: host as unknown as ScopeHost, actor: staff, resolveVerticalForScope: async () => client }),
    }, options);
  };
  /**
   * The drain a broker's kick runs, as `drainOneScope` runs it for a live scope: the live receiver's ask,
   * and the drain object's return for what such an ask left pending (`BROKER_INTENT_RETURNS_MS`). While the
   * platform's switch gives the scope's peer calls to the broker, its young ones are left to the broker,
   * except those the live receiver named (`returned`).
   */
  const brokerKick = (w: { t: TenantId; caller: ScopeId }, returned: readonly string[] = []) =>
    drain(w, 'broker-kick', platformPeerOn
      ? { brokerPeerHold: { from: new Date(Date.now() - BROKER_LIVE_HOLD_MS).toISOString(), returned: new Set(returned) } }
      : undefined);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-broker-peer-'));
    host = new SqliteScopeHost({ dir, deliveryBroker: ({ tenantId: t }) => brokerOf(t), deliveryHandoff: 'by-mode' });
    host.registerModule(processMod);
    host.registerModule(callerMod);
    host.registerJob(PROCESS_MODULE_ID as never, 'proc-rename', async (pass) => {
      const { docId, title: next } = pass.payload as { docId: string; title: string };
      await pass.step('rename', async () => (await pass.scope()).invoke('proc/rename-doc', { docId, title: next }));
      return { done: true };
    });
    const deployment = {
      verticalInvokeLocal: async (...args: Parameters<NonNullable<VerticalScopeHost['verticalInvokeLocal']>>) => {
        const [caller, t, s, operation, input, options] = args;
        return (await host.getVerticalScope(caller, t, s)).invoke(operation, input, options);
      },
      verticalRunStatusLocal: async (...args: Parameters<NonNullable<VerticalScopeHost['verticalRunStatusLocal']>>) => {
        const [caller, t, s, runId] = args;
        return (await host.getVerticalScope(caller, t, s)).runStatus!(runId);
      },
    } as unknown as VerticalScopeHost;
    const door = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(door, { platformSecret: (env) => env.PLATFORM_SECRET, hostFor: () => deployment, roles: [], ownerRoleKey: 'admin' });
    client = new VerticalClient({
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        // A transient failure of the target's deployment: the call never reaches its door.
        if (failCalls > 0 && new URL(request.url).pathname === '/internal/vertical-invoke') {
          failCalls--;
          return new Response('upstream unavailable', { status: 503 });
        }
        return door.fetch(request, { PLATFORM_SECRET: SECRET });
      }) as typeof fetch,
      baseUrl: 'https://target.internal',
      platformSecret: SECRET,
    });
  });

  afterAll(async () => {
    await host.close();
    for (const b of [...brokers.values(), ...retired]) b.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a receipt at commit, done with the result once the broker delivers it, and a grant revoked after queuing refuses the next', async () => {
    const w = await world();
    asks.length = 0;
    const id = await send(w, 'proc/rename-doc', { docId: 'd1', title: 'B' });
    expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });

    await deliverDue(w.t);
    expect(await answer(w, id)).toEqual({ outcome: 'done', result: { docId: 'd1', previous: 'A' } });
    expect(await title(w)).toBe('B');
    expect(await outcomes(w)).toEqual([[PEER_CALL_DONE, id, null]]);

    // Queued while the grant stands, revoked before the broker delivers it: refused at the door.
    const next = await send(w, 'proc/rename-doc', { docId: 'd1', title: 'C' });
    await host.admin.revokeFromPeer(staff, { vertical: CALLER, node: { tenantId: w.t, scopeId: w.target }, reason: 'stop it' });
    await deliverDue(w.t);
    expect(await answer(w, next)).toMatchObject({ outcome: 'refused', code: 'forbidden' });
    expect(await title(w)).toBe('B');
    expect((await outcomes(w)).at(-1)).toEqual([PEER_CALL_REFUSED, next, 'forbidden']);
    // The drain was never asked: the broker delivered both, and the delivered one's receipt says so.
    expect(asks).toEqual([]);
    expect((await paths(w))[id]).toBe('broker');
  });

  it('one effect and one outcome through a crash between the write and the settle, and with the drain delivering the same call', async () => {
    const w = await world();
    const id = await send(w, 'proc/rename-doc', { docId: 'd1', title: 'B' });
    crashSettle = true;
    await deliverDue(w.t);
    // The target wrote; the caller's row is still pending.
    expect(await title(w)).toBe('B');
    expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });

    // The drain reaches it first: its call, keyed by the same id, gets the target's recorded answer.
    expect(await drain(w)).toMatchObject({ done: 1 });
    // The broker's retry finds it settled and calls nothing.
    await deliverDue(w.t);
    expect(await answer(w, id)).toEqual({ outcome: 'done', result: { docId: 'd1', previous: 'A' } });
    expect(await outcomes(w)).toEqual([[PEER_CALL_DONE, id, null]]);
    // The drain's settle landed: the receipt names it, not the broker that made the first call.
    expect((await paths(w))[id]).toBe('drain');
  });

  it('the platform takes peer calls back with one in flight: the drain delivers it once, and its receipt names the drain', async () => {
    const w = await world();
    asks.length = 0;
    driveRunsDrain = true;
    try {
      const id = await send(w, 'proc/rename-doc', { docId: 'd1', title: 'B' });
      // Owed the broker's peer receiver at accept; the platform's switch goes off before it is delivered.
      platformPeerOn = false;
      await deliverDue(w.t);
      expect(asks).toEqual([id]);
      expect(await answer(w, id)).toEqual({ outcome: 'done', result: { docId: 'd1', previous: 'A' } });
      // The switch back on: a later pass finds it settled and calls nothing.
      platformPeerOn = true;
      await deliverDue(w.t);
      await drain(w);
      expect(await title(w)).toBe('B');
      expect(await outcomes(w)).toEqual([[PEER_CALL_DONE, id, null]]);
      expect((await paths(w))[id]).toBe('broker-kick');
    } finally {
      platformPeerOn = true;
      driveRunsDrain = false;
    }
  });

  it('a call handed off before the scope is told peer stays the drain\'s after it is; the next one is the broker\'s', async () => {
    const w = await world();
    asks.length = 0;
    await host.applyDeliveryMode(w.t, w.caller, 'live', false, false, false);
    const before = await send(w, 'proc/rename-doc', { docId: 'd1', title: 'B' });
    // The switch comes on with that call in flight, owed the live receiver at accept; the drain's
    // backstop reaches it first.
    await host.applyDeliveryMode(w.t, w.caller, 'live', false, false, true);
    expect(await drain(w)).toMatchObject({ done: 1 });
    const after = await send(w, 'proc/rename-doc', { docId: 'd1', title: 'C' });
    await deliverDue(w.t);
    await deliverDue(w.t);
    // The live delivery of `before` found it settled and asked nothing; `after` was the broker's own.
    expect(asks).toEqual([]);
    expect(await title(w)).toBe('C');
    expect(await answer(w, before)).toEqual({ outcome: 'done', result: { docId: 'd1', previous: 'A' } });
    expect(await answer(w, after)).toEqual({ outcome: 'done', result: { docId: 'd1', previous: 'B' } });
    expect(await outcomes(w)).toEqual([[PEER_CALL_DONE, before, null], [PEER_CALL_DONE, after, null]]);
    expect(await paths(w)).toEqual({ [before]: 'drain', [after]: 'broker' });
  });

  it('a transient failure goes back to the broker, which retries it: the drain object\'s return leaves the call alone', async () => {
    const w = await world();
    asks.length = 0;
    const id = await send(w, 'proc/rename-doc', { docId: 'd1', title: 'B' });
    failCalls = 1;
    await deliverDue(w.t);
    expect(failCalls).toBe(0);
    expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });
    // The drain object comes back for what a broker's ask left pending, before the broker's next attempt.
    expect(await brokerKick(w)).toMatchObject({ drained: 0, pending: 1, peerLeftToBroker: 1 });
    expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });
    // The broker's retry delivers it, once.
    await deliverDue(w.t);
    expect(await answer(w, id)).toEqual({ outcome: 'done', result: { docId: 'd1', previous: 'A' } });
    expect(await title(w)).toBe('B');
    expect(await outcomes(w)).toEqual([[PEER_CALL_DONE, id, null]]);
    expect((await paths(w))[id]).toBe('broker');
    expect(asks).toEqual([]);
  });

  it('the going-live pass holds no peer call, and names those it ran so its return can follow them', async () => {
    const w = await world();
    asks.length = 0;
    const id = await send(w, 'proc/rename-doc', { docId: 'd1', title: 'B' });
    failCalls = 1;
    await deliverDue(w.t);
    expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });
    const seed = { brokerPeerHold: { from: new Date(Date.now() - BROKER_LIVE_HOLD_MS).toISOString(), seed: true as const } };
    const report = await drain(w, 'broker-kick', seed);
    expect(report).toMatchObject({ done: 1, peerSeeded: [id] });
    expect(report.peerLeftToBroker).toBeUndefined();
    // The broker's retry finds it settled, and delivers nothing twice.
    await deliverDue(w.t);
    expect(await title(w)).toBe('B');
    expect(await outcomes(w)).toEqual([[PEER_CALL_DONE, id, null]]);
    expect(asks).toEqual([]);
  });

  it('a broker kick for another call leaves a call the broker owns to the broker', async () => {
    const w = await world();
    asks.length = 0;
    // Owed the broker's peer receiver; its first attempt fails, so it waits for its retry.
    const owned = await send(w, 'proc/rename-doc', { docId: 'd1', title: 'B' });
    failCalls = 1;
    await deliverDue(w.t);
    expect(await answer(w, owned)).toEqual({ outcome: 'accepted', handle: owned });
    // Another call, handed off before the scope was told `peer` again, is owed the live receiver, whose
    // ask names it and drains the scope as the broker's kick.
    await host.applyDeliveryMode(w.t, w.caller, 'live', false, false, false);
    const other = await send(w, 'proc/rename-doc', { docId: 'd1', title: 'C' });
    await host.applyDeliveryMode(w.t, w.caller, 'live', false, false, true);
    await brokerKick(w, [other]);
    expect(await answer(w, other)).toEqual({ outcome: 'done', result: { docId: 'd1', previous: 'A' } });
    expect(await answer(w, owned)).toEqual({ outcome: 'accepted', handle: owned });
    // The broker's retry delivers the call it owns; the live delivery of the other finds it settled.
    await deliverDue(w.t);
    expect(await title(w)).toBe('B');
    expect(await paths(w)).toEqual({ [owned]: 'broker', [other]: 'broker-kick' });
    expect(await outcomes(w)).toEqual([[PEER_CALL_DONE, other, null], [PEER_CALL_DONE, owned, null]]);
    expect(asks).toEqual([]);
  });

  it('the platform takes peer calls back with a retry waiting: the drain delivers it once, by the way back', async () => {
    const w = await world();
    asks.length = 0;
    driveRunsDrain = true;
    try {
      const id = await send(w, 'proc/rename-doc', { docId: 'd1', title: 'B' });
      failCalls = 1;
      await deliverDue(w.t);
      expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });
      // The switch goes off while the broker's retry waits: the retry is handed back, and the live
      // receiver's ask, naming the call, runs it through the drain.
      platformPeerOn = false;
      await deliverDue(w.t);
      expect(asks).toEqual([id]);
      expect(await answer(w, id)).toEqual({ outcome: 'done', result: { docId: 'd1', previous: 'A' } });
      // Nothing runs it again: not the drain object's return, not a later broker pass.
      await brokerKick(w);
      await deliverDue(w.t);
      expect(await title(w)).toBe('B');
      expect(await outcomes(w)).toEqual([[PEER_CALL_DONE, id, null]]);
      expect((await paths(w))[id]).toBe('broker-kick');
    } finally {
      platformPeerOn = true;
      driveRunsDrain = false;
      failCalls = 0;
    }
  });

  it('a call held by the team’s pause waits at the broker, nothing spent, and is delivered once the pause ends', async () => {
    const w = await world();
    asks.length = 0;
    const id = await send(w, 'proc/rename-doc', { docId: 'd1', title: 'B' });
    pausedUntil = new Date(clock + 2 * 60 * 60_000).toISOString();
    try {
      // The platform's answer says when the pause ends, so the broker asks again then and not before.
      const platform = brokerPeerDelivery({
        host: host as unknown as ScopeHost,
        actor: staff,
        resolveVerticalForScope: async () => client,
        contextOf: brokerContextOf,
        options: () => ({ backgroundPause: { pausedUntil: async () => pausedUntil } }),
      });
      const row = await host.getPendingPlatformRequest(w.t, w.caller, platformRequestId.parse(id));
      expect(await platform({ tenantId: w.t, scopeId: w.caller }, row!)).toEqual({
        deferred: true, reason: expect.stringContaining('paused'), until: pausedUntil,
      });
      await deliverDue(w.t);
      expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });
      expect(await title(w)).toBe('A');
    } finally {
      pausedUntil = null;
    }
    await deliverDue(w.t);
    expect(await answer(w, id)).toEqual({ outcome: 'done', result: { docId: 'd1', previous: 'A' } });
    expect((await paths(w))[id]).toBe('broker');
    expect(asks).toEqual([]);
  });

  it('a row that did not decode is refused by the platform’s step, as the drain refuses it, never handed back', async () => {
    const w = await world();
    const id = await send(w, 'proc/rename-doc', { docId: 'd1', title: 'B' });
    const row = await host.getPendingPlatformRequest(w.t, w.caller, platformRequestId.parse(id));
    const platform = brokerPeerDelivery({
      host: host as unknown as ScopeHost,
      actor: staff,
      resolveVerticalForScope: async () => client,
      contextOf: brokerContextOf,
    });
    const answered = await platform({ tenantId: w.t, scopeId: w.caller }, { ...row!, decodeError: 'payload: expected object' });
    expect(answered).toMatchObject({ settle: { status: 'failed', failure: { code: 'validation_failed' } } });
    expect(await title(w)).toBe('A');
  });

  it('a call that starts a process is settled accepted and followed by the broker to the run’s end, never by the drain', async () => {
    const w = await world();
    asks.length = 0;
    const id = await send(w, 'proc/start', { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B' });
    await deliverDue(w.t);
    expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });
    // The run has not stepped yet: asked again, it is still running, and the call stays accepted.
    await deliverDue(w.t);
    expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });

    expect(await host.runDueJobs(w.t, w.target)).toMatchObject({ failed: 0 });
    expect(await title(w)).toBe('B');
    await deliverDue(w.t);
    expect(await answer(w, id)).toMatchObject({ outcome: 'done' });
    expect(await outcomes(w)).toEqual([[PEER_CALL_DONE, id, null]]);
    expect((await paths(w))[id]).toBe('broker');
    expect(asks).toEqual([]);
  });

  it('a run that never ends is ended refused on the broker path, at the platform’s limit on following a process', async () => {
    const w = await world();
    asks.length = 0;
    const id = await send(w, 'proc/start', { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B' });
    await deliverDue(w.t);
    expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });
    // Nothing steps the run. Past the longest a process may hold and the day besides, the next read ends it.
    peerNow = Date.now() + PEER_PROCESS_FOLLOW_MAX_MS + 60_000;
    try {
      await deliverDue(w.t);
    } finally {
      peerNow = null;
    }
    expect(await answer(w, id)).toMatchObject({ outcome: 'refused', code: 'precondition_failed' });
    expect(await outcomes(w)).toEqual([[PEER_CALL_REFUSED, id, 'precondition_failed']]);
    expect(asks).toEqual([]);
  });

  it('a broker reset between the start and the follow loses and doubles nothing: the drain’s backstop follows the run', async () => {
    const w = await world();
    asks.length = 0;
    const id = await send(w, 'proc/start', { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B' });
    await deliverDue(w.t);
    expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });
    // The broker's store is gone: nothing owes the call any more but the scope's own pending row.
    resetBroker(w.t);
    expect(await host.runDueJobs(w.t, w.target)).toMatchObject({ failed: 0 });
    await deliverDue(w.t);
    expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });
    // The drain runs every pending intent the hold leaves it, and follows the saved run, not calling again.
    expect(await drain(w)).toMatchObject({ done: 1 });
    await deliverDue(w.t);
    expect(await title(w)).toBe('B');
    expect(await outcomes(w)).toEqual([[PEER_CALL_DONE, id, null]]);
    expect((await paths(w))[id]).toBe('drain');
  });

  it('rolled back to a broker that hands a started process to the drain, the call is followed to its end once', async () => {
    const w = await world();
    asks.length = 0;
    const id = await send(w, 'proc/start', { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B' });
    await deliverDue(w.t);
    expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });
    rolledBack = true;
    driveRunsDrain = true;
    try {
      // The older broker hands the waiting call to the drain, which follows the run: still going.
      await deliverDue(w.t);
      expect(asks).toEqual([id]);
      expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });
      expect(await host.runDueJobs(w.t, w.target)).toMatchObject({ failed: 0 });
      await deliverDue(w.t);
      await deliverDue(w.t);
    } finally {
      rolledBack = false;
      driveRunsDrain = false;
    }
    expect(await answer(w, id)).toMatchObject({ outcome: 'done' });
    expect(await title(w)).toBe('B');
    expect(await outcomes(w)).toEqual([[PEER_CALL_DONE, id, null]]);
  });
});
