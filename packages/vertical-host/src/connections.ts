import { PLATFORM_SECRET_HEADER, problemCodeOf, problemDetail, connectionBindResult, connectionBindingsResult, connectionCheckoutResult, connectionRelayResult, connectionSyncResult, connectionUnbindResult } from '@substrat-run/contracts';
import type {
  ConnectionBindingsRequest,
  ConnectionBindingsResult,
  ConnectionBindRequest,
  ConnectionBindResult,
  ConnectionCheckoutResult,
  ConnectionRelayResult,
  ConnectionSyncRequest,
  ConnectionSyncResult,
  ConnectionUnbindRequest,
  ConnectionUnbindResult,
  ErrorCode,
  connectionCheckoutRequest,
  connectionRelayRequest,
  z,
} from '@substrat-run/contracts';

/**
 * A connection, from a VERTICAL's worker: store a credential (connections.md §3.5.2), and bind a
 * scope's own connection to that scope with its own options, or unbind it (#2732).
 *
 * The same split as {@link requestConnectUrl}: the operation decides, the harness effects. Module
 * code cannot `fetch`, and a credential must never rest in a scope row or an event, so the
 * operation checks the permission and returns what to send, and the worker sends it:
 *
 * ```ts
 * // module.ts — the authorizing act, and the only place a permission is checked
 * const connectSource: OperationHandler = async (ctx, raw) => {
 *   assertAllowed(await ctx.check(PERM.manageSource));
 *   return { principal: ctx.principal, folder: schema.parse(raw).folder };
 * };
 *
 * // worker.ts — the effect
 * const { principal, folder } = await scope.invoke<{ principal: string; folder: string }>('drive/connect-source', { folder: body.folder });
 * const access = { controlPlaneUrl: env.CONTROL_PLANE_URL, platformSecret: env.PLATFORM_SECRET, tenantId, scopeId };
 * const { connectionId } = await upsertConnection({ ...access, provider: 'acme-files', secret, owner: 'scope', createdBy: principal });
 * await bindConnection({ ...access, connectionId, options: { folder }, boundBy: principal });
 * ```
 *
 * Which vertical the connection belongs to is re-derived from the directory's record for
 * `(tenantId, scopeId)`. A bind goes through the `on-request` landing the scope's running version
 * declares for the provider, so the operation and the key it grants come from that declaration,
 * and the connector validates the options. Bind and unbind, and an `owner: 'scope'` upsert, need a
 * PROVEN caller: call them from the worker, on the request it is serving, never from inside a
 * Durable Object.
 *
 * @deprecated Goes with `upsertConnection`, `bindConnection`, `unbindConnection`, `listBindings`, `syncConnections` and `requestCheckout` in the next major of
 * `@substrat-run/vertical-host` (#3374).
 */
export interface ConnectionRelayAccess {
  /** The control plane's origin, injected into the vertical as `CONTROL_PLANE_URL`. */
  controlPlaneUrl: string;
  /** The `PLATFORM_SECRET` injected into this dispatch script. */
  platformSecret: string;
  /** `fetch` seam for tests; defaults to the runtime's, bound (see `lint:bound-fetch`). */
  fetchImpl?: typeof fetch;
}

/**
 * What a synchronous read takes (`listBindings`, `syncConnections`, `requestCheckout`): the same
 * access, with `platformSecret` optional. Made on the worker's own request path, a read needs none,
 * because the platform accepts the caller the dispatch proves instead (#3374, decision (d)(2)).
 * Every one of them needs a proven caller anyway, so leave it out.
 */
type ConnectionReadAccess = Omit<ConnectionRelayAccess, 'platformSecret'> & { platformSecret?: string };

/**
 * @deprecated Goes with `upsertConnection` in the next major of `@substrat-run/vertical-host`
 * (#3374).
 */
export type UpsertConnectionRequest = ConnectionRelayAccess & z.input<typeof connectionRelayRequest>;
/**
 * @deprecated Goes with `bindConnection` in the next major of `@substrat-run/vertical-host`
 * (#3374).
 */
export type BindConnectionRequest = ConnectionRelayAccess & ConnectionBindRequest;
/**
 * @deprecated Goes with `unbindConnection` in the next major of `@substrat-run/vertical-host`
 * (#3374).
 */
export type UnbindConnectionRequest = ConnectionRelayAccess & ConnectionUnbindRequest;
/**
 * @deprecated Goes with `listBindings` in the next major of `@substrat-run/vertical-host` (#3374).
 */
export type ListBindingsRequest = ConnectionReadAccess & ConnectionBindingsRequest;
/**
 * @deprecated Goes with `syncConnections` in the next major of `@substrat-run/vertical-host`
 * (#3374).
 */
export type SyncConnectionsRequest = ConnectionReadAccess & ConnectionSyncRequest;
/**
 * @deprecated Goes with `requestCheckout` in the next major of `@substrat-run/vertical-host`
 * (#3374).
 */
export type CheckoutRequest = ConnectionReadAccess & z.input<typeof connectionCheckoutRequest>;

/**
 * The relay refused, or answered something other than its result. Carries the status so a caller can map it.
 *
 * @deprecated Goes with `upsertConnection`, `bindConnection`, `unbindConnection`, `listBindings`, `syncConnections` and `requestCheckout` in the next major of
 * `@substrat-run/vertical-host` (#3374).
 */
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
  ) {
    super(message);
    this.name = 'ConnectionRequestError';
  }
}

