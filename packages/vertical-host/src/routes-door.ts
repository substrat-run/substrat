/**
 * 25d, alternative A (`docs/architecture/scope-facets.md` §9): the platform's side of an app's routes
 * in an isolate of their own. The uploader's routes module (`supplied-routes.ts` in adapter-cloudflare)
 * dispatches with the same core, contracts' `dispatchToRoutesFacet`; this middleware is the generated
 * entry's under `routesFacet`, which dispatches itself where no platform routes module stands in front
 * of it, as in a local run.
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
import { principalId, REQUEST_ID_HEADER, substratError, type EntityRef, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import type { InvokeOptions, ScopeStub, ScopeStubOptions, SeedWorld, WorldBuilder } from '@substrat-run/kernel';
import { dispatchToRoutesFacet, isDoorPath, isPlatformPath } from '@substrat-run/contracts/routes-dispatch';
import type { DoorNode, WorkerDoor, WorkerDoorDeps } from './worker-door.js';
import type { PeerTarget } from './peer-client.js';
import { requestIdOf } from './invocation-log.js';
import { platformCall, type RoutesPlatformEnv } from './routes-platform.js';

export * from './routes-wire.js';
export * from './connector-facet.js';
import {
  ROUTES_ATTACHMENT_VERBS,
  ROUTES_DESK_DIRECTORY_VERBS,
  ROUTES_DESK_HOST_VERBS,
  ROUTES_DOOR_VERBS,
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
  type RoutesWorldTarget,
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

/** What the dispatcher needs from the entry. */
export interface RoutesFacetDispatchDeps<E extends object> {
  /** The routed (tenant, scope), from the router's verified assertion: the entry's own `nodeFor`. */
  readonly nodeFor: (req: Request, env: E) => DoorNode;
  /** The routes facet for this request's tenant (`loadRoutesFacet`), loaded once per (release, tenant, app). */
  readonly facet: (c: Context<{ Bindings: E }>, node: DoorNode) => { fetch(request: Request): Promise<Response> };
}

/**
 * The app's routes, in the routes facet. Mount it where the generated entry mounts `mountRoutes`:
 * behind the door's own routes, ahead of the declared operations and the catch-alls. A control plane's
 * call (`/internal/*`) and a path of the door's (contracts' `ROUTES_DOOR_PATHS`) are never handed to it. What it hands the facet, and how an unmatched answer's
 * body comes back, is contracts' `dispatchToRoutesFacet`, which the platform's own routes module runs
 * too.
 *
 * What the platform's routes read of an unmatched request is what the facet handed back, so an app can
 * change it; it gains nothing by it, since its routes already act as the caller through the door, and
 * the control plane's calls never reach it.
 */
