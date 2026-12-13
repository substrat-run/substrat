import { DurableObject } from 'cloudflare:workers';
import type { RouteTarget } from '@substrat-run/contracts';
import router, { answerProblem, type Env } from './worker.js';

export { RateLimitDO } from './celld.js';

interface RegionEnv {
  ROUTES: KVNamespace;
  RELEASES: KVNamespace;
  LOADER: WorkerLoader;
  APPS: DurableObjectNamespace<AppSupervisor>;
  RATE_LIMIT_DO: Env['RATE_LIMIT_DO'];
  RATE_LIMITS: string;
}

interface Installation {
  team: string;
  release: string;
}

interface Placement extends Installation {
  tenant: string;
  app: string;
  scope: string;
}

async function dispatch(env: RegionEnv, target: RouteTarget, request: Request): Promise<Response> {
  const { tenantId: tenant, verticalSlug: app, scopeId: scope, deploymentRef } = target;
  if (!app || !deploymentRef) return answerProblem(502, 'This application is not available.');
  const key = JSON.stringify([tenant, app, deploymentRef]);
  const install = await env.ROUTES.get<Installation>(`install/${key}`, 'json');
  if (typeof install?.team !== 'string' || !install.team || typeof install.release !== 'string' || !install.release) {
    return answerProblem(502, 'This application is not installed.');
  }
  const { team, release } = install;
  const supervisor = env.APPS.getByName(JSON.stringify([team, app]));
  // celld 0.6.3 cannot carry a streaming request over a custom RPC. The router
  // stripped the caller's x-substrat-* headers. Only this hop sees placement.
  const placement: Placement = { team, app, tenant, scope, release };
  request.headers.set('x-substrat-placement', JSON.stringify(placement));
  return supervisor.fetch(request);
}

/** One supervisor per team and app. Keep the database identity independent of the release. */
export class AppSupervisor extends DurableObject<RegionEnv> {
  private readonly active = new Map<string, { id: string; calls: number }>();

  override async fetch(request: Request): Promise<Response> {
    const { team, app, tenant, scope, release } = JSON.parse(request.headers.get('x-substrat-placement')!) as Placement;
    const forwarded = new Request(request);
    forwarded.headers.delete('x-substrat-placement');
    const name = JSON.stringify([tenant, scope]);
    const id = JSON.stringify([team, app, tenant, release]);
    let current = this.active.get(name);
    if (current && current.id !== id) {
      if (current.calls) return answerProblem(503, 'Application release changing. Retry shortly.');
      this.ctx.facets.abort(name, new Error('Application release changed'));
      current = undefined;
    }
    if (!current) {
      current = { id, calls: 0 };
      this.active.set(name, current);
    }
    current.calls++;
    try {
      const facet = this.ctx.facets.get(name, () => {
        const worker = this.env.LOADER.get(id, async () => {
          const source = await this.env.RELEASES.get(JSON.stringify([app, release]));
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
      return await facet.fetch(forwarded);
    } finally {
      current.calls--;
    }
  }
}

// No cross-script directory on celld. An unpublished hostname has no route.
const noDirectory = {
  idFromName: (name: string) => name,
  get: () => ({ readRoute: async () => undefined }),
} as unknown as DurableObjectNamespace;

export default {
  fetch(request: Request, env: RegionEnv, ctx: ExecutionContext) {
    return router.fetch(request, {
      ROUTES: env.ROUTES,
      RATE_LIMIT_DO: env.RATE_LIMIT_DO,
      RATE_LIMITS: env.RATE_LIMITS,
      CONTROL_PLANE: noDirectory,
      regionDispatch: (target, forwarded) => dispatch(env, target, forwarded),
    }, ctx);
  },
};
