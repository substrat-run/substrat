import {
  CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS,
  connectionCheckoutResult,
  connectionId as connectionIdSchema,
  connectorCallStateWrites,
  connectorScriptCallRequest,
  type ConnectorCallState,
  scopeId as scopeIdSchema,
  tenantId as tenantIdSchema,
  verticalConnectorBinding,
  type ConnectionCheckoutRequest,
  type ConnectionCheckoutResult,
  type ConnectionId,
  type ConnectorCallResponse,
  type ConnectorScriptCallRequest,
  type DomainEvent,
  type PlatformActorId,
  type ScopeId,
  z,
} from '@substrat-run/contracts';
import {
  ConnectorRefusal,
  INERT_SCOPE_REASON,
  deadlineFetch,
  type ConnectionContext,
  type ConnectionOfTenant,
  type ConnectionUseOutcome,
  type ConnectorContext,
  type ConnectorOptions,
  type FetchLike,
  type HostAdmin,
  type OpenedAttachmentStream,
  type SealedSecret,
  type ScopeAttachments,
  type ScopeHost,
  type ScopeStub,
} from '@substrat-run/kernel';
import { withCarriedState, type CarriedStateSelection } from './carried-connector-state.js';
import { ConnectorCallFailed } from './failure-attribution.js';
import { egressOfConnection, openKeyedConnection, recordingFetch, type CredentialGuard } from './keyed-connector-calls.js';

/**
 * One connection's worth of a host, for a first-party connector (#3377).
 *
 * A first-party connector is handed the connection a call is for and nothing that reaches past it:
 * no `ScopeHost`, no `HostAdmin`, no tenant to choose. The platform holds the host, so the platform
 * builds what the connector is handed, here, from the verbs a host has: this connection's state,
 * a `fetch` bounded and recorded against it, and doors into scopes that act as it. The control plane
 * and a node self-host (`demos/meridian`) build the same capability with the same code.
 *
 * Every door is bound to ONE connection id before the connector sees it. The scope and attachment
 * doors are the host's `getConnectorScope` / `getConnectorAttachments` for that id, which refuse a
 * scope outside its tenant or not running its vertical, so an id a connector read out of its own
 * state cannot reach anything the connection may not.
 */

/**
 * A connection's own state, with the host's compare-and-swap write beside the kernel's three verbs,
 * for a connector whose ledger is claimed and published by swap (Stripe's reference claims, #3377).
 */
export type FirstPartyConnectionState = ConnectionContext['state'] & {
  /** Write `value` only while the row holds `expected` (`undefined` for no row, `null` for a tombstone). */
  swap(key: string, expected: unknown, value: unknown): Promise<boolean>;
  /**
   * Write a batch only while one other row, the fence, still holds `fence.expected`, in one transaction
   * (`putConnectorStateFenced`): a call's answered writes, fenced on the lease it held (#3377).
   */
  putFenced(fence: { key: string; expected: unknown }, writes: readonly { key: string; value: unknown }[]): Promise<boolean>;
};

/**
 * A connection's own state rows, and nobody else's: the connector names keys, never the connection.
 *
 * `of` names the connection's tenant (K-68), for a caller that opened the connection by that tenant
 * and so knows it: the directory then reaches the tenant's object without looking the id up, and
 * refuses the call if the connection is another tenant's. A door that starts from a bare id names none.
 */
export function connectionStateOf(admin: HostAdmin, id: ConnectionId, of?: ConnectionOfTenant): FirstPartyConnectionState {
  return {
    get: (key) => admin.getConnectorState(id, key, of),
    put: (key, value) => admin.putConnectorState(id, key, value, of),
    list: (prefix) => admin.listConnectorState(id, prefix, of),
    swap: (key, expected, value) => admin.swapConnectorState(id, key, expected, value, of),
    putFenced: (fence, writes) => admin.putConnectorStateFenced(id, fence, writes, of),
  };
}

/** A connection opened top-level (a probe, a sweep, a callback, a console read), with doors into its scopes. */
export interface FirstPartyConnection extends ConnectionContext {
  readonly state: FirstPartyConnectionState;
  /** Its environment answers it from a recording (D-93 Q4): `fetch` sends nothing, and the credential goes to no other process. */
  readonly recorded?: true;
  /**
   * The same egress as `fetch`, bounded the same, and NOT recorded, with the recorder beside it: for a
   * connector that records one use for several requests (Microsoft 365's sign-in, which may try the
   * current certificate and then its successor, and is one use by the attempt that decided it).
   */
  readonly unrecordedFetch: FetchLike;
  recordUse(use: ConnectionUseOutcome): Promise<void>;
  /** A scope of this connection's tenant and vertical, as the connection (`getConnectorScope`). */
  scope(scopeId: string): Promise<ScopeStub>;
  /** That scope's attachment surface, as the connection (`getConnectorAttachments`). */
  attachments(scopeId: string): Promise<ScopeAttachments>;
}

export interface FirstPartyConnectionAt {
  tenantId: string;
  vertical: string;
  provider: string;
  /** The connection the call is for. Set, any other live connection at (tenant, vertical) is refused. */
  connectionId?: string;
  externalAccountRef?: string | null;
  ownerScopeId?: string | null;
}

export interface FirstPartyConnectionIo {
  /** The runtime's egress, which each call of the opened connection goes through. */
  fetch: FetchLike;
  /** Bound on each provider call. Default 30 s, the drain's. */
  timeoutMs?: number;
  /**
   * D-81 (#3640): holds the opened connection's egress to its credential's binding, beneath the use
   * recorder, so a refused call is recorded as a failed use. Absent, the egress is handed on as it was.
   */
  guard?: CredentialGuard;
  /**
   * The connection's tenant, for a door whose caller has its row (a sweep, a relay): the door's state calls
   * name it (K-68). Absent on a provider's callback, whose URL names the connection alone.
   */
  of?: ConnectionOfTenant;
}

/**
 * Open the live connection at (tenant, vertical, provider) and hand it on as a connector sees it.
 * Throws when there is none, or when it is not `at.connectionId`: a call for one connection is never
 * handed another, a connection revoked and replaced under the same key included.
 */
