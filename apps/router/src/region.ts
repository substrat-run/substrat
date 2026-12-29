import { jwtDecrypt } from 'jose';
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import { FLEET_CONFIGURE_PATH, FLEET_CONFIGURE_MAX_BYTES, fleetConfigure, fleetConfigureKey, fleetConfigureRefusal } from '@substrat-run/contracts';
import { FLEET_DIRECTORY_PATH, FLEET_HEALTH_PATH, REGION_UNAVAILABLE_BINDING, regionUnavailableValue, type FleetDirectory, type RouteTarget } from '@substrat-run/contracts';
import router, { answerProblem, type Env } from './worker.js';
import { directoryEntry, receiveDirectory, regionalEntries, regionHealth, withDirectoryRetry, directoryRetryBudget, type DirectoryEnv } from './region-directory.js';
import { registerNode } from './region-build.js';

export { DirectoryPublisher } from './region-directory.js';
export { RegionBuilds } from './region-build.js';
export { RateLimitDO } from './celld.js';
export { RegionEgress } from './region-egress.js';
import { egressAllowOf, regionEgressOutbound, type EgressEnv, type EgressProps } from './region-egress.js';

// Replaced only in a signed fleet build. Never mix a partial fleet with manual KV releases.
declare const __REGION_RELEASES__: Record<string, string>;

