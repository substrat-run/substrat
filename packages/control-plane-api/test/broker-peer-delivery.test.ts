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
 * - a call that starts a process is settled accepted and handed to the drain, which follows the run.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { InProcessDeliveryBroker, SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { assertAllowed, liveIntentReceiver, peerIntentReceiver, ulid, type ScopeHost } from '@substrat-run/kernel';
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
import { drainScopePlatformRequests, peerInvokeHandler } from '../src/platform-drain.js';
import { VerticalClient } from '../src/vertical-client.js';

const TARGET = 'process-vertical';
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
  const ids = (m: { tenantId: string; scopeId: string }) => ({ t: tenantId.parse(m.tenantId), s: scopeId.parse(m.scopeId) });
  const brokerOf = (tenant: string) => {
    let b = brokers.get(tenant);
    if (!b) {
      const live = liveIntentReceiver({
        state: (m) => host.intentDeliveryState(ids(m).t, ids(m).s, m.id),
        drive: async (m) => {
          asks.push(m.id);
          return 'driven';
        },
        settleWaitsMs: [0],
        sleep: async () => {},
      });
      const deliver = brokerPeerDelivery({
        host: host as unknown as ScopeHost,
        actor: staff,
        resolveVerticalForScope: async () => client,
        contextOf,
      });
      b = new InProcessDeliveryBroker({
        file: join(dir, `broker-${tenant}.sqlite`),
        now: () => clock,
        live: { receiver: live },
        peer: {
          receiver: peerIntentReceiver({
            read: async (m) => host.getPendingPlatformRequest(ids(m).t, ids(m).s, m.id),
            deliver,
            settle: async (m, outcome) => {
              if (crashSettle) {
                crashSettle = false;
                throw new Error('the broker stopped between the call and the settle');
              }
              await host.settlePlatformRequest(ids(m).t, ids(m).s, platformRequestId.parse(m.id), outcome);
            },
            fallback: live,
          }),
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
  /** One pass of the platform's drain over the calling scope: the default path, still there. */
  const drain = async (w: { t: TenantId; caller: ScopeId }) => {
    const journal = {
      listPlatformRequests: (t: TenantId, s: ScopeId) => host.listPlatformRequests(t, s),
      settlePlatformRequest: (...args: Parameters<SqliteScopeHost['settlePlatformRequest']>) => host.settlePlatformRequest(...args),
    } as unknown as Parameters<typeof drainScopePlatformRequests>[0];
    return drainScopePlatformRequests(journal, (await contextOf(w.t, w.caller))!, {
      [PEER_INVOKE_KIND]: peerInvokeHandler({ host: host as unknown as ScopeHost, actor: staff, resolveVerticalForScope: async () => client }),
    });
  };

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
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => door.fetch(new Request(input, init), { PLATFORM_SECRET: SECRET })) as typeof fetch,
      baseUrl: 'https://target.internal',
      platformSecret: SECRET,
    });
  });

  afterAll(async () => {
    await host.close();
    for (const b of brokers.values()) b.close();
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
    // The drain was never asked: the broker delivered both.
    expect(asks).toEqual([]);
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
  });

  it('a call that starts a process is settled accepted and handed to the drain, which follows the run to its end', async () => {
    const w = await world();
    asks.length = 0;
    const id = await send(w, 'proc/start', { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B' });
    await deliverDue(w.t);
    expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });
    expect(asks).toEqual([id]);

    expect(await host.runDueJobs(w.t, w.target)).toMatchObject({ failed: 0 });
    expect(await title(w)).toBe('B');
    expect(await drain(w)).toMatchObject({ done: 1 });
    expect(await answer(w, id)).toMatchObject({ outcome: 'done' });
    expect(await outcomes(w)).toEqual([[PEER_CALL_DONE, id, null]]);
  });
});
