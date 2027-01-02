/**
 * 25d, alternative A (`docs/architecture/scope-facets.md` §9): the platform's routes module, which the
 * uploader puts in front of the app's entry for a release carrying a routes facet
 * (`substrat-routes-facet.txt`), the way it supplies the sweeper and the broker.
 *
 * For each request but the control plane's (`/internal/*`) and the door's (contracts' `ROUTES_DOOR_PATHS`,
 * which the generated entry mounts ahead of the app's routes) it reads the routed node from the router's
 * assertion, checked by the platform entry's own `readRoutedNode` before any of the app's code runs,
 * and hands the request to the app's routes facet for that tenant: loaded through the scope facet's
 * Worker Loader under (release, tenant, app), with no binding but the two handles, whose props pin the
 * tenant, and the way out below. An answer marked unmatched goes on to the app's entry with its body,
 * as does a request no router asserted (the entry answers it as it does today: a `503`, or the local dev
 * node) and one whose assertion does not hold (the entry refuses it as it does today). A facet that does
 * not answer at all, because its code throws as it is evaluated or outside its handlers, is this module's
 * `500` problem document, carrying none of the app's error text: never the runtime's own exception page.
 *
 * The handles are this module's entrypoints, so their props are the platform's. What answers them is
 * what the app's entry registers (`registerRoutesDoor`): the adapter's handle classes, constructed here
 * over the same context and env and forwarded to, as the supplied broker forwards to the broker the
 * entry registered. An entry that registers none has its routes refused, never handed another door.
 * That registration, a `Symbol.for` key the app's entry writes, is a temporary bridge: it stands until
 * the script's host is built from the version's declarations and the platform builds the door itself.
 * The door hooks reach the same isolate through the loader this module publishes
 * (`routesFacetHooksFrom`).
 *
 * Bundled on its own by `tools/platform-entry-emit.mts`, so it imports nothing but `cloudflare:workers`
 * and contracts' zero-import dispatcher. The contracts names are spelled out for that reason;
 * control-plane-api's `platform-entry.test.ts` holds them equal.
 *
 * **The routes' way out** is none, unless the deployment points its facets at the platform's egress
 * gate (`SUBSTRAT_FACET_EGRESS=gate`, with the gate bound as `SUBSTRAT_EGRESS_GATE`, the switch a
 * supervisor reads for its scope facet, off in every environment). Then it is this module's own exit
 * (`SubstratRoutesEgress`), whose props pin the asserted tenant and (D-91) scope, one isolate per scope
 * while the gate is on: it writes that tenant into every call as the claimed tenant, and both as the
 * caller the fence reads, over whatever the routes wrote, and hands the call to the gate. The routes'
 * env holds neither the gate nor the switch, so the exit is the only writer of either on a call the
 * routes make.
 */
import { env as ambientEnv, exports as ambientExports, WorkerEntrypoint } from 'cloudflare:workers';
import { dispatchToRoutesFacet, isDoorPath, isPlatformPath } from '@substrat-run/contracts/routes-dispatch';

