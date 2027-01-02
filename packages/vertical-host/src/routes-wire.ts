/**
 * 25d, alternative A (`docs/architecture/scope-facets.md` §9): what crosses between an app's routes,
 * loaded in an isolate of their own, and the platform's door in the script's isolate. Both sides
 * import this; it imports no host, no door and nothing of `cloudflare:workers`.
 *
 * A route's `door.scope(c)` and `stub(c)` take a Hono context, which does not cross RPC, and a
 * `ScopeStub` the host made is not a value RPC can carry either. So the routes side sends the
 * request's facts (its URL, method and headers) and the scope it names, and the platform's door
 * answers data: an operation's output, the caller, the settings. A refusal travels as its wire form
 * (`toWireFailure`), and a refusal the door raised as an HTTP status keeps that status.
 *
 * The tenant is never sent. The door handle's props pin it, and the scope the routes name is the
 * platform host's to refuse when it is not that tenant's.
 */
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { fromWireFailure, scopeId, tenantId, toWireFailure, wireFailure, z, type EntityRef, type ScopeId, type TenantId, type WireFailure } from '@substrat-run/contracts';

/** The name the door handle has in a routes facet's env. */
export const ROUTES_FACET_DOOR_BINDING = 'SUBSTRAT_DOOR';

// The dispatcher's names and its header rule, shared with the platform's own routes module.
export {
  ROUTES_KEPT_PLATFORM_HEADERS,
  ROUTES_NODE_HEADER,
  ROUTES_UNMATCHED_HEADER,
  withoutPlatformHeaders,
} from '@substrat-run/contracts/routes-dispatch';
import { withoutPlatformHeaders } from '@substrat-run/contracts/routes-dispatch';

/** The node a routes facet's request is for, as the dispatcher wrote it. */
export const routesNode = z.strictObject({ tenantId, scopeId });
export type RoutesNode = z.infer<typeof routesNode>;

/** The request a route asks the door about: its facts, never its body, and the scope it names. */
export const routesRequest = z.strictObject({
  url: z.string().url(),
  method: z.string().min(1),
  headers: z.array(z.tuple([z.string(), z.string()])),
  scopeId,
});
export type RoutesRequest = z.infer<typeof routesRequest>;

/** A request's facts for the door, on the scope `scope`. */
export function routesRequestOf(request: Request, scope: ScopeId): RoutesRequest {
  const headers: [string, string][] = [];
  withoutPlatformHeaders(request.headers).forEach((value, name) => headers.push([name, value]));
  return { url: request.url, method: request.method, headers, scopeId: scope };
}

/** What an invoke through the door asks besides the operation and its input. */
export const routesInvokeOptions = z.strictObject({
  ifMatch: z.string().optional(),
  idempotencyKey: z.string().optional(),
});
export type RoutesInvokeOptions = z.infer<typeof routesInvokeOptions>;

/**
 * What the stub's observers saw, carried back so the routes side can flag its own response as the
 * generated entry's `stub(c)` does (`kickFlags`), and call a route's own observers.
 */
export interface RoutesNotes {
  /** The scope the committed operation enqueued platform requests in. */
  readonly platformRequests?: ScopeId;
  /** The operation committed events this deployment exports. */
  readonly exportedEvents?: true;
  /** The entity version the operation reported, when it reported one. */
  readonly entityVersion?: string | null;
  /** The answer was a replay of an earlier call with the same idempotency key. */
  readonly replayed?: true;
}

/** A door answer: the value, or the refusal in its wire form with the HTTP status the door raised. */
export type RoutesAnswer<T> =
  | { readonly ok: true; readonly value: T; readonly notes?: RoutesNotes }
  | { readonly ok: false; readonly failure: WireFailure; readonly status?: number };

/** A throw as an answer: its wire form, and the HTTP status when it was raised as one. */
export function refusalOf(err: unknown): Extract<RoutesAnswer<never>, { ok: false }> {
  const failure = toWireFailure(err);
  return err instanceof HTTPException ? { ok: false, failure, status: err.status } : { ok: false, failure };
}

