import {
  binderOf,
  ConnectorRevokeUnsupported,
  connectionUsableBy,
  declaredLandingFor,
  onRequestLandingFor,
  readSweepMarker,
  ulid,
  withheldOpsFailure,
  type ConnectionBinder,
  type ConnectionLandingOptionsInput,
  type ScopeHost,
} from '@substrat-run/kernel';
import {
  permissionKey,
  connectionBindRequest,
  connectionEntityBindRequest,
  connectionBindResult,
  connectionUnbindRequest,
  connectionUnbindResult,
  connectionRevokeRequest,
  connectionRevokeResult,
  connectionBindingHealth,
  connectionBindingsRequest,
  connectionBindingsResult,
  connectionSyncRequest,
  connectionSyncResult,
  connectionCheckoutRequest,
  connectionCheckoutResult,
  connectionPersonWaitLine,
  connectionPersonWaitOf,
  isVerticalConnectorProvider,
  type ConnectorPersonWait,
  type Connection,
  type ConnectionReach,
  type ConnectionBindingsResult,
  type ConnectionSyncResult,
  type ConnectionBindRequest,
  type ConnectionBindResult,
  type EntityRef,
  type ConnectionCheckoutRequest,
  type ConnectionCheckoutResult,
  type ConnectionUnbindResult,
  type ConnectionRevokeResult,
  type PlatformActorId,
  type Scope,
} from '@substrat-run/contracts';
import type { z } from '@substrat-run/contracts';
import type { ConnectionScopeBinding } from '@substrat-run/control-plane-client';
import { ConnectionRelayError, connectionReachOfScope, PREVIEW_CONNECTIONS_REFUSAL, PROVEN_CALLER_REFUSAL } from './connection-relay.js';
import { connectionBindingOptions } from './connection-binding-options.js';
import { auditedChange } from './audited-change.js';
import { sharedWithScope } from './connection-shares.js';

/**
 * The binding relays (#2732): `/internal/connections/bind` and `/internal/connections/unbind`, how a
 * scope binds its OWN connection (one made with the upsert relay's `owner: 'scope'`) to itself, with
 * its own options, and unbinds it again, from the vertical's own screen; and
 * `/internal/connections/bindings`, how it reads those bindings back with their sweep status.
 *
 * The same shape as the upsert relay (connections.md §3.5.2): the vertical's operation is the
 * authorizing act (`ctx.check`), and its worker makes the call. What is bound is never the
 * caller's to name:
 *
 * - **The vertical is the directory's**, re-derived from the scope's record.
 * - **The connection is the scope's own.** It is live, of that (tenant, vertical), and owned by the
 *   named scope. Any other answers exactly as an unknown connection does.
 * - **The landing is the running version's.** It is the `on-request` landing that version declares
 *   for the provider, so the operation and key come from the declaration (as the connector pass
 *   reads one), and the options are the scope's, validated by the connector's own bind.
 * - **Binding grants the declared key on that one scope**, in the pass's order. **Unbinding** takes
 *   it back there (`revokeFromConnection`) and drops the binding; what the scope landed stays.
 */
export interface ConnectionBindingRelayOptions {
  /** Whether the call's caller was established as the scope it names. Every call here requires it. */
  proven: boolean;
  /** The connector pass's own reader and binders, so a scope binds as the pass would. */
  landings: ConnectionLandingOptionsInput;
}

/**
 * The fixed fields of a binding as a binder answers it; the rest are its options. `ownerScopeId` is
 * the connection's owner a scope-owned connector records beside its account (#3201), never an option.
 */
const FIXED = new Set([
  'tenantId', 'scopeId', 'vertical', 'operation', 'permission', 'boundAt', 'connectionId', 'externalAccountRef', 'ownerScopeId', 'grantPreflighted', 'permissionHeld',
]);

function parsed<T extends z.ZodTypeAny>(schema: T, body: unknown, what: string): z.infer<T> {
  const r = schema.safeParse(body);
  if (r.success) return r.data;
  const first = r.error.issues[0];
  throw new ConnectionRelayError(`invalid ${what} request: ${first ? `${first.path.join('.') || '(root)'} — ${first.message}` : 'malformed body'}`, 400);
}

/** A binding's inspection notes, never its options. */
const INSPECTION = new Set(['permissionInspectionError', 'auditWarning', 'health']);

/**
 * #3410: the binding a scope holds to one of its own connections, as the bind relay answers one
 * (its options, never its fixed fields or inspection notes), or null when it holds none. A refused
 * re-bind writes nothing, so a binding made earlier stays and keeps syncing; a caller reporting the
 * refusal reads this rather than calling the scope unbound.
 */
export async function heldScopeBinding(
  host: ScopeHost,
  actor: PlatformActorId,
  input: { tenantId: Scope['tenantId']; scopeId: Scope['id']; connectionId: Connection['id'] },
  landings: ConnectionLandingOptionsInput,
): Promise<{ scopeId: string; options: Record<string, unknown> } | null> {
  const connection = (await host.admin.listConnections(actor, { tenantId: input.tenantId, ownerScopeId: input.scopeId })).find(
    (c) => c.id === input.connectionId,
  );
  const binder = connection ? binderOf(landings, connection) : undefined;
  if (!connection || !binder) return null;
  const binding = (await binder.list(host, connection)).find((b) => b.scopeId === input.scopeId) as Record<string, unknown> | undefined;
  if (!binding) return null;
  return {
    scopeId: input.scopeId,
    options: Object.fromEntries(Object.entries(binding).filter(([k]) => !FIXED.has(k) && !INSPECTION.has(k))),
  };
}

