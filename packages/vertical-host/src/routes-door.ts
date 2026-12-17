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
import { principalId, substratError, type EntityRef, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import type { InvokeOptions, ScopeStub, ScopeStubOptions } from '@substrat-run/kernel';
import { EXPORTED_EVENTS_HEADER, PLATFORM_REQUEST_HEADER } from '@substrat-run/contracts/wire-headers';
import type { DoorNode, WorkerDoor, WorkerDoorDeps } from './worker-door.js';

export * from './routes-wire.js';
import {
  ROUTES_NODE_HEADER,
  ROUTES_ATTACHMENT_VERBS,
  ROUTES_DESK_DIRECTORY_VERBS,
  ROUTES_DESK_HOST_VERBS,
  ROUTES_DOOR_VERBS,
  ROUTES_UNMATCHED_HEADER,
  refusalOf,
  routesInvokeOptions,
  valueOf,
  routesRequest,
  withoutPlatformHeaders,
  type RoutesAnswer,
  type RoutesCaller,
  type RoutesDoorHandle,
  type RoutesDoorVerb,
  type RoutesHookNode,
  type RoutesHooksHandle,
  type RoutesScopeTarget,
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

const refusal = refusalOf;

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
  readonly #options: RoutesDoorCallsOptions<E>;

  constructor(door: WorkerDoor<E>, env: E, tenant: TenantId, executionCtx?: ExecutionContext, options: RoutesDoorCallsOptions<E> = {}) {
    this.#door = door;
    this.#env = env;
    this.#tenant = tenant;
    this.#executionCtx = executionCtx;
    this.#options = options;
  }

  scope(request: RoutesRequest): Promise<RoutesAnswer<null>> {
    return this.#run(request, async (c) => {
      await this.#door.scope(c);
      return null;
    });
  }

  invoke(request: RoutesRequest, operation: string, input: unknown, options: RoutesInvokeOptions): Promise<RoutesAnswer<unknown>> {
    return this.#run(request, async (c, notes) => {
      text(operation, 'an operation');
      const asked = options ?? {};
      const stub = await this.#door.scope(c, kicksInto(notes));
      return stub.invoke(operation, input, invokeInto(asked, notes));
    });
  }

  call(request: RoutesRequest, verb: RoutesDoorVerb, args: readonly unknown[]): Promise<RoutesAnswer<unknown>> {
    return this.#run(request, async (c, notes) => {
      if (!(ROUTES_DOOR_VERBS as readonly string[]).includes(verb)) throw substratError('validation_failed', `routes door: no verb '${String(verb)}'`);
      if (!Array.isArray(args)) throw substratError('validation_failed', 'routes door: a call\'s arguments are a list');
      const node = { tenantId: this.#tenant, scopeId: routesRequest.shape.scopeId.parse(request.scopeId) };
      const door = this.#door;
      switch (verb) {
        case 'childScope':
          await door.child(c, text(args[0], 'a child scope'));
          return null;
        case 'childInvoke': {
          const stub = await door.child(c, text(args[0], 'a child scope'), kicksInto(notes));
          return stub.invoke(text(args[1], 'an operation'), args[2], invokeInto(args[3], notes));
        }
        case 'attachments': {
          const attachmentVerb = text(args[0], 'an attachment verb');
          if (!(ROUTES_ATTACHMENT_VERBS as readonly string[]).includes(attachmentVerb)) {
            throw substratError('validation_failed', `routes door: no attachment verb '${attachmentVerb}'`);
          }
          const files = (await door.attachments(c)) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
          return files[attachmentVerb]!(...args.slice(1));
        }
        case 'storeCall':
          return door.storeCall(c, args[0] as Parameters<WorkerDoor<E>['storeCall']>[1]);
        case 'peerAs':
          return door.peerAs(c, text(args[0], 'an app'), text(args[1], 'an operation'), args[2], args[3] as Parameters<WorkerDoor<E>['peerAs']>[4]);
        case 'service': {
          const service = await door.service(c, text(args[0], 'a service role'));
          return service === null ? null : service.principal;
        }
        case 'serviceInvoke': {
          const service = await door.service(c, text(args[0], 'a service role'), kicksInto(notes));
          if (service === null) throw substratError('not_found', `routes door: no '${String(args[0])}' service account on this scope yet`);
          return service.scope.invoke(text(args[1], 'an operation'), args[2], invokeInto(args[3], notes));
        }
        case 'services':
          return door.services(this.#env, node);
        case 'servicePrincipals':
          return door.servicePrincipals(this.#env, node);
        case 'inviteDesk': {
          const deskVerb = text(args[0], 'a desk verb');
          const desk = await door.inviteDesk(c);
          if ((ROUTES_DESK_DIRECTORY_VERBS as readonly string[]).includes(deskVerb)) {
            return (desk.directory as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[deskVerb]!(...args.slice(1));
          }
          if ((ROUTES_DESK_HOST_VERBS as readonly string[]).includes(deskVerb)) {
            return (desk as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[deskVerb]!(...args.slice(1));
          }
          throw substratError('validation_failed', `routes door: no desk verb '${deskVerb}'`);
        }
        case 'grantDeclaredShape': {
          const grant = this.#options.grantDeclaredShape;
          if (grant === undefined) throw substratError('unavailable', 'routes door: this app declares no bootstrap shape a route may give');
          await grant(c, args[0] as EntityRef, principalId.parse(args[1]));
          return null;
        }
      }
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

/** What the door handle answers beyond the door itself: what the entry writes beside it. */
export interface RoutesDoorCallsOptions<E extends object> {
  /** The entry's `grantDeclaredShape`, for an app whose routes are handed it. */
  readonly grantDeclaredShape?: (c: Context<{ Bindings: E }>, entity: EntityRef, principal: PrincipalId) => Promise<void>;
}

/** A non-empty string the routes sent, or a refusal naming what it should have been. */
function text(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length === 0) throw substratError('validation_failed', `routes door: ${what} is a non-empty string`);
  return value;
}

/** The stub's observers, noting into `notes` what the routes side flags on its answer. */
function kicksInto(notes: Notes): ScopeStubOptions {
  return {
    onPlatformRequests: (_count, scope) => {
      notes.platformRequests = scope;
    },
    onExportedEvents: () => {
      notes.exportedEvents = true;
    },
  };
}

/** An invoke's options as the routes sent them, parsed, with its observers noting into `notes`. */
function invokeInto(options: unknown, notes: Notes): InvokeOptions {
  return {
    ...routesInvokeOptions.parse(options ?? {}),
    onEntityVersion: (version) => {
      notes.entityVersion = version;
    },
    onIdempotentReplay: () => {
      notes.replayed = true;
    },
  };
}

/** A stub the platform's door opened, as a target the routes isolate invokes back through. */
export function routesScopeCalls(stub: ScopeStub): RoutesScopeTarget {
  return {
    invoke: async (operation, input, options) => {
      const notes: Notes = {};
      try {
        const value = await stub.invoke(text(operation, 'an operation'), input, invokeInto(options, notes));
        return Object.keys(notes).length > 0 ? { ok: true, value, notes } : { ok: true, value };
      } catch (err) {
        return refusal(err);
      }
    },
  };
}

/** What the door's hook bridge needs from the entry. */
export interface RoutesDoorHooksDeps {
  /** The routes facet's `RoutesHooks` entrypoint for a tenant: the adapter's `loadRoutesFacetHooks`. */
  readonly hooksFor: (tenant: TenantId) => RoutesHooksHandle;
  /**
   * The scope handed to a hook, as RPC carries it: the adapter's `routesScopeTarget`, an `RpcTarget`.
   * Made for each hook call and dropped after it, never held in the routes isolate's env.
   */
  readonly target: (calls: RoutesScopeTarget) => RoutesScopeTarget;
}

/** The door hooks a routes facet serves, as `WorkerDoorDeps` takes them. */
export interface RoutesDoorHooks {
  me: NonNullable<WorkerDoorDeps<object>['me']>;
  admits: NonNullable<WorkerDoorDeps<object>['inviteLinks']>['admits'];
  onClaimed: NonNullable<NonNullable<WorkerDoorDeps<object>['ownerClaim']>['onClaimed']>;
  send: NonNullable<WorkerDoorDeps<object>['invites']>['send'];
  cancel: NonNullable<WorkerDoorDeps<object>['invites']>['cancel'];
}

/**
 * The door hooks over the routes facet: each runs the app's own hook in the routes isolate, handing it
 * the scope the platform's door opened for the caller, which it invokes back through. The entry spreads
 * them into its door where it names the hooks today (`me`, `inviteLinks.admits`,
 * `ownerClaim.onClaimed`, `invites.send` and `cancel`); the tenant is the stub's, never the app's word.
 */
export function routesDoorHooks(deps: RoutesDoorHooksDeps): RoutesDoorHooks {
  const nodeOf = (scope: ScopeStub): RoutesHookNode => ({ tenantId: scope.tenantId, scopeId: scope.scopeId });
  const at = (scope: ScopeStub) => ({ hooks: deps.hooksFor(scope.tenantId), target: deps.target(routesScopeCalls(scope)) });
  return {
    me: async (scope, who) => {
      const { hooks, target } = at(scope);
      return valueOf(await hooks.me(target, { node: { tenantId: who.node.tenantId, scopeId: who.node.scopeId }, principal: who.principal }));
    },
    admits: async (scope) => {
      const { hooks, target } = at(scope);
      return valueOf(await hooks.admits(target, nodeOf(scope))) === true;
    },
    onClaimed: async (scope, who) => {
      const { hooks, target } = at(scope);
      valueOf(
        await hooks.onClaimed(target, {
          node: { tenantId: who.node.tenantId, scopeId: who.node.scopeId },
          principal: who.principal,
          subject: plain(who.subject),
        }),
      );
    },
    send: async (scope, invitation) => {
      const { hooks, target } = at(scope);
      return valueOf(await hooks.send(target, nodeOf(scope), plain(invitation)));
    },
    cancel: async (scope, invitation) => {
      const { hooks, target } = at(scope);
      return valueOf(await hooks.cancel(target, nodeOf(scope), plain(invitation)));
    },
  };
}
