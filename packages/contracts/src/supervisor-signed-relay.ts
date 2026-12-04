import { WIRE_ENVELOPE_HEADER, WIRE_SIGNATURE_HEADER } from './wire-signing.js';

// Track B (broker RFC §6.2, #3466): what the relay door hands a scope's supervisor, and the switch
// that has it do so. The receiving end; the sending end's transport is `supervisor-relay.ts` (#3491). The supervisor verifies the proof itself (`admitSignedRelay` in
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
