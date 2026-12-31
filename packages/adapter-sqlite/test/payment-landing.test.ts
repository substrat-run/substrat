import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectionId, moduleManifest, paymentChange, permissionKey, platformActorId, scopeId, tenantId, type PaymentCheckoutStatus } from '@substrat-run/contracts';
import { paymentLandingConformanceSuite, testOperations } from '@substrat-run/contract-tests';
import { assertAllowed, ulid, webCryptoSecretBox, type ModuleRegistration, type OperationContext, type OperationHandler } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

/**
 * The payment landing suite over a small shop on a real host, its outcomes landed as a connector lands
 * them: through the connection, under the one key it was granted. `recordPayment` is the shape to copy.
 * The suite is shown red in `packages/contract-tests/test/payment-landing.test.ts`.
 */
const PERMISSION = permissionKey.parse('payment:record');

/** `status` moves forward only: a final one is never replaced, and nothing goes back to an earlier one. */
const RANK: Record<PaymentCheckoutStatus, number> = { open: 0, processing: 1, paid: 2, failed: 2, expired: 2 };

const recordPayment = async (ctx: OperationContext, input: unknown) => {
  assertAllowed(await ctx.check(PERMISSION));
  const landed = paymentChange.parse(input);
  const [held] = await ctx.sql.query<{ status: PaymentCheckoutStatus }>('SELECT status FROM shop_checkout WHERE checkout_id = ?', [landed.checkoutId]);
  if (held && RANK[landed.status] <= RANK[held.status]) return { ok: true };
  await ctx.sql.exec(
    `INSERT INTO shop_checkout (checkout_id, order_id, status) VALUES (?, ?, ?)
     ON CONFLICT (checkout_id) DO UPDATE SET status = excluded.status`,
    [landed.checkoutId, landed.reference, landed.status],
  );
  if (landed.status !== 'paid') return { ok: true };
  await ctx.sql.exec('UPDATE shop_order SET paid_at = ? WHERE id = ?', [landed.paidAt, landed.reference]);
  ctx.emit({
    type: 'shop.order-released',
    schemaVersion: 1,
    entity: { entityType: 'order', entityId: landed.reference },
    piiClass: 'none',
    payload: { orderId: landed.reference, checkoutId: landed.checkoutId },
  });
  return { ok: true };
};

interface OrderRead {
  checkouts: { checkoutId: string; status: PaymentCheckoutStatus }[];
  paid: boolean;
  releases: number;
}

const guarded = <I, O>(handler: (ctx: OperationContext, input: I) => Promise<O>) =>
  (async (ctx: OperationContext, input: I) => {
    assertAllowed(await ctx.check(PERMISSION));
    return handler(ctx, input);
  }) as OperationHandler<never, unknown>;

const shop: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@test/shop',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: PERMISSION, description: 'record what became of a checkout' }],
    events: { emits: [{ type: 'shop.order-released', schemaVersion: 1 }], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'shop',
  }),
  migrations: [
    {
      version: '0001-shop',
      sql: `CREATE TABLE shop_order (id TEXT PRIMARY KEY, paid_at TEXT);
            CREATE TABLE shop_checkout (checkout_id TEXT PRIMARY KEY, order_id TEXT NOT NULL, status TEXT NOT NULL);`,
    },
  ],
  ...testOperations({
    'shop/record-payment': recordPayment as OperationHandler<never, unknown>,
    'shop/open-order': guarded(async (ctx, { id }: { id: string }) => ctx.sql.exec('INSERT INTO shop_order (id) VALUES (?)', [id])),
    'shop/read-order': guarded(async (ctx, { id }: { id: string }) => ({
      checkouts: await ctx.sql.query('SELECT checkout_id AS checkoutId, status FROM shop_checkout WHERE order_id = ?', [id]),
      paid: (await ctx.sql.query('SELECT id FROM shop_order WHERE id = ? AND paid_at IS NOT NULL', [id])).length === 1,
      releases: (await ctx.sql.query("SELECT id FROM _substrat_outbox WHERE type = 'shop.order-released' AND entity_id = ?", [id])).length,
    })),
  }),
};

paymentLandingConformanceSuite('a small shop on the SQLite host', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-payment-landing-'));
  const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(5)) });
  host.registerModule(shop);
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const id = connectionId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
  await host.admin.grantEntitlement(staff, t, 'shop');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'shop' });
  await host.admin.activateScope(staff, t, s);
  await host.admin.createConnection(staff, { id, tenantId: t, vertical: 'shop', provider: 'pay', label: 'Pay', secret: { key: 'made-up' } });
  await host.admin.grantToConnection(staff, { connectionId: id, permission: PERMISSION, node: { tenantId: t, scopeId: s }, grantedBy: staff });
  const connection = await host.getConnectorScope(id, s);
  const read = (reference: string) => connection.invoke<OrderRead>('shop/read-order', { id: reference });
  return {
    openOrder: async () => {
      const reference = ulid();
      await connection.invoke('shop/open-order', { id: reference });
      return { reference, amount: '10.00', currency: 'SEK' };
    },
    land: (change) => connection.invoke('shop/record-payment', change),
    checkouts: async (reference) => (await read(reference)).checkouts,
    isPaid: async (reference) => (await read(reference)).paid,
    effects: async (reference) => (await read(reference)).releases,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
