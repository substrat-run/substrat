import {
  CONNECT_LINK_SEND_KIND,
  EMAIL_DEAD_LETTERED,
  EMAIL_VALIDITY_MAX_MS,
  EMAIL_REFUSED,
  EMAIL_SENT,
  MAX_PENDING_PLATFORM_REQUESTS,
  PLATFORM_REQUEST_ENTITY_TYPE,
  SEND_EMAIL_KIND,
  sendEmailRequest,
  type EmailOutcomeType,
  type EntityRef,
  type PlatformRequest,
  type PlatformRequestFailure,
  type SendEmailRequest,
  type TenantId,
  type ScopeId,
} from '@substrat-run/contracts';
import { INERT_SCOPE_REASON } from '@substrat-run/kernel';
import { attributeFailure } from './failure-attribution.js';
import type { PlatformRequestHandler, PlatformRequestOutcome } from './platform-drain.js';
import { isTerminalDispatchFailure, providerErrorStatus } from './provider-error.js';

/**
 * The drain's handler for `send-email` (#2102): one mail a vertical requested inside an
 * operation, delivered after that operation committed.
 *
 * It routes as the synchronous relay does — no `from` sends as the platform, a `from` sends
 * through the tenant connection whose `MailSender` covers that address — and it retries what a
 * provider deferred: a `429`, a `5xx`, or a failure with no status at all. Any other 4xx is a
 * refusal and is final. Each outcome that ends the request is written into the scope as an
 * event, with the provider's message id when it gives one.
 *
 * **Retries wait.** The drain runs on every kick and every sweep, and a kick follows any
 * operation that requested something — so a throttled mailbox would otherwise be retried as
 * fast as the vertical writes. A failed attempt records the earliest time to try again in the
 * intent's `result` (`Retry-After` when the provider gave one, else a doubling backoff), and a
 * pass before then defers it without trying, which counts no attempt. Within one pass, a
 * sender that answered `429` is not tried again: the rest of its mail defers to the next pass.
 *
 * **A spent daily quota is waited out (#4374).** The platform's sender has one quota a day for the
 * whole account, so an app's mail can be refused because of another app's. Ten attempts end within
 * about three hours and the quota is back within a day, so such a mail waits without counting
 * attempts, one call per pass, for `EMAIL_QUOTA_WAIT_MS`. Two kinds do not wait and keep the ten attempts:
 *
 * - mail past the scope's first `EMAIL_QUOTA_WAIT_ROOM`. A waiting mail holds one of the places the
 *   scope has for pending intents of every kind, and the app's other requests need those;
 * - mail marked `clearOnSettle`, which carries a link or a code, unless it says how long that works (`expiresAt`,
 *   #5488): then it waits as any mail does, for as long as it is valid. Whatever its kind, a mail with an `expiresAt`
 *   that has passed is not sent: it is refused, so a link or code is never sent late.
 *
 * **At least once.** Two drains can hold the same pending row, so the control plane runs this handler
 * under a claim (`oncePerIntent`), which also remembers a send whose settle was lost. What is left is a
 * drain that dies between the provider's answer and that note: the next one sends again. Mail has no
 * idempotency key a provider honours, so this is the honest guarantee; the alternative — settle before
 * sending — loses mail instead.
 */

/** Attempts before a send that keeps failing transiently dead-letters. Well under the drain's ceiling. */
export const MAX_EMAIL_SEND_ATTEMPTS = 10;
/** The first retry's wait when the provider named none; doubled per attempt. */
export const EMAIL_RETRY_BASE_MS = 30_000;
/** The longest wait between attempts the backoff alone will choose. */
export const EMAIL_RETRY_MAX_MS = 30 * 60_000;

/** How long a mail waits for the platform's daily quota, from its request: two quota days, so one more refused day is survived. */
export const EMAIL_QUOTA_WAIT_MS = EMAIL_VALIDITY_MAX_MS;
/**
 * How many of one scope's mails wait for it. A quarter of the cap, which is half of what makes a scope
 * crowded (`PLATFORM_REQUEST_HOLD_CEILING`), so waiting mail alone neither refuses nor hurries anything.
 */
export const EMAIL_QUOTA_WAIT_ROOM = MAX_PENDING_PLATFORM_REQUESTS / 4;

