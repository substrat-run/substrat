/**
 * What exists in the environment-signing fixture, declared once.
 *
 * One entity (an agreement this scope asked to have signed) and two operations a person uses: ask for ONE
 * signature, and read what became of it. The protocol engine (`@substrat-run/engine-protocol`) is composed
 * inside the first one, in its transaction; the generated worker entry mounts each that declares an `http`
 * under `/api`.
 */
import { defineEntities, defineOperations, emitModel, z } from '@substrat-run/contracts';

export const fixtureEntities = defineEntities({
  /** The document this scope asked to have signed: only its id and when, the content is the platform's attestation sheet. */
  agreement: {
    table: 'fixture_agreements',
    fields: z.object({ id: z.string(), created_at: z.string() }),
  },
});

export const FIXTURE_PERMISSIONS = ['signing:ask', 'signing:read'] as const;

/** What `signing/read` answers for each signature request the engine holds, newest first. */
export const signatureView = z.object({
  agreementId: z.string(),
  instanceId: z.string(),
  /** The id of the engine's request (what `signing/ask` answered as `requestId`). */
  requestId: z.string(),
  /** The protocol's own status: `pending_signature` until the provider reports, then `signed`. */
  protocol: z.string(),
  /** The engine's request: `pending`, then `signed` once the provider's account reported it back. */
  status: z.string(),
  /** The id of the document at the provider, once it was sent: where to look in the account it went to. */
  externalRef: z.string().nullable(),
});

/** What the platform made of each delivery of such a request, newest first. */
export const deliveryView = z.object({
  id: z.string(),
  status: z.string(),
  attempts: z.number(),
  lastError: z.string().nullable(),
  requestedAt: z.string(),
  settledAt: z.string().nullable(),
});

export const fixtureOperations = defineOperations(fixtureEntities, FIXTURE_PERMISSIONS)({
  'signing/ask': {
    summary: 'Ask for ONE signature on a new agreement, through the signing account this scope owns',
    permission: 'signing:ask',
    input: z.object({}),
    output: z.object({ agreementId: z.string(), instanceId: z.string(), requestId: z.string() }),
    http: { method: 'POST', path: '/signatures/ask' },
  },

  'signing/read': {
    summary: "What became of this scope's signature requests: the engine's rows, and the platform's deliveries",
    permission: 'signing:read',
    input: z.object({}),
    output: z.object({ signatures: z.array(signatureView), deliveries: z.array(deliveryView) }),
    http: { method: 'GET', path: '/signatures' },
  },
});

/** The emitted model `substrat surface` re-emits model.json from (D-76). */
export const fixtureModel = emitModel(fixtureEntities, { operations: fixtureOperations });
