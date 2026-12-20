/**
 * A platform connector in a local run (D-93 Q2): the slot `devConnectorPlatform` runs one through,
 * against a mock profile.
 *
 * Hosted, the control plane holds a platform connector's registration: it opens the connection, calls
 * the connector over the one call contract (D-73), keeps its state and lands its answer. Those drivers
 * are this package's (`keyedInspection`, `keyedSweeper`, `sweepFirstPartyConnection`, ...), and the
 * connector's code is its own package's, so a local run needs only the two named together:
 * {@link DevPlatformConnector}. No router and no control plane is involved, and nothing here is a
 * second implementation of either half.
 *
 * The provider is never the local run's to reach: every call a connector makes goes to the network the
 * run was handed (`networkFor`), a recording's or the connector's own mock. It is asked for per call,
 * with no default, so a run that names none refuses the connector rather than sending its requests out.
 */
import type { Connection, ConnectionProbe, ScopeId, TenantId } from '@substrat-run/contracts';
import type { ConnectorContext, ConnectorHandler, FetchLike, ScopeHost } from '@substrat-run/kernel';
import type { ConnectionScopeBinding } from '@substrat-run/control-plane-client';
import { connectionBindingDoor } from './first-party-connections.js';
import { keyedInspection, recordingFetch, type KeyedConnectorSpec } from './keyed-connector-calls.js';

/** Where a binding lands, with whatever options the connector's own bind takes. */
export type DevPlatformBindTarget = { tenantId: string; scopeId: string; vertical: string; operation: string; permission: string } & Record<string, unknown>;

/** What a local run is handed for one of the connector's drivers: the dev host, and the only network there is. */
export interface DevPlatformIo {
  host: ScopeHost;
  fetch: FetchLike;
}

/** A platform connector, named by its package's exports and the platform driver each one runs under. */
export interface DevPlatformConnector {
  /** The provider slug its connections are keyed by: `planima`. */
  provider: string;
  label: string;
  /** Its standing grants (`PLANIMA_CONNECTION_GRANTS`), given to the connection in the scope it is connected for. */
  grants: readonly string[];
  /** Serve one contract call: the connector's `run…Call`. A call it refuses throws. Its probes go through here. */
  serve: KeyedConnectorSpec['serve'];
  /** The state prefix a stored connection's probe may write (Fortnox's consent record), as hosted. */
  probeWrites?: string;
  /** Bind one scope, through the binding door the platform hands the connector. Absent: it lands without a binding. */
  bind?(door: ReturnType<typeof connectionBindingDoor>, target: DevPlatformBindTarget, row: Connection): Promise<ConnectionScopeBinding>;
  /** One pass over a connection: `sweepFirstPartyConnection`, `keyedSweeper`, ... Absent: it polls nothing. */
  sweep?(io: DevPlatformIo, row: Connection): Promise<unknown>;
  /** The events routed to it, and what runs one. The delivery's connection calls the run's network too. */
  dispatch?: { events: readonly string[]; handler(io: DevPlatformIo): ConnectorHandler };
}

export interface DevPlatformConnectors {
  connectors: readonly DevPlatformConnector[];
  /**
   * The network one call is answered on, by its target: `devConnectorProfiles(...).networkFor`
   * (`@substrat-run/adapter-sqlite`), a recording per (tenant, app, scope), or the connector's own
   * mock. `scopeId` is `null` for a probe and for a sweep, which reads the provider once for every
   * scope it is bound to.
   */
  networkFor(target: { slug: string; tenantId: TenantId; scopeId: ScopeId | null }): FetchLike;
}

/** One provider's half of a local platform, whichever kind it is. */
export interface DevConnectorDriver {
  readonly label: string;
  readonly grants: readonly string[];
  probeCandidate(tenantId: TenantId, secret: Record<string, string>): Promise<ConnectionProbe>;
  probe(row: Connection): Promise<ConnectionProbe>;
  bind(row: Connection, target: DevPlatformBindTarget): Promise<ConnectionScopeBinding>;
  sweep(row: Connection): Promise<unknown>;
}

export function devPlatformDriver(
  host: ScopeHost,
  vertical: string,
  connector: DevPlatformConnector,
  networkFor: DevPlatformConnectors['networkFor'],
): DevConnectorDriver {
  const ioFor = (tenantId: TenantId): DevPlatformIo => ({ host, fetch: networkFor({ slug: vertical, tenantId, scopeId: null }) });
  const inspection = (tenantId: TenantId) =>
    keyedInspection(
      { provider: connector.provider, serve: connector.serve, ...(connector.probeWrites === undefined ? {} : { probeWrites: connector.probeWrites }) },
      { fetch: ioFor(tenantId).fetch },
    );
  return {
    label: connector.label,
    grants: connector.grants,
    probeCandidate: (tenantId, secret) => inspection(tenantId).probeCandidate(secret),
    probe: (row) => inspection(row.tenantId).probe(host, row),
    bind: async (row, target) => {
      if (!connector.bind) throw new Error(`the ${connector.provider} connector binds no scope: it lands through its standing grants`);
      return connector.bind(connectionBindingDoor(host, row.id, { tenantId: row.tenantId }), target, row);
    },
    sweep: async (row) => (connector.sweep ? connector.sweep(ioFor(row.tenantId), row) : null),
  };
}

/**
 * Run one routed event through a platform connector, its delivery's connection held to the run's network.
 * Through `dispatchConnector`, as the platform's drain does: the delivery that brought the event ran inside
 * the scope's turn, which has ended, and its context still reads attachments as if it had not. This one's
 * reads take a turn of their own, so they see only what the scope committed.
 */
export async function dispatchDevPlatformEvent(
  host: ScopeHost,
  connector: DevPlatformConnector & { dispatch: NonNullable<DevPlatformConnector['dispatch']> },
  networkFor: DevPlatformConnectors['networkFor'],
  at: Pick<ConnectorContext, 'tenantId' | 'scopeId' | 'vertical'>,
  event: Parameters<ConnectorHandler>[1],
): Promise<void> {
  const fetch = networkFor({ slug: at.vertical, tenantId: at.tenantId, scopeId: at.scopeId });
  const heldTo = (ctx: ConnectorContext): ConnectorContext => ({
    admin: ctx.admin,
    tenantId: ctx.tenantId,
    scopeId: ctx.scopeId,
    vertical: ctx.vertical,
    connection: async (provider, options) => {
      const opened = await ctx.connection(provider, options);
      return { ...opened, fetch: recordingFetch(host.admin, provider, opened.id, fetch, { tenantId: ctx.tenantId }) };
    },
  });
  const handler = connector.dispatch.handler({ host, fetch });
  await host.dispatchConnector(at.tenantId, at.scopeId, (ctx, delivered) => handler(heldTo(ctx), delivered), event);
}
