/**
 * Track B (broker RFC §6.2, #3466): the signed identity a supervisor checks before it takes a relayed
 * message. The supervisor "receives every call, checks the envelope": this is that check, for the
 * one path that carries a signed caller into it, a message another app's broker relays here through
 * the router (K-74, `BROKER_RELAY_PATH`).
 *
 * **The supervisor verifies, it does not take the script's word.** The platform entry has already
 * verified the router's envelope in the script's isolate, but that isolate still runs the app's own
 * code (§6.4 is not met yet), so anything it hands the supervisor as "verified" is the app's word.
 * The door hands over what it received instead (`SignedRelayProof`: the two wire headers and the
 * exact body), and the supervisor runs K-58's verifier itself, with the router's public keys and the
 * deployment's audience from its own env.
 *
 * **What is admitted** is exactly one instance: a version 2 envelope (K-66: only version 2 binds the
 * caller, and the relay rests on no unverified caller, #3491's decision of 2026-11-30) that the
 * router signed for this deployment, naming the tenant, app and scope this supervisor serves, with
 * the relay body's tenant, target and caller equal to the signed lines (K-66: the router writes the
 * caller from its dispatch). A supervisor takes production's relays alone: one serving a named
 * environment refuses every relay, and so does every supervisor a relay naming an environment (D-83,
 * #3530: between two environments' brokers, which the router carries only while switched to) whose
 * broker it does not address yet.
 *
 * **Nothing is spent on a refusal.** Every check that can refuse is made on the decoded lines before
 * the verifier runs, and the verifier spends the nonce last, in the supervisor's own store, after the
 * signature has authenticated those same lines. A replay of an admitted proof is refused there.
 *
 * Off by default: a supervisor takes a relay only while `SUBSTRAT_SUPERVISOR_SIGNED_RELAY` is `on`
 * (`supervisorSignedRelayOn`, in contracts with the proof's shape, which the door shares).
 *
 * **The peer call is the second path** (`admitSignedPeer`): one app's call to an operation of
 * another's in the same tenant, which the router signs for the target scope with the caller it took
 * from its dispatch (`/internal/vertical-invoke`, K-66's `peer` row). The same lines are held the same
 * way, and the call the script then hands the supervisor must be the signed one: its tenant, scope,
 * caller and idempotency key. The operation and input that reach the facet are the signed body's.
 * Off unless `SUBSTRAT_SUPERVISOR_SIGNED_PEER` is `on`. A call made for a person (`onBehalf`), and a
 * peer call the control plane makes itself (signed by the platform, never the router), are not
 * admitted on this path.
 */
import { BROKER_RELAY_PATH, relayEnvelope, scopeId as scopeIdOf, type RelayEnvelope, type SignedRelayProof, type VerticalCaller } from '@substrat-run/contracts';
import { samePeerVertical } from '@substrat-run/kernel';
import {
  decodeWireEnvelope,
  verifyWireEnvelope,
  wireVerificationKeys,
  WIRE_ENVELOPE_HEADER,
  WIRE_SIGNATURE_HEADER,
  type WireClaims,
  type WireNonceCache,
  type WireRefusalReason,
  type WireVerificationKeys,
} from '@substrat-run/contracts/wire-signing';

/** The one instance a supervisor serves. Every field must match the signed call exactly. */
export interface SupervisorServes {
  readonly tenantId: string;
  readonly app: string;
  readonly scopeId: string;
  /** The named environment it serves, or null for production's install. */
  readonly environment: string | null;
}

/** Why a relay was refused at the supervisor. For the log line only; the sender sees one refusal. */
export type SupervisorRelayRefusal =
  /** No envelope, no signature, or no body: nothing is verified. */
  | 'missing'
  /** An envelope other than a version 2 one, which alone binds the caller (K-66). */
  | 'version'
  /** The verifier refused it: the signature, the audience, the window, the target, the body or a replay (`wire` says which). */
  | 'unverified'
  | 'tenant'
  | 'app'
  | 'scope'
  | 'environment'
  /** The body is not one relay envelope, or names a target or tenant the signed lines do not. */
  | 'body'
  /** The body's caller is not the signed caller, or the signed actor is not the app itself. */
  | 'caller'
  /** A peer call only: signed by an issuer other than the router (the control plane's own peer call). */
  | 'issuer'
  /** A peer call only: the call the script made is not the one the router signed. */
  | 'call';

export type SupervisorRelayVerdict =
  | { readonly ok: true; readonly envelope: RelayEnvelope }
  | { readonly ok: false; readonly reason: SupervisorRelayRefusal; readonly wire?: WireRefusalReason };

/** A fault of the deployment's own (no keys, no audience): thrown, never a refusal of the caller. */
export class SupervisorIdentityFault extends Error {
  override readonly name = 'SupervisorIdentityFault';
}

/** One isolate's router key set, built once per configured list. */
let routerKeys: { readonly text: string; readonly keys: Promise<WireVerificationKeys> } | undefined;

