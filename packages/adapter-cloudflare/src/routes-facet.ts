/**
 * 25d, alternative A (`docs/architecture/scope-facets.md` §9): the platform's side of an app's routes
 * in an isolate the platform loads. The generated entry calls it under `routesFacet`; the uploader's
 * routes module loads the facet behind a switch of its own that is off everywhere, and a local run's
 * entry loads it itself (`localRoutesFacet`).
 *
 * - `loadRoutesFacet` loads the routes facet through the Worker Loader under the id (release, tenant,
 *   app). Its env holds only the handles; its network is what the platform passes (the egress gate, or
 *   none). The loader caches the isolate and keeps the env of its first load, so a handle is a loopback
 *   entrypoint, which serves every later request, never an RPC target made inside one.
 * - `defineRoutesLiveDoor` is the live-read handle: a fetcher, since a WebSocket does not cross RPC.
 *   Its props pin the tenant the router asserted; the ask it reads (`routes-live.ts`) names the scope,
 *   the principal and the narrowing, and the platform's own host opens the subscription, refusing a
 *   scope that is not the pinned tenant's as it refuses any other.
 * - `defineRoutesDoor` is the door handle: RPC, its props pin the tenant too. What it answers is the
 *   platform's door, run by vertical-host's `RoutesDoorCalls` (`@substrat-run/vertical-host/routes-door`)
 *   on a request whose node is pinned. This package knows the calls by their names only.
 */
import * as ambient from 'cloudflare:workers';
import { RpcTarget, WorkerEntrypoint } from 'cloudflare:workers';
import {
  LIVE_MODE_HEADER,
  PLATFORM_ROUTES_CONNECTORS_KEY,
  PLATFORM_ROUTES_DOOR_KEY,
  PLATFORM_ROUTES_HOOKS_KEY,
  PROBLEM_CONTENT_TYPE,
  problemForStatus,
  tenantId,
  toProblem,
  type LiveRefusal,
  type Problem,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import type { LiveReadSurface } from '@substrat-run/kernel';
import { readRoutesLiveAsk, ROUTES_FACET_CONNECTORS_ENTRYPOINT, ROUTES_FACET_HOOKS_ENTRYPOINT, type ConnectorCallsLike, type RoutesHooksLike } from './routes-live.js';
import { SCOPE_FACET_COMPATIBILITY_DATE } from './scope-supervisor-do.js';

/** The name the live-read handle has in a routes facet's env. */
export const ROUTES_FACET_LIVE_BINDING = 'SUBSTRAT_LIVE';

/** The name the door handle has in a routes facet's env: vertical-host's `ROUTES_FACET_DOOR_BINDING`. */
export const ROUTES_FACET_DOOR_BINDING = 'SUBSTRAT_DOOR';

/** Which routes facet: one isolate per (release, tenant, app), as a scope facet is (§2). */
export interface RoutesFacetPin {
  readonly release: string;
  readonly tenantId: TenantId;
  readonly app: string;
}

/** The loader id of a routes facet. Distinct from a scope facet's, which the same loader serves. */
export function routesFacetId(pin: RoutesFacetPin): string {
  return `routes:${pin.release}:${pin.tenantId}:${pin.app}`;
}

/** The props a live-read handle is made with: the tenant the router asserted. */
export interface RoutesLiveProps {
  readonly tenantId: string;
}

function problem(body: Problem, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status: body.status, headers: { 'content-type': PROBLEM_CONTENT_TYPE, ...headers } });
}

/**
 * The live-read handle: a fetcher pinned to a tenant by its props. Made by `defineRoutesLiveDoor`,
 * which says where the platform's live-read surface comes from; this base has none and answers the
 * poll refusal. A host refusal comes back as the problem document it maps to, since a typed error does
 * not survive the hop; a host with no live reads answers `501` with the poll refusal, as
 * `mountLiveReads` does.
 */
export class RoutesLiveDoorEntrypoint extends WorkerEntrypoint<unknown, RoutesLiveProps> {
  /** The platform's live-read surface, or undefined where the host has none. */
  protected liveReads(): LiveReadSurface<Request, Response> | undefined {
    return undefined;
  }

