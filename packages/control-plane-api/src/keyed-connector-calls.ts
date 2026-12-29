import {
  connectionId as connectionIdSchema,
  connectorBindResult,
  connectorSweepResult,
  instant,
  scopeId as scopeIdSchema,
  tenantId as tenantIdSchema,
  verticalConnectorBinding,
  z,
  type Connection,
  type ConnectionId,
  type ConnectionProbe,
  type ConnectionUseOutcomeWire,
  type ConnectorCallResponse,
  type ConnectorScriptCallRequest,
  type DomainEvent,
  type OpenConnection,
  type VerticalConnectorBinding,
} from '@substrat-run/contracts';
import {
  ConnectorRefusal,
  recordedConnectorFetch,
  settleConnectionUse,
  type ConnectionContext,
  type ConnectionOfTenant,
  type ConnectionUseOutcome,
  type ConnectorHandler,
  type ConnectorSweeper,
  type FetchLike,
  type HostAdmin,
  type ScopeHost,
} from '@substrat-run/kernel';
import { connectionStateOf, type FirstPartyConnectionState } from './first-party-connections.js';
import { ConnectorCallFailed } from './failure-attribution.js';

/**
 * The platform's half of a first-party connector whose connections are KEYED: one live connection
 * per (tenant, app, external account), and possibly a scope's own (#3219, #2732). WooCommerce is the
 * first (#3377); Shopify has the same shape.
 *
 * The connector is called over the one call contract (D-73: `connectorScriptCallRequest` →
 * `connectorCallResponse`), in the control plane's process, and handed one opened connection per call.
 * What it used to decide itself with a `HostAdmin` in reach is decided here instead, before it runs:
 *
 * - **Which connection.** A binding records the account its connection is keyed on and the scope that
 *   owns it, and every open names both ({@link openKeyedConnection}). The connection opened must be the
 *   one the binding or the request names, so the credential that reads and the identity that lands
 *   are one connection.
 * - **A scope's own connection lands in that scope alone** (#3201): refused at bind, at the sweep and
 *   at a dispatch, before the provider is called.
 * - **The landing key.** A binding is refused while its connection does not hold the key in the scope,
 *   and a dispatch waits for it (its write would otherwise happen and its landing fail for good).
 * - **The bindings**, kept where the connector kept them (`<provider>:binding:<scopeId>`), in the same
 *   shape: moving the code moved no row.
 *
 * The connector is handed, per call: the credential; a `fetch` that records each call as a use of the
 * connection as it is made; for a scoped call, a door into the one scope that lands as the connection;
 * and for a sweep, the connection's state for that one scope ({@link keyedScopeState}). Those two doors
 * are in-process only: the contract does not carry a scope or connector state over a hop for a
 * first-party provider yet.
 */

/** A binding as a keyed provider's connector stored it, and as the platform keeps it now. */
export interface KeyedBinding {
  scopeId: string;
  tenantId: string;
  vertical: string;
  /** The operation the connector's records land through, as the connection. */
  operation: string;
  /** The key `operation` checks, which the connection must hold in the scope. */
  permission: string;
  /** The account the connection is keyed on; absent for one made before its provider was keyed. */
  externalAccountRef?: string | null;
  /** The scope that owns the connection; absent for the tenant's. */
  ownerScopeId?: string | null;
  boundAt: string;
  /** The connector's own record of its sweep (its cursor and health), which it reads and writes as `ctx.state`'s `sync`. */
  lastSync?: unknown;
}

/** The `ctx.state` key a scoped sweep's own record is kept under, on its binding. */
export const KEYED_SYNC_STATE = 'sync';

/** A door into one scope, opened as the connection. */
export type KeyedScopeDoor = (connectionId: string, scopeId: string) => Promise<{ invoke(operation: string, input?: unknown): Promise<unknown> }>;