/**
 * The named scope, for a caller proven to be it, of a vertical, with the connections its effects may
 * go through (#3530 step 6): an install's are the tenant's and its own; the scope of a named
 * environment given connections of its own has its own alone. Every other scope is refused.
 */
export async function effectScope(
  host: ScopeHost,
  actor: PlatformActorId,
  input: { tenantId: Scope['tenantId']; scopeId: Scope['id'] },
  options: Pick<ConnectionBindingRelayOptions, 'proven'>,
): Promise<Scope & { vertical: string; reach: Exclude<ConnectionReach, 'none'> }> {
  if (!options.proven) throw new ConnectionRelayError(PROVEN_CALLER_REFUSAL, 403);
  const scope = await host.admin.getScopeRecord(actor, input.tenantId, input.scopeId);
  if (!scope?.vertical) throw new ConnectionRelayError('scope has no app bound', 404);
  const reach = await connectionReachOfScope(host, actor, scope);
  if (reach === 'none') throw new ConnectionRelayError(PREVIEW_CONNECTIONS_REFUSAL, 403);
  return { ...scope, vertical: scope.vertical, reach };
}

/**
 * The scope, the connection it may bind and the provider's binder, or the refusal. All both relays
 * need. The connection is the scope's own, or (#4823, D-99) a live connection of the tenant whose
 * share list names the scope, for an install alone: an environment never reaches the tenant's
 * (#3530). Any other answers as an id that does not exist, so a scope learns nothing of the rest.
 */
async function ownConnection(
  host: ScopeHost,
  actor: PlatformActorId,
  input: { tenantId: Scope['tenantId']; scopeId: Scope['id']; connectionId: Connection['id'] },
  options: ConnectionBindingRelayOptions,
): Promise<{ scope: Scope; connection: Connection; binder: ConnectionBinder; shared: boolean }> {
  const scope = await effectScope(host, actor, input, options);
  const candidate = (await host.admin.listConnections(actor, { tenantId: input.tenantId, vertical: scope.vertical })).find((c) => c.id === input.connectionId);
  const own = candidate?.ownerScopeId === input.scopeId;
  const shared = !own && !!candidate && scope.reach === 'all' && (await sharedWithScope(host, candidate, scope.id));
  const connection = own || shared ? candidate : undefined;
  if (!connection) throw new ConnectionRelayError('unknown connection', 404);
  const binder = binderOf(options.landings, connection);
  if (!binder) throw new ConnectionRelayError(`no scope binding registered for provider '${connection.provider}'`, 501);
  return { scope, connection, binder, shared };
}

const said = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** `revokeFromConnection`, with a deployment that cannot take it answered as the relay's 503. */
async function revokeHere(host: ScopeHost, actor: PlatformActorId, revoke: Parameters<ScopeHost['admin']['revokeFromConnection']>[1]) {
  try {
    await host.admin.revokeFromConnection(actor, revoke);
  } catch (err) {
    if (err instanceof ConnectorRevokeUnsupported) throw new ConnectionRelayError(err.message, 503);
    throw err;
  }
}

export async function relayConnectionBind(
  host: ScopeHost,
  actor: PlatformActorId,
  body: unknown,
  options: ConnectionBindingRelayOptions,
): Promise<ConnectionBindResult> {
  return bindOn(host, actor, parsed(connectionBindRequest, body, 'connection bind'), options);
}

/**
 * `/internal/connections/bind-entity` (#4857): the bind, with the landing key granted on ONE entity of
 * the scope. A route of its own, so a control plane from before it answers 404 rather than stripping the
 * entity and binding the whole scope. The entity's existence is not checked.
 */
export async function relayConnectionEntityBind(
  host: ScopeHost,
  actor: PlatformActorId,
  body: unknown,
  options: ConnectionBindingRelayOptions,
): Promise<ConnectionBindResult> {
  return bindOn(host, actor, parsed(connectionEntityBindRequest, body, 'connection entity bind'), options);
}

