/**
 * The connector driven on a real host, through the platform's own adapter (#3377): every function
 * here builds what the connector is handed the way the control plane and a node self-host build it
 * (`@substrat-run/control-plane-api`'s first-party connection doors), so a suite exercises the
 * connector and the wiring together. The connector itself is never handed the host.
 */
import {
  deliveryConnectionOf,
  environmentOwnableConnectionDoor,
  firstPartyConnectionDoor,
  firstPartyReturnDoor,
  openFirstPartyConnection,
  registerFirstPartyConnector,
} from '@substrat-run/control-plane-api';
import type { ConnectorHandler, ConnectorOptions, FetchLike, ScopeHost } from '@substrat-run/kernel';
import type { PlatformActorId } from '@substrat-run/contracts';
import {
  handleScriveCallback,
  probeScriveConnection,
  runScriveCall,
  reconcileScriveDispatch,
  scriveConnectionActivity,
  scriveCredentialSummary,
  scriveRegistration,
  scriveReturnCalls,
  sweepScriveReconciliations,
  type ScriveCallbackOutcome,
  type ScriveCallbackRef,
  type ScriveConnectorOptions,
  type ScriveHandler,
  type ScriveReconcileResult,
  type ScriveReturnDoor,
} from '../src/index.js';

/** A connection as the directory row names it. */
export interface ConnectionRef {
  id: string;
  tenantId: string;
  vertical: string;
}

/** Register the connector on a host that runs it, as `demos/meridian` does. */
export function registerScrive(host: ScopeHost, options: ScriveConnectorOptions & { id?: string; retry?: ConnectorOptions }): void {
  registerFirstPartyConnector(host, scriveRegistration(options));
}

/**
 * A handler for `host.dispatchConnector`, handed the delivery's connection as the drain opens it:
 * the tenant's, or with `own` (#3530 step 6) the delivering scope's own.
 */
export function onDelivery(handler: ScriveHandler, options?: { own: true }): ConnectorHandler {
  return async (ctx, event) => handler(await deliveryConnectionOf(ctx, 'scrive', options), event);
}

/**
 * The return door as the control plane builds it (#3377): each row reconciled is one `reconcile` call of
 * the contract, opened through `inner` where the row says, with the ledger and the row's one scope's
 * doors handed beside it. `honourHeld` is the passive pass's in-process switch, which no platform caller
 * sets. `carried` carries the row in the call instead, as `CONNECTOR_STATE_IN_CALL` does.
 */
export function returnDoorOf(
  inner: Parameters<typeof firstPartyReturnDoor>[0],
  options: { baseUrl: string; honourHeld?: boolean; carried?: true },
): ScriveReturnDoor {
  return firstPartyReturnDoor<ScriveReconcileResult>(inner, 'scrive', scriveReturnCalls(options));
}

/** The control plane's Scrive return door (#3530 step 6): the tenant's connection, or the ledger's scope's own while it may make effects. */
export function ownableDoorOn(host: ScopeHost, id: string, options: { fetch: FetchLike; baseUrl: string; actor: PlatformActorId }): ScriveReturnDoor {
  const { fetch, actor, baseUrl } = options;
  return returnDoorOf(environmentOwnableConnectionDoor(host, id, 'scrive', { fetch, actor }), { baseUrl });
}

export function reconcileOwnableOn(
  host: ScopeHost,
  id: string,
  instanceId: string,
  options: { fetch: FetchLike; baseUrl: string; actor: PlatformActorId },
) {
  return reconcileScriveDispatch(ownableDoorOn(host, id, options), instanceId);
}

const door = (host: ScopeHost, id: string, fetch: FetchLike) => firstPartyConnectionDoor(host, id, 'scrive', { fetch });

export function reconcileOn(
  host: ScopeHost,
  id: string,
  instanceId: string,
  options: { fetch: FetchLike; baseUrl: string; honourHeld?: boolean; carried?: true },
) {
  const { fetch, ...rest } = options;
  return reconcileScriveDispatch(returnDoorOf(door(host, id, fetch), rest), instanceId);
}

export function sweepOn(host: ScopeHost, id: string, options: { fetch: FetchLike; baseUrl: string; inactiveScopes?: ReadonlySet<string> }) {
  return sweepScriveReconciliations(returnDoorOf(door(host, id, options.fetch), { baseUrl: options.baseUrl }), options.inactiveScopes);
}

/** The callback as the control plane's route runs it: a malformed connection id is rejected before any read. */
export async function callbackOn(
  host: ScopeHost,
  ref: ScriveCallbackRef,
  options: { fetch: FetchLike; baseUrl: string },
): Promise<ScriveCallbackOutcome> {
  let d: ReturnType<typeof door>;
  try {
    d = door(host, ref.connectionId, options.fetch);
  } catch {
    return { accepted: false, reason: 'malformed connection id' };
  }
  return handleScriveCallback(returnDoorOf(d, { baseUrl: options.baseUrl }), ref);
}

const opened = (host: ScopeHost, ref: ConnectionRef, fetch: FetchLike, timeoutMs?: number) =>
  openFirstPartyConnection(host, { tenantId: ref.tenantId, vertical: ref.vertical, provider: 'scrive', connectionId: ref.id }, { fetch, ...(timeoutMs ? { timeoutMs } : {}) });

export async function probeOn(host: ScopeHost, ref: ConnectionRef, options: { fetch: FetchLike; baseUrl: string }) {
  return probeScriveConnection(await opened(host, ref, options.fetch, 15_000), { baseUrl: options.baseUrl });
}

/**
 * The console's activity read, as the control plane makes it (#3377): the ledger alone is projected
 * with no connection opened; a read that asks the provider opens the connection and is the contract's
 * `activity` call, handed the ledger live beside it. A live join whose connection cannot be opened
 * degrades to the ledger; the archive read fails.
 */
export async function activityOn(
  host: ScopeHost,
  ref: ConnectionRef,
  options: Omit<Parameters<typeof scriveConnectionActivity>[1], 'baseUrl'> & { fetch: FetchLike; baseUrl: string },
) {
  const { fetch, baseUrl, live = false, source = 'ledger' } = options;
  const state = door(host, ref.id, fetch).state;
  const ledger = () => scriveConnectionActivity({ state }, { baseUrl });
  if (source !== 'provider' && !live) return ledger();
  let conn: Awaited<ReturnType<typeof opened>>;
  try {
    conn = await opened(host, ref, fetch, 15_000);
  } catch (e) {
    if (source === 'provider') throw e;
    return ledger();
  }
  const answer = await runScriveCall(
    {
      role: 'activity',
      provider: 'scrive',
      connection: { id: ref.id, tenantId: ref.tenantId, vertical: ref.vertical, provider: 'scrive', externalAccountRef: null, expiresAt: null, secret: conn.secret },
      state: [],
      source,
      live,
      config: { baseUrl },
    },
    { fetch: conn.fetch, state },
  );
  if (answer.status !== 200) throw new Error(answer.body.error);
  if (!answer.body.ok) throw new Error(answer.body.error);
  return answer.body.result as Awaited<ReturnType<typeof scriveConnectionActivity>>;
}

export async function credentialOn(host: ScopeHost, ref: ConnectionRef) {
  return scriveCredentialSummary((await opened(host, ref, async () => {
    throw new Error('a credential summary calls no provider');
  })).secret);
}
