/**
 * An outside connector's bind and sweep (#2614, outside-connectors.md §3, §5): a connection that runs a
 * release is bound and polled by that release, in its own script, never by code compiled into the
 * platform. The same platform-held bindings and state a vertical-defined connector has
 * (vertical-connectors.md §6.1, §6.2), under the same keys, so every reader of them reads both alike.
 *
 * - **Bind.** The options a landing or a person supplied are checked first against the binding options
 *   the release's manifest declares (`bindingOptions`), before the release is called: an option it does
 *   not declare, or one outside its declaration, is refused 422 and the release never sees it. A release
 *   that declares `bind` then judges and normalises them as a second check, as a vertical connector's
 *   `bind` does. The binding is written only once the connection holds the binding's key on the scope.
 * - **Sweep.** One call per bound scope, carrying that scope's state, under the scope's state lease. The
 *   release has no door into a scope, so what it read comes back as `land`: each entry is invoked by the
 *   platform in that scope, as the connection, through the binding's own operation and no other, in
 *   order. The answer's state is written fenced on the lease, and only once every landing landed, so a
 *   cursor never moves past work that did not land. A landing must be safe to repeat: one that fails
 *   stops the rest, and the next pass lands them again.
 * - **Nothing else is applied.** `swaps` and `holds` are refused on either role, and `land` on a bind:
 *   this slice offers neither to an outside release.
 *
 * Every call goes through `callOutsideConnector`, so it is held by the provider's start (a revoke written
 * first refuses it) and carries no credential, configuration or opened handle.
 */
import {
  VERTICAL_CONNECTOR_BINDING_PREFIX,
  outsideConnectorBindingOptionsSchema,
  scopeId as scopeIdSchema,
  verticalConnectorBinding,
  verticalConnectorBindingKey,
  verticalConnectorStateKey,
  type Connection,
  type ConnectorCallResponse,
  type ConnectorCallState,
  type OutsideConnectorRole,
  type PlatformActorId,
  type VerticalConnectorBinding,
} from '@substrat-run/contracts';
import { ControlPlaneError, type ConnectionScopeBinding } from '@substrat-run/control-plane-client';
import type { ConnectionBinder, ConnectorSweeper, ScopeHost } from '@substrat-run/kernel';
import { admitOutsideConnectorRelease, callOutsideConnector, type OutsideConnectorReleaseBytes, type OutsideConnectorTransport } from './outside-connectors.js';
import { SWEEP_LEASE_PREFIX, claimStateLease, releaseStateLease, scopeBindingOf, stateAfter, stateOf, StateFull, recordStateFull, noteStateUsage, storedBindings } from './vertical-connectors.js';

export interface OutsideConnectorRunDeps {
  host: ScopeHost;
  /** The platform actor the release's approval is read as. */
  actor: PlatformActorId;
  bytes: OutsideConnectorReleaseBytes;
  /** The transport for one connection's calls: the release's script, the relay told which connection. */
  transport: (target: { tenantId: string; vertical: string; connectionId: string }) => OutsideConnectorTransport;
  now: () => string;
  /** Tests shorten the start's lease. */
  leaseMs?: number;
}

const message = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 500);

/** The release a connection runs, or why it runs none. */
function digestOf(connection: Connection): string {
  if (!connection.releaseDigest) throw new Error(`connection ${connection.id} of outside connector '${connection.provider}' selects no release yet`);
  return connection.releaseDigest;
}

/** The connection as a call names it: never a credential value (the protocol refuses one). */
const callConnectionOf = (connection: Connection) => ({
  id: connection.id,
  tenantId: connection.tenantId,
  vertical: connection.vertical,
  provider: connection.provider,
  externalAccountRef: connection.externalAccountRef,
  expiresAt: connection.expiresAt,
  secret: {},
});

/** Whether the release the connection runs declares `role`. Refused when it is not approved. */
async function declares(deps: OutsideConnectorRunDeps, connection: Connection, role: OutsideConnectorRole): Promise<boolean> {
  const { release } = await admitOutsideConnectorRelease({ admin: deps.host.admin, actor: deps.actor, bytes: deps.bytes, provider: connection.provider, digest: digestOf(connection) });
  return release.manifest.roles.includes(role);
}

