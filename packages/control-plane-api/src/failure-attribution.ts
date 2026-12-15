/**
 * WHO refused a connector delivery — the fact the integration drawer was getting wrong (#841).
 *
 * A `connector:<provider>` dispatch crosses two authorities before it is over. On the way to
 * the bytes it calls back into the VERTICAL — opening the bound attachment, invoking the
 * return-path operation — and that call is checked against the connection's grants. Only once
 * those pass does anything reach the provider. Both ends refuse by throwing, both throws
 * landed in the same `lastError` string, and nothing recorded which was which.
 *
 * So the drain asked `isTerminalProviderError`, which reads a bare numeric `status` — and
 * every `SubstratError` carries one from the problem catalog. A `permission denied:
 * protocol:read` raised inside the vertical answered `true`, and the delivery was journaled
 * as *"a client error the provider will refuse identically on retry"*. Scrive never saw that
 * request. The operator went and audited their Scrive account, pressed **Test connection**
 * (which passes, because the credential is fine), and concluded the platform was broken.
 *
 * The classification is structural, in falling order of confidence. Nothing here parses prose
 * to decide the ORIGIN — only, at the very end, to recover a permission key a vertical too
 * old to send one has already spelled out in its message.
 */
import {
  errorCodeOf,
  permissionKey,
  platformRequestFailureOrigin,
  type ConnectorCallFailure,
  type ErrorCode,
  type PlatformRequestFailure,
  type PlatformRequestFailureOrigin,
} from '@substrat-run/contracts';
import { providerErrorStatus } from './provider-error.js';
import { ControlPlaneError } from '@substrat-run/control-plane-client';

/**
 * The permission key a refusal names, when the structured field did not survive the hop.
 *
 * `PermissionDenied`'s message is kernel-authored and stable (`permission denied: <key>`), and
 * the key's own grammar (`module:verb`) is narrow enough that a match is the key rather than a
 * guess. Applied ONLY to a failure already attributed to us, so a provider echoing the phrase
 * can never be read as our own refusal.
 */
const PERMISSION_IN_MESSAGE = /permission denied:\s*([a-z0-9-]+:[a-z0-9-]+)/i;

/** The permission key on a throw, however little of it survived the boundary. */
function permissionOf(error: unknown, message: string): string | null {
  const own = (error as { permission?: unknown } | null)?.permission;
  if (typeof own === 'string' && permissionKey.safeParse(own).success) return own;
  const ext = (error as { extensions?: { permission?: unknown } } | null)?.extensions?.permission;
  if (typeof ext === 'string' && permissionKey.safeParse(ext).success) return ext;
  const matched = PERMISSION_IN_MESSAGE.exec(message)?.[1];
  return matched !== undefined && permissionKey.safeParse(matched).success ? matched : null;
}

/**
 * A connector call's failed answer, rebuilt as the throw the drain reads (#3377).
 *
 * A connector served over the one call contract answers `ok: false` instead of throwing, and the
 * answer carries what the drain decides from: the `status` (terminality), the `origin` and the
 * taxonomy `code` (who refused, #841), the `permission` key a platform refusal names, and `refused`
 * (a `ConnectorRefusal`). This error holds each where the drain's structural reads look for it —
 * `status` for {@link isTerminalDispatchFailure}, `code` for `errorCodeOf`, `permission` for the
 * attribution's key, `refused` for `isConnectorRefusal` — and {@link attributeFailure} takes the
 * `origin` as the answer says, so a dispatch that answered settles exactly as one that threw. A
 * throttle's wait (`retryAfterSeconds`) is held as `retryAfter`, where the email relay reads a
 * sender's (#2102), so a send that answered is retried no sooner than one that threw.
 *
 * An answer that carries none of them (a connector written before they existed) rebuilds as a bare
 * message, which is what the platform made of it before.
 */