  override async fetch(request: Request): Promise<Response> {
    const pinned = tenantId.safeParse(this.ctx.props?.tenantId);
    if (!pinned.success) return problem(problemForStatus(500, 'routes live handle: made without a tenant'));
    const ask = readRoutesLiveAsk(request);
    if (!ask) return problem(problemForStatus(400, 'routes live handle: the request carries no well-formed live ask'));
    const live = this.liveReads();
    if (!live) {
      return problem(problemForStatus(501, 'live reads are not available on this host; poll instead'), {
        [LIVE_MODE_HEADER]: 'poll' satisfies LiveRefusal,
      });
    }
    try {
      return await live.subscribe({
        tenantId: pinned.data,
        scopeId: ask.scopeId,
        principal: ask.principal,
        request: ask.request,
        ...(ask.within ? { within: ask.within } : {}),
        ...(ask.expiresAt ? { expiresAt: ask.expiresAt } : {}),
      });
    } catch (err) {
      return problem(toProblem(err));
    }
  }
}

/**
 * The live-read handle's class, over the platform's own live-read surface (the script's host). Export
 * it from the main module and hand `ctx.exports.<name>({ props: { tenantId } })` to `loadRoutesFacet`.
 */
export function defineRoutesLiveDoor<Env>(
  liveFor: (env: Env) => LiveReadSurface<Request, Response> | undefined,
): typeof RoutesLiveDoorEntrypoint {
  return class RoutesLiveDoor extends RoutesLiveDoorEntrypoint {
    protected override liveReads(): LiveReadSurface<Request, Response> | undefined {
      return liveFor(this.env as Env);
    }
  };
}

/** The props a door handle is made with: the tenant the router asserted. */
export interface RoutesDoorProps {
  readonly tenantId: string;
}

/**
 * What the door handle answers, for the pinned tenant: vertical-host's `RoutesDoorCalls`. Each call takes
 * what the routes sent and answers a `RoutesAnswer`; the routes' arguments are parsed there.
 */
export interface RoutesDoorCallsLike {
  scope(request: unknown): Promise<unknown>;
  invoke(request: unknown, operation: string, input: unknown, options: unknown): Promise<unknown>;
  caller(request: unknown): Promise<unknown>;
  subject(request: unknown): Promise<unknown>;
  settings(scope: unknown): Promise<unknown>;
  call(request: unknown, verb: string, args: unknown): Promise<unknown>;
}

/**
 * The door handle: RPC, pinned to a tenant by its props. Made by `defineRoutesDoor`, which says what
 * answers its calls; this base answers each with a refusal in `RoutesAnswer`'s shape.
 */
export class RoutesDoorEntrypoint extends WorkerEntrypoint<unknown, RoutesDoorProps> {
  /** What answers the calls, for `tenant`; undefined where this handle serves no door. */
  protected callsFor(_tenant: TenantId): RoutesDoorCallsLike | undefined {
    return undefined;
  }

  #calls(): RoutesDoorCallsLike | { ok: false; failure: { name: string; message: string; code: string }; status: number } {
    const pinned = tenantId.safeParse(this.ctx.props?.tenantId);
    if (!pinned.success) return { ok: false, failure: { name: 'SubstratError', message: 'routes door handle: made without a tenant', code: 'internal' }, status: 500 };
    return (
      this.callsFor(pinned.data) ?? { ok: false, failure: { name: 'SubstratError', message: 'routes door handle: serves no door', code: 'internal' }, status: 501 }
    );
  }

  async scope(request: unknown): Promise<unknown> {
    const calls = this.#calls();
    return 'ok' in calls ? calls : calls.scope(request);
  }

  async invoke(request: unknown, operation: string, input: unknown, options: unknown): Promise<unknown> {
    const calls = this.#calls();
    return 'ok' in calls ? calls : calls.invoke(request, operation, input, options);
  }

  async caller(request: unknown): Promise<unknown> {
    const calls = this.#calls();
    return 'ok' in calls ? calls : calls.caller(request);
  }

  async subject(request: unknown): Promise<unknown> {
    const calls = this.#calls();
    return 'ok' in calls ? calls : calls.subject(request);
  }

  async settings(scope: unknown): Promise<unknown> {
    const calls = this.#calls();
    return 'ok' in calls ? calls : calls.settings(scope);
  }

  async call(request: unknown, verb: string, args: unknown): Promise<unknown> {
    const calls = this.#calls();
    return 'ok' in calls ? calls : calls.call(request, verb, args);
  }
}

/** What a hook's scope answers: vertical-host's `routesScopeCalls` over the stub the door opened. */
export interface RoutesScopeCallsLike {
  invoke(operation: string, input: unknown, options: unknown): Promise<unknown>;
}

/** The scope handed to a door hook in the routes isolate, as RPC carries it: its invoke, made back here. */
class RoutesScopeTargetRpc extends RpcTarget {
  readonly #calls: RoutesScopeCallsLike;
  constructor(calls: RoutesScopeCallsLike) {
    super();
    this.#calls = calls;
  }
  invoke(operation: string, input: unknown, options: unknown): Promise<unknown> {
    return this.#calls.invoke(operation, input, options);
  }
}

