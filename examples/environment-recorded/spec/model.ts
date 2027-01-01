/**
 * What exists in the environment-recorded fixture, declared once.
 *
 * One entity (an order a store's connector landed here) and four operations: ask for one order to be
 * completed at the store, read what the platform made of every such request, take the one connection
 * this scope holds, and the landing the connector writes an order through. The generated worker entry
 * mounts each that declares an `http` under `/api`.
 */
import { defineEntities, defineOperations, emitModel, z } from '@substrat-run/contracts';

export const fixtureEntities = defineEntities({
  /** An order the store's connector landed in this scope, as the store last said it stood. */
  order: {
    table: 'fixture_orders',
    fields: z.object({
      id: z.string(),
      provider_status: z.string(),
      connection_id: z.string(),
      landed_at: z.string(),
    }),
  },
});

export const FIXTURE_PERMISSIONS = ['fixture:complete', 'fixture:connect', 'commerce:record'] as const;

/** What `fixture/requests` answers for each write-back request this scope queued, newest first. */
export const completeRequest = z.object({
  id: z.string(),
  status: z.string(),
  attempts: z.number(),
  orderId: z.string().nullable(),
  /** The id `fixture/complete-order` answered, so a page can tell its own request from an earlier one. */
  requestId: z.string().nullable(),
  /** The refusal or the last transient failure, as the platform settled it. */
  lastError: z.string().nullable(),
  requestedAt: z.string(),
  settledAt: z.string().nullable(),
});

export const fixtureOperations = defineOperations(fixtureEntities, FIXTURE_PERMISSIONS)({
  'fixture/complete-order': {
    summary: "Ask the store to complete one order, through this scope's own connection",
    permission: 'fixture:complete',
    input: z.object({ orderId: z.string().regex(/^[1-9]\d{0,14}$/) }),
    output: z.object({ requestId: z.string(), connectionId: z.string(), orderId: z.string() }),
    http: { method: 'POST', path: '/orders/complete' },
    emits: {
      entity: 'order',
      entityIdFrom: 'orderId',
      type: 'woocommerce.order-complete-requested',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['requestId', 'connectionId', 'orderId'],
    },
  },

  'fixture/requests': {
    summary: "What the platform made of this scope's write-back requests, and the orders that landed",
    permission: 'fixture:complete',
    input: z.object({}),
    output: z.object({ connection: z.string().nullable(), requests: z.array(completeRequest), orders: z.array(fixtureEntities.order.fields) }),
    http: { method: 'GET', path: '/requests' },
  },

  'fixture/request-connect': {
    summary: "Ask the platform's form to store this scope's own WooCommerce connection",
    permission: 'fixture:connect',
    input: z.object({ returnUrl: z.string().url().optional() }),
    output: z.object({ requestId: z.string() }),
  },

  'fixture/bind-stored': {
    summary: "Bind the connection the platform's form stored to this scope, and keep its id for the requests it makes",
    permission: 'fixture:connect',
    input: z.object({}),
    output: z.object({ requestId: z.string(), connectionId: z.string() }),
    http: { method: 'POST', path: '/connection/bind' },
  },

  'fixture/record-commerce': {
    summary: 'The landing a store connector writes an order through, as the connection',
    permission: 'commerce:record',
    input: z.object({ record: z.string() }).passthrough(),
    output: z.object({ ok: z.literal(true), orderId: z.string(), providerStatus: z.string() }),
    emits: {
      entity: 'order',
      entityIdFrom: 'orderId',
      type: 'fixture.order-landed',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['orderId', 'providerStatus'],
    },
  },
});

/** The emitted model `substrat surface` re-emits model.json from (D-76). */
export const fixtureModel = emitModel(fixtureEntities, { operations: fixtureOperations });