/** What a call served in this process is handed beside the request. */
export interface KeyedCallIo {
  /** The fetch the provider is called through; each call is recorded against the connection. */
  fetch: FetchLike;
  /** The scope a scoped role lands in. */
  scope?: KeyedScopeDoor;
  /** The connection's state for the scope a `sweep` is for. */
  state?: ConnectionContext['state'];
  /**
   * Throw what the connector threw: the drain reads a dispatch's status and code off the error. A
   * connector that answers those facts in its `ok: false` (WooCommerce, #3377) ignores this, and its
   * failed answer is rethrown here as a {@link ConnectorCallFailed}, which the drain reads as the throw.
   */
  rethrow?: boolean;
  /**
   * Record one use against the connection the call is for, for a connector that answers its probe from
   * its own script: the use the script reports is recorded here, since that call's own `fetch` is not
   * this one. Handed to a stored connection's probe only; a connector served in this process never
   * calls it, as its `fetch` already records.
   */
  recordUse?: (use: ConnectionUseOutcomeWire) => Promise<void>;
  /**
   * The connection's own state (not a scope's), handed to a scope's sweep so a connector that places it on its
   * script can keep that call's landing door there (§5.1). A connector served in process never reads it.
   */
  connectionState?: FirstPartyConnectionState;
}

/**
 * D-81 (#3640): where a connection's credential meets the egress it is handed with, the platform
 * holds that egress to the binding the connector declares. A guard wraps one `fetch` for one opened
 * credential; the control plane builds it from its registration's `credentialHosts` and decides
 * whether it refuses or only observes. A host that passes none (a node self-host) hands the egress
 * on as it was.
 */
export interface CredentialGuardAt {
  provider: string;
  /** The connection the credential is, or `null` for a candidate not stored yet. */
  connectionId: string | null;
  /** The opened credential. A value that is not a string is not watched. */
  secret: Readonly<Record<string, unknown>>;
  /**
   * Set only where the guard wraps a `fetch` that ALREADY records each call against the connection
   * (the drain's `ctx.connection`), or one nothing records: a refused call never reaches that
   * recorder, so the guard records the refusal itself. Where the guard sits beneath the recorder,
   * the recorder sees the refusal as a failed call, and this is left unset.
   */
  recordRefusal?(use: ConnectionUseOutcome): Promise<void>;
}
export type CredentialGuard = (fetch: FetchLike, at: CredentialGuardAt) => FetchLike;

export interface KeyedConnectorSpec {
  readonly provider: string;
  /** D-81: holds each call's egress to the opened credential's binding, beneath the use recorder. */
  readonly guard?: CredentialGuard;
  /** Serve one call in this process. A call it refuses throws; a call that ran answers the contract. */
  serve(request: ConnectorScriptCallRequest, io: KeyedCallIo): Promise<ConnectorCallResponse>;
  /**
   * How a sweep's own record is written back onto its binding row: a plain put of the row as the sweep
   * read it (`put`, the default), or only if the row still holds what the sweep read (`swap`),
   * so a scope unbound or re-bound while the pass ran keeps what was written meanwhile.
   */
  readonly syncWrite?: 'put' | 'swap';
  /**
   * #3377 (Fortnox): the key prefix a stored connection's probe may write, answered as the call's
   * `state` and written to the connection's state once the probe answered. Fortnox's records what the
   * company's consent covers, which a console reads back. Absent, a probe that answers a write is
   * refused, as is a write outside the prefix.
   */
  readonly probeWrites?: string;
  /** The write requests this connector dispatches, and the connection each names. */
  readonly dispatch?: {
    readonly events: readonly string[];
    connectionOf(event: DomainEvent): ConnectionId;
  };
}

const bindingPrefix = (provider: string): string => `${provider}:binding:`;
const bindingKey = (provider: string, scope: string): string => `${bindingPrefix(provider)}${scope}`;
const isBinding = (v: unknown): v is KeyedBinding => v !== null && typeof v === 'object';
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** A connection row as the inspection routes hand it: its id, and the account and owner it is keyed on. */
export type KeyedConnectionRow = Pick<Connection, 'id' | 'tenantId' | 'vertical' | 'externalAccountRef' | 'ownerScopeId'>;

export interface KeyedBindTarget {
  tenantId: string;
  scopeId: string;
  vertical: string;
  operation: string;
  permission: string;
  /** Internal automatic-pass path: the declaration was checked and its grant follows this write. */
  grantPreflighted?: boolean;
  now?: () => number;
}

