import { z } from 'zod';
import { connectionProvider } from './connections.js';

/**
 * A provider consent round, asked for by WRITING (K-58 step 6, #3374 decision (b)).
 *
 * A vertical used to start an in-session round by calling up: `requestConnectUrl` POSTed
 * `/internal/connections/connect-url` with the shared platform credential and redirected its user
 * to the URL that came back. The up-call goes. The vertical's operation writes this intent instead,
 * in its own transaction, and its harness redirects the browser to a page the PLATFORM owns,
 * naming the intent. That page reads the intent out of the scope that wrote it, mints the signed
 * state itself, spends the intent, and sends the browser on to the consent origin. The vertical
 * holds no credential for any of it, and never sees the state, the consent code or the token.
 *
 * The payload is the relay's body without the caller's identity. Who asked is the kernel's stamp
 * on the row (`requestedBy`), and which scope asked is the scope the page read it from, so neither
 * is something the payload can say.
 */
export const CONNECT_PROVIDER_KIND = 'connect-provider';

/** How long a request stays redeemable when it asks for nothing else: 15 minutes, the ceiling. */
export const CONNECT_REQUEST_DEFAULT_TTL_SECONDS = 900;

export const connectProviderRequest = z
  .object({
    /** Provider slug (`fortnox`). One with no platform-hosted consent round is refused at the page. */
    provider: connectionProvider,
    /**
     * Where the browser returns when the round settles, refused or not. Must be `https:` on a
     * hostname bound to the scope that wrote the request; the page checks it against the hostname
     * map before it sends anyone there, so the platform's origin is never an open redirect.
     */
    returnUrl: z.string().url().optional(),
    /** The vertical's own name for what is being connected, echoed on the return. Opaque to the platform. */
    subjectRef: z.string().min(1).max(256).optional(),
    /**
     * Seconds the request stays redeemable, counted from the operation that wrote it. Clamped to
     * 15 minutes: the person who pressed Connect is the person about to be redirected.
     */
    ttlSeconds: z.number().int().positive().max(CONNECT_REQUEST_DEFAULT_TTL_SECONDS).optional(),
    /**
     * Whose connection the round ends in (#3410): `tenant` (the default) or this scope's own. A
     * scope's own round needs no further proof of the caller: the request was read out of the
     * scope's own journal, which is a stronger proof than the egress hop gives the relay.
     */
    owner: z.enum(['tenant', 'scope']).optional(),
  })
  .strict();
export type ConnectProviderRequest = z.infer<typeof connectProviderRequest>;

/**
 * The platform page's path, under the control plane's public origin (the `CONTROL_PLANE_URL` a
 * pushed vertical is given). The ids are path segments rather than a query, so nothing a vertical
 * appends can be read as one of them.
 */
export const CONNECT_REQUEST_PATH_PREFIX = '/connect-request';

/**
 * Where a vertical's harness sends the browser once its operation wrote the request: the
 * platform's page for that request. A pure string: no call, and no credential.
 *
 * ```ts
 * const { requestId } = await scope.invoke('crm/connect-client-books', { clientId });
 * return Response.redirect(connectRequestUrl(env.CONTROL_PLANE_URL, { tenantId, scopeId, requestId }), 303);
 * ```
 */
export function connectRequestUrl(
  controlPlaneUrl: string,
  ids: { tenantId: string; scopeId: string; requestId: string },
): string {
  const base = controlPlaneUrl.replace(/\/+$/, '');
  const seg = (s: string) => encodeURIComponent(s);
  return `${base}${CONNECT_REQUEST_PATH_PREFIX}/${seg(ids.tenantId)}/${seg(ids.scopeId)}/${seg(ids.requestId)}`;
}

/**
 * Why the page did not start a round, as the `?error=` slug it returns to the vertical with (when
 * the request named a return URL that checks out), or the page it renders (when it did not).
 *
 * - `connect_unknown`: no pending request by that id in that scope. One answer for a request that
 *   never existed, one already redeemed, one in another scope, and a malformed id, so the page is
 *   no oracle for which requests exist.
 * - `connect_expired`: the request outlived its `ttlSeconds`. Press Connect again.
 * - `connect_refused`: the request is not one the platform runs a round for: no such provider, a
 *   preview or a fork, a scope's own round its version does not declare, a requester who is not a
 *   person acting as themselves, a return URL this scope does not answer on.
 * - `connect_unavailable`: this deployment cannot run a round now (not configured, or the scope's
 *   deployment could not be reached). Nothing was spent; try again.
 * - `connect_interrupted`: the round was being started when the scope's deployment stopped
 *   answering, so the request may already be spent. Press Connect again for a new one.
 */
export const connectRequestRefusal = z.enum([
  'connect_unknown',
  'connect_expired',
  'connect_refused',
  'connect_unavailable',
  'connect_interrupted',
]);
export type ConnectRequestRefusal = z.infer<typeof connectRequestRefusal>;