/** What a sender returns. `messageId` when the provider gives one. */
export interface EmailSent {
  messageId?: string;
}

export interface SendEmailDeps {
  /** Does this vertical hold the `emailSender` grant? Read per pass, so a revoke takes effect. */
  mayEmail(vertical: string): Promise<boolean>;
  /**
   * Send as the platform's own address, for the app `vertical` of `tenantId` (#4374: whose daily share
   * the mail counts against). A refusal throws an error carrying `status` (and `retryAfter` seconds for
   * a throttle), read structurally.
   */
  sendAsPlatform(mail: Omit<SendEmailRequest, 'from' | 'attachments' | 'about'>, vertical: string, tenantId?: TenantId): Promise<EmailSent>;
  /**
   * Send as a tenant address, through the connection that covers it. Same error contract; a
   * wrapper that rewords a provider's failure keeps the original as `cause`.
   */
  sendAsTenant(input: {
    tenantId: TenantId;
    scopeId: ScopeId;
    vertical: string;
    from: string;
    fromName?: string;
    to: string;
    subject: string;
    html: string;
    text: string;
    attachmentIds: string[];
  }): Promise<EmailSent>;
  /**
   * #3530 step 6: send as an address through a mail connection the drained scope OWNS, and never the
   * tenant's, for the scope of a named environment given connections of its own (`connections: 'own'`).
   * Same input and error contract as `sendAsTenant`. Absent, such a scope's mail is refused, never
   * handed to `sendAsTenant`, which sends through the tenant's connections, production's.
   */
  sendAsOwn?(input: Parameters<SendEmailDeps['sendAsTenant']>[0]): Promise<EmailSent>;
  now?(): Date;
  maxAttempts?: number;
}

/**
 * #3530 step 6: why an environment's mail with no `from` was not sent. An environment's effects go
 * through connections of its own, and the platform's sender is none of them.
 */
export const ENVIRONMENT_PLATFORM_MAIL_REFUSAL =
  "not sent: an environment sends mail only through a mail connection of its own, never as the platform — name a `from` that connection covers";

/** #3530 step 6: why an environment's mail was not sent where the control plane wires no own-connection sender. */
export const ENVIRONMENT_OWN_MAIL_UNWIRED =
  "not sent: this platform does not send an environment's mail through a connection of its own, and never through the tenant's";

/** What a failed attempt leaves in the intent's `result`, so the next pass knows when to try. */
interface RetryState {
  retryAt: string;
}

/** What the first refusal leaves on a mail that waits for the daily quota. */
interface QuotaWait {
  waitsFor: 'daily-quota';
}