export class ConnectorCallFailed extends Error {
  readonly status?: number;
  readonly code?: ErrorCode;
  readonly origin?: PlatformRequestFailureOrigin;
  readonly permission?: string;
  readonly refused?: true;
  /** Seconds the refuser asked to be left alone, as a sender's throw carries it. */
  readonly retryAfter?: number;
  constructor(answer: ConnectorCallFailure) {
    super(answer.error);
    this.name = 'ConnectorCallFailed';
    if (answer.status !== undefined) this.status = answer.status;
    if (answer.code !== undefined) this.code = answer.code;
    if (answer.origin !== undefined) this.origin = answer.origin;
    if (answer.permission !== undefined) this.permission = answer.permission;
    if (answer.refused) this.refused = true;
    if (answer.retryAfterSeconds !== undefined) this.retryAfter = answer.retryAfterSeconds;
  }
}

/** The origin a {@link ConnectorCallFailed} carries, read by shape like the drain's other reads. */
function carriedOrigin(error: unknown): PlatformRequestFailureOrigin | undefined {
  if ((error as { name?: unknown } | null)?.name !== 'ConnectorCallFailed') return undefined;
  const parsed = platformRequestFailureOrigin.safeParse((error as { origin?: unknown }).origin);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Attribute one failed dispatch.
 *
 * 0. **A connector call's answer that says who refused is taken at its word** (#3377). The
 *    connector classified its own throw by the rules below before the answer crossed the
 *    contract, so this is the same verdict, not a second opinion; reading the rebuilt error by
 *    rules 1–4 instead would call a platform refusal that carried no code the provider's.
 *
 * 1. **A `ControlPlaneError` is always ours.** It is constructed in exactly one place — when a
 *    call WE made to the vertical's `/internal` surface came back non-2xx — so whatever status
 *    it carries is the vertical's answer to the platform, never the provider's to us. This is
 *    the rule that fixes the reported bug, and it needs nothing from the vertical: a 403 raised
 *    by a deployment that predates this change is still attributed correctly.
 * 2. **A taxonomy code is ours.** A `SubstratError` thrown in-process by the connector or the
 *    host it runs in — read by shape, so a duplicate package copy or a serialising hop does
 *    not change the answer.
 * 3. **A bare HTTP status is the provider's.** What is left after the two rules above is an
 *    error a connector raised from a real response: `ScriveApiError` and every future
 *    connector's equivalent, recognised structurally rather than by class.
 * 4. **Anything else is `unknown`** — a socket that never opened, a bug, a thrown string. Not
 *    `provider`: "we could not tell" must never be printed as somebody's words.
 */
export function attributeFailure(error: unknown): PlatformRequestFailure {
  const message = error instanceof Error ? error.message : String(error);
  const code: ErrorCode | null = errorCodeOf(error) ?? null;

  const carried = carriedOrigin(error);
  if (carried !== undefined) {
    return carried === 'platform' ? { origin: 'platform', code, permission: permissionOf(error, message) } : { origin: carried, code: null, permission: null };
  }
  if (error instanceof ControlPlaneError || (error as { name?: unknown } | null)?.name === 'ControlPlaneError') {
    return { origin: 'platform', code, permission: permissionOf(error, message) };
  }
  if (code !== null) {
    return { origin: 'platform', code, permission: permissionOf(error, message) };
  }
  if (providerErrorStatus(error) !== undefined) {
    return { origin: 'provider', code: null, permission: null };
  }
  return { origin: 'unknown', code: null, permission: null };
}

/**
 * The sentence journaled beside a terminal failure, in the voice of whoever actually refused.
 *
 * This string is what an operator reads first, and the one it replaces was actively
 * misleading — it named the provider for a refusal the provider never made. Each branch now
 * says who refused and what that implies for a retry, and only the `provider` branch quotes
 * the failure as their answer.
 */
export function terminalFailureNote(failure: PlatformRequestFailure, provider: string): string {
  switch (failure.origin) {
    case 'platform':
      return (
        `refused by this platform before anything was sent — ${provider} never saw this request, ` +
        `so its credential is not implicated; the same call would be refused again, so this ` +
        `delivery was not retried`
      );
    case 'provider':
      return `a client error ${provider} will refuse identically on retry, so this delivery was not retried`;
    case 'unknown':
      return `refused with a status but no attributable origin, so this delivery was not retried`;
  }
}