/** What a world's `build` calls back: vertical-host's `routesWorldCalls` over the kernel's builder. */
export interface RoutesWorldCallsLike {
  invoke(sub: string, operation: string, input: unknown): Promise<unknown>;
  grantShape(input: unknown): Promise<unknown>;
}

/** The world handed to `build` in the routes isolate, as RPC carries it: its two calls, made back here. */
class RoutesWorldTargetRpc extends RpcTarget {
  readonly #calls: RoutesWorldCallsLike;
  constructor(calls: RoutesWorldCallsLike) {
    super();
    this.#calls = calls;
  }
  invoke(sub: string, operation: string, input: unknown): Promise<unknown> {
    return this.#calls.invoke(sub, operation, input);
  }
  grantShape(input: unknown): Promise<unknown> {
    return this.#calls.grantShape(input);
  }
}

/**
 * The world for RPC: `routesWorldBuild`'s `target`. Made for one build; the routes isolate holds it only
 * while `build` runs.
 */
export function routesWorldTarget<T extends RoutesWorldCallsLike>(calls: T): T {
  return new RoutesWorldTargetRpc(calls) as unknown as T;
}

/**
 * A hook's scope for RPC: `routesDoorHooks`' `target`. Made for one hook call; the routes isolate holds
 * it only while the hook runs.
 */
export function routesScopeTarget<T extends RoutesScopeCallsLike>(calls: T): T {
  return new RoutesScopeTargetRpc(calls) as unknown as T;
}

/** What one connector call may do: vertical-host's `connectorFacetTargetOf`. */
export interface ConnectorFacetCallsLike {
  invoke(operation: string, input: unknown): Promise<unknown>;
  upload(upload: never): Promise<unknown>;
  open(attachmentId: string): Promise<unknown>;
  send(request: never): Promise<unknown>;
}

/** One connector call's target, as RPC carries it: its four calls, made back here. */
class ConnectorFacetTargetRpc extends RpcTarget {
  readonly #calls: ConnectorFacetCallsLike;
  constructor(calls: ConnectorFacetCallsLike) {
    super();
    this.#calls = calls;
  }
  invoke(operation: string, input: unknown): Promise<unknown> {
    return this.#calls.invoke(operation, input);
  }
  upload(upload: unknown): Promise<unknown> {
    return this.#calls.upload(upload as never);
  }
  open(attachmentId: string): Promise<unknown> {
    return this.#calls.open(attachmentId);
  }
  send(request: unknown): Promise<unknown> {
    return this.#calls.send(request as never);
  }
}

/** A connector call's target for RPC: `facetConnectorCalls`' `target`, made for one call. */
export function connectorFacetTarget<T extends ConnectorFacetCallsLike>(calls: T): T {
  return new ConnectorFacetTargetRpc(calls) as unknown as T;
}

/** Whose connector isolate is asked for: one connection's (vertical-host's `ConnectorIsolateOf`). */
export interface ConnectorIsolateOfLike {
  readonly tenantId: TenantId;
  readonly connectionId: string;
}

/**
 * The loader id of an isolate that runs an app's own connectors: one per (release, tenant, app, connection),
 * never the routes' own, so what a connector is handed is in no isolate the app's pages or another connection
 * run in. A typed credential's trial names no connection, and is given an id nothing else ever asks for.
 */
export function connectorFacetId(release: string, of: ConnectorIsolateOfLike | null, app: string): string {
  return of === null ? `connectors:${release}:typed-${crypto.randomUUID()}:${app}` : `connectors:${release}:${of.tenantId}:${app}:${of.connectionId}`;
}

/**
 * The app's connector code as the platform's routes module loads it: the release's routes text, with no
 * network and nothing in its env, so what a call may do is the target it is handed. Undefined in a script
 * the platform supplies no routes module to.
 */
export function connectorCallsFrom(): ((of: ConnectorIsolateOfLike | null) => ConnectorCallsLike) | undefined {
  const published = (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(PLATFORM_ROUTES_CONNECTORS_KEY)];
  return typeof published === 'function' ? (published as (of: ConnectorIsolateOfLike | null) => ConnectorCallsLike) : undefined;
}

/**
 * The door handle's class. Export it from the main module and hand `ctx.exports.<name>({ props: {
 * tenantId } })` to `loadRoutesFacet` as `door`. `callsFor` is the platform's door for that tenant:
 * `(env, tenant, ctx) => new RoutesDoorCalls(door, env, tenant, ctx)`, with the door built over
 * `pinnedNodeFor` around the entry's own `nodeFor`.
 */
