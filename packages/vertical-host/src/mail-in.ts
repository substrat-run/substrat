import { mailInRelayResult, problemCodeOf, problemDetail } from '@substrat-run/contracts';
import { platformAddressOf } from './platform-address.js';
import type { ErrorCode, MailInAddress, MailInRelayRequest } from '@substrat-run/contracts';

/**
 * This scope's inbound mail address, read from a VERTICAL's worker (#2611).
 *
 * A scope that declares a mail-in landing can have an address on the platform's receiving
 * subdomain: mail sent to it lands through the declared operation, attachment bytes included.
 * An operation asks for one, rotates it when it leaks and gives it up by writing
 * (`requestMailInAddressChange` in `@substrat-run/kernel`), and the outcome event says only whether
 * the scope holds one. This is how the worker reads the address itself, to show it.
 *
 * Call it from the worker, on the request it is serving. It sends no credential: the platform accepts
 * the caller the dispatch proves (K-58, #3374 decision (d)(2)), and refuses a call from inside a
 * Durable Object, where nothing proves one.
 */
export interface MailInAddressRequest extends Pick<MailInRelayRequest, 'tenantId' | 'scopeId'> {
  /** Reading is the only action. Stated or left out, the call is the same. */
  action?: 'get';
  /** The control plane's origin, injected into the vertical as `CONTROL_PLANE_URL`. */
  controlPlaneUrl: string;
  /** `fetch` seam for tests; defaults to the runtime's, bound (see `lint:bound-fetch`). */
  fetchImpl?: typeof fetch;
}

/** The platform refused, or could not be reached. Carries the status so a caller can map it. */
export class MailInAddressError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /**
     * The taxonomy code the platform's refusal declared (#113), or `undefined` for one that named
     * none: an `about:blank` refusal, a control plane older than the codes, a body that is not
     * JSON. Never `code`: `errorCodeOf` reads that, and this refusal is the platform's answer
     * relayed, not a throw that declared itself here, so a vertical's own `onError` keeps
     * answering it as it did.
     */
    readonly problemCode?: ErrorCode,
  ) {
    super(message);
    this.name = 'MailInAddressError';
  }
}

/** The scope's address, or `null` when it has none. */
export async function mailInAddress(request: MailInAddressRequest): Promise<MailInAddress | null> {
  const fetchImpl = request.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const res = await fetchImpl(`${platformAddressOf(request.controlPlaneUrl)}/internal/mail-in/address`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tenantId: request.tenantId, scopeId: request.scopeId, action: 'get' }),
  });
  const body: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new MailInAddressError(
      `the platform refused to read the mail-in address (${res.status}): ${problemDetail(body) ?? 'unknown error'}`,
      res.status,
      problemCodeOf(body),
    );
  }
  return mailInRelayResult.parse(body).address;
}
