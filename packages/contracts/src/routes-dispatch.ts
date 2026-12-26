/**
 * 25d, alternative A (`docs/architecture/scope-facets.md` §9): the dispatcher's core, the part that
 * hands a request to an app's routes facet and takes it back. Framework-free and importing nothing
 * but the wire headers and the path forms, so the platform's own routes module (bundled into an upload, where every
 * byte counts) and vertical-host's Hono middleware run the same code.
 *
 * The routes facet gets the request without the platform's `x-substrat-*` headers (the router's
 * assertion carries the secret it is checked with) but the request id and the geography, and with
 * the routed node in {@link ROUTES_NODE_HEADER}. Any answer but an unmatched one is the route's,
 * without the platform's response headers but the two drain kicks.
 *
 * The body is not copied: it streams once, to the facet. An answer marked
 * {@link ROUTES_UNMATCHED_HEADER} hands it back unread as its own body, and the request goes on to
 * the platform's routes carrying it, as a new `Request` that carries the platform's records of the
 * one it stands for ({@link ROUTES_CARRIED_REQUEST_RECORDS}). A copy kept here would hold every byte a matched route reads
 * until the route answered, so an upload would sit in the script's isolate twice (#4740 review).
 */
import { pathForms } from './path-forms.js';
import { EXPORTED_EVENTS_HEADER, LIVE_MODE_HEADER, PLATFORM_REQUEST_HEADER } from './wire-headers.js';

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

/**
 * The response headers of the platform's a routes facet may set: the drain kicks `stub(c)` flags, and
 * the live-read mode a refused live read names for its client (`poll`).
 */
const KEPT_RESPONSE_HEADERS: ReadonlySet<string> = new Set([PLATFORM_REQUEST_HEADER, EXPORTED_EVENTS_HEADER, LIVE_MODE_HEADER]);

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

/** A routes facet's answer without the platform's response headers but the drain kicks and the live mode. */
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

const PLATFORM_PATH = /^\/internal(?:\/|$)/i;

/**
 * Whether a path is the control plane's, which no app's routes are ever handed. Judged in every form
 * the router could read the path in ({@link pathForms}: escapes decoded, empty and dot segments
 * collapsed, any letter case), so a spelling the router matches as `/internal/*` is never the app's.
 * A path with an escape that cannot be decoded is the platform's too: which path it names is not
 * certain, and the platform's routes are the ones that judge a request on their own.
 */
export function isPlatformPath(url: string): boolean {
  const { forms, undecodable } = pathForms(new URL(url).pathname);
  return undecodable || forms.some((form) => PLATFORM_PATH.test(form));
}

/**
 * The paths the platform's door mounts (vertical-host's `workerDoor`, with every option it has), as
 * Hono patterns: sign-in, the session, the owner claim, invites and invite links, unbinding, and
 * files. The generated entry mounts the door ahead of the app's routes, so an app's route never
 * answers one of these; a routes facet asked first would, so the dispatcher hands them on to the
 * entry unasked, whatever the method. vertical-host's suite holds this list equal to what a door
 * mounts.
 */
export const ROUTES_DOOR_PATHS: readonly string[] = [
  '/api/auth/*',
  '/api/me',
  '/api/claim-owner',
  '/api/member-invites',
  '/api/member-invites/:principal/withdraw',
  '/api/invites',
  '/api/invites/:principal/revoke',
  '/api/accept-invite',
  '/api/bindings/:entityType/:entityId/unbind',
  '/api/attachments/:attachmentId',
  '/api/attachment-downloads/:attachmentId/:secret',
];

/**
 * Whether `path` matches a Hono `pattern` of literal segments, `:param` segments and a trailing `*`,
 * in any letter case: the stricter reading, as {@link isPlatformPath} takes it.
 */
function matchesPattern(pattern: string, path: string): boolean {
  const want = pattern.toLowerCase().split('/');
  const got = path.toLowerCase().split('/');
  for (let i = 0; i < want.length; i++) {
    const segment = want[i]!;
    if (segment === '*' && i === want.length - 1) return got.length >= want.length - 1;
    if (i >= got.length) return false;
    if (segment.startsWith(':')) {
      if (got[i] === '') return false;
    } else if (segment !== got[i]) {
      return false;
    }
  }
  return got.length === want.length;
}

/**
 * Whether a path is one the platform's door answers ({@link ROUTES_DOOR_PATHS}), which no app's routes
 * are handed. Judged in every form the router could read the path in, as {@link isPlatformPath} is.
 */
export function isDoorPath(url: string): boolean {
  const { forms } = pathForms(new URL(url).pathname);
  return forms.some((path) => ROUTES_DOOR_PATHS.some((pattern) => matchesPattern(pattern, path)));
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
  const onward = new Request(request.url, { method: request.method, headers: kept, body: answer.body, duplex: 'half' } as RequestInit);
  carryRequestRecords(request, onward);
  return { onward };
}

/**
 * What the platform records against a `Request` by identity, in `globalThis` WeakMaps under these
 * `Symbol.for` keys: the invocation stamp the platform entry starts (`substrat.invocation-stamp`,
 * vertical-host's `invocation-log.ts`) and the caller its wire gate verified
 * (`substrat-run/wire-verified-caller/1`, `wire-signing.ts`'s `recordWireVerifiedCaller`). Spelled out,
 * since this module imports neither; the suites hold them to their owners.
 */
export const ROUTES_CARRIED_REQUEST_RECORDS: readonly string[] = ['substrat.invocation-stamp', 'substrat-run/wire-verified-caller/1'];

/**
 * The rebuilt request stands for the one the platform recorded: without its records the app's own
 * `invocationLog` would start a second line, and a version 2 caller would read as none.
 */
function carryRequestRecords(from: Request, to: Request): void {
  const holder = globalThis as unknown as Record<symbol, unknown>;
  for (const key of ROUTES_CARRIED_REQUEST_RECORDS) {
    const records = holder[Symbol.for(key)];
    if (records instanceof WeakMap && records.has(from)) records.set(to, records.get(from));
  }
}

/** Cancel a body nobody will read, without waiting on it. A locked one is its reader's to finish. */
function letGo(body: ReadableStream | null): void {
  if (body === null || body.locked) return;
  body.cancel().catch(() => undefined);
}
