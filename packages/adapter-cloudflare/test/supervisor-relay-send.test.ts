/**
 * #3491: the sending broker's end of the relay's hosted transport. The client (`supervisorRelayRouter`)
 * sends the supervisor's claim of who is sending and reads the router's answers, and the platform's
 * broker relays over it only where its script binds the transport (`SUBSTRAT_BROKER_RELAY`). The
 * router is a stand-in: the real one holds every call until the owner opens it (RFC §6.4), and its
 * own suite (apps/router/supervisor-relay) holds what it decides.
 */
import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { brokerName, DeliveryFailure, ulid, type RelayRequest, type WaitRecord } from '@substrat-run/kernel';
import { supervisorRelayRouter, type SupervisorRelayBinding } from '../src/supervisor-relay-router.js';
import { DELIVERY_BROKER_APP, supervisorRelaySendTest } from './worker.js';

type RelayingBroker = { request(req: RelayRequest): Promise<WaitRecord>; waitOf(id: string): Promise<WaitRecord | null>; drive(): Promise<unknown> };

const brokerOf = (ns: DurableObjectNamespace, tenant: string) => ns.get(ns.idFromName(brokerName(tenant, DELIVERY_BROKER_APP))) as unknown as RelayingBroker;

const requestFrom = (tenantId: string): RelayRequest => ({
  id: ulid(),
  tenantId,
  scopeId: ulid(),
  to: 'billing',
  type: 'quote.asked',
  body: { amount: '10.00' },
  deadline: Date.now() + 60_000,
  resume: { module: 'orders', operation: 'record-quote', attemptId: ulid() },
});

const answering = (answers: Partial<Record<'relay' | 'subscribers', unknown>>): SupervisorRelayBinding => ({
  relay: async () => answers.relay,
  subscribers: async () => answers.subscribers,
});

afterEach(() => {
  const state = supervisorRelaySendTest();
  state.calls = [];
  state.answer = () => undefined;
});

/** D-89: a type taken as a member of a contract the app is bound for. */
const OFFERED = { type: 'order.placed', contract: '@acme/shop.orders@1', event: 'placed' };

describe('the relay client over the supervisor transport (#3491)', () => {
  it('asks on behalf of the sending scope, and a refusal is retried rather than final', async () => {
    const seen: unknown[] = [];
    const router = supervisorRelayRouter({
      relay: async () => undefined,
      subscribers: async (sender, query) => {
        seen.push({ sender, query });
        return {
          ok: true,
          subscribers: [{ app: 'billing' }, { app: 'crm', unreadable: true }],
          types: { billing: ['order.placed', 'order.paid'] },
          offered: { billing: [OFFERED] },
        };
      },
    });
    const tenantId = ulid();
    const scopeId = ulid();
    expect(await router.subscribers({ tenantId, scopeId, type: 'order.placed' })).toEqual([{ app: 'billing', types: ['order.placed', 'order.paid'], offered: [OFFERED] }, { app: 'crm' }]);
    expect(seen).toEqual([{ sender: { tenantId, scopeId }, query: { type: 'order.placed' } }]);
    // No scope, nothing for the router to hold the caller to.
    await expect(router.subscribers({ tenantId, type: 'order.placed' })).rejects.toThrow('on behalf of one scope');
    // The router answers 403 for a caller whose standing can change. A 4xx status would make the store
    // dead-letter it at once, so none is kept: with no status and nothing permanent, it is retried.
    const refused = await supervisorRelayRouter(answering({ subscribers: { ok: false, status: 403, message: 'not a live primary install' } }))
      .subscribers({ tenantId, scopeId, type: 'order.placed' })
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(DeliveryFailure);
    expect(refused).toMatchObject({ message: expect.stringContaining('not a live primary install') });
    expect((refused as DeliveryFailure).status).toBeUndefined();
    expect((refused as DeliveryFailure).permanent).toBeUndefined();
    // A server error keeps its status.
    const held = await supervisorRelayRouter(answering({ subscribers: { ok: false, status: 503, message: 'held' } }))
      .subscribers({ tenantId, scopeId, type: 'order.placed' })
      .catch((e: unknown) => e);
    expect(held).toMatchObject({ status: 503 });
  });

  it("reads the router's answer to a relay, and refuses one that does not parse", async () => {
    const handoff = {
      to: 'billing',
      message: { id: ulid(), kind: 'event' as const, scopeId: ulid() as never, type: 'order.placed', body: {}, committedAt: '2026-12-09T10:00:00.000Z' },
    };
    const accepted = supervisorRelayRouter(answering({ relay: { ok: true, answer: { outcome: 'accepted', duplicate: false } } }));
    expect(await accepted.forward(ulid(), handoff)).toEqual({ outcome: 'accepted', duplicate: false });
    const garbled = supervisorRelayRouter(answering({ relay: { ok: true, answer: { outcome: 'delivered' } } }));
    await expect(garbled.forward(ulid(), handoff)).rejects.toMatchObject({ status: 502 });
  });
});

describe('the platform broker relays only over a bound transport (#3491)', () => {
  it('without the binding it relays nothing, as before', async () => {
    const tenant = ulid();
    await expect(() => brokerOf(env.SHADOW_DELIVERY_BROKER, tenant).request(requestFrom(tenant))).rejects.toThrow('relays nothing');
  });

  it('with the binding it sends through it, naming the sending scope; a held router leaves the request waiting', async () => {
    const state = supervisorRelaySendTest();
    state.answer = () => ({ ok: false, status: 503, message: 'this router admits no supervisor relay yet' });
    const tenant = ulid();
    const broker = brokerOf(env.RELAY_BOUND_BROKER, tenant);
    const req = requestFrom(tenant);
    expect(await broker.request(req)).toMatchObject({ state: 'waiting' });
    await broker.drive();
    expect(state.calls).toEqual([
      {
        method: 'relay',
        sender: { tenantId: tenant, scopeId: req.scopeId },
        argument: { to: 'billing', message: expect.objectContaining({ id: req.id, kind: 'request', scopeId: req.scopeId, type: 'quote.asked' }) },
      },
    ]);
    // Retried later, not settled: held says nothing about the request.
    expect(await broker.waitOf(req.id)).toMatchObject({ state: 'waiting' });
  });

  it("acts on the router's answer: a receiver with no broker ends the wait", async () => {
    supervisorRelaySendTest().answer = () => ({ ok: true, answer: { outcome: 'no-broker' } });
    const tenant = ulid();
    const broker = brokerOf(env.RELAY_BOUND_BROKER, tenant);
    const req = requestFrom(tenant);
    await broker.request(req);
    await broker.drive();
    expect(await broker.waitOf(req.id)).toMatchObject({ state: 'expired', reason: 'no-broker' });
  });
});