export async function openFirstPartyConnection(host: ScopeHost, at: FirstPartyConnectionAt, io: FirstPartyConnectionIo): Promise<FirstPartyConnection> {
  const tenant = tenantIdSchema.parse(at.tenantId);
  // The keyed open (#3551) is this one with an account and an owner; with neither, it opens by
  // (tenant, vertical) and refuses any connection but the expected one.
  const open = await openKeyedConnection(host.admin, at.provider, at.tenantId, at.vertical, {
    account: at.externalAccountRef ?? null,
    owner: at.ownerScopeId ?? null,
    ...(at.connectionId !== undefined ? { expected: connectionIdSchema.parse(at.connectionId) } : {}),
    recorded: true,
  });
  const id = open.id;
  // Opened by `tenant`'s key just above, so the connection is that tenant's (K-68).
  const of = { tenantId: tenant };
  const deadline = deadlineFetch(egressOfConnection(open, io.fetch), io.timeoutMs ?? 30_000);
  const bounded = io.guard ? io.guard(deadline, { provider: at.provider, connectionId: id, secret: open.secret }) : deadline;
  return {
    connection: {
      id,
      provider: at.provider,
      tenantId: tenant,
      vertical: at.vertical,
      externalAccountRef: at.externalAccountRef ?? null,
      expiresAt: open.expiresAt,
    },
    secret: open.secret,
    ...(open.recorded ? { recorded: true as const } : {}),
    // Bounded by the call's timeout, and each call recorded as a use of this connection (health, #1691).
    fetch: recordingFetch(host.admin, at.provider, id, bounded, of),
    unrecordedFetch: bounded,
    recordUse: (use) => host.admin.recordConnectionUse(id, use, of),
    state: connectionStateOf(host.admin, id, of),
    scope: (scopeId) => host.getConnectorScope(id, scopeIdSchema.parse(scopeId), of),
    attachments: (scopeId) => host.getConnectorAttachments(id, scopeIdSchema.parse(scopeId), undefined, of),
  };
}

/**
 * The door for a call that starts from a bare connection id (a sweep, a callback): its state, which
 * reads without opening anything, and an opener held to that id. `open` takes where the caller's
 * own records say the connection lives; {@link openFirstPartyConnection} refuses any other.
 *
 * Throws on an id that is not one, so a callback route answers a malformed URL before reading.
 */
export function firstPartyConnectionDoor(
  host: ScopeHost,
  id: string,
  provider: string,
  io: FirstPartyConnectionIo,
): {
  connectionId: ConnectionId;
  state: FirstPartyConnectionState;
  /**
   * `externalAccountRef`: the account a keyed provider's connection is opened by (Stripe, #3211).
   * `ownerScopeId`: the scope that owns it, for a scope's own connection (Fortnox, #3410); absent opens
   * the tenant's.
   */
  open(at: { tenantId: string; vertical: string; externalAccountRef?: string | null; ownerScopeId?: string | null }): Promise<FirstPartyConnection>;
} {
  const connectionId = connectionIdSchema.parse(id);
  return {
    connectionId,
    state: connectionStateOf(host.admin, connectionId, io.of),
    open: (at) => openFirstPartyConnection(host, { ...at, provider, connectionId }, io),
  };
}

/**
 * #3530 step 6: {@link firstPartyConnectionDoor} for a provider whose connection the scope of a named
 * environment given connections of its own may hold as its own (Scrive), for a call that starts from
 * a bare connection id (a sweep, a callback). `open` takes the scope the caller's own records say the
 * call is for: the tenant's connection is opened as before, and only when the id is not the tenant's
 * is it opened as that scope's own, and then only while that scope may make effects (an install, or
 * an environment still given connections of its own). Taken back, its own connection is refused here,
 * as the sweep already passes it by.
 */
export function environmentOwnableConnectionDoor(
  host: ScopeHost,
  id: string,
  provider: string,
  io: FirstPartyConnectionIo & { actor: PlatformActorId },
): {
  connectionId: ConnectionId;
  state: FirstPartyConnectionState;
  open(at: { tenantId: string; vertical: string; scopeId?: string }): Promise<FirstPartyConnection>;
} {
  const { actor, ...rest } = io;
  const door = firstPartyConnectionDoor(host, id, provider, rest);
  return {
    connectionId: door.connectionId,
    state: door.state,
    open: async ({ tenantId, vertical, scopeId }) => {
      try {
        return await door.open({ tenantId, vertical });
      } catch (tenants) {
        if (!scopeId) throw tenants;
        const owner = scopeIdSchema.parse(scopeId);
        if ((await host.admin.connectionReach(actor, tenantIdSchema.parse(tenantId), owner)) === 'none') {
          throw new ConnectorRefusal(`connection ${door.connectionId} is not the tenant's, and scope ${owner} may make no effects through one of its own: ${INERT_SCOPE_REASON}`);
        }
        return door.open({ tenantId, vertical, ownerScopeId: owner });
      }
    },
  };
}

/** A delivery's connection, as a first-party connector's dispatch is handed it. */
export interface DeliveryConnection extends ConnectionContext {
  /** The scope the delivered event came from. */
  readonly scopeId: string;
  unseal(sealed: SealedSecret): Promise<string>;
  openAttachmentStream(attachmentId: string): Promise<OpenedAttachmentStream | null>;
}

/**
 * The drain's opened connection for one delivery, narrowed to what a connector is handed: the
 * connection, its credential, the drain's `fetch` (bounded by the delivery's timeout and recorded),
 * this connection's state, and the delivery's own doors (a sealed cell opened by this connection's
 * key, the delivered entity's attachments). The `admin` the drain's context carries stays here.
 *
 * Throws when the tenant holds no live connection of `provider` for the scope's vertical, as
 * `ctx.connection` does. With `ifAny`, that is `null` instead, for an event that needs no
 * connection (it costs one more directory read, so only such an event asks).
 *
 * `own` (#3530 step 6) opens the delivering scope's OWN connection and never the tenant's: the
 * delivery of a named environment given connections of its own. `ifAny` then asks after that one.
 */
