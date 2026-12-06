import { afterEach, describe, expect, it } from 'vitest';
import { connectionId, type CommerceChange, type DomainEvent } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import {
  WOOCOMMERCE_ORDER_COMPLETE_REQUESTED,
  WOOCOMMERCE_STOCK_SET_REQUESTED,
  declareWooCommerceConnector,
  woocommerceRequestedConnection,
} from '../src/index.js';
import { WooCommerceMock, type WooCommerceMockOptions } from '../src/mock.js';
import { ORDERS, PRODUCTS, VARIATIONS } from './fixture.js';
import { world, type World } from './world.js';

/**
 * The write-back dispatch (#3136) against `WooCommerceMock`, served over the call contract: a request
 * the vertical emitted is written through the connection the platform opened for it, and the record as
 * it now stands lands through the binding's operation. Which connection, and the refusal of one not
 * bound to the asking scope or not holding the landing key yet, are the platform's
 * (`packages/control-plane-api/test/keyed-connector-calls.test.ts`).
 */
let w: World | undefined;
afterEach(() => {
  w?.close();
  w = undefined;
});

const store = (over: WooCommerceMockOptions = {}) =>
  new WooCommerceMock({ products: PRODUCTS(), variations: VARIATIONS(), orders: ORDERS(), ...over });

async function setup(mock: WooCommerceMock, opts: { bind?: boolean; grant?: boolean } = {}) {
  w = await world(mock, opts.grant === false ? { grant: false } : {});
  if (opts.bind !== false) await w.bind();
  const world_ = w;
  const event = (type: string, payload: Record<string, unknown>): DomainEvent =>
    ({
      id: ulid(),
      type,
      schemaVersion: 1,
      occurredAt: new Date().toISOString(),
      tenantId: world_.tenantId,
      scopeId: world_.scopeId,
      actor: ulid(),
      entity: { entityType: 'stock', entityId: 'req-1' },
      piiClass: 'none',
      payload: { requestId: 'req-1', connectionId: world_.connId, ...payload },
    }) as unknown as DomainEvent;
  /** A dispatch that must succeed; {@link failed} for one that must not. */
  const run = async (type: string, payload: Record<string, unknown>): Promise<void> => {
    const answer = await world_.dispatch(event(type, payload));
    if (!answer.ok) throw new Error(`the dispatch failed: ${answer.error}`);
  };
  const failed = async (type: string, payload: Record<string, unknown>) => {
    const answer = await world_.dispatch(event(type, payload));
    if (answer.ok) throw new Error('the dispatch succeeded');
    return answer;
  };
  return { run, failed, event, w: world_ };
}

const variant = (c: CommerceChange | undefined, id: string) =>
  c?.record === 'product' && c.change === 'upsert' ? c.variants.find((v) => v.variantId === id) : undefined;