/**
 * The router's public keys, from the supervisor's own env (`SUBSTRAT_WIRE_ROUTER_KEYS`), built by the
 * verifier's own loader. An unset or blank list is a deployment fault: the switch was turned on where
 * no upload gave the keys to verify with.
 */
export function supervisorRouterKeys(text: unknown): Promise<WireVerificationKeys> {
  if (typeof text !== 'string' || text.trim() === '') {
    return Promise.reject(new SupervisorIdentityFault('scope supervisor: no router keys are configured, so no relay can be verified'));
  }
  if (routerKeys?.text !== text) routerKeys = { text, keys: wireVerificationKeys({ router: text }) };
  return routerKeys.keys;
}

/** What every signed path shares: the proof, how to verify it, and the one instance it must name. */
interface SignedInput {
  readonly proof: unknown;
  readonly keys: WireVerificationKeys;
  readonly audience: unknown;
  readonly serves: SupervisorServes;
  readonly nonces: WireNonceCache;
  readonly nowSeconds: number;
  readonly clockSeconds: () => number;
}

type Judged<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: SupervisorRelayRefusal; readonly wire?: WireRefusalReason };

/**
 * The checks every signed path makes, in one order: the proof's presence, the decoded lines, then
 * the path's own (`early`, before the caller lines, and `judgeBody`, on the parsed body), and the
 * verifier last, which spends the nonce. `what` names the path in a deployment fault.
 */
async function admitSigned<T>(
  input: SignedInput,
  what: string,
  target: string,
  early: ((lines: WireClaims) => SupervisorRelayRefusal | null) | null,
  judgeBody: (lines: WireClaims, body: unknown) => Judged<T>,
): Promise<Judged<T>> {
  const { serves } = input;
  if (typeof input.audience !== 'string' || input.audience === '') {
    throw new SupervisorIdentityFault(`scope supervisor: no wire audience is configured, so no ${what} can be verified`);
  }
  const refuse = (reason: SupervisorRelayRefusal, wire?: WireRefusalReason): Judged<T> =>
    wire === undefined ? { ok: false, reason } : { ok: false, reason, wire };
  const proof = input.proof as Partial<SignedRelayProof> | null | undefined;
  // Empty counts as absent, as `signedRelayProofOf` reads a header: no envelope or no signature is a
  // call nothing verified, never one the verifier refused.
  if (!proof?.envelope || !proof.signature || typeof proof.envelope !== 'string' || typeof proof.signature !== 'string' || typeof proof.body !== 'string') {
    return refuse('missing');
  }
  // The lines, decoded but not yet believed. Refusing on them is safe, and spends nothing; admitting
  // waits for the verifier below, which authenticates these same bytes.
  const decoded = decodeWireEnvelope(proof.envelope);
  if (!decoded) return refuse('unverified', 'malformed');
  const lines = decoded.claims;
  if (lines.v !== 2) return refuse('version');
  const before = early?.(lines) ?? null;
  if (before !== null) return refuse(before);
  if (serves.environment !== null) return refuse('environment');
  if (lines.tenantId !== serves.tenantId) return refuse('tenant');
  if (lines.vertical !== serves.app) return refuse('app');
  if (lines.scopeId !== serves.scopeId) return refuse('scope');
  if (lines.actor !== 'app' || lines.callerApp === null || lines.callerScope === null) return refuse('caller');
  let body: unknown;
  try {
    body = JSON.parse(proof.body);
  } catch {
    return refuse('body');
  }
  const judged = judgeBody(lines, body);
  if (!judged.ok) return judged;
  let wire: WireRefusalReason | undefined;
  const verdict = await verifyWireEnvelope({
    headers: { get: (name) => (name === WIRE_ENVELOPE_HEADER ? proof.envelope! : name === WIRE_SIGNATURE_HEADER ? proof.signature! : null) },
    keys: input.keys,
    expected: {
      iss: 'router',
      kind: 'call',
      aud: input.audience,
      method: 'POST',
      target,
      body: proof.body,
      tenantId: serves.tenantId,
      scopeId: serves.scopeId,
      replay: input.nonces,
    },
    nowSeconds: input.nowSeconds,
    clockSeconds: input.clockSeconds,
    onRefusal: (reason) => {
      wire = reason;
    },
  });
  if (!verdict.ok) return refuse('unverified', wire);
  return judged;
}

const verdictOf = <T, K extends string>(judged: Judged<T>, key: K) =>
  judged.ok ? ({ ok: true, [key]: judged.value } as { readonly ok: true } & Record<K, T>) : judged;

/**
 * Admit one relayed message at the supervisor, or refuse it. See the module header for what is
 * admitted. `nonces` is the supervisor's own store; `nowSeconds` is when the call arrived, and
 * `clockSeconds` reads the same clock again at the claim.
 */