async function bindOn(
  host: ScopeHost,
  actor: PlatformActorId,
  input: Omit<ConnectionBindRequest, 'entity'> & { entity?: EntityRef },
  options: ConnectionBindingRelayOptions,
): Promise<ConnectionBindResult> {
  const { scope, connection, binder, shared } = await ownConnection(host, actor, input, options);
  if (scope.status !== 'active') throw new ConnectionRelayError(`scope ${scope.id} is ${scope.status}, not active`, 409);
  const declared = await onRequestLandingFor(host.admin, actor, options.landings.read, scope, connection.provider);
  if ('refused' in declared) throw new ConnectionRelayError(declared.refused, 409);
  const { landing } = declared;
  const current = (await binder.list(host, connection)).find((b) => b.scopeId === scope.id);
  // The declaration's options fill only what the binding does not hold yet, and the scope's own
  // override both: a rebind keeps the scope's options, never resetting them to the defaults. A key
  // the binding holds is handed on as held rather than left out, so a binder that reads a missing
  // option as its default (Fortnox's `kind`) is not handed a change nobody asked for.
  const holds = current as Record<string, unknown> | undefined;
  const defaults = Object.fromEntries(Object.entries(landing.options ?? {}).map(([k, v]) => [k, holds && k in holds ? holds[k] : v]));
  let bindingOptions: Record<string, unknown>;
  try {
    bindingOptions = binder.options ? binder.options({ ...defaults, ...input.options }, current) : { ...defaults, ...input.options };
  } catch (err) {
    throw new ConnectionRelayError(said(err), 422);
  }
  const target = {
    ...bindingOptions,
    tenantId: scope.tenantId,
    scopeId: scope.id,
    vertical: connection.vertical,
    operation: landing.operation,
    permission: landing.permission,
    // #4857: a binder's own preflight asks for the key on the whole scope. A bind on one entity grants it
    // there itself, below, so it has answered that preflight for the target it asked for.
    ...(input.entity ? { grantPreflighted: true } : {}),
  };
  const refused = (err: unknown) => new ConnectionRelayError(`the ${connection.provider} connector refused the binding: ${said(err)}`, 422);
  const node = { tenantId: scope.tenantId, scopeId: scope.id };

  // A rebind under a landing whose key changed takes the binding's previous key back FIRST, while
  // the binding still records it: a revoke that fails then changes nothing and the scope can ask
  // again, where one after the new bind could leave a key nothing records. Only once the options
  // passed, so a refused option never touches the working binding.
  if (current && current.permission !== landing.permission) {
    await revokeHere(host, actor, { connectionId: connection.id, permission: permissionKey.parse(current.permission), node, revokedBy: input.boundBy });
  }

  // The landing pass's order: a binder that stages its binding before the grant does so, and the
  // grant follows; otherwise the grant comes first and the connector's bind checks it is held. A
  // refusal at any step leaves nothing this call added: a key it granted is taken back, a binding
  // it staged is dropped.
  let bound: unknown;
  if (binder.bindBeforeGrant) {
    try {
      bound = await binder.bindBeforeGrant(host, connection, target);
    } catch (err) {
      throw refused(err);
    }
  }
  // #4857: held means held on the target asked for — the scope, or the one entity named. Held on
  // another, the grant below moves it there.
  const keyTarget = (e: { entityType: string; entityId: string } | undefined) => (e ? `${e.entityType}:${e.entityId}` : '');
  const held = await host.connectionGrantsInScope(scope.tenantId, scope.id);
  const granted = !held.some(
    (g) => g.connectionId === connection.id && g.permission === landing.permission && keyTarget(g.entity) === keyTarget(input.entity),
  );
  if (granted) {
    try {
      await host.admin.grantToConnection(actor, {
        connectionId: connection.id,
        permission: landing.permission,
        node,
        ...(input.entity ? { entity: input.entity } : {}),
        grantedBy: actor,
      });
    } catch (err) {
      if (binder.bindBeforeGrant && !current) await binder.unbind?.(host, connection, scope.id);
      throw new ConnectionRelayError(`the landing key '${landing.permission}' cannot be granted to this connection: ${said(err)}`, 409);
    }
  }
  if (!binder.bindBeforeGrant) {
    try {
      bound = await binder.bind(host, connection, target);
    } catch (err) {
      // Unless the binding the scope keeps records this very key, the key has nothing to land for:
      // take it back whoever granted it (the revoke is idempotent), so a retry after a revoke that
      // failed clears it. The connector's reason stays in the answer even when that fails.
      if (granted || current?.permission !== landing.permission) {
        try {
          await host.admin.revokeFromConnection(actor, { connectionId: connection.id, permission: landing.permission, node, revokedBy: input.boundBy });
        } catch (revokeErr) {
          throw new ConnectionRelayError(`${refused(err).message}; taking the landing key back failed, ask again: ${said(revokeErr)}`, 503);
        }
      }
      throw refused(err);
    }
  }
  // #4823: a share taken back while this bind ran ends here too, rather than leaving a binding the
  // removal already passed over: the key and the binding go again, and the scope is answered as if
  // the connection were unknown.
  if (shared && !(await sharedWithScope(host, connection, scope.id))) {
    await revokeHere(host, actor, { connectionId: connection.id, permission: landing.permission, node, revokedBy: input.boundBy });
    await binder.unbind?.(host, connection, scope.id);
    throw new ConnectionRelayError('unknown connection', 404);
  }
  await host.admin.recordConnectionBindingChange(actor, {
    phase: 'applied',
    tenantId: scope.tenantId,
    scopeId: scope.id,
    operationId: ulid(),
    connectionId: connection.id,
    provider: connection.provider,
    operation: landing.operation,
    permission: landing.permission,
    requestedBy: input.boundBy,
  });
  // The options as the connector stored them, when its bind answers the binding; otherwise the
  // validated options it was handed.
  const answered = bound !== null && typeof bound === 'object' ? (bound as Record<string, unknown>) : undefined;
  return connectionBindResult.parse({
    connectionId: connection.id,
    scopeId: scope.id,
    options: answered ? Object.fromEntries(Object.entries(answered).filter(([k]) => !FIXED.has(k))) : bindingOptions,
    boundAt: typeof answered?.boundAt === 'string' ? answered.boundAt : new Date().toISOString(),
  });
}