type Answer = Extract<ConnectorCallResponse, { ok: true }>;
type Outcome = { busy: true } | { ok: true; result: unknown } | { ok: false; refused: boolean; error: string };

/**
 * One call into the connection's release for `scopeId`, under that scope's state lease: its state
 * carried, `land` applied before anything is written, then the answer's state written fenced on the
 * lease. The uses the answer reports are recorded whatever comes of it; a call that never answered
 * records one failed use.
 */
async function callUnderLease(
  deps: OutsideConnectorRunDeps,
  connection: Connection,
  scopeId: string,
  request: (state: ConnectorCallState) => unknown,
  land: (answer: Answer) => Promise<void>,
): Promise<Outcome> {
  const admin = deps.host.admin;
  const of = { tenantId: connection.tenantId };
  const lease = await claimStateLease(deps, connection, scopeId);
  if (!lease) return { busy: true };
  try {
    const digest = digestOf(connection);
    // Read before the call's own failure is recorded: state over a limit has recorded its own line, which
    // the team reads, and "could not be called" on top of it would be the last error instead.
    let state: Awaited<ReturnType<typeof stateOf>>;
    try {
      state = await stateOf(deps.host, connection, scopeId);
    } catch (e) {
      const error = message(e);
      if (!(e instanceof StateFull)) await admin.recordConnectionUse(connection.id, { ok: false, error }, of);
      return { ok: false, refused: false, error };
    }
    let answer: ConnectorCallResponse;
    try {
      answer = await callOutsideConnector({
        admin,
        actor: deps.actor,
        bytes: deps.bytes,
        provider: connection.provider,
        digest,
        call: request(state),
        transport: deps.transport({ tenantId: connection.tenantId, vertical: connection.vertical, connectionId: connection.id }),
        ...(deps.leaseMs !== undefined ? { leaseMs: deps.leaseMs } : {}),
      });
    } catch (e) {
      const error = `release ${digest} could not be called: ${message(e)}`;
      await admin.recordConnectionUse(connection.id, { ok: false, error }, of);
      return { ok: false, refused: false, error };
    }
    const recordUses = async () => {
      for (const use of answer.uses) await admin.recordConnectionUse(connection.id, use, of);
    };
    const failed = async (error: string): Promise<Outcome> => {
      await recordUses();
      return { ok: false, refused: false, error };
    };
    if (!answer.ok) {
      await recordUses();
      return { ok: false, refused: answer.refused, error: answer.error };
    }
    if ((answer.swaps?.length ?? 0) > 0 || (answer.holds?.length ?? 0) > 0) {
      return failed(`release ${digest} answered state swaps or holds, which an outside connector is not offered; nothing of it was applied`);
    }
    // The whole answer is judged before anything lands: the cap depends only on the stored state and
    // the answer, so one refused for its writes has landed nothing, and the next pass does not land
    // the same entries again before the same refusal.
    const after = answer.state.length > 0 ? await stateAfter(deps.host, connection, scopeId, answer.state) : null;
    if (after) {
      const over = after.over;
      if (over) {
        const outcome = await failed(over);
        await recordStateFull(deps.host, connection, over);
        return outcome;
      }
    }
    try {
      await land(answer);
    } catch (e) {
      return failed(message(e));
    }
    if (answer.state.length > 0) {
      const writes = answer.state.map((w) => ({ key: verticalConnectorStateKey(scopeId, w.key), value: w.value === undefined ? null : w.value }));
      const fence = { key: `${SWEEP_LEASE_PREFIX}${scopeId}`, expected: lease };
      if (!(await admin.putConnectorStateFenced(connection.id, fence, writes, of))) {
        return failed("the scope's state lease was lost before the answer's state was written; nothing was written");
      }
    }
    if (after) await noteStateUsage(deps.host, connection, scopeId, after.usage);
    await recordUses();
    return { ok: true, result: answer.result };
  } finally {
    await releaseStateLease(deps, connection, scopeId, lease);
  }
}