export async function deliveryConnectionOf(ctx: ConnectorContext, provider: string, options?: { own?: boolean }): Promise<DeliveryConnection>;
export async function deliveryConnectionOf(ctx: ConnectorContext, provider: string, options: { ifAny: true; own?: boolean }): Promise<DeliveryConnection | null>;
export async function deliveryConnectionOf(ctx: ConnectorContext, provider: string, options?: { ifAny?: true; own?: boolean }): Promise<DeliveryConnection | null> {
  const own = options?.own === true;
  if (options?.ifAny && !(await ownOrTenants(ctx, provider, own))) return null;
  const conn = own ? await ctx.connection(provider, { own: true }) : await ctx.connection(provider);
  return {
    connection: {
      id: conn.id,
      provider,
      tenantId: ctx.tenantId,
      vertical: ctx.vertical,
      // A drain opens the (tenant, vertical) connection by key, and names no account.
      externalAccountRef: null,
      expiresAt: conn.expiresAt,
    },
    secret: conn.secret,
    fetch: conn.fetch,
    // `ctx.connection` opened it at the delivering scope's tenant.
    state: connectionStateOf(ctx.admin, conn.id, { tenantId: ctx.tenantId }),
    scopeId: ctx.scopeId,
    unseal: (sealed) => conn.unseal(sealed),
    openAttachmentStream: (attachmentId) => conn.openAttachmentStream(attachmentId),
  };
}

/** The live connection a delivery would open, without opening its doors: the scope's own, or the tenant's. */
const ownOrTenants = (ctx: ConnectorContext, provider: string, own: boolean) =>
  own
    ? ctx.admin.openConnection(ctx.tenantId, ctx.vertical, provider, undefined, scopeIdSchema.parse(ctx.scopeId), { recorded: true })
    : ctx.admin.openConnection(ctx.tenantId, ctx.vertical, provider);

/** A first-party connector a host runs itself, as {@link registerFirstPartyConnector} registers it. */
export interface FirstPartyConnectorRegistration {
  provider: string;
  /** One per event: a host registration takes one event type. */
  registrations: readonly { id: string; eventType: string; provider: string }[];
  retry?: ConnectorOptions;
  /** Event types ignored, rather than failed, for a tenant that holds no live connection. */
  quietWithout?: readonly string[];
  handler(ctx: DeliveryConnection, event: DomainEvent): Promise<void>;
}

/**
 * Register a first-party connector on a host that runs it in its own process (a node self-host):
 * each delivery is handed {@link deliveryConnectionOf}, never the host. A tenant with no live
 * connection fails the delivery, as the drain's `ctx.connection` does, unless the event is one the
 * connector names as needing none (`quietWithout`), which is then delivered and does nothing.
 */
export function registerFirstPartyConnector(
  host: Pick<ScopeHost, 'registerConnector'>,
  spec: FirstPartyConnectorRegistration,
): void {
  const run = async (ctx: ConnectorContext, event: DomainEvent): Promise<void> => {
    const delivery = spec.quietWithout?.includes(event.type)
      ? await deliveryConnectionOf(ctx, spec.provider, { ifAny: true })
      : await deliveryConnectionOf(ctx, spec.provider);
    if (delivery) await spec.handler(delivery, event);
  };
  for (const r of spec.registrations) {
    host.registerConnector(r.id, r.eventType, run, { ...spec.retry, ...(r.id === r.provider ? {} : { provider: spec.retry?.provider ?? r.provider }) });
  }
}

/**
 * A connection's binding door (#3377): its state, and whether it holds a key on one of its scopes,
 * read off the tuples the landing invoke is gated on (`connectionGrantsInScope`).
 */
export function connectionBindingDoor(
  host: Pick<ScopeHost, 'admin' | 'connectionGrantsInScope'>,
  id: string,
  of?: ConnectionOfTenant,
): { state: ConnectionContext['state']; holds(target: { tenantId: string; scopeId: string; permission: string }): Promise<boolean> } {
  const connectionId = connectionIdSchema.parse(id);
  return {
    state: connectionStateOf(host.admin, connectionId, of),
    holds: async ({ tenantId, scopeId, permission }) =>
      (await host.connectionGrantsInScope(tenantIdSchema.parse(tenantId), scopeIdSchema.parse(scopeId))).some(
        // #4857: held on the whole scope; a key on one entity of it is not.
        (g) => g.connectionId === connectionId && g.permission === permission && !g.entity,
      ),
  };
}

/** One scope of a connection-level sweep's answer, in the `sweep-connection` role's shape (#3376). */
export interface ConnectionSweepScopeAnswer {
  scopeId: string;
  /** Inputs for the binding's operation, landed in order. A landing must be safe to repeat. */
  land: readonly unknown[];
  /** Connection-state writes (`null` deletes) applied only once every one of this scope's inputs landed: its cursor. */
  state?: Readonly<Record<string, unknown>>;
}

/**
 * Land a connection-level sweep's answer, as the platform lands a `sweep-connection` call's (#3376):
 * each scope's inputs in order, through its binding's operation, as the connection; then that
 * scope's state writes, only once every one of its inputs landed. A scope that fails is recorded and
 * stepped over, and keeps its cursor, so the next sweep reads it again. A scope the answer names and
 * the bindings do not is refused, landing nothing.
 */
export async function landConnectionSweep(
  conn: Pick<FirstPartyConnection, 'scope' | 'state'>,
  bindings: readonly { scopeId: string; operation: string }[],
  scopes: readonly ConnectionSweepScopeAnswer[],
): Promise<{ landed: string[]; failed: { scopeId: string; error: string; whole?: true }[] }> {
  const operations = new Map(bindings.map((b) => [b.scopeId, b.operation]));
  const landed: string[] = [];
  const failed: { scopeId: string; error: string; whole?: true }[] = [];
  for (const answer of scopes) {
    const operation = operations.get(answer.scopeId);
    if (operation === undefined) {
      failed.push({ scopeId: answer.scopeId, error: 'the connector answered for a scope this sweep did not carry; none of it was landed' });
      continue;
    }
    let invoked = 0;
    try {
      const scope = await conn.scope(answer.scopeId);
      for (const input of answer.land) {
        await scope.invoke(operation, input);
        invoked += 1;
      }
      for (const [key, value] of Object.entries(answer.state ?? {})) await conn.state.put(key, value);
      landed.push(answer.scopeId);
    } catch (e) {
      failed.push({ scopeId: answer.scopeId, error: e instanceof Error ? e.message : String(e), ...(invoked === 0 ? { whole: true as const } : {}) });
    }
  }
  return { landed, failed };
}

