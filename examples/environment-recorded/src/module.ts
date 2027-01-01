/**
 * The fixture's one module. Every module rule holds: `ctx.sql` only, the permission check first, the
 * clock is `ctx.now()`, inputs parsed by the host against `spec/model.ts`, and each mutation emits.
 *
 * `fixture/complete-order` emits the store connector's write-back request, which the platform's drain
 * turns into a `connector:woocommerce` intent and runs through this scope's own connection. The
 * connector completes the order at the store and lands the record as it now stands through
 * `fixture/record-commerce`, which the manifest declares as the WooCommerce landing (`bind: 'on-request'`,
 * so only the scope that asks binds its own connection).
 *
 * The connection is stored and bound by writing, never by calling up (K-58 step 6, #3374 decisions (b) and
 * (d)(1)). `fixture/request-connect` writes a `connect-credential` intent: the platform's own form takes the
 * invented key from the browser and stores the scope's connection. `fixture/bind-stored` reads which
 * connection that stored and writes a `connection-bind` intent for it, which the drain runs.
 */
import { CONNECT_CREDENTIAL_KIND, connectionId, isPlatformRequest, listsDeclaredBy, manifestEntities, manifestOperations, moduleManifest, permissionKey } from '@substrat-run/contracts';
import { assertAllowed, operationsFor, requestConnectCredential, requestConnectionBind, ulid, type ModuleRegistration, type OperationContext, type SqlMigration } from '@substrat-run/kernel';
import { fixtureEntities, fixtureOperations } from '../spec/model.js';

export const WOOCOMMERCE_ORDER_COMPLETE_REQUESTED = 'woocommerce.order-complete-requested';

export const FIXTURE_PERM = {
  complete: permissionKey.parse('fixture:complete'),
  connect: permissionKey.parse('fixture:connect'),
  record: permissionKey.parse('commerce:record'),
};

/** Append-only and ordered: once a version has shipped, add a new one, never edit it. */
const migrations: SqlMigration[] = [
  {
    version: '0001-init',
    sql: `CREATE TABLE fixture_orders (
      id              TEXT PRIMARY KEY,
      provider_status TEXT NOT NULL,
      connection_id   TEXT NOT NULL,
      landed_at       TEXT NOT NULL
    );
    CREATE TABLE fixture_connection (
      only_row      INTEGER PRIMARY KEY CHECK (only_row = 1),
      connection_id TEXT NOT NULL
    );`,
  },
];

const manifest = moduleManifest.parse({
  id: '@fixture/environment-recorded',
  version: '0.0.1',
  kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
  ...manifestOperations(fixtureOperations, {
    permissions: {
      'fixture:complete': 'Ask the store to complete an order and read what became of it',
      'fixture:connect': "Store this scope's own store connection and keep its id",
      'commerce:record': 'Land an order the store connector read or wrote, as the connection',
    },
  }),
  ...manifestEntities(fixtureEntities, {}),
  lists: listsDeclaredBy(fixtureOperations, fixtureEntities),
  connections: [{ provider: 'woocommerce', operation: 'fixture/record-commerce', permission: 'commerce:record', bind: 'on-request' }],
  // The SKU flag that gates loading (D-20): a tenant without this entitlement loads none of
  // these operations.
  entitlementKey: 'environment-recorded',
});

/** An invented store: `.invalid` never resolves, so nothing can answer for it but a recording. */
const STORE = 'shop.invalid';

/** A value of a record, read as a string when it is one. */
const field = (value: unknown, key: string): string | null => {
  if (typeof value !== 'object' || value === null) return null;
  const v = (value as Record<string, unknown>)[key];
  return typeof v === 'string' ? v : null;
};

const heldConnection = (ctx: Pick<OperationContext, 'sql'>): string | null =>
  field(ctx.sql.query('SELECT connection_id FROM fixture_connection WHERE only_row = 1')[0], 'connection_id');