export interface KeyedBindings {
  /** Land this connection's records in one scope. Refuses another scope for a scope's own, and a missing key. */
  bind(host: ScopeHost, row: Pick<Connection, 'id' | 'tenantId' | 'externalAccountRef' | 'ownerScopeId'>, target: KeyedBindTarget): Promise<KeyedBinding>;
  /** Every scope this connection lands in. Tombstones are left out. */
  list(host: ScopeHost, connectionId: ConnectionId, of?: ConnectionOfTenant): Promise<KeyedBinding[]>;
  /** Stop landing in one scope: a tombstone, as for every connector-state row. */
  unbind(host: ScopeHost, connectionId: ConnectionId, scopeId: string, of?: ConnectionOfTenant): Promise<void>;
  /** The binding to one scope, or null. `of`: the connection's tenant, for a caller that opened it (K-68). */
  read(admin: HostAdmin, connectionId: ConnectionId, scopeId: string, of?: ConnectionOfTenant): Promise<KeyedBinding | null>;
}

/**
 * What refuses a binding before anything is opened or written: another scope for a scope's own
 * connection, and a connection that does not hold the landing key in the scope (unless the automatic
 * pass checked the declaration and grants the key after this write).
 */
async function refuseUnbindable(
  host: Pick<ScopeHost, 'connectionGrantsInScope'>,
  row: Pick<Connection, 'id' | 'ownerScopeId'>,
  input: Pick<KeyedBindTarget, 'tenantId' | 'scopeId' | 'permission' | 'grantPreflighted'>,
): Promise<void> {
  const tenant = tenantIdSchema.parse(input.tenantId);
  const scope = scopeIdSchema.parse(input.scopeId);
  if (row.ownerScopeId && row.ownerScopeId !== input.scopeId) {
    throw new Error(`connection ${row.id} is scope ${row.ownerScopeId}'s own, and lands in that scope alone, not ${input.scopeId}`);
  }
  if (input.grantPreflighted) return;
  const granted = await host.connectionGrantsInScope(tenant, scope);
  // #4857: held on the whole scope; a key on one entity of it is not.
  if (!granted.some((g) => g.connectionId === row.id && g.permission === input.permission && !g.entity)) {
    throw new Error(
      `connection ${row.id} does not hold '${input.permission}' on scope ${input.scopeId} — ` +
        `a sweep would read the provider and then fail to land it. Grant it first (grantToConnection), then bind.`,
    );
  }
}

export function keyedBindings(provider: string): KeyedBindings {
  return {
    async bind(host, row, input) {
      await refuseUnbindable(host, row, input);
      const binding: KeyedBinding = {
        scopeId: input.scopeId,
        tenantId: input.tenantId,
        vertical: input.vertical,
        operation: input.operation,
        permission: input.permission,
        ...(row.externalAccountRef ? { externalAccountRef: row.externalAccountRef } : {}),
        ...(row.ownerScopeId ? { ownerScopeId: row.ownerScopeId } : {}),
        boundAt: new Date(input.now?.() ?? Date.now()).toISOString(),
      };
      await host.admin.putConnectorState(row.id, bindingKey(provider, input.scopeId), binding, { tenantId: row.tenantId });
      return binding;
    },
    async list(host, connectionId, of) {
      const rows = await host.admin.listConnectorState(connectionId, bindingPrefix(provider), of);
      return rows.map((r) => r.value).filter(isBinding);
    },
    async unbind(host, connectionId, scopeId, of) {
      await host.admin.putConnectorState(connectionId, bindingKey(provider, scopeId), null, of);
    },
    async read(admin, connectionId, scopeId, of) {
      const stored = await admin.getConnectorState(connectionId, bindingKey(provider, scopeId), of);
      return isBinding(stored) ? stored : null;
    },
  };
}

/** Which connection an open is for: the account and owner it is keyed on, and the id the caller acts for. */
export interface KeyedSelect {
  account?: string | null;
  owner?: string | null;
  expected?: ConnectionId;
  /**
   * D-93 Q4: the caller sends nothing, or sends through {@link egressOfConnection}, so a connection
   * answered from a recording may be handed to it. Absent, such a connection is refused.
   */
  recorded?: true;
}

/** The network a connection's calls reach: its environment's recording when it is answered from one (D-93 Q4), else `fetch`. */
export const egressOfConnection = (open: OpenConnection, fetch: FetchLike): FetchLike =>
  open.recorded ? recordedConnectorFetch(open.recorded, open.provider) : fetch;

/**
 * Open one keyed connection's credential.
 *
 * A tenant may connect several accounts to one app, one connection each, so a read that names no
 * account throws once there are two. `account` names it: the row's own where the caller holds the
 * row, else the account the binding records. With no connection on that account (one made before its
 * provider was keyed holds none, and is then the app's only one) the read names no account.
 *
 * `owner` opens a scope's OWN connection (#3201); without it only the tenant's is ever opened, so a
 * scope's own credential is never read for another scope or for the tenant.
 *
 * `expected` is the connection the caller acts for: whatever the store found, another is refused.
 */
