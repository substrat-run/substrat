/**
 * 25d, alternative A (`docs/architecture/scope-facets.md` §9): the routes side. An app's routes module,
 * loaded in an isolate of its own, keeps the API it is written against today (`door`, `stub`,
 * `nodeFor`, `grantDeclaredShape`), and this is what answers it there: each call goes to the platform's
 * door handle (`SUBSTRAT_DOOR`) with the request's facts, and comes back as data or as the refusal it
 * was. The app's door hooks are served from here too (`routesFacetHooks`), each over the scope the
 * platform's door opened for the caller.
 *
 * It imports no host and no door, and nothing of `cloudflare:workers`, so a routes facet's bundle
 * carries none of them.
 */
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  PROBLEM_CONTENT_TYPE,
  problemForStatus,
  REQUEST_ID_HEADER,
  substratError,
  toProblem,
  type EntityRef,
  type PrincipalId,
  type Problem,
  type ScopeId,
} from '@substrat-run/contracts';
import type {
  ConnectLinkListRelayRequest,
  ConnectLinkListRelayResult,
  ConnectionBindingsResult,
  ConnectionCheckoutResult,
  ConnectionSyncResult,
  MailInAddress,
  SourceItemPresignRequest,
  SourceItemPresignResult,
  SourceItemProcessRequest,
  SourceItemProcessResult,
  SourceUploadRelayRequest,
  SourceUploadRelayResult,
  SourceUploadStep,
  OwnConnectionSummary,
  connectionCheckoutRequest,
  z,
} from '@substrat-run/contracts';
import type { InvokeOptions, LiveReadSurface, ScopeAttachments, ScopeStub, ScopeStubOptions, SeedWorld, WorldBuilder, WorldPersona } from '@substrat-run/kernel';
import { kickFlags } from './kick-flags.js';
import {
  ROUTES_ATTACHMENT_VERBS,
  ROUTES_FACET_DOOR_BINDING,
  ROUTES_PLATFORM_CALLS,
  ROUTES_NODE_HEADER,
  ROUTES_UNMATCHED_HEADER,
  refusalOf,
  routesNode,
  routesRequestOf,
  valueOf,
  type RoutesAnswer,
  type RoutesCaller,
  type RoutesDeskVerb,
  type RoutesDoorHandle,
  type RoutesDoorVerb,
  type RoutesHookNode,
  type RoutesHooksHandle,
  type RoutesInvokeOptions,
  type RoutesNode,
  type RoutesRequest,
  type RoutesScopeTarget,
  type RoutesWorldSeated,
  type RoutesWorldTarget,
} from './routes-wire.js';
import type { DoorInviteDesk, DoorStoreCall } from './worker-door.js';
import type { PeerTarget } from './peer-client.js';

export {
  ROUTES_FACET_DOOR_BINDING,
  ROUTES_NODE_HEADER,
  ROUTES_UNMATCHED_HEADER,
  type RoutesCaller,
  type RoutesDoorHandle,
  type RoutesHooksHandle,
  type RoutesNode,
  type RoutesScopeTarget,
  type RoutesWorldSeated,
  type RoutesWorldTarget,
} from './routes-wire.js';

/** A routes facet's env: the handles, and nothing else. */
export interface RoutesFacetEnv {
  readonly [ROUTES_FACET_DOOR_BINDING]: RoutesDoorHandle;
}

type C<E extends RoutesFacetEnv> = Context<{ Bindings: E }>;

/** The routed (tenant, scope), as the dispatcher wrote it. 503 for a request that came no other way. */
export function routesNodeOf(req: Request): RoutesNode {
  const raw = req.headers.get(ROUTES_NODE_HEADER);
  let parsed: ReturnType<typeof routesNode.safeParse> | undefined;
  try {
    parsed = raw === null ? undefined : routesNode.safeParse(JSON.parse(raw));
  } catch {
    parsed = undefined;
  }
  if (!parsed?.success) throw new HTTPException(503, { message: 'no scope was asserted for this request (it did not come through the dispatcher)' });
  return parsed.data;
}

/** An invoke's options, as the handle takes them: the data, never the observers. */
function wireOptions(options: InvokeOptions): RoutesInvokeOptions {
  return {
    ...(options.ifMatch !== undefined ? { ifMatch: options.ifMatch } : {}),
    ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
  };
}

/**
 * A stub over an invoke the platform makes: the value, or its refusal thrown again; what the platform's
 * stub observed is handed to this stub's observers.
 */