/** A refusal thrown again as it was thrown on the other side. */
export function thrownFrom(answer: Extract<RoutesAnswer<unknown>, { ok: false }>): Error {
  if (answer.status !== undefined) return new HTTPException(answer.status as ContentfulStatusCode, { message: answer.failure.message });
  return fromWireFailure(answer.failure);
}

/** An answer's value, or its refusal thrown. */
export function valueOf<T>(answer: RoutesAnswer<T>): T {
  if (!answer.ok) throw thrownFrom(answer);
  return answer.value;
}

/** A refusal's wire form, read back. A malformed one is refused as malformed. */
export const routesFailure = z.strictObject({ ok: z.literal(false), failure: wireFailure, status: z.number().int().optional() });

/** The caller as the door answers it: who `door.scope(c)` acts as, in plain data. */
export interface RoutesCaller {
  readonly node: { readonly tenantId: TenantId; readonly scopeId: ScopeId };
  readonly principal: string;
  readonly subject: Readonly<Record<string, unknown>>;
  readonly expiresAt?: string;
}

/**
 * The door handle's RPC surface, as the routes side calls it. Each call names the request it is
 * made for; the tenant is the handle's own.
 */
export interface RoutesDoorHandle {
  /** Open the caller's scope as the platform's door does (`door.scope`): arrival admitted, 401 for nobody. */
  scope(request: RoutesRequest): Promise<RoutesAnswer<null>>;
  invoke(request: RoutesRequest, operation: string, input: unknown, options: RoutesInvokeOptions): Promise<RoutesAnswer<unknown>>;
  caller(request: RoutesRequest): Promise<RoutesAnswer<RoutesCaller | null>>;
  subject(request: RoutesRequest): Promise<RoutesAnswer<Readonly<Record<string, unknown>> | null>>;
  /** The declared settings of `scope`, a scope of the handle's tenant. Asked with no request, as `door.settings` is. */
  settings(scope: ScopeId): Promise<RoutesAnswer<Readonly<Record<string, string | undefined>>>>;
  /**
   * The rest of the door, each by its verb (`ROUTES_DOOR_VERBS`): the arguments are the door
   * method's after its context, as the routes side's `door` takes them.
   */
  call(request: RoutesRequest, verb: RoutesDoorVerb, args: readonly unknown[]): Promise<RoutesAnswer<unknown>>;
}

/**
 * The door's methods past the ones the handle names, answered by `call`. `childInvoke` and
 * `serviceInvoke` are an invoke on the stub `child` and `service` hand a route; `childScope` opens
 * the child as `door.child` does.
 */
export const ROUTES_DOOR_VERBS = [
  'childScope',
  'childInvoke',
  'attachments',
  'storeCall',
  'peerAs',
  'service',
  'serviceInvoke',
  'services',
  'servicePrincipals',
  'inviteDesk',
  'grantDeclaredShape',
  'platform',
] as const;
export type RoutesDoorVerb = (typeof ROUTES_DOOR_VERBS)[number];

/**
 * The platform calls a route may ask of the door handle (`platform`, `routes-platform.ts`): a fixed list,
 * never a path or a URL. Each is one the vertical's own worker makes with the same helper.
 */
export const ROUTES_PLATFORM_CALLS = [
  'listBindings',
  'listOwnConnections',
  'syncConnections',
  'requestCheckout',
  'listConnectLinks',
  'mailInAddress',
  'presignSourceItem',
  'processSourceItem',
  'uploadSourceItem',
] as const;
export type RoutesPlatformCall = (typeof ROUTES_PLATFORM_CALLS)[number];
/** The most a platform call's arguments may be: counted in characters (JSON string units, `JSON.stringify(args).length`), not bytes, so a multi-byte name counts once. Small control data, never a file. */
export const ROUTES_PLATFORM_MAX_ARGS_CHARS = 64 * 1024;
/** The most an upload step's arguments may be, counted in characters like the one above: a completion may report 10 000 ETags (`SOURCE_UPLOAD_BODY_MAX_BYTES` and its margin). Still control data, never the file. */
export const ROUTES_PLATFORM_UPLOAD_ARGS_MAX_CHARS = 1024 * 1024 + 16 * 1024;