/** One handler per drain pass: the throttles it learns last only as long as the pass. */
export function sendEmailHandler(deps: SendEmailDeps): PlatformRequestHandler {
  const throttledUntil = new Map<string, number>();
  // Learned for this pass alone, as a throttle is: the next pass asks the quota again.
  let quotaSpent = false;
  let waitingForQuota = 0;
  const now = () => deps.now?.() ?? new Date();
  const maxAttempts = deps.maxAttempts ?? MAX_EMAIL_SEND_ATTEMPTS;

  return async (ctx, request) => {
    const attempts = request.attempts + 1;
    const parsed = sendEmailRequest.safeParse(request.payload);
    if (!parsed.success) {
      // Module code goes through `requestEmail`, which parses first; this is a row written some
      // other way. Final: the same bytes fail the same parse on every pass.
      return over(request, EMAIL_REFUSED, null, 'platform', attempts, {
        error: `not sent: the send-email payload is invalid (${parsed.error.issues[0]?.message ?? 'unknown'})`,
        failure: { origin: 'platform', code: 'validation_failed', permission: null },
      });
    }
    const mail = parsed.data;
    const about = mail.about ?? null;
    const sender = mail.from === undefined ? 'platform' : 'tenant';
    // #3530 step 6: an install (and a caller that does not say) sends as it always did. The scope of a
    // named environment given connections of its own sends through those alone: never as the platform,
    // never through the tenant's. A scope reaching none is refused too, should a caller hand it one.
    const reach = ctx.connections ?? 'all';
    if (reach !== 'all') {
      const refusal =
        reach === 'none' ? INERT_SCOPE_REASON : mail.from === undefined ? ENVIRONMENT_PLATFORM_MAIL_REFUSAL : deps.sendAsOwn ? null : ENVIRONMENT_OWN_MAIL_UNWIRED;
      if (refusal !== null) {
        return over(request, EMAIL_REFUSED, about, sender, attempts, {
          error: refusal,
          failure: { origin: 'platform', code: 'precondition_failed', permission: null },
        });
      }
    }
    const sendAsAddress = reach === 'own' ? deps.sendAsOwn! : deps.sendAsTenant;

    // #5488: a mail that says how long it is valid is given up once that has passed, whatever kept it waiting. Asked
    // when the row is picked up and again right before the send, since the checks between them are awaited.
    const lapsed = () =>
      mail.expiresAt === undefined || now().getTime() < Date.parse(mail.expiresAt)
        ? null
        : over(request, EMAIL_REFUSED, about, sender, attempts, {
            error: `not sent: it was only valid until ${mail.expiresAt}, which has passed`,
            failure: { origin: 'platform', code: 'precondition_failed', permission: null },
          });
    const expiredAtPickup = lapsed();
    if (expiredAtPickup) return expiredAtPickup;
    const waitUntil = retryAtOf(request);
    if (waitUntil !== null && waitUntil > now().getTime()) return { status: 'deferred' };
    const key = mail.from === undefined ? 'platform' : `tenant:${mail.from.toLowerCase()}`;
    if ((throttledUntil.get(key) ?? 0) > now().getTime()) return { status: 'deferred' };
    const quotaWaited = now().getTime() - Date.parse(request.requestedAt) >= EMAIL_QUOTA_WAIT_MS;
    const waitsForQuota = () =>
      mail.from === undefined && (mail.clearOnSettle !== true || mail.expiresAt !== undefined) && !quotaWaited && waitingForQuota < EMAIL_QUOTA_WAIT_ROOM && ++waitingForQuota > 0;
    if (quotaSpent && waitsForQuota()) return { status: 'deferred' };

    if (!(await deps.mayEmail(ctx.vertical))) {
      return over(request, EMAIL_REFUSED, about, sender, attempts, {
        error:
          `not sent: app '${ctx.vertical}' does not hold the email-sender capability — ` +
          'enable it in the owning team’s dashboard under Settings → Permissions',
        failure: { origin: 'platform', code: 'permission_denied', permission: null },
      });
    }

    const expiredAtSend = lapsed();
    if (expiredAtSend) return expiredAtSend;

    let sent: EmailSent;
    try {
      sent =
        mail.from === undefined
          ? await deps.sendAsPlatform(
              {
                to: mail.to,
                subject: mail.subject,
                html: mail.html,
                text: mail.text,
                ...(mail.fromName ? { fromName: mail.fromName } : {}),
              },
              ctx.vertical,
              ctx.tenantId,
            )
          : await sendAsAddress({
              tenantId: ctx.tenantId,
              scopeId: ctx.scopeId,
              vertical: ctx.vertical,
              from: mail.from,
              ...(mail.fromName ? { fromName: mail.fromName } : {}),
              to: mail.to,
              subject: mail.subject,
              html: mail.html,
              text: mail.text,
              attachmentIds: (mail.attachments ?? []).map((a) => a.attachmentId),
            });
    } catch (e) {
      const status = sendFailureStatus(e);
      const failure = attributeFailure(innermost(e));
      const error = withoutMailText(e instanceof Error ? e.message : String(e), mail);
      if (status !== undefined && isTerminalDispatchFailure({ status })) {
        return over(request, EMAIL_REFUSED, about, sender, attempts, { error, failure, status });
      }
      if (mail.from === undefined && isDailyQuotaSpent(e)) {
        quotaSpent = true;
        if (waitsForQuota()) {
          // Said once on the row, which is the one attempt this counts; then it only waits.
          if ((request.result as Partial<QuotaWait> | null | undefined)?.waitsFor === 'daily-quota') return { status: 'deferred' };
          const wait: QuotaWait = { waitsFor: 'daily-quota' };
          return { status: 'pending', result: wait, error: `waiting for the platform's daily mail quota — last error: ${error}`, failure };
        }
        if (quotaWaited) {
          return over(request, EMAIL_DEAD_LETTERED, about, sender, attempts, {
            error: `not sent: the platform's daily mail quota was still spent ${EMAIL_QUOTA_WAIT_MS / 3_600_000} hours after it was asked for — last error: ${error}`,
            failure,
            status,
          });
        }
      }
      if (attempts >= maxAttempts) {
        return over(request, EMAIL_DEAD_LETTERED, about, sender, attempts, {
          error: `gave up after ${attempts} attempts — last error: ${error}`,
          failure,
          status,
        });
      }
      const retryAfterMs = retryAfterSecondsOf(e) * 1000;
      if (status === 429) throttledUntil.set(key, now().getTime() + Math.max(retryAfterMs, 1));
      const backoff = Math.min(EMAIL_RETRY_BASE_MS * 2 ** (attempts - 1), EMAIL_RETRY_MAX_MS);
      const retry: RetryState = { retryAt: new Date(now().getTime() + Math.max(retryAfterMs, backoff)).toISOString() };
      return { status: 'pending', result: retry, error, failure };
    }

    return {
      status: 'done',
      // #3473: which driver settled it while the app runs broker-live, from the drain's own context
      // (`drainOneScope`), never the payload. A pending retry records none: only a sent mail does.
      result: {
        sent: true,
        sender,
        // #3530 step 6: sent through the environment's own connection. Absent for every other send.
        ...(reach === 'own' ? { own: true } : {}),
        messageId: sent.messageId ?? null,
        ...(ctx.deliveryPath === undefined ? {} : { deliveryPath: ctx.deliveryPath }),
      },
      event: {
        type: EMAIL_SENT,
        entity: entityOf(request, about),
        payload: {
          request: request.id,
          about,
          sender,
          messageId: sent.messageId ?? null,
          attempts,
          code: null,
          status: null,
        },
      },
    };
  };
}

