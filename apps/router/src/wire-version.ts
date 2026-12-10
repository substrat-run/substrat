/**
 * Which envelope version the router signs, and what a version 2 call names (K-66, #3372).
 *
 * **Always version 2 when it signs.** Version 1 and its setting (`WIRE_SIGN_VERSION`) are gone (K-66,
 * W9): every entry the fleet runs verifies version 2 and refuses version 1. `WIRE_SIGN` off still sends
 * every call unsigned, on the legacy credential alone, as before signing existed; that switch goes with
 * the shared credential, not here.
 *
 * **Version 2 names only what the router holds itself.** On a call that names its caller (the peer
 * invocation and the broker relay, K-66's `peer` row), the calling app and scope are the dispatch's:
 * the caller the egress worker built from the parameters this router set when it dispatched the
 * caller, never a field of the caller's request. The actor is `app`, or `person:` and the SHA-256 of
 * the exact `onBehalf` token the call carries, which the target verifies itself (#3161). A call the
 * router makes for the platform (a connector call or probe) names no caller and the actor `platform`.
 *
 * **Version 2 never falls back.** A call asked to go as version 2 that cannot be signed as version 2
 * (the router's `sign` flag off, no key, a key that will not import, a caller the encoder refuses
 * such as a scope that is not one ULID) is refused with {@link WireVersionRefused}, and an alarm is
 * written. It is never sent as version 1 or with the legacy credential alone, so a receiver that
 * needs the caller or the actor never meets the call without them. A route carries no caller and no
 * actor in either version, so only its tag changes, and a route the signer cannot sign still goes
 * with its legacy headers, as today.
 */
import {
  wirePersonActor,
  type WireActor,
  type WireRequestClaims,
  type WireSigner,
} from '@substrat-run/contracts/wire-signing';

/**
 * Who a router call names on version 2, from what the router holds. `peer`: the calling app and
 * scope as the dispatch says, and the token of the person the call is made for, when it carries one.
 * `platform`: a call the router makes for the platform.
 */
export type RouterCallIdentity =
  | { readonly row: 'peer'; readonly callerApp: string; readonly callerScope: string; readonly onBehalfToken?: string }
  | { readonly row: 'platform' };

/** Version 2's caller lines for one call (K-66's closed table). */
export async function wireCallerLinesOf(identity: RouterCallIdentity): Promise<{
  readonly callerApp: string | null;
  readonly callerScope: string | null;
  readonly actor: WireActor;
}> {
  if (identity.row === 'platform') return { callerApp: null, callerScope: null, actor: 'platform' };
  const actor = identity.onBehalfToken === undefined ? 'app' : await wirePersonActor(identity.onBehalfToken);
  return { callerApp: identity.callerApp, callerScope: identity.callerScope, actor };
}

/**
 * A call asked to go as version 2 that cannot be signed as version 2. Its `reason` is the signer's
 * (`unsigned` when the router's `sign` flag is off), never a key or a claim's value.
 */
export class WireVersionRefused extends Error {
  constructor(readonly reason: string) {
    super(`this router signs version 2 and could not sign this call (${reason}); it was not sent`);
    this.name = 'WireVersionRefused';
  }
}

/**
 * One router call, as it goes out: unsigned while `WIRE_SIGN` is off, exactly as before signing
 * existed; on, signed as version 2 beside its legacy headers, and a call that cannot be signed throws
 * {@link WireVersionRefused} rather than go without the envelope. Writes the signer's count line (RFC
 * wire-signing §8) for every attempt, and the alarm for one it could not.
 */
export async function routerCall(input: {
  readonly signer: WireSigner | null;
  readonly unsigned: () => Request;
  /** What every call names besides its caller lines; `kind` is always `call`. */
  readonly claims: WireRequestClaims & { readonly kind: 'call'; readonly aud: string };
  readonly identity: RouterCallIdentity;
}): Promise<Request> {
  const { signer, unsigned, claims, identity } = input;
  const aud = claims.aud;
  const refuse = (reason: string): never => {
    console.error(JSON.stringify({ router: 'wire-sign-refused', kind: 'call', aud, v: 2, reason }));
    throw new WireVersionRefused(reason);
  };
  if (!signer) return unsigned();
  const result = await signer(unsigned(), { ...claims, v: 2, ...(await wireCallerLinesOf(identity)) });
  console.log(JSON.stringify({ router: 'wire-sign', kind: 'call', aud, v: 2, outcome: result.outcome, ...(result.outcome === 'failed' ? { reason: result.reason } : {}) }));
  if (result.outcome === 'failed') return refuse(result.reason);
  return result.request;
}