export type OutsideBindTarget = { tenantId: string; scopeId: string; vertical: string; operation: string; permission: string } & Record<string, unknown>;

/** Write `connection`'s binding to one scope, its options as the release normalised them. */
async function bindScope(deps: OutsideConnectorRunDeps, host: ScopeHost, connection: Connection, target: OutsideBindTarget): Promise<VerticalConnectorBinding> {
  const { tenantId, scopeId: rawScope, vertical, operation, permission, ...raw } = target;
  if (tenantId !== connection.tenantId || vertical !== connection.vertical) {
    throw new Error(`connection ${connection.id} belongs to tenant ${connection.tenantId} / app '${connection.vertical}', not to the scope's`);
  }
  const scopeId = scopeIdSchema.parse(rawScope);
  const grants = await host.connectionGrantsInScope(connection.tenantId, scopeId);
  // #4857: held on the whole scope; a key on one entity of it is not.
  if (!grants.some((g) => g.connectionId === connection.id && g.permission === permission && !g.entity)) {
    throw new Error(
      `connection ${connection.id} does not hold '${permission}' on scope ${scopeId} — what it read could not land. Grant it first (grantToConnection), then bind.`,
    );
  }
  const { release } = await admitOutsideConnectorRelease({ admin: deps.host.admin, actor: deps.actor, bytes: deps.bytes, provider: connection.provider, digest: digestOf(connection) });
  const checked = outsideConnectorBindingOptionsSchema(release.manifest.bindingOptions).safeParse(raw);
  if (!checked.success) {
    const problems = checked.error.issues.map((i) =>
      i.code === 'unrecognized_keys' ? `it declares no option ${i.keys.map((k) => `'${k}'`).join(', ')}` : `'${i.path.join('.')}': ${i.message}`,
    );
    throw new ControlPlaneError(422, `release ${release.digest} of '${connection.provider}' does not take these binding options: ${problems.join('; ')}`);
  }
  let options: Record<string, unknown> = checked.data;
  if (release.manifest.roles.includes('bind')) {
    const declared = checked.data;
    const outcome = await callUnderLease(
      deps,
      connection,
      scopeId,
      () => ({ role: 'bind', provider: connection.provider, connection: callConnectionOf(connection), scopeId, options: declared }),
      async (answer) => {
        if ((answer.land?.length ?? 0) > 0) throw new Error('the release answered landings to a bind; nothing of it was applied');
      },
    );
    if ('busy' in outcome) throw new Error(`another call of connection ${connection.id} is writing scope ${scopeId}'s connector state; bind again shortly`);
    if (!outcome.ok) throw new Error(`the ${connection.provider} release ${outcome.refused ? 'refused' : 'could not complete'} the binding: ${outcome.error}`);
    // Held to the role's result by `callOutsideConnector`.
    options = (outcome.result as { options: Record<string, unknown> }).options;
  }
  const binding = verticalConnectorBinding.parse({ scopeId, operation, permission, options, declared: raw, boundAt: deps.now() });
  await host.admin.putConnectorState(connection.id, verticalConnectorBindingKey(scopeId), binding, { tenantId: connection.tenantId });
  return binding;
}

const LISTED_FIXED = new Set(['scopeId', 'operation', 'permission']);

/**
 * The binder an outside connection is bound with, by the landing pass and by the binding doors alike.
 * It lists each binding's DECLARED options, so the pass compares a declaration with what was declared,
 * never with what the release normalised it to.
 */
export function outsideConnectorBinder(deps: OutsideConnectorRunDeps): ConnectionBinder {
  return {
    list: async (host, connection) =>
      (await storedBindings(host, connection)).map((b) => ({ ...b.declared, scopeId: b.scopeId, operation: b.operation, permission: b.permission })),
    bind: (host, connection, target) => bindOutsideConnectorScope(deps, host, connection, target),
    options: (raw, current) => ({
      ...(current ? Object.fromEntries(Object.entries(current).filter(([k]) => !LISTED_FIXED.has(k))) : {}),
      ...(raw ?? {}),
    }),
    unbind: (host, connection, scopeId) => unbindOutside(host, connection, scopeId),
  };
}