describe('woocommerce connector — write-back', () => {
  it.each([
    ['a simple product, on the product', '11', '11', '/wp-json/wc/v3/products/11'],
    ['a variation with its own count, on the variation', '12', '122', '/wp-json/wc/v3/products/12/variations/122'],
    ['a variation sharing its product count, on the product', '12', '121', '/wp-json/wc/v3/products/12'],
  ])('sets the stock of %s, and lands the product as it now stands', async (_, productId, variantId, path) => {
    const mock = store();
    const { run, w } = await setup(mock);
    await run(WOOCOMMERCE_STOCK_SET_REQUESTED, { productId, variantId, quantity: 4 });
    expect(mock.writes).toEqual([{ path, body: { manage_stock: true, stock_quantity: 4 } }]);
    expect(w.landed).toHaveLength(1);
    expect(variant(w.landed[0], variantId)?.stock).toMatchObject({ manageStock: true, quantity: 4 });
  });

  it('completes a processing order, and lands it completed', async () => {
    const mock = store();
    const { run, w } = await setup(mock);
    await run(WOOCOMMERCE_ORDER_COMPLETE_REQUESTED, { orderId: '501' });
    expect(mock.writes).toEqual([{ path: '/wp-json/wc/v3/orders/501', body: { status: 'completed' } }]);
    expect(w.landed).toEqual([expect.objectContaining({ record: 'order', orderId: '501', providerStatus: 'completed' })]);
    // Redelivered: already completed, so nothing is written again, and it lands again.
    await run(WOOCOMMERCE_ORDER_COMPLETE_REQUESTED, { orderId: '501' });
    expect(mock.writes).toHaveLength(1);
    expect(w.landed).toHaveLength(2);
  });

  it.each([
    ['a cancelled order', WOOCOMMERCE_ORDER_COMPLETE_REQUESTED, { orderId: '502' }, /is 'cancelled' at the store/],
    ['an order the store does not hold', WOOCOMMERCE_ORDER_COMPLETE_REQUESTED, { orderId: '999' }, /holds no order 999/],
    ['a variant the store does not hold', WOOCOMMERCE_STOCK_SET_REQUESTED, { productId: '12', variantId: '999', quantity: 1 }, /holds no variant 999/],
    ['a product the store does not hold', WOOCOMMERCE_STOCK_SET_REQUESTED, { productId: '999', variantId: '999', quantity: 1 }, /invalid_id/],
  ])('refuses %s for good, and lands nothing', async (_, type, payload, message) => {
    const mock = store();
    const { failed, w } = await setup(mock);
    // A refusal the connector decided carries no status: the store's answer, if any, is in the message.
    expect(await failed(type, payload)).toEqual({ ok: false, refused: true, error: expect.stringMatching(message), uses: [], origin: 'unknown' });
    expect(w.landed).toEqual([]);
  });

  // #3377: a failure is answered, carrying what the drain decides from (the status, who refused), not thrown.
  it("refuses a key without Write permission for good with the store's status, as the store's refusal, and lands nothing", async () => {
    const mock = store({ write: false });
    const { failed, w } = await setup(mock);
    const answer = await failed(WOOCOMMERCE_STOCK_SET_REQUESTED, { productId: '11', variantId: '11', quantity: 1 });
    expect(answer).toMatchObject({ refused: true, status: 401, origin: 'provider', error: expect.stringMatching(/401 woocommerce_rest_cannot_edit/) });
    // The store's own error code is no taxonomy code, so none is carried.
    expect(answer).not.toHaveProperty('code');
    expect(w.landed).toEqual([]);
  });

  it("answers a rate limit with the store's 429 and no refusal, leaving the back-off to the drain", async () => {
    const mock = store({ rateLimitFirst: 1 });
    const { failed, w } = await setup(mock);
    expect(await failed(WOOCOMMERCE_ORDER_COMPLETE_REQUESTED, { orderId: '501' })).toMatchObject({ refused: false, status: 429, origin: 'provider' });
    expect(mock.writes).toEqual([]);
    expect(w.landed).toEqual([]);
  });

  // The app's refusal is wrapped for the tenant's line (#3235), and the wrapper carries no status or
  // code, so the drain read the throw as retryable and attributed to no one; the answer says the same.
  it("answers a landing the app refused, after the write, as the throw read: no status, attributed to no one", async () => {
    const mock = store();
    const { failed, w } = await setup(mock, { grant: false });
    expect(await failed(WOOCOMMERCE_ORDER_COMPLETE_REQUESTED, { orderId: '501' })).toEqual({
      ok: false,
      refused: false,
      error: 'permission denied: commerce:record',
      uses: [],
      origin: 'unknown',
    });
    expect(mock.writes).toEqual([{ path: '/wp-json/wc/v3/orders/501', body: { status: 'completed' } }]);
    expect(w.landed).toEqual([]);
  });

  it('writes nothing through a call with no binding, or for another connection than the request names', async () => {
    const mock = store();
    const { failed } = await setup(mock, { bind: false });
    expect(await failed(WOOCOMMERCE_STOCK_SET_REQUESTED, { productId: '11', variantId: '11', quantity: 1 })).toMatchObject({ refused: true, error: expect.stringMatching(/is not bound to scope/) });
    await w!.bind();
    expect(await failed(WOOCOMMERCE_STOCK_SET_REQUESTED, { productId: '11', variantId: '11', quantity: 1, connectionId: connectionId.parse(ulid()) })).toMatchObject({
      refused: true,
      error: expect.stringMatching(/and this call is for/),
    });
    expect(mock.requests).toEqual([]);
  });

  it('names the connection a request is for, which the platform opens', async () => {
    const { event, w } = await setup(store(), { bind: false });
    expect(woocommerceRequestedConnection(event(WOOCOMMERCE_ORDER_COMPLETE_REQUESTED, { orderId: '501' }))).toBe(w.connId);
    expect(() => woocommerceRequestedConnection(event(WOOCOMMERCE_ORDER_COMPLETE_REQUESTED, { orderId: 'x' }))).toThrow(/a store id/);
  });

  it('refuses a request that does not name a store id', async () => {
    const { failed } = await setup(store());
    expect(await failed(WOOCOMMERCE_STOCK_SET_REQUESTED, { productId: 'mug', variantId: '11', quantity: 1 })).toMatchObject({ error: expect.stringMatching(/a store id/) });
  });

  it('declares both requests for routing, under the woocommerce provider', () => {
    const registered: { id: string; type: string; provider?: string }[] = [];
    declareWooCommerceConnector({
      registerConnector: (id, type, _handler, options) => {
        registered.push({ id, type, provider: options?.provider });
      },
    });
    expect(registered).toEqual([
      { id: WOOCOMMERCE_STOCK_SET_REQUESTED, type: WOOCOMMERCE_STOCK_SET_REQUESTED, provider: 'woocommerce' },
      { id: WOOCOMMERCE_ORDER_COMPLETE_REQUESTED, type: WOOCOMMERCE_ORDER_COMPLETE_REQUESTED, provider: 'woocommerce' },
    ]);
  });
});