/**
 * `/internal/connections/bindings`: the scope's own connections bound to it, with the last `ok` and
 * the last `failed` sweep of each. The sweep record is per connection, and a scope's own connection
 * is bound only to its scope, so the record is that binding's. Its `error` is the tenant-readable
 * line the pass writes; the provider's answer stays on staff's row.
 *
 * Asked with `health: true` (#3241), each binding also carries its `owner` and the health its
 * connector keeps for it, and the tenant's connections bound to the scope are listed too: their
 * sweep record spans every scope they land in, so their `lastSyncedAt` and `lastError` are `null`,
 * and the health — kept per binding — is what says how this one fares.
 *
 * Asked with `connections: true` (#4828), it also answers the scope's own live connections, bound
 * or not: id, provider, label, when it was made and whether it is bound. Never the tenant's or
 * another scope's, and never the secret.
 */
export async function relayConnectionBindings(
  host: ScopeHost,
  actor: PlatformActorId,
  body: unknown,
  options: Pick<ConnectionBindingRelayOptions, 'proven'> & {
    /**
     * The bindings a connection holds as its connector stored them (the inspection route's read),
     * so the options are the ones the bind answered. Undefined for a provider that binds none.
     */
    bindings: (host: ScopeHost, connection: Connection) => Promise<readonly ConnectionScopeBinding[]> | undefined;
  },
): Promise<ConnectionBindingsResult> {
  const input = parsed(connectionBindingsRequest, body, 'connection bindings');
  const scope = await effectScope(host, actor, input, options);
  const withHealth = input.health === true;
  const connections = withHealth
    ? (await host.admin.listConnections(actor, { tenantId: scope.tenantId, vertical: scope.vertical })).filter(
        (c) => connectionUsableBy(scope.reach, scope.id, c),
      )
    : await host.admin.listConnections(actor, { tenantId: scope.tenantId, vertical: scope.vertical, ownerScopeId: scope.id });
  const listed = await Promise.all(
    connections.map(async (connection) => {
      const binding = (await options.bindings(host, connection))?.find((b) => b.scopeId === scope.id);
      if (!binding) return [];
      const own = connection.ownerScopeId === scope.id;
      // Only this binding's sweeps: a period before an unbind and rebind is not its record.
      const last = async (outcome: 'ok' | 'failed') =>
        (await host.admin.listSweepRuns(actor, { kind: 'connector', unit: connection.id, tenantId: scope.tenantId, outcome, since: binding.boundAt, limit: 1 }))[0];
      const [ok, failed, marker] = own
        ? await Promise.all([last('ok'), last('failed'), readSweepMarker(host, connection).catch(() => null)])
        : [undefined, undefined, null];
      // An OK sweep's row may be held back for an hour; the connection's attempt marker has its time.
      const markedOk = marker?.marker?.lastOkAt;
      const lastOkAt = markedOk && markedOk >= binding.boundAt && (!ok || markedOk > ok.at) ? markedOk : (ok?.at ?? null);
      const stored = Object.fromEntries(Object.entries(binding).filter(([k]) => !FIXED.has(k) && !INSPECTION.has(k)));
      // A connector's health that does not read as the contract's is left out, never passed on.
      const health = withHealth && binding.health !== undefined ? connectionBindingHealth.safeParse(binding.health) : undefined;
      // A built-in's stored options, cut to the provider's. One that no longer reads is answered as
      // none rather than failing the whole list, which since #3241 can hold the tenant's bindings too.
      // An outside connection's options are what its release's own bind answered (#2614).
      const cut = isVerticalConnectorProvider(connection.provider) || connection.releaseDigest ? null : connectionBindingOptions(connection.provider).strip().safeParse(stored);
      return [{
        connectionId: connection.id,
        provider: connection.provider,
        status: connection.status,
        // A vertical connector's options are what its own bind stored. A built-in's record also
        // holds its sync cursor, so it is cut to the provider's options.
        options: cut === null ? stored : cut.success ? cut.data : {},
        boundAt: binding.boundAt,
        lastSyncedAt: lastOkAt,
        // The pass writes a failed row's `error` in the platform's words; the provider's own answer
        // is filed on staff's row under the reference that line names.
        lastError: failed?.error ? { at: failed.at, message: failed.error } : null,
        ...(withHealth ? { owner: own ? ('scope' as const) : ('tenant' as const) } : {}),
        ...(health?.success ? { health: health.data } : {}),
      }];
    }),
  );
  if (input.connections !== true) return connectionBindingsResult.parse({ bindings: listed.flat() });
  // #4828: the scope's own live connections, bound or not, so an app can find a credential an
  // earlier disconnect left and revoke it. Read fresh with the owner as the filter, whatever
  // `health` widened the bindings to; five fields, never the secret or what was read from it.
  const owned = await host.admin.listConnections(actor, { tenantId: scope.tenantId, vertical: scope.vertical, ownerScopeId: scope.id });
  const ownConnections = await Promise.all(
    owned.map(async (connection) => ({
      connectionId: connection.id,
      provider: connection.provider,
      label: connection.label,
      createdAt: connection.createdAt,
      bound: ((await options.bindings(host, connection)) ?? []).some((b) => b.scopeId === scope.id),
    })),
  );
  // #4823: the tenant's connections shared with this scope, an install's alone: label and status,
  // never the secret and never the other scopes on the list.
  const offered =
    scope.reach === 'all'
      ? (await host.admin.listConnections(actor, { tenantId: scope.tenantId, vertical: scope.vertical, ownerScopeId: null })).filter((c) => c.ownerScopeId === null)
      : [];
  const shared = (
    await Promise.all(
      offered.map(async (connection) =>
        (await sharedWithScope(host, connection, scope.id))
          ? [{
              connectionId: connection.id,
              provider: connection.provider,
              label: connection.label,
              status: connection.status,
              bound: ((await options.bindings(host, connection)) ?? []).some((b) => b.scopeId === scope.id),
            }]
          : [],
      ),
    )
  ).flat();
  return connectionBindingsResult.parse({ bindings: listed.flat(), connections: ownConnections, shared });
}