/**
 * One binding of a first-party connection, as the connector reads it off its own records for a
 * `sweep-connection` call (#3377), so the platform never learns the connector's keys: the binding as the
 * contract carries it, where the connection lives (`at`), and the state entries the call carries for it
 * (Planima: the binding's own row, which holds its cursor).
 */
export interface FirstPartyConnectionBinding {
  binding: { scopeId: string; operation: string; permission: string; options: Record<string, unknown>; declared: Record<string, unknown>; boundAt: string };
  at: { tenantId: string; vertical: string };
  state: readonly { key: string; value: unknown }[];
}

/** What a first-party `sweep-connection` call, served in this process, is handed beside it: its egress, and nothing else. */
export interface FirstPartyConnectionSweepIo {
  /** The opened connection's egress: bounded, guarded, and each call recorded as a use of the connection. */
  fetch: FetchLike;
  /** `fetch` answers from a recording (D-93 Q4), so the call is served in this process, never by a script that would reach the provider. */
  recorded?: true;
}

/**
 * A `sweep-connection` call's result as this process reads it: the role's shape, held to the bindings a
 * call carries but not to the wire's cap on landings in one answer (one large plan pages past it, and in
 * process nothing crosses a hop), and loose at the top, so the connector's own report rides beside it.
 */
const inProcessConnectionSweepResult = z.looseObject({
  scopes: z
    .array(z.object({ scopeId: scopeIdSchema, land: z.array(z.unknown()), state: connectorCallStateWrites.default([]) }).strict())
    .max(CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS)
    .refine((scopes) => new Set(scopes.map((s) => s.scopeId)).size === scopes.length, { message: 'a sweep-connection result names a scope once' }),
  more: z.boolean(),
});

/** A stored credential as a call carries it: every value a string, or the call is not made. */
function callSecretOf(id: string, secret: Readonly<Record<string, unknown>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(secret)) {
    if (typeof value !== 'string') throw new Error(`the stored credential of connection ${id} holds a non-string value under '${key}'`);
    out[key] = value;
  }
  return out;
}

/**
 * One sweep of a first-party connection, as calls of the contract's `sweep-connection` role (#3376,
 * #3377): read its bindings through the connector (its own records), open the connection once where they
 * say it lives (the door refuses any connection but this one), and call the connector with the
 * connection, its credential, the bindings, the state they carry and the deployment's configuration
 * (`config`), at most {@link CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS} bindings to a call. In process only:
 * the call is handed nothing beside it but the recorded egress. Each answer is landed as a vertical
 * connector's is: each scope's inputs in order through its binding's operation, as the connection, then
 * that scope's state writes.
 *
 * `bindingsPerCall` carries fewer to a call (a hop's answer has no place for one scope's failure beside
 * another's landings, so Planima's script is carried one). An answer's own writes (not a scope's) are
 * the connection's as it now stands, so each later call of the same sweep carries them in its state, over
 * a carried row of the same key: Planima's rate window, shared by every call on its token.
 *
 * Nothing is opened for a connection with no bindings. A connection that cannot be opened fails every
 * binding before any call is made; a call that cannot be made, that throws, that answers `ok: false` or
 * whose result does not read as the role's fails every binding it carried, landing none of them. Each
 * answer's `result` is the connector's own past the role's shape and is handed back unparsed.
 */
