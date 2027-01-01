/**
 * The fixture's one module. Every module rule holds: `ctx.sql` only, the permission check first, the
 * clock is `ctx.now()`, inputs parsed by the host against `spec/model.ts`. Each mutation emits.
 *
 * `callbacks/land` is what the webhook connector lands a verified delivery through: the manifest declares it
 * as the landing of `fixture.hook`, and the connection holds `callbacks:land` as a standing grant of the
 * connector, never a person. It writes by the delivery's id, so a delivery the platform repeats lands once.
 *
 * The connections are asked for by writing, never by calling up (K-58 step 6, #3374 decision (b)).
 * `callbacks/request-hook` writes a `connect-credential` intent, whose form takes the signing secret from the
 * browser and stores the team's `fixture.hook` connection; `callbacks/remember-connection` then keeps the id
 * that request settled with. `callbacks/request-round` writes a `connect-provider` intent, whose page starts
 * the consent round of `fixture.idp`.
 */
import { CONNECT_CREDENTIAL_KIND, isPlatformRequest, listsDeclaredBy, manifestEntities, manifestOperations, moduleManifest, permissionKey } from '@substrat-run/contracts';
import { assertAllowed, operationsFor, requestConnect, requestConnectCredential, type ModuleRegistration, type OperationContext, type SqlMigration } from '@substrat-run/kernel';
import { fixtureEntities, fixtureOperations } from '../spec/model.js';

export const FIXTURE_PERM = {
  read: permissionKey.parse('callbacks:read'),
  connect: permissionKey.parse('callbacks:connect'),
  land: permissionKey.parse('callbacks:land'),
};

/** Append-only and ordered: once a version has shipped, add a new one, never edit it. */
const migrations: SqlMigration[] = [
  {
    version: '0001-init',
    sql: `CREATE TABLE callbacks_deliveries (
      id        TEXT PRIMARY KEY,
      event     TEXT NOT NULL,
      landed_at TEXT NOT NULL
    );
    CREATE TABLE callbacks_connections (
      provider      TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL
    );`,
  },
];

const manifest = moduleManifest.parse({
  id: '@fixture/connector-callbacks',
  version: '0.0.1',
  kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
  ...manifestOperations(fixtureOperations, {
    permissions: {
      'callbacks:read': 'Read the deliveries that landed and the webhook connection this scope keeps',
      'callbacks:connect': "Ask the platform for this scope's connections and keep their ids",
      'callbacks:land': 'Land a verified delivery of the provider, as the connection',
    },
  }),
  ...manifestEntities(fixtureEntities, {}),
  lists: listsDeclaredBy(fixtureOperations, fixtureEntities),
  // No `bind`, so for every install: the platform's connector pass binds the connection, and the app never asks for it.
  connections: [{ provider: 'fixture.hook', operation: 'callbacks/land', permission: 'callbacks:land' }],
  // The SKU flag that gates loading (D-20): a tenant without this entitlement loads none of these operations.
  entitlementKey: 'connector-callbacks',
});

const connectionOf = (ctx: OperationContext, provider: string): string | null => {
  const row = ctx.sql.query<{ connection_id: string }>('SELECT connection_id FROM callbacks_connections WHERE provider = ?', [provider])[0];
  return row?.connection_id ?? null;
};

const bound = operationsFor(fixtureOperations)({
  'callbacks/read': async (ctx) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.read));
    const deliveries = ctx.sql.query('SELECT id, event, landed_at FROM callbacks_deliveries ORDER BY landed_at DESC, id LIMIT 50') as unknown as {
      id: string;
      event: string;
      landed_at: string;
    }[];
    return { hook: connectionOf(ctx, 'fixture.hook'), deliveries };
  },

  'callbacks/request-hook': async (ctx, input) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.connect));
    // A namespaced provider: the form asks for what its serving declaration names, and grants what it declares.
    const requestId = requestConnectCredential(ctx, {
      provider: 'fixture.hook',
      label: 'connector-callbacks fixture',
      externalAccountRef: 'fixture-hook',
      ...(input.returnUrl ? { returnUrl: input.returnUrl } : {}),
    });
    return { requestId };
  },

  'callbacks/request-round': async (ctx, input) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.connect));
    const requestId = requestConnect(ctx, { provider: 'fixture.idp', ...(input.returnUrl ? { returnUrl: input.returnUrl } : {}) });
    return { requestId };
  },

  'callbacks/remember-connection': async (ctx, input) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.connect));
    // The newest form request for this provider that the platform settled with a stored connection.
    const stored = ctx
      .platformRequests({ kind: CONNECT_CREDENTIAL_KIND, limit: 20 })
      .filter(isPlatformRequest)
      .filter((r) => (r.payload as { provider?: unknown } | null)?.provider === input.provider)
      .map((r) => (r.result as { connectionId?: unknown } | null)?.connectionId)
      .find((id): id is string => typeof id === 'string');
    if (stored === undefined) throw new Error("no connection stored yet: store one through the platform's form first");
    ctx.sql.exec('INSERT INTO callbacks_connections (provider, connection_id) VALUES (?, ?) ON CONFLICT (provider) DO UPDATE SET connection_id = excluded.connection_id', [input.provider, stored]);
    ctx.emit({
      type: 'callbacks.connection-kept',
      schemaVersion: 1,
      entity: { entityType: 'kept', entityId: input.provider },
      piiClass: 'none',
      payload: { provider: input.provider, connectionId: stored },
    });
    return { provider: input.provider, connectionId: stored, principal: ctx.principal };
  },

  'callbacks/land': async (ctx, input) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.land));
    // By the delivery's own id: the platform lands at least once, so a repeat changes nothing.
    const known = ctx.sql.query('SELECT 1 FROM callbacks_deliveries WHERE id = ?', [input.deliveryId]).length > 0;
    if (!known) ctx.sql.exec('INSERT INTO callbacks_deliveries (id, event, landed_at) VALUES (?, ?, ?)', [input.deliveryId, input.event, ctx.now()]);
    if (!known) {
      ctx.emit({
        type: 'callbacks.delivery-landed',
        schemaVersion: 1,
        entity: { entityType: 'delivery', entityId: input.deliveryId },
        piiClass: 'none',
        payload: { deliveryId: input.deliveryId, event: input.event },
      });
    }
    return { ok: true as const, deliveryId: input.deliveryId, event: input.event };
  },
});

export const fixtureModule: ModuleRegistration = { manifest, migrations, ...bound };