function stubOver(
  node: { readonly tenantId: string; readonly scopeId: string },
  invokeVia: (operation: string, input: unknown, options: RoutesInvokeOptions) => Promise<RoutesAnswer<unknown>>,
  stubOptions: ScopeStubOptions = {},
  subjectKind: NonNullable<ScopeStub['subjectKind']> = 'principal',
): ScopeStub {
  return {
    tenantId: node.tenantId as ScopeStub['tenantId'],
    scopeId: node.scopeId as ScopeStub['scopeId'],
    subjectKind,
    invoke: async <O = unknown, I = unknown>(operation: string, input?: I, invokeOptions: InvokeOptions = {}): Promise<O> => {
      const answer = await invokeVia(operation, input, wireOptions(invokeOptions));
      const value = valueOf(answer);
      const notes = answer.ok ? answer.notes : undefined;
      if (notes?.platformRequests !== undefined) stubOptions.onPlatformRequests?.(1, notes.platformRequests);
      if (notes?.exportedEvents) stubOptions.onExportedEvents?.(1);
      if (notes !== undefined && 'entityVersion' in notes) invokeOptions.onEntityVersion?.(notes.entityVersion ?? null);
      if (notes?.replayed) invokeOptions.onIdempotentReplay?.();
      return value as O;
    },
  };
}

/** The door a route is handed in a routes facet: the platform's door, through the handle. */
export interface RoutesFacetDoor<E extends RoutesFacetEnv> {
  /** The caller's scope stub. 401 for nobody, as the platform's door answers. */
  scope(c: C<E>, options?: ScopeStubOptions): Promise<ScopeStub>;
  /** The caller's stub on a child of the routed scope; the host judges the link. 401 for nobody. */
  child(c: C<E>, childScopeId: string, options?: ScopeStubOptions): Promise<ScopeStub>;
  /** The caller's files on this scope. Each verb is one call to the platform. 401 for nobody. */
  attachments(c: C<E>): Promise<ScopeAttachments>;
  /** One scope-store call as the signed-in caller (K-64), as the platform's door makes it. */
  storeCall(c: C<E>, call: DoorStoreCall): Promise<unknown>;
  /** Call another app of the tenant, or a contract this app uses (D-89), as the signed-in person (#3161). */
  peerAs<O = unknown>(
    c: C<E>,
    vertical: PeerTarget,
    operation: string,
    input?: unknown,
    options?: { scope?: readonly string[]; scopeId?: ScopeId; idempotencyKey?: string },
  ): Promise<O>;
  /**
   * What the platform answers a route about its own scope, through the door handle: the platform's
   * calls a worker makes with `listBindings` and its kin, which a routes facet cannot make itself.
   * Tenant and scope are the routed ones; an argument naming either is refused.
   */
  readonly platform: RoutesFacetPlatform<E>;
  /** The signed-in caller bound in this scope, or null for nobody. */
  caller(c: C<E>): Promise<RoutesCaller | null>;
  /** Who the issuer says is signed in, bound here or not, or null. */
  subject(c: C<E>): Promise<Readonly<Record<string, unknown>> | null>;
  /** One of the app's service accounts on the routed scope, or null before its provision minted it. */
  service(c: C<E>, role: string, options?: ScopeStubOptions): Promise<{ principal: PrincipalId; scope: ScopeStub } | null>;
  /** The service accounts recorded for a scope of this tenant, role to principal, or null. */
  services(env: E, node: { readonly scopeId: ScopeId }): Promise<Readonly<Record<string, PrincipalId>> | null>;
  /** Every service account recorded for a scope of this tenant. */
  servicePrincipals(env: E, node: { readonly scopeId: ScopeId }): Promise<PrincipalId[]>;
  /** The declared settings of a scope of this tenant. */
  settings(env: E, node: { readonly scopeId: ScopeId }): Promise<Readonly<Record<string, string | undefined>>>;
  /** The live reads through the platform's live handle, where the routes facet has one. */
  liveReads(env: E): LiveReadSurface<Request, Response> | undefined;
  /** The routed scope's invite rows and the host's invite verbs. Each verb is one call to the platform. */
  inviteDesk(c: C<E>): Promise<DoorInviteDesk>;
}