const bound = operationsFor(fixtureOperations)({
  'fixture/complete-order': async (ctx, input) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.complete));
    const connectionId = heldConnection(ctx);
    if (connectionId === null) throw new Error('this scope holds no store connection: store one first');
    const requestId = `req-${ulid()}`;
    const out = { requestId, connectionId, orderId: input.orderId };
    ctx.emit({
      type: WOOCOMMERCE_ORDER_COMPLETE_REQUESTED,
      schemaVersion: 1,
      entity: { entityType: 'order', entityId: input.orderId },
      piiClass: 'none',
      payload: out,
    });
    return out;
  },

  'fixture/requests': async (ctx) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.complete));
    const requests = ctx
      .platformRequests({ kind: 'connector:woocommerce', limit: 50 })
      .filter(isPlatformRequest)
      .map((r) => ({
        id: r.id,
        status: r.status,
        attempts: r.attempts,
        orderId: field((r.payload as { event?: { payload?: unknown } } | null)?.event?.payload, 'orderId'),
        requestId: field((r.payload as { event?: { payload?: unknown } } | null)?.event?.payload, 'requestId'),
        lastError: r.lastError,
        requestedAt: r.requestedAt,
        settledAt: r.settledAt,
      }));
    const orders = ctx.sql.query('SELECT id, provider_status, connection_id, landed_at FROM fixture_orders ORDER BY id') as unknown as {
      id: string;
      provider_status: string;
      connection_id: string;
      landed_at: string;
    }[];
    return { connection: heldConnection(ctx), requests, orders };
  },

  'fixture/request-connect': async (ctx, input) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.connect));
    const requestId = requestConnectCredential(ctx, {
      provider: 'woocommerce',
      // Nothing here is a real account: the README names the invented values to type.
      fields: [
        { key: 'storeUrl', label: 'Store address', secret: false, placeholder: `https://${STORE}` },
        { key: 'consumerKey', label: 'Consumer key', secret: false, placeholder: 'ck_invented' },
        { key: 'consumerSecret', label: 'Consumer secret', secret: true, placeholder: 'cs_invented' },
      ],
      label: 'environment-recorded fixture',
      externalAccountRef: STORE,
      owner: 'scope',
      ...(input.returnUrl ? { returnUrl: input.returnUrl } : {}),
    });
    return { requestId };
  },

  'fixture/bind-stored': async (ctx) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.connect));
    // The newest form request the platform settled with a stored connection.
    const stored = ctx
      .platformRequests({ kind: CONNECT_CREDENTIAL_KIND, limit: 20 })
      .filter(isPlatformRequest)
      .map((r) => field(r.result, 'connectionId'))
      .find((id): id is string => id !== null);
    if (stored === undefined) throw new Error("no connection stored yet: store one through the platform's form first");
    const requestId = requestConnectionBind(ctx, { connectionId: connectionId.parse(stored) });
    ctx.sql.exec('INSERT INTO fixture_connection (only_row, connection_id) VALUES (1, ?) ON CONFLICT (only_row) DO UPDATE SET connection_id = excluded.connection_id', [stored]);
    return { requestId, connectionId: stored };
  },

  'fixture/record-commerce': async (ctx, input) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.record));
    const change = input as { record: string; change?: string; orderId?: string; providerStatus?: string; connectionId?: string };
    // Orders only: the fixture reads no product. An upsert by the store's own id, since delivery is at least once.
    if (change.record !== 'order' || change.change !== 'upsert' || !change.orderId || !change.providerStatus || !change.connectionId) {
      throw new Error(`this fixture lands an order upsert and nothing else, not a ${change.record} ${change.change ?? ''}`.trim());
    }
    ctx.sql.exec(
      `INSERT INTO fixture_orders (id, provider_status, connection_id, landed_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET provider_status = excluded.provider_status, connection_id = excluded.connection_id, landed_at = excluded.landed_at`,
      [change.orderId, change.providerStatus, change.connectionId, ctx.now()],
    );
    ctx.emit({
      type: 'fixture.order-landed',
      schemaVersion: 1,
      entity: { entityType: 'order', entityId: change.orderId },
      piiClass: 'none',
      payload: { orderId: change.orderId, providerStatus: change.providerStatus },
    });
    return { ok: true as const, orderId: change.orderId, providerStatus: change.providerStatus };
  },
});

export const fixtureModule: ModuleRegistration = { manifest, migrations, ...bound };