/** What a provider's scope poll did for the binding it was handed. */
export interface ScopeSyncResult {
  /** `not-bound` when the binding was gone by the time the poll read it; `in-progress` when another poll of it was running, so nothing ran. */
  outcome: 'landed' | 'unchanged' | 'failed' | 'not-bound' | 'in-progress';
  pending: boolean;
  /** On `failed`, the connector's own words: staff's ledger row, never the answer. */
  errors: string[];
  /** On `failed`, what the tenant may read about why, when the connector built one from its own words (#3103). */
  said?: string[];
  /** On `failed`, that the connector can only go on once a person has done something at the provider. */
  waitsForPerson?: ConnectorPersonWait;
}

/** Poll ONE scope's binding on a connection, inside the same budget and deadline a sweep pass has. */
export type ScopeSync = (host: ScopeHost, connection: Connection, scopeId: Scope['id']) => Promise<ScopeSyncResult>;

/**
 * The operation a requested poll's sweep row carries (`sync.connector:<provider>`). Such a row is
 * written between passes, so it is not a pass's mark: the staff digest's watermark skips it.
 */
export const SYNC_OPERATION_PREFIX = 'sync.connector:';

/** The least time between two polls of one binding through the sync relay. */
const SYNC_MIN_INTERVAL_MS = 60_000;

export interface ConnectionSyncRelayOptions extends ConnectionBindingRelayOptions {
  /** The provider's scope poll; undefined for a provider that offers none, which answers 501. */
  syncScope: (provider: string) => ScopeSync | undefined;
}

/**
 * `/internal/connections/sync` (#2672): poll the scope's bindings of one provider now. Every binding
 * of the scope counts, the tenant's connections' as well as the scope's own, since a poll changes
 * when the sweep's work happens, never what it does. Each poll is recorded as a sweep of that
 * connection for that scope, so the cadence's ledger and the bindings read see it; a failure's own
 * text is staff's row under the reference the answer names, as the pass files it.
 */