/** The caller's files: the verbs of `ScopeAttachments` a route may ask. */
export const ROUTES_ATTACHMENT_VERBS = ['upload', 'list', 'open', 'openStream', 'remove', 'search'] as const;
export type RoutesAttachmentVerb = (typeof ROUTES_ATTACHMENT_VERBS)[number];

/** The invite desk: its directory's verbs and the host's, as `DoorInviteDesk` holds them. */
export const ROUTES_DESK_DIRECTORY_VERBS = [
  'listInvites',
  'legacyInviteCount',
  'createInvite',
  'inviteLink',
  'revokeInvite',
  'inviteMatches',
  'claimInviteByCapability',
  'claimInvite',
] as const;
export const ROUTES_DESK_HOST_VERBS = [
  'assignScopeRoleBounded',
  'revokeScopeRole',
  'mintBecomeCapabilityBounded',
  'revokeBecomeCapability',
  'exchangeCapability',
] as const;
export type RoutesDeskVerb = (typeof ROUTES_DESK_DIRECTORY_VERBS)[number] | (typeof ROUTES_DESK_HOST_VERBS)[number];

/** A scope the platform's door opened, handed to a door hook in the routes isolate: an invoke, made back here. */
export interface RoutesScopeTarget {
  invoke(operation: string, input: unknown, options: RoutesInvokeOptions): Promise<RoutesAnswer<unknown>>;
}

/**
 * The sample world the platform is seating, handed to the world's `build` in the routes isolate (25d A):
 * an invoke as one of the personas seated there, and the bootstrap grant of a declared shape from one
 * seated persona to another. A `sub` not seated here is refused, as the kernel's builder refuses it.
 */
export interface RoutesWorldTarget {
  invoke(sub: string, operation: string, input: unknown): Promise<RoutesAnswer<unknown>>;
  grantShape(input: { to: string; entity: EntityRef; permissions: readonly string[]; grantedBy: string }): Promise<RoutesAnswer<null>>;
}

/** Who `build` is told is seated: the personas, as data, and each one's principal. */
export interface RoutesWorldSeated {
  readonly personas: readonly Readonly<Record<string, unknown>>[];
  readonly principals: Readonly<Record<string, string>>;
}

/** A node, as the hooks are told it. */
export interface RoutesHookNode {
  readonly tenantId: string;
  readonly scopeId: string;
}

/**
 * The door hooks as the routes facet serves them (its `RoutesHooks` entrypoint): the app's own `me`,
 * `admits`, `ownerClaim.onClaimed` and `invites.send` and `cancel`, each with the scope the platform's
 * door opened for the caller.
 */
export interface RoutesHooksHandle {
  me(scope: RoutesScopeTarget, who: { node: RoutesHookNode; principal: string }): Promise<RoutesAnswer<Record<string, unknown>>>;
  admits(scope: RoutesScopeTarget, node: RoutesHookNode): Promise<RoutesAnswer<boolean>>;
  onClaimed(
    scope: RoutesScopeTarget,
    who: { node: RoutesHookNode; principal: string; subject: Readonly<Record<string, unknown>> },
  ): Promise<RoutesAnswer<null>>;
  send(scope: RoutesScopeTarget, node: RoutesHookNode, invitation: Readonly<Record<string, unknown>>): Promise<RoutesAnswer<unknown>>;
  cancel(scope: RoutesScopeTarget, node: RoutesHookNode, invitation: Readonly<Record<string, unknown>>): Promise<RoutesAnswer<unknown>>;
  /** The world module's `build`, over the world the platform is seating. An app with none answers `null`. */
  worldBuild(world: RoutesWorldTarget, seated: RoutesWorldSeated): Promise<RoutesAnswer<null>>;
}
