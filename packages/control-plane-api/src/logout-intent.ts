import {
  BACKCHANNEL_LOGOUT_PATH,
  DELIVER_LOGOUT_WINDOW_MS,
  deliverLogoutRequest,
  type HostnameBinding,
  type PlatformActorId,
  type PlatformRequest,
  type PlatformRequestFailure,
} from '@substrat-run/contracts';
import { globalFetch, type ConnectorRequestInit, type FetchLike, type HostAdmin } from '@substrat-run/kernel';
import type { PlatformRequestHandler, PlatformRequestOutcome } from './platform-drain.js';
import { isTerminalDispatchFailure } from './provider-error.js';

/**
 * The drain's handler for `deliver-logout`: post an issuer's signed logout token to one app.
 *
 * The app is named by scope and has to belong to the tenant the intent was read from; its address is
 * an active hostname from the directory. The token is judged by the app, never here.
 *
 * **What ends it.** A 2xx, or a 404 (an app not rebuilt since it could take one), is done. A redirect
 * or any other 4xx is final. A 5xx, a throttle and no answer are retried with a doubling wait, until
 * `DELIVER_LOGOUT_WINDOW_MS` after the request. Repeating a delivery is harmless: the app ends only
 * sessions made up to the token's `iat`. So nothing claims the intent first, as a mail is claimed.
 *
 * **Other requests do not wait for a dead app.** The drain runs these after everything else it listed
 * (`platform-drain.ts`). One attempt ends at `timeoutMs`, an app that is down is left alone for the
 * rest of the pass (a final refusal is about that one token, so the app's next logout still goes), and past `passBudgetMs` the remaining ones wait for a later pass, which the drain's
 * report asks for soon (`more`): a person who was shut out is not left for the next scheduled one.
 *
 * **The token is never repeated.** No error text here quotes the request, the app's answer or a thrown
 * message, since an app can echo what it was sent, and that text reaches logs, the journal and the
 * failure ledger. The answer's body is not read.
 */

/** How long one app gets to answer. A cold one also reads its issuer's keys first. */
export const LOGOUT_DELIVERY_TIMEOUT_MS = 5_000;
/** After this much time spent on logouts in one pass, no further one is started. */
export const LOGOUT_PASS_BUDGET_MS = 10_000;
/** The first retry's wait; doubled per attempt. */
export const LOGOUT_RETRY_BASE_MS = 30_000;
export const LOGOUT_RETRY_MAX_MS = 60 * 60_000;

export interface DeliverLogoutDeps {
  admin: Pick<HostAdmin, 'getScopeRecord' | 'listHostnames'>;
  actor: PlatformActorId;
  fetch?: FetchLike;
  now?(): Date;
  timeoutMs?: number;
  passBudgetMs?: number;
}