export function defineRoutesDoor<Env>(
  callsFor: (env: Env, tenant: TenantId, ctx: ExecutionContext) => RoutesDoorCallsLike,
): typeof RoutesDoorEntrypoint {
  return class RoutesDoor extends RoutesDoorEntrypoint {
    protected override callsFor(tenant: TenantId): RoutesDoorCallsLike {
      return callsFor(this.env as Env, tenant, this.ctx);
    }
  };
}

/** The code a routes facet is loaded from: the app's routes, as the release carries them in text. */
export type RoutesFacetCode = Omit<WorkerLoaderWorkerCode, 'env' | 'globalOutbound'>;

/**
 * The routes facet for `pin`, loaded once per id. `code` is asked only on a cold load. Its env is the
 * handles alone, and `globalOutbound` is the platform's (the egress gate) or `null` for no network.
 */
export function loadRoutesFacet(
  loader: WorkerLoader,
  pin: RoutesFacetPin,
  code: () => RoutesFacetCode,
  handles: { readonly live: Fetcher; readonly door?: Fetcher },
  globalOutbound: Fetcher | null,
): Fetcher {
  return routesFacetWorker(loader, pin, code, handles, globalOutbound).getEntrypoint();
}

/**
 * The app's door hooks in its routes facet (`defineRoutesHooks`, exported as `RoutesHooks`), for
 * `routesDoorHooks`' `hooksFor`. The same isolate as `loadRoutesFacet`'s, loaded once per id, so the
 * handles are the ones its first load was given.
 */
export function loadRoutesFacetHooks(
  loader: WorkerLoader,
  pin: RoutesFacetPin,
  code: () => RoutesFacetCode,
  handles: { readonly live: Fetcher; readonly door?: Fetcher },
  globalOutbound: Fetcher | null,
): RoutesHooksLike {
  return routesFacetWorker(loader, pin, code, handles, globalOutbound).getEntrypoint(ROUTES_FACET_HOOKS_ENTRYPOINT) as unknown as RoutesHooksLike;
}

function routesFacetWorker(
  loader: WorkerLoader,
  pin: RoutesFacetPin,
  code: () => RoutesFacetCode,
  handles: { readonly live: Fetcher; readonly door?: Fetcher },
  globalOutbound: Fetcher | null,
): WorkerStub {
  const env: Record<string, Fetcher> = { [ROUTES_FACET_LIVE_BINDING]: handles.live };
  if (handles.door !== undefined) env[ROUTES_FACET_DOOR_BINDING] = handles.door;
  return loader.get(routesFacetId(pin), () => ({ ...code(), env, globalOutbound }));
}

/**
 * The app's entry registers its handle classes here (`defineRoutesLiveDoor`, `defineRoutesDoor`), for the
 * platform's routes module to forward its own entrypoints to (`PLATFORM_ROUTES_LIVE_ENTRYPOINT`,
 * `PLATFORM_ROUTES_DOOR_ENTRYPOINT`), whose props the platform pins. Call it once, at module scope.
 *
 * A temporary bridge (scope-facets.md §9): the door is built by the app's entry, in the script, so the
 * platform reaches it through this `Symbol.for` key. It goes when the script's host is built from the
 * version's declarations and the platform builds the door itself.
 */
export function registerRoutesDoor(handles: { readonly live: typeof RoutesLiveDoorEntrypoint; readonly door: typeof RoutesDoorEntrypoint }): void {
  Object.defineProperty(globalThis, Symbol.for(PLATFORM_ROUTES_DOOR_KEY), { value: { live: handles.live, door: handles.door }, configurable: true });
}

/**
 * The app's door hooks in its routes facet, as the platform's routes module loads them for a tenant's
 * scope (the same isolate that scope's requests go to: one per scope while the egress gate is on, D-91),
 * for `routesDoorHooks`' `hooksFor`; undefined in a script the platform supplies no routes module to.
 */
export function routesFacetHooksFrom(): ((tenant: TenantId, scope?: ScopeId) => RoutesHooksLike) | undefined {
  const published = (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(PLATFORM_ROUTES_HOOKS_KEY)];
  return typeof published === 'function' ? (published as (tenant: TenantId, scope?: ScopeId) => RoutesHooksLike) : undefined;
}

/** The var a local run carries the routes facet's bundle in, as text (`routesFacetCodeFrom`). */
export const ROUTES_FACET_VAR = 'ROUTES_FACET';

/** The routes facet's one module, as the loader is handed it. */
const ROUTES_FACET_MODULE = 'routes.js';

