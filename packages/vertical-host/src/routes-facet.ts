/**
 * 25d, alternative A (`docs/architecture/scope-facets.md` §9): the routes side. An app's routes module,
 * loaded in an isolate of its own, keeps the API it is written against today (`door`, `stub`,
 * `nodeFor`), and this is what answers it there: each call goes to the platform's door handle
 * (`SUBSTRAT_DOOR`) with the request's facts, and comes back as data or as the refusal it was.
 *
 * It imports no host and no door, and nothing of `cloudflare:workers`, so a routes facet's bundle
 * carries none of them. Not yet here: `door.child`, `attachments`, `storeCall`, `peerAs`, `service`,
 * `services`, `inviteDesk` and `grantDeclaredShape`, and the door hooks.
 */
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { fromWireFailure, PROBLEM_CONTENT_TYPE, problemForStatus, toProblem, type Problem, type ScopeId } from '@substrat-run/contracts';
import type { InvokeOptions, LiveReadSurface, ScopeStub, ScopeStubOptions } from '@substrat-run/kernel';
import { kickFlags } from './kick-flags.js';
import {
  ROUTES_FACET_DOOR_BINDING,
  ROUTES_NODE_HEADER,
  ROUTES_UNMATCHED_HEADER,
  routesNode,
  routesRequestOf,
  type RoutesAnswer,
  type RoutesCaller,
  type RoutesDoorHandle,
  type RoutesNode,
} from './routes-wire.js';

export {
  ROUTES_FACET_DOOR_BINDING,
  ROUTES_NODE_HEADER,
  ROUTES_UNMATCHED_HEADER,
  type RoutesCaller,
  type RoutesDoorHandle,
  type RoutesNode,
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

/** A refusal the handle answered, thrown again as it was thrown there. */
function thrownFrom(answer: Extract<RoutesAnswer<unknown>, { ok: false }>): Error {
  if (answer.status !== undefined) return new HTTPException(answer.status as ContentfulStatusCode, { message: answer.failure.message });
  return fromWireFailure(answer.failure);
}

function valueOf<T>(answer: RoutesAnswer<T>): T {
  if (!answer.ok) throw thrownFrom(answer);
  return answer.value;
}

/** The door a route is handed in a routes facet: the part of the platform's door built so far. */
export interface RoutesFacetDoor<E extends RoutesFacetEnv> {
  /** The caller's scope stub. 401 for nobody, as the platform's door answers. */
  scope(c: C<E>, options?: ScopeStubOptions): Promise<ScopeStub>;
  /** The signed-in caller bound in this scope, or null for nobody. */
  caller(c: C<E>): Promise<RoutesCaller | null>;
  /** Who the issuer says is signed in, bound here or not, or null. */
  subject(c: C<E>): Promise<Readonly<Record<string, unknown>> | null>;
  /** The declared settings of a scope of this tenant. */
  settings(env: E, node: { readonly scopeId: ScopeId }): Promise<Readonly<Record<string, string | undefined>>>;
  /** The live reads through the platform's live handle, where the routes facet has one. */
  liveReads(env: E): LiveReadSurface<Request, Response> | undefined;
}

/** What a routes module is handed in a routes facet. */
export interface RoutesFacetRoutes<E extends RoutesFacetEnv> {
  readonly door: RoutesFacetDoor<E>;
  /** The caller's scope stub, flagged as the generated entry's `stub(c)` is. 401 for nobody. */
  readonly stub: (c: C<E>) => Promise<ScopeStub>;
  readonly nodeFor: (req: Request, env?: E) => RoutesNode;
}

/** What `routesThrough` needs besides the door handle. */
export interface RoutesThroughOptions<E extends RoutesFacetEnv> {
  /** The live reads over the live handle: `liveReadsThrough(env.SUBSTRAT_LIVE)` from the adapter. */
  readonly liveReads?: (env: E) => LiveReadSurface<Request, Response> | undefined;
}

/** `door`, `stub` and `nodeFor` over the door handle in a routes facet's env. */
export function routesThrough<E extends RoutesFacetEnv>(options: RoutesThroughOptions<E> = {}): RoutesFacetRoutes<E> {
  const handle = (env: E): RoutesDoorHandle => env[ROUTES_FACET_DOOR_BINDING];
  const nodeFor = (req: Request): RoutesNode => routesNodeOf(req);

  const scope = async (c: C<E>, stubOptions: ScopeStubOptions = {}): Promise<ScopeStub> => {
    const node = nodeFor(c.req.raw);
    // Opened first, as the platform's door opens it: a person arriving is admitted, nobody is a 401 here
    // rather than at the first invoke.
    valueOf(await handle(c.env).scope(routesRequestOf(c.req.raw, node.scopeId)));
    return {
      tenantId: node.tenantId,
      scopeId: node.scopeId,
      subjectKind: 'principal',
      invoke: async <O = unknown, I = unknown>(operation: string, input?: I, invokeOptions: InvokeOptions = {}): Promise<O> => {
        const answer = await handle(c.env).invoke(routesRequestOf(c.req.raw, node.scopeId), operation, input, {
          ...(invokeOptions.ifMatch !== undefined ? { ifMatch: invokeOptions.ifMatch } : {}),
          ...(invokeOptions.idempotencyKey !== undefined ? { idempotencyKey: invokeOptions.idempotencyKey } : {}),
        });
        if (!answer.ok) throw thrownFrom(answer);
        const notes = answer.notes;
        if (notes?.platformRequests !== undefined) stubOptions.onPlatformRequests?.(1, notes.platformRequests);
        if (notes?.exportedEvents) stubOptions.onExportedEvents?.(1);
        if (notes !== undefined && 'entityVersion' in notes) invokeOptions.onEntityVersion?.(notes.entityVersion ?? null);
        if (notes?.replayed) invokeOptions.onIdempotentReplay?.();
        return answer.value as O;
      },
    };
  };

  const door: RoutesFacetDoor<E> = {
    scope,
    caller: async (c) => valueOf(await handle(c.env).caller(routesRequestOf(c.req.raw, nodeFor(c.req.raw).scopeId))),
    subject: async (c) => valueOf(await handle(c.env).subject(routesRequestOf(c.req.raw, nodeFor(c.req.raw).scopeId))),
    settings: async (env, node) => valueOf(await handle(env).settings(node.scopeId)),
    liveReads: (env) => options.liveReads?.(env),
  };

  return {
    door,
    stub: (c) => scope(c, kickFlags((name, value) => c.header(name, value))),
    nodeFor,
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
  app.onError((err) => (err instanceof HTTPException ? problemAnswer(problemForStatus(err.status, err.message)) : problemAnswer(toProblem(err))));
  return app;
}
