/**
 * 25d, alternative A (`docs/architecture/scope-facets.md`): an app's routes in an isolate the
 * platform loads, and a live read's WebSocket through it.
 *
 * The script's main module is the platform's (`routesDispatch`). It loads the app's routes module
 * through the Worker Loader, with no network and an env holding one thing: `LIVE`, a loopback
 * entrypoint whose props pin the tenant the router asserted. The routes module asks it for the
 * subscription, the platform's own `CloudflareScopeHost` opens it against the scope's supervisor,
 * and the `101` goes back out through both hops.
 *
 * `ROUTES_MODULE` is the app's code as text, the way an upload would carry it: never imported here.
 */
import { WorkerEntrypoint, env as ambient } from 'cloudflare:workers';
import { PROBLEM_CONTENT_TYPE, principalId, problemForStatus, scopeId, tenantId, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { CloudflareScopeHost } from '../../src/host.js';
import { MODULES, permissions } from './module.js';

/** The path prefix the dispatcher answers under; everything after it is the app's route. */
export const ROUTES_PREFIX = '/routes-isolate';
/** The router's assertion of the tenant, stood in for by a header the test sets. */
export const ASSERTED_TENANT_HEADER = 'x-test-asserted-tenant';

/**
 * The app's routes, as an app would write them against the handle. Which scope and which principal
 * are the app's own session resolution (here, query parameters); the tenant is not its to name.
 */
export const ROUTES_MODULE = `
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const who = { scopeId: url.searchParams.get('scope'), principal: url.searchParams.get('principal') };
    if (url.pathname === '/api/live') {
      // The handle's RPC method: refused, since workerd cannot serialize the WebSocket across RPC.
      return env.LIVE.subscribe(who, request);
    }
    if (url.pathname === '/api/live-fetch') {
      // The handle as a fetcher: the upgrade request handed on as it came.
      const headers = new Headers(request.headers);
      headers.set('x-routes-scope', who.scopeId);
      headers.set('x-routes-principal', who.principal);
      return env.LIVE.fetch(new Request(request.url, { method: 'GET', headers }));
    }
    if (url.pathname === '/api/reach') {
      const reached = await fetch('https://example.com/').then((r) => 'status ' + r.status, (e) => String(e));
      return Response.json({ reached, envKeys: Object.keys(env) });
    }
    return new Response('no such route', { status: 404 });
  },
};
`;

interface LiveProps {
  tenantId: string;
}

let host: CloudflareScopeHost | undefined;
function platformHost(): CloudflareScopeHost {
  if (!host) {
    host = new CloudflareScopeHost({ scope: (ambient as { SCOPE: DurableObjectNamespace }).SCOPE, permissions });
    for (const m of MODULES) host.registerModule(m);
  }
  return host;
}

function subscribe(tenant: TenantId, scope: string | null, principal: string | null, request: Request): Promise<Response> {
  return platformHost().liveReads.subscribe({
    tenantId: tenant,
    scopeId: scopeId.parse(scope) as ScopeId,
    principal: principalId.parse(principal) as PrincipalId,
    request,
  });
}

/** The platform's handle on live reads, pinned to one tenant by its props. */
export class LiveDoor extends WorkerEntrypoint<unknown, LiveProps> {
  async subscribe(who: { scopeId: string | null; principal: string | null }, request: Request): Promise<Response> {
    return subscribe(tenantId.parse(this.ctx.props.tenantId), who.scopeId, who.principal, request);
  }

  override async fetch(request: Request): Promise<Response> {
    return subscribe(
      tenantId.parse(this.ctx.props.tenantId),
      request.headers.get('x-routes-scope'),
      request.headers.get('x-routes-principal'),
      request,
    );
  }
}

/** How many times the loader asked for the routes module's code: once per loaded isolate. */
export const routesLoads: string[] = [];

/** The platform's main module: load the app's routes for the asserted tenant, and hand it the request. */
export async function routesDispatch(request: Request, env: { SCOPE_LOADER: WorkerLoader }, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(ROUTES_PREFIX)) {
    return Response.json(problemForStatus(404, 'not a fixture route'), { status: 404, headers: { 'content-type': PROBLEM_CONTENT_TYPE } });
  }
  const tenant = tenantId.parse(request.headers.get(ASSERTED_TENANT_HEADER));
  const id = `routes:fixture-release:${tenant}:fixture-app`;
  const exports = (ctx as ExecutionContext & { exports: { LiveDoor(options: { props: LiveProps }): Fetcher } }).exports;
  const worker = env.SCOPE_LOADER.get(id, () => {
    routesLoads.push(id);
    return {
      compatibilityDate: '2026-07-01',
      mainModule: 'routes.js',
      modules: { 'routes.js': ROUTES_MODULE },
      env: { LIVE: exports.LiveDoor({ props: { tenantId: tenant } }) },
      globalOutbound: null,
    };
  });
  const inner = new URL(url);
  inner.pathname = url.pathname.slice(ROUTES_PREFIX.length);
  return worker.getEntrypoint().fetch(new Request(inner, request));
}
