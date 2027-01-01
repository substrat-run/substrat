/**
 * 25d, alternative A (`docs/architecture/scope-facets.md` §9): the calls an app's routes make of the
 * platform that are not the door's, answered in the script. A routes facet has no network and no
 * `CONTROL_PLANE_URL`, so `door.platform.listBindings(c)` and its kin go to the door handle like every
 * other call, and the handle's script makes the one `fetch` the vertical's own worker would make.
 *
 * THIS IS THE ONE PLACE THE CALL IS MADE. Each verb is the existing helper (`connections.ts`,
 * `mail-in.ts`, `connect-link.ts`) over arguments built here, so that if the call has to be made some
 * other way, only `platformCall` moves.
 *
 * What it holds, whatever the routes send:
 * - tenant is the handle's, pinned by the platform when it made the handle; scope is the routed one
 *   the request's facts name. The handle cannot compare it with a scope the platform pinned, because it holds
 *   only the tenant (the facts are the facet's own, as for every call on this handle); the relay does, holding
 *   the scope to the one the dispatch proves for this request: it admits that scope, and, by the relay's existing policy,
 *   an active sibling scope of the same tenant and app for a proven caller; any other scope is refused. Neither is read from the call's own arguments: a call that names a
 *   `tenantId` or a `scopeId` is refused, not overridden.
 * - the list of calls is fixed (`ROUTES_PLATFORM_CALLS`), each with a strict schema; there is no path
 *   and no URL to name.
 * - the arguments are bounded, and the answer is what the platform's own schema admits.
 * - it sends no credential. The platform takes the call from the caller the dispatch proves (K-58), and
 *   a call it cannot prove is refused. Whether the one this script makes is proven is the platform's to
 *   say, not this file's.
 *
 * Imports no `cloudflare:workers`; the routes side imports none of this (it would carry the platform's
 * paths into every app's bundle, which `substrat push` refuses).
 */