export async function openKeyedConnection(admin: HostAdmin, provider: string, tenant: string, vertical: string, select: KeyedSelect): Promise<OpenConnection> {
  const as = select.recorded ? { recorded: true as const } : undefined;
  const t = tenantIdSchema.parse(tenant);
  const owner = select.owner ? scopeIdSchema.parse(select.owner) : undefined;
  const open =
    (select.account ? await admin.openConnection(t, vertical, provider, select.account, owner, as) : undefined) ??
    (await admin.openConnection(t, vertical, provider, undefined, owner, as));
  if (!open) throw new Error(`no live '${provider}' connection for tenant ${tenant} / app '${vertical}'`);
  if (select.expected !== undefined && open.id !== select.expected) {
    throw new Error(
      `binding names connection ${select.expected}, but the live '${provider}' connection for tenant ${tenant} / ` +
        `app '${vertical}' is ${open.id}. Re-bind the scope against ${open.id}.`,
    );
  }
  return open;
}

/** `fetch`, held to `open`'s credential by the spec's guard when it has one. */
function guardedFor(spec: Pick<KeyedConnectorSpec, 'provider' | 'guard'>, fetch: FetchLike, connectionId: string | null, secret: Readonly<Record<string, unknown>>): FetchLike {
  return spec.guard ? spec.guard(fetch, { provider: spec.provider, connectionId, secret }) : fetch;
}

/** A `fetch` that records every call against the connection as it is made: its health (§3.7). `of`: its tenant (K-68). */
export function recordingFetch(admin: HostAdmin, provider: string, connectionId: ConnectionId, fetch: FetchLike, of?: ConnectionOfTenant): FetchLike {
  return async (input, init) => {
    const started = Date.now();
    try {
      const res = await fetch(input, init);
      await admin.recordConnectionUse(connectionId, settleConnectionUse(provider, Date.now() - started, { response: res }), of);
      return res;
    } catch (err) {
      await admin.recordConnectionUse(connectionId, settleConnectionUse(provider, Date.now() - started, { error: err }), of);
      throw err;
    }
  };
}

/**
 * The connection's state for the one scope a sweep is for, kept at the keys the connector wrote before
 * #3377, so no row moves:
 *
 * - {@link KEYED_SYNC_STATE} is the binding row's `lastSync`. A write puts the row as the sweep read it
 *   with the new record (`put`), or swaps it in only while the row still holds what was read (`swap`);
 *   a swap that finds the row changed writes nothing, and the change made meanwhile wins.
 * - Any other key is `<namespace>:<key>`, kept at `<provider>:<namespace>:<scopeId>:<key>` — WooCommerce's
 *   delivered ids, `woocommerce:seen:<scopeId>:products:3`. A list names a namespace too. The `binding`
 *   namespace is the platform's, and refused.
 *
 * A deleted key reads as absent and is not listed.
 */
export function keyedScopeState(
  admin: HostAdmin,
  provider: string,
  connectionId: ConnectionId,
  binding: KeyedBinding,
  mode: 'put' | 'swap' = 'put',
  of?: ConnectionOfTenant,
): ConnectionContext['state'] {
  const scoped = (key: string): { base: string; raw: string } => {
    const at = key.indexOf(':');
    if (at <= 0) throw new Error(`${provider}: a state key is '<namespace>:<key>', not '${key}'`);
    const ns = key.slice(0, at);
    if (ns === 'binding') throw new Error(`${provider}: the 'binding' state namespace is the platform's`);
    const base = `${provider}:${ns}:${binding.scopeId}:`;
    return { base, raw: `${base}${key.slice(at + 1)}` };
  };
  let row = binding;
  return {
    get: async (key) => {
      if (key === KEYED_SYNC_STATE) return row.lastSync ?? undefined;
      return (await admin.getConnectorState(connectionId, scoped(key).raw, of)) ?? undefined;
    },
    put: async (key, value) => {
      if (key !== KEYED_SYNC_STATE) {
        await admin.putConnectorState(connectionId, scoped(key).raw, value, of);
        return;
      }
      const { lastSync: _, ...rest } = row;
      const next: KeyedBinding = value === null ? rest : { ...rest, lastSync: value };
      const at = bindingKey(provider, binding.scopeId);
      if (mode === 'put') await admin.putConnectorState(connectionId, at, next, of);
      else if (!(await admin.swapConnectorState(connectionId, at, row, next, of))) return;
      row = next;
    },
    list: async (prefix = '') => {
      const { base, raw } = scoped(prefix);
      const ns = prefix.slice(0, prefix.indexOf(':'));
      const rows = await admin.listConnectorState(connectionId, raw, of);
      return rows.filter((r) => r.value !== null && r.value !== undefined).map((r) => ({ key: `${ns}:${r.key.slice(base.length)}`, value: r.value }));
    },
  };
}

