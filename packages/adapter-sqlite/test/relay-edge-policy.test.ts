/**
 * K-74's receiver's half on the pure host: a subscribing app's declared policy, applied by the
 * sending broker as that app's own subscription (`relay.edges`), beside the relay for the rest.
 */
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createRelayTestNetwork,
  RELAY_EVENT,
  RELAY_RECEIVER,
  RELAY_SENDER,
  RELAY_UNBROKERED,
} from '@substrat-run/contract-tests';
import { REDACTED_FAILURE_NOTE, ulid, type BrokerMessage } from '@substrat-run/kernel';
import { InProcessDeliveryBroker, relayEdgeSubscription, type RelayEdge } from '../src/index.js';

describe('a subscribing app’s own receiver policy, as its own subscription (K-74)', () => {
  const net = createRelayTestNetwork();
  const edge: RelayEdge = { app: RELAY_RECEIVER, type: RELAY_EVENT, delivery: { attempts: 2 } };
  // The relay keeps the platform's eight attempts, every retry due at once.
  const relayed = (app: string, edges: RelayEdge[] = []) => {
    const seams = net.seamsFor(app);
    return new InProcessDeliveryBroker({
      now: seams.now,
      random: () => 0,
      relay: { ...seams, retryMs: [0], policy: { backoff: { initialMs: 0 }, jitter: 0 }, edges },
    });
  };
  const sender = relayed(RELAY_SENDER, [edge]);
  const receiver = relayed(RELAY_RECEIVER);
  net.attach(RELAY_RECEIVER, (envelope) => receiver.acceptRelayed(envelope));
  net.attach(RELAY_UNBROKERED, null);
  beforeEach(() => net.reset());
  afterAll(() => {
    sender.close();
    receiver.close();
  });

  const emitted = (): BrokerMessage => {
    const id = ulid();
    return {
      id,
      kind: 'event',
      tenantId: net.tenantId,
      scopeId: net.scopes[RELAY_SENDER]!,
      type: RELAY_EVENT,
      body: JSON.stringify({ id, type: RELAY_EVENT, schema_version: 1, entity_type: 'thing', entity_id: id, pii_class: 'none' }),
      committedAt: new Date(net.now).toISOString(),
    };
  };

  it('carries the event to the covered app once, through its edge, and the relay carries the rest', async () => {
    const m = emitted();
    await sender.handOff([m]);
    for (let i = 0; i < 2; i++) await sender.deliverDue();
    for (let i = 0; i < 2; i++) await receiver.deliverDue();

    expect(net.forwards.filter((f) => f.message.id === m.id).map((f) => f.target.app).sort()).toEqual([RELAY_RECEIVER]);
    expect(net.delivered.filter((d) => d.envelope.message.id === m.id).map((d) => d.app)).toEqual([RELAY_RECEIVER]);
    // The relay resolved the unbrokered app alone: the covered one is the edge's.
    expect((await sender.relayHops(m.id)).map((h) => [h.app, h.state])).toEqual([[RELAY_UNBROKERED, 'no-broker']]);
  });

  it('dead-letters at the attempts the app declares, while the relay keeps retrying under its own', async () => {
    net.faults.pauseExports = 100;
    const m = emitted();
    await sender.handOff([m]);
    for (let i = 0; i < 3; i++) {
      await sender.deliverDue();
      net.now += 60 * 60_000;
    }
    expect(sender.deadLetters().filter((d) => d.messageId === m.id).map((d) => [d.receiver, d.attempts])).toEqual([
      [relayEdgeSubscription(edge), 2],
    ]);
    expect((await sender.relayHops(m.id)).map((h) => [h.app, h.state])).toEqual([[RELAY_UNBROKERED, 'owed']]);
  });

  it('a failing edge is not carried by the relay in its place, and its failure keeps no erased subject', async () => {
    const subject = `subject-${ulid()}`;
    const seams = net.seamsFor(RELAY_SENDER);
    const failing = new InProcessDeliveryBroker({
      now: seams.now,
      relay: {
        ...seams,
        // The producer's export read fails, naming a subject erased while the call was out.
        exports: { exportOne: async () => Promise.reject(new Error(`export of ${subject} failed`)) },
        retryMs: [0],
        edges: [{ ...edge, delivery: { attempts: 1 } }],
      },
    });
    try {
      await failing.eraseSubject({ tenantId: net.tenantId, scopeId: net.scopes[RELAY_SENDER]!, subjectId: subject, at: new Date(net.now).toISOString() });
      const m = emitted();
      await failing.handOff([m]);
      for (let i = 0; i < 2; i++) await failing.deliverDue();

      expect(net.forwards.filter((f) => f.target.app === RELAY_RECEIVER)).toEqual([]);
      expect(failing.deadLetters().filter((d) => d.messageId === m.id).map((d) => [d.receiver, d.lastError])).toEqual([
        [relayEdgeSubscription(edge), REDACTED_FAILURE_NOTE],
      ]);
    } finally {
      failing.close();
    }
  });

  it('owes nothing to an edge whose app does not subscribe in the message’s tenant', async () => {
    net.faults.pauseExports = 100;
    const seams = net.seamsFor(RELAY_SENDER);
    let forwarded = 0;
    const elsewhere = new InProcessDeliveryBroker({
      now: seams.now,
      relay: {
        ...seams,
        router: { subscribers: seams.router.subscribers, forward: async (t, h) => (forwarded++, seams.router.forward(t, h)) },
        retryMs: [0],
        // The router answers no such subscriber in this tenant (not installed, or no longer importing).
        edges: [{ app: 'relay-elsewhere', type: RELAY_EVENT, delivery: { attempts: 1 } }],
      },
    });
    try {
      const m = emitted();
      await elsewhere.handOff([m]);
      for (let i = 0; i < 2; i++) await elsewhere.deliverDue();
      expect(forwarded).toBe(0);
      expect(elsewhere.deadLetters().filter((d) => d.receiver === relayEdgeSubscription({ app: 'relay-elsewhere', type: RELAY_EVENT }))).toEqual([]);
    } finally {
      elsewhere.close();
    }
  });

  it('refuses two edges for one app and type, and edges on a broker over a file', () => {
    expect(() => relayed(RELAY_SENDER, [edge, { ...edge, delivery: { attempts: 3 } }])).toThrow(/subscribes to 'relay.happened' twice/);
    // Reopened with an edge added, a message it owed the relay would reach neither path.
    const file = join(tmpdir(), `substrat-edges-${ulid()}.sqlite`);
    expect(() => new InProcessDeliveryBroker({ file, relay: { ...net.seamsFor(RELAY_SENDER), edges: [edge] } })).toThrow(/in-memory broker/);
    expect(existsSync(file)).toBe(false);
  });
});