import {
  codeForRefusalStatus,
  connectionBindingsRequest,
  connectionCheckoutRequest,
  connectionSyncRequest,
  connectLinkListRelayRequest,
  sourceItemPresignRequest,
  sourceItemProcessRequest,
  sourceUploadRelayRequest,
  sourceUploadStep,
  substratError,
  z,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { ConnectionRequestError, listBindings, listOwnConnections, presignSourceItem, processSourceItem, requestCheckout, syncConnections, uploadSourceItem } from './connections.js';
import { ConnectLinkRequestError, listConnectLinks } from './connect-link.js';
import { MailInAddressError, mailInAddress } from './mail-in.js';
import { ROUTES_PLATFORM_CALLS, ROUTES_PLATFORM_MAX_ARGS_CHARS, ROUTES_PLATFORM_UPLOAD_ARGS_MAX_CHARS, type RoutesPlatformCall } from './routes-wire.js';

/** What the handle's script holds: where the platform is, as the vertical's own worker has it. */
export interface RoutesPlatformEnv {
  readonly CONTROL_PLANE_URL?: string;
  /** Tests: the `fetch` the call is made with. Never set by a deployment. */
  readonly fetchImpl?: typeof fetch;
}

/** The arguments of a call as the routes wrote them, never holding the tenant or the scope. */
function inputOf<S extends { parse(value: unknown): unknown }>(schema: S, value: unknown): ReturnType<S['parse']> {
  const parsed = (schema as unknown as { safeParse(v: unknown): { success: boolean; data?: unknown } }).safeParse(value ?? {});
  if (!parsed.success) throw substratError('validation_failed', 'routes door: the arguments of a platform call are not what it takes');
  return parsed.data as ReturnType<S['parse']>;
}

const noInput = z.strictObject({});
const NO_NODE = { tenantId: true, scopeId: true } as const;
const bindingsInput = connectionBindingsRequest.omit(NO_NODE).strict();
const syncInput = connectionSyncRequest.omit(NO_NODE).strict();
const checkoutInput = connectionCheckoutRequest.omit(NO_NODE).strict();
const connectLinksInput = connectLinkListRelayRequest.omit(NO_NODE).strict();
const presignInput = sourceItemPresignRequest.omit(NO_NODE).strict();
const processInput = sourceItemProcessRequest.omit(NO_NODE).strict();
/** An upload step's arguments: `step` names one of five, and the rest is that step's own request. */
const uploadInput = z.object({ step: sourceUploadStep }).passthrough();
const SOURCE_CALLS: ReadonlySet<string> = new Set(['presignSourceItem', 'processSourceItem', 'uploadSourceItem']);

/**
 * The platform's refusal, as the refusal the routes' own `door` calls raise. A source call's refusal
 * carries its code and `source_*` reason alone, in fixed words: never the platform's detail text, which
 * could name a link or an item.
 */
function refusedAs(err: unknown, source: boolean): never {
  if (err instanceof ConnectionRequestError || err instanceof ConnectLinkRequestError || err instanceof MailInAddressError) {
    if (!source || !(err instanceof ConnectionRequestError)) throw substratError(codeForRefusalStatus(err.status) ?? 'unavailable', err.message);
    // A source call answers as from a worker: the code the platform declared, never one read off the
    // status, so a 404 from a control plane without the route is unavailable, not a file that is gone.
    const code = err.problemCode ?? 'unavailable';
    const message = 'The platform refused the call.';
    const extensions = {
      ...(err.problemReason !== undefined ? { reason: err.problemReason } : {}),
      ...(code === 'rate_limited' && err.retryAfterSeconds !== undefined ? { retryAfter: Math.ceil(err.retryAfterSeconds) } : {}),
    };
    // An extension the code does not take (a reason on a code with none) is dropped, the code stands alone.
    let refusal: Error;
    try {
      refusal = substratError(code, message, extensions as never);
    } catch {
      refusal = substratError(code, message);
    }
    throw refusal;
  }
  throw err;
}

/**
 * One platform call for `tenant` and `scope`, answered as data. `name` must be one of
 * `ROUTES_PLATFORM_CALLS`; `input` is the call's own arguments, and nothing else.
 */
export async function platformCall(env: RoutesPlatformEnv, tenant: TenantId, scope: ScopeId, name: unknown, input: unknown): Promise<unknown> {
  if (typeof name !== 'string' || !(ROUTES_PLATFORM_CALLS as readonly string[]).includes(name)) {
    throw substratError('validation_failed', 'routes door: that is not a platform call a route can make');
  }
  if (JSON.stringify(input ?? null).length > (name === 'uploadSourceItem' ? ROUTES_PLATFORM_UPLOAD_ARGS_MAX_CHARS : ROUTES_PLATFORM_MAX_ARGS_CHARS)) {
    throw substratError('validation_failed', 'routes door: the arguments of a platform call are too large');
  }
  const controlPlaneUrl = env.CONTROL_PLANE_URL;
  if (typeof controlPlaneUrl !== 'string' || controlPlaneUrl === '') {
    throw substratError('unavailable', 'routes door: this host has no address for the platform, so a route cannot call it yet');
  }
  const access = { controlPlaneUrl, ...(env.fetchImpl !== undefined ? { fetchImpl: env.fetchImpl } : {}) };
  const node = { tenantId: tenant, scopeId: scope };
  try {
    switch (name as RoutesPlatformCall) {
      case 'listBindings':
        return await listBindings({ ...access, ...node, ...inputOf(bindingsInput, input) });
      case 'listOwnConnections':
        inputOf(noInput, input);
        return await listOwnConnections({ ...access, ...node });
      case 'syncConnections':
        return await syncConnections({ ...access, ...node, ...inputOf(syncInput, input) });
      case 'requestCheckout':
        return await requestCheckout({ ...access, ...node, ...inputOf(checkoutInput, input) });
      case 'listConnectLinks':
        return await listConnectLinks({ ...access, ...node, ...inputOf(connectLinksInput, input) });
      case 'mailInAddress':
        inputOf(noInput, input);
        return await mailInAddress({ ...access, ...node });
      case 'presignSourceItem':
        return await presignSourceItem({ ...access, ...node, ...inputOf(presignInput, input) });
      case 'processSourceItem':
        return await processSourceItem({ ...access, ...node, ...inputOf(processInput, input) });
      case 'uploadSourceItem': {
        const { step, ...rest } = inputOf(uploadInput, input) as { step: keyof typeof sourceUploadRelayRequest } & Record<string, unknown>;
        const request = inputOf((sourceUploadRelayRequest[step] as z.ZodObject<z.ZodRawShape>).omit(NO_NODE).strict(), rest);
        return await uploadSourceItem(step, { ...access, ...node, ...request } as never);
      }
    }
  } catch (err) {
    return refusedAs(err, SOURCE_CALLS.has(name));
  }
}