/** `door.platform`: each call of `ROUTES_PLATFORM_CALLS`, typed as the helper of the same name answers it. */
export interface RoutesFacetPlatform<E extends RoutesFacetEnv> {
  listBindings(c: C<E>, options?: { health?: true; connections?: true }): Promise<ConnectionBindingsResult>;
  listOwnConnections(c: C<E>): Promise<{ connections: OwnConnectionSummary[] }>;
  syncConnections(c: C<E>, request: { provider: string; connectionId?: string }): Promise<ConnectionSyncResult>;
  requestCheckout(c: C<E>, request: Omit<z.input<typeof connectionCheckoutRequest>, 'tenantId' | 'scopeId'>): Promise<ConnectionCheckoutResult>;
  listConnectLinks(c: C<E>, request: Omit<ConnectLinkListRelayRequest, 'tenantId' | 'scopeId'>): Promise<ConnectLinkListRelayResult>;
  mailInAddress(c: C<E>): Promise<MailInAddress | null>;
  /** A short-lived read link for a proof the app's operation minted (`presignSourceItem`). */
  presignSourceItem(c: C<E>, request: Omit<SourceItemPresignRequest, 'tenantId' | 'scopeId'>): Promise<SourceItemPresignResult>;
  /** A task run on one item at the customer's storage (`processSourceItem`). */
  processSourceItem(c: C<E>, request: Omit<SourceItemProcessRequest, 'tenantId' | 'scopeId'>): Promise<SourceItemProcessResult>;
  /** One step of an upload straight to the customer's storage (`uploadSourceItem`): the steps' control calls only, never the file. */
  uploadSourceItem<S extends SourceUploadStep>(
    c: C<E>,
    step: S,
    request: Omit<SourceUploadRelayRequest<S>, 'tenantId' | 'scopeId'>,
  ): Promise<SourceUploadRelayResult<S>>;
}

/** What a routes module is handed in a routes facet. */
export interface RoutesFacetRoutes<E extends RoutesFacetEnv> {
  readonly door: RoutesFacetDoor<E>;
  /** The caller's scope stub, flagged as the generated entry's `stub(c)` is. 401 for nobody. */
  readonly stub: (c: C<E>) => Promise<ScopeStub>;
  readonly nodeFor: (req: Request, env?: E) => RoutesNode;
  /** Give a person the bootstrap shapes the app declares on a record, as the entry's does. */
  readonly grantDeclaredShape: (c: C<E>, entity: EntityRef, principal: PrincipalId) => Promise<void>;
}

/** What `routesThrough` needs besides the door handle. */
export interface RoutesThroughOptions<E extends RoutesFacetEnv> {
  /** The live reads over the live handle: `liveReadsThrough(env.SUBSTRAT_LIVE)` from the adapter. */
  readonly liveReads?: (env: E) => LiveReadSurface<Request, Response> | undefined;
}

/**
 * One platform call, as the routes ask it. A host older than the call has no verb `platform` and says
 * so as a validation failure; that is answered as what it is, a call this host cannot make yet.
 */
async function platformThrough<E extends RoutesFacetEnv>(
  call: <T>(c: C<E>, verb: RoutesDoorVerb, args: readonly unknown[]) => Promise<T>,
  c: C<E>,
  name: string,
  input: unknown,
): Promise<unknown> {
  try {
    return await call(c, 'platform', [name, input]);
  } catch (err) {
    if (err instanceof Error && err.message.includes("routes door: no verb 'platform'")) {
      throw substratError('unavailable', `${name} is not available on this host yet: it does not carry the platform calls a route can make`);
    }
    throw err;
  }
}

/** A request's facts for a call that has no request of its own (`services`), on `scope`. */
function factsFor(scope: ScopeId): RoutesRequest {
  return { url: 'https://routes.invalid/', method: 'GET', headers: [], scopeId: scope };
}