export async function relayConnectionSync(
  host: ScopeHost,
  actor: PlatformActorId,
  body: unknown,
  options: ConnectionSyncRelayOptions,
): Promise<ConnectionSyncResult> {
  const input = parsed(connectionSyncRequest, body, 'connection sync');
  const scope = await effectScope(host, actor, input, options);
  const sync = options.syncScope(input.provider);
  if (!sync) throw new ConnectionRelayError(`'${input.provider}' bindings cannot be polled on request`, 501);
  const live = (await host.admin.listConnections(actor, { tenantId: scope.tenantId, vertical: scope.vertical, provider: input.provider }))
    // #4856: one binding, named. A connection the scope cannot poll is then left with nothing bound,
    // and answered below as no connection at all, whatever it is.
    .filter((c) => input.connectionId === undefined || c.id === input.connectionId);
  const bound: Connection[] = [];
  for (const connection of live) {
    // #3530 step 6: the tenant's and the scope's own for an install; the scope's own alone for an environment.
    if (!connectionUsableBy(scope.reach, scope.id, connection)) continue;
    const binder = binderOf(options.landings, connection);
    if (binder && (await binder.list(host, connection)).some((b) => b.scopeId === scope.id)) bound.push(connection);
  }
  // Unknown, revoked, unbound, another scope's, another provider's: the bind relay's own answer.
  if (input.connectionId !== undefined && bound.length === 0) throw new ConnectionRelayError('unknown connection', 404);
  // Refused, never queued: the poll is idempotent, so a second one a moment later only spends the
  // provider's allowance.
  const now = Date.now();
  for (const connection of bound) {
    const [last] = await host.admin.listSweepRuns(actor, { kind: 'connector', unit: connection.id, scopeId: scope.id, limit: 1 });
    const since = last ? Math.max(0, now - Date.parse(last.at)) : Infinity;
    if (since < SYNC_MIN_INTERVAL_MS) {
      throw new ConnectionRelayError(`connection ${connection.id} was polled for this scope ${Math.ceil(since / 1000)} s ago; ask again in ${Math.ceil((SYNC_MIN_INTERVAL_MS - since) / 1000)} s`, 429);
    }
  }
  const operation = `${SYNC_OPERATION_PREFIX}${input.provider}`;
  const bindings: z.input<typeof connectionSyncResult>['bindings'] = [];
  // One at a time: the bindings share the provider's rate limit.
  for (const connection of bound) {
    const started = Date.now();
    const result = await sync(host, connection, scope.id).catch((err: unknown): ScopeSyncResult => ({ outcome: 'failed', pending: false, errors: [said(err)] }));
    if (result.outcome === 'not-bound') continue;
    if (result.outcome === 'in-progress') {
      // Nothing ran, so nothing is recorded: the poll holding the binding records its own.
      bindings.push({ connectionId: connection.id, outcome: 'in-progress', at: new Date().toISOString(), pending: false });
      continue;
    }
    let error: string | undefined;
    const waits = result.outcome === 'failed' ? result.waitsForPerson : undefined;
    if (waits) {
      // Told on the connection, as a pass tells it, and filed as no failure: nothing is broken but the wait.
      error = connectionPersonWaitLine(waits, connectionPersonWaitOf(connection)?.since ?? new Date(started).toISOString());
      await host.admin.recordConnectionUse(connection.id, { ok: false, error }, { tenantId: connection.tenantId }).catch(() => undefined);
    } else if (result.outcome === 'failed') {
      const reference = ulid();
      const why = [...new Set(result.said ?? [])].map((s) => s.slice(0, 200));
      error = `the binding did not land${why.length > 0 ? `: ${why.join('; ')}` : ''} (reference ${reference})`;
      // #3235: a pair under the reference, as the pass files a scoped failure: the scope's tenant row
      // (so the app's Failures view and fleet health count it) says what the answer says; staff's
      // row keeps the connector's own words.
      await host.admin
        .recordOpsFailure({
          actor,
          ...withheldOpsFailure(
            { operation, stage: 'sweep', tenantId: scope.tenantId, scopeId: scope.id, vertical: scope.vertical },
            result.errors.join('; '),
            () => error!,
            reference,
            `connection ${connection.id} of tenant ${scope.tenantId}: `,
          ),
        })
        // The row is the text's only copy: say which reference lost it, never the text.
        .catch((err: unknown) => console.error('sync-failure record failed', { reference, error: said(err) }));
    }
    const at = new Date().toISOString();
    // The record never sinks the answer: the poll already happened.
    await host.admin
      .recordSweepRun({
        kind: 'connector',
        unit: connection.id,
        outcome: waits ? 'skipped' : result.outcome === 'failed' ? 'failed' : 'ok',
        tenantId: scope.tenantId,
        scopeId: scope.id,
        vertical: scope.vertical,
        operation,
        connectionId: connection.id,
        error: error ?? null,
        elapsedMs: Date.now() - started,
        at,
      })
      .catch(() => undefined);
    bindings.push({ connectionId: connection.id, outcome: result.outcome, at, pending: result.pending, ...(error ? { error } : {}) });
  }
  return connectionSyncResult.parse({ bindings });
}

/**
 * A payment provider's checkout half (#3189): open a hosted checkout on `connection` for the scope,
 * and answer where to send the buyer. A refusal it means the vertical to read carries `status`.
 */
export type PaymentCheckout = (
  host: ScopeHost,
  connection: Connection,
  scopeId: Scope['id'],
  request: ConnectionCheckoutRequest,
) => Promise<ConnectionCheckoutResult>;

export interface ConnectionCheckoutRelayOptions extends ConnectionBindingRelayOptions {
  /** The provider's checkout; undefined for a provider that takes no payments, which answers 501. */
  checkout: (provider: string) => PaymentCheckout | undefined;
}

/**
 * `/internal/connections/checkout` (#3189): open a hosted checkout for the scope through the one
 * live connection of `provider` bound to it, inside the request. The scope is the binding relays'
 * (proven, primary — a preview never charges anyone, #2005); the connection is whichever of the
 * tenant's or the scope's own is bound to it, since a checkout's outcome lands through that binding.
 * None bound, or more than one, is a 409: which account takes the money is never guessed.
 */
export async function relayConnectionCheckout(
  host: ScopeHost,
  actor: PlatformActorId,
  body: unknown,
  options: ConnectionCheckoutRelayOptions,
): Promise<ConnectionCheckoutResult> {
  const input = parsed(connectionCheckoutRequest, body, 'checkout');
  const scope = await effectScope(host, actor, input, options);
  if (scope.status !== 'active') throw new ConnectionRelayError(`scope ${scope.id} is ${scope.status}, not active`, 409);
  const checkout = options.checkout(input.provider);
  if (!checkout) throw new ConnectionRelayError(`'${input.provider}' takes no payments`, 501);
  const live = await host.admin.listConnections(actor, { tenantId: scope.tenantId, vertical: scope.vertical, provider: input.provider });
  const bound: Connection[] = [];
  for (const connection of live) {
    if (connection.status !== 'active') continue;
    // #3530 step 6: the tenant's and the scope's own for an install; the scope's own alone for an environment.
    if (!connectionUsableBy(scope.reach, scope.id, connection)) continue;
    const binder = binderOf(options.landings, connection);
    if (binder && (await binder.list(host, connection)).some((b) => b.scopeId === scope.id)) bound.push(connection);
  }
  if (bound.length === 0) {
    throw new ConnectionRelayError(`no live ${input.provider} connection is bound to this scope, so a payment would have nowhere to land`, 409);
  }
  if (bound.length > 1) {
    throw new ConnectionRelayError(`${bound.length} ${input.provider} connections are bound to this scope; a checkout takes one, so unbind the others`, 409);
  }
  return connectionCheckoutResult.parse(await checkout(host, bound[0]!, scope.id, input));
}

