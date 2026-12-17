/**
 * 25d, alternative A (`docs/architecture/scope-facets.md` §9): the platform's side of an app's routes
 * in an isolate the platform loads. Nothing calls it yet; the uploader's main module will, behind a
 * switch of its own that is off everywhere.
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
import { RpcTarget, WorkerEntrypoint } from 'cloudflare:workers';
import {
  LIVE_MODE_HEADER,
  PLATFORM_ROUTES_DOOR_KEY,
  PLATFORM_ROUTES_HOOKS_KEY,
  PROBLEM_CONTENT_TYPE,
  problemForStatus,
  tenantId,
  toProblem,
  type LiveRefusal,
  type Problem,
  type TenantId,
} from '@substrat-run/contracts';
import type { LiveReadSurface } from '@substrat-run/kernel';
import { readRoutesLiveAsk, ROUTES_FACET_HOOKS_ENTRYPOINT, type RoutesHooksLike } from './routes-live.js';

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

/**
 * A hook's scope for RPC: `routesDoorHooks`' `target`. Made for one hook call; the routes isolate holds
 * it only while the hook runs.
 */
export function routesScopeTarget<T extends RoutesScopeCallsLike>(calls: T): T {
  return new RoutesScopeTargetRpc(calls) as unknown as T;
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
 * The app's door hooks in its routes facet, as the platform's routes module loads them for a tenant
 * (the same isolate its requests go to), for `routesDoorHooks`' `hooksFor`; undefined in a script the
 * platform supplies no routes module to.
 */
export function routesFacetHooksFrom(): ((tenant: TenantId) => RoutesHooksLike) | undefined {
  const published = (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(PLATFORM_ROUTES_HOOKS_KEY)];
  return typeof published === 'function' ? (published as (tenant: TenantId) => RoutesHooksLike) : undefined;
}

