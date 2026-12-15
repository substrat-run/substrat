import { afterEach, describe, expect, it } from 'vitest';
import { substratError, type CommerceChange } from '@substrat-run/contracts';
import { WOOCOMMERCE_SAVE_EVERY_ROWS } from '../src/index.js';
import { WooCommerceMock, type WooCommerceMockOptions } from '../src/mock.js';
import { ORDERS, PRODUCTS, VARIATIONS, product } from './fixture.js';
import { touch, world, type World } from './world.js';

/**
 * The inbound path end to end against `WooCommerceMock`: bound to a scope, a sweep walks what
 * changed at the store and lands each product and order, in the neutral commerce shape, through the
 * vertical's own operation as the connection itself.
 */
let w: World | undefined;
afterEach(() => {
  w?.close();
  w = undefined;
});

const store = (over: WooCommerceMockOptions = {}) =>
  new WooCommerceMock({ products: PRODUCTS(), variations: VARIATIONS(), orders: ORDERS(), ...over });

const ids = (changes: CommerceChange[]) => changes.map((c) => (c.record === 'product' ? `p${c.productId}` : `o${c.orderId}`));

describe('woocommerce connector — inbound sync', () => {
  it('saves where it is part-way through the walk, so a pass that dies there does not start over', async () => {
    const products = Array.from({ length: WOOCOMMERCE_SAVE_EVERY_ROWS + 5 }, (_, i) => product(4000 + i, new Date(Date.UTC(2026, 10, 1, 10, 0, i)).toISOString().slice(0, 19)));
    const at: Promise<string | null | undefined>[] = [];
    w = await world(store({ products, orders: [] }), {
      // What a pass that died while landing this record would leave behind.
      onLand: () => void at.push(w!.bindings().then(([b]) => b!.lastSync?.products.at)),
    });
    await w.bind();
    await w.sweep();
    const saved = await Promise.all(at);
    expect(saved[0]).toBeUndefined();
    expect(saved.at(-1)).toBe(`2026-11-01T10:00:${WOOCOMMERCE_SAVE_EVERY_ROWS - 1}.000Z`);
  });

  it('lands every product, then every order, in the neutral commerce shape', async () => {
    w = await world(store());
    await w.bind();
    const result = await w.sweep();
    expect(result).toMatchObject({ found: 1, unchanged: 0, failed: [] });
    // Oldest change first; the draft checkout is passed over.
    expect(ids(w.landed)).toEqual(['p11', 'p12', 'p13', 'o501', 'o502', 'o504']);

    const [mug, shirt, card, paid, cancelled, custom] = w.landed;
    expect(mug).toMatchObject({
      record: 'product',
      name: 'Mugg Åre',
      listed: true,
      currency: 'SEK',
      modifiedAt: '2026-11-01T10:00:00.000Z',
      // A simple product sells one variant, under the product's own id.
      variants: [
        {
          variantId: '11',
          sku: 'MUG-1',
          title: null,
          options: [],
          price: '129.00',
          compareAtPrice: '149.00',
          stock: { manageStock: true, quantity: 7, status: 'in_stock', providerStatus: 'instock', sharedWithProduct: false },
        },
      ],
    });
    expect(shirt).toMatchObject({
      variants: [
        {
          variantId: '121',
          title: 'M',
          options: [{ name: 'Size', value: 'M' }],
          price: '199.00',
          compareAtPrice: null,
          // The product keeps one count for every size.
          stock: { manageStock: true, quantity: 30, status: 'in_stock', sharedWithProduct: true },
        },
        { variantId: '122', title: 'L', price: '219.50', compareAtPrice: '249.00', stock: { quantity: 0, status: 'out_of_stock', sharedWithProduct: false } },
      ],
    });
    // Not counted by the store: no quantity, not even the stale one the row still carries.
    expect(card).toMatchObject({
      listed: false,
      providerStatus: 'draft',
      variants: [{ variantId: '13', sku: null, price: null, stock: { manageStock: false, quantity: null, status: 'on_backorder' } }],
    });
    expect(paid).toMatchObject({
      record: 'order',
      orderId: '501',
      paidAt: '2026-11-02T08:05:00.000Z',
      cancelled: false,
      total: '546.25',
      discountTotal: '10.00',
      customer: { customerId: '7', email: 'asa@example.com', lastName: 'Ångström', phone: null },
      billingAddress: { city: 'Umeå', postalCode: '903 26', country: 'SE' },
      lines: [
        { productId: '11', variantId: '11', quantity: 2, subtotal: '206.40' },
        { productId: '12', variantId: '122', total: '167.60', tax: '43.90' },
      ],
      customerNote: null,
    });
    expect(cancelled).toMatchObject({ cancelled: true, paidAt: null, customer: { customerId: null }, shippingAddress: null, customerNote: 'Ring innan leverans' });
    expect(custom).toMatchObject({ lines: [{ productId: null, variantId: null, name: 'Frakttillägg' }] });
  });

  it.each([false, true])(
    'lands nothing on an idle pass, and exactly what changed after — modified_after inclusive: %s',
    async (inclusive) => {
      const mock = store({ modifiedAfterInclusive: inclusive });
      w = await world(mock);
      await w.bind();
      await w.sweep();
      w.landed.length = 0;

      expect(await w.sweep()).toMatchObject({ unchanged: 1, synced: [] });
      expect(w.landed).toEqual([]);

      // One product saved in the cursor's own second, one order later.
      touch(mock.products.find((p) => p.id === 12)!, '2026-11-01T11:00:00', { name: 'T-shirt (ny)' });
      touch(mock.orders.find((o) => o.id === 502)!, '2026-11-03T12:00:00');
      await w.sweep();
      expect(ids(w.landed)).toEqual(['p12', 'o502']);
      expect(w.landed[0]).toMatchObject({ name: 'T-shirt (ny)' });
    },
  );

  it('lands a stock change within one sweep, for a simple product and for a variant, and nothing on the pass after', async () => {
    const mock = store();
    w = await world(mock);
    await w.bind();
    await w.sweep();
    w.landed.length = 0;

    // A sale, as WooCommerce records it: the count drops and the product is saved, which moves its
    // modified date. A variation's own count saves the variation AND its product (the parent sync),
    // which is what makes the product's walk see it — test/live.test.ts checks both on a real store.
    touch(mock.products.find((p) => p.id === 11)!, '2026-11-03T12:00:00', { stock_quantity: 5 });
    Object.assign(mock.variations[12]![1]!, { stock_quantity: 4, stock_status: 'instock' });
    touch(mock.products.find((p) => p.id === 12)!, '2026-11-03T12:00:00');
    await w.sweep();
    expect(ids(w.landed)).toEqual(['p11', 'p12']);
    expect(w.landed[0]).toMatchObject({ variants: [{ stock: { quantity: 5 } }] });
    expect(w.landed[1]).toMatchObject({ variants: [{ variantId: '121' }, { variantId: '122', stock: { quantity: 4, status: 'in_stock' } }] });

    w.landed.length = 0;
    await w.sweep();
    expect(w.landed).toEqual([]);
  });

  it('walks a long backlog over several passes, and more changes in one second than a page holds', async () => {
    // 120 products in one second, then 130 a second apart: 250 rows, in pages of 100.
    const rows = [
      ...Array.from({ length: 120 }, (_, i) => product(1000 + i, '2026-11-01T10:00:00')),
      ...Array.from({ length: 130 }, (_, i) => product(2000 + i, new Date(Date.UTC(2026, 10, 1, 11, 0, i)).toISOString().slice(0, 19))),
    ];
    const mock = new WooCommerceMock({ products: rows });
    w = await world(mock);
    await w.bind();

    const first = await w.sweep({ pagesPerSync: 1 });
    expect(first.synced[0]).toMatchObject({ products: 100, caughtUp: false });
    expect((await w.activity()).entries[0]).toMatchObject({ status: 'catching up' });

    for (let pass = 0; pass < 5; pass += 1) await w.sweep({ pagesPerSync: 1 });
    const landed = ids(w.landed);
    expect(new Set(landed).size).toBe(250);
    expect(landed.length).toBe(250);
    expect((await w.bindings())[0]?.lastSync?.caughtUp).toBe(true);
  });

  it('misses nothing when a product is saved while the sweep is walking past it', async () => {
    const rows = Array.from({ length: 150 }, (_, i) => product(3000 + i, new Date(Date.UTC(2026, 10, 1, 10, 0, i)).toISOString().slice(0, 19)));
    const mock = new WooCommerceMock({ products: rows });
    // Saving product 3010 moves it to the end of the list and every later row one place back: a
    // walk by page number would then never see the row that slid onto page one.
    w = await world(mock, {
      onLand: (c) => {
        if (c.record === 'product' && c.productId === '3050') touch(mock.products.find((p) => p.id === 3010)!, '2026-11-01T12:00:00');
      },
    });
    await w.bind();
    await w.sweep();
    expect(new Set(ids(w.landed))).toEqual(new Set(rows.map((r) => `p${r.id}`)));
  });

  it('sits out a rate limit and completes, waiting what the store asked', async () => {
    w = await world(store({ rateLimitFirst: 1 }));
    await w.bind();
    expect((await w.sweep()).failed).toEqual([]);
    expect(w.waited).toEqual([2000]);
  });

  // #3235: the tenant reads why their own app refused a record; anything else stays staff's. Since
  // #3241 the refusal stalls that record's walk, so the line names the record it waits at.
  it("hands the pass the app's own refusal as `said`, and keeps the thrown text staff's", async () => {
    w = await world(store(), {
      onLand: (c) => {
        if (c.record === 'product' && c.productId === '12') throw substratError('conflict', 'UNIQUE constraint failed: products.sku');
      },
    });
    await w.bind();
    const { failed } = await w.sweep();
    expect(failed).toEqual([
      expect.objectContaining({
        said: "product 12 did not land, and its walk waits there: the app's 'shop/record-commerce' refused it (conflict): UNIQUE constraint failed: products.sku",
        error: expect.stringContaining('UNIQUE constraint failed'),
      }),
    ]);
  });

  it('says nothing for a throw the app did not declare as a refusal', async () => {
    w = await world(store(), {
      onLand: () => {
        throw new Error('internal error; reference = 0123abcd');
      },
    });
    await w.bind();
    const { failed } = await w.sweep();
    expect(failed).toHaveLength(1);
    // The record it waits at is named; the thrown text is not.
    expect(failed[0]?.said).toBe("product 11 did not land, and its walk waits there: the app's 'shop/record-commerce' did not take it; the reason is on the platform's failure record");
    expect(failed[0]?.error).toContain('0123abcd');
  });

  it("says nothing for the store's own failure: the provider's answer stays staff's", async () => {
    w = await world(store({ notWooCommerce: 'html' }));
    await w.bind();
    const { failed } = await w.sweep();
    expect(failed).toHaveLength(1);
    expect(failed[0]).not.toHaveProperty('said');
  });
});
