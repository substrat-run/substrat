import { SOURCE_READ_REASON, SOURCE_UPLOAD_REASON, problemCodeOf, problemDetail, SOURCE_ITEM_PRESIGN_PATH, SOURCE_ITEM_PROCESS_PATH, sourceItemPresignResult, sourceItemProcessResult, sourceUploadRelayPath, sourceUploadRelayResult, type SourceUploadRelayRequest, type SourceUploadRelayResult, type SourceUploadStep, connectionBindResult, connectionBindingsResult, connectionCheckoutResult, connectionSyncResult, ownConnectionSummary, z as zod } from '@substrat-run/contracts';
import { platformAddressOf } from './platform-address.js';
import type {
  ConnectionBindResult,
  ConnectionBindingsRequest,
  ConnectionEntityBindRequest,
  ConnectionBindingsResult,
  ConnectionCheckoutResult,
  ConnectionSyncRequest,
  ConnectionSyncResult,
  ErrorCode,
  OwnConnectionSummary,
  SourceItemPresignRequest,
  SourceItemPresignResult,
  SourceItemProcessRequest,
  SourceItemProcessResult,
  connectionCheckoutRequest,
  z,
} from '@substrat-run/contracts';

/**
 * What a VERTICAL's worker asks of the scope's connections while it serves a request: how its bindings
 * fare, a poll now, and a hosted checkout (connections.md §3.5.2).
 *
 * The operation decides and the worker asks, as everywhere: module code cannot `fetch`, so the
 * operation checks the permission first. Each call is the worker's own, on the request it is serving.
 * It sends no credential: the platform accepts the caller the dispatch proves (K-58, #3374 decision
 * (d)(2)), and refuses a call from inside a Durable Object, where nothing proves one. Which vertical
 * asks is re-derived from the directory's record for `(tenantId, scopeId)`.
 *
 * What changes a connection is asked for by writing instead, in the operation, and answered by an
 * event: `requestConnect`, `requestConnectCredential`, `requestConnectionBind` and
 * `requestConnectionUnbind` in `@substrat-run/kernel`.
 */
export interface ConnectionReadAccess {
  /** The control plane's origin, injected into the vertical as `CONTROL_PLANE_URL`. */
  controlPlaneUrl: string;
  /** `fetch` seam for tests; defaults to the runtime's, bound (see `lint:bound-fetch`). */
  fetchImpl?: typeof fetch;
}

export type ListBindingsRequest = ConnectionReadAccess & ConnectionBindingsRequest;
export type ListOwnConnectionsRequest = ConnectionReadAccess & Pick<ConnectionBindingsRequest, 'tenantId' | 'scopeId'>;
export type SyncConnectionsRequest = ConnectionReadAccess & ConnectionSyncRequest;
export type CheckoutRequest = ConnectionReadAccess & z.input<typeof connectionCheckoutRequest>;
export type EntityBindRequest = ConnectionReadAccess & ConnectionEntityBindRequest;

/** The platform refused, or answered something other than its result. Carries the status so a caller can map it. */
export class ConnectionRequestError extends Error {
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
    /**
     * The `source_*` reason the refusal named (#4315), such as `source_upload_expired`, or `undefined`.
     * Kept only when the contracts name it, so an unknown reason, or one carrying text, falls back to the code.
     */
    readonly problemReason?: string,
    /** The refusal's `Retry-After`, in seconds, or `undefined`. */
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'ConnectionRequestError';
  }
}

/** The reasons the platform names for reads and uploads. Fail closed: any other reason is dropped, and the code stands alone. */
const KNOWN_SOURCE_REASONS: ReadonlySet<string> = new Set([...Object.values(SOURCE_READ_REASON), ...Object.values(SOURCE_UPLOAD_REASON)]);
const sourceReasonOf = (answer: unknown): string | undefined => {
  const reason = (answer as { reason?: unknown } | null)?.reason;
  return typeof reason === 'string' && KNOWN_SOURCE_REASONS.has(reason) ? reason : undefined;
};
const retryAfterOf = (res: Response): number | undefined => {
  const seconds = Number(res.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 86_400) : undefined;
};