/** The opened credential, as a call carries it: string fields only. */
function callSecret(open: OpenConnection): Record<string, string> {
  const secret: Record<string, string> = {};
  for (const [key, value] of Object.entries(open.secret as Record<string, unknown>)) {
    if (typeof value !== 'string') throw new Error(`the stored credential of connection ${open.id} holds a non-string value under '${key}'`);
    secret[key] = value;
  }
  return secret;
}

const callConnection = (provider: string, open: OpenConnection, externalAccountRef: string | null | undefined) => ({
  id: open.id,
  tenantId: tenantIdSchema.parse(open.tenantId),
  vertical: open.vertical,
  provider,
  externalAccountRef: externalAccountRef ?? null,
  expiresAt: open.expiresAt === null ? null : instant.parse(open.expiresAt),
  secret: callSecret(open),
});

/** A stored binding as the contract carries it. A keyed binding takes no options. */
export function keyedContractBinding(binding: KeyedBinding): VerticalConnectorBinding {
  return verticalConnectorBinding.parse({
    scopeId: binding.scopeId,
    operation: binding.operation,
    permission: binding.permission,
    options: {},
    declared: {},
    boundAt: binding.boundAt,
  });
}

/**
 * A keyed connector's `sweep` result: a `connectorSweepResult` (`landed`, `more`) with the scope's
 * outcome beside it, which the platform reads to report the scope as synced, unchanged or failed. A
 * sweep that stopped part-way answers here rather than failing the call: what did land is kept.
 */
const keyedSweepResult = connectorSweepResult.extend({
  outcome: z.union([
    z.object({ ok: z.literal(true), scopeId: z.string() }).passthrough(),
    z.object({ ok: z.literal(false), scopeId: z.string(), error: z.string(), said: z.string().optional() }),
  ]),
});

export interface KeyedSweepResult {
  found: number;
  /** Each scope that landed something, with the connector's own account of it. */
  synced: Record<string, unknown>[];
  unchanged: number;
  /** What every binding landed together: the count the pass reads to tell a sweep that changed nothing. */
  landed: number;
  /** `error` is staff's; `said`, when present, is what the binding's tenant may read about it (#3235). */
  failed: { scopeId: string; error: string; said?: string; whole?: true }[];
}

/**
 * `bound`, starting after the binding the last pass started with. The bindings of one connection are
 * polled one after another inside the one time limit a pass gives it (`budgetedFetch`), so in a fixed
 * order a first binding with a long catch-up spends it all and those after it are never read. Taking
 * turns rather than parts of the limit gives each one a whole pass, which a large shop's reconcile
 * needs. Recorded before anything is read, so a pass that dies still moves the turn on.
 */
async function inTurn(
  host: ScopeHost,
  provider: string,
  connectionId: ConnectionId,
  bound: KeyedBinding[],
  of?: ConnectionOfTenant,
): Promise<KeyedBinding[]> {
  if (bound.length < 2) return bound;
  const key = `${provider}:turn`;
  const last = await host.admin.getConnectorState(connectionId, key, of);
  const at = (bound.findIndex((b) => b.scopeId === last) + 1) % bound.length;
  await host.admin.putConnectorState(connectionId, key, bound[at]!.scopeId, of);
  return [...bound.slice(at), ...bound.slice(0, at)];
}

/**
 * Poll every scope a connection is bound to, in turn ({@link inTurn}): one contract `sweep` call per
 * binding, each handed the connection the binding records, its scope and its state. A binding that
 * cannot be swept fails alone.
 */
