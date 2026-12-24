import {
  scopeId as scopeIdSchema,
  tenantId as tenantIdSchema,
  verticalConnectorBinding,
  type ConnectionId,
  type VerticalConnectorBinding,
} from '@substrat-run/contracts';
import type { ConnectionOfTenant, HostAdmin, ScopeHost } from '@substrat-run/kernel';

/**
 * A first-party connection's bindings, held by the platform (#3377).
 *
 * A binding says where a connection's answers land: one scope, through one operation, under one
 * key. It is the platform's state, as a vertical-defined connector's `vc:binding:` rows are, and the
 * connector is handed it in the call that needs it rather than reaching for it. For a provider whose
 * binding takes no options (Bolagsverket) that is all a binding is, so the store is this one, keyed
 * `<provider>:binding:<scopeId>` with the shape the connector package used to write itself: moving the
 * code here moved no row.
 */
export interface PlatformBinding {
  scopeId: string;
  tenantId: string;
  vertical: string;
  operation: string;
  permission: string;
  boundAt: string;
}

export interface PlatformBindings {
  /**
   * Land this connection's answers in one scope, through `operation`. Refuses a connection that does
   * not hold `permission` in the scope, unless the automatic landing pass has checked the declaration
   * and writes the grant straight after (`grantPreflighted`): a binding the connection cannot invoke
   * through would fail every answer after the provider gave it.
   */
  bind(
    host: ScopeHost,
    connectionId: ConnectionId,
    input: { tenantId: string; scopeId: string; vertical: string; operation: string; permission: string; grantPreflighted?: boolean; now?: () => number },
    of?: ConnectionOfTenant,
  ): Promise<PlatformBinding>;
  /** Every scope this connection lands in. Tombstones are left out. */
  list(host: ScopeHost, connectionId: ConnectionId, of?: ConnectionOfTenant): Promise<PlatformBinding[]>;
  /** Stop landing in one scope. A tombstone, since `putConnectorState` is the only write verb. */
  unbind(host: ScopeHost, connectionId: ConnectionId, scopeId: string, of?: ConnectionOfTenant): Promise<void>;
  /** The binding to one scope, or null. `of`: the connection's tenant, for a caller that opened it (K-68). */
  read(admin: HostAdmin, connectionId: ConnectionId, scopeId: string, of?: ConnectionOfTenant): Promise<PlatformBinding | null>;
}

const isBinding = (v: unknown): v is PlatformBinding =>
  v !== null && typeof v === 'object' && typeof (v as PlatformBinding).operation === 'string';

export function platformBindings(provider: string): PlatformBindings {
  const prefix = `${provider}:binding:`;
  const key = (scope: string) => `${prefix}${scope}`;
  return {
    async bind(host, connectionId, input, of) {
      const tenant = tenantIdSchema.parse(input.tenantId);
      const scope = scopeIdSchema.parse(input.scopeId);
      if (!input.grantPreflighted) {
        const granted = await host.connectionGrantsInScope(tenant, scope);
        // #4857: held on the whole scope; a key on one entity of it is not.
        if (!granted.some((g) => g.connectionId === connectionId && g.permission === input.permission && !g.entity)) {
          throw new Error(
            `connection ${connectionId} does not hold '${input.permission}' on scope ${input.scopeId}, so an answer ` +
              `would reach ${provider} and then fail to land. Grant it first (grantToConnection), then bind.`,
          );
        }
      }
      const binding: PlatformBinding = {
        scopeId: input.scopeId,
        tenantId: input.tenantId,
        vertical: input.vertical,
        operation: input.operation,
        permission: input.permission,
        boundAt: new Date(input.now?.() ?? Date.now()).toISOString(),
      };
      await host.admin.putConnectorState(connectionId, key(input.scopeId), binding, of);
      return binding;
    },
    async list(host, connectionId, of) {
      const rows = await host.admin.listConnectorState(connectionId, prefix, of);
      return rows.map((r) => r.value).filter(isBinding);
    },
    async unbind(host, connectionId, scopeId, of) {
      await host.admin.putConnectorState(connectionId, key(scopeId), null, of);
    },
    async read(admin, connectionId, scopeId, of) {
      const stored = await admin.getConnectorState(connectionId, key(scopeId), of);
      return isBinding(stored) ? stored : null;
    },
  };
}

/**
 * A stored binding as the call contract carries it. A binding with no options declared none, so
 * both option sets are empty; the tenant and vertical stay out, since the call's connection names
 * them already.
 */
export function contractBindingOf(binding: PlatformBinding): VerticalConnectorBinding {
  return verticalConnectorBinding.parse({
    scopeId: binding.scopeId,
    operation: binding.operation,
    permission: binding.permission,
    options: {},
    declared: {},
    boundAt: binding.boundAt,
  });
}
