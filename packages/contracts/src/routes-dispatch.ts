/**
 * 25d, alternative A (`docs/architecture/scope-facets.md` §9): the dispatcher's core, the part that
 * hands a request to an app's routes facet and takes it back. Framework-free and importing nothing
 * but the wire headers, so the platform's own routes module (bundled into an upload, where every
 * byte counts) and vertical-host's Hono middleware run the same code.
 *
 * The routes facet gets the request without the platform's `x-substrat-*` headers (the router's
 * assertion carries the secret it is checked with) but the request id and the geography, and with
 * the routed node in {@link ROUTES_NODE_HEADER}. Any answer but an unmatched one is the route's,
 * without the platform's response headers but the two drain kicks.
 *
 * The body is not copied: it streams once, to the facet. An answer marked
 * {@link ROUTES_UNMATCHED_HEADER} hands it back unread as its own body, and the request goes on to
 * the platform's routes carrying it. A copy kept here would hold every byte a matched route reads
 * until the route answered, so an upload would sit in the script's isolate twice (#4740 review).
 */
import { EXPORTED_EVENTS_HEADER, PLATFORM_REQUEST_HEADER } from './wire-headers.js';

/** The routed (tenant, scope) the dispatcher read from the router's verified assertion, as JSON. */
export const ROUTES_NODE_HEADER = 'x-substrat-routes-node';

/**
 * On a routes facet's answer: no route of the app's matched, so the dispatcher hands the request on
 * to the platform's own routes, with the answer's body as the request's (the request's own, handed back
 * unread). An app that sets it on purpose only reaches those routes, which judge the request on their
 * own, and never the control plane's.
 */
export const ROUTES_UNMATCHED_HEADER = 'x-substrat-routes-unmatched';

/** The control plane's calls: the platform's own, never handed to an app's routes. */
export const ROUTES_PLATFORM_PATH_PREFIX = '/internal/';

/**
 * The platform's headers a route may still read. Every other `x-substrat-*` header is dropped on the
 * way in and again on the way back: the router's assertion carries the secret it is checked with.
 */
export const ROUTES_KEPT_PLATFORM_HEADERS: ReadonlySet<string> = new Set([
  'x-substrat-request-id',
  'x-substrat-geo-country',
  'x-substrat-geo-region',
  'x-substrat-geo-continent',
]);

/** The response headers of the platform's a routes facet may set: the drain kicks `stub(c)` flags. */
const KEPT_RESPONSE_HEADERS: ReadonlySet<string> = new Set([PLATFORM_REQUEST_HEADER, EXPORTED_EVENTS_HEADER]);

/** `headers` without the platform's own, but for the ones a route may read. */
export function withoutPlatformHeaders(headers: Headers): Headers {
  const kept = new Headers();
  headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (lower.startsWith('x-substrat-') && !ROUTES_KEPT_PLATFORM_HEADERS.has(lower)) return;
    kept.append(name, value);
  });
  return kept;
}

/** A routes facet's answer without the platform's response headers but the drain kicks. */
export function withoutPlatformResponseHeaders(response: Response): Response {
  const headers = new Headers();
  response.headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (lower.startsWith('x-substrat-') && !KEPT_RESPONSE_HEADERS.has(lower)) return;
    headers.append(name, value);
  });
  // A 101 keeps its socket: the live read's answer comes back through here too.
  const webSocket = (response as Response & { webSocket?: unknown }).webSocket;
  const init: ResponseInit & { webSocket?: unknown } = { status: response.status, statusText: response.statusText, headers };
  if (webSocket != null) init.webSocket = webSocket;
  return new Response(response.body, init as ResponseInit);
}

/** Whether a path is the control plane's, which no app's routes are ever handed. */
export function isPlatformPath(url: string): boolean {
  return new URL(url).pathname.startsWith(ROUTES_PLATFORM_PATH_PREFIX);
}

/** What the routes facet made of a request: its answer, or the request to hand on, body and all. */
export type RoutesFacetOutcome = { readonly answered: Response } | { readonly onward: Request };

/**
 * Hand `request` to the routes facet for `node`, and read what it answered. Call it only for a path
 * that is not the control plane's (`isPlatformPath`), and only with a node read from the router's
 * verified assertion.
 */
export async function dispatchToRoutesFacet(
  request: Request,
  node: { readonly tenantId: string; readonly scopeId: string },
  facet: (request: Request) => Promise<Response>,
): Promise<RoutesFacetOutcome> {
  const headers = withoutPlatformHeaders(request.headers);
  headers.set(ROUTES_NODE_HEADER, JSON.stringify({ tenantId: node.tenantId, scopeId: node.scopeId }));
  const hasBody = request.body !== null;
  const forwarded = new Request(request.url, {
    method: request.method,
    headers,
    body: request.body,
    ...(hasBody ? { duplex: 'half' } : {}),
    redirect: request.redirect,
  } as RequestInit);
  const answer = await facet(forwarded);
  if (answer.headers.get(ROUTES_UNMATCHED_HEADER) === null) return { answered: withoutPlatformResponseHeaders(answer) };
  if (!hasBody) {
    letGo(answer.body);
    return { onward: request };
  }
  // The body came back unread: the platform's routes read it from here. Its length is the facet's to
  // keep, so the request is sent on without one.
  const kept = new Headers(request.headers);
  kept.delete('content-length');
  return { onward: new Request(request.url, { method: request.method, headers: kept, body: answer.body, duplex: 'half' } as RequestInit) };
}

/** Cancel a body nobody will read, without waiting on it. A locked one is its reader's to finish. */
function letGo(body: ReadableStream | null): void {
  if (body === null || body.locked) return;
  body.cancel().catch(() => undefined);
}