const PLATFORM_ROUTES_DOOR_KEY = 'substrat.routes-door';
const PLATFORM_ROUTES_HOOKS_KEY = 'substrat.routes-hooks';
const PLATFORM_ROUTES_CONNECTORS_KEY = 'substrat.routes-connectors';
const PLATFORM_ROUTES_LIVE_ENTRYPOINT = 'SubstratRoutesLive';
const PLATFORM_ROUTES_DOOR_ENTRYPOINT = 'SubstratRoutesDoor';
const PLATFORM_SCOPE_LOADER_BINDING = 'SCOPE_LOADER';
/** The routes facet's env, as `loadRoutesFacet` names it. */
const ROUTES_FACET_LIVE_BINDING = 'SUBSTRAT_LIVE';
const ROUTES_FACET_DOOR_BINDING = 'SUBSTRAT_DOOR';
/** The routes facet's hooks entrypoint (`ROUTES_FACET_HOOKS_ENTRYPOINT`). */
const ROUTES_FACET_HOOKS_ENTRYPOINT = 'RoutesHooks';
/** The entrypoint of the same text that serves the app's own connectors (`ROUTES_FACET_CONNECTORS_ENTRYPOINT`). */
const ROUTES_FACET_CONNECTORS_ENTRYPOINT = 'ConnectorCalls';
/** The routes' exit (`PLATFORM_ROUTES_EGRESS_ENTRYPOINT`). */
const PLATFORM_ROUTES_EGRESS_ENTRYPOINT = 'SubstratRoutesEgress';
/** The switch and the gate a supervisor reads for its facet's network (`facet-egress.ts`). */
const FACET_EGRESS_VAR = 'SUBSTRAT_FACET_EGRESS';
const FACET_EGRESS_GATE = 'gate';
/** The platform's gate, bound at upload (`EGRESS_GATE_BINDING`). */
const EGRESS_GATE_BINDING = 'SUBSTRAT_EGRESS_GATE';
/** The tenant a call claims, which the gate reads for its rate limit and its line (`EGRESS_CLAIMED_TENANT_HEADER`). */
const EGRESS_CLAIMED_TENANT_HEADER = 'x-substrat-egress-tenant';
/** The caller the fence reads on a call from a release running the platform's host (`EGRESS_CALLER_HEADER`, D-91). */
const EGRESS_CALLER_HEADER = 'x-substrat-egress-caller';
/** The platform's vars: the version this script deploys, and the app it is (`SCOPE_WORK_VERTICAL_BINDING`). */
const VERSION_VAR = 'SUBSTRAT_VERSION_ID';
const APP_VAR = 'SUBSTRAT_VERTICAL';

type Handle = new (ctx: ExecutionContext, env: unknown) => Record<string, (...args: unknown[]) => Promise<unknown>>;

/** What the app's entry registers under `PLATFORM_ROUTES_DOOR_KEY`: the adapter's two handle classes. */
export interface RoutesDoorRegistration {
  readonly live: Handle;
  readonly door: Handle;
}

function registered(): RoutesDoorRegistration | undefined {
  const value = (globalThis as unknown as Record<symbol, RoutesDoorRegistration | undefined>)[Symbol.for(PLATFORM_ROUTES_DOOR_KEY)];
  return value && typeof value.live === 'function' && typeof value.door === 'function' ? value : undefined;
}

const UNREGISTERED =
  "this deployment's entry registers no routes door (its @substrat-run/adapter-cloudflare predates the routes facet, " +
  'or its entry is not the one `substrat entry` renders): update it and push again';

/** A refusal as a problem document: this module imports no contracts helper to build one. */
function problem(status: number, title: string, detail: string): Response {
  return Response.json({ type: 'about:blank', title, status, detail }, { status, headers: { 'content-type': 'application/problem+json' } });
}

/** The live-read handle: a fetcher, since a WebSocket does not cross RPC. */
export class SubstratRoutesLive extends WorkerEntrypoint {
  override async fetch(request: Request): Promise<Response> {
    const registration = registered();
    if (!registration) return problem(503, 'Service Unavailable', UNREGISTERED);
    return (new registration.live(this.ctx, this.env) as unknown as { fetch(request: Request): Promise<Response> }).fetch(request);
  }
}

/** The door handle: RPC, each call forwarded to the registered door handle over this one's props. */
export class SubstratRoutesDoor extends WorkerEntrypoint {
  #forward(method: string, args: unknown[]): Promise<unknown> {
    const registration = registered();
    if (!registration) {
      return Promise.resolve({ ok: false, failure: { name: 'SubstratError', message: UNREGISTERED, code: 'unavailable' }, status: 503 });
    }
    const handle = new registration.door(this.ctx, this.env);
    return handle[method]!.apply(handle, args);
  }

  scope(...args: unknown[]): Promise<unknown> {
    return this.#forward('scope', args);
  }
  invoke(...args: unknown[]): Promise<unknown> {
    return this.#forward('invoke', args);
  }
  call(...args: unknown[]): Promise<unknown> {
    return this.#forward('call', args);
  }
  caller(...args: unknown[]): Promise<unknown> {
    return this.#forward('caller', args);
  }
  subject(...args: unknown[]): Promise<unknown> {
    return this.#forward('subject', args);
  }
  settings(...args: unknown[]): Promise<unknown> {
    return this.#forward('settings', args);
  }
}