/** One handler per drain pass: what it learns about an app lasts only as long as the pass. */
export function deliverLogoutHandler(deps: DeliverLogoutDeps): PlatformRequestHandler {
  const send = deps.fetch ?? globalFetch;
  const now = () => (deps.now?.() ?? new Date()).getTime();
  const failedThisPass = new Set<string>();
  let spentMs = 0;

  return async (ctx, request) => {
    const retryAt = retryAtOf(request);
    if (retryAt !== null && retryAt > now()) return { status: 'deferred' };
    const parsed = deliverLogoutRequest.safeParse(request.payload);
    if (!parsed.success) {
      const at = parsed.error.issues[0]?.path.join('.');
      return refused(`not delivered: the deliver-logout payload is invalid${at ? ` (${at})` : ''}`, 'validation_failed');
    }
    const { scopeId, logoutToken } = parsed.data;
    const ends = Date.parse(request.requestedAt) + DELIVER_LOGOUT_WINDOW_MS;
    if (failedThisPass.has(scopeId)) return { status: 'deferred' };
    if (spentMs >= (deps.passBudgetMs ?? LOGOUT_PASS_BUDGET_MS)) return { status: 'deferred', more: true };

    const target = await deps.admin.getScopeRecord(deps.actor, ctx.tenantId, scopeId);
    // One answer for a scope that is another tenant's and one that does not exist.
    if (!target || target.tenantId !== ctx.tenantId) {
      return refused('not delivered: the target is not an app of this tenant', 'not_found');
    }
    const hostname = addressOf(
      await deps.admin.listHostnames(deps.actor, { tenantId: ctx.tenantId, scopeId, status: 'active' }),
    );
    // Nobody can present a session to an app that answers nowhere.
    if (target.status !== 'active' || hostname === undefined) return { status: 'done', result: { delivered: false, reason: 'not-reachable' } };

    // A first attempt is always made; a retry never starts after the window the token has to cover.
    if (request.attempts > 0 && now() >= ends) return gaveUp(request.lastError);

    const started = now();
    let status: number | undefined;
    try {
      const init: ConnectorRequestInit & { redirect: 'manual' } = {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ logout_token: logoutToken }).toString(),
        redirect: 'manual',
        signal: AbortSignal.timeout(deps.timeoutMs ?? LOGOUT_DELIVERY_TIMEOUT_MS),
      };
      const res = await send(`https://${hostname}${BACKCHANNEL_LOGOUT_PATH}`, init);
      status = res.status;
      // Never read; let go, without waiting for an app that keeps it open.
      void (res as { body?: { cancel?(): Promise<void> } | null }).body?.cancel?.().catch(() => undefined);
    } catch {
      // No answer: a refused connection, a name that does not resolve, or the timeout.
    }
    spentMs += now() - started;

    if (status !== undefined && status >= 200 && status < 300) return { status: 'done', result: { delivered: true, status } };
    if (status === 404) return { status: 'done', result: { delivered: false, reason: 'not-supported', status } };
    const error = status === undefined ? `${hostname} did not answer` : `${hostname} answered ${status}`;
    const failure: PlatformRequestFailure = { origin: status === undefined ? 'unknown' : 'provider', code: null, permission: null };
    // Below 400 is a redirect (0 is how some runtimes show one): not followed, so the token goes only
    // to a name the directory holds.
    if (status !== undefined && (status < 400 || isTerminalDispatchFailure({ status }))) {
      return { status: 'failed', error: `not delivered: ${error}`, failure };
    }
    failedThisPass.add(scopeId);
    const next = now() + Math.min(LOGOUT_RETRY_BASE_MS * 2 ** request.attempts, LOGOUT_RETRY_MAX_MS);
    if (next >= ends) return { ...gaveUp(error), failure };
    return { status: 'pending', result: { retryAt: new Date(next).toISOString() }, error, failure };
  };
}

const refused = (error: string, code: PlatformRequestFailure['code']): PlatformRequestOutcome => ({
  status: 'failed',
  error,
  failure: { origin: 'platform', code, permission: null },
});

const gaveUp = (last: string | null): PlatformRequestOutcome => ({
  status: 'failed',
  error: `not delivered: gave up ${DELIVER_LOGOUT_WINDOW_MS / 3_600_000} hours after it was asked for; last: ${last ?? 'unknown'}`,
});

/**
 * One hostname is enough: an app keeps its ended sessions in one place whatever name it was reached on.
 * A platform name first (it has no custom-hostname id), because a custom domain can have been pointed
 * elsewhere since it was verified, and another server's 404 would read as done.
 */
function addressOf(bindings: readonly HostnameBinding[]): string | undefined {
  const rank = (b: HostnameBinding) => (b.customHostnameId === null ? 0 : 2) + (b.canonical ? 0 : 1);
  return [...bindings].sort((a, b) => rank(a) - rank(b) || (a.hostname < b.hostname ? -1 : 1))[0]?.hostname;
}

function retryAtOf(request: PlatformRequest): number | null {
  const at = (request.result as { retryAt?: unknown } | null | undefined)?.retryAt;
  const ms = typeof at === 'string' ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? ms : null;
}
