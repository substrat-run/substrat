/**
 * 25d, alternative A (`docs/architecture/scope-facets.md` §9): an app's routes in an isolate the
 * platform loads, and a live read's WebSocket through it.
 *
 * The script's main module is the platform's (`routesDispatch`). It loads the app's routes facet
 * (`routes-facet.ts`, bundled into `ROUTES_FACET_BUNDLE`) with `loadRoutesFacet`: no network, and an
 * env holding one handle, `LiveDoor`, made with the tenant the router asserted. The routes ask it
 * through `liveReadsThrough`, the platform's own host opens the subscription against the scope's
 * supervisor, and the `101` goes back out through both hops.
 */
import { env as ambient } from 'cloudflare:workers';
import { PROBLEM_CONTENT_TYPE, principalId, problemForStatus, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { CloudflareScopeHost } from '../../src/host.js';
import { defineRoutesLiveDoor, loadRoutesFacet, type RoutesLiveProps } from '../../src/routes-facet.js';
import { MODULES, permissions } from './module.js';

/** The path prefix the dispatcher answers under; everything after it is the app's route. */
export const ROUTES_PREFIX = '/routes-isolate';
/** The router's assertion of the tenant, stood in for by a header the test sets. */
export const ASSERTED_TENANT_HEADER = 'x-test-asserted-tenant';

let host: CloudflareScopeHost | undefined;
function platformHost(): CloudflareScopeHost {
  if (!host) {
    host = new CloudflareScopeHost({ scope: (ambient as { SCOPE: DurableObjectNamespace }).SCOPE, permissions });
    for (const m of MODULES) host.registerModule(m);
  }
  return host;
}

/**
 * The platform's live-read handle, with one method no real handle has: `subscribe` as RPC, which the
 * suite asks to show why the handle is a fetcher.
 */
export class LiveDoor extends defineRoutesLiveDoor(() => platformHost().liveReads) {
  async subscribe(who: { scopeId: string; principal: string }, request: Request): Promise<Response> {
    return platformHost().liveReads.subscribe({
      tenantId: tenantId.parse(this.ctx.props.tenantId),
      scopeId: scopeId.parse(who.scopeId),
      principal: principalId.parse(who.principal),
      request,
    });
  }
}

/** How many times the loader asked for the routes facet's code: once per loaded isolate. */
export const routesLoads: string[] = [];

interface DispatchEnv {
  SCOPE_LOADER: WorkerLoader;
  ROUTES_FACET_BUNDLE: string;
}

/** The platform's main module: load the app's routes for the asserted tenant, and hand it the request. */
export async function routesDispatch(request: Request, env: DispatchEnv, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(ROUTES_PREFIX)) {
    return Response.json(problemForStatus(404, 'not a fixture route'), { status: 404, headers: { 'content-type': PROBLEM_CONTENT_TYPE } });
  }
  const tenant: TenantId = tenantId.parse(request.headers.get(ASSERTED_TENANT_HEADER));
  const exports = (ctx as ExecutionContext & { exports: { LiveDoor(options: { props: RoutesLiveProps }): Fetcher } }).exports;
  const pin = { release: 'fixture-release', tenantId: tenant, app: 'fixture-app' };
  const routes = loadRoutesFacet(
    env.SCOPE_LOADER,
    pin,
    () => {
      routesLoads.push(`${pin.release}:${pin.tenantId}:${pin.app}`);
      return { compatibilityDate: '2026-07-01', compatibilityFlags: ['nodejs_compat'], mainModule: 'routes.js', modules: { 'routes.js': env.ROUTES_FACET_BUNDLE } };
    },
    { live: exports.LiveDoor({ props: { tenantId: tenant } }) },
    null,
  );
  const inner = new URL(url);
  inner.pathname = url.pathname.slice(ROUTES_PREFIX.length);
  return routes.fetch(new Request(inner, request));
}
