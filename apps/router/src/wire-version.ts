/**
 * Which envelope version the router signs, and what a version 2 call names (K-66, #3372).
 *
 * **Off by default, and off is version 1.** `WIRE_SIGN_VERSION` asks for `substrat-wire/2` only when
 * it is exactly `2` (around whitespace). Absent, empty, `1` or anything else is version 1, and then
 * every request goes out exactly as it did before this module existed: the same claims, the same
 * fallback to the legacy credential when the signer cannot sign, the same lines.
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
 *
 * **When to switch it on is a person's decision**, read off the readiness report: every script the
 * router reaches must verify version 2 first, or it refuses the envelope as malformed.
 * `pnpm wire-keys version2-preflight` folds every page of one walk into one fail-closed answer
 * (`secrets/wire-keys.md`). Nothing here reads the report or the preflight: the router holds no
 * trusted, current view of the fleet's records, so it cannot gate itself on them.
 */
import {
  wirePersonActor,
  type WireActor,
  type WireEnvelopeVersion,
  type WireRequestClaims,
  type WireSigner,
} from '@substrat-run/contracts/wire-signing';

/**
 * The version the router signs, from its `WIRE_SIGN_VERSION` setting: 2 for exactly `2` (around
 * whitespace), 1 for anything else, absent included.
 */
export function routerWireVersionOf(value: unknown): WireEnvelopeVersion {
  return typeof value === 'string' && value.trim() === '2' ? 2 : 1;
}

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
    super(`this router is set to sign version 2 and could not sign this call (${reason}); it was not sent`);
    this.name = 'WireVersionRefused';
  }
}

/**
 * One router call, as it goes out: unsigned while the signer is off on version 1, signed beside its
 * legacy headers when it can be, and, on version 1 only, with its legacy headers alone when it
 * cannot. On version 2, a call that cannot be signed throws {@link WireVersionRefused} instead.
 * Writes the signer's count line (RFC wire-signing §8) for every attempt it signs or tries to, and
 * the alarm for one it could not; a version 2 line says so.
 */
export async function routerCall(input: {
  readonly signer: WireSigner | null;
  readonly version: WireEnvelopeVersion;
  readonly unsigned: () => Request;
  /** What a version 1 call names; `kind` is always `call`. */
  readonly claims: WireRequestClaims & { readonly kind: 'call'; readonly aud: string };
  readonly identity: RouterCallIdentity;
}): Promise<Request> {
  const { signer, version, unsigned, claims, identity } = input;
  const aud = claims.aud;
  if (version === 1) {
    if (!signer) return unsigned();
    const result = await signer(unsigned(), claims);
    console.log(JSON.stringify({ router: 'wire-sign', kind: 'call', aud, outcome: result.outcome, ...(result.outcome === 'failed' ? { reason: result.reason } : {}) }));
    if (result.outcome === 'failed') console.error(JSON.stringify({ router: 'wire-sign-failed', kind: 'call', aud, reason: result.reason }));
    return result.request;
  }
  const refuse = (reason: string): never => {
    console.error(JSON.stringify({ router: 'wire-sign-refused', kind: 'call', aud, v: 2, reason }));
    throw new WireVersionRefused(reason);
  };
  if (!signer) return refuse('unsigned');
  const result = await signer(unsigned(), { ...claims, v: 2, ...(await wireCallerLinesOf(identity)) });
  console.log(JSON.stringify({ router: 'wire-sign', kind: 'call', aud, v: 2, outcome: result.outcome, ...(result.outcome === 'failed' ? { reason: result.reason } : {}) }));
  if (result.outcome === 'failed') return refuse(result.reason);
  return result.request;
}

/** What the platform's entry says when it could not verify a call itself (`WIRE_FAULT_BODY` in control-plane-api's `platform-entry/wire-gate.ts`). */
const ENTRY_FAULT_DETAIL = 'this request could not be verified';

/** Whether an answer is the entry's own fault, which it answers before the vertical is handed the request. */
async function entryFault(answer: Response): Promise<boolean> {
  if (answer.status !== 503 || !answer.headers.get('content-type')?.startsWith('application/problem+json')) return false;
  try {
    return ((await answer.clone().json()) as { detail?: unknown } | null)?.detail === ENTRY_FAULT_DETAIL;
  } catch {
    return false;
  }
}

/**
 * Send a call the router makes into a deployment, and send it once more when the deployment's entry
 * answers with its own fault: the nonce store of the scope it names threw or did not answer in a
 * second, as a scope object that is only now starting may not. The vertical was never handed the
 * call, so nothing is repeated, and `call` builds and signs it afresh, so the second attempt is no
 * replay. The second answer stands. A vertical's own 503 is its answer, never resent. Every call here
 * carries a body the router built as a string, so it can always be sent again.
 *
 * Each such answer writes one `wire-fault` line naming the script and the attempt: `1` was resent,
 * `2` is a call that failed.
 */
export async function sendRouterCall(
  aud: string,
  target: { fetch(request: Request): Promise<Response> },
  call: () => Request | Promise<Request>,
): Promise<Response> {
  const attempt = async (n: 1 | 2): Promise<{ answer: Response; fault: boolean }> => {
    const answer = await target.fetch(await call());
    const fault = await entryFault(answer);
    if (fault) console.log(JSON.stringify({ router: 'wire-fault', kind: 'call', aud, attempt: n }));
    return { answer, fault };
  };
  const first = await attempt(1);
  if (!first.fault) return first.answer;
  await first.answer.body?.cancel();
  return (await attempt(2)).answer;
}
