import { z } from 'zod';
import { entityRef, type DomainEvent } from '@substrat-run/contracts';
import type { ConnectorOptions, ScopedConnectionContext } from '@substrat-run/kernel';
import { BolagsverketApi } from './api.js';
import { bolagsverketCredential, type BolagsverketConfig } from './config.js';
import { BOLAGSVERKET_PROVIDER } from './connector.js';
import { BolagsverketError } from './errors.js';
import { organisationValidation } from './organisation.js';
import { parseOrgnr } from './orgnr.js';

/**
 * The lookup a vertical asks for (#2855): look an organisation number up in Bolagsverket's
 * register, and land the answer in the scope that asked.
 *
 * The shape is the platform's usual one for a connector with a return path, put together from
 * pieces that already exist:
 *
 * - **The vertical asks by emitting** {@link BOLAGSVERKET_LOOKUP_REQUESTED} from one of its own
 *   operations, and registers the event for routing with {@link declareBolagsverketConnector}.
 *   On a hosted scope the delivery becomes a `connector:bolagsverket` intent, and the router's
 *   drain kick has the control plane dispatch it within seconds.
 * - **The vertical says where the answer lands** with a connection landing in its module
 *   manifest: `connections: [{ provider: 'bolagsverket', operation, permission }]` (#2316). The
 *   platform's connector pass grants the key to each live Bolagsverket connection and binds it to
 *   every primary, active install. The platform holds the binding; the connector stores nothing.
 * - **The dispatch lands its own answer.** Bolagsverket has nothing to poll afterwards, and the
 *   sweep runs on a 15-minute cron, so the dispatch lands through the binding itself, as the
 *   connection (`ctx.land`), with a {@link bolagsverketLookupLanding}. A person pressing a button
 *   sees the answer in seconds, not at the next pass.
 *
 * The dispatch is handed one connection's worth of the platform per call, over the one call
 * contract (D-73, #3377): the opened credential, a `fetch` the platform records, and a door into the
 * one scope the event came from that invokes as the connection principal and nothing else.
 *
 * Delivery is at least once: a redelivered request looks the number up again and lands again with
 * the same `requestId`. A lookup is a read, so the only thing that must be idempotent is the
 * landing operation, which upserts on `requestId`.
 */
export const BOLAGSVERKET_LOOKUP_REQUESTED = 'bolagsverket.organisation-lookup-requested';

/**
 * The request's payload. `requestId` is the vertical's own and comes back on the landing, so the
 * landing operation knows which request it answers; `subject` is the record the number belongs
 * to (a customer, say), echoed back unchanged.
 *
 * Validate the number with {@link parseOrgnr} before emitting. A personnummer is refused by this
 * connector and never sent, but the request event that carried it is already in the scope's
 * outbox by then.
 */
export const bolagsverketLookupRequested = z.object({
  requestId: z.string().min(1).max(200),
  organisationNumber: z.string().min(1).max(40),
  subject: entityRef.nullable().optional(),
});
export type BolagsverketLookupRequested = z.infer<typeof bolagsverketLookupRequested>;

/**
 * What the bound operation receives.
 *
 * - `found` / `not_found` — the register's answer, in `result`. Not found is an answer, not a
 *   failure.
 * - `invalid` — refused locally before any request; `reason` is `format`, `checksum` or
 *   `personnummer`. The number is not echoed back.
 * - `refused` — Bolagsverket turned the tenant's client away (a 401 after one re-mint, or a 403);
 *   `reason` is its message. The dispatch fails as well, so the refusal is on the platform's
 *   failure record and the connection's health, not only in the scope.
 *
 * A rate limit or an outage lands nothing: the dispatch is retried, and lands when it succeeds.
 */
export const BOLAGSVERKET_LOOKUP_OUTCOMES = ['found', 'not_found', 'invalid', 'refused'] as const;

export const bolagsverketLookupLanding = z.object({
  requestId: z.string().min(1),
  subject: entityRef.nullable(),
  connectionId: z.string().min(1),
  outcome: z.enum(BOLAGSVERKET_LOOKUP_OUTCOMES),
  result: organisationValidation.nullable(),
  reason: z.string().max(600).nullable(),
  checkedAt: z.string(),
});
export type BolagsverketLookupLanding = z.infer<typeof bolagsverketLookupLanding>;