async function relay<S extends z.ZodTypeAny>(
  { controlPlaneUrl, fetchImpl, ...request }: ConnectionReadAccess & object,
  path: string,
  result: S,
  what: string,
): Promise<z.infer<S>> {
  // An access object built for an older release still carries the credential these calls used to take,
  // and a spread passes it without a compile error: it never goes in the body.
  const { platformSecret: _retired, ...body } = request as { platformSecret?: unknown };
  const base = platformAddressOf(controlPlaneUrl);
  const res = await (fetchImpl ?? globalThis.fetch.bind(globalThis))(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const answer: unknown = await res.json().catch(() => ({}));
  const parsed = result.safeParse(answer);
  if (!res.ok || !parsed.success) {
    throw new ConnectionRequestError(
      `the platform refused to ${what} (${res.status}): ${problemDetail(answer) ?? 'unknown error'}`,
      res.status,
      problemCodeOf(answer),
      sourceReasonOf(answer),
      retryAfterOf(res),
    );
  }
  return parsed.data;
}

/**
 * The scope's own connections bound to it, each with its last successful sweep (`lastSyncedAt`) and
 * its last failed one (`lastError`, in the platform's words). Sweep records are kept 14 days, so a
 * `null` there means none in that window; compare the two times to tell a past failure from a
 * current one.
 *
 * Pass `health: true` (#3241) for each binding's health as its connector keeps it — the records its
 * walk waits at (`stalled`), the ones it moved past (`skipped`, each with why), and whether it caught
 * up — and for the tenant's connections bound to the scope as well, each marked `owner: 'tenant'`.
 * A sweep that moved past a record it could not land still completes `ok`, so `health` is what
 * tells a stalled binding from a caught-up one.
 */
export function listBindings(request: ListBindingsRequest): Promise<ConnectionBindingsResult> {
  return relay(request, '/internal/connections/bindings', connectionBindingsResult, 'list connection bindings');
}

/** The bindings read, holding the scope's own connections as the answer it promised. */
const ownConnectionsAnswer = connectionBindingsResult.extend({ connections: zod.array(ownConnectionSummary) });

/**
 * The scope's own live connections, bound to it or not (#4828): each one's `connectionId`, `provider`,
 * `label`, `createdAt` and whether it is `bound`. An unbound one still holds its stored credential, so
 * this is how an app finds a credential an earlier disconnect left, to revoke it with
 * `requestConnectionRevoke`. Never the secret, the tenant's connections or another scope's.
 */
export async function listOwnConnections(request: ListOwnConnectionsRequest): Promise<{ connections: OwnConnectionSummary[] }> {
  const ask: ListBindingsRequest = { ...request, connections: true };
  const { connections } = await relay(ask, '/internal/connections/bindings', ownConnectionsAnswer, 'list own connections');
  return { connections };
}

/**
 * Poll the scope's bindings of `provider` now (#2672), the tenant's connections bound to it as well
 * as its own, and answer what each poll did. A binding polled in the last minute refuses the call
 * with 429; nothing is queued. A provider whose bindings cannot be polled on request answers 501.
 *
 * With `connectionId` (#4856), only that binding is polled, and only its own last minute refuses the
 * call. A connection that is not of `provider` and bound to the scope answers 404, whatever it is.
 */
export function syncConnections(request: SyncConnectionsRequest): Promise<ConnectionSyncResult> {
  return relay(request, '/internal/connections/sync', connectionSyncResult, `poll ${request.provider} bindings`);
}

/**
 * Open a hosted checkout for the scope (#3189), through the payment connection of `provider` bound
 * to it, and answer the page to send the buyer to. Call it from the worker, on the request it is
 * serving, after the vertical's operation has decided what to charge — the operation is the
 * authorizing act, as for every relay here:
 *
 * ```ts
 * const order = await scope.invoke<{ reference: string; lines: CheckoutLine[] }>('shop/checkout', { cartId });
 * const { url } = await requestCheckout({ ...access, provider: 'stripe', currency: 'SEK', ...order, successUrl, cancelUrl });
 * return c.redirect(url, 303);
 * ```
 *
 * The outcome is not in the answer: it lands later through the binding's operation as a
 * `paymentChange`, keyed by `reference`. Asking again for a reference while its checkout is open
 * answers the same page; a reference already paid is refused with 409, and so is a scope with no
 * payment connection bound. A preview or fork is refused with 403: it never charges anyone.
 */
export function requestCheckout(request: CheckoutRequest): Promise<ConnectionCheckoutResult> {
  return relay(request, '/internal/connections/checkout', connectionCheckoutResult, `open a ${request.provider} checkout`);
}

export type PresignSourceItemRequest = ConnectionReadAccess & SourceItemPresignRequest;

/**
 * #4315: a short-lived read link for one item at the customer's own storage, signed by its connector,
 * for the person whose operation minted `proof` (`ctx.sourceItems.mintRead`). Call it from the worker,
 * on the request it is serving, right after that operation; the platform redeems the proof in the
 * scope, which checks the minter's key again, asks the connector to sign, and judges the link before
 * answering it. The link reads that one item for at most five minutes and is never stored; send the
 * person to it (`mountSourceItemOpen` does), never fetch it from the worker.
 *
 * A refusal is a `ConnectionRequestError` whose problem names a `source_*` reason: the proof was spent,
 * expired or altered, the connection is gone, the item is gone or outside the binding's folder, the
 * storage did not answer, or its connector cannot sign links.
 */
export function presignSourceItem(request: PresignSourceItemRequest): Promise<SourceItemPresignResult> {
  return relay(request, SOURCE_ITEM_PRESIGN_PATH, sourceItemPresignResult, 'sign a read link');
}

export type ProcessSourceItemRequest = ConnectionReadAccess & SourceItemProcessRequest;

/**
 * #4315 §4.11: run one task the connection's connector declares (`process.tasks`), such as
 * `extract-text` or `thumbnail`, on one item at the customer's own storage, for the app's own rows.
 * `proof` is one an operation minted with `audience: 'process'`, by a person who holds the declared
 * key on the item's entity. The platform redeems it in the scope, asks the connector, judges the item
 * it read inside the binding's folder, and lands what it answered through the binding's operation,
 * as the connection. Answers how many rows landed. No link is issued, and nothing of the file is kept
 * by the platform.
 *
 * Refused as `presignSourceItem` is, and `rate_limited` over the install's hourly count of calls.
 */
export function processSourceItem(request: ProcessSourceItemRequest): Promise<SourceItemProcessResult> {
  return relay(request, SOURCE_ITEM_PROCESS_PATH, sourceItemProcessResult, 'process a file at its source');
}

export type UploadSourceItemRequest<S extends SourceUploadStep> = ConnectionReadAccess & SourceUploadRelayRequest<S>;

/**
 * #4315: one step of an upload straight to the customer's own storage (§5.1), for the person whose
 * operation minted `proof` (`ctx.sourceItems.mintUpload` for `start`, `continueUpload` for the rest).
 * Call it from the worker, on the request it is serving, right after that operation. The platform
 * redeems the proof in the scope, builds the key itself, asks the connector, and judges every link
 * before answering it:
 *
 * - `start` answers the session's plan (one `PUT`, or parts);
 * - `parts` answers one link per part asked for, with every header the browser must send;
 * - `status` answers what has arrived, so a dropped upload resumes with only the missing parts;
 * - `complete` checks what arrived against the plan, lands the file through the binding's operation,
 *   and answers its `itemId`;
 * - `abort` ends the session, and the provider's upload with it.
 *
 * A refusal is a `ConnectionRequestError` whose problem names a `source_*` reason. Off on the platform
 * until it is switched on.
 */
export function uploadSourceItem<S extends SourceUploadStep>(step: S, request: UploadSourceItemRequest<S>): Promise<SourceUploadRelayResult<S>> {
  return relay(request, sourceUploadRelayPath(step), sourceUploadRelayResult[step], `${step} an upload`) as Promise<SourceUploadRelayResult<S>>;
}

/**
 * Bind one of the scope's own connections with its landing key on ONE entity of the scope (#4857),
 * through `/internal/connections/bind-entity`: the folder a connector files into, say, rather than the
 * whole scope. A rebind on another entity, or a scope-wide bind, moves the key. The entity's existence
 * is not checked: the key is held on the reference as given.
 *
 * A control plane from before the route answers 404 with no problem code, and has granted nothing; that
 * is refused here in those words, never read as a bind. Its own refusals (an unknown connection, say)
 * carry a code and pass through as they are.
 */
export async function bindConnectionOnEntity(request: EntityBindRequest): Promise<ConnectionBindResult> {
  try {
    return await relay(request, '/internal/connections/bind-entity', connectionBindResult, 'bind the connection on one entity');
  } catch (err) {
    if (err instanceof ConnectionRequestError && err.status === 404 && err.problemCode === undefined) {
      throw new ConnectionRequestError(
        'this platform cannot bind a connection on one entity yet (it answered 404 for /internal/connections/bind-entity): ' +
          'nothing was granted, and no scope-wide bind was made; ask again once the platform is updated',
        404,
      );
    }
    throw err;
  }
}