export function keyedSweeper(spec: KeyedConnectorSpec): ConnectorSweeper {
  const bindings = keyedBindings(spec.provider);
  return async (host, connectionId, opts): Promise<KeyedSweepResult> => {
    const result: KeyedSweepResult = { found: 0, synced: [], unchanged: 0, landed: 0, failed: [] };
    const bound = (await bindings.list(host, connectionId, opts.of)).filter((b) => !opts.inactiveScopes?.has(b.scopeId));
    for (const binding of await inTurn(host, spec.provider, connectionId, bound, opts.of)) {
      result.found += 1;
      try {
        // A scope's own connection lands in that scope alone, whatever wrote the binding (#3201).
        if (binding.ownerScopeId && binding.ownerScopeId !== binding.scopeId) {
          throw new Error(`connection ${connectionId} is scope ${binding.ownerScopeId}'s own, and is bound to ${binding.scopeId}; nothing was read`);
        }
        const open = await openKeyedConnection(host.admin, spec.provider, binding.tenantId, binding.vertical, {
          account: binding.externalAccountRef,
          owner: binding.ownerScopeId,
          expected: connectionId,
          recorded: true,
        });
        const response = await spec.serve(
          {
            role: 'sweep',
            provider: spec.provider,
            connection: callConnection(spec.provider, open, binding.externalAccountRef),
            binding: keyedContractBinding(binding),
            state: [],
          },
          {
            fetch: recordingFetch(host.admin, spec.provider, connectionId, guardedFor(spec, egressOfConnection(open, opts.fetch), connectionId, open.secret), { tenantId: tenantIdSchema.parse(open.tenantId) }),
            scope: (id, scope) => host.getConnectorScope(connectionIdSchema.parse(id), scopeIdSchema.parse(scope), { tenantId: tenantIdSchema.parse(open.tenantId) }),
            // Opened by the binding's tenant and held to this id, so the connection is that tenant's.
            state: keyedScopeState(host.admin, spec.provider, connectionId, binding, spec.syncWrite, { tenantId: tenantIdSchema.parse(open.tenantId) }),
            connectionState: connectionStateOf(host.admin, connectionIdSchema.parse(connectionId), { tenantId: tenantIdSchema.parse(open.tenantId) }),
            recordUse: (use) => host.admin.recordConnectionUse(connectionIdSchema.parse(connectionId), use, { tenantId: tenantIdSchema.parse(open.tenantId) }),
            rethrow: true,
          },
        );
        if (!response.ok) throw new Error(response.error);
        const { landed, outcome } = keyedSweepResult.parse(response.result);
        if (!outcome.ok) {
          result.failed.push({ scopeId: outcome.scopeId, error: outcome.error, ...(outcome.said === undefined ? {} : { said: outcome.said }), ...(landed === 0 ? { whole: true as const } : {}) });
        } else if (landed > 0) {
          result.landed += landed;
          const { ok: _, ...synced } = outcome;
          result.synced.push(synced);
        } else {
          result.unchanged += 1;
        }
      } catch (err) {
        result.failed.push({ scopeId: binding.scopeId, error: message(err), whole: true });
      }
    }
    return result;
  };
}

/**
 * A hosted directory's words for a call naming a tenant the connection is not of (K-68). They cross the
 * object's RPC boundary as a message only, so the message is what is matched.
 */
const OTHER_TENANTS_CONNECTION = /\bconnection \S+ does not belong to tenant \S+/;

/**
 * A keyed connector's write-back dispatch, over the contract. The request names its connection
 * (`spec.dispatch.connectionOf`), and the platform writes only through a connection BOUND to the
 * scope that asked, of that scope's tenant and app: a scope cannot write to an account it is not
 * delivered from. Before the connector runs:
 *
 * - an event it does not route is ignored;
 * - no binding, another tenant's or app's, or a scope's own connection bound elsewhere, is a terminal
 *   refusal (a request names a record the scope was delivered, so binding later does not retry it);
 * - a connection that does not hold the landing key yet is retried, since the write would happen and
 *   its landing then fail for good.
 *
 * What the connector throws reaches the drain unchanged, so its status still decides terminality; a
 * failure it answers instead (WooCommerce, #3377) is rethrown as a {@link ConnectorCallFailed} carrying
 * the same status, origin and code, which the drain settles as it settled the throw.
 *
 * `opts.own` (#3530 step 6) is the dispatch a named environment given connections of its own runs:
 * it writes only through a connection the asking scope OWNS, opened by that owner, and refuses one of
 * the tenant's (production's) even when a binding of it sits on the scope. A binding that claims the
 * scope as its owner while the connection is not the scope's own opens the scope's own (`owner`), which
 * is not the connection named (`expected`), so nothing is written. Without it, the dispatch is
 * production's, unchanged.
 */