interface RegionEnv extends DirectoryEnv, EgressEnv {
  /** Bound on celld. A workerd region has no KV: its directory is read from the object that owns it, its releases are embedded, its secret comes from the environment. */
  RELEASES?: KVNamespace;
  LOADER: WorkerLoader;
  APPS: DurableObjectNamespace<AppSupervisor>;
  RATE_LIMIT_DO: Env['RATE_LIMIT_DO'];
  RATE_LIMITS: string;
  /** `on`: an app's outbound is the region's egress policy (needs `EGRESS_NET` too); anything else, and it has none (#4648). */
  REGION_EGRESS?: string;
  /** The hosts this region lets an app reach, comma-separated; none by default. */
  REGION_EGRESS_HOSTS?: string;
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
  hosts?: string[] | null;
  /** What is left of the worker's directory-read budget, for the supervisor's own read: the two together stay within it. */
  retryMs?: number;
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

async function dispatch(env: RegionEnv, target: RouteTarget, request: Request, entry?: FleetDirectory['entries'][number], retryMs?: number): Promise<Response> {
  const { tenantId: tenant, verticalSlug: app, scopeId: scope, deploymentRef } = target;
  if (!app || !deploymentRef) return answerProblem(502, 'This application is not available.');
  const install = env.REGION_ID ? publishedInstall(entry, tenant, app, scope) : await installation(env.ROUTES!, tenant, app, scope);
  if (typeof install?.team !== 'string' || !install.team || typeof install.release !== 'string' || !install.release) {
    return answerProblem(502, 'This application is not installed.');
  }
  if (install.deploymentRef !== deploymentRef) return answerProblem(503, 'Application route changing. Retry shortly.');
  const { team, release } = install;
  const supervisor = env.APPS.getByName(JSON.stringify([team, app]));
  // celld 0.6.3 cannot carry a streaming request over a custom RPC. The router
  // stripped the caller's x-substrat-* headers. Only this hop sees placement.
  const placement: Placement = { team, app, tenant, scope, release, deploymentRef, hosts: target.outboundHosts, ...(retryMs === undefined ? {} : { retryMs }) };
  request.headers.set('x-substrat-placement', JSON.stringify(placement));
  return supervisor.fetch(request);
}

type Entry = FleetDirectory['entries'][number];

function routedHeaders({ target }: Entry) {
  return new Headers({
    'x-substrat-tenant': target.tenantId, 'x-substrat-scope': target.scopeId,
    'x-substrat-vertical': target.verticalSlug!, 'x-substrat-surface': target.surface,
  });
}

async function configure(request: Request, env: RegionEnv) {
  const { REGION_ID: id, REGION_PLATFORM_SECRET: secret } = env;
  if (!id || !secret || request.method !== 'POST') return answerProblem(404, 'Not found.');
  const size = Number(request.headers.get('content-length'));
  if (!Number.isSafeInteger(size) || size <= 0 || size > FLEET_CONFIGURE_MAX_BYTES) {
    return answerProblem(413, 'Invalid configuration size.');
  }
  let config;
  try {
    const { payload } = await jwtDecrypt(await request.text(), await fleetConfigureKey(id, secret), {
      audience: id, keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'],
      requiredClaims: ['iat', 'exp'], maxTokenAge: '30s',
    });
    config = fleetConfigure.parse(payload.config);
    if (Math.floor(config.sentAt / 1000) !== payload.iat) throw new Error('Invalid timestamp');
  } catch {
    return answerProblem(403, 'Invalid configuration.');
  }
  const { tenantId, scopeId, vertical, sentAt, deliveryId, entries } = config;
  const routes = await regionalEntries(env);
  const entry = routes?.find(({ target }) => target.primary && target.region === null &&
    target.tenantId === tenantId && target.scopeId === scopeId && target.verticalSlug === vertical);
  if (!entry) return answerProblem(404, 'Installation unavailable.');
  // Only an operator with regional KV access can stage a fresh Meridian seat.
  // Never take a provision payload from dashboard settings or public requests.
  let adoption;
  if (vertical === 'meridian' && entries.some(e => e.key === 'substrat:auth')) {
    // No KV on workerd: nothing is staged there yet, and an install is then adopted as one that was not staged.
    const staged = await env.ROUTES?.get<{ tenantId: string; scopeId: string; issuer: string; owner: string; ownerEmail: string; entitlements: unknown[] }>(
      `adopt/${tenantId}/${scopeId}`, 'json');
    if (staged) {
      const auth = entries.filter(e => e.key === 'substrat:auth');
      try {
        const current = JSON.parse(auth[0]!.value ?? '');
        const issuer = new URL(staged.issuer);
        const binding = routes?.find(route => route.hostname === issuer.hostname);
        if (staged.tenantId !== tenantId || staged.scopeId !== scopeId || auth.length !== 1 || current.mode !== 'oidc' || current.issuer !== staged.issuer ||
            issuer.protocol !== 'https:' || issuer.origin !== staged.issuer || issuer.port ||
            binding?.target.tenantId !== tenantId || binding.target.verticalSlug !== 'auth-server' || !binding.target.primary ||
            !staged.ownerEmail || !staged.owner || !Array.isArray(staged.entitlements)) throw new Error();
      } catch {
        return answerProblem(409, 'Invalid regional adoption.');
      }
      adoption = { owner: staged.owner, ownerEmail: staged.ownerEmail, entitlements: staged.entitlements };
    }
  }
  // The facet's hosted platform gate sees a one-call credential, never the fleet secret.
  const headers = routedHeaders(entry);
  headers.set('x-substrat-platform', crypto.randomUUID());
  headers.set('x-substrat-config-time', String(sentAt));
  headers.set('x-substrat-config-id', deliveryId);
  headers.set('content-type', 'application/json');
  const response = await dispatch(env, entry.target, new Request(`https://${entry.hostname}${FLEET_CONFIGURE_PATH}`, {
    method: 'POST', headers, body: JSON.stringify({ tenantId, scopeId, entries, adoption }),
  }), entry).catch(() => undefined);
  if (!response?.ok) {
    await response?.body?.cancel().catch(() => undefined);
    const { status, message } = fleetConfigureRefusal(response?.status);
    return answerProblem(status, message);
  }
  // Match VerticalClient.postInternal before the control plane records a delivered sign-in.
  try {
    await response.json();
  } catch {
    return answerProblem(503, 'Invalid configuration acknowledgement.');
  }
  return new Response(null, { status: 204 });
}

const endpoints = new Set([
  'GET /.well-known/openid-configuration', 'GET /api/auth/jwks',
  'POST /api/auth/oauth2/token', 'GET /api/auth/oauth2/userinfo',
]);

/** Private loopback capability. No dashboard, arbitrary Internet, or caller-supplied routing headers. */
export class RegionalIssuer extends WorkerEntrypoint<RegionEnv, { tenant: string }> {
  override async fetch(request: Request) {
    const url = new URL(request.url);
    if (url.protocol !== 'https:' || url.port || !endpoints.has(request.method + ' ' + url.pathname)) {
      return answerProblem(403, 'Issuer endpoint unavailable.');
    }
    const entry = await directoryEntry(this.env, url.hostname);
    if (!entry?.target.primary || entry.target.tenantId !== this.ctx.props.tenant || entry.target.verticalSlug !== 'auth-server') {
      return answerProblem(403, 'Issuer unavailable.');
    }
    const headers = routedHeaders(entry);
    for (const key of ['accept', 'authorization', 'content-type']) {
      const value = request.headers.get(key);
      if (value) headers.set(key, value);
    }
    return dispatch(this.env, entry.target, new Request(request, { headers, redirect: 'manual' }), entry);
  }
}

/**
 * The env an app's facet starts with. Beside what the region binds for it, one plain value names what
 * this region does not offer (`REGION_UNAVAILABLE_BINDING`). The bindings themselves stay absent, not
 * stood in for: the demos' mail and model code, the model host's `aiBinding`, the attachment sweep and
 * the broker telemetry all ask "is it there?" and degrade, and a stand-in that throws would turn each
 * of those into a failure. A stand-in for telemetry would also cost a call across the isolate per point.
 */
export function regionFacetEnv(bound: Record<string, unknown>): Record<string, unknown> {
  return { ...bound, [REGION_UNAVAILABLE_BINDING]: regionUnavailableValue() };
}

/** One supervisor per team and app. Keep the database identity independent of the release. */
export class AppSupervisor extends DurableObject<RegionEnv> {
  private readonly active = new Map<string, { id: string; calls: number }>();

