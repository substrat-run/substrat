/**
 * Which envelope version the router signs, and what a version 2 call names (K-66, #3372).
 *
 * **Version 2 is the only version.** `WIRE_SIGN` off still sends every call unsigned, on the legacy
 * credential alone, as before signing existed; that switch goes with the shared credential.
 *
 * **It names only what the router holds itself.** On a call that names its caller (the peer
 * invocation and the broker relay, K-66's `peer` row), the calling app and scope are the dispatch's:
 * the caller the egress worker built from the parameters this router set when it dispatched the
 * caller, never a field of the caller's request. The actor is `app`, or `person:` and the SHA-256 of
 * the exact `onBehalf` token the call carries, which the target verifies itself (#3161). A call the
 * router makes for the platform (a connector call or probe) names no caller and the actor `platform`.
 *
 * **On, it never falls back.** A call that cannot be signed (no key, a key that will not import, a
 * caller the encoder refuses such as a scope that is not one ULID) is refused with
 * {@link WireVersionRefused}, and an alarm is written. It is never sent with the legacy credential
 * alone, so a receiver that needs the caller or the actor never meets the call without them. A route
 * off the internet carries no caller and no actor, and one the signer cannot sign still goes with its
 * legacy headers.
 */
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts/wire-headers';
import { wireLegacyWithheldFor } from '@substrat-run/contracts';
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
 *
 * K-58 step 7: to an app the router's `WIRE_LEGACY_WITHHOLD` names (`withhold`, contracts'
 * `wireLegacyWithheldFor`, read against the call's own `vertical`), the call goes on the envelope
 * alone, without the shared platform credential, and with the sign flag off it is refused, never sent
 * with neither. The entry of a script that verifies hands the vertical its own value in its place.
 */
export async function routerCall(input: {
  readonly signer: WireSigner | null;
  readonly unsigned: () => Request;
  /** What every call names besides its caller lines; `kind` is always `call`. */
  readonly claims: WireRequestClaims & { readonly kind: 'call'; readonly aud: string };
  readonly identity: RouterCallIdentity;
  /** The router's `WIRE_LEGACY_WITHHOLD`, as configured; unset withholds nothing. */
  readonly withhold?: unknown;
}): Promise<Request> {
  const { signer, claims, identity } = input;
  const aud = claims.aud;
  const refuse = (reason: string): never => {
    console.error(JSON.stringify({ router: 'wire-sign-refused', kind: 'call', aud, v: 2, reason }));
    throw new WireVersionRefused(reason);
  };
  const withheld = legacyWithheldFor(input.withhold, claims.vertical);
  const unsigned = withheld ? () => withoutLegacyCredential(input.unsigned()) : input.unsigned;
  if (!signer) return withheld ? refuse('unsigned') : unsigned();
  const result = await signer(unsigned(), { ...claims, ...(await wireCallerLinesOf(identity)) });
  console.log(JSON.stringify({ router: 'wire-sign', kind: 'call', aud, v: 2, outcome: result.outcome, ...(result.outcome === 'failed' ? { reason: result.reason } : {}) }));
  if (result.outcome === 'failed') return refuse(result.reason);
  return result.request;
}

/** The last refusal of `WIRE_LEGACY_WITHHOLD` this isolate warned about. */
let warnedWithholdRefusal: string | undefined;

/**
 * K-58 step 7: whether the router withholds the shared values from `vertical` (its registry slug), as
 * contracts' `wireLegacyWithheldFor` reads the router's `WIRE_LEGACY_WITHHOLD`. A value it refuses
 * withholds nothing, as before, and is no longer silent: the isolate warns once per reason, naming the
 * reason and never the value, since a typo here leaves every app on the shared values.
 */
export function legacyWithheldFor(setting: unknown, vertical: string | null | undefined, warn: (line: string) => void = (line) => console.warn(line)): boolean {
  const read = wireLegacyWithheldFor(setting, vertical);
  if (read.refused !== undefined && read.refused !== warnedWithholdRefusal) {
    warnedWithholdRefusal = read.refused;
    warn(JSON.stringify({ router: 'wire-legacy-withhold-refused', reason: read.refused }));
  }
  return read.withhold;
}

/** The call without the shared platform credential: what goes to an app the router withholds it from. */
function withoutLegacyCredential(request: Request): Request {
  const headers = new Headers(request.headers);
  headers.delete(PLATFORM_SECRET_HEADER);
  return new Request(request, { headers });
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
