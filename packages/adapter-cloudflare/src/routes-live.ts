/**
 * 25d, alternative A (`docs/architecture/scope-facets.md` §9): a live read asked from an app's routes
 * in an isolate the platform loads. This half runs on the routes side and imports no host, so a
 * routes facet's bundle carries it alone (`@substrat-run/adapter-cloudflare/routes-facet`).
 *
 * The handle is a fetcher, not an RPC method: workerd cannot serialize a WebSocket across RPC
 * (`DataCloneError`), while a `101` and its socket pass a service fetch both ways
 * (`scope-facets/routes-isolate.test.ts`). So `liveReadsThrough` keeps the app's API,
 * `live.subscribe({ … })`, and turns the call into that fetch: the upgrade request as it came, with
 * the ask in one header the platform's side reads and removes.
 *
 * The ask names the scope, the principal, the narrowing and the expiry, all the app's own resolution
 * of its session, as `LiveReadSurface.subscribe` takes them today. It names no tenant: the handle's
 * props carry the one the router asserted, and a `tenantId` the app passes is not sent.
 */
import { WorkerEntrypoint } from 'cloudflare:workers';
import { entityRef, permissionKey, principalId, scopeId, z, type ScopeId, type PrincipalId } from '@substrat-run/contracts';
import {
  checkedWithin,
  isCheckedWithin,
  isVouchedWithin,
  vouchedWithin,
  type CheckedWithin,
  type LiveReadSurface,
  type VouchedWithin,
} from '@substrat-run/kernel';
import type { EntityRef } from '@substrat-run/contracts';

/** The header the ask travels in, from the routes side to the platform's handle. */
export const ROUTES_LIVE_ASK_HEADER = 'x-substrat-routes-live';

const liveWithinWire = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('entity'), entity: entityRef }).strict(),
  z.object({ kind: z.literal('vouched'), entity: entityRef, because: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('checked'), entity: entityRef, permission: permissionKey }).strict(),
]);

/** What the routes side asks for, as it travels. */
export const routesLiveAsk = z
  .object({
    scopeId,
    principal: principalId,
    within: liveWithinWire.optional(),
    expiresAt: z.string().min(1).optional(),
  })
  .strict();
export type RoutesLiveAsk = z.infer<typeof routesLiveAsk>;

type Within = EntityRef | VouchedWithin | CheckedWithin;

/** A `within` as it travels: its kind said in the open, since a brand does not survive a header. */
function withinToWire(within: Within): z.infer<typeof liveWithinWire> {
  if (isVouchedWithin(within)) return { kind: 'vouched', entity: within.entity, because: within.because };
  if (isCheckedWithin(within)) return { kind: 'checked', entity: within.entity, permission: within.permission };
  return { kind: 'entity', entity: { entityType: within.entityType, entityId: within.entityId } };
}

/** The `within` the platform hands its host, built again by the kernel's own constructors. */
export function withinFromWire(wire: z.infer<typeof liveWithinWire> | undefined): Within | undefined {
  if (!wire) return undefined;
  if (wire.kind === 'vouched') return vouchedWithin(wire.entity, { because: wire.because });
  if (wire.kind === 'checked') return checkedWithin(wire.entity, wire.permission);
  return wire.entity;
}

/** A fetcher: the handle the platform puts in the routes facet's env. */
export interface RoutesLiveHandle {
  fetch(request: Request): Promise<Response>;
}

/**
 * The live-read surface a route sees, over the platform's handle. `subscribe` answers what the
 * platform's host answers (a `101` with its socket, or a refusal), through the handle's fetch.
 */
export function liveReadsThrough(handle: RoutesLiveHandle): LiveReadSurface<Request, Response> {
  return {
    subscribe: async ({ scopeId: scope, principal, request, within, expiresAt }) => {
      const ask: RoutesLiveAsk = {
        scopeId: scope,
        principal,
        ...(within ? { within: withinToWire(within) } : {}),
        ...(expiresAt ? { expiresAt } : {}),
      };
      const headers = new Headers(request.headers);
      // A header value is a ByteString, and a reason or an entity id is free text: encoded, as the
      // host's own live header is (`encodeLiveWithin`), so a character past U+00FF crosses intact.
      headers.set(ROUTES_LIVE_ASK_HEADER, encodeURIComponent(JSON.stringify(ask)));
      return handle.fetch(new Request(request.url, { method: 'GET', headers }));
    },
  };
}

/**
 * The ask on a request that reached the platform's handle, and the request without it. Null for a
 * request that carries none or a malformed one, which the handle refuses.
 */