/**
 * The routes facet's code in a local run: the bundle `substrat serve` binds as `ROUTES_FACET`, at the
 * date and flags a scope's facet runs under. An upload never reads it: the platform's routes module
 * carries the bundle as a module of the release, under the release's own compatibility.
 */
export function routesFacetCodeFrom(env: { readonly [ROUTES_FACET_VAR]?: unknown }): RoutesFacetCode {
  const text = env[ROUTES_FACET_VAR];
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error(
      `routes facet: ${ROUTES_FACET_VAR} holds no bundle, and no platform routes module stands in front of this entry; ` +
        'a local run binds the bundle `substrat serve` makes (docs/architecture/scope-facets.md §9)',
    );
  }
  return {
    mainModule: ROUTES_FACET_MODULE,
    modules: { [ROUTES_FACET_MODULE]: text },
    compatibilityDate: SCOPE_FACET_COMPATIBILITY_DATE,
    compatibilityFlags: ['nodejs_compat'],
  };
}

/** What `localRoutesFacet` needs: the app, and the names its entry exports the two handle classes under. */
export interface LocalRoutesFacetOptions {
  /** The app's slug: the last part of the facet's loader id. */
  readonly app: string;
  /** The entry's export of `defineRoutesLiveDoor`'s class. */
  readonly live: string;
  /** The entry's export of `defineRoutesDoor`'s class. */
  readonly door: string;
}

/** The routes facet a local run loads itself, for an entry no platform routes module stands in front of. */
export interface LocalRoutesFacet {
  /** The routes facet for `tenant`: what `routesFacetDispatch` hands the request. */
  fetcher(tenant: TenantId): Fetcher;
  /**
   * The app's door hooks in the same isolate, for `routesDoorHooks`' `hooksFor`. A local run has no
   * network to name a scope to, so its isolate is the tenant's whatever scope is passed.
   */
  hooks(tenant: TenantId, scope?: ScopeId): RoutesHooksLike;
  /** The app's own connectors from the same text, in an isolate of their own (`connectorCallsFrom`). */
  connectors(of: ConnectorIsolateOfLike | null): ConnectorCallsLike;
}

type Loopback = (options: { props: { tenantId: string } }) => Fetcher;

/**
 * The routes facet as a local run loads it, the way the platform's routes module does for an upload:
 * through the script's `SCOPE_LOADER`, from `ROUTES_FACET`, with no network and an env holding the two
 * handles made from the script's own loopback exports with the tenant in their props. Read from the
 * script's env and exports, so a door hook, called where no request's context is in reach, loads the
 * same isolate a request does.
 */
export function localRoutesFacet(options: LocalRoutesFacetOptions): LocalRoutesFacet {
  const worker = (tenant: TenantId): WorkerStub => {
    const env = ambient.env as unknown as Record<string, unknown>;
    const exports = ((ambient as unknown as { exports?: Record<string, Loopback | undefined> }).exports ?? {}) as Record<string, Loopback | undefined>;
    const loader = env.SCOPE_LOADER as WorkerLoader | undefined;
    const live = exports[options.live];
    const door = exports[options.door];
    if (!loader || typeof live !== 'function' || typeof door !== 'function') {
      throw new Error(
        `routes facet: a local run needs the SCOPE_LOADER binding and the entry's ${options.live} and ${options.door} exports ` +
          '(loopback exports are on from compatibility date 2025-11-17, or with enable_ctx_exports)',
      );
    }
    const pin = { release: String(env.SUBSTRAT_VERSION_ID ?? 'local'), tenantId: tenant, app: options.app };
    return routesFacetWorker(loader, pin, () => routesFacetCodeFrom(env), { live: live({ props: { tenantId: tenant } }), door: door({ props: { tenantId: tenant } }) }, null);
  };
  return {
    fetcher: (tenant) => worker(tenant).getEntrypoint(),
    hooks: (tenant) => worker(tenant).getEntrypoint(ROUTES_FACET_HOOKS_ENTRYPOINT) as unknown as RoutesHooksLike,
    connectors: (of) => {
      const env = ambient.env as unknown as Record<string, unknown>;
      const loader = env.SCOPE_LOADER as WorkerLoader | undefined;
      if (!loader) throw new Error('connectors: a local run needs the SCOPE_LOADER binding');
      const id = connectorFacetId(String(env.SUBSTRAT_VERSION_ID ?? 'local'), of, options.app);
      return loader
        .get(id, () => ({ ...routesFacetCodeFrom(env), env: {}, globalOutbound: null }))
        .getEntrypoint(ROUTES_FACET_CONNECTORS_ENTRYPOINT) as unknown as ConnectorCallsLike;
    },
  };
}
