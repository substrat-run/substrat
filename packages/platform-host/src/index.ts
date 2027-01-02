/**
 * The platform's own host for an app version (25d A, scope-facets.md §9, broker RFC §6.4).
 *
 * An app whose every scope and whose routes run in their facets keeps nothing in its script but data, and
 * `renderEntry` (model-emit) writes that data into an entry of the app's own bundle. This is the same entry
 * as one function the platform builds: it reads the data (`platformHostData` in contracts, made by
 * model-emit's `platformHostDataOf`) at run time and builds what the rendered entry declares at its top
 * level, from the same functions. So the platform can build the script's main module itself, and the
 * script's isolate can run no code the app wrote; the app's code is the facets' text alone.
 *
 * Called by nothing yet. What it answers is held equal to the rendered entry's on Todo in local workerd
 * (`demos/todo/test/workerd/supervised.test.ts`, at `https://host.test`).
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  DEV_NODE_SCOPE_ID,
  DEV_NODE_TENANT_ID,
  platformHostData,
  scopeId,
  STORE_CALL_PERSON_BINDING,
  STORE_CALL_PERSON_ON,
  substratError,
  tenantId,
  type EntityRef,
  type PermissionsInput,
  type PlatformHostData,
  type PrincipalId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import {
  brokerFacetCodeFrom,
  CloudflareScopeHost,
  connectorCallsFrom,
  connectorFacetTarget,
  defineDeliveryBrokerSupervisorDO,
  defineRoutesDoor,
  defineRoutesLiveDoor,
  defineScopeSupervisorDO,
  defineScopeSweeperDO,
  localRoutesFacet,
  registerRoutesDoor,
  registerSupervisedDeliveryBroker,
  routesFacetHooksFrom,
  routesScopeTarget,
  routesWorldTarget,
  SCOPE_SWEEPER_NAME,
  scopeFacetCodeFrom,
  type ScopeSweeperDo,
} from '@substrat-run/adapter-cloudflare';
import { declaredApp, type ScopeStub } from '@substrat-run/kernel';
import { defaultAttachmentExtractors } from '@substrat-run/attachment-extractors';
import {
  invocationLog,
  kickFlags,
  mountOperations,
  mountPlatformSurface,
  problemResponse,
  readDoorDeclaration,
  readOperationSurface,
  readRoutedNode,
  readWorldDeclaration,
  refuse,
  refuseStatus,
  RouterAssertionError,
} from '@substrat-run/vertical-host';
import { IdentityDO, workerDoor, type WorkerDoorDeps } from '@substrat-run/vertical-host/worker-door';
import {
  bridgedDoorOptions,
  declareConnectorRouting,
  facetConnectorCalls,
  pinnedNodeFor,
  RoutesDoorCalls,
  routesDoorHooks,
  routesFacetDispatch,
  routesWorldBuild,
  type ConnectorFacetHandle,
  type RoutesHooksHandle,
} from '@substrat-run/vertical-host/routes-door';

/** The bindings the platform host runs with: the rendered entry's `Env`, every optional part included. */
export interface PlatformHostEnv {
  /** Injected at deploy (#1242); absent locally. */
  SUBSTRAT_VERSION_ID?: string;
  /** The platform's address, a script secret of an uploaded app. The door handle's platform calls make theirs through it; a routes facet has none. */
  CONTROL_PLANE_URL?: string;
  SCOPE: DurableObjectNamespace;
  /** The Worker Loader the supervisor loads the scope's facet through (#3466). */
  SCOPE_LOADER: WorkerLoader;
  /** The facet bundle as text: the scope class over the app's modules, never imported here. */
  SCOPE_FACET?: string;
  /** The routes facet's bundle as text, in a local run only: an upload carries it as a module of the release. */
  ROUTES_FACET?: string;
  /** The packaged broker facet as text, never imported here (#3466). */
  SUBSTRAT_BROKER_FACET?: string;
  SUBSTRAT_DELIVERY_BROKER?: DurableObjectNamespace;
  SWEEPER: DurableObjectNamespace;
  AUTH: DurableObjectNamespace<IdentityDO>;
  /** Local `wrangler dev` only: fall back to the dev node when no router asserted a node. */
  ALLOW_DEV_NODE?: string;
  ROUTER_SECRET?: string;
  PLATFORM_SECRET?: string;
  /** The platform's switch (K-67): a route's store call is the signed-in person's when on. Bound at upload. */
  SUBSTRAT_STORE_CALL_PERSON?: string;
}

