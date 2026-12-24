import { z } from 'zod';
import { WIRE_CLOCK_SKEW_SECONDS, WIRE_ENVELOPE_MAX_LIFETIME_SECONDS } from './wire-signing.js';

/**
 * A nonce for `send` over a hop (docs/rfc/connector-scripts.md §5.2, owner decision 2026-12-08).
 *
 * A `send` names no scope, so no scope's store holds a nonce for it, and a replayed send call is a second
 * message a recipient sees. So the platform claims one before the hop, by compare and swap in the
 * connection's own state under {@link CONNECTOR_SEND_NONCE_PREFIX}, bound to the digest of the exact body
 * the router sends ({@link connectorSendNonceDigest}), and carries it in the call. The script's door asks
 * the platform to consume it before anything is sent: one compare and swap from `claimed` to `spent`,
 * through the internal line {@link CONNECTOR_PLATFORM_HOST}, which the egress worker answers with the
 * dispatch's own policy as the caller, so a script cannot name another connection. A nonce that is not
 * `claimed` for that connection, that body and the `send` role, or whose window has passed, is refused.
 * When the call answers, the platform closes it, so a consume that arrives afterwards is refused too.
 *
 * The script cannot read the connection's state; {@link ConnectorSendNonceGate} is its door's half, with
 * an in-memory set of what it consumed as a fast path only.
 */

/** Where a nonce lives in the connection's own state, beside the carried call's lease and outside every connector's own keys. */
export const CONNECTOR_SEND_NONCE_PREFIX = 'substrat:send-nonce:';

/**
 * How long a claimed nonce may be consumed, and how long a spent one is kept: the signature's window
 * (K-58's longest envelope lifetime and the clock skew a verifier allows), so a replay that reaches any
 * isolate inside it finds the nonce spent, and one that arrives after it finds it expired.
 */
export const CONNECTOR_SEND_NONCE_WINDOW_SECONDS = WIRE_ENVELOPE_MAX_LIFETIME_SECONDS + WIRE_CLOCK_SKEW_SECONDS;

/** The connector roles a nonce is spent for: those whose effect is outside the platform and repeats if the call does. */
export const CONNECTOR_NONCE_ROLES = ['send'] as const;
export type ConnectorNonceRole = (typeof CONNECTOR_NONCE_ROLES)[number];

/** A nonce: the canonical base64url of 16 random bytes, the spelling a K-58 envelope's nonce has. */
export const connectorCallNonce = z.string().regex(/^[A-Za-z0-9_-]{21}[AQgw]$/, 'a nonce is the canonical base64url of 16 bytes');
export type ConnectorCallNonce = z.infer<typeof connectorCallNonce>;

/** A fresh nonce, from Web Crypto. */
export function mintConnectorCallNonce(): ConnectorCallNonce {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The SHA-256, hex, of a call's canonical body (`connectorScriptCallBody`): the bytes the router sends a
 * script, and what a script recomputes from the call it read, framed or not. What a nonce is bound to.
 */
export async function connectorSendNonceDigest(body: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The internal line a connector script asks the platform through. In no DNS zone, like the peer and
 * store lines, so a call the egress worker cannot see fails rather than leaving the isolate.
 */
export const CONNECTOR_PLATFORM_HOST = 'connector.substrat.internal';
/** An exact host match, as the store line's: a suffix would admit a name the platform does not own. */
export const isConnectorPlatformHost = (hostname: string): boolean => hostname.toLowerCase() === CONNECTOR_PLATFORM_HOST;
/** The one ask the line answers for §5.2: consume a send's nonce. */
export const CONNECTOR_SEND_NONCE_CONSUME_PATH = '/send-nonce/consume';
export const CONNECTOR_SEND_NONCE_CONSUME_URL = `https://${CONNECTOR_PLATFORM_HOST}${CONNECTOR_SEND_NONCE_CONSUME_PATH}`;

/** What the script's door asks: the nonce its call carried, the digest of the body it received, and the role it serves. */
export const connectorSendNonceConsume = z
  .object({
    nonce: connectorCallNonce,
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    role: z.enum(CONNECTOR_NONCE_ROLES),
  })
  .strict();
export type ConnectorSendNonceConsume = z.infer<typeof connectorSendNonceConsume>;

/**
 * Why a consume was refused. None names a value: `unknown` (no such nonce for this connection),
 * `spent` (consumed already, or its call has answered), `expired` (its window passed), `mismatch` (another
 * body or role than it was claimed for), `caller` (the asking dispatch is not a connector script's call
 * for one connection), `unavailable` (the platform could not be asked; worth no retry of the send).
 */
export const CONNECTOR_SEND_NONCE_REFUSALS = ['unknown', 'spent', 'expired', 'mismatch', 'caller', 'unavailable'] as const;
export type ConnectorSendNonceRefusal = (typeof CONNECTOR_SEND_NONCE_REFUSALS)[number];

export const connectorSendNonceAnswer = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }).strict(),
  z.object({ ok: z.literal(false), reason: z.enum(CONNECTOR_SEND_NONCE_REFUSALS) }).strict(),
]);
export type ConnectorSendNonceAnswer = z.infer<typeof connectorSendNonceAnswer>;

/**
 * The script's door's half: before a send is made, consume the call's nonce at the platform. One gate per
 * isolate. The set of nonces it consumed is a fast path only (a replay into this isolate is refused
 * without asking); the platform's compare and swap is the check, since a replay may reach another isolate.
 */
export class ConnectorSendNonceGate {
  readonly #spent = new Map<string, number>();
  readonly #fetch: (input: string, init: RequestInit) => Promise<Response>;
  readonly #now: () => number;

  constructor(io: { fetch: (input: string, init: RequestInit) => Promise<Response>; now?: () => number }) {
    this.#fetch = io.fetch;
    this.#now = io.now ?? Date.now;
  }

  /**
   * Consume `nonce` for the call whose canonical body (`connectorScriptCallBody(call)`) is `body`. Anything
   * but the platform's yes is a refusal, and the door sends nothing.
   */
  async consume(nonce: string, body: string, role: ConnectorNonceRole = 'send'): Promise<ConnectorSendNonceAnswer> {
    const now = this.#now();
    for (const [n, until] of this.#spent) if (until <= now) this.#spent.delete(n);
    if (this.#spent.has(nonce)) return { ok: false, reason: 'spent' };
    const parsed = connectorCallNonce.safeParse(nonce);
    if (!parsed.success) return { ok: false, reason: 'unknown' };
    const ask: ConnectorSendNonceConsume = { nonce, digest: await connectorSendNonceDigest(body), role };
    let answer: ConnectorSendNonceAnswer;
    try {
      const response = await this.#fetch(CONNECTOR_SEND_NONCE_CONSUME_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(ask),
      });
      const read = connectorSendNonceAnswer.safeParse(await response.json().catch(() => null));
      answer = read.success ? read.data : { ok: false, reason: 'unavailable' };
    } catch {
      answer = { ok: false, reason: 'unavailable' };
    }
    if (answer.ok) this.#spent.set(nonce, now + CONNECTOR_SEND_NONCE_WINDOW_SECONDS * 1000);
    return answer;
  }
}
