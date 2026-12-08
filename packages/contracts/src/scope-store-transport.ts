import { z } from 'zod';
import { scopeId } from './ids.js';
import { RESERVED_STORE_OPERATIONS, STORE_FENCE_OPERATION, storeOperationName } from './deploy.js';
import { storeProofSecret } from './scope-store-proof.js';

/**
 * The hosted transport for a scope-store call (#2207).
 *
 * A vertical fetches `store.substrat.internal`. It names a binding, an operation
 * and an input. It does not name a script, an object or a key: the egress worker
 * hands the call to the router with the dispatch parameters the router set, and
 * the router is what signs the envelope and addresses the store script.
 * `*.substrat.internal` is in no DNS zone, so a call from inside a Durable Object
 * — which an outbound worker does not see — fails instead of leaving the isolate.
 */

/** The one reserved host a scope-store call is addressed to. */
export const STORE_CALL_HOST = 'store.substrat.internal';

/** The address a platform-transport `getScopeStore` fetches. The caller does not build it. */
export const STORE_CALL_URL = `https://${STORE_CALL_HOST}/invoke`;

/**
 * K-67 (#3567): the platform's switch for a generated entry's store calls. `on`, bound as plain text on
 * the pushed scripts of the apps the control plane's `VERTICAL_STORE_CALL_PERSON` names (never
 * fleet-wide), makes a store call from a route
 * of a generated entry the signed-in person's (`door.storeCall` with no `onBehalf` asks for the
 * session's token) rather than the app's. Unset: every such call is the app's, as before. The value is
 * read at upload. A script follows a change at its next upload or serve only when its generated entry
 * reads it (a model-emit that writes the door's `storeCalls`); an entry rendered before that keeps
 * the app's calls whatever the value.
 */
export const STORE_CALL_PERSON_BINDING = 'SUBSTRAT_STORE_CALL_PERSON';
/** The one value that turns {@link STORE_CALL_PERSON_BINDING} on. */
export const STORE_CALL_PERSON_ON = 'on';

/** An exact host match. A suffix would admit a name the platform does not own. */
export const isStoreCallHost = (hostname: string): boolean =>
  hostname.toLowerCase() === STORE_CALL_HOST;

/**
 * What the vertical puts in the body. The scope it may name is the one the
 * router dispatched it for; the router refuses any other. Strict, so a body
 * that tries to carry a signature or a script name is not a request.
 */
export const storeCallRequest = z
  .object({
    scopeId,
    binding: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
    // The same fixed-label rule a log line and a driver's catalog hold (#2245).
    operation: storeOperationName,
    input: z.unknown().optional(),
    /**
     * #2996 (K-64): the proof an operation minted for this call. Optional in the schema so the
     * router answers its absence with its own code (`substrat.proof_required`) rather than as a
     * body that is not a store call; the router refuses a call without it. The host's door has
     * already redeemed it against the scope's record when it gets here (see the router).
     */
    proof: storeProofSecret.optional(),
    /**
     * K-67: the person this call is made for, as the access token the issuer gave the app for the
     * person's session at that app. Opaque here. The router verifies it against the issuer the
     * platform records for the app and tenant, signs the pseudonymous person on the store envelope's
     * version 2 actor line, and strips it: a store never sees a token. A call without it is made as
     * the app. A token the router cannot verify is refused, never made as the app instead.
     */
    onBehalf: z.object({ token: z.string().min(1).max(8192) }).strict().optional(),
  })
  .strict();
export type StoreCallRequest = z.infer<typeof storeCallRequest>;
export type StoreOnBehalf = NonNullable<StoreCallRequest['onBehalf']>;

/** Who the signature was made for. A reserved operation accepts only the platform's. */
export const storeCallAudience = z.enum(['caller', 'platform']);
export type StoreCallAudience = z.infer<typeof storeCallAudience>;

const reserved = new Set<string>([...RESERVED_STORE_OPERATIONS, STORE_FENCE_OPERATION]);

/** A `substrat.*` operation is the platform's. A caller signature does not open it. */
export function storeAudienceAllows(operation: string, audience: StoreCallAudience): boolean {
  if (reserved.has(operation)) return audience === 'platform';
  return audience === 'caller';
}

/**
 * The name an object keeps.
 *
 * The first accepted name is stored. A later call whose name differs is not
 * this object's call, even when the signature over that other name is valid.
 * That is the check that stops a signature for one tenant's object being
 * presented to another's.
 */
export function rememberStoreObjectName(remembered: string | null, presented: string): string | undefined {
  if (presented.length === 0) return undefined;
  if (remembered === null) return presented;
  return remembered === presented ? remembered : undefined;
}