/**
 * Take ONE scope off one of the tenant's connections, and leave the connection, its credential and
 * its other bindings: for a connection bound to more installs than it belongs in, which disconnecting
 * would end for all of them, and lose how far each had read. The relays above are a scope's own,
 * about its own connection; this one is the tenant's, from its dashboard, or staff's.
 *
 * The order is {@link relayConnectionUnbind}'s: the key the binding records, then the binding, so a
 * deployment that cannot take the revoke leaves the scope as it was, and a binding left behind by a
 * failure between the two lands nothing and can be taken off again. What the scope landed stays.
 *
 * Refused while the scope's running version declares the landing for every install: the next
 * connector pass would grant and bind it again.
 */
export async function removeConnectionBinding(
  host: ScopeHost,
  actor: PlatformActorId,
  input: { tenantId: Scope['tenantId']; scopeId: Scope['id']; connectionId: string; removedBy?: string },
  options: Pick<ConnectionBindingRelayOptions, 'landings'>,
): Promise<ConnectionUnbindResult & { auditWarning?: string }> {
  const connection = (await host.admin.listConnections(actor, { tenantId: input.tenantId })).find((c) => c.id === input.connectionId);
  if (!connection) throw new ConnectionRelayError('unknown connection', 404);
  if (connection.ownerScopeId !== null) {
    throw new ConnectionRelayError(`connection ${connection.id} is scope ${connection.ownerScopeId}'s own: that app takes it off, or disconnect it`, 409);
  }
  const binder = binderOf(options.landings, connection);
  if (!binder?.unbind) throw new ConnectionRelayError(`'${connection.provider}' bindings cannot be removed`, 501);
  const unbind = binder.unbind.bind(binder);
  const scope = await host.admin.getScopeRecord(actor, input.tenantId, input.scopeId);
  const binding = scope && (await binder.list(host, connection)).find((b) => b.scopeId === scope.id);
  if (!binding) throw new ConnectionRelayError(`connection ${connection.id} is not bound to scope ${input.scopeId}`, 404);
  const declared = await declaredLandingFor(host.admin, actor, options.landings.read, scope, connection.provider);
  if ('landing' in declared && declared.landing.bind !== 'on-request') {
    throw new ConnectionRelayError(
      binder.exclusive
        ? `the app lands every install through one '${connection.provider}' connection: choose another one for this install instead`
        : `the app declares that every '${connection.provider}' connection lands in every install, so the platform would bind it again; the app must declare that landing 'on-request' first`,
      409,
    );
  }
  const permission = permissionKey.parse(binding.permission);
  const operationId = ulid();
  const done = await auditedChange({
    flow: 'connection-unbinding',
    operationId,
    run: async () => {
      await revokeHere(host, actor, {
        connectionId: connection.id,
        permission,
        node: { tenantId: scope.tenantId, scopeId: scope.id },
        ...(input.removedBy ? { revokedBy: input.removedBy } : {}),
      });
      await unbind(host, connection, scope.id);
    },
    refused: (err) => err instanceof ConnectionRelayError,
    record: (phase) =>
      host.admin.recordConnectionBindingChange(actor, {
        removed: true,
        tenantId: scope.tenantId,
        scopeId: scope.id,
        operationId,
        connectionId: connection.id,
        provider: connection.provider,
        operation: binding.operation,
        permission,
        ...(input.removedBy ? { requestedBy: input.removedBy } : {}),
        ...(phase.phase === 'applied' ? { phase: 'applied' } : phase),
      }),
  });
  if ('error' in done) throw done.error;
  return {
    ...connectionUnbindResult.parse({ connectionId: connection.id, scopeId: scope.id, unbound: true }),
    ...('unrecorded' in done ? { auditWarning: done.unrecorded } : {}),
  };
}

