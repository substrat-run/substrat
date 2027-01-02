/**
 * What exists in the connector-callbacks fixture, declared once.
 *
 * One entity (a delivery the platform verified and landed here) and four operations: read what landed and which
 * webhook connection this scope holds, keep a connection's id, the check the routes make before they store one, and the
 * landing the webhook connector writes through, as the connection. The generated worker entry mounts each that
 * declares an `http` under `/api`.
 */
import { defineEntities, defineOperations, emitModel, z } from '@substrat-run/contracts';

export const fixtureEntities = defineEntities({
  /** One verified delivery of the provider's webhook, landed once however often the platform repeats it. */
  delivery: {
    table: 'callbacks_deliveries',
    fields: z.object({ id: z.string(), event: z.string(), landed_at: z.string() }),
  },
  /** The id of the platform connection this scope keeps for one provider. */
  kept: {
    table: 'callbacks_connections',
    primaryKey: ['provider'],
    fields: z.object({ provider: z.string(), connection_id: z.string() }),
  },
});

export const FIXTURE_PERMISSIONS = ['callbacks:read', 'callbacks:connect', 'callbacks:land'] as const;

export const fixtureOperations = defineOperations(fixtureEntities, FIXTURE_PERMISSIONS)({
  'callbacks/read': {
    summary: 'The webhook connection this scope keeps, and the deliveries that landed',
    permission: 'callbacks:read',
    input: z.object({}),
    output: z.object({
      hook: z.string().nullable(),
      deliveries: z.array(fixtureEntities.delivery.fields),
    }),
    http: { method: 'GET', path: '/deliveries' },
  },

  'callbacks/request-hook': {
    summary: "Ask the platform's form to store the team's webhook connection, with a signing secret the person types there",
    permission: 'callbacks:connect',
    input: z.object({ returnUrl: z.string().url().optional() }),
    output: z.object({ requestId: z.string() }),
  },

  'callbacks/request-round': {
    summary: "Ask the platform's page to start the consent round of the app-defined OAuth connector",
    permission: 'callbacks:connect',
    input: z.object({ returnUrl: z.string().url().optional() }),
    output: z.object({ requestId: z.string() }),
  },

  'callbacks/remember-connection': {
    summary: "Keep the id of the webhook connection the platform's form stored",
    permission: 'callbacks:connect',
    input: z.object({ provider: z.literal('fixture.hook') }),
    output: z.object({ provider: z.string(), connectionId: z.string(), principal: z.string() }),
    http: { method: 'POST', path: '/callbacks/keep' },
    emits: {
      entity: 'kept',
      entityIdFrom: 'provider',
      type: 'callbacks.connection-kept',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['provider', 'connectionId'],
    },
  },

  'callbacks/land': {
    summary: 'The landing the webhook connector writes a verified delivery through, as the connection',
    permission: 'callbacks:land',
    input: z.object({ deliveryId: z.string().min(1).max(200), event: z.string().min(1).max(100) }),
    output: z.object({ ok: z.literal(true), deliveryId: z.string(), event: z.string() }),
    emits: {
      entity: 'delivery',
      entityIdFrom: 'deliveryId',
      type: 'callbacks.delivery-landed',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['deliveryId', 'event'],
    },
  },
});

/** The emitted model `substrat surface` re-emits model.json from (D-76). */
export const fixtureModel = emitModel(fixtureEntities, { operations: fixtureOperations });