export function routesFacetDispatch<E extends object>(deps: RoutesFacetDispatchDeps<E>): MiddlewareHandler<{ Bindings: E }> {
  return async (c, next) => {
    if (isPlatformPath(c.req.url) || isDoorPath(c.req.url)) return next();
    const node = deps.nodeFor(c.req.raw, c.env);
    // The id this script's log line carries, for the facet's refusals to name, where no router sent one.
    const requestId = requestIdOf(c);
    let request = c.req.raw;
    if (requestId !== undefined && !request.headers.has(REQUEST_ID_HEADER)) {
      const headers = new Headers(request.headers);
      headers.set(REQUEST_ID_HEADER, requestId);
      request = new Request(request, { headers });
    }
    const outcome = await dispatchToRoutesFacet(request, node, (forwarded) => deps.facet(c, node).fetch(forwarded));
    if ('answered' in outcome) return outcome.answered;
    c.req.raw = outcome.onward;
    await next();
  };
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
          return door.peerAs(c, peerTargetOf(args[0]), text(args[1], 'an operation'), args[2], args[3] as Parameters<WorkerDoor<E>['peerAs']>[4]);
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
        case 'platform':
          return platformCall(this.#env as RoutesPlatformEnv, this.#tenant, node.scopeId, args[0], args[1]);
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
/** An app's slug, or `{ contract }` naming a contract (D-89), as the routes side handed it over. */
function peerTargetOf(value: unknown): PeerTarget {
  if (typeof value === 'object' && value !== null && Object.keys(value).length === 1 && typeof (value as { contract?: unknown }).contract === 'string') {
    return { contract: (value as { contract: string }).contract };
  }
  return text(value, 'an app or a contract');
}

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
  /**
   * The routes facet's `RoutesHooks` entrypoint for a tenant's scope: the adapter's `loadRoutesFacetHooks`.
   * The scope (D-91) puts a hook in the same isolate as that scope's requests, one per scope while the
   * platform's egress gate is on, so the isolate's exit names the scope its calls are for.
   */
  readonly hooksFor: (tenant: TenantId, scope: ScopeId) => RoutesHooksHandle;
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
  const at = (scope: ScopeStub) => ({ hooks: deps.hooksFor(scope.tenantId, scope.scopeId), target: deps.target(routesScopeCalls(scope)) });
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

/** What a call on a world target answers once the build it was handed for has settled. */
const WORLD_BUILD_ENDED = 'seed world: the build this world was handed to has ended, so it acts for nobody';

/**
 * The world the platform is seating, as a target the routes isolate's `build` calls back through: the
 * kernel's own builder, so a `sub` it did not seat is refused here as it is in the script. `open` says
 * whether the build is still running: the routes code can keep the target, and once the build has
 * settled every call on it is refused, so a kept target never acts as a seated persona again.
 */
export function routesWorldCalls(builder: WorldBuilder, open: () => boolean = () => true): RoutesWorldTarget {
  const ended = () => refusal(substratError('forbidden', WORLD_BUILD_ENDED));
  return {
    invoke: async (sub, operation, input) => {
      if (!open()) return ended();
      try {
        return { ok: true, value: await builder.as(text(sub, 'a persona')).invoke(text(operation, 'an operation'), input) };
      } catch (err) {
        return refusal(err);
      }
    },
    grantShape: async (input) => {
      if (!open()) return ended();
      try {
        const { to, entity, permissions, grantedBy } = input;
        if (!Array.isArray(permissions)) throw substratError('validation_failed', 'a grant names its permissions as a list');
        await builder.grantShape({
          to: text(to, 'a persona'),
          grantedBy: text(grantedBy, 'a persona'),
          entity: { entityType: text(entity?.entityType, 'an entity type'), entityId: text(entity?.entityId, 'an entity id') },
          permissions: permissions.map((p) => text(p, 'a permission')) as never,
        });
        return { ok: true, value: null };
      } catch (err) {
        return refusal(err);
      }
    },
  };
}

/** What the world's bridge needs from the entry: the hooks' way in, and the RPC target the world travels as. */
export interface RoutesWorldBuildDeps {
  /** The routes facet's `RoutesHooks` entrypoint for a tenant's scope, as `routesDoorHooks` takes it. */
  readonly hooksFor: (tenant: TenantId, scope: ScopeId) => RoutesHooksHandle;
  /** The world handed to `build`, as RPC carries it: the adapter's `routesWorldTarget`, made for each build. */
  readonly target: (calls: RoutesWorldTarget) => RoutesWorldTarget;
  /** How long a build may run before it is failed and its world closed. Default `WORLD_BUILD_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
}

/** How long the routes facet's `build` may run: a sample world's few records, made in well under it. */
export const WORLD_BUILD_TIMEOUT_MS = 60_000;

/**
 * The world module's `build`, run in the routes facet of the tenant being seated (25d A): the door's
 * `worldBuild`, for an entry that holds the world as data. The tenant is the node the platform's seeding
 * call names, never the app's word.
 */
export function routesWorldBuild(deps: RoutesWorldBuildDeps): (node: { tenantId: TenantId; scopeId: ScopeId }) => NonNullable<SeedWorld['build']> {
  const timeoutMs = deps.timeoutMs ?? WORLD_BUILD_TIMEOUT_MS;
  return (node) => async (builder) => {
    const principals: Record<string, string> = {};
    for (const p of builder.personas) principals[p.sub] = builder.as(p.sub).principal;
    // The world acts for the seated personas only while this build runs: settled any way (an answer, a
    // throw, the time running out), every call on it is refused, a target the routes kept included.
    let open = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(substratError('unavailable', `seed world: the routes facet's build did not settle within ${timeoutMs} ms`)), timeoutMs);
    });
    try {
      const built = deps.hooksFor(node.tenantId, node.scopeId).worldBuild(deps.target(routesWorldCalls(builder, () => open)), {
        personas: builder.personas.map((p) => plain(p)),
        principals,
      });
      valueOf(await Promise.race([built, timedOut]));
    } finally {
      open = false;
      clearTimeout(timer);
    }
  };
}

/** The door options whose hooks the bridge replaces, as an app's door module names them. */
interface BridgeableDoorOptions {
  readonly me?: unknown;
  readonly inviteLinks?: object;
  readonly ownerClaim?: { readonly noun?: string; readonly onClaimed?: unknown };
  readonly invites?: object;
}

/**
 * An app's door options (its door module's `DOOR`) with each hook it names run in its routes facet:
 * `me`, `inviteLinks.admits`, `ownerClaim.onClaimed` and `invites.send` and `cancel` become `hooks`'
 * (`routesDoorHooks`), and the data beside them stays. A hook the module does not name stays unnamed,
 * so the door answers as it does without one.
 *
 * Any other function left in the options would run in this script, beside every binding it holds,
 * which is what the routes facet exists to keep an app's code out of: it is refused, naming where it
 * is, as the worker starts.
 */
export function bridgedDoorOptions<D extends BridgeableDoorOptions>(options: D, hooks: RoutesDoorHooks): D {
  const bridged = { ...options } as Record<string, unknown>;
  if (options.me !== undefined) bridged.me = hooks.me;
  if (options.inviteLinks !== undefined) bridged.inviteLinks = { ...options.inviteLinks, admits: hooks.admits };
  if (options.ownerClaim?.onClaimed !== undefined) bridged.ownerClaim = { ...options.ownerClaim, onClaimed: hooks.onClaimed };
  if (options.invites !== undefined) bridged.invites = { ...options.invites, send: hooks.send, cancel: hooks.cancel };
  const bridges = new Set<unknown>(Object.values(hooks));
  const code = (value: unknown, at: string, seen: Set<unknown>): string | undefined => {
    if (typeof value === 'function') return bridges.has(value) ? undefined : at;
    if (value === null || typeof value !== 'object' || seen.has(value)) return undefined;
    seen.add(value);
    for (const [key, inner] of Object.entries(value)) {
      const found = code(inner, Array.isArray(value) ? `${at}[${key}]` : `${at}.${key}`, seen);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const left = code(bridged, 'DOOR', new Set());
  if (left !== undefined) {
    throw new Error(
      `routes facet: the door module's ${left} is code the door would run in this script; an app whose routes run in ` +
        'their facet hands the door data and its hooks (me, inviteLinks.admits, ownerClaim.onClaimed, invites.send and cancel) only',
    );
  }
  return bridged as D;
}