export async function admitSignedRelay(input: SignedInput): Promise<SupervisorRelayVerdict> {
  const judged = await admitSigned(input, 'relay', BROKER_RELAY_PATH, null, (lines, body): Judged<RelayEnvelope> => {
    const parsed = relayEnvelope.safeParse(body);
    if (!parsed.success) return { ok: false, reason: 'body' };
    const envelope = parsed.data;
    if (envelope.target.environment !== undefined) return { ok: false, reason: 'environment' };
    if (envelope.tenantId !== lines.tenantId || envelope.target.app !== lines.vertical || envelope.target.scopeId !== lines.scopeId) {
      return { ok: false, reason: 'body' };
    }
    if (
      envelope.caller.app !== lines.callerApp ||
      envelope.caller.scopeId !== lines.callerScope ||
      envelope.message.scopeId !== envelope.caller.scopeId
    ) {
      return { ok: false, reason: 'caller' };
    }
    return { ok: true, value: envelope };
  });
  return verdictOf(judged, 'envelope');
}

/** The peer door's path, which the router signs a peer call for (`PEER_INVOCATION_PATH` in wire-signing). */
export const SIGNED_PEER_PATH = '/internal/vertical-invoke';

/** What the script asked the supervisor to run, as its forwarded `invoke` names it. */
export interface PeerCallAsked {
  readonly tenantId: unknown;
  readonly scopeId: unknown;
  /** The caller as the host passed it on, which may be the declared spelling of the signed one (#2252). */
  readonly caller: unknown;
  readonly operation: unknown;
  readonly idempotencyKey: unknown;
}

/** The signed call, as the facet then runs it: the operation and the input are the body's. */
export interface SignedPeerCall {
  readonly operation: string;
  readonly input: unknown;
  readonly caller: VerticalCaller;
}

export type SupervisorPeerVerdict =
  | { readonly ok: true; readonly call: SignedPeerCall }
  | { readonly ok: false; readonly reason: SupervisorRelayRefusal; readonly wire?: WireRefusalReason };

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Admit one peer call at the supervisor, or refuse it. See the module header. The router's signed
 * body is `/internal/vertical-invoke`'s: `{ caller: { vertical, scope, tenantSlug? }, tenantId,
 * scopeId, operation, input?, idempotencyKey?, onBehalf? }`.
 */
export async function admitSignedPeer(input: SignedInput & { readonly asked: PeerCallAsked }): Promise<SupervisorPeerVerdict> {
  const { asked } = input;
  const judged = await admitSigned(
    input,
    'peer call',
    SIGNED_PEER_PATH,
    (lines) => (lines.iss !== 'router' ? 'issuer' : null),
    (lines, body): Judged<SignedPeerCall> => {
      const caller = isRecord(body) ? body.caller : undefined;
      if (
        !isRecord(body) ||
        !isRecord(caller) ||
        typeof caller.vertical !== 'string' ||
        typeof caller.scope !== 'string' ||
        (caller.tenantSlug !== undefined && typeof caller.tenantSlug !== 'string') ||
        typeof body.operation !== 'string' ||
        body.operation === '' ||
        (body.idempotencyKey !== undefined && typeof body.idempotencyKey !== 'string')
      ) {
        return { ok: false, reason: 'body' };
      }
      if (body.tenantId !== lines.tenantId || body.scopeId !== lines.scopeId) return { ok: false, reason: 'body' };
      // A call for a person carries a person's actor, never `app`; refused above, and here by its body.
      if (body.onBehalf !== undefined) return { ok: false, reason: 'caller' };
      if (caller.vertical !== lines.callerApp || caller.scope !== lines.callerScope) return { ok: false, reason: 'caller' };
      // The call the script made must be the signed one. The host may pass the caller on as this
      // app's `peers` declare it (`peerCallerAt`), which is one of the signed caller's spellings.
      const tenantSlug = typeof caller.tenantSlug === 'string' ? caller.tenantSlug : null;
      const forwarded = isRecord(asked.caller) ? asked.caller : {};
      const sameCaller =
        typeof forwarded.vertical === 'string' &&
        (forwarded.vertical === caller.vertical || samePeerVertical(caller.vertical, forwarded.vertical, tenantSlug)) &&
        forwarded.scope === caller.scope;
      if (
        !sameCaller ||
        asked.tenantId !== body.tenantId ||
        asked.scopeId !== body.scopeId ||
        asked.operation !== body.operation ||
        asked.idempotencyKey !== body.idempotencyKey
      ) {
        return { ok: false, reason: 'call' };
      }
      const callerScope = scopeIdOf.safeParse(caller.scope);
      if (!callerScope.success) return { ok: false, reason: 'body' };
      return {
        ok: true,
        value: { operation: body.operation, input: withoutRowCursors(body.input), caller: { vertical: forwarded.vertical as string, scope: callerScope.data } },
      };
    },
  );
  return verdictOf(judged, 'call');
}

/** The input as the peer door hands it on (`externalInput`): never the one parameter only an internal walk sets. */
function withoutRowCursors(input: unknown): unknown {
  if (!isRecord(input) || !('rowCursors' in input)) return input;
  const { rowCursors: _internal, ...rest } = input;
  return rest;
}
