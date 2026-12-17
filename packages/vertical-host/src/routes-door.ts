/**
 * 25d, alternative A (`docs/architecture/scope-facets.md` §9): the platform's side of an app's routes
 * in an isolate of their own. Called by nothing yet: the uploader's main module will mount it, behind
 * a switch of its own that is off everywhere.
 *
 * - `routesFacetDispatch` stands where the generated entry mounts the app's routes today. It reads the
 *   node from the router's verified assertion, hands the request to the routes facet with that node
 *   and without the platform's own headers, and hands it on to the platform's routes when the facet
 *   says none of the app's matched.
 * - `RoutesDoorCalls` is what the door handle answers: the request's facts and a scope in, the real
 *   door run on a request whose node is pinned (`pinnedNodeFor`) to the handle's tenant, data out.
 *   The loopback entrypoint that serves it is the adapter's `defineRoutesDoor`, handed
 *   `(env, tenant, ctx) => new RoutesDoorCalls(door, env, tenant, ctx)`.
 *
 * Node-loadable: nothing here imports `cloudflare:workers`.
 */
import { Hono, type Context, type ExecutionContext, type MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { substratError, toWireFailure, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { EXPORTED_EVENTS_HEADER, PLATFORM_REQUEST_HEADER } from '@substrat-run/contracts/wire-headers';
import type { DoorNode, WorkerDoor } from './worker-door.js';

export * from './routes-wire.js';
import {
  ROUTES_NODE_HEADER,
  ROUTES_UNMATCHED_HEADER,
  routesInvokeOptions,
  routesRequest,
  withoutPlatformHeaders,
  type RoutesAnswer,
  type RoutesCaller,
  type RoutesDoorHandle,
  type RoutesInvokeOptions,
  type RoutesNotes,
  type RoutesRequest,
} from './routes-wire.js';

/** The requests the door handle made, each with the node it pinned. Never one that came from outside. */
const PINNED = new WeakMap<Request, DoorNode>();

/**
 * The entry's `nodeFor`, answering the pinned node for a request the door handle made. Build the door
 * the handle serves with it: a request from the routes carries no router assertion, and a header it
 * carries names no node, since the node is read from this map and not from the request.
 */
export function pinnedNodeFor<E>(nodeFor: (req: Request, env: E) => DoorNode): (req: Request, env: E) => DoorNode {
  return (req, env) => PINNED.get(req) ?? nodeFor(req, env);
}

/** The response headers of the platform's a routes facet may set: the drain kicks `stub(c)` flags. */
const KEPT_RESPONSE_HEADERS: ReadonlySet<string> = new Set([PLATFORM_REQUEST_HEADER, EXPORTED_EVENTS_HEADER]);

function withoutPlatformResponseHeaders(response: Response): Response {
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

/** What the dispatcher needs from the entry. */
export interface RoutesFacetDispatchDeps<E extends object> {
  /** The routed (tenant, scope), from the router's verified assertion: the entry's own `nodeFor`. */
  readonly nodeFor: (req: Request, env: E) => DoorNode;
  /** The routes facet for this request's tenant (`loadRoutesFacet`), loaded once per (release, tenant, app). */
  readonly facet: (c: Context<{ Bindings: E }>, node: DoorNode) => { fetch(request: Request): Promise<Response> };
}

/** The control plane's calls: the platform's own, never handed to the app's routes. */
const PLATFORM_PATH_PREFIX = '/internal/';

/**
 * The app's routes, in the routes facet. Mount it where the generated entry mounts `mountRoutes`:
 * behind the door's own routes, ahead of the declared operations and the catch-alls. A control plane's
 * call (`/internal/*`) is never handed to it.
 *
 * The facet gets the request without the platform's headers (the router's assertion carries the secret
 * it is checked with) and with the node in `ROUTES_NODE_HEADER`. Any answer but an unmatched one is the
 * route's, without the platform's response headers but the drain kicks.
 *
 * The body is not copied: it streams once, to the facet. An answer marked `ROUTES_UNMATCHED_HEADER`
 * hands it back unread as its own body, and the request goes on to the platform's routes carrying it.
 * A copy kept here would hold every byte a matched route reads until the route answered, so an upload
 * would sit in this isolate twice (#4740 review). What the platform then reads is what the facet handed
 * back, so an app can change it; it gains nothing by it, since its routes already act as the caller
 * through the door, and the control plane's calls never reach it.
 */
export function routesFacetDispatch<E extends object>(deps: RoutesFacetDispatchDeps<E>): MiddlewareHandler<{ Bindings: E }> {
  return async (c, next) => {
    if (new URL(c.req.url).pathname.startsWith(PLATFORM_PATH_PREFIX)) return next();
    const node = deps.nodeFor(c.req.raw, c.env);
    const raw = c.req.raw;
    const headers = withoutPlatformHeaders(raw.headers);
    headers.set(ROUTES_NODE_HEADER, JSON.stringify({ tenantId: node.tenantId, scopeId: node.scopeId }));
    const hasBody = raw.body !== null;
    const forwarded = new Request(raw.url, {
      method: raw.method,
      headers,
      body: raw.body,
      ...(hasBody ? { duplex: 'half' } : {}),
      redirect: raw.redirect,
    } as RequestInit);
    const answer = await deps.facet(c, node).fetch(forwarded);
    if (answer.headers.get(ROUTES_UNMATCHED_HEADER) !== null) {
      if (hasBody) {
        // The body came back unread: the platform's routes read it from here. Its length is the
        // facet's to keep, so the request is sent on without one.
        const kept = new Headers(raw.headers);
        kept.delete('content-length');
        c.req.raw = new Request(raw.url, { method: raw.method, headers: kept, body: answer.body, duplex: 'half' } as RequestInit);
      } else {
        letGo(answer.body);
      }
      await next();
      return;
    }
    return withoutPlatformResponseHeaders(answer);
  };
}

/** Cancel a body nobody will read, without waiting on it. A locked one is its reader's to finish. */
function letGo(body: ReadableStream | null): void {
  if (body === null || body.locked) return;
  body.cancel().catch(() => undefined);
}

/** A throw as the door handle answers it: its wire form, and the HTTP status when the door raised one. */
function refusal(err: unknown): RoutesAnswer<never> {
  const failure = toWireFailure(err);
  return err instanceof HTTPException ? { ok: false, failure, status: err.status } : { ok: false, failure };
}

type Notes = { -readonly [K in keyof RoutesNotes]?: RoutesNotes[K] };

/**
 * What the door handle answers, for one tenant: the platform's door, run on a request the handle makes
 * from the routes' facts with its node pinned to `tenant` and the scope they name. Whether that scope
 * is the tenant's is the host's to say, as it says for any call.
 *
 * Every argument is the routes' and is parsed here: an app's code wrote it.
 */
export class RoutesDoorCalls<E extends object> implements RoutesDoorHandle {
  readonly #door: WorkerDoor<E>;
  readonly #env: E;
  readonly #tenant: TenantId;
  readonly #executionCtx: ExecutionContext | undefined;

  constructor(door: WorkerDoor<E>, env: E, tenant: TenantId, executionCtx?: ExecutionContext) {
    this.#door = door;
    this.#env = env;
    this.#tenant = tenant;
    this.#executionCtx = executionCtx;
  }

  scope(request: RoutesRequest): Promise<RoutesAnswer<null>> {
    return this.#run(request, async (c) => {
      await this.#door.scope(c);
      return null;
    });
  }

  invoke(request: RoutesRequest, operation: string, input: unknown, options: RoutesInvokeOptions): Promise<RoutesAnswer<unknown>> {
    return this.#run(request, async (c, notes) => {
      if (typeof operation !== 'string' || operation.length === 0) throw substratError('validation_failed', 'routes door: an invoke names no operation');
      const asked = routesInvokeOptions.parse(options ?? {});
      const stub = await this.#door.scope(c, {
        onPlatformRequests: (_count, scope) => {
          notes.platformRequests = scope;
        },
        onExportedEvents: () => {
          notes.exportedEvents = true;
        },
      });
      return stub.invoke(operation, input, {
        ...asked,
        onEntityVersion: (version) => {
          notes.entityVersion = version;
        },
        onIdempotentReplay: () => {
          notes.replayed = true;
        },
      });
    });
  }

  caller(request: RoutesRequest): Promise<RoutesAnswer<RoutesCaller | null>> {
    return this.#run(request, async (c) => {
      const caller = await this.#door.caller(c);
      if (caller === null) return null;
      return {
        node: { tenantId: caller.node.tenantId, scopeId: caller.node.scopeId },
        principal: caller.principal,
        subject: plain(caller.subject),
        ...(caller.expiresAt !== undefined ? { expiresAt: caller.expiresAt } : {}),
      };
    });
  }

  subject(request: RoutesRequest): Promise<RoutesAnswer<Readonly<Record<string, unknown>> | null>> {
    return this.#run(request, async (c) => {
      const subject = await this.#door.subject(c);
      return subject === null ? null : plain(subject);
    });
  }

  async settings(scope: ScopeId): Promise<RoutesAnswer<Readonly<Record<string, string | undefined>>>> {
    const parsed = routesRequest.shape.scopeId.safeParse(scope);
    if (!parsed.success) return refusal(substratError('validation_failed', 'routes door: settings name no scope'));
    try {
      return { ok: true, value: { ...(await this.#door.settings(this.#env, { tenantId: this.#tenant, scopeId: parsed.data })) } };
    } catch (err) {
      return refusal(err);
    }
  }

  /**
   * `fn` on a context over the request the routes' facts describe, with its node pinned. The door's
   * functions take a Hono context, so the request runs through a Hono app of one route; what `fn`
   * answers, or throws, is the call's answer.
   */
  async #run<T>(raw: RoutesRequest, fn: (c: Context<{ Bindings: E }>, notes: Notes) => Promise<T>): Promise<RoutesAnswer<T>> {
    const parsed = routesRequest.safeParse(raw);
    if (!parsed.success) return refusal(substratError('validation_failed', 'routes door: the request is not a well-formed routes request'));
    const request = new Request(parsed.data.url, {
      method: parsed.data.method,
      headers: withoutPlatformHeaders(new Headers(parsed.data.headers)),
    });
    PINNED.set(request, { tenantId: this.#tenant, scopeId: parsed.data.scopeId });
    const notes: Notes = {};
    let answered: { value: T } | undefined;
    let thrown: { err: unknown } | undefined;
    const app = new Hono<{ Bindings: E }>();
    app.all('*', async (c) => {
      answered = { value: await fn(c, notes) };
      return c.body(null, 204);
    });
    // The app's own response is discarded either way: the call's answer is what `fn` answered or threw.
    app.onError((err, c) => {
      thrown = { err };
      return c.body(null, 204);
    });
    await app.fetch(request, this.#env, this.#executionCtx);
    if (thrown !== undefined) return refusal(thrown.err);
    if (answered === undefined) return refusal(new Error('routes door: the call answered nothing'));
    return Object.keys(notes).length > 0 ? { ok: true, value: answered.value, notes } : { ok: true, value: answered.value };
  }
}

/** A value as plain data, so it crosses RPC as it reads here. */
function plain(value: object): Readonly<Record<string, unknown>> {
  return JSON.parse(JSON.stringify(value)) as Readonly<Record<string, unknown>>;
}
