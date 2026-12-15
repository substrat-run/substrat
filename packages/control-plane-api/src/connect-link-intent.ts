import {
  CONNECT_LINK_SEND_KIND,
  CONNECT_LINK_SEND_REFUSED,
  CONNECT_LINK_SENT,
  PLATFORM_REQUEST_ENTITY_TYPE,
  codeForRefusalStatus,
  connectLinkId,
  connectLinkSendRequest,
  principalId,
  type ConnectLinkId,
  type ConnectLinkSendOutcomeEvent,
  type ConnectLinkSendRequest,
  type ConnectLinkView,
  type PlatformRequest,
  type PlatformRequestFailure,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import type { ConnectLinkMintInput } from './connect-links.js';
import type { EmailSent } from './email-intent.js';
import { retryAfterSecondsOf, sendFailureStatus } from './email-intent.js';
import { attributeFailure } from './failure-attribution.js';
import { deliveryPathOf, type PlatformRequestHandler, type PlatformRequestOutcome } from './platform-drain.js';
import { isTerminalDispatchFailure } from './provider-error.js';

/**
 * The drain's handler for `connect-link-send`: a mailed connect link a vertical asked for by writing
 * (K-58 step 6, #3374 decision (b)). It replaces the up-call `mintConnectLink` made to
 * `/internal/connections/connect-links` with the shared platform credential.
 *
 * The platform owns the whole link. It mints the row (the same core the relay runs), signs its state,
 * and mails the URL through the platform's own sender, appended to the vertical's words. The URL is a
 * bearer capability for up to thirty days, so it exists only in the mail: the row's `result`, the
 * outcome event and the retry state hold the link's id and expiry, never the URL.
 *
 * ## Trust model
 *
 * - **Which scope.** The one the drain read the row from. A preview or a fork never reaches this
 *   handler (the drain settles its intents inert), and the mint core refuses one again.
 * - **Who.** The kernel's stamp on the row, which the link records as `createdBy`. A mailed link is a
 *   person's act: a schedule, a consumer, or a person under impersonation (K-42) is refused.
 * - **Mail.** The platform sends on the vertical's behalf, so the vertical must hold the email-sender
 *   capability, as for `send-email`. The address is the platform's; `fromName` is the vertical's.
 * - **Off by default.** The control plane wires `enabled` from a setting. Off, a request is refused
 *   with `unavailable` and the event says so, and nothing is minted or mailed.
 *
 * ## Retries
 *
 * A refusal of the mint (a provider with no round, a return URL this scope does not answer on) is final.
 * A mail the provider refused for good is final too, and the link minted for it is revoked, so no link
 * nobody holds stays openable. A transient failure (the mint's 503, a mail's 429 or 5xx) waits, with
 * `Retry-After` when the sender gave one, else a doubling wait from 30 s capped at 30 minutes, and is
 * deferred between so a kick after every operation burns no attempt. The minted link's id rides in the
 * retry state, so a retry mails the SAME link, signed again, rather than minting another. At
 * {@link MAX_CONNECT_LINK_SEND_ATTEMPTS} the handler revokes the link and gives up with an event.
 *
 * **At least once.** A mail the sender accepted whose settle is then lost is mailed again on the next
 * pass, for the same link. Two mails can then carry it; the row still opens once.
 */

/** Attempts before a mail that keeps failing transiently is given up. Well under the drain's ceiling. */
export const MAX_CONNECT_LINK_SEND_ATTEMPTS = 10;
/** The first retry's wait when the sender named none; doubled per attempt. */
export const CONNECT_LINK_SEND_RETRY_BASE_MS = 30_000;
/** The longest wait between attempts the backoff alone will choose. */
export const CONNECT_LINK_SEND_RETRY_MAX_MS = 30 * 60_000;

/** Why a request was refused while the control plane does not run this kind. */
export const CONNECT_LINK_SEND_OFF =
  'not sent: this platform does not mint and mail connect links asked for by writing yet (CONNECT_LINK_SEND is off)';

type LinkKey = { tenantId: TenantId; scopeId: ScopeId; linkId: ConnectLinkId };

export interface ConnectLinkSendDeps {
  /** The control plane's setting. Off, every request is refused and nothing is minted or mailed. */
  enabled: boolean;
  /** `mintConnectLinkUrl`, for the drained scope and the requester. Refuses with a `status`. */
  mint(input: ConnectLinkMintInput): Promise<{ url: string; link: ConnectLinkView }>;
  /** `connectLinkUrlOf`: the URL of a link minted on an earlier attempt, or `null` if it cannot open now. */
  resign(key: LinkKey): Promise<{ url: string; link: ConnectLinkView } | null>;
  /** Revoke a link this handler minted and will not mail. Best effort. */
  revoke(key: LinkKey): Promise<unknown>;
  /** Does this vertical hold the email-sender capability? As `send-email` asks it. */
  mayEmail(vertical: string): Promise<boolean>;
  /** Send as the platform's own address, for the app `vertical`. A refusal throws with `status` (and `retryAfter`), as for `send-email`. */
  sendAsPlatform(mail: { to: string; subject: string; html: string; text: string; fromName?: string }, vertical: string, tenantId?: TenantId): Promise<EmailSent>;
  now?(): Date;
  maxAttempts?: number;
}

/** What a failed attempt leaves in the row's `result`: when to try again, and the link already minted. */
interface RetryState {
  retryAt: string;
  linkId?: string;
}

const entityOf = (request: PlatformRequest) => ({ entityType: PLATFORM_REQUEST_ENTITY_TYPE, entityId: request.id });

function retryStateOf(request: PlatformRequest): { retryAt: number | null; linkId: ConnectLinkId | null } {
  const state = (request.result ?? null) as Partial<RetryState> | null;
  const at = typeof state?.retryAt === 'string' ? Date.parse(state.retryAt) : NaN;
  const link = connectLinkId.safeParse(state?.linkId);
  return { retryAt: Number.isFinite(at) ? at : null, linkId: link.success ? link.data : null };
}

/** A refusal's status, read by shape: `ConnectUrlRelayError`, or a sender's error. */
function statusOf(e: unknown): number | undefined {
  const status = (e as { status?: unknown } | null)?.status;
  return typeof status === 'number' && Number.isInteger(status) ? status : undefined;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * The mail: the vertical's message as plain text, then the link and when it stops opening. The
 * message is escaped for the HTML part, so it cannot carry markup or a link of its own dressed as this one.
 */
export function connectLinkMail(
  payload: Pick<ConnectLinkSendRequest, 'subject' | 'message'>,
  url: string,
  expiresAt: string,
): { subject: string; html: string; text: string } {
  const until = new Date(expiresAt).toUTCString();
  const paragraphs = payload.message
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
  return {
    subject: payload.subject,
    html:
      `${paragraphs}\n<p><a href="${escapeHtml(url)}">Open the connection page</a></p>\n` +
      `<p>The link opens once, and stops working on ${escapeHtml(until)}.</p>`,
    text: `${payload.message}\n\n${url}\n\nThe link opens once, and stops working on ${until}.`,
  };
}

export function connectLinkSendHandler(deps: ConnectLinkSendDeps): PlatformRequestHandler {
  const now = () => deps.now?.() ?? new Date();
  const maxAttempts = deps.maxAttempts ?? MAX_CONNECT_LINK_SEND_ATTEMPTS;

  return async (ctx, request): Promise<PlatformRequestOutcome> => {
    const parsed = connectLinkSendRequest.safeParse(request.payload);
    if (!parsed.success) {
      // Only a row written past the kernel's helper gets here, and it names no provider an event could.
      return {
        status: 'failed',
        error: `the ${CONNECT_LINK_SEND_KIND} request does not parse`,
        failure: { origin: 'platform', code: 'validation_failed', permission: null },
      };
    }
    const payload = parsed.data;
    const attempts = request.attempts + 1;
    const key = (linkId: ConnectLinkId): LinkKey => ({ tenantId: ctx.tenantId, scopeId: ctx.scopeId, linkId });
    const refuse = (
      error: string,
      failure: PlatformRequestFailure,
      status: number | null,
      gaveUp = false,
    ): PlatformRequestOutcome => {
      const event: ConnectLinkSendOutcomeEvent = {
        type: CONNECT_LINK_SEND_REFUSED,
        entity: entityOf(request),
        payload: {
          request: request.id,
          attempts,
          provider: payload.provider,
          linkId: null,
          expiresAt: null,
          code: failure.code,
          status,
          gaveUp,
        },
      };
      return { status: 'failed', error, failure, event };
    };
    const platformRefusal = (status: number): PlatformRequestFailure => ({
      origin: 'platform',
      code: codeForRefusalStatus(status) ?? 'precondition_failed',
      permission: null,
    });
    // A link minted for a mail that will not go: withdrawn, so nothing nobody holds stays openable.
    const withdraw = async (linkId: ConnectLinkId | null) => {
      if (linkId) await deps.revoke(key(linkId)).catch(() => undefined);
    };

    const prior = retryStateOf(request);
    if (!deps.enabled) {
      await withdraw(prior.linkId);
      return refuse(CONNECT_LINK_SEND_OFF, platformRefusal(503), 503);
    }

    // A mailed link is a person's own act: the kernel's stamp names a principal, and nobody may be
    // acting as them (K-42). A schedule or a consumer mails no consent link.
    const person = principalId.safeParse(request.requestedBy);
    if (!person.success || request.impersonation !== null) {
      return refuse('a connect link is asked for by a person acting as themselves', platformRefusal(403), 403);
    }

    if (prior.retryAt !== null && now().getTime() < prior.retryAt) return { status: 'deferred' };

    if (!(await deps.mayEmail(ctx.vertical))) {
      await withdraw(prior.linkId);
      return refuse(
        `not sent: app '${ctx.vertical}' does not hold the email-sender capability — ` +
          'enable it in the owning team’s dashboard under Settings → Permissions',
        { origin: 'platform', code: 'permission_denied', permission: null },
        403,
      );
    }

    const pending = (error: string, failure: PlatformRequestFailure, linkId: ConnectLinkId | null, retryAfterMs = 0): PlatformRequestOutcome => {
      const backoff = Math.min(CONNECT_LINK_SEND_RETRY_BASE_MS * 2 ** (attempts - 1), CONNECT_LINK_SEND_RETRY_MAX_MS);
      const retry: RetryState = {
        retryAt: new Date(now().getTime() + Math.max(retryAfterMs, backoff)).toISOString(),
        ...(linkId ? { linkId } : {}),
      };
      return { status: 'pending', result: retry, error, failure };
    };
    const gaveUp = async (error: string, failure: PlatformRequestFailure, status: number | null, linkId: ConnectLinkId | null) => {
      await withdraw(linkId);
      return refuse(`gave up after ${attempts} attempts — last error: ${error}`, failure, status, true);
    };

    // The link: the one an earlier attempt minted, signed again, or a new one.
    let minted: { url: string; link: ConnectLinkView };
    try {
      if (prior.linkId) {
        const again = await deps.resign(key(prior.linkId));
        if (!again) {
          return refuse('the link was revoked, used or expired before its mail went', platformRefusal(409), 409);
        }
        minted = again;
      } else {
        minted = await deps.mint({
          tenantId: ctx.tenantId,
          scopeId: ctx.scopeId,
          provider: payload.provider,
          createdBy: person.data,
          ...(payload.returnUrl ? { returnUrl: payload.returnUrl } : {}),
          ...(payload.subjectRef ? { subjectRef: payload.subjectRef } : {}),
          ...(payload.ttlSeconds ? { ttlSeconds: payload.ttlSeconds } : {}),
        });
      }
    } catch (e) {
      const status = statusOf(e);
      const error = e instanceof Error ? e.message : String(e);
      // The mint's own refusal (a 4xx) is final; anything else (its 503, a directory that did not answer) waits.
      if (status !== undefined && status >= 400 && status < 500) return refuse(error, platformRefusal(status), status);
      const failure = status === undefined ? attributeFailure(e) : platformRefusal(status);
      if (attempts >= maxAttempts) return gaveUp(error, failure, status ?? null, prior.linkId);
      return pending(error, failure, prior.linkId);
    }

    const linkId = minted.link.id;
    const mail = connectLinkMail(payload, minted.url, minted.link.expiresAt);
    let sent: EmailSent;
    try {
      sent = await deps.sendAsPlatform({ to: payload.to, ...mail, ...(payload.fromName ? { fromName: payload.fromName } : {}) }, ctx.vertical, ctx.tenantId);
    } catch (e) {
      const status = sendFailureStatus(e);
      const failure = attributeFailure(e);
      // The sender's prose is kept off the row: it can quote the mail, and the mail holds the URL.
      const error = `the mail was not accepted${status === undefined ? '' : ` (${status})`}`;
      if (status !== undefined && isTerminalDispatchFailure({ status })) {
        await withdraw(linkId);
        return refuse(error, failure, status);
      }
      if (attempts >= maxAttempts) return gaveUp(error, failure, status ?? null, linkId);
      return pending(error, failure, linkId, retryAfterSecondsOf(e) * 1000);
    }

    return {
      status: 'done',
      // #3473: the drain's own trigger while the app runs broker-live, as the other writes record it.
      result: { linkId, expiresAt: minted.link.expiresAt, messageId: sent.messageId ?? null, ...deliveryPathOf(ctx) },
      event: {
        type: CONNECT_LINK_SENT,
        entity: entityOf(request),
        payload: {
          request: request.id,
          attempts,
          provider: payload.provider,
          linkId,
          expiresAt: minted.link.expiresAt,
          code: null,
          status: null,
          gaveUp: false,
        },
      },
    };
  };
}