export function keyedDispatch(spec: KeyedConnectorSpec, deps: { host: ScopeHost; fetch: FetchLike }, opts?: { own?: boolean }): ConnectorHandler {
  const routes = spec.dispatch;
  if (!routes) throw new Error(`${spec.provider} dispatches nothing`);
  const bindings = keyedBindings(spec.provider);
  const { host } = deps;
  return async (ctx, event) => {
    if (!routes.events.includes(event.type)) return;
    const connectionId = routes.connectionOf(event);
    // K-68: the binding is read naming the asking scope's tenant, the only tenant this dispatch writes for.
    // The connection id comes from the request, so a hosted directory refuses one of another tenant's
    // before reading anything: the same answer as no binding, and as final.
    const binding = await bindings
      .read(ctx.admin, connectionId, ctx.scopeId, { tenantId: tenantIdSchema.parse(ctx.tenantId) })
      .catch((e: unknown) => {
        if (e instanceof Error && OTHER_TENANTS_CONNECTION.test(e.message)) return null;
        throw e;
      });
    if (!binding || binding.scopeId !== ctx.scopeId || binding.tenantId !== ctx.tenantId || binding.vertical !== ctx.vertical) {
      throw new ConnectorRefusal(
        `connection ${connectionId} is not bound to scope ${ctx.scopeId}, so it writes nothing for it. ` +
          `A request names the connectionId of a record this scope was delivered.`,
      );
    }
    if (binding.ownerScopeId && binding.ownerScopeId !== binding.scopeId) {
      throw new ConnectorRefusal(`connection ${connectionId} is scope ${binding.ownerScopeId}'s own, and writes for that scope alone`);
    }
    if (opts?.own && binding.ownerScopeId !== ctx.scopeId) {
      throw new ConnectorRefusal(
        `connection ${connectionId} is the tenant's, which is production's: a named environment writes only through ` +
          `a connection of its own, so nothing was written for scope ${ctx.scopeId}`,
      );
    }
    const granted = await host.connectionGrantsInScope(tenantIdSchema.parse(ctx.tenantId), scopeIdSchema.parse(ctx.scopeId));
    // #4857: held on the whole scope; a key on one entity of it is not.
    if (!granted.some((g) => g.connectionId === connectionId && g.permission === binding.permission && !g.entity)) {
      throw new Error(
        `connection ${connectionId} does not hold '${binding.permission}' on scope ${ctx.scopeId} yet, so the record ` +
          `could not land after the write; retried once the connector pass delivers the grant`,
      );
    }
    const open = await openKeyedConnection(host.admin, spec.provider, binding.tenantId, binding.vertical, {
      account: binding.externalAccountRef,
      owner: binding.ownerScopeId,
      expected: connectionId,
      recorded: true,
    });
    const response = await spec.serve(
      {
        role: 'dispatch',
        provider: spec.provider,
        connection: callConnection(spec.provider, open, binding.externalAccountRef),
        scopeId: scopeIdSchema.parse(ctx.scopeId),
        binding: keyedContractBinding(binding),
        event,
        state: [],
      },
      {
        fetch: recordingFetch(host.admin, spec.provider, connectionId, guardedFor(spec, egressOfConnection(open, deps.fetch), connectionId, open.secret), { tenantId: tenantIdSchema.parse(open.tenantId) }),
        scope: (id, scope) => host.getConnectorScope(connectionIdSchema.parse(id), scopeIdSchema.parse(scope), { tenantId: tenantIdSchema.parse(open.tenantId) }),
        rethrow: true,
      },
    );
    if (!response.ok) throw new ConnectorCallFailed(response);
  };
}

