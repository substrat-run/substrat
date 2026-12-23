import { afterEach, describe, expect, it } from 'vitest';
import { substratError, type CommerceChange } from '@substrat-run/contracts';
import type { FetchLike } from '@substrat-run/kernel';
import { WOOCOMMERCE_MAX_REMOVALS_LISTED, WOOCOMMERCE_RECONCILE_EVERY_MS } from '../src/index.js';
import { WooCommerceMock, type WooCommerceMockOptions } from '../src/mock.js';
import { ORDERS, PRODUCTS, VARIATIONS, product } from './fixture.js';
import { touch, world, type World } from './world.js';

/**
 * Deletes and the trash (#3224): the reconcile pass asks the store about the ids it delivered, and
 * reports each one that left through the same landing operation, as `change: 'removed'`.
 */
let w: World | undefined;
afterEach(() => {
  w?.close();
  w = undefined;
});

const HOUR = WOOCOMMERCE_RECONCILE_EVERY_MS;
const store = (over: WooCommerceMockOptions = {}) =>
  new WooCommerceMock({ products: PRODUCTS(), variations: VARIATIONS(), orders: ORDERS(), ...over });

const ids = (changes: CommerceChange[]) => changes.map((c) => (c.record === 'product' ? `p${c.productId}` : `o${c.orderId}`));
const removals = (changes: CommerceChange[]) =>
  changes
    .filter((c) => c.change === 'removed')
    .map((c) => `${c.record === 'product' ? `p${c.productId}` : `o${c.orderId}`}:${c.change === 'removed' ? c.removal : ''}`);

/** A world whose clock the test moves, swept once (everything delivered, first reconcile done). */
async function swept(mock: WooCommerceMock, onLand?: (c: CommerceChange) => void) {
  let t = Date.parse('2026-11-16T10:00:00Z');
  w = await world(mock, { onLand });
  await w.bind();
  const sweep = (over: Parameters<World['sweep']>[0] = {}) => w!.sweep({ now: () => t, ...over });
  await sweep();
  w.landed.length = 0;
  return { w, sweep, later: (ms = HOUR) => (t += ms) };
}