  override async fetch(request: Request): Promise<Response> {
    const timestamp = request.headers.get('x-substrat-config-time');
    if (!timestamp) return this.forward(request);
    // Only the authenticated router can add this header. Serialize the replay
    // check with application, retaining one high-water mark per installed scope.
    return this.ctx.blockConcurrencyWhile(async () => {
      const key = 'configured/' + request.headers.get('x-substrat-scope');
      const sentAt = Number(timestamp);
      const id = request.headers.get('x-substrat-config-id')!;
      const last = await this.ctx.storage.get<{ sentAt: number; ids: string[] }>(key);
      // Distinct writes can share a millisecond. Retain IDs only for that latest millisecond.
      const ids = last?.sentAt === sentAt ? last.ids : [];
      if (sentAt < (last?.sentAt ?? 0) || ids.includes(id) || Date.now() - sentAt >= 30_000) {
        return answerProblem(409, 'Superseded configuration.');
      }
      await this.ctx.storage.put(key, { sentAt, ids: [...ids, id] });
      return this.forward(request);
    });
  }

  private async forward(request: Request): Promise<Response> {
    const { team, app, tenant, scope, release, deploymentRef, hosts, retryMs } = JSON.parse(request.headers.get('x-substrat-placement')!) as Placement;
    const readEnv = retryMs === undefined ? this.env : { ...this.env, REGION_DIRECTORY_RETRY_MS: String(Math.min(retryMs, directoryRetryBudget(this.env))) };
    const forwarded = new Request(request);
    forwarded.headers.delete('x-substrat-placement');
    forwarded.headers.delete('x-substrat-config-time');
    forwarded.headers.delete('x-substrat-config-id');
    const name = JSON.stringify([tenant, scope]);
    const id = JSON.stringify([team, app, tenant, release]);
    const before = this.active.get(name);
    let current = before;
    if (before?.id !== id) {
      // A delayed placement must not reopen an upgraded database under old code.
      // Check on cold start too. Another call may have switched or entered while KV answered.
      let latest;
      try {
        latest = this.env.REGION_ID
          ? publishedInstall(await withDirectoryRetry(readEnv, () => directoryEntry(this.env, new URL(request.url).hostname)), tenant, app, scope)
          : await installation(this.env.ROUTES!, tenant, app, scope);
      } catch {
        return unreachable();
      }
      current = this.active.get(name);
      if (
        latest?.team !== team || latest.deploymentRef !== deploymentRef ||
        latest.release !== release || (current !== before && current?.id !== id)
      ) {
        return answerProblem(503, 'Application release changing. Retry shortly.');
      }
    }
    // Bundle first, previous release kept: a release this bundle does not hold is refused BEFORE the working
    // facet is aborted. The facet and its calls in flight are kept, but NEW requests get the 503 until the bundle
    // holds the release: publish a release to a region only after every node has the bundle.
    const releaseKey = JSON.stringify([app, release]);
    const source = current?.id === id ? undefined : typeof __REGION_RELEASES__ === 'undefined'
      ? await this.env.RELEASES?.get(releaseKey)
      : __REGION_RELEASES__[releaseKey];
    if (current?.id !== id && !source) return answerProblem(503, 'Application release not available in this region. Retry shortly.', { 'retry-after': '5' });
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
          const held = source ?? (typeof __REGION_RELEASES__ === 'undefined'
            ? await this.env.RELEASES?.get(releaseKey)
            : __REGION_RELEASES__[releaseKey]);
          if (!held) throw new Error('Missing region release');
          return {
            compatibilityDate: '2026-01-01',
            mainModule: 'app.js',
            modules: { 'app.js': held },
            env: regionFacetEnv(this.env.REGION_ID && app === 'meridian' ? {
              ISSUER: (this.ctx.exports as unknown as {
                RegionalIssuer(options: { props: { tenant: string } }): Fetcher;
              }).RegionalIssuer({ props: { tenant } }),
            } : {}),
            globalOutbound: regionEgressOutbound(this.env, () =>
              (this.ctx.exports as unknown as { RegionEgress(options: { props: EgressProps }): Fetcher })
                .RegionEgress({ props: { app, tenant, hosts: hosts ?? null, allow: egressAllowOf(this.env.REGION_EGRESS_HOSTS) } })),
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

const unreachable = () => answerProblem(503, 'Regional directory unavailable.', { 'retry-after': '1' });

// No cross-script directory on celld. An unpublished hostname has no route.
const noDirectory = {
  idFromName: (name: string) => name,
  get: () => ({ readRoute: async () => undefined }),
} as unknown as DurableObjectNamespace;

export default {
  async fetch(request: Request, env: RegionEnv, ctx: ExecutionContext) {
    // A node says what it runs the first time it is asked anything, so the cluster knows it before a probe could be answered by another.
    if (env.REGION_NODE_ID) ctx.waitUntil(registerNode(env).catch(() => undefined));
    // celld deploy has no secret binding. Provision the regional secret separately
    // in the fleet's local KV so no deployment artifact contains it.
    if (typeof __REGION_RELEASES__ !== 'undefined' && !env.REGION_PLATFORM_SECRET) {
      if (!env.REGION_ID) return answerProblem(503, 'Regional directory unavailable.');
      env = { ...env, REGION_PLATFORM_SECRET: await env.ROUTES?.get('platform-secret/' + env.REGION_ID) ?? '' };
    }
    const url = new URL(request.url);
    if (url.pathname === FLEET_DIRECTORY_PATH) return receiveDirectory(request, env);
    const managed = env.REGION_ID !== undefined || env.REGION_PLATFORM_SECRET !== undefined;
    if (managed && (!env.REGION_ID || !env.REGION_PLATFORM_SECRET || env.REGION_PLATFORM_SECRET.length < 32)) {
      return answerProblem(503, 'Regional directory unavailable.');
    }
    // The directory's owner not answering is a wait, not a fault: a request and the health probe get 503 with Retry-After.
    if (url.pathname === FLEET_HEALTH_PATH) return regionHealth(request, env).catch(unreachable);
    if (url.pathname === FLEET_CONFIGURE_PATH) return configure(request, env);
    const began = Date.now();
    const remaining = () => Math.max(0, directoryRetryBudget(env) - (Date.now() - began));
    let entry;
    try {
      entry = managed ? await withDirectoryRetry(env, () => directoryEntry(env, url.hostname)) : undefined;
    } catch {
      return unreachable();
    }
    return router.fetch(request, {
      ...(managed ? { regionResolve: async hostname => hostname === entry?.hostname ? entry.target : undefined } : { ROUTES: env.ROUTES! }),
      RATE_LIMIT_DO: env.RATE_LIMIT_DO,
      RATE_LIMITS: env.RATE_LIMITS,
      CONTROL_PLANE: noDirectory,
      regionDispatch: (target, forwarded) => dispatch(env, target, forwarded, entry, remaining()),
    }, ctx);
  },
};
