import { DurableObject } from 'cloudflare:workers';
import { FLEET_DIRECTORY_PATH, type FleetDirectory, type RouteTarget } from '@substrat-run/contracts';
import router, { answerProblem, type Env } from './worker.js';
import { directoryEntry, receiveDirectory, type DirectoryEnv } from './region-directory.js';

export { DirectoryPublisher } from './region-directory.js';
export { RateLimitDO } from './celld.js';

// Replaced only in a signed fleet build. Never mix a partial fleet with manual KV releases.
declare const __REGION_RELEASES__: Record<string, string>;

interface RegionEnv extends DirectoryEnv {
  RELEASES: KVNamespace;
  LOADER: WorkerLoader;
  APPS: DurableObjectNamespace<AppSupervisor>;
  RATE_LIMIT_DO: Env['RATE_LIMIT_DO'];
  RATE_LIMITS: string;
}

interface Installation {
  team: string;
  release: string;
  deploymentRef: string;
}

interface Placement extends Installation {
  tenant: string;
  app: string;
  scope: string;
}

// The scope owns one current installation. A ref may still serve other scopes after this one moves.
function installation(routes: KVNamespace, tenant: string, app: string, scope: string) {
  return routes.get<Installation>(`install/${JSON.stringify([tenant, app, scope])}`, 'json');
}

function publishedInstall(entry: FleetDirectory['entries'][number] | undefined, tenant: string, app: string, scope: string) {
  if (!entry) return null;
  const { target } = entry;
  if (!target.deploymentRef || target.tenantId !== tenant || target.verticalSlug !== app || target.scopeId !== scope) return null;
  return { team: tenant, release: entry.release, deploymentRef: target.deploymentRef };
}

async function dispatch(env: RegionEnv, target: RouteTarget, request: Request, entry?: FleetDirectory['entries'][number]): Promise<Response> {
  const { tenantId: tenant, verticalSlug: app, scopeId: scope, deploymentRef } = target;
  if (!app || !deploymentRef) return answerProblem(502, 'This application is not available.');
  const install = env.REGION_ID ? publishedInstall(entry, tenant, app, scope) : await installation(env.ROUTES, tenant, app, scope);
  if (typeof install?.team !== 'string' || !install.team || typeof install.release !== 'string' || !install.release) {
    return answerProblem(502, 'This application is not installed.');
  }
  if (install.deploymentRef !== deploymentRef) return answerProblem(503, 'Application route changing. Retry shortly.');
  const { team, release } = install;
  const supervisor = env.APPS.getByName(JSON.stringify([team, app]));
  // celld 0.6.3 cannot carry a streaming request over a custom RPC. The router
  // stripped the caller's x-substrat-* headers. Only this hop sees placement.
  const placement: Placement = { team, app, tenant, scope, release, deploymentRef };
  request.headers.set('x-substrat-placement', JSON.stringify(placement));
  return supervisor.fetch(request);
}

/** One supervisor per team and app. Keep the database identity independent of the release. */
export class AppSupervisor extends DurableObject<RegionEnv> {
  private readonly active = new Map<string, { id: string; calls: number }>();

  override async fetch(request: Request): Promise<Response> {
    const { team, app, tenant, scope, release, deploymentRef } = JSON.parse(request.headers.get('x-substrat-placement')!) as Placement;
    const forwarded = new Request(request);
    forwarded.headers.delete('x-substrat-placement');
    const name = JSON.stringify([tenant, scope]);
    const id = JSON.stringify([team, app, tenant, release]);
    const before = this.active.get(name);
    let current = before;
    if (before?.id !== id) {
      // A delayed placement must not reopen an upgraded database under old code.
      // Check on cold start too. Another call may have switched or entered while KV answered.
      const latest = this.env.REGION_ID
        ? publishedInstall(await directoryEntry(this.env, new URL(request.url).hostname), tenant, app, scope)
        : await installation(this.env.ROUTES, tenant, app, scope);
      current = this.active.get(name);
      if (
        latest?.team !== team || latest.deploymentRef !== deploymentRef ||
        latest.release !== release || (current !== before && current?.id !== id)
      ) {
        return answerProblem(503, 'Application release changing. Retry shortly.');
      }
    }
    if (current?.id !== id) {
      if (current?.calls) return answerProblem(503, 'Application release changing. Retry shortly.');
      if (current) this.ctx.facets.abort(name, new Error('Application release changed'));
      current = { id, calls: 0 };
      this.active.set(name, current);
    }
    current.calls++;
    let streaming = false;
    try {
      const facet = this.ctx.facets.get(name, () => {
        const worker = this.env.LOADER.get(id, async () => {
          const key = JSON.stringify([app, release]);
          const source = typeof __REGION_RELEASES__ === 'undefined'
            ? await this.env.RELEASES.get(key)
            : __REGION_RELEASES__[key];
          if (!source) throw new Error('Missing region release');
          return {
            compatibilityDate: '2026-01-01',
            mainModule: 'app.js',
            modules: { 'app.js': source },
            env: {},
            globalOutbound: null,
          };
        });
        return { class: worker.getDurableObjectClass('AppFacet') };
      });
      const response = await facet.fetch(forwarded);
      if (!response.body) return response;

      // fetch resolves at headers. Keep the facet alive until the pipe finishes,
      // including when the client cancels or the producer fails.
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      const outgoing = new Response(readable, response);
      const releaseCall = () => { current.calls--; };
      void response.body.pipeTo(writable).then(releaseCall, releaseCall);
      streaming = true;
      return outgoing;
    } finally {
      if (!streaming) current.calls--;
    }
  }
}

// No cross-script directory on celld. An unpublished hostname has no route.
const noDirectory = {
  idFromName: (name: string) => name,
  get: () => ({ readRoute: async () => undefined }),
} as unknown as DurableObjectNamespace;

export default {
  async fetch(request: Request, env: RegionEnv, ctx: ExecutionContext) {
    // celld deploy has no secret binding. Provision the regional secret separately
    // in the fleet's local KV so no deployment artifact contains it.
    if (typeof __REGION_RELEASES__ !== 'undefined' && !env.REGION_PLATFORM_SECRET) {
      if (!env.REGION_ID) return answerProblem(503, 'Regional directory unavailable.');
      env = { ...env, REGION_PLATFORM_SECRET: await env.ROUTES.get('platform-secret/' + env.REGION_ID) ?? '' };
    }
    const url = new URL(request.url);
    if (url.pathname === FLEET_DIRECTORY_PATH) return receiveDirectory(request, env);
    const managed = env.REGION_ID !== undefined || env.REGION_PLATFORM_SECRET !== undefined;
    if (managed && (!env.REGION_ID || !env.REGION_PLATFORM_SECRET || env.REGION_PLATFORM_SECRET.length < 32)) {
      return answerProblem(503, 'Regional directory unavailable.');
    }
    const entry = managed ? await directoryEntry(env, url.hostname) : undefined;
    return router.fetch(request, {
      ...(managed ? { regionResolve: async hostname => hostname === entry?.hostname ? entry.target : undefined } : { ROUTES: env.ROUTES }),
      RATE_LIMIT_DO: env.RATE_LIMIT_DO,
      RATE_LIMITS: env.RATE_LIMITS,
      CONTROL_PLANE: noDirectory,
      regionDispatch: (target, forwarded) => dispatch(env, target, forwarded, entry),
    }, ctx);
  },
};