/**
 * The routes' exit: the tenant its props pin written in as the claimed tenant, and (D-91) the tenant and
 * the scope as the caller (`EGRESS_CALLER_HEADER`), over whatever the routes put there, then the
 * platform's gate. With no gate bound nothing is sent. An isolate loaded with no scope (a door hook
 * from an adapter that names none) names no caller, and the fence refuses its calls.
 */
export class SubstratRoutesEgress extends WorkerEntrypoint {
  override async fetch(request: Request): Promise<Response> {
    const gate = (this.env as unknown as Record<string, Fetcher | undefined>)[EGRESS_GATE_BINDING];
    if (!gate) {
      return Response.json(
        { type: 'about:blank', title: 'egress refused', status: 403, code: 'no-gate', detail: 'this deployment binds no egress gate, so the routes have no network and nothing is sent' },
        { status: 403, headers: { 'content-type': 'application/problem+json' } },
      );
    }
    const props = (this.ctx as unknown as { props?: { tenantId?: unknown; scopeId?: unknown } }).props;
    const tenantId = props?.tenantId;
    const scopeId = props?.scopeId;
    const headers = new Headers(request.headers);
    headers.delete(EGRESS_CLAIMED_TENANT_HEADER);
    headers.delete(EGRESS_CALLER_HEADER);
    if (typeof tenantId === 'string' && tenantId !== '') {
      headers.set(EGRESS_CLAIMED_TENANT_HEADER, tenantId);
      if (typeof scopeId === 'string' && scopeId !== '') headers.set(EGRESS_CALLER_HEADER, JSON.stringify({ tenant: tenantId, scope: scopeId }));
    }
    return gate.fetch(new Request(request, { headers }));
  }
}

/** Whether the deployment points facets at the platform's gate, and binds it. */
const gated = (env: Record<string, unknown>): boolean => env[FACET_EGRESS_VAR] === FACET_EGRESS_GATE && !!env[EGRESS_GATE_BINDING];

/** The routes' network: this module's exit when the gate is switched on and bound, else none. */
function routesOutbound(env: Record<string, unknown>, exports: Record<string, Loopback>, tenantId: string, scopeId: string | undefined): Fetcher | null {
  if (!gated(env)) return null;
  const exit = exports[PLATFORM_ROUTES_EGRESS_ENTRYPOINT];
  return typeof exit === 'function' ? exit({ props: scopeId === undefined ? { tenantId } : { tenantId, scopeId } }) : null;
}

/** The routed node as the platform entry read it: null where no router asserted one. Throws on a bad assertion. */
export type RoutedNodeReader = (headers: Headers, env: unknown) => { tenantId: string; scopeId: string } | null;

export interface SuppliedRoutesOptions {
  /** The app entry's default export, which every request the routes facet does not answer goes on to. */
  readonly app: { fetch?(request: Request, env: unknown, ctx: ExecutionContext): Promise<Response> | Response } & Record<string, unknown>;
  /** The routes facet's code: the release's `substrat-routes-facet.txt`. */
  readonly code: string;
  /** The compatibility the release declares, which its routes run under too. */
  readonly compatibility: { readonly date: string; readonly flags: readonly string[] };
  readonly routedNode: RoutedNodeReader;
}

interface Loopback {
  (options: { props: { tenantId: string; scopeId?: string } }): Fetcher;
}

/**
 * The app's default export with its routes in the routes facet: what the platform's routes module
 * exports as default. Every other handler of the app's default export is kept as it is.
 */