/** The names a local run's loader reaches the two routes handles by, among the script's own exports. */
export interface PlatformHostHandleNames {
  readonly live: string;
  readonly door: string;
}

/** The export names the routes handles take, as the rendered entry exports them. */
export const PLATFORM_HOST_HANDLES: PlatformHostHandleNames = { live: 'RoutesLiveDoor', door: 'RoutesDoorHandle' };

export interface PlatformHostOptions {
  /**
   * The export names of the two routes handles, for a local run's loader. The rendered entry's names
   * ({@link PLATFORM_HOST_HANDLES}) unless a suite serves this host beside that entry in one script.
   */
  readonly handles?: PlatformHostHandleNames;
}

/** What a script exports: the default handler and the classes the rendered entry exports. */
export interface PlatformHost {
  readonly app: Hono<{ Bindings: PlatformHostEnv }>;
  readonly ScopeDO: ReturnType<typeof defineScopeSupervisorDO>;
  readonly IdentityDO: typeof IdentityDO;
  readonly SweeperDO: ReturnType<typeof defineScopeSweeperDO<PlatformHostEnv>>;
  readonly RoutesLiveDoor: ReturnType<typeof defineRoutesLiveDoor<PlatformHostEnv>>;
  readonly RoutesDoorHandle: ReturnType<typeof defineRoutesDoor<PlatformHostEnv>>;
  /** Only where the data serves the delivery broker through the supervisor (`broker`). */
  readonly DeliveryBrokerDO?: ReturnType<typeof defineDeliveryBrokerSupervisorDO>;
}

interface Node {
  tenantId: TenantId;
  scopeId: ScopeId;
}

type Env = PlatformHostEnv;
type EntryDoor = Omit<
  WorkerDoorDeps<Env>,
  | 'directory'
  | 'nodeFor'
  | 'hostFor'
  | 'envSpec'
  | 'join'
  | 'world'
  | 'attachments'
  | 'services'
  | 'people'
  | 'delegations'
  | 'mcpDelegations'
  | 'offers'
  | 'refreshTokens'
  | 'signUp'
  | 'storeCalls'
>;

/** An address for an un-routed local request, never an identity. Only under ALLOW_DEV_NODE. */
const DEV_NODE: Node = { tenantId: tenantId.parse(DEV_NODE_TENANT_ID), scopeId: scopeId.parse(DEV_NODE_SCOPE_ID) };

/**
 * The host for one app version, from its data. Throws on data this version does not read, as the
 * rendered entry fails to compile or to start: the script then serves nothing.
 */