export function readRoutesLiveAsk(
  request: Request,
): { scopeId: ScopeId; principal: PrincipalId; within: Within | undefined; expiresAt: string | undefined; request: Request } | null {
  const raw = request.headers.get(ROUTES_LIVE_ASK_HEADER);
  if (raw === null) return null;
  let parsed: RoutesLiveAsk;
  try {
    parsed = routesLiveAsk.parse(JSON.parse(decodeURIComponent(raw)));
  } catch {
    return null;
  }
  const headers = new Headers(request.headers);
  headers.delete(ROUTES_LIVE_ASK_HEADER);
  return {
    scopeId: parsed.scopeId,
    principal: parsed.principal,
    within: withinFromWire(parsed.within),
    expiresAt: parsed.expiresAt,
    request: new Request(request.url, { method: 'GET', headers }),
  };
}

/** The name of a routes facet's entrypoint that serves the app's door hooks. */
export const ROUTES_FACET_HOOKS_ENTRYPOINT = 'RoutesHooks';

/**
 * The door hooks as the routes side serves them: vertical-host's `routesFacetHooks` over the app's own
 * hooks. Known here by name only; each takes the scope target and what the hook is told, and answers a
 * `RoutesAnswer`.
 */
export interface RoutesHooksLike {
  me(scope: unknown, who: unknown): Promise<unknown>;
  admits(scope: unknown, node: unknown): Promise<unknown>;
  onClaimed(scope: unknown, who: unknown): Promise<unknown>;
  send(scope: unknown, node: unknown, invitation: unknown): Promise<unknown>;
  cancel(scope: unknown, node: unknown, invitation: unknown): Promise<unknown>;
  /** The world module's `build`, over the world the platform is seating (25d A). */
  worldBuild(world: unknown, seated: unknown): Promise<unknown>;
}

/** The name of a routes facet's entrypoint that serves the app's own connectors, in an isolate of their own (D-91). */
export const ROUTES_FACET_CONNECTORS_ENTRYPOINT = 'ConnectorCalls';

/** The app's connector code as its isolate serves it: vertical-host's `connectorFacetCalls`, known here by name only. */
export interface ConnectorCallsLike {
  call(target: unknown, request: unknown): Promise<unknown>;
}

/** The `ConnectorCalls` entrypoint; `defineConnectorCalls` binds it to the app's connectors. */
export abstract class ConnectorCallsEntrypoint extends WorkerEntrypoint implements ConnectorCallsLike {
  protected abstract calls(): ConnectorCallsLike;
  call(target: unknown, request: unknown): Promise<unknown> {
    return this.calls().call(target, request);
  }
}

/** The facet's `ConnectorCalls` entrypoint over the app's connectors: export it from the routes module under that name. */
export function defineConnectorCalls(calls: ConnectorCallsLike): typeof ConnectorCallsEntrypoint {
  return class ConnectorCalls extends ConnectorCallsEntrypoint {
    protected calls(): ConnectorCallsLike {
      return calls;
    }
  };
}

/** The `RoutesHooks` entrypoint's methods; `defineRoutesHooks` binds them to the app's hooks. */
export abstract class RoutesHooksEntrypoint extends WorkerEntrypoint implements RoutesHooksLike {
  protected abstract hooks(): RoutesHooksLike;
  me(scope: unknown, who: unknown): Promise<unknown> {
    return this.hooks().me(scope, who);
  }
  admits(scope: unknown, node: unknown): Promise<unknown> {
    return this.hooks().admits(scope, node);
  }
  onClaimed(scope: unknown, who: unknown): Promise<unknown> {
    return this.hooks().onClaimed(scope, who);
  }
  send(scope: unknown, node: unknown, invitation: unknown): Promise<unknown> {
    return this.hooks().send(scope, node, invitation);
  }
  cancel(scope: unknown, node: unknown, invitation: unknown): Promise<unknown> {
    return this.hooks().cancel(scope, node, invitation);
  }
  worldBuild(world: unknown, seated: unknown): Promise<unknown> {
    return this.hooks().worldBuild(world, seated);
  }
}

/**
 * The routes facet's `RoutesHooks` entrypoint: export it from the routes module under that name, and the
 * platform's door calls the app's hooks through it (`loadRoutesFacetHooks`). The scope each is handed
 * is an RPC target the platform made for that call.
 */
export function defineRoutesHooks(hooks: RoutesHooksLike): typeof RoutesHooksEntrypoint {
  return class RoutesHooks extends RoutesHooksEntrypoint {
    protected hooks(): RoutesHooksLike {
      return hooks;
    }
  };
}