/** `door`, `stub`, `nodeFor` and `grantDeclaredShape` over the door handle in a routes facet's env. */
export function routesThrough<E extends RoutesFacetEnv>(options: RoutesThroughOptions<E> = {}): RoutesFacetRoutes<E> {
  const handle = (env: E): RoutesDoorHandle => env[ROUTES_FACET_DOOR_BINDING];
  const nodeFor = (req: Request): RoutesNode => routesNodeOf(req);
  const facts = (c: C<E>): RoutesRequest => routesRequestOf(c.req.raw, nodeFor(c.req.raw).scopeId);
  const call = async <T>(c: C<E>, verb: RoutesDoorVerb, args: readonly unknown[]): Promise<T> =>
    valueOf(await handle(c.env).call(facts(c), verb, args)) as T;

  const scope = async (c: C<E>, stubOptions: ScopeStubOptions = {}): Promise<ScopeStub> => {
    // Opened first, as the platform's door opens it: a person arriving is admitted, nobody is a 401 here
    // rather than at the first invoke.
    valueOf(await handle(c.env).scope(facts(c)));
    return stubOver(nodeFor(c.req.raw), (operation, input, o) => handle(c.env).invoke(facts(c), operation, input, o), stubOptions);
  };

  const door: RoutesFacetDoor<E> = {
    scope,
    child: async (c, childScopeId, stubOptions) => {
      await call(c, 'childScope', [childScopeId]);
      const { tenantId } = nodeFor(c.req.raw);
      return stubOver(
        { tenantId, scopeId: childScopeId },
        (operation, input, o) => handle(c.env).call(facts(c), 'childInvoke', [childScopeId, operation, input, o]),
        stubOptions,
      );
    },
    attachments: async (c) => {
      // Opened as the door opens the files: nobody is a 401 here.
      valueOf(await handle(c.env).scope(facts(c)));
      const files = Object.fromEntries(
        ROUTES_ATTACHMENT_VERBS.map((verb) => [verb, (...args: unknown[]) => call(c, 'attachments', [verb, ...args])]),
      );
      return files as unknown as ScopeAttachments;
    },
    storeCall: (c, storeCall) => call(c, 'storeCall', [storeCall]),
    peerAs: (c, vertical, operation, input, peerOptions) => call(c, 'peerAs', [vertical, operation, input, peerOptions]),
    platform: Object.fromEntries(
      ROUTES_PLATFORM_CALLS.map((name) => [
        name,
        name === 'uploadSourceItem'
          ? (c: C<E>, step: string, input?: object) => platformThrough(call, c, name, { ...input, step })
          : (c: C<E>, input?: unknown) => platformThrough(call, c, name, input),
      ]),
    ) as unknown as RoutesFacetPlatform<E>,
    caller: async (c) => valueOf(await handle(c.env).caller(facts(c))),
    subject: async (c) => valueOf(await handle(c.env).subject(facts(c))),
    service: async (c, role, stubOptions) => {
      const principal = await call<PrincipalId | null>(c, 'service', [role]);
      if (principal === null) return null;
      const scopeOf = stubOver(
        nodeFor(c.req.raw),
        (operation, input, o) => handle(c.env).call(facts(c), 'serviceInvoke', [role, operation, input, o]),
        stubOptions,
      );
      return { principal, scope: scopeOf };
    },
    services: async (env, node) => valueOf(await handle(env).call(factsFor(node.scopeId), 'services', [])) as Readonly<Record<string, PrincipalId>> | null,
    servicePrincipals: async (env, node) => valueOf(await handle(env).call(factsFor(node.scopeId), 'servicePrincipals', [])) as PrincipalId[],
    settings: async (env, node) => valueOf(await handle(env).settings(node.scopeId)),
    liveReads: (env) => options.liveReads?.(env),
    inviteDesk: async (c) => {
      const verb =
        (name: RoutesDeskVerb) =>
        (...args: unknown[]) =>
          call(c, 'inviteDesk', [name, ...args]);
      const directory = {
        listInvites: verb('listInvites'),
        legacyInviteCount: verb('legacyInviteCount'),
        createInvite: verb('createInvite'),
        inviteLink: verb('inviteLink'),
        revokeInvite: verb('revokeInvite'),
        inviteMatches: verb('inviteMatches'),
        claimInviteByCapability: verb('claimInviteByCapability'),
        claimInvite: verb('claimInvite'),
      };
      return {
        node: nodeFor(c.req.raw),
        directory,
        assignScopeRoleBounded: verb('assignScopeRoleBounded'),
        revokeScopeRole: verb('revokeScopeRole'),
        mintBecomeCapabilityBounded: verb('mintBecomeCapabilityBounded'),
        revokeBecomeCapability: verb('revokeBecomeCapability'),
        exchangeCapability: verb('exchangeCapability'),
      } as unknown as DoorInviteDesk;
    },
  };

  return {
    door,
    stub: (c) => scope(c, kickFlags((name, value) => c.header(name, value))),
    nodeFor,
    grantDeclaredShape: async (c, entity, principal) => {
      await call(c, 'grantDeclaredShape', [entity, principal]);
    },
  };
}

/** The app's own door hooks, as its door module names them today. Each is optional. */
export interface RoutesFacetHookImpls {
  readonly me?: (scope: ScopeStub, who: { node: RoutesHookNode; principal: string }) => Promise<Record<string, unknown>>;
  readonly admits?: (scope: ScopeStub) => Promise<boolean>;
  readonly onClaimed?: (scope: ScopeStub, who: { node: RoutesHookNode; principal: string; subject: Readonly<Record<string, unknown>> }) => Promise<void>;
  readonly send?: (scope: ScopeStub, invitation: Readonly<Record<string, unknown>>) => Promise<unknown>;
  readonly cancel?: (scope: ScopeStub, invitation: Readonly<Record<string, unknown>>) => Promise<unknown>;
  /** The world module's `build` (`WORLD.build`), run when the platform seats the world in a fresh scope. */
  readonly worldBuild?: SeedWorld['build'];
}