export function definePlatformHost(raw: unknown, options: PlatformHostOptions = {}): PlatformHost {
  // The schema admits only the door's own options in `door` (PLATFORM_HOST_DOOR_OPTIONS): what the entry writes
  // below, and what the host never takes from an app, is refused there rather than spread over it.
  const data: PlatformHostData = platformHostData.parse(raw);
  const handles = options.handles ?? PLATFORM_HOST_HANDLES;

  const DECLARED_APP = declaredApp(data.declarations as Parameters<typeof declaredApp>[0]);
  const MODULES = DECLARED_APP.modules;
  const permissions = DECLARED_APP.permissions;
  const ROLES = [...permissions.roles];
  const SERVICE_ROLES = DECLARED_APP.serviceRoles ?? [];
  const OPERATIONS = readOperationSurface(data.operations as Parameters<typeof readOperationSurface>[0]);

  const ScopeDO = defineScopeSupervisorDO({ code: scopeFacetCodeFrom, app: data.app });

  let DeliveryBrokerDO: ReturnType<typeof defineDeliveryBrokerSupervisorDO> | undefined;
  if (data.broker) {
    DeliveryBrokerDO = defineDeliveryBrokerSupervisorDO({ code: brokerFacetCodeFrom, app: data.app, relayHost: { modules: MODULES, permissions } });
    registerSupervisedDeliveryBroker(DeliveryBrokerDO);
  }

  /** The routed (tenant, scope): from a verified router assertion, or the dev node. */
  function routedNodeFor(req: Request, env: Env): Node {
    let routed;
    try {
      routed = readRoutedNode(req.headers, { expectedSecret: env.ROUTER_SECRET, allowUnsigned: env.ALLOW_DEV_NODE === 'true' });
    } catch (e) {
      if (e instanceof RouterAssertionError) throw new HTTPException(400, { message: e.message });
      throw e;
    }
    if (routed) return { tenantId: routed.tenantId, scopeId: routed.scopeId };
    if (env.ALLOW_DEV_NODE === 'true') return DEV_NODE;
    throw new HTTPException(503, { message: 'no scope was asserted for this request (missing router assertion)' });
  }
  const nodeFor = pinnedNodeFor<Env>(routedNodeFor);

  function hostFor(env: Env): CloudflareScopeHost {
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      attachmentExtractors: defaultAttachmentExtractors(),
      permissions,
      // The service accounts the door minted, so a reconcile does not count them as people (#1896).
      ...(data.services !== undefined ? { servicePrincipals: (t: TenantId, s: ScopeId) => door.servicePrincipals(env, { tenantId: t, scopeId: s }) } : {}),
    });
    for (const m of MODULES) host.registerModule(m);
    // The events the app's own connectors take, for routing only: the platform dispatches each delivery.
    if (data.connectors !== undefined) declareConnectorRouting(host, data.connectors);
    return host;
  }

  const SweeperDO = defineScopeSweeperDO<Env>({
    versionId: (env) => env.SUBSTRAT_VERSION_ID ?? null,
    intervalMs: 120_000,
    host: hostFor,
  });

  function sweeper(env: Env): DurableObjectStub & ScopeSweeperDo {
    return env.SWEEPER.get(env.SWEEPER.idFromName(SCOPE_SWEEPER_NAME)) as DurableObjectStub & ScopeSweeperDo;
  }

  const LOCAL_ROUTES = localRoutesFacet({ app: data.app, live: handles.live, door: handles.door });
  const hooksFor = (tenant: TenantId, scope: ScopeId) => (routesFacetHooksFrom() ?? LOCAL_ROUTES.hooks)(tenant, scope) as RoutesHooksHandle;

  const doorOptions: Partial<EntryDoor> =
    data.door !== undefined ? bridgedDoorOptions(readDoorDeclaration<EntryDoor>(data.door as never), routesDoorHooks({ hooksFor, target: routesScopeTarget })) : {};
  const WORLD = data.world !== undefined ? readWorldDeclaration(data.world as never) : undefined;
  const WORLD_BUILD = WORLD?.build ? routesWorldBuild({ hooksFor, target: routesWorldTarget }) : undefined;
  const { join, signUp } = data;

  const door = workerDoor<Env>({
    // Beneath what the host writes, so the door module adds options and replaces none.
    ...(doorOptions as EntryDoor),
    directory: (env, node) => env.AUTH.get(env.AUTH.idFromName(node.tenantId)),
    nodeFor,
    hostFor,
    envSpec: DECLARED_APP.envSpec,
    ...(join !== undefined ? { join: (scope: ScopeStub, who: { display: string }) => scope.invoke(join, { displayName: who.display }) } : {}),
    ...(WORLD !== undefined ? { world: { personas: WORLD.personas }, ...(WORLD_BUILD !== undefined ? { worldBuild: WORLD_BUILD } : {}) } : {}),
    ...(data.attachments ? { attachments: true } : {}),
    ...(data.services !== undefined ? { services: { roles: SERVICE_ROLES, record: data.services } } : {}),
    ...(data.delegations ? { delegations: MODULES.flatMap((m) => m.manifest.delegations ?? []) } : {}),
    ...(data.mcpDelegations ? { mcpDelegations: MODULES.flatMap((m) => m.manifest.delegations ?? []) } : {}),
    ...(data.offers ? { offers: MODULES.flatMap((m) => m.manifest.offers ?? []) } : {}),
    ...(signUp !== undefined
      ? {
          signUp: {
            role: signUp.role,
            ...(signUp.admits !== undefined ? { admits: (scope: ScopeStub) => scope.invoke(signUp.admits!) } : {}),
            ...(signUp.record !== undefined ? { record: (scope: ScopeStub) => scope.invoke(signUp.record!) } : {}),
            ...(signUp.setting !== undefined ? { setting: signUp.setting } : {}),
            ...(signUp.rateSetting !== undefined ? { rateSetting: signUp.rateSetting } : {}),
          },
        }
      : {}),
    ...(data.refreshTokens ? { refreshTokens: true } : {}),
    ...(data.storeCalls ? { storeCalls: (env: Env) => (env[STORE_CALL_PERSON_BINDING] === STORE_CALL_PERSON_ON ? 'person' : 'app') } : {}),
  } as WorkerDoorDeps<Env>);

  function stub(c: Context<{ Bindings: Env }>): Promise<ScopeStub> {
    return door.scope(c, { ...kickFlags((name, value) => c.header(name, value)) });
  }

  const DECLARED: PermissionsInput = permissions;

  /** The rendered entry's `grantDeclaredShape` (#2071): only declared bootstrap shapes, only for a signed-in caller. */
  async function grantDeclaredShape(c: Context<{ Bindings: Env }>, entity: EntityRef, principal: PrincipalId): Promise<void> {
    await door.scope(c);
    const shapes = (DECLARED.entityGrants ?? []).filter((s) => s.bootstrap && typeof s.holder === 'object' && s.entityType === entity.entityType);
    if (shapes.length === 0) throw substratError('forbidden', `no bootstrap shape with a table holder is declared for '${entity.entityType}'`);
    const host = hostFor(c.env);
    const { scopeId } = nodeFor(c.req.raw, c.env);
    for (const shape of shapes) await host.grantEntityShapeLocal(scopeId, principal, entity, shape.permissions);
  }

  const RoutesLiveDoor = defineRoutesLiveDoor<Env>((env) => hostFor(env).liveReads);
  const RoutesDoorHandle = defineRoutesDoor<Env>((env, tenant, ctx) => new RoutesDoorCalls(door, env, tenant, ctx, { grantDeclaredShape }));
  // The platform's routes module forwards the handles it makes to these.
  registerRoutesDoor({ live: RoutesLiveDoor, door: RoutesDoorHandle });

  const dispatchRoutes = routesFacetDispatch<Env>({ nodeFor, facet: (_c, node) => LOCAL_ROUTES.fetcher(node.tenantId) });

  const app = new Hono<{ Bindings: Env }>();
  // FIRST: Hono composes in registration order, so a route above this line would go unlogged.
  app.use(
    '*',
    invocationLog<Env>({
      routerSecret: (env) => env.ROUTER_SECRET,
      allowUnsigned: (env) => env.ALLOW_DEV_NODE === 'true',
    }),
  );
  door.mount(app);
  // The app's own routes, in their facet: behind the door, ahead of the declared operations.
  app.use('*', (c, next) => (routesFacetHooksFrom() === undefined ? dispatchRoutes(c, next) : next()));
  app.onError((err, c) => problemResponse(c, err));
  mountOperations(app, OPERATIONS, stub, { docs: { modules: permissions.modules }, reads: true });
  mountPlatformSurface<Env>(app, {
    platformSecret: (env) => env.PLATFORM_SECRET,
    hostFor,
    // The app's own connectors: each call run in the isolate that holds their code, never here (D-91).
    ...(data.connectors !== undefined
      ? {
          connectorCalls: facetConnectorCalls({
            isolateFor: (of) => (connectorCallsFrom() ?? LOCAL_ROUTES.connectors)(of) as ConnectorFacetHandle,
            target: connectorFacetTarget,
            mustGate: true,
          }),
        }
      : {}),
    roles: ROLES,
    ownerRoleKey: data.ownerRole,
    ...door.platform,
    onProvision: async (env, b) => {
      const seat = await door.platform.onProvision(env, b);
      await sweeper(env).noteScope(b.tenantId, b.scopeId);
      return seat;
    },
    onDeleteScope: async (env, s, t) => {
      await door.platform.onDeleteScope(env, s, t);
      await sweeper(env).forgetScope(s);
    },
  });
  // Any other platform verb is unimplemented: a 501, never a 200 fallback the platform would misread.
  app.all('/internal/*', (c) => refuseStatus(c, 501, `not implemented: ${c.req.method} ${new URL(c.req.url).pathname}`));
  app.all('*', (c) => refuse(c, 'not_found', `unknown route: ${new URL(c.req.url).pathname}`));

  return { app, ScopeDO, IdentityDO, SweeperDO, RoutesLiveDoor, RoutesDoorHandle, ...(DeliveryBrokerDO !== undefined ? { DeliveryBrokerDO } : {}) };
}
