/**
 * The lookup driven on a host, through the platform's own adapter: the functions here build what the
 * connector is handed the way the control plane builds it (`bolagsverketDispatch` and the binding verbs
 * in `apps/control-plane/src/connectors.ts`, over `placedDispatch` and `platformBindings`), so a suite
 * exercises the connector and the wiring together. The connector itself is never handed the host.
 */
import { verticalConnectorBinding, type Connection, type ConnectionId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import type { ConnectionBinder, ConnectorHandler, ScopeHost } from '@substrat-run/kernel';
import { BOLAGSVERKET_LOOKUP_REQUESTED, BOLAGSVERKET_PROVIDER, bolagsverketCallConfig, runBolagsverketCall, type BolagsverketConfig } from '../src/index.js';

/** Where a connection lands, as the platform keeps it: `bolagsverket:binding:<scopeId>`, the row the connector once wrote. */
interface Binding {
  scopeId: string;
  tenantId: string;
  vertical: string;
  operation: string;
  permission: string;
  boundAt: string;
}

const key = (scopeId: string) => `${BOLAGSVERKET_PROVIDER}:binding:${scopeId}`;
const isBinding = (v: unknown): v is Binding => v !== null && typeof v === 'object' && typeof (v as Binding).operation === 'string';

type Target = { tenantId: TenantId; scopeId: ScopeId; vertical: string; operation: string; permission: string };

/** `platformBindings(...).bind`, with the inspector's guard: a scope's own connection (#3530 step 6) binds that scope alone. */
async function bind(host: ScopeHost, row: Connection, target: Target, preflighted: boolean): Promise<Binding> {
  if (row.ownerScopeId && row.ownerScopeId !== target.scopeId) {
    throw new Error(`connection ${row.id} is scope ${row.ownerScopeId}'s own, and binds that scope alone, not ${target.scopeId}`);
  }
  if (!preflighted) {
    const held = await host.connectionGrantsInScope(target.tenantId, target.scopeId);
    if (!held.some((g) => g.connectionId === row.id && g.permission === target.permission)) {
      throw new Error(`connection ${row.id} does not hold '${target.permission}' on scope ${target.scopeId}`);
    }
  }
  const binding: Binding = { ...target, boundAt: new Date().toISOString() };
  await host.admin.putConnectorState(row.id, key(target.scopeId), binding);
  return binding;
}

/** The landing binder `connectionBindersFor` builds for Bolagsverket: staged before its grant, as the pass and the relay stage it. */
export const bolagsverketBinder: ConnectionBinder = {
  list: async (host, row) => (await host.admin.listConnectorState(row.id, `${BOLAGSVERKET_PROVIDER}:binding:`)).map((r) => r.value).filter(isBinding),
  bind: (host, row, target) => bind(host, row, target, false),
  bindBeforeGrant: (host, row, target) => bind(host, row, target, true),
  unbind: (host, row, scopeId) => host.admin.putConnectorState(row.id, key(scopeId), null),
};

/**
 * The `connector:bolagsverket` dispatch as the control plane runs it, production's or (`own`, #3530
 * step 6) a named environment's, which opens the delivering scope's own connection and never the
 * tenant's (`ctx.connection(provider, { own: true })`). The binding is read for the opened connection
 * and the scope, a landing whose key has not arrived is retried, and the answer lands through that
 * connection into that scope.
 */
export function bolagsverketDispatch(host: ScopeHost, config: BolagsverketConfig, opts?: { own: true }): ConnectorHandler {
  return async (ctx, event) => {
    if (event.type !== BOLAGSVERKET_LOOKUP_REQUESTED) return;
    const conn = opts?.own ? await ctx.connection(BOLAGSVERKET_PROVIDER, { own: true }) : await ctx.connection(BOLAGSVERKET_PROVIDER);
    const stored = await ctx.admin.getConnectorState(conn.id as ConnectionId, key(ctx.scopeId));
    const binding = isBinding(stored) ? stored : null;
    if (binding && !(await conn.grants()).includes(binding.permission as never)) {
      throw new Error(`connection ${conn.id} does not hold '${binding.permission}' on scope ${ctx.scopeId} yet`);
    }
    const answer = await runBolagsverketCall(
      {
        role: 'dispatch',
        provider: BOLAGSVERKET_PROVIDER,
        connection: {
          id: conn.id,
          tenantId: ctx.tenantId,
          vertical: ctx.vertical,
          provider: BOLAGSVERKET_PROVIDER,
          externalAccountRef: null,
          expiresAt: null,
          secret: conn.secret as Record<string, string>,
        },
        scopeId: ctx.scopeId,
        binding: binding
          ? verticalConnectorBinding.parse({ scopeId: binding.scopeId, operation: binding.operation, permission: binding.permission, options: {}, declared: {}, boundAt: binding.boundAt })
          : null,
        event,
        state: [],
        config: bolagsverketCallConfig(config),
      },
      { fetch: conn.fetch, scope: (id, scope) => host.getConnectorScope(id as ConnectionId, scope as ScopeId) },
    );
    if (answer.status !== 200) throw new Error(answer.body.error);
    if (!answer.body.ok) throw new Error(answer.body.error);
  };
}