/**
 * Register the lookup for ROUTING ONLY, on a host that never runs it: a hosted vertical's scope,
 * which holds no credential. The registration is what tells the scope's drain that a
 * {@link BOLAGSVERKET_LOOKUP_REQUESTED} event is a connector delivery, so it becomes a
 * `connector:bolagsverket` intent for the platform to dispatch. The same pattern as
 * `declareScriveConnector`.
 */
/**
 * The one verb of a vertical's host this declaration uses. Structural, so the connector names no
 * host type: a scope host's `registerConnector` is one.
 */
export interface BolagsverketRoutingHost {
  registerConnector(id: string, eventType: string, handler: () => Promise<never>, options?: ConnectorOptions): void;
}

export function declareBolagsverketConnector(
  host: BolagsverketRoutingHost,
  options: { retry?: ConnectorOptions } = {},
): void {
  host.registerConnector(
    `${BOLAGSVERKET_PROVIDER}.${BOLAGSVERKET_LOOKUP_REQUESTED}`,
    BOLAGSVERKET_LOOKUP_REQUESTED,
    async () => {
      throw new Error('bolagsverket: this host registered the connector for routing only — the platform dispatches it');
    },
    { ...options.retry, provider: BOLAGSVERKET_PROVIDER },
  );
}

export interface BolagsverketDispatchOptions extends BolagsverketConfig {
  now?: () => number;
}

/**
 * The dispatch half: look the requested number up with the connection the call is for, and land
 * the answer through the scope's binding. Throws, and the drain retries, when the scope has no
 * binding, on a rate limit and on an outage; a refused client lands `refused` and then throws the
 * provider's status, which the drain settles as failed. An event this connector does not route is
 * ignored.
 *
 * Whether the connection holds the binding's key yet is the platform's to know, and it asks before
 * this runs: the landing pass writes a binding before its grant, and a landing without the key would
 * be a terminal 403 for a request caught in that gap.
 */
export async function dispatchBolagsverketLookup(
  ctx: ScopedConnectionContext,
  event: DomainEvent,
  options: BolagsverketDispatchOptions = {},
): Promise<void> {
  if (event.type !== BOLAGSVERKET_LOOKUP_REQUESTED) return;
  const now = options.now ?? (() => Date.now());
  const request = bolagsverketLookupRequested.parse(event.payload);
  if (ctx.scope.operation === null) {
    throw new Error(
      `no Bolagsverket landing is bound to scope ${ctx.scope.scopeId} on connection ${ctx.connection.id}. The vertical declares ` +
        `connections: [{ provider: 'bolagsverket', operation, permission }] in its module, and the next ` +
        `connector pass grants and binds it.`,
    );
  }
  const base = {
    requestId: request.requestId,
    subject: request.subject ?? null,
    connectionId: ctx.connection.id,
    checkedAt: new Date(now()).toISOString(),
  };
  const land = async (landing: Omit<BolagsverketLookupLanding, keyof typeof base>): Promise<void> => {
    await ctx.land(bolagsverketLookupLanding.parse({ ...base, ...landing }));
  };

  const parsed = parseOrgnr(request.organisationNumber);
  if (!parsed.ok) {
    await land({ outcome: 'invalid', result: null, reason: parsed.reason });
    return;
  }
  // No 429 waits inside a dispatch: the drain's own retry is the back-off, and it does not
  // hold a drain pass open for a minute.
  const api = new BolagsverketApi(bolagsverketCredential.parse(ctx.secret), ctx.fetch, {
    ...options,
    now,
    maxRateLimitRetries: 0,
  });
  let result;
  try {
    result = await api.validateOrganisation(parsed.orgnr);
  } catch (err) {
    if (err instanceof BolagsverketError && err.refused) {
      await land({ outcome: 'refused', result: null, reason: err.message.slice(0, 600) });
    }
    throw err;
  }
  await land({ outcome: result.exists ? 'found' : 'not_found', result, reason: null });
}