describe('woocommerce connector — deletes and the trash', () => {
  it('reports a trashed product and a deleted order once, within one reconcile interval, and never an id it did not deliver', async () => {
    const mock = store();
    const s = await swept(mock);
    mock.products.find((p) => p.id === 11)!.status = 'trash';
    mock.orders.splice(mock.orders.findIndex((o) => o.id === 502), 1);
    // The draft checkout was never delivered: its delete is not the vertical's business.
    mock.orders.splice(mock.orders.findIndex((o) => o.id === 503), 1);

    // Inside the interval nothing is asked.
    s.later(HOUR / 2);
    await s.sweep();
    expect(s.w.landed).toEqual([]);

    s.later(HOUR / 2);
    const result = await s.sweep();
    expect(removals(s.w.landed)).toEqual(['p11:trashed', 'o502:deleted']);
    expect(s.w.landed[0]).toMatchObject({ record: 'product', change: 'removed', productId: '11', observedAt: '2026-11-16T11:00:00.000Z' });
    expect(result.synced[0]).toMatchObject({ removed: 2 });

    // A re-sweep with nothing new removed reports nothing.
    s.w.landed.length = 0;
    s.later();
    expect(await s.sweep()).toMatchObject({ unchanged: 1 });
    expect(s.w.landed).toEqual([]);

    // The trash emptied: the product is now gone for good, and says so.
    mock.products.splice(mock.products.findIndex((p) => p.id === 11), 1);
    s.later();
    await s.sweep();
    expect(removals(s.w.landed)).toEqual(['p11:deleted']);
    expect((await s.w.activity()).entries[0]?.facts).toContainEqual({
      label: 'Deletes reconciled',
      value: '2026-11-16T13:00:00.000Z',
    });
  });

  it('watches a product restored from the trash as live again, so a second trashing is reported', async () => {
    const mock = store();
    const s = await swept(mock);
    const mug = mock.products.find((p) => p.id === 11)!;
    mug.status = 'trash';
    s.later();
    await s.sweep();
    // Restoring saves the product: the walk lands it again.
    touch(mug, '2026-11-16T10:30:00', { status: 'publish' });
    s.later();
    await s.sweep();
    mug.status = 'trash';
    s.later();
    await s.sweep();
    expect(removals(s.w.landed)).toEqual(['p11:trashed', 'p11:trashed']);
    expect(s.w.landed.filter((c) => c.change === 'upsert').map((c) => c.record === 'product' && c.productId)).toEqual(['11']);
  });

  it('goes on past a removal the app refuses, keeps it listed, and reports it again once a round until it lands (#4445)', async () => {
    const mock = store();
    let refuse = true;
    const asked: string[] = [];
    const s = await swept(mock, (c) => {
      if (c.change !== 'removed') return;
      asked.push(...removals([c]));
      if (refuse && c.record === 'product' && c.productId !== '13') throw substratError('conflict', 'it is on an open quote');
    });
    const listed = async () => (await s.w.bindings())[0]!.lastSync?.skipped;
    // Two refused, one in the trash and one gone for good; the product and the order after them are not.
    mock.products.find((p) => p.id === 11)!.status = 'trash';
    mock.products.splice(mock.products.findIndex((p) => p.id === 12), 1);
    mock.products.splice(mock.products.findIndex((p) => p.id === 13), 1);
    mock.orders.splice(mock.orders.findIndex((o) => o.id === 502), 1);

    s.later();
    expect((await s.sweep()).failed).toEqual([
      {
        scopeId: s.w.scopeId,
        error: expect.stringMatching(/^2 removals did not land.*product 11: it is on an open quote/),
        said: expect.stringMatching(/^2 removals did not land.*product 11: the app's 'shop\/record-commerce' refused it \(conflict\)/),
      },
    ]);
    expect(removals(s.w.landed)).toEqual(['p13:deleted', 'o502:deleted']);
    const why = "its removal did not land: the app's 'shop/record-commerce' refused it (conflict): it is on an open quote";
    expect(await listed()).toEqual([
      expect.objectContaining({ resource: 'products', id: 11, attempts: 1, error: why }),
      expect.objectContaining({ resource: 'products', id: 12, attempts: 1, error: why }),
    ]);
    expect((await s.w.activity()).entries[0]).toMatchObject({ status: 'synced — 2 skipped' });

    // The round completed, so nothing is asked again inside the interval.
    asked.length = 0;
    s.later(HOUR / 2);
    expect((await s.sweep()).failed).toEqual([]);
    expect(asked).toEqual([]);
    // Then each is asked once more, and its record keeps counting from the first refusal.
    s.later(HOUR / 2);
    expect((await s.sweep()).failed).toHaveLength(1);
    expect(asked).toEqual(['p11:trashed', 'p12:deleted']);
    expect(await listed()).toEqual([
      expect.objectContaining({ id: 11, attempts: 2, firstFailedAt: '2026-11-16T11:00:00.000Z', failedAt: '2026-11-16T12:00:00.000Z' }),
      expect.objectContaining({ id: 12, attempts: 2, firstFailedAt: '2026-11-16T11:00:00.000Z' }),
    ]);

    refuse = false;
    s.w.landed.length = 0;
    s.later();
    expect((await s.sweep()).failed).toEqual([]);
    expect(removals(s.w.landed)).toEqual(['p11:trashed', 'p12:deleted']);
    expect(await listed()).toBeUndefined();
  });

  it('ends the round at a removal the platform could not land, and asks for it again next pass', async () => {
    const mock = store();
    let down = true;
    const s = await swept(mock, (c) => {
      if (c.change === 'removed' && down) throw substratError('unavailable', 'vertical down');
    });
    mock.products.splice(mock.products.findIndex((p) => p.id === 13), 1);
    mock.orders.splice(mock.orders.findIndex((o) => o.id === 501), 1);
    s.later();
    expect((await s.sweep()).failed).toEqual([{ scopeId: s.w.scopeId, error: expect.stringMatching(/vertical down/) }]);
    expect((await s.w.bindings())[0]!.lastSync?.skipped).toBeUndefined();
    down = false;
    // Not reconciled: without waiting out the interval.
    await s.sweep();
    expect(removals(s.w.landed)).toEqual(['p13:deleted', 'o501:deleted']);
  });

  it('lists only so many refused removals, leaving room to skip a record that cannot land', async () => {
    const count = WOOCOMMERCE_MAX_REMOVALS_LISTED + 2;
    const products = Array.from({ length: count }, (_, i) => product(4000 + i, new Date(Date.UTC(2026, 10, 1, 10, 0, i)).toISOString().slice(0, 19)));
    const mock = store({ products, orders: [] });
    let refuse = true;
    const s = await swept(mock, (c) => {
      if (c.change === 'removed' && refuse) throw substratError('conflict', 'no');
    });
    mock.products.length = 0;
    s.later();
    expect((await s.sweep()).failed[0]!.error).toMatch(new RegExp(`^${count} removals did not land`));
    expect((await s.w.bindings())[0]!.lastSync?.skipped).toHaveLength(WOOCOMMERCE_MAX_REMOVALS_LISTED);
    // The unlisted ones are still owed.
    refuse = false;
    s.later();
    await s.sweep();
    expect(removals(s.w.landed)).toHaveLength(count);
    expect((await s.w.bindings())[0]!.lastSync?.skipped).toBeUndefined();
  });

  it('reads on from where a capped confirmation stopped — a store that ignores include reports nothing falsely, and misses no delete', async () => {
    // More products than two batches: asked by id, this store answers its first hundred whatever was asked.
    const products = Array.from({ length: 250 }, (_, i) => product(4000 + i, new Date(Date.UTC(2026, 10, 1, 10, 0, i)).toISOString().slice(0, 19)));
    const mock = store({ ignoreInclude: true, products, orders: [] });
    const all = products.map((p) => p.id);
    const reads = () => mock.requests.filter((r) => /\/products\/\d+\?/.test(r)).map((r) => Number(/\/products\/(\d+)/.exec(r)![1]));
    mock.requests.length = 0;
    // The first sweep's reconcile reads the first hundred of the hundred and fifty left out, and finds them.
    const s = await swept(mock);
    expect(reads()).toEqual(all.slice(100, 200));
    expect(s.w.landed).toEqual([]);

    // Deleted among the ones no pass has read yet; the next pass reads on from there, without waiting.
    mock.products.splice(mock.products.findIndex((p) => p.id === 4249), 1);
    mock.requests.length = 0;
    await s.sweep();
    expect(removals(s.w.landed)).toEqual(['p4249:deleted']);
    expect(reads().slice(0, 50)).toEqual(all.slice(200, 250));
  });

  it('goes on with a round where the pass left it, cut by its own limit or by the time running out, and starts no new one until the interval', async () => {
    // Four batches of products; the last holds the one that was deleted.
    const products = Array.from({ length: 350 }, (_, i) => product(4000 + i, new Date(Date.UTC(2026, 10, 1, 10, 0, i)).toISOString().slice(0, 19)));
    const mock = store({ products, orders: [] });
    const s = await swept(mock);
    mock.products.splice(mock.products.findIndex((p) => p.id === 4349), 1);
    s.later();
    /** The first id of each batch asked about in one pass, over `limit` batches. */
    const pass = async (over: Parameters<typeof s.w.sweep>[0] = {}) => {
      mock.requests.length = 0;
      const result = await s.sweep({ reconcileChunksPerSync: 2, ...over });
      const asked = mock.requests.flatMap((r) => (r.includes('status=any') ? [Number(/include=(\d+)/.exec(decodeURIComponent(r))![1])] : []));
      return { result, asked };
    };

    // The time runs out on the second batch: the first stays settled.
    const spent: FetchLike = async (url, init) => {
      if (decodeURIComponent(String(url)).includes('include=4100')) throw Object.assign(new Error('out of time'), { name: 'SweepBudgetSpent' });
      return mock.fetch(url, init);
    };
    expect((await pass({ fetch: spent })).result.failed).toHaveLength(1);
    expect((await pass()).asked).toEqual([4100, 4200]);
    expect(removals(s.w.landed)).toEqual([]);
    expect((await pass()).asked).toEqual([4300]);
    expect(removals(s.w.landed)).toEqual(['p4349:deleted']);
    expect((await pass()).asked).toEqual([]);
  });

  it('records what a binding synced before delivered ids were tracked already holds, by walking the store once more', async () => {
    const mock = store();
    const s = await swept(mock);
    // As the previous version left it: cursors, but no delivered ids and no marker.
    const [binding] = await s.w.bindings();
    const { tracksDelivered: _, reconciledAt: __, ...legacy } = binding!.lastSync!;
    await s.w.host.admin.putConnectorState(s.w.connId, `woocommerce:binding:${s.w.scopeId}`, { ...binding, lastSync: legacy });
    for (const { key } of await s.w.host.admin.listConnectorState(s.w.connId, 'woocommerce:seen:')) {
      await s.w.host.admin.putConnectorState(s.w.connId, key, null);
    }

    await s.sweep();
    expect(ids(s.w.landed)).toEqual(['p11', 'p12', 'p13', 'o501', 'o502', 'o504']);
    s.w.landed.length = 0;

    mock.products.splice(mock.products.findIndex((p) => p.id === 13), 1);
    s.later();
    await s.sweep();
    expect(removals(s.w.landed)).toEqual(['p13:deleted']);
  });
});