export async function relayConnectionUnbind(
  host: ScopeHost,
  actor: PlatformActorId,
  body: unknown,
  options: ConnectionBindingRelayOptions,
): Promise<ConnectionUnbindResult> {
  const input = parsed(connectionUnbindRequest, body, 'connection unbind');
  // Ownership alone: a version that has since dropped the landing, or changed its key or mode,
  // still lets the scope take back what it holds.
  const { scope, connection, binder } = await ownConnection(host, actor, input, options);
  if (!binder.unbind) throw new ConnectionRelayError(`'${connection.provider}' bindings cannot be removed through the relay`, 501);
  // The key the binding itself records, first: whatever version wrote it, and never a standing
  // grant the connection holds for another reason. A deployment that cannot take the revoke leaves
  // the binding as it was. The revoke is audited on its own row (with `revokedBy`), when it moved:
  // a binding change is a bind's record.
  const binding = (await binder.list(host, connection)).find((b) => b.scopeId === scope.id);
  if (binding) {
    await revokeHere(host, actor, {
      connectionId: connection.id,
      permission: permissionKey.parse(binding.permission),
      node: { tenantId: scope.tenantId, scopeId: scope.id },
      revokedBy: input.unboundBy,
    });
  }
  await binder.unbind(host, connection, scope.id);
  return connectionUnbindResult.parse({ connectionId: connection.id, scopeId: scope.id, unbound: true });
}

/**
 * #4828: a scope ends its OWN connection, so disconnecting a source in an app deletes the credential
 * rather than leaving it stored where nobody in the app can see or remove it. Reached only through the
 * drain's `connection-revoke` intent: the scope is the one the drain read the row from, the person the
 * kernel's stamp on it.
 *
 * - **Ownership is the only reach.** A live or revoked connection of the scope's (tenant, vertical)
 *   whose owner is that scope. The tenant's, another scope's and an unknown id answer alike, as an
 *   unknown connection, so a scope learns nothing about which ids exist. A preview or a fork is
 *   refused as it is by the binding relays.
 * - **One act, unbind then revoke.** The binding's landing key, then the binding, then every other
 *   key the connection holds in the scope (the standing grants it was made with), then the revoke.
 *   The keys go first because the revoke does not take the scope's own tuples back (#2592), and the
 *   binding is connector state the revoke deletes, after which nothing records which key it held. A
 *   failure part-way leaves a live connection that a repeat finishes.
 * - **Idempotent.** The scope's own connection already revoked answers revoked, so a retry after a lost
 *   answer does not read as unknown.
 * - **A binder that cannot unbind does not hold the credential back.** Its key is taken back, the
 *   binding it could not remove is recorded as a failed binding change, and the revoke goes ahead.
 * - **Who asked is on the revoke's audit row** (`revokedBy`), beside the relay actor that effected it.
 * - **Revoked means revoked.** The answer is given only once the directory reads the connection
 *   revoked, which is the same write that deleted its sealed credential and its connector state. The
 *   row and its audit entry stay, without the credential (K-21).
 */
export async function relayConnectionRevoke(
  host: ScopeHost,
  actor: PlatformActorId,
  body: unknown,
  options: ConnectionBindingRelayOptions,
): Promise<ConnectionRevokeResult> {
  const input = parsed(connectionRevokeRequest, body, 'connection revoke');
  const scope = await effectScope(host, actor, input, options);
  const own = async () =>
    (
      await host.admin.listConnections(actor, { tenantId: scope.tenantId, vertical: scope.vertical, ownerScopeId: scope.id, includeRevoked: true })
    ).find((c) => c.id === input.connectionId);
  const connection = await own();
  if (!connection) throw new ConnectionRelayError('unknown connection', 404);
  const revoked = connectionRevokeResult.parse({ connectionId: connection.id, scopeId: scope.id, revoked: true });
  if (connection.status === 'revoked') return revoked;

  const binder = binderOf(options.landings, connection);
  const binding = binder && (await binder.list(host, connection)).find((b) => b.scopeId === scope.id);
  if (binding) {
    const permission = permissionKey.parse(binding.permission);
    await revokeHere(host, actor, { connectionId: connection.id, permission, node: { tenantId: scope.tenantId, scopeId: scope.id }, revokedBy: input.revokedBy });
    if (binder.unbind) {
      await binder.unbind(host, connection, scope.id);
    } else {
      // A binder with no unbind never holds the credential back: its key is gone, and the revoke
      // goes ahead. What it could not take off is recorded, so the binding left is not silent.
      await host.admin.recordConnectionBindingChange(actor, {
        phase: 'failed',
        removed: true,
        tenantId: scope.tenantId,
        scopeId: scope.id,
        operationId: ulid(),
        connectionId: connection.id,
        provider: connection.provider,
        operation: binding.operation,
        permission,
        requestedBy: input.revokedBy,
        error: `not unbound: '${connection.provider}' bindings cannot be removed; the landing key was taken back and the connection revoked`,
      });
    }
  }
  // Then every other key it holds here, the standing grants it was made with: the revoke would leave
  // them in the scope too.
  for (const grant of (await host.connectionGrantsInScope(scope.tenantId, scope.id)).filter((g) => g.connectionId === connection.id)) {
    await revokeHere(host, actor, { connectionId: connection.id, permission: grant.permission, node: { tenantId: scope.tenantId, scopeId: scope.id }, revokedBy: input.revokedBy });
  }
  await host.admin.revokeConnection(actor, connection.id, { tenantId: scope.tenantId }, { revokedBy: input.revokedBy });
  // The answer an app tells a person "your login is deleted" on: read back, never assumed.
  if ((await own())?.status !== 'revoked') {
    throw new ConnectionRelayError(`connection ${connection.id} still reads live after its revoke; ask again`, 503);
  }
  return revoked;
}