/** The bindings an outside connection holds, as the inspection routes answer them. */
export async function outsideConnectorBindings(host: ScopeHost, connection: Connection): Promise<ConnectionScopeBinding[]> {
  return (await storedBindings(host, connection)).map((b) => scopeBindingOf(connection, b));
}

/** Bind `connection` to one scope, as the staff binding door does: the binder's `bind`, its answer typed. */
export async function bindOutsideConnectorScope(deps: OutsideConnectorRunDeps, host: ScopeHost, connection: Connection, target: OutsideBindTarget): Promise<ConnectionScopeBinding> {
  return scopeBindingOf(connection, await bindScope(deps, host, connection, target));
}

/** Drop a binding: a null under the key reads as unbound to every reader of it. What the scope landed stays. */
export async function unbindOutside(host: ScopeHost, connection: Pick<Connection, 'id' | 'tenantId'>, scopeId: string): Promise<void> {
  await host.admin.putConnectorState(connection.id, verticalConnectorBindingKey(scopeId), null, { tenantId: connection.tenantId });
  // Nothing calls an unbound scope again, so no call would take its notice away.
  await noteStateUsage(host, connection, scopeId, { limit: 'keys', percent: 0 });
}

/**
 * The poll floor for one outside connection: one call per bound scope into the release it runs, what
 * the release answers landed by the platform. Built per connection, as the pass hands a sweeper only an
 * id. Answers `{ found, failed, landed }`, which the pass reads; `landed` counts what the platform
 * landed. A release that is not approved (revoked, or never) fails the connection's pass as a throw;
 * one that declares no sweep polls nothing.
 */
export function outsideConnectorSweeper(deps: OutsideConnectorRunDeps, connection: Connection): ConnectorSweeper {
  return async (_host, connectionId, opts) => {
    if (connectionId !== connection.id) throw new Error(`this sweeper was built for connection ${connection.id}, not ${connectionId}`);
    const of = { tenantId: connection.tenantId };
    const rows = (await deps.host.admin.listConnectorState(connection.id, VERTICAL_CONNECTOR_BINDING_PREFIX, of)).filter(
      (r) => r.value !== null && !opts.inactiveScopes?.has(r.key.slice(VERTICAL_CONNECTOR_BINDING_PREFIX.length)),
    );
    if (rows.length === 0 || !(await declares(deps, connection, 'sweep'))) return { found: 0, failed: [], landed: 0 };
    const failed: { scopeId: string; error: string; whole?: true }[] = [];
    let found = 0;
    let landed = 0;
    for (const row of rows) {
      const scopeId = row.key.slice(VERTICAL_CONNECTOR_BINDING_PREFIX.length);
      found += 1;
      const parsed = verticalConnectorBinding.safeParse(row.value);
      if (!parsed.success || parsed.data.scopeId !== scopeId) {
        failed.push({ scopeId, error: 'its stored binding does not read as one', whole: true });
        continue;
      }
      const binding = parsed.data;
      let here = 0;
      const outcome = await callUnderLease(
        deps,
        connection,
        scopeId,
        (state) => ({ role: 'sweep', provider: connection.provider, connection: callConnectionOf(connection), binding, state }),
        async (answer) => {
          const entries = answer.land ?? [];
          const off = entries.find((e) => e.operation !== binding.operation);
          if (off) throw new Error(`the release answered a landing through '${off.operation}', not its binding's '${binding.operation}'; nothing was landed`);
          if (entries.length === 0) return;
          const scope = await deps.host.getConnectorScope(connection.id, binding.scopeId, of);
          for (const entry of entries) {
            try {
              await scope.invoke(entry.operation, entry.input);
            } catch (e) {
              throw new Error(`landing through ${entry.operation} failed after ${here} landed: ${message(e)}`);
            }
            here += 1;
          }
        },
      );
      landed += here;
      // Another sweep, poll or bind of this scope is running: it does this pass's work.
      if ('busy' in outcome) continue;
      if (!outcome.ok) failed.push({ scopeId, error: outcome.error, ...(here === 0 ? { whole: true as const } : {}) });
    }
    return { found, failed, landed };
  };
}