/**
 * A sender's refusal without what it quotes of the mail. The error stays on the row and in the
 * failure record, both read by people, and a provider may name the link it refused. A word goes when
 * the mail also holds it and it could be a code or a token: it has a digit, or is long. The addresses
 * stay here; the drain takes the recipient's out of every mail kind's error (`withoutRecipient`).
 */
export function withoutMailText(error: string, mail: Pick<SendEmailRequest, 'to' | 'from' | 'subject' | 'html' | 'text'>): string {
  const words = (s: string) => s.match(/[A-Za-z0-9_-]{4,}/g) ?? [];
  const shown = new Set(words(`${mail.to} ${mail.from ?? ''}`));
  const said = new Set(words(`${mail.subject} ${mail.text} ${mail.html}`));
  return error.replace(/[A-Za-z0-9_-]{4,}/g, (w) => (said.has(w) && !shown.has(w) && (/\d/.test(w) || w.length >= 16) ? '[redacted]' : w));
}

/** Anything shaped like a mail address, plain or as a URL carries it. Bounded, since a sender's answer is any length. */
const ADDRESS = /[\p{L}\p{N}._+%~!#$'*^{|}-]{1,64}(?:@|%40)(?:[\p{L}\p{N}-]{1,63}\.){1,8}\p{L}[\p{L}\p{N}-]{1,62}/giu;

/**
 * A mail intent's error without the recipient, in any case and also as a URL carries it, and without any
 * other address but the sending one, which is the app's own. The part before the @ goes on its own only where
 * it stands for the address: in quotes or brackets, or after the word that says so. The row keeps the address
 * for a while beside the error; nothing else that reads the error has a use for it. Every other kind's error
 * is left as it is.
 *
 * It never throws: a payload written past `requestEmail` can hold any string as its address, and the drain runs
 * this on a request whose handler already answered, so a throw would leave that request, and every one behind
 * it, pending. Where the address cannot be looked for, the error is withheld whole (`MAIL_ERROR_WITHHELD`).
 */
export function withoutRecipient(kind: string, payload: unknown, error: string): string {
  if (kind !== SEND_EMAIL_KIND && kind !== CONNECT_LINK_SEND_KIND) return error;
  try {
    return withoutAddresses(payload, error);
  } catch {
    return MAIL_ERROR_WITHHELD;
  }
}

/** A mail's error where the recipient could not be taken out of it. */
export const MAIL_ERROR_WITHHELD = 'the reason is withheld: it may name the recipient, whose address is not one that can be looked for';

/** Longer than any address that can be sent to. A pattern is never built from a longer one. */
const MAX_ADDRESS_LENGTH = 320;

function withoutAddresses(payload: unknown, error: string): string {
  const { to, from } = typeof payload === 'object' && payload !== null ? (payload as { to?: unknown; from?: unknown }) : {};
  const formsOf = (s: string) => [...new Set([s, encodeURIComponent(s)])].map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  let said = error;
  if (typeof to === 'string' && to.length > MAX_ADDRESS_LENGTH) return MAIL_ERROR_WITHHELD;
  if (typeof to === 'string' && to.includes('@')) {
    const local = formsOf(to.slice(0, to.lastIndexOf('@')));
    said = said
      .replace(new RegExp(formsOf(to), 'gi'), '[recipient]')
      .replace(new RegExp(`(["'\`<(\\[])(?:${local})(?=["'\`>)\\]])`, 'gi'), '$1[recipient]')
      .replace(new RegExp(`\\b(mailbox|user|recipient|account)(:?\\s+)(?:${local})(?![\\w@%+-]|\\.\\w)`, 'gi'), '$1$2[recipient]');
  }
  const own = typeof from === 'string' ? from.toLowerCase() : null;
  return said.replace(ADDRESS, (a) => (own !== null && a.toLowerCase().replace('%40', '@') === own ? a : '[address]'));
}

/** A terminal outcome and the event that says so. */
function over(
  request: PlatformRequest,
  type: Exclude<EmailOutcomeType, typeof EMAIL_SENT>,
  about: EntityRef | null,
  sender: 'platform' | 'tenant',
  attempts: number,
  why: { error: string; failure: PlatformRequestFailure; status?: number | undefined },
): PlatformRequestOutcome {
  return {
    status: 'failed',
    error: why.error,
    failure: why.failure,
    event: {
      type,
      entity: entityOf(request, about),
      payload: {
        request: request.id,
        about,
        sender,
        messageId: null,
        attempts,
        code: why.failure.code,
        status: why.status ?? null,
      },
    },
  };
}

const entityOf = (request: PlatformRequest, about: EntityRef | null): EntityRef =>
  about ?? { entityType: PLATFORM_REQUEST_ENTITY_TYPE, entityId: request.id };

function retryAtOf(request: PlatformRequest): number | null {
  const at = (request.result as Partial<RetryState> | null | undefined)?.retryAt;
  if (typeof at !== 'string') return null;
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Whether the platform's mail service refused a send because the account's quota for the day is spent.
 * It says so by code and text, with no HTTP status, so nothing else here tells it from a network error.
 */
function isDailyQuotaSpent(e: unknown): boolean {
  const { code, message } = (innermost(e) ?? {}) as { code?: unknown; message?: unknown };
  return code === 'E_DAILY_LIMIT_EXCEEDED' || (typeof message === 'string' && /daily sending quota exceeded/i.test(message));
}

/** The error a wrapper kept as `cause`, followed to the bottom: the provider's own, if any. */
function innermost(e: unknown): unknown {
  let current = e;
  for (let depth = 0; depth < 5; depth++) {
    const cause = (current as { cause?: unknown } | null)?.cause;
    if (cause === undefined || cause === null) return current;
    current = cause;
  }
  return current;
}

/**
 * The status that decides a retry: the provider's, when a wrapper kept it as `cause`, else the
 * wrapper's own. A tenant send that failed in the provider surfaces as a 502 around the
 * provider's answer — the 502 says "the provider failed", the cause says whether it will again.
 */
export function sendFailureStatus(e: unknown): number | undefined {
  return providerErrorStatus(innermost(e)) ?? providerErrorStatus(e);
}

/** `retryAfter` (seconds) wherever along the cause chain a sender put it; 0 when nobody did. */
export function retryAfterSecondsOf(e: unknown): number {
  let current = e;
  for (let depth = 0; depth < 6 && current !== null && typeof current === 'object'; depth++) {
    const value = (current as { retryAfter?: unknown }).retryAfter;
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
    current = (current as { cause?: unknown }).cause;
  }
  return 0;
}
