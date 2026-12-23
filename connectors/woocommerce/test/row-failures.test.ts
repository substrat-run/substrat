import { afterEach, describe, expect, it } from 'vitest';
import { substratError, type CommerceChange } from '@substrat-run/contracts';
import type { FetchLike } from '@substrat-run/kernel';
import { WOOCOMMERCE_ROW_ATTEMPTS } from '../src/index.js';
import { WooCommerceMock } from '../src/mock.js';
import { ORDERS, PRODUCTS, VARIATIONS, product } from './fixture.js';
import { RECORD, world, type World } from './world.js';

/**
 * #3241: one record the walk cannot land must not hold everything after it. An unreadable row is
 * skipped at once; a row whose landing fails stalls its own resource's walk for a few passes, then is
 * skipped; either way it is listed with its error and tried again until it lands.
 */
let w: World | undefined;
afterEach(() => {
  w?.close();
  w = undefined;
});

const store = () => new WooCommerceMock({ products: PRODUCTS(), variations: VARIATIONS(), orders: ORDERS() });
const ids = (changes: CommerceChange[]) => changes.map((c) => (c.record === 'product' ? `p${c.productId}` : `o${c.orderId}`));
const lastSync = async (x: World) => (await x.bindings())[0]?.lastSync;
const status = async (x: World) => (await x.activity()).entries[0];