/**
 * The kernel's `WorldBuilder` over the target the platform handed: the personas it says are seated, each
 * one's principal, an invoke as one of them and the grant between two of them, each made back in the
 * script, where the platform's own builder refuses a `sub` it did not seat.
 */
function worldBuilderOver(target: RoutesWorldTarget, seated: RoutesWorldSeated): WorldBuilder {
  const principals = new Map(Object.entries(seated.principals));
  return {
    personas: seated.personas as unknown as readonly WorldPersona[],
    as: (sub) => {
      const principal = principals.get(sub);
      if (principal === undefined) throw new Error(`seed world: no persona '${sub}' is seated in this scope`);
      return {
        principal: principal as PrincipalId,
        invoke: async <O = unknown>(operation: string, input?: unknown) => valueOf(await target.invoke(sub, operation, input)) as O,
      };
    },
    grantShape: async (input) => {
      valueOf(await target.grantShape({ ...input, permissions: [...input.permissions] }));
    },
  };
}

/**
 * The app's door hooks as the routes facet's `RoutesHooks` entrypoint serves them: each over a stub
 * that invokes back through the scope the platform's door opened, its answer or refusal in the wire
 * form. A hook the app does not name answers as the door does without one: `{}`, no admission, nothing.
 */
export function routesFacetHooks(impls: RoutesFacetHookImpls): RoutesHooksHandle {
  const over = (target: RoutesScopeTarget, node: RoutesHookNode) => stubOver(node, (operation, input, o) => target.invoke(operation, input, o));
  const answer = async <T>(fn: () => Promise<T>): Promise<RoutesAnswer<T>> => {
    try {
      return { ok: true, value: await fn() };
    } catch (err) {
      return refusalOf(err);
    }
  };
  return {
    me: (target, who) => answer(async () => (impls.me ? impls.me(over(target, who.node), who) : {})),
    admits: (target, node) => answer(async () => (impls.admits ? (await impls.admits(over(target, node))) === true : false)),
    onClaimed: (target, who) =>
      answer(async () => {
        await impls.onClaimed?.(over(target, who.node), who);
        return null;
      }),
    send: (target, node, invitation) => answer(async () => (impls.send ? impls.send(over(target, node), invitation) : null)),
    cancel: (target, node, invitation) => answer(async () => (impls.cancel ? impls.cancel(over(target, node), invitation) : null)),
    worldBuild: (target, seated) =>
      answer(async () => {
        // Asked only where the entry's declaration says the world has a build: a facet without one is not
        // the facet that declaration was made with, and answering success would seat a world with no records.
        if (!impls.worldBuild) {
          throw substratError('precondition_failed', 'seed world: the entry declares a world build, and this routes facet carries none; package the facet from the same world module');
        }
        await impls.worldBuild(worldBuilderOver(target, seated));
        return null;
      }),
  };
}

function problemAnswer(body: Problem, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status: body.status, headers: { 'content-type': PROBLEM_CONTENT_TYPE, ...headers } });
}

/**
 * The routes facet's app: the routes module mounted over `routesThrough`. A request no route matched
 * answers marked `ROUTES_UNMATCHED_HEADER` with the request's body unread, so the dispatcher hands both
 * on; a throw answers its problem document, an HTTP refusal with its own status.
 */
export function routesFacetApp<E extends RoutesFacetEnv>(
  mount: (app: Hono<{ Bindings: E }>, routes: RoutesFacetRoutes<E>) => void,
  options: RoutesThroughOptions<E> = {},
): Hono<{ Bindings: E }> {
  const app = new Hono<{ Bindings: E }>();
  mount(app, routesThrough(options));
  // No route of the app's: the request's body goes back unread, for the platform's routes to read. Not
  // a refusal, so no problem document: the dispatcher reads the marker and nothing else of it.
  app.notFound((c) => new Response(c.req.raw.body, { headers: { [ROUTES_UNMATCHED_HEADER]: '1' } }));
  // As the script's `problemResponse` answers: the path it answers for, and the request's id, which the
  // dispatcher hands on (`REQUEST_ID_HEADER`), so a caller can quote the request the dashboard opens.
  app.onError((err, c) => {
    const problem = err instanceof HTTPException ? problemForStatus(err.status, err.message) : toProblem(err);
    const requestId = c.req.header(REQUEST_ID_HEADER);
    return problemAnswer({ ...problem, instance: c.req.path, ...(requestId ? { requestId } : {}) });
  });
  return app;
}
