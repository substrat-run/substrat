/**
 * 25d, alternative A (`docs/architecture/scope-facets.md` §9): what crosses between an app's routes,
 * loaded in an isolate of their own, and the platform's door in the script's isolate. Both sides
 * import this; it imports no host, no door and nothing of `cloudflare:workers`.
 *
 * A route's `door.scope(c)` and `stub(c)` take a Hono context, which does not cross RPC, and a
 * `ScopeStub` the host made is not a value RPC can carry either. So the routes side sends the
 * request's facts (its URL, method and headers) and the scope it names, and the platform's door
 * answers data: an operation's output, the caller, the settings. A refusal travels as its wire form
 * (`toWireFailure`), and a refusal the door raised as an HTTP status keeps that status.
 *
 * The tenant is never sent. The door handle's props pin it, and the scope the routes name is the
 * platform host's to refuse when it is not that tenant's.
 */
import { scopeId, tenantId, wireFailure, z, type ScopeId, type TenantId, type WireFailure } from '@substrat-run/contracts';

/** The name the door handle has in a routes facet's env. */
export const ROUTES_FACET_DOOR_BINDING = 'SUBSTRAT_DOOR';

/** The routed (tenant, scope) the dispatcher read from the router's verified assertion, as JSON. */
export const ROUTES_NODE_HEADER = 'x-substrat-routes-node';

/**
 * On a routes facet's answer: no route of the app's matched, so the dispatcher hands the request on
 * to the platform's own routes, with the answer's body as the request's (the request's own, handed back
 * unread). An app that sets it on purpose only reaches those routes, which judge the request on their
 * own, and never the control plane's.
 */
export const ROUTES_UNMATCHED_HEADER = 'x-substrat-routes-unmatched';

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

/** The node a routes facet's request is for, as the dispatcher wrote it. */
export const routesNode = z.strictObject({ tenantId, scopeId });
export type RoutesNode = z.infer<typeof routesNode>;

/** The request a route asks the door about: its facts, never its body, and the scope it names. */
export const routesRequest = z.strictObject({
  url: z.string().url(),
  method: z.string().min(1),
  headers: z.array(z.tuple([z.string(), z.string()])),
  scopeId,
});
export type RoutesRequest = z.infer<typeof routesRequest>;

/** A request's facts for the door, on the scope `scope`. */
export function routesRequestOf(request: Request, scope: ScopeId): RoutesRequest {
  const headers: [string, string][] = [];
  withoutPlatformHeaders(request.headers).forEach((value, name) => headers.push([name, value]));
  return { url: request.url, method: request.method, headers, scopeId: scope };
}

/** What an invoke through the door asks besides the operation and its input. */
export const routesInvokeOptions = z.strictObject({
  ifMatch: z.string().optional(),
  idempotencyKey: z.string().optional(),
});
export type RoutesInvokeOptions = z.infer<typeof routesInvokeOptions>;

/**
 * What the stub's observers saw, carried back so the routes side can flag its own response as the
 * generated entry's `stub(c)` does (`kickFlags`), and call a route's own observers.
 */
export interface RoutesNotes {
  /** The scope the committed operation enqueued platform requests in. */
  readonly platformRequests?: ScopeId;
  /** The operation committed events this deployment exports. */
  readonly exportedEvents?: true;
  /** The entity version the operation reported, when it reported one. */
  readonly entityVersion?: string | null;
  /** The answer was a replay of an earlier call with the same idempotency key. */
  readonly replayed?: true;
}

/** A door answer: the value, or the refusal in its wire form with the HTTP status the door raised. */
export type RoutesAnswer<T> =
  | { readonly ok: true; readonly value: T; readonly notes?: RoutesNotes }
  | { readonly ok: false; readonly failure: WireFailure; readonly status?: number };

/** A refusal's wire form, read back. A malformed one is refused as malformed. */
export const routesFailure = z.strictObject({ ok: z.literal(false), failure: wireFailure, status: z.number().int().optional() });

/** The caller as the door answers it: who `door.scope(c)` acts as, in plain data. */
export interface RoutesCaller {
  readonly node: { readonly tenantId: TenantId; readonly scopeId: ScopeId };
  readonly principal: string;
  readonly subject: Readonly<Record<string, unknown>>;
  readonly expiresAt?: string;
}

/**
 * The door handle's RPC surface, as the routes side calls it. Each call names the request it is
 * made for; the tenant is the handle's own.
 */
export interface RoutesDoorHandle {
  /** Open the caller's scope as the platform's door does (`door.scope`): arrival admitted, 401 for nobody. */
  scope(request: RoutesRequest): Promise<RoutesAnswer<null>>;
  invoke(request: RoutesRequest, operation: string, input: unknown, options: RoutesInvokeOptions): Promise<RoutesAnswer<unknown>>;
  caller(request: RoutesRequest): Promise<RoutesAnswer<RoutesCaller | null>>;
  subject(request: RoutesRequest): Promise<RoutesAnswer<Readonly<Record<string, unknown>> | null>>;
  /** The declared settings of `scope`, a scope of the handle's tenant. Asked with no request, as `door.settings` is. */
  settings(scope: ScopeId): Promise<RoutesAnswer<Readonly<Record<string, string | undefined>>>>;
}
