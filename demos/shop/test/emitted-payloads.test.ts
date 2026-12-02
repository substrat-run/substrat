import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { buildShopHost, seedShop, shopManifest, shopModule, type ShopWorld } from '../src/index.js';

/**
 * The payload Shop states for `commerce.order-placed`, the event it emits from code (#3367), is
 * the payload it actually emits. `emittedPayloads` is declarative — the host never reads it — so
 * nothing else would notice a declaration that drifted from the emit site: the generated
 * `asyncapi.json` would publish the wrong shape and stay green under its own `--check`.
 *
 * Two checkouts cover both shapes of the payload: one on invoice with a discount code, so the
 * billable lines end with the negative `rabatt` line, and one by card with none. Every
 * `commerce.order-placed` row in the outbox is parsed by the schema the module states for its
 * (type, schemaVersion).
 */
describe('Shop emitted payloads (#3367)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let w: ShopWorld;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-shop-payloads-'));
    host = buildShopHost(dir);
    w = await seedShop(host, dir);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('states one payload per type it emits, and every emitted payload parses under it', async () => {
    const key = (e: { type: string; schemaVersion: number }) => `${e.type}@v${e.schemaVersion}`;
    const declared = new Map((shopModule.emittedPayloads ?? []).map((e) => [key(e), e.payload]));
    expect([...declared.keys()].sort()).toEqual(shopManifest.events.emits.map(key).sort());

    const elin = await host.getScope(w.elin, w.t1, w.s1);
    for (const [paymentMethod, discountCode] of [['invoice', 'KALLKALLA10'], ['card', undefined]] as const) {
      const cart = await elin.invoke<{ id: string }>('shop/create-cart');
      await elin.invoke('shop/add-to-cart', { cartId: cart.id, variantId: w.chelbesaVariantId, qty: 2 });
      await elin.invoke('shop/checkout', {
        cartId: cart.id,
        customerId: w.elinCustomerId,
        paymentMethod,
        ...(discountCode ? { discountCode } : {}),
      });
    }

    const db = new Database(join(dir, `${w.t1}__${w.s1}.sqlite`), { readonly: true });
    const rows = db
      .prepare(`SELECT type, schema_version, payload FROM _substrat_outbox WHERE type = 'commerce.order-placed' ORDER BY id`)
      .all() as { type: string; schema_version: number; payload: string }[];
    db.close();

    const refused = rows.flatMap((r) => {
      const result = declared.get(key({ type: r.type, schemaVersion: r.schema_version }))!.safeParse(JSON.parse(r.payload));
      return result.success ? [] : [{ type: r.type, payload: r.payload, issues: result.error.issues }];
    });
    expect(refused).toEqual([]);
    expect(new Set(rows.map((r) => key({ type: r.type, schemaVersion: r.schema_version })))).toEqual(new Set(declared.keys()));
    // Both shapes were exercised: a discounted invoice order with a `rabatt` line, and a card order without one.
    const placed = rows.map((r) => JSON.parse(r.payload) as { paymentMethod: string; billable: { article: string }[] });
    expect(placed.map((p) => [p.paymentMethod, p.billable.some((l) => l.article === 'rabatt')])).toEqual(
      expect.arrayContaining([['invoice', true], ['card', false]]),
    );
  });
});