/** A keyed connector's two probes, its credential read and its `bind`, over the contract. */
export function keyedInspection(spec: KeyedConnectorSpec, deps: { fetch: FetchLike }) {
  const bindings = keyedBindings(spec.provider);
  const probeOf = (response: ConnectorCallResponse): ConnectionProbe => {
    if (!response.ok) throw new ConnectorCallFailed(response);
    // Handed on unparsed, as an in-process probe always was: the routes parse it.
    return response.result as ConnectionProbe;
  };
  /** A probe's answered writes, each under the spec's `probeWrites` prefix; nothing is written if one is not. */
  const written = (response: ConnectorCallResponse): { key: string; value: unknown }[] => {
    if (!response.ok) return [];
    const prefix = spec.probeWrites;
    const outside = response.state.find((w) => prefix === undefined || !w.key.startsWith(prefix));
    if (outside) throw new Error(`the ${spec.provider} connector's probe wrote '${outside.key}', which a probe of it may not write`);
    return response.state;
  };
  const openRow = (host: ScopeHost, row: KeyedConnectionRow) =>
    openKeyedConnection(host.admin, spec.provider, row.tenantId, row.vertical, { account: row.externalAccountRef, owner: row.ownerScopeId, expected: row.id, recorded: true });
  return {
    /** The stored connection's probe, of the credential the row is keyed on. Verifying is itself a use. */
    probe: async (host: ScopeHost, row: KeyedConnectionRow): Promise<ConnectionProbe> => {
      const open = await openRow(host, row);
      const response = await spec.serve(
        { role: 'probe', provider: spec.provider, connection: callConnection(spec.provider, open, row.externalAccountRef), state: [] },
        {
          fetch: recordingFetch(host.admin, spec.provider, open.id, guardedFor(spec, egressOfConnection(open, deps.fetch), open.id, open.secret), { tenantId: tenantIdSchema.parse(open.tenantId) }),
          rethrow: true,
          recordUse: (use) => host.admin.recordConnectionUse(open.id, use, { tenantId: tenantIdSchema.parse(open.tenantId) }),
        },
      );
      for (const { key, value } of written(response)) await host.admin.putConnectorState(open.id, key, value, { tenantId: tenantIdSchema.parse(open.tenantId) });
      return probeOf(response);
    },
    /** A credential not stored yet: no connection exists, so nothing is recorded. */
    probeCandidate: async (secret: Record<string, string>): Promise<ConnectionProbe> =>
      probeOf(await spec.serve({ role: 'probe-candidate', provider: spec.provider, secret }, { fetch: guardedFor(spec, deps.fetch, null, secret), rethrow: true })),
    /** The row's opened credential, for the connector's own summary of it. */
    secret: async (host: ScopeHost, row: KeyedConnectionRow): Promise<Readonly<Record<string, unknown>>> => (await openRow(host, row)).secret as Record<string, unknown>,
    /**
     * Bind one scope over the contract's `bind` role (#3377; Stripe the first keyed provider to speak
     * it). What the platform decides is decided first, before the credential is opened: a scope's own
     * connection binds that scope alone, and the connection must hold the landing key there. Then the
     * row is opened by the account and owner it is keyed on, refused if the live connection is another,
     * and the connector is called with the options as declared. A keyed binding keeps none, so a
     * connector that answers any is refused rather than have them dropped. The binding is kept where
     * {@link keyedBindings} keeps it, in its shape: what the connector's own code reads back.
     *
     * A refusal reaches the caller as the connector threw it, since a person may be waiting on the
     * form. The `fetch` it is handed records each call as it is made, so uses it answers are not
     * recorded again; a connector that binds calls nothing, Stripe's included.
     */
    bind: async (host: ScopeHost, row: KeyedConnectionRow, target: KeyedBindTarget, options: Record<string, unknown> = {}): Promise<KeyedBinding> => {
      await refuseUnbindable(host, row, target);
      const open = await openRow(host, row);
      const response = await spec.serve(
        {
          role: 'bind',
          provider: spec.provider,
          connection: callConnection(spec.provider, open, row.externalAccountRef),
          scopeId: scopeIdSchema.parse(target.scopeId),
          options,
        },
        { fetch: recordingFetch(host.admin, spec.provider, open.id, guardedFor(spec, egressOfConnection(open, deps.fetch), open.id, open.secret), { tenantId: tenantIdSchema.parse(open.tenantId) }), rethrow: true },
      );
      if (!response.ok) throw new ConnectorCallFailed(response);
      if (response.state.length > 0) throw new Error(`the ${spec.provider} connector wrote connector state, which a bind never does`);
      const answered = connectorBindResult.safeParse(response.result);
      if (!answered.success) throw new Error(`the ${spec.provider} connector answered a binding that does not read as one`);
      if (Object.keys(answered.data.options).length > 0) {
        throw new Error(`the ${spec.provider} connector answered binding options, which a keyed binding does not keep`);
      }
      // Checked above, before the credential was opened.
      return bindings.bind(host, row, { ...target, grantPreflighted: true });
    },
  };
}