export async function sweepFirstPartyConnection<R extends { scopes: readonly unknown[] } = { scopes: readonly unknown[]; more: boolean }>(
  host: ScopeHost,
  id: string,
  provider: string,
  io: FirstPartyConnectionIo,
  connector: {
    bindings(state: FirstPartyConnectionState): Promise<readonly FirstPartyConnectionBinding[]>;
    /** The pass's scopes nothing can land in (#4141): their bindings are not carried. */
    inactiveScopes?: ReadonlySet<string>;
    /** The deployment's configuration, carried in each call. */
    config: Record<string, string>;
    serve(request: ConnectorScriptCallRequest, io: FirstPartyConnectionSweepIo): Promise<ConnectorCallResponse>;
    /** How many bindings one call carries, at most {@link CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS} (the default). */
    bindingsPerCall?: number;
  },
): Promise<{ found: number; results: R[]; landed: string[]; failed: { scopeId: string; error: string; whole?: true }[] }> {
  const door = firstPartyConnectionDoor(host, id, provider, io);
  const bindings = (await connector.bindings(door.state)).filter((b) => !connector.inactiveScopes?.has(b.binding.scopeId));
  const results: R[] = [];
  const landed: string[] = [];
  const failed: { scopeId: string; error: string; whole?: true }[] = [];
  const failAll = (carried: readonly FirstPartyConnectionBinding[], error: string) => {
    for (const b of carried) failed.push({ scopeId: b.binding.scopeId, error, whole: true });
  };
  if (bindings.length === 0) return { found: 0, results, landed, failed };
  let conn: FirstPartyConnection;
  let secret: Record<string, string>;
  try {
    conn = await door.open(bindings[0]!.at);
    secret = callSecretOf(id, conn.secret);
  } catch (e) {
    failAll(bindings, e instanceof Error ? e.message : String(e));
    return { found: bindings.length, results, landed, failed };
  }
  const perCall = Math.max(1, Math.min(CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS, Math.floor(connector.bindingsPerCall ?? CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS)));
  // The answers' own writes so far, which every later call of this sweep carries as they now stand.
  const written = new Map<string, unknown>();
  for (let i = 0; i < bindings.length; i += perCall) {
    const carried = bindings.slice(i, i + perCall);
    let request: ConnectorScriptCallRequest;
    try {
      // Parsed here, so a binding, a state or a configuration past the contract's bounds is the platform's failure, before the connector runs.
      request = connectorScriptCallRequest.parse({
        role: 'sweep-connection',
        provider,
        connection: { ...conn.connection, secret },
        bindings: carried.map((b) => b.binding),
        state: [...carried.flatMap((b) => b.state).filter((e) => !written.has(e.key)), ...[...written].map(([key, value]) => ({ key, value }))],
        ...(Object.keys(connector.config).length > 0 ? { config: connector.config } : {}),
      });
    } catch (e) {
      failAll(carried, `the sweep-connection call could not be made: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    let response: ConnectorCallResponse;
    try {
      response = await connector.serve(request, { fetch: conn.fetch, ...(conn.recorded ? { recorded: true as const } : {}) });
    } catch (e) {
      failAll(carried, e instanceof Error ? e.message : String(e));
      continue;
    }
    if (!response.ok) {
      failAll(carried, response.error);
      continue;
    }
    const result = inProcessConnectionSweepResult.safeParse(response.result);
    if (!result.success) {
      failAll(carried, `the ${provider} connector answered a sweep-connection result that does not read as one`);
      continue;
    }
    // Uses are not recorded from the answer: every provider call went through the recorded `fetch`.
    for (const { key, value } of response.state) {
      await conn.state.put(key, value ?? null);
      if (value === null || value === undefined) written.delete(key);
      else written.set(key, value);
    }
    const answers = result.data.scopes.map((s) => ({ scopeId: s.scopeId, land: s.land, state: Object.fromEntries(s.state.map((w) => [w.key, w.value ?? null])) }));
    const done = await landConnectionSweep(conn, carried.map((b) => b.binding), answers);
    landed.push(...done.landed);
    failed.push(...done.failed);
    results.push(response.result as R);
  }
  return { found: bindings.length, results, landed, failed };
}

/** What a first-party connector's scoped `sweep`, served in this process, is handed beside the call: the doors no hop carries. */
export interface FirstPartyScopeSweepIo {
  /** The opened connection's egress: bounded, guarded, and each call recorded as a use of the connection. */
  fetch: FetchLike;
  /**
   * The same egress NOT recorded, and the recorder beside it: for a connector that records one use for
   * several requests (Microsoft 365's sign-in, one use by the attempt that decided it).
   */
  unrecordedFetch: FetchLike;
  recordUse(use: ConnectionUseOutcome): Promise<void>;
  /** The connection's state, live: what the sweep reads and writes as it runs (a lease, a cursor). */
  state: FirstPartyConnectionState;
  /** A scope of the connection's tenant and vertical, as the connection. */
  scope(scopeId: string): Promise<ScopeStub>;
  /** That scope's attachment surface, as the connection. */
  attachments(scopeId: string): Promise<ScopeAttachments>;
  /** In process the drain and the relay read a failure off the thrown error, so the connector throws it. */
  rethrow: true;
}

/**
 * A door a scoped `sweep` opens its connection through: the connection's state, and an opener held to
 * that one connection, handed the scope the call is for beside where the binding says it lives. Both
 * {@link firstPartyConnectionDoor} (which ignores the scope) and {@link environmentOwnableConnectionDoor}
 * (which opens a named environment's scope's own connection only while that scope may make effects) are one.
 */
export interface FirstPartyScopeSweepDoor {
  state: FirstPartyConnectionState;
  open(at: FirstPartyScopeBinding['at'] & { scopeId: string }): Promise<FirstPartyConnection>;
}

/** Where one scope's binding says its connection lives, and what the call carries of it, as the connector reads its own record. */
export interface FirstPartyScopeBinding {
  binding: { operation: string; permission: string; boundAt: string };
  at: { tenantId: string; vertical: string; externalAccountRef?: string | null; ownerScopeId?: string | null };
}

/**
 * What {@link sweepFirstPartyScope} did: no binding for the scope, a binding whose connection could not
 * be opened there (no call was made), or the connector's answer to the call.
 */
export type FirstPartyScopeSweep =
  | { outcome: 'not-bound' }
  | { outcome: 'unopened'; error: string }
  | { outcome: 'answered'; response: ConnectorCallResponse };

/**
 * One scope's sweep of a first-party connection, as one call of the contract's `sweep` role (#3377): read
 * the scope's binding (the connector's own record, through `binding`), open the connection where that
 * binding says it lives (the door refuses any connection but this one), and call the connector once with
 * the connection, the binding and the deployment's configuration (`config`), which the call carries
 * rather than the connector being handed it beside the call. In process only: the call is also handed
 * the doors no hop carries (the connection's live state, its scopes and their attachments).
 *
 * A call that answers `ok` has its state writes applied; its uses are not recorded again, since every
 * provider call it made went through the recorded `fetch`. A binding the connector refuses to read
 * (`binding` throws) is reported as `unopened`, as an open that failed is.
 */
export async function sweepFirstPartyScope(
  host: ScopeHost,
  id: string,
  provider: string,
  scopeId: string,
  io: FirstPartyConnectionIo,
  connector: FirstPartyScopeSweeper,
): Promise<FirstPartyScopeSweep> {
  const door = firstPartyConnectionDoor(host, id, provider, io);
  // The plain door opens the tenant's or the owner the binding names, whatever scope the call is for.
  return sweepFirstPartyScopeThrough({ state: door.state, open: (at) => door.open(at) }, provider, scopeId, connector);
}

/** What a scoped `sweep` asks of the connector, beside the call it serves. */
export interface FirstPartyScopeSweeper {
  /** The scope's binding, read from the connector's own record; `null` when the scope has none. */
  binding(state: FirstPartyConnectionState): Promise<FirstPartyScopeBinding | null>;
  /** The deployment's configuration, carried in the call. */
  config: Record<string, string>;
  serve(request: ConnectorScriptCallRequest, io: FirstPartyScopeSweepIo): Promise<ConnectorCallResponse>;
}

/**
 * {@link sweepFirstPartyScope} through a door the caller built: the connection is opened where the
 * scope's binding says, handed the scope the call is for, so an environment-ownable door opens a named
 * environment's scope's own connection there and refuses it while that scope may make no effects.
 */
export async function sweepFirstPartyScopeThrough(
  door: FirstPartyScopeSweepDoor,
  provider: string,
  scopeId: string,
  connector: FirstPartyScopeSweeper,
): Promise<FirstPartyScopeSweep> {
  let request: ConnectorScriptCallRequest;
  let conn: FirstPartyConnection;
  try {
    const found = await connector.binding(door.state);
    if (found === null) return { outcome: 'not-bound' };
    const { operation, permission, boundAt } = found.binding;
    const binding = verticalConnectorBinding.parse({ scopeId, operation, permission, options: {}, declared: {}, boundAt });
    conn = await door.open({ ...found.at, scopeId });
    // Parsed here, so a configuration past the contract's bounds is the platform's failure, before the connector runs.
    request = connectorScriptCallRequest.parse({
      role: 'sweep',
      provider,
      connection: { ...conn.connection, secret: conn.secret },
      binding,
      state: [],
      ...(Object.keys(connector.config).length > 0 ? { config: connector.config } : {}),
    });
  } catch (e) {
    return { outcome: 'unopened', error: e instanceof Error ? e.message : String(e) };
  }
  const response = await connector.serve(request, {
    fetch: conn.fetch,
    unrecordedFetch: conn.unrecordedFetch,
    recordUse: conn.recordUse,
    state: conn.state,
    scope: conn.scope,
    attachments: conn.attachments,
    rethrow: true,
  });
  if (response.ok) for (const { key, value } of response.state) await conn.state.put(key, value);
  return { outcome: 'answered', response };
}

/**
 * Every bound scope of a connection swept, one `sweep` call per binding (#3377, Microsoft 365 first):
 * the connector lists the scopes its own records bind, and each is {@link sweepFirstPartyScopeThrough},
 * opened where that binding says the connection lives and carrying the deployment's configuration in
 * the call. One scope failing never stops another: a binding that cannot be opened, a call that throws
 * and an answer that is not `ok` are each that scope's failure. A scope unbound between the listing and
 * its call is passed by. `results` holds each answered call's `result`, the connector's own, unparsed.
 */
export async function sweepFirstPartyScopes<R = unknown>(
  door: FirstPartyScopeSweepDoor,
  provider: string,
  connector: Omit<FirstPartyScopeSweeper, 'binding'> & {
    /** The scopes the connection's own records bind. */
    scopes(state: FirstPartyConnectionState): Promise<readonly string[]>;
    /** The pass's scopes nothing can land in (#4141): passed by, unopened and unread. */
    inactiveScopes?: ReadonlySet<string>;
    binding(state: FirstPartyConnectionState, scopeId: string): Promise<FirstPartyScopeBinding | null>;
  },
): Promise<{ found: number; results: R[]; failed: { scopeId: string; error: string; whole?: true }[] }> {
  const out: { found: number; results: R[]; failed: { scopeId: string; error: string; whole?: true }[] } = { found: 0, results: [], failed: [] };
  for (const scopeId of await connector.scopes(door.state)) {
    if (connector.inactiveScopes?.has(scopeId)) continue;
    out.found += 1;
    try {
      const swept = await sweepFirstPartyScopeThrough(door, provider, scopeId, {
        binding: (state) => connector.binding(state, scopeId),
        config: connector.config,
        serve: connector.serve,
      });
      if (swept.outcome === 'unopened') out.failed.push({ scopeId, error: swept.error, whole: true });
      else if (swept.outcome === 'answered') {
        if (swept.response.ok) out.results.push(swept.response.result as R);
        else out.failed.push({ scopeId, error: swept.response.error, whole: true });
      }
    } catch (e) {
      out.failed.push({ scopeId, error: e instanceof Error ? e.message : String(e), whole: true });
    }
  }
  return out;
}

/** Where one of a connection's own records lands, as the connector reads its own records (Scrive's ledger). */
export interface FirstPartyReturnTarget {
  /** The connector's own key for the record (Scrive: the signing instance). */
  record: string;
  tenantId: string;
  vertical: string;
  /** The one scope the record lands in. The connection is opened for it, and the call's doors reach it alone. */
  scopeId: string;
}

/** What a first-party connector's `reconcile` call, served in this process, is handed beside it: the doors no hop carries. */
export interface FirstPartyReturnIo {
  /** The opened connection's egress: bounded, guarded, and each call recorded as a use of the connection. */
  fetch: FetchLike;
  /** The connection's state, live: the record is read and written as the call runs. */
  state: FirstPartyConnectionState;
  /** The call's one scope, as the connection. */
  scope(): Promise<ScopeStub>;
  /** That scope's attachment surface, as the connection. */
  attachments(): Promise<ScopeAttachments>;
  /** A sweep steps over one record's failure and a callback answers it as a 5xx, both off the thrown error. */
  rethrow: true;
}

/**
 * {@link FirstPartyReturnIo} for a call that carries the state it needs (`carriedState`): no live state is
 * handed beside it, and the connector answers its writes for the platform to apply.
 */
export type FirstPartyCarriedReturnIo = Omit<FirstPartyReturnIo, 'state'> & { state?: undefined };

/**
 * {@link FirstPartyReturnIo} for a call that carries its state AND answers where it lands
 * (`serveAnswered`, #3377, Stripe's reconcile first): the egress alone is handed beside it. The
 * connector names each landing and the rows it was decided against in its answer (`land`, `holds`), and
 * the platform lands them in the call's one scope, as the connection, once those rows still hold: the
 * whole of a hop's way, but for the hop.
 */
export type FirstPartyAnsweredReturnIo = Pick<FirstPartyReturnIo, 'fetch' | 'rethrow'> & {
  state?: undefined;
  scope?: undefined;
  attachments?: undefined;
};

/**
 * The return path of a first-party connector whose own records say where an answer lands (#3377, Scrive
 * first): the connection's state, which reads without opening anything, and `reconcile`, which is one call
 * of the contract's `reconcile` role per record. The connector reads its records and names each target;
 * the platform opens the connection there (`door.open`, which refuses any connection but this one, and,
 * on an environment-ownable door, a scope's own connection while that scope may make no effects), carries
 * the credential, the scope, the record and the deployment's configuration in the call, and hands the
 * connection's live state and doors into that one scope beside it. The connector is handed no opener.
 *
 * A connection that cannot be opened throws before the call, so the provider is never asked. What the
 * connector throws reaches the caller as it was thrown; an answer with state writes is refused, since a
 * connector served in process writes through the live state it was handed. `result` is the connector's
 * own and is handed on unparsed.
 *
 * A connector that names what each call carries (`carriedState`) is handed no live state: the call
 * carries the record's rows, and the platform applies the writes it answers, fenced on a lease the
 * calls on that record share (`withCarriedState`). That is the state half of a hop; the scope's doors
 * are still handed beside the call, in process only.
 */
export function firstPartyReturnDoor<R = unknown>(
  door: { connectionId: ConnectionId; state: FirstPartyConnectionState; open(at: { tenantId: string; vertical: string; scopeId?: string }): Promise<FirstPartyConnection> },
  provider: string,
  connector: {
    /** The deployment's configuration, carried in the call. Read per call, so a missing setting fails that call alone. */
    config(): Record<string, string>;
    serve(request: ConnectorScriptCallRequest, io: FirstPartyReturnIo | FirstPartyCarriedReturnIo): Promise<ConnectorCallResponse>;
    /**
     * Present, each call carries the state the connector names for it and answers its writes, which the
     * platform applies (`withCarriedState`), instead of being handed the state live. A hop's way.
     */
    carriedState?(call: { role: 'reconcile'; record: string; scopeId: string }): CarriedStateSelection;
    /**
     * Present (with `carriedState`), each call is served through this instead of `serve`, handed the
     * egress alone, and answers where it lands (`land`, with the rows it holds), which the platform
     * lands in the call's one scope, as the connection, before applying its writes (`withCarriedState`).
     */
    serveAnswered?(request: ConnectorScriptCallRequest, io: FirstPartyAnsweredReturnIo): Promise<ConnectorCallResponse>;
  },
): { connectionId: ConnectionId; state: FirstPartyConnectionState; reconcile(target: FirstPartyReturnTarget): Promise<R> } {
  return {
    connectionId: door.connectionId,
    state: door.state,
    reconcile: async ({ record, tenantId, vertical, scopeId }) => {
      const scope = scopeIdSchema.parse(scopeId);
      const config = connector.config();
      const conn = await door.open({ tenantId, vertical, scopeId: scope });
      return reconcileOver<R>(conn, door.connectionId, provider, connector, record, scope, config);
    },
  };
}

/** One `reconcile` call over a connection already opened, with that one scope's doors and the live state beside it. */
async function reconcileOver<R>(
  conn: FirstPartyConnection,
  connectionId: ConnectionId,
  provider: string,
  connector: {
    serve(request: ConnectorScriptCallRequest, io: FirstPartyReturnIo | FirstPartyCarriedReturnIo): Promise<ConnectorCallResponse>;
    carriedState?(call: { role: 'reconcile'; record: string; scopeId: string }): CarriedStateSelection;
    /**
     * Present (with `carriedState`), each call is served through this instead of `serve`, handed the
     * egress alone, and answers where it lands (`land`, with the rows it holds), which the platform
     * lands in the call's one scope, as the connection, before applying its writes (`withCarriedState`).
     */
    serveAnswered?(request: ConnectorScriptCallRequest, io: FirstPartyAnsweredReturnIo): Promise<ConnectorCallResponse>;
  },
  record: string,
  scope: ScopeId,
  config: Record<string, string>,
): Promise<R> {
  const secret = callSecretOf(connectionId, conn.secret);
  // Parsed here, so a record or a configuration past the contract's bounds is the platform's failure, before the connector runs.
  const requestWith = (state: ConnectorCallState) =>
    connectorScriptCallRequest.parse({
      role: 'reconcile',
      provider,
      connection: { ...conn.connection, secret },
      scopeId: scope,
      record,
      state,
      ...(Object.keys(config).length > 0 ? { config } : {}),
    });
  const doors = { fetch: conn.fetch, scope: () => conn.scope(scope), attachments: () => conn.attachments(scope), rethrow: true as const };
  const selection = connector.carriedState?.({ role: 'reconcile', record, scopeId: scope });
  const answered = connector.serveAnswered?.bind(connector);
  if (answered && !selection) throw new Error(`the ${provider} connector answers where it lands, which only a call carrying its state does`);
  const response = !selection
    ? await connector.serve(requestWith([]), { ...doors, state: conn.state })
    : answered
      ? await withCarriedState(conn.state, selection, (carried) => answered(requestWith(carried), { fetch: conn.fetch, rethrow: true }), {
          landing: { scope: () => conn.scope(scope) },
        })
      : await withCarriedState(conn.state, selection, (carried) => connector.serve(requestWith(carried), doors));
  if (!response.ok) throw new ConnectorCallFailed(response);
  // Taken off by `withCarriedState` once landed; still on the answer, nothing landed them.
  refuseUnlanded(response, provider);
  if (response.state.length > 0) throw new Error(`the ${provider} connector wrote connector state, which no first-party call carries yet`);
  return response.result as R;
}

/**
 * {@link firstPartyReturnDoor} for a pass that opens its connection ONCE and reconciles many records over
 * it (#3377, Stripe's sweep first): the pass reads the provider beside its records (Stripe registers its
 * webhook), on the account its records name, so it opens the connection itself, and each record is then
 * one call of the contract's `reconcile` role over that same opened connection, carrying its credential,
 * the record's one scope and the deployment's configuration, with the live state and doors into that one
 * scope beside it.
 *
 * One door is one pass: `open` opens where it is first asked and hands the same connection back after,
 * and refuses a second place, so every call of the pass is made with the credential, the account and the
 * egress the pass opened, and a connection that cannot be opened fails the pass before any record is
 * read. `reconcile` before `open` is refused. What the connector throws reaches the caller as thrown.
 *
 * A connector that names what each call carries (`carriedState`) is handed no live state, as on
 * {@link firstPartyReturnDoor}: Stripe's reconcile carries its checkout row and the scope's binding, and
 * answers its ledger write as a compare-and-swap over the row it was carried (#3377).
 */
export function firstPartyPassReturnDoor<At, R = unknown>(
  door: { connectionId: ConnectionId; state: FirstPartyConnectionState; open(at: At): Promise<FirstPartyConnection> },
  provider: string,
  connector: {
    /** The deployment's configuration, carried in each call. Read per call, so a missing setting fails that call alone. */
    config(): Record<string, string>;
    serve(request: ConnectorScriptCallRequest, io: FirstPartyReturnIo | FirstPartyCarriedReturnIo): Promise<ConnectorCallResponse>;
    /**
     * Present, each call carries the rows the connector names for it and answers its writes, which the
     * platform applies (`withCarriedState`), instead of being handed the state live: Stripe's, by compare
     * and swap over the rows it was carried.
     */
    carriedState?(call: { role: 'reconcile'; record: string; scopeId: string }): CarriedStateSelection;
    /**
     * Present (with `carriedState`), each call is served through this instead of `serve`, handed the
     * egress alone, and answers where it lands (`land`, with the rows it holds), which the platform
     * lands in the call's one scope, as the connection, before applying its writes (`withCarriedState`).
     */
    serveAnswered?(request: ConnectorScriptCallRequest, io: FirstPartyAnsweredReturnIo): Promise<ConnectorCallResponse>;
  },
): {
  connectionId: ConnectionId;
  state: FirstPartyConnectionState;
  open(at: At): Promise<FirstPartyConnection>;
  reconcile(target: { record: string; scopeId: string }): Promise<R>;
} {
  let opened: { at: string; conn: Promise<FirstPartyConnection> } | undefined;
  return {
    connectionId: door.connectionId,
    state: door.state,
    open: (at) => {
      const where = JSON.stringify(at);
      if (opened && opened.at !== where) return Promise.reject(new Error(`one pass opens connection ${door.connectionId} in one place`));
      opened ??= { at: where, conn: door.open(at) };
      return opened.conn;
    },
    reconcile: async ({ record, scopeId }) => {
      if (!opened) throw new Error(`connection ${door.connectionId} is reconciled over the connection its pass opened, and none is open`);
      const scope = scopeIdSchema.parse(scopeId);
      const config = connector.config();
      return reconcileOver<R>(await opened.conn, door.connectionId, provider, connector, record, scope, config);
    },
  };
}

/**
 * Refuse an ok answer that still carries landings or holds: a caller that lands nothing it was answered
 * must not report the call a success, since a landing dropped is an outcome lost (#3377).
 */
function refuseUnlanded(response: Extract<ConnectorCallResponse, { ok: true }>, provider: string): void {
  if ((response.land?.length ?? 0) > 0 || (response.holds?.length ?? 0) > 0) {
    throw new Error(`the ${provider} connector answered a landing or a hold, and this call lands nothing it answers; it was handed the door to land itself`);
  }
}

/** What a vertical's checkout asks the provider for: the relay's request, less what the call carries elsewhere. */
export type FirstPartyCheckoutAsk = Omit<ConnectionCheckoutRequest, 'tenantId' | 'scopeId' | 'provider'>;

/**
 * #3377 (D-73, Stripe first): a checkout opened inside a vertical's request, as one call of the
 * contract's `checkout` role. The relay has proven the scope and chosen the connection; the platform
 * opens it (`door.open`, which refuses any connection but this one), carries the credential, the scope
 * the payment lands in, what the vertical asked for and the deployment's configuration in the call, and
 * hands the connection's live state and a door into that one scope beside it, in process: a reference
 * is claimed and its session published by compare and swap as the call runs, which no carried snapshot
 * can do, and reopening a reference may land the outcome of the session it replaces.
 *
 * The answer is parsed as `connectionCheckoutResult`, for the connection the call was made over, so a
 * connector answering another connection's checkout, or a page that is not a URL, is the platform's
 * refusal rather than the vertical's surprise. What the connector throws reaches the caller as thrown,
 * so the relay answers a provider's refusal with the status it carries.
 */
export async function firstPartyCheckout(
  door: { connectionId: ConnectionId; open(): Promise<FirstPartyConnection> },
  provider: string,
  call: { scopeId: string; checkout: FirstPartyCheckoutAsk },
  connector: {
    /** The deployment's configuration, carried in the call. */
    config(): Record<string, string>;
    serve(request: ConnectorScriptCallRequest, io: FirstPartyReturnIo): Promise<ConnectorCallResponse>;
  },
): Promise<ConnectionCheckoutResult> {
  const scope = scopeIdSchema.parse(call.scopeId);
  const config = connector.config();
  const conn = await door.open();
  const secret = callSecretOf(door.connectionId, conn.secret);
  // Parsed here, so a request or a configuration past the contract's bounds is the platform's failure, before the connector runs.
  const request = connectorScriptCallRequest.parse({
    role: 'checkout',
    provider,
    connection: { ...conn.connection, secret },
    scopeId: scope,
    checkout: call.checkout,
    state: [],
    ...(Object.keys(config).length > 0 ? { config } : {}),
  });
  const response = await connector.serve(request, {
    fetch: conn.fetch,
    state: conn.state,
    scope: () => conn.scope(scope),
    attachments: () => conn.attachments(scope),
    rethrow: true,
  });
  if (!response.ok) throw new ConnectorCallFailed(response);
  // A checkout is handed the scope's door and lands through it, so a landing it answered is one nobody lands.
  refuseUnlanded(response, provider);
  if (response.state.length > 0) throw new Error(`the ${provider} connector wrote connector state, which no first-party call carries yet`);
  const result = connectionCheckoutResult.parse(response.result);
  if (result.connectionId !== door.connectionId) {
    throw new Error(`the ${provider} connector answered a checkout for connection ${result.connectionId}, and the call was made over ${door.connectionId}`);
  }
  return result;
}