async function relay<S extends z.ZodTypeAny>(
  { controlPlaneUrl, platformSecret, fetchImpl, ...body }: ConnectionReadAccess & object,
  path: string,
  result: S,
  what: string,
): Promise<z.infer<S>> {
  const res = await (fetchImpl ?? globalThis.fetch.bind(globalThis))(`${controlPlaneUrl.replace(/\/+$/, '')}${path}`, {
    method: 'POST',
    // Only when given one: a read on the worker's own request path is made on the proof alone (#3374).
    headers: { 'content-type': 'application/json', ...(platformSecret ? { [PLATFORM_SECRET_HEADER]: platformSecret } : {}) },
    body: JSON.stringify(body),
  });
  const answer: unknown = await res.json().catch(() => ({}));
  const parsed = result.safeParse(answer);
  if (!res.ok || !parsed.success) {
    throw new ConnectionRequestError(
      `the platform refused to ${what} (${res.status}): ${problemDetail(answer) ?? 'unknown error'}`,
      res.status,
      problemCodeOf(answer),
    );
  }
  return parsed.data;
}

/**
 * Create the connection, or rotate the live one's secret in place. The answer never echoes the secret.
 *
 * @deprecated An up-call with the platform credential, which K-58 retires (rollout step 6, #3374).
 * Ask by writing instead: `requestConnectCredential(ctx, { provider, fields })` from
 * `@substrat-run/kernel`, in the operation after its own check, then send the browser to
 * `connectCredentialUrl(env.CONTROL_PLANE_URL, { tenantId, scopeId, requestId })`. The person types
 * the key into the platform's own form, so the app never holds it, and the platform answers with
 * `connection.credential-stored` carrying the connection's id (#3374 decision (b), #3476). Removed in
 * the next major of `@substrat-run/vertical-host`.
 */
export function upsertConnection(request: UpsertConnectionRequest): Promise<ConnectionRelayResult> {
  return relay(request, '/internal/connections/upsert', connectionRelayResult, `store a ${request.provider} connection`);
}

/**
 * Bind the scope's own connection to that scope with these options; a rebind keeps options it does not name.
 *
 * @deprecated An up-call with the platform credential, which K-58 retires (rollout step 6, #3374).
 * Ask by writing instead: `requestConnectionBind(ctx, { connectionId, options })` from
 * `@substrat-run/kernel`, in the operation after its own check, and consume
 * `connection.binding-applied` (#3374, decision (d)(1)). Removed in the next major of
 * `@substrat-run/vertical-host`.
 */
export function bindConnection(request: BindConnectionRequest): Promise<ConnectionBindResult> {
  return relay(request, '/internal/connections/bind', connectionBindResult, `bind connection ${request.connectionId}`);
}

/**
 * Drop the binding and take its landing key back on this scope; what the scope landed stays. Idempotent.
 *
 * @deprecated An up-call with the platform credential, which K-58 retires (rollout step 6, #3374).
 * Ask by writing instead: `requestConnectionUnbind(ctx, { connectionId })` from
 * `@substrat-run/kernel`, in the operation after its own check (#3374, decision (d)(1)). Removed in
 * the next major of `@substrat-run/vertical-host`.
 */
export function unbindConnection(request: UnbindConnectionRequest): Promise<ConnectionUnbindResult> {
  return relay(request, '/internal/connections/unbind', connectionUnbindResult, `unbind connection ${request.connectionId}`);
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
 *
 * @deprecated An up-call with the platform credential, which K-58 retires (rollout step 6, #3374).
 * Nothing in this repository calls it, so no transport replaces it (#3374, decision (d)(3)), and it
 * is removed in the next major of `@substrat-run/vertical-host`.
 *
 * Leave `platformSecret` out: called on the worker's own request path, as it must be, the platform
 * accepts the caller the dispatch proves instead (#3374, decision (d)(2)). From inside a Durable
 * Object nothing proves the caller, and the platform refuses it whatever it presents.
 */
export function listBindings(request: ListBindingsRequest): Promise<ConnectionBindingsResult> {
  return relay(request, '/internal/connections/bindings', connectionBindingsResult, 'list connection bindings');
}

/**
 * Poll the scope's bindings of `provider` now (#2672), the tenant's connections bound to it as well
 * as its own, and answer what each poll did. A binding polled in the last minute refuses the call
 * with 429; nothing is queued. A provider whose bindings cannot be polled on request answers 501.
 *
 * @deprecated An up-call with the platform credential, which K-58 retires (rollout step 6, #3374).
 * Nothing in this repository calls it, so no transport replaces it (#3374, decision (d)(3)), and it
 * is removed in the next major of `@substrat-run/vertical-host`.
 *
 * Leave `platformSecret` out: called on the worker's own request path, as it must be, the platform
 * accepts the caller the dispatch proves instead (#3374, decision (d)(2)). From inside a Durable
 * Object nothing proves the caller, and the platform refuses it whatever it presents.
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
 *
 * @deprecated An up-call with the platform credential, which K-58 retires (rollout step 6, #3374).
 * Nothing in this repository calls it, so no transport replaces it (#3374, decision (d)(3)), and it
 * is removed in the next major of `@substrat-run/vertical-host`.
 *
 * Leave `platformSecret` out: called on the worker's own request path, as it must be, the platform
 * accepts the caller the dispatch proves instead (#3374, decision (d)(2)). From inside a Durable
 * Object nothing proves the caller, and the platform refuses it whatever it presents.
 */
export function requestCheckout(request: CheckoutRequest): Promise<ConnectionCheckoutResult> {
  return relay(request, '/internal/connections/checkout', connectionCheckoutResult, `open a ${request.provider} checkout`);
}
