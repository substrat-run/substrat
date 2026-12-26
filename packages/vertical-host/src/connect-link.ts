import { platformAddressOf } from './platform-address.js';
import { problemCodeOf, problemDetail, type ConnectLinkListRelayResult, type ErrorCode } from '@substrat-run/contracts';

/**
 * The scope's mailed connect links, read from a VERTICAL's worker (connections.md §3.5.4).
 *
 * A link is minted, mailed and revoked by writing, in an operation after its own check
 * (`requestConnectLink` and `requestConnectLinkRevoke` in `@substrat-run/kernel`), and named by the id
 * its `connect-link.sent` event carries. Keep that id on your own row: there is no "every link this
 * scope minted" read. This list answers what became of the links you name.
 *
 * Call it from the worker, on the request it is serving. It sends no credential: the platform accepts
 * the caller the dispatch proves (K-58, #3374 decision (d)(2)), and refuses a call from inside a
 * Durable Object, where nothing proves one. Which links a person may see is the operation's decision:
 * let it check and return the ids.
 */
export interface ConnectLinkListRequest {
  /** The control plane's origin, injected into the vertical as `CONTROL_PLANE_URL`. */
  controlPlaneUrl: string;
  /** This scope's tenant (ULID). */
  tenantId: string;
  /** This scope (ULID). A link of another scope is omitted, exactly as an unknown one. */
  scopeId: string;
  /** The links to read, 1 to 100 ids. */
  linkIds: readonly string[];
  provider?: string;
  /** Only the links that can still be opened. Omitted: every named link, newest first. */
  outstanding?: boolean;
  /** `fetch` seam for tests; defaults to the runtime's, bound (see `lint:bound-fetch`). */
  fetchImpl?: typeof fetch;
}

/** The platform refused, or could not be reached. Carries the status so a caller can map it. */
export class ConnectLinkRequestError extends Error {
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
    this.name = 'ConnectLinkRequestError';
  }
}

export async function listConnectLinks(request: ConnectLinkListRequest): Promise<ConnectLinkListRelayResult> {
  const { controlPlaneUrl, fetchImpl, tenantId, scopeId, linkIds, provider, outstanding } = request;
  const res = await (fetchImpl ?? globalThis.fetch.bind(globalThis))(
    `${platformAddressOf(controlPlaneUrl)}/internal/connections/connect-links/list`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId, scopeId, linkIds, ...(provider ? { provider } : {}), ...(outstanding ? { outstanding: true } : {}) }),
    },
  );
  const answer = (await res.json().catch(() => ({}))) as Partial<ConnectLinkListRelayResult>;
  if (!res.ok || !Array.isArray(answer.links)) {
    throw new ConnectLinkRequestError(
      `the platform refused to list connect links (${res.status}): ${problemDetail(answer) ?? 'unknown error'}`,
      res.status,
      problemCodeOf(answer),
    );
  }
  return answer as ConnectLinkListRelayResult;
}
