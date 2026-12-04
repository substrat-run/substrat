/**
 * #3488: the sender's half of delivery policy at the broker — what a scope's handoff reads off the
 * declaration (`messagesOf`), and what the store does when a message's time to live ends. Each
 * adapter's wiring of the declaration is the shared suite's case in contract-tests.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { BrokerStore, TTL_PASSED, messagesOf, runDeliveryPass, senderDeliveryOf, type BrokerSql } from '../src/delivery-broker.js';
import { z } from '@substrat-run/contracts';
import { declaredPayloadsOf, deliveryContractOf, type ContractManifest } from '../src/delivery-contract.js';
import { operationsFor, undeclaredOperations } from '../src/module-operations.js';
import { BROKER_TIMING, DEFAULT_DELIVERY_POLICY, DeliveryFailure } from '../src/delivery-policy.js';
import { ulid } from '../src/ulid.js';

const T = 'tenant-a';
const S = 'scope-a';
const COMMITTED = '2026-11-28T10:00:00.000Z';
const AT = Date.parse(COMMITTED);
const MIN = 60_000;

const open = (): BrokerSql => {
  const db = new DatabaseSync(':memory:');
  let depth = 0;
  return {
    run: (q, ...p) => void db.prepare(q).run(...(p as never[])),
    all: <R>(q: string, ...p: unknown[]) => db.prepare(q).all(...(p as never[])) as R[],
    transaction: <R>(fn: () => R): R => {
      const sp = `sp${depth++}`;
      db.exec(`SAVEPOINT ${sp}`);
      try {
        const out = fn();
        db.exec(`RELEASE ${sp}`);
        return out;
      } catch (err) {
        db.exec(`ROLLBACK TO ${sp}`);
        db.exec(`RELEASE ${sp}`);
        throw err;
      } finally {
        depth--;
      }
    },
  };
};

const row = (type: string, payload: unknown): Record<string, unknown> => ({
  id: ulid(),
  type,
  entity_type: 'order',
  entity_id: 'o-9',
  payload: payload === null ? null : JSON.stringify(payload),
  occurred_at: COMMITTED,
});

const senders = senderDeliveryOf([
  {
    id: '@test/shop',
    events: {
      emits: [
        { type: 'shop.order-paid', delivery: { key: { field: 'orderId' }, ttl: { minutes: 30 }, repeatSafe: false } },
        { type: 'shop.order-noted', delivery: { key: 'entity' } },
        { type: 'shop.viewed' },
      ],
    },
  },
]);
const of = (rows: Record<string, unknown>[], kind: 'event' | 'intent' = 'event') =>
  messagesOf(kind, rows, { tenantId: T, scopeId: S }, undefined, senders);

describe("the sender's declaration at handoff (#3488)", () => {
  it('sets the key, the time to live and repeat-safe from the type, and nothing on a type that declares none', () => {
    const [paid, noted, viewed] = of([
      row('shop.order-paid', { orderId: 'o-1' }),
      row('shop.order-noted', {}),
      row('shop.viewed', { orderId: 'o-1' }),
    ]);
    expect(paid).toMatchObject({ key: 'o-1', expiresAt: AT + 30 * MIN, repeatSafe: false });
    expect(noted).toMatchObject({ key: 'order:o-9' });
    expect(noted).not.toHaveProperty('expiresAt');
    for (const field of ['key', 'expiresAt', 'repeatSafe']) expect(viewed).not.toHaveProperty(field);
    // A number is read as text; a missing, empty or erased field leaves the message unordered.
    expect(of([row('shop.order-paid', { orderId: 42 })])[0]!.key).toBe('42');
    for (const payload of [{}, { orderId: '' }, { orderId: { a: 1 } }, null]) {
      expect(of([row('shop.order-paid', payload)])[0]).not.toHaveProperty('key');
    }
    // An intent's kind is the platform's: no declaration reaches it.
    const intent = of([{ id: ulid(), kind: 'shop.order-paid', payload: '{"orderId":"o-1"}', requested_at: COMMITTED }], 'intent')[0]!;
    expect(intent).not.toHaveProperty('key');
  });

  it('refuses two modules declaring one type differently', () => {
    const m = (id: string, minutes: number) => ({ id, events: { emits: [{ type: 'a.b', delivery: { ttl: { minutes } } }] } });
    expect(() => senderDeliveryOf([m('@x/one', 5), m('@x/two', 6)])).toThrow(/two deliveries, by @x\/one and @x\/two/);
    expect(senderDeliveryOf([m('@x/one', 5), m('@x/two', 5)]).get('a.b')).toEqual({ ttl: { minutes: 5 } });
  });
});

describe('a time to live ending at the broker (#3488)', () => {
  it('dead-letters a delivery not taken in time, wakes for it, and will not resend it', async () => {
    let now = AT + MIN;
    const store = new BrokerStore(open(), {
      subscriptions: [{ name: 'hook', policy: { backoff: { initialMs: MIN, multiplier: 1 }, jitter: 0 } }],
      timing: { pauseAfterFailures: 1_000 },
      now: () => now,
    });
    const [timed, untimed] = of([row('shop.order-paid', { orderId: 'o-1' }), row('shop.viewed', {})]);
    store.accept([timed!, untimed!], now);
    const down = { hook: { deliver: async () => { throw new DeliveryFailure('busy', { status: 429 }); } } };
    await runDeliveryPass(store, down, () => now);
    // The next wake is the expiry once the retries are further out than it.
    const retryAt = store.nextAttemptAt(timed!.id, 'hook')!;
    expect(retryAt).toBeLessThan(timed!.expiresAt!);

    now = timed!.expiresAt!;
    await runDeliveryPass(store, down, () => now);
    const dead = store.deadLetters({ content: false }, now);
    expect(dead.map((d) => [d.messageId, d.lastError, d.ttlEndsAt, d.repeatSafe])).toEqual([
      [timed!.id, TTL_PASSED, timed!.expiresAt, false],
    ]);
    // Past its time to live a resend moves nothing; the message without one is still retried.
    expect(store.resend(timed!.id, undefined, now)).toBe(0);
    const got: string[] = [];
    now += 10 * MIN;
    await runDeliveryPass(store, { hook: { deliver: async (m) => void got.push(m.id) } }, () => now);
    expect(got).toEqual([untimed!.id]);
    expect(store.discard(timed!.id, undefined, now)).toBe(1);
  });

  it('wakes at the expiry when that comes before every retry', () => {
    const now = AT;
    const store = new BrokerStore(open(), {
      subscriptions: [{ name: 'hook' }],
      timing: { pauseAfterFailures: 1_000 },
      now: () => now,
    });
    const [m] = of([row('shop.order-paid', { orderId: 'o-1' })]);
    store.accept([m!], now);
    // Paused far beyond the expiry, the delivery's own time is not the next wake: the expiry is.
    store.failed(m!.id, 'hook', { kind: 'slow', error: 'busy', afterMs: 2 * 60 * MIN }, now);
    expect(store.nextWakeAt()).toBe(m!.expiresAt);
  });
});

describe('the generated event contract (#3488)', () => {
  it("states each sender's declaration, each receiver, the exports and the platform's defaults, in sorted order", () => {
    // Plain strings for the branded ids a parsed manifest carries.
    const manifest = (id: string, events: object) =>
      ({ id, version: '1.0.0', events: { emits: [], consumes: [], ...events } }) as unknown as ContractManifest;
    const doc = deliveryContractOf({
      title: '@test/shop',
      version: '1.0.0',
      // Out of order on purpose: the document is sorted whatever the registration order.
      modules: [
        manifest('@test/shop', {
          emits: [
            { type: 'shop.viewed', schemaVersion: 1 },
            { type: 'shop.order-paid', schemaVersion: 2, delivery: { key: { field: 'orderId' }, ttl: { minutes: 30 }, repeatSafe: false } },
          ],
          consumes: [{ type: 'crm.customer-created', schemaVersion: 1, from: 'acme/crm' }],
          exports: [{ type: 'shop.order-paid', schemaVersion: 2, readPermission: 'order:read' }],
        }),
        manifest('@test/engine', { consumes: [{ type: 'shop.viewed', schemaVersion: 1 }] }),
      ],
    }) as {
      channels: Record<string, { messages: object; 'x-substrat-export'?: object }>;
      operations: Record<string, Record<string, unknown>>;
      'x-substrat-platform': { receiver: object; timing: object };
    };
    expect(Object.keys(doc.channels)).toEqual(['crm.customer-created', 'shop.order-paid', 'shop.viewed']);
    expect(Object.keys(doc.channels['shop.order-paid']!.messages)).toEqual(['shop.order-paid.v2']);
    expect(doc.channels['shop.order-paid']!['x-substrat-export']).toEqual({ schemaVersion: 2, readPermission: 'order:read' });
    expect(Object.keys(doc.operations)).toEqual([
      'test.engine.receive.shop.viewed',
      'test.shop.receive.acme.crm.crm.customer-created',
      'test.shop.send.shop.order-paid',
      'test.shop.send.shop.viewed',
    ]);
    expect(doc.operations['test.shop.send.shop.order-paid']!['x-substrat-delivery']).toEqual({
      key: { field: 'orderId' },
      ttlMinutes: 30,
      repeatSafe: false,
      unknownOutcome: 'dead-letter',
    });
    expect(doc.operations['test.shop.send.shop.viewed']!['x-substrat-delivery']).toEqual({ key: null, ttlMinutes: null, repeatSafe: true });
    expect(doc.operations['test.engine.receive.shop.viewed']!['x-substrat-dispatch']).toEqual({ inScope: true });
    expect(doc.operations['test.shop.receive.acme.crm.crm.customer-created']!['x-substrat-dispatch']).toEqual({
      relayedFrom: 'acme/crm',
      policy: { ...DEFAULT_DELIVERY_POLICY, declared: false },
    });
    expect(doc['x-substrat-platform']).toMatchObject({ receiver: DEFAULT_DELIVERY_POLICY, timing: BROKER_TIMING });
  });

  it('carries each payload its operation declarations state, and says why a message has none (#3651)', () => {
    const manifest = (id: string, events: object) =>
      ({ id, version: '1.0.0', events: { emits: [], consumes: [], ...events } }) as unknown as ContractManifest;
    const output = z.object({ orderId: z.string(), total: z.string(), note: z.string() });
    const emits = (type: string, payload: string[]) => ({ entity: 'order', entityIdFrom: 'orderId', type, schemaVersion: 1, piiClass: 'none', payload });
    const declared = {
      'shop/pay': { input: z.object({}), output, permission: 'order:pay', emits: emits('shop.order-paid', ['orderId', 'total']) },
      'shop/note': { input: z.object({}), output, permission: 'order:pay', emits: emits('shop.order-noted', ['orderId']) },
      'shop/renote': { input: z.object({}), output, permission: 'order:pay', emits: emits('shop.order-noted', ['orderId', 'note']) },
    };
    const handler = async () => ({ orderId: 'o', total: '1.00', note: '' });
    const payloads = declaredPayloadsOf([
      operationsFor(declared)({ 'shop/pay': handler, 'shop/note': handler, 'shop/renote': handler }),
      undeclaredOperations('a fixture', {}),
      {},
    ]);
    const doc = deliveryContractOf({
      title: '@test/shop',
      version: '1.0.0',
      modules: [
        manifest('@test/shop', {
          emits: [
            { type: 'shop.order-paid', schemaVersion: 1 },
            { type: 'shop.order-noted', schemaVersion: 1 },
          ],
          consumes: [{ type: 'crm.customer-created', schemaVersion: 1, from: 'acme/crm' }],
        }),
        manifest('@test/engine', { emits: [{ type: 'engine.done', schemaVersion: 1 }], consumes: [{ type: 'ghost.seen', schemaVersion: 1 }] }),
      ],
      payloads,
    }) as { channels: Record<string, { messages: Record<string, Record<string, unknown>> }> };
    const message = (type: string) => doc.channels[type]!.messages[`${type}.v1`]!;
    expect(message('shop.order-paid').payload).toMatchObject({ type: 'object', required: ['orderId', 'total'] });
    expect(Object.keys((message('shop.order-paid').payload as { properties: object }).properties)).toEqual(['orderId', 'total']);
    expect((message('shop.order-noted').payload as { oneOf: unknown[] }).oneOf).toHaveLength(2);
    expect(message('engine.done')).not.toHaveProperty('payload');
    expect(message('engine.done')['x-substrat-payload']).toEqual({
      declared: false,
      reason: 'sent by @test/engine, and no operation declaration states its payload',
    });
    expect(message('crm.customer-created')['x-substrat-payload']).toEqual({
      declared: false,
      reason: 'received from acme/crm, whose own contract states its payload',
    });
    expect(message('ghost.seen')['x-substrat-payload']).toEqual({ declared: false, reason: 'no registered module sends it' });
  });

  it('carries the payload a module states for an event it emits from code, and refuses one it does not emit (#3367)', () => {
    const manifest = {
      id: '@test/team',
      version: '1.0.0',
      events: { emits: [{ type: 'team.left', schemaVersion: 1 }], consumes: [] },
    } as unknown as ContractManifest;
    const left = z.object({ principal: z.string().min(1), roleKey: z.string() });
    const payloads = declaredPayloadsOf([{ manifest, emittedPayloads: [{ type: 'team.left', schemaVersion: 1, payload: left }] }]);
    const doc = deliveryContractOf({ title: '@test/team', version: '1.0.0', modules: [manifest], payloads }) as {
      channels: Record<string, { messages: Record<string, Record<string, unknown>> }>;
    };
    const message = doc.channels['team.left']!.messages['team.left.v1']!;
    expect(message.payload).toEqual({
      type: 'object',
      properties: { principal: { type: 'string', minLength: 1 }, roleKey: { type: 'string' } },
      required: ['principal', 'roleKey'],
      additionalProperties: false,
    });
    expect(message).not.toHaveProperty('x-substrat-payload');
    expect(() =>
      declaredPayloadsOf([{ manifest, emittedPayloads: [{ type: 'team.left', schemaVersion: 2, payload: left }] }]),
    ).toThrow(/@test\/team states a payload for 'team.left' v2, which its manifest does not emit/);
  });
  it('uses the consumer payload when no sender schema is declared, and prefers the sender schema when available', () => {
    const event = { type: 'team.left', schemaVersion: 1 };
    const received = z.object({ principal: z.string() });
    const emitted = received.extend({ reason: z.string() });
    const consumer = {
      manifest: { id: '@test/consumer', events: { emits: [], consumes: [event] } },
      receivedPayloads: [{ ...event, payload: received }],
    };
    const sender = {
      manifest: { id: '@test/sender', events: { emits: [event] } },
      emittedPayloads: [{ ...event, payload: emitted }],
    };
    const fallback = declaredPayloadsOf([consumer])[0]?.payloads[0];
    expect(fallback).toMatchObject({ required: ['principal'] });
    expect(fallback).not.toHaveProperty('additionalProperties');
    expect(declaredPayloadsOf([consumer, sender])[0]?.payloads).toMatchObject([{ required: ['principal', 'reason'] }]);
    expect(() => declaredPayloadsOf([{ ...consumer, receivedPayloads: [{ ...event, schemaVersion: 2, payload: received }] }]))
      .toThrow(/without declaring it in events.consumes/);
  });

});
