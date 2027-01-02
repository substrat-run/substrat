import { WIRE_ENVELOPE_HEADER, WIRE_SIGNATURE_HEADER, wireRequestBinding } from './wire-signing.js';

// Track B (broker RFC §6.2, #3466): what the relay door and the peer door hand a scope's supervisor,
// and the switches that have them do so. The peer door hands the same proof (`SignedRelayProof`). The receiving end; the sending end's transport is `supervisor-relay.ts` (#3491). The supervisor verifies the proof itself (`admitSignedRelay` in
// `@substrat-run/adapter-cloudflare`); this is only the vocabulary the door and the supervisor share,
// since the door (vertical-host) and the supervisor (adapter-cloudflare) depend on nothing else in common.

/**
 * The switch, on the script's env: exactly `on` sends a relayed message to the target scope's
 * supervisor, which verifies the router's signature before the broker takes it. Anything else is off,
 * and the relay door works as it did before the switch existed.
 */
export const SUPERVISOR_SIGNED_RELAY_VAR = 'SUBSTRAT_SUPERVISOR_SIGNED_RELAY';

/** Whether the switch is on: exactly `on`, around whitespace, as the wire signer's own flag reads. */
export function supervisorSignedRelayOn(value: unknown): boolean {
  return typeof value === 'string' && value.trim() === 'on';
}

/**
 * The peer call's switch (#3466), on the script's env: exactly `on` has the peer door
 * (`/internal/vertical-invoke`) hand the caller's envelope (the router's, or the control plane's on a call
 * it delivers from a queue), its signature and the exact body to the target scope's supervisor, which verifies them itself before the call reaches the facet. Read as
 * the relay's switch is (`supervisorSignedRelayOn`). Anything else is off, and the door works as it
 * did before the switch existed. A scope served as an object ignores it.
 */
export const SUPERVISOR_SIGNED_PEER_VAR = 'SUBSTRAT_SUPERVISOR_SIGNED_PEER';

/**
 * What the relay door received, handed on unread: the router's envelope and signature headers, and
 * the exact body text the signature binds. Nothing in it is believed until the supervisor verifies it.
 */
export interface SignedRelayProof {
  readonly envelope: string;
  readonly signature: string;
  readonly body: string;
}

/** The proof a request carries beside `body`, or null when it carries no envelope or no signature. */
export function signedRelayProofOf(headers: { get(name: string): string | null }, body: string): SignedRelayProof | null {
  const envelope = headers.get(WIRE_ENVELOPE_HEADER);
  const signature = headers.get(WIRE_SIGNATURE_HEADER);
  if (!envelope || !signature) return null;
  return { envelope, signature, body };
}

/**
 * The control plane's calls (#3466, Track B row 25): exactly `on` has the platform's door hand the
 * control plane's envelope, its signature, the exact request line and body to the scope's supervisor
 * on the door routes the supervisor holds to it (`PLATFORM_SIGNED_SCOPE_CALLS` in
 * `@substrat-run/adapter-cloudflare`), and has the supervisor refuse those methods without one. Read as
 * the relay's switch is (`supervisorSignedRelayOn`). Anything else is off, and every call is forwarded
 * as it was before the switch existed. A scope served as an object ignores it.
 */
export const SUPERVISOR_SIGNED_PLATFORM_VAR = 'SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM';

/**
 * What the door received from the control plane, handed on unread: the relay's three parts, and the
 * request line the envelope binds (the method, and the path with its query), since the supervisor
 * judges which door route the call came through.
 */
export interface SignedPlatformProof extends SignedRelayProof {
  readonly method: string;
  readonly target: string;
}

/** The proof a request to the door carries beside `body`, or null when it carries no envelope or no signature. */
export function signedPlatformProofOf(
  request: { readonly method: string; readonly url: string; readonly headers: { get(name: string): string | null } },
  body: string,
): SignedPlatformProof | null {
  const relay = signedRelayProofOf(request.headers, body);
  return relay ? { ...relay, ...wireRequestBinding(request) } : null;
}

/**
 * The `Symbol.for` key adapter-cloudflare's `defineScopeSupervisorDO` sets: its supervisor verifies the
 * router's relay and the control plane's calls itself. The uploader reads it from the bundle's text before
 * it binds {@link SUPERVISOR_SIGNED_RELAY_VAR} or {@link SUPERVISOR_SIGNED_PLATFORM_VAR}: a script whose
 * supervisor predates it is never switched. It says nothing of the peer call, which has
 * {@link SUPERVISOR_ADMITS_QUEUED_PEER_KEY}.
 */
export const SUPERVISOR_VERIFIES_SIGNED_KEY = 'substrat.supervisor-verifies-signed';

/**
 * The same, for the peer call: this supervisor admits the one the control plane delivers from a queue as
 * well as the router's. The uploader binds {@link SUPERVISOR_SIGNED_PEER_VAR} only where it reads this.
 * Its own key, since published adapters carry the one above and refuse that call.
 */
export const SUPERVISOR_ADMITS_QUEUED_PEER_KEY = 'substrat.supervisor-admits-queued-peer';

/**
 * The `Symbol.for` key vertical-host's `mountPlatformSurface` sets: its door hands the supervisor the
 * proofs those two switches ask for. Its own key, since an app updates the two packages apart, and a
 * supervisor that verifies behind a door that hands nothing on refuses every such call. Both keys stand
 * for the calls held when they were written: a call held later needs a new value of both
 * (`PLATFORM_SIGNED_SCOPE_CALLS`).
 */
export const DOOR_HANDS_SIGNED_KEY = 'substrat.door-hands-signed';
