/**
 * What exists in the environment-effects fixture, declared once.
 *
 * One entity (a mail this scope queued) and three operations: queue a mail, read back what the
 * platform made of every mail this scope asked for, and ask the platform's form to store the loopback
 * mail connection (`src/routes.ts` sends the browser there). The generated worker entry mounts each
 * at the `http` it declares, under `/api`.
 */
import { defineEntities, defineOperations, emitModel, z } from '@substrat-run/contracts';

export const fixtureEntities = defineEntities({
  /** A mail this scope queued. Its outcome event (`email.sent`, `email.refused`, …) is written on it. */
  mail: {
    table: 'fixture_mails',
    fields: z.object({
      id: z.string(),
      to_address: z.string(),
      /** The sender address asked for, or null for none (the platform's own, which an environment may not use). */
      from_address: z.string().nullable(),
      created_at: z.string(),
    }),
  },
});

export const FIXTURE_PERMISSIONS = ['fixture:send', 'fixture:connect'] as const;

/**
 * What `fixture/mail-requests` answers for each `send-email` intent this scope wrote, newest first. `to` is null
 * and `lastError` says only that it was cleared once the platform has cleared who a settled mail was to.
 */
export const mailRequest = z.object({
  id: z.string(),
  status: z.string(),
  attempts: z.number(),
  from: z.string().nullable(),
  to: z.string().nullable(),
  /** The refusal or the last transient failure, as the platform settled it. */
  lastError: z.string().nullable(),
  /** The sender's id for the message: a loopback delivery's is `loopback-…`. */
  messageId: z.string().nullable(),
  requestedAt: z.string(),
  settledAt: z.string().nullable(),
});

export const fixtureOperations = defineOperations(fixtureEntities, FIXTURE_PERMISSIONS)({
  'fixture/queue-mail': {
    summary: 'Queue one mail as a platform intent, from an address or from none',
    permission: 'fixture:send',
    input: z.object({ to: z.string().email(), from: z.string().email().optional() }),
    output: fixtureEntities.mail.fields,
    http: { method: 'POST', path: '/mails' },
    emits: {
      entity: 'mail',
      entityIdFrom: 'id',
      type: 'fixture.mail-queued',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id'],
    },
  },

  'fixture/mail-requests': {
    summary: "What the platform made of this scope's queued mail",
    permission: 'fixture:send',
    input: z.object({}),
    output: z.object({ requests: z.array(mailRequest) }),
    http: { method: 'GET', path: '/mail-requests' },
  },

  'fixture/request-connect': {
    summary: "Ask the platform's form to store a loopback mail connection: this scope's own, or the tenant's",
    permission: 'fixture:connect',
    input: z.object({ owner: z.enum(['scope', 'tenant']).optional(), returnUrl: z.string().url().optional() }),
    output: z.object({ requestId: z.string() }),
  },
});

/** The emitted model `substrat surface` re-emits model.json from (D-76). */
export const fixtureModel = emitModel(fixtureEntities, { operations: fixtureOperations });