describe('woocommerce connector — a record that cannot land (#3241)', () => {
  it('moves past rows it cannot read, lists them with their error, and lands one once it reads', async () => {
    const mock = store();
    // A WPML-style decimal comma in the middle of the catalogue, and an order whose line WooCommerce would never send.
    mock.products.find((p) => p.id === 12)!.price = '1 299,00';
    mock.variations[12] = [];
    (mock.orders.find((o) => o.id === 502)!.line_items as Record<string, unknown>[])[0]!.quantity = 'two';
    w = await world(mock);
    await w.bind();

    expect(await w.sweep()).toMatchObject({ failed: [], synced: [{ products: 2, orders: 2, skipped: 2, caughtUp: true }] });
    expect(ids(w.landed)).toEqual(['p11', 'p13', 'o501', 'o504']);
    expect((await lastSync(w))?.skipped).toEqual([
      expect.objectContaining({ resource: 'products', id: 12, modifiedAt: '2026-11-01T10:00:00.000Z', attempts: 1, error: "product 12 price: '1 299,00' is not a decimal amount" }),
      expect.objectContaining({ resource: 'orders', id: 502, attempts: 1, error: expect.stringContaining('line_items.0.quantity') }),
    ]);
    const entry = await status(w);
    expect(entry?.status).toBe('synced — 2 skipped');
    expect(entry?.facts).toContainEqual({ label: 'Skipped product 12', value: expect.stringMatching(/^product 12 price: '1 299,00' is not a decimal amount — last tried /) });

    // Fixed at the store without a save that would move it: the retry by id lands it and clears it.
    mock.products.find((p) => p.id === 12)!.price = '1299.00';
    w.landed.length = 0;
    await w.sweep({ reconcileEveryMs: 0 });
    expect(ids(w.landed)).toEqual(['p12']);
    expect((await lastSync(w))?.skipped).toEqual([expect.objectContaining({ resource: 'orders', id: 502, attempts: 2 })]);
    expect((await status(w))?.status).toBe('synced — 1 skipped');

    // Never delivered, then deleted at the store: nothing is owed for it, and it leaves the list.
    mock.orders.splice(mock.orders.findIndex((o) => o.id === 502), 1);
    w.landed.length = 0;
    await w.sweep({ reconcileEveryMs: 0 });
    expect(w.landed).toEqual([]);
    expect((await lastSync(w))?.skipped).toBeUndefined();
  });

  it('stalls the products at a landing that keeps failing while the orders land, then moves past it', async () => {
    const mock = store();
    let refuse = true;
    w = await world(mock, {
      onLand: (c) => {
        if (refuse && c.record === 'product' && c.productId === '12') throw substratError('conflict', 'UNIQUE constraint failed: products.sku');
      },
    });
    await w.bind();

    const first = await w.sweep();
    expect(first.failed).toEqual([
      {
        scopeId: w.scopeId,
        error: expect.stringContaining('product 12: '),
        said: "product 12 did not land, and its walk waits there: the app's 'shop/record-commerce' refused it (conflict): UNIQUE constraint failed: products.sku",
      },
    ]);
    // The product it waits at holds only the products: every order landed.
    expect(ids(w.landed)).toEqual(['p11', 'o501', 'o502', 'o504']);
    expect((await status(w))?.status).toBe('stalled at product 12');
    expect((await lastSync(w))?.caughtUp).toBe(false);

    for (let pass = 2; pass < WOOCOMMERCE_ROW_ATTEMPTS; pass += 1) expect((await w.sweep()).failed).toHaveLength(1);
    expect((await lastSync(w))?.stalled).toEqual([expect.objectContaining({ id: 12, attempts: WOOCOMMERCE_ROW_ATTEMPTS - 1 })]);
    w.landed.length = 0;
    expect((await w.sweep()).failed).toEqual([]);
    expect(ids(w.landed)).toEqual(['p13']);
    expect(await lastSync(w)).toMatchObject({ caughtUp: true, skipped: [{ id: 12, attempts: WOOCOMMERCE_ROW_ATTEMPTS }] });
    expect((await lastSync(w))?.stalled).toBeUndefined();

    refuse = false;
    w.landed.length = 0;
    await w.sweep({ reconcileEveryMs: 0 });
    expect(ids(w.landed)).toEqual(['p12']);
    expect((await lastSync(w))?.skipped).toBeUndefined();
    expect((await status(w))?.status).toBe('synced');
  });

  it('skips nothing when the connection may no longer land at all', async () => {
    w = await world(store());
    await w.bind();
    await w.host.admin.revokeFromConnection(w.staff, { connectionId: w.connId, permission: RECORD, node: { tenantId: w.tenantId, scopeId: w.scopeId }, revokedBy: w.staff });
    for (let pass = 0; pass <= WOOCOMMERCE_ROW_ATTEMPTS; pass += 1) {
      expect((await w.sweep()).failed).toEqual([expect.objectContaining({ scopeId: w.scopeId, error: expect.stringMatching(/permission denied/) })]);
    }
    expect(w.landed).toEqual([]);
    expect(await lastSync(w)).toMatchObject({ products: { at: null } });
    expect((await lastSync(w))?.skipped).toBeUndefined();
  });

  /** One pass's fetch whose limit the first read of `url` spends: that call and every later one is refused. */
  const spentAt = (mock: WooCommerceMock, url: RegExp): FetchLike => {
    let spent = false;
    return async (input, init) => {
      spent ||= url.test(String(input));
      if (spent) throw Object.assign(new Error("this connection's sweep read more than its 32 MiB of response bodies for one pass"), { name: 'SweepBudgetSpent' });
      return mock.fetch(input, init);
    };
  };

  it('moves past a record that alone spends every pass, and its retry never holds the delete check or the other retries (#4445)', async () => {
    const mock = store();
    // 10 is unreadable and has no date, so it stays first in the walk: it reads nothing, and must not
    // pass for the record that spent the limit. The oversized 12 is the first one actually tried.
    mock.products.splice(0, 1, product(10, '2026-11-01T10:00:00', { date_modified_gmt: 'never', date_created_gmt: 'never' }));
    let t = Date.parse('2026-11-16T10:00:00Z');
    /** What is saved while 505 lands on its retry: all that a pass that died there would leave behind. */
    let savedAtRetry: Promise<unknown> | undefined;
    w = await world(mock, {
      onLand: (c) => {
        if (c.record === 'order' && c.orderId === '505') savedAtRetry = lastSync(w!);
      },
    });
    await w.bind();
    const pass = () => w!.sweep({ now: () => t, fetch: spentAt(mock, /\/products\/12\/variations/) });

    for (let n = 1; n < WOOCOMMERCE_ROW_ATTEMPTS; n += 1) {
      expect((await pass()).failed).toEqual([
        { scopeId: w.scopeId, error: expect.stringMatching(/^product 12: this connection's sweep read more than its/), said: expect.stringMatching(/^product 12 did not land/) },
      ]);
      expect((await lastSync(w))?.stalled).toEqual([expect.objectContaining({ id: 12, attempts: n })]);
    }
    expect(w.landed).toEqual([]);
    // Skipped on the third pass, whose limit is spent; the next one lands everything after it.
    await pass();
    expect(await lastSync(w)).toMatchObject({ skipped: [{ id: 10 }, { id: 12, attempts: WOOCOMMERCE_ROW_ATTEMPTS, error: expect.stringMatching(/one pass/) }] });
    await pass();
    expect(ids(w.landed)).toEqual(['p13', 'o501', 'o502', 'o504']);

    // That pass opened the round and spent its limit on the retry; the next goes on with the check.
    expect((await lastSync(w))?.reconciling).toBeDefined();
    mock.products.splice(mock.products.findIndex((p) => p.id === 13), 1);
    w.landed.length = 0;
    expect((await pass()).failed).toEqual([]);
    expect(w.landed).toEqual([expect.objectContaining({ change: 'removed', productId: '13' })]);
    expect((await lastSync(w))?.reconciling).toBeUndefined();

    // An order set aside is still retried, though 12 spends the pass at each round its turn comes first.
    mock.orders.push({ ...ORDERS()[0]!, id: 505, date_modified_gmt: '2026-11-15T10:00:00', total: 'x' });
    await pass();
    expect((await lastSync(w))?.skipped).toContainEqual(expect.objectContaining({ id: 505, attempts: 1 }));
    mock.orders.find((o) => o.id === 505)!.total = '100.00';
    w.landed.length = 0;
    for (let round = 0; round < 3; round += 1) {
      t += 60 * 60_000;
      await pass();
      await pass();
    }
    expect(ids(w.landed)).toEqual(['o505']);
    expect(await savedAtRetry).toMatchObject({ reconciling: { resource: 'products', after: 0 } });
    expect((await lastSync(w))?.skipped).toContainEqual(expect.objectContaining({ id: 12 }));
  });

  it('never counts a spent limit against a record that was not the first tried', async () => {
    const mock = store();
    w = await world(mock);
    await w.bind();
    // 11 lands first in every pass (saved again each time, still before 12), so 12 may only have met what was left.
    const [mug] = mock.products;
    for (let n = 0; n <= WOOCOMMERCE_ROW_ATTEMPTS; n += 1) {
      const shirt = mock.products.find((p) => p.id === 12)!;
      mug!.date_modified_gmt = `2026-11-0${n + 2}T10:00:00`;
      shirt.date_modified_gmt = `2026-11-0${n + 2}T10:00:00`;
      expect((await w.sweep({ fetch: spentAt(mock, /\/products\/12\/variations/) })).failed).toHaveLength(1);
      expect(await lastSync(w)).not.toHaveProperty('stalled');
      expect(await lastSync(w)).not.toHaveProperty('skipped');
    }
  });
});