export function suppliedRoutes(options: SuppliedRoutesOptions): Record<string, unknown> {
  const { app, code, compatibility, routedNode } = options;
  // D-91: with the gate on, one isolate per scope, so its exit names the one scope every call in it is
  // for: an install and a fork of the same tenant on the same release never share one. Off, one per
  // tenant, as before.
  // One isolate of the release's routes text, loaded once per id, holding what `env` and the exit give it.
  const isolate = (env: Record<string, unknown>, kind: string, who: string, scope: string, holds: () => Record<string, Fetcher>, exit: () => Fetcher | null) =>
    (env[PLATFORM_SCOPE_LOADER_BINDING] as WorkerLoader).get(`${kind}:${String(env[VERSION_VAR] ?? 'unversioned')}:${who}:${String(env[APP_VAR] ?? 'app')}${scope}`, () => ({
      compatibilityDate: compatibility.date,
      compatibilityFlags: [...compatibility.flags],
      mainModule: 'routes.js',
      modules: { 'routes.js': code },
      env: holds(),
      // None, or the exit to the platform's gate: never the script's own network.
      globalOutbound: exit(),
    }));
  const worker = (env: Record<string, unknown>, exports: Record<string, Loopback>, tenantId: string, scopeId?: string) => {
    const scope = gated(env) && scopeId ? scopeId : undefined;
    return isolate(
      env,
      'routes',
      tenantId,
      scope === undefined ? '' : `:${scope}`,
      () => ({
        [ROUTES_FACET_LIVE_BINDING]: exports[PLATFORM_ROUTES_LIVE_ENTRYPOINT]!({ props: { tenantId } }),
        [ROUTES_FACET_DOOR_BINDING]: exports[PLATFORM_ROUTES_DOOR_ENTRYPOINT]!({ props: { tenantId } }),
      }),
      () => routesOutbound(env, exports, tenantId, scope),
    );
  };
  // The door hooks' way into the same isolate, for the door the app's entry builds (`routesFacetHooksFrom`).
  // A hook is called from inside the door, where no request's context is in reach: the script's own env
  // and loopback exports are the same ones every request gets.
  Object.defineProperty(globalThis, Symbol.for(PLATFORM_ROUTES_HOOKS_KEY), {
    value: (tenantId: string, scopeId?: string) =>
      worker(ambientEnv as unknown as Record<string, unknown>, ambientExports as unknown as Record<string, Loopback>, tenantId, scopeId).getEntrypoint(
        ROUTES_FACET_HOOKS_ENTRYPOINT,
      ),
  });
  // The app's own connectors (D-91): the same text in an isolate per connection (`connectorFacetId`), holding
  // neither handle and no network. What a call may do is the target the app's entry makes for it.
  Object.defineProperty(globalThis, Symbol.for(PLATFORM_ROUTES_CONNECTORS_KEY), {
    value: (of: { tenantId: string; connectionId: string } | null) =>
      isolate(ambientEnv as unknown as Record<string, unknown>, 'connectors', of?.tenantId ?? `typed-${crypto.randomUUID()}`, of ? `:${of.connectionId}` : '', () => ({}), () => null).getEntrypoint(
        ROUTES_FACET_CONNECTORS_ENTRYPOINT,
      ),
  });
  const onward = (request: Request, env: unknown, ctx: ExecutionContext): Promise<Response> => {
    if (typeof app.fetch !== 'function') return Promise.resolve(problem(404, 'Not Found', "this deployment's entry serves no requests"));
    return Promise.resolve(app.fetch(request, env, ctx));
  };
  return {
    ...app,
    async fetch(request: Request, env: Record<string, unknown>, ctx: ExecutionContext): Promise<Response> {
      if (isPlatformPath(request.url) || isDoorPath(request.url)) return onward(request, env, ctx);
      let node: { tenantId: string; scopeId: string } | null;
      try {
        node = routedNode(request.headers, env);
      } catch {
        // A bad assertion: the app's entry refuses it, as it does today.
        return onward(request, env, ctx);
      }
      if (node === null) return onward(request, env, ctx);
      const { tenantId, scopeId } = node;
      const exports = (ctx as ExecutionContext & { exports: Record<string, Loopback> }).exports;
      let outcome: Awaited<ReturnType<typeof dispatchToRoutesFacet>>;
      try {
        outcome = await dispatchToRoutesFacet(request, node, (forwarded) => worker(env, exports, tenantId, scopeId).getEntrypoint().fetch(forwarded));
      } catch (err) {
        // The facet did not answer at all: its code threw as it was evaluated, or outside every handler.
        // A throw inside a route is the routes' own problem document; this is the isolate failing. It is
        // the platform's answer, so it carries none of the app's error text, which goes to the script's log.
        console.error('routes facet failed', tenantId, scopeId, err);
        return problem(500, 'Internal Server Error', "this app's routes did not answer: they failed to start");
      }
      return 'answered' in outcome ? outcome.answered : onward(outcome.onward, env, ctx);
    },
  };
}
