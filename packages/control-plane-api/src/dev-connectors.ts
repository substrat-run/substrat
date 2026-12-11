/**
 * The platform's half of a vertical-defined connector, for a local run (#3379,
 * one-model-for-shipped-code.md §5.12): what the control plane does for a `<namespace>.<name>`
 * provider, done in the dev server's own process against its own SQLite host.
 *
 * Hosted, a connection's credential, bindings and state live in the directory, and the control
 * plane calls into the vertical's deployment through the router, which dispatches under the
 * version's declared `outbound`. A local run had none of that, so a vertical-defined connector ran
 * only in its tests, against a hand-built stand-in of the platform. This runs the control plane's
 * own code instead — the inspector, sweeper and dispatch handler of `vertical-connectors.ts` — over
 * the dev host, with the transport injected:
 * `localConnectorCalls` from `@substrat-run/vertical-host/connectors`, which posts each call to
 * the routes a deployment serves and holds the connector's `fetch` to the declared hosts as the
 * egress worker does. Only the transport and the version resolution are local; the rest is the
 * code that runs hosted.
 *
 * What is not the same, stated: there is no router and no version registry, so every call goes
 * to the one process and the declaration is the one the dev server was started with; there is no
 * cron, so a sweep runs when `sweep()` is called; a routed event is dispatched once the invoke that
 * emitted it has ended, and a failed dispatch is logged rather than retried; and the credential is the one passed
 * to `connect()`, held sealed in the dev host's directory like any other.
 */
import {
  CONNECTOR_DISPATCH_KIND_PREFIX,
  connectionId as connectionIdSchema,
  instant,
  permissionKey,
  platformRequestId,
  type ConnectionId,
  type ConnectionProbe,
  type ConnectorCallRequest,
  type DomainEvent,
  type PlatformRequest,
  type PlatformActorId,
  type ScopeId,
  type TenantId,
  type VerticalConnectorDeclaration,
} from '@substrat-run/contracts';
import { globalFetch, isPrimaryScope, ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ConnectionScopeBinding } from '@substrat-run/control-plane-client';
import {
  verticalConnectorDispatchHandler,
  verticalConnectorInspector,
  verticalConnectorSweeper,
  type VerticalConnectorDeps,
  type VerticalConnectorTarget,
} from './vertical-connectors.js';

/** The deployment a local call names: there is one, the dev server's own process. */
export const DEV_CONNECTOR_DEPLOYMENT = 'local';

export interface DevConnectorPlatformOptions {
  /** The dev server's scope host, which holds the connection, its grants, bindings and state. */
  host: ScopeHost;
  /** The local platform actor the directory is read and written as. */
  actor: PlatformActorId;
  /** The slug the dev server's scopes are provisioned as: a connection is keyed on it. */
  vertical: string;
  /** What the vertical declares (`connectors.declarations()`), as a push would carry it. */
  declarations: readonly VerticalConnectorDeclaration[];
  /**
   * The declared outbound hosts (package.json `substrat.outbound`), as a push carries them. Every
   * call is dispatched under them. Empty refuses every host, as a version that declares none is.
   */
  outbound: readonly string[];
  /** The transport into the vertical: `localConnectorCalls(...)` from `@substrat-run/vertical-host/connectors`. */
  call(target: VerticalConnectorTarget, request: ConnectorCallRequest): Promise<{ status: number; body: unknown }>;
  now?: () => string;
  /** Where a dispatch's outcome is written. Default `console.log`. */
  log?: (line: string) => void;
}

/** A scope, as a dev server's caller resolves one. */
export interface DevConnectorNode {
  tenantId: TenantId;
  scopeId: ScopeId;
}

export interface DevConnectorSweep {
  connectionId: ConnectionId;
  provider: string;
  /** The sweeper's answer, `{ found, failed, landed }`; or why the connection's pass failed. */
  result: unknown;
  error?: string;
}

export interface DevConnectorPlatform {
  /**
   * The dashboard's connect door, locally: probe the credential first (the relay's connect-time
   * gate), then create the tenant's connection for `provider` — or replace the credential of the
   * one it holds — and grant it the declaration's standing grants on `scopeId`. Refused when the
   * vertical does not declare the provider or the probe does not pass.
   */
  connect(input: DevConnectorNode & { provider: string; secret: Record<string, string>; label?: string }): Promise<{ connectionId: ConnectionId; created: boolean; probe: ConnectionProbe }>;
  /** `probe-candidate`: does a credential work, and for whom, before anything is stored. */
  probeCandidate(input: { tenantId: TenantId; provider: string; secret: Record<string, string> }): Promise<ConnectionProbe>;
  /** `probe`: the live connection, with its state; uses are recorded against it. */
  probe(connectionId: ConnectionId): Promise<ConnectionProbe>;
  /** Bind a connection to one scope's landing operation (`bind`, when the connector normalises options). */
  bind(connectionId: ConnectionId, target: { scopeId: ScopeId; operation: string; permission: string } & Record<string, unknown>): Promise<ConnectionScopeBinding>;
  /** One pass of the poll floor: every bound scope of `connectionId`, or of every live vertical-defined connection. */
  sweep(connectionId?: ConnectionId): Promise<DevConnectorSweep[]>;
  /** Resolves once every routed event delivered so far has been dispatched (or failed to be). */
  settled(): Promise<void>;
}

export function devConnectorPlatform(options: DevConnectorPlatformOptions): DevConnectorPlatform {
  const { host, actor, vertical } = options;
  const declared = new Map(options.declarations.map((d) => [d.provider, d]));
  const now = options.now ?? (() => new Date().toISOString());
  const log = options.log ?? ((line: string) => console.log(line));

  const deps: VerticalConnectorDeps = {
    host,
    actor,
    now,
    call: options.call,
    // The hosted resolution reads the running version's stored manifest; here the declaration is
    // the one the dev server was started with. The scope checks are the hosted ones.
    resolve: async ({ tenantId, vertical: asked, scopeId, provider }) => {
      if (asked !== vertical) return { refused: `this dev server runs '${vertical}', not '${asked}'` };
      if (scopeId) {
        const scope = await host.admin.getScopeRecord(actor, tenantId, scopeId);
        if (!scope || scope.vertical !== vertical) return { refused: `scope ${scopeId} is not an install of '${vertical}' in tenant ${tenantId}` };
        if (!isPrimaryScope(scope)) return { refused: `scope ${scopeId} is a preview or a fork, and those cause no outbound effects` };
      }
      const declaration = declared.get(provider);
      if (!declaration) return { refused: `'${vertical}' does not declare the connector '${provider}'` };
      return {
        declaration,
        target: { deploymentRef: DEV_CONNECTOR_DEPLOYMENT, slug: vertical, tenantId, scopeId, hosts: [...options.outbound] },
      };
    },
  };

  const declarationOf = (provider: string): VerticalConnectorDeclaration => {
    const d = declared.get(provider);
    if (!d) throw new Error(`'${vertical}' does not declare the connector '${provider}' (it declares ${[...declared.keys()].join(', ') || 'none'})`);
    return d;
  };
  const inspector = (provider: string, tenantId: TenantId) => verticalConnectorInspector(deps, provider, { tenantId, vertical, scopeId: null });
  const connectionOf = async (id: ConnectionId) => {
    const row = (await host.admin.listConnections(actor, { vertical })).find((c) => c.id === id);
    if (!row) throw new Error(`no live connection ${id} of '${vertical}'`);
    return row;
  };

  // Routed events (§5.1). Hosted, a CP-less deployment turns each into a `connector:<provider>`
  // intent and the platform's drain dispatches it; the SQLite host instead delivers an event to the
  // connector registered for it, in process. So the delivery is registered here and handed to the
  // platform's own dispatch handler, as the intent the drain would hand it.
  //
  // Not from inside the delivery: the SQLite host runs it inside the scope's actor turn, and a
  // connector that writes back (`land`, `invoke`, an upload) re-enters that scope through
  // `getConnectorScope` and waits on the turn it is in, for ever (`connector-reads.test.ts` pins
  // the wedge). So the dispatch starts once the turn has ended, and its outcome is a log line: a
  // dispatch that fails is not retried here, where hosted the drain would retry it.
  const dispatch = verticalConnectorDispatchHandler(deps);
  const dispatched = new Set<Promise<void>>();
  const deliver = async (provider: string, executorId: string, ctx: { tenantId: TenantId; scopeId: ScopeId; vertical: string }, event: DomainEvent) => {
    const at = instant.parse(now());
    const request: PlatformRequest = {
      id: platformRequestId.parse(ulid()),
      kind: `${CONNECTOR_DISPATCH_KIND_PREFIX}${provider}`,
      payload: { executorId, event },
      requestedBy: event.actor,
      impersonation: null,
      status: 'pending',
      attempts: 0,
      lastError: null,
      failure: null,
      result: null,
      requestedAt: at,
      settledAt: null,
    };
    try {
      const outcome = await dispatch(ctx, request);
      if (outcome.status === 'done') log(`connectors: ${provider} dispatched ${event.type} ${event.id}`);
      else log(`connectors: ${provider} did not dispatch ${event.type} ${event.id} (${outcome.status}): ${outcome.error ?? 'no reason given'}`);
    } catch (e) {
      log(`connectors: ${provider} did not dispatch ${event.type} ${event.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  for (const d of options.declarations) {
    for (const eventType of d.events) {
      const executorId = `${d.provider}:${eventType}`;
      host.registerConnector(
        executorId,
        eventType,
        (ctx, event) => {
          const node = { tenantId: ctx.tenantId, scopeId: ctx.scopeId, vertical: ctx.vertical };
          const run = new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => deliver(d.provider, executorId, node, event));
          dispatched.add(run);
          void run.finally(() => dispatched.delete(run));
        },
        { provider: d.provider },
      );
    }
  }

  return {
    async connect({ tenantId, scopeId, provider, secret, label }) {
      const declaration = declarationOf(provider);
      const probe = await inspector(provider, tenantId).probeCandidate(secret);
      if (!probe.ok) throw new Error(`the ${provider} connector refused the credential: ${probe.error ?? 'its probe did not pass'}`);
      const live = (await host.admin.listConnections(actor, { tenantId, vertical, provider, ownerScopeId: null })).filter(
        (r) => r.externalAccountRef === null,
      );
      let id: ConnectionId;
      let created: boolean;
      if (live.length === 0) {
        id = connectionIdSchema.parse(ulid());
        await host.admin.createConnection(actor, { id, tenantId, vertical, provider, label: label ?? declaration.label, scopes: [], secret });
        created = true;
      } else {
        id = live[0]!.id;
        await host.admin.updateConnectionSecret(actor, id, secret, undefined, { tenantId });
        created = false;
      }
      for (const permission of declaration.grants) {
        await host.admin.grantToConnection(actor, { connectionId: id, permission: permissionKey.parse(permission), node: { tenantId, scopeId }, grantedBy: actor });
      }
      return { connectionId: id, created, probe };
    },

    probeCandidate: ({ tenantId, provider, secret }) => {
      declarationOf(provider);
      return inspector(provider, tenantId).probeCandidate(secret);
    },

    async probe(connectionId) {
      const row = await connectionOf(connectionId);
      return inspector(row.provider, row.tenantId).probe(host, row);
    },

    async bind(connectionId, target) {
      const row = await connectionOf(connectionId);
      return inspector(row.provider, row.tenantId).bindScope(host, row, { ...target, tenantId: row.tenantId, vertical });
    },

    async settled() {
      while (dispatched.size > 0) await Promise.all([...dispatched]);
    },

    async sweep(connectionId) {
      const rows = (await host.admin.listConnections(actor, { vertical })).filter(
        (r) => declared.has(r.provider) && (connectionId === undefined || r.id === connectionId),
      );
      if (connectionId !== undefined && rows.length === 0) throw new Error(`no live connection ${connectionId} of a connector '${vertical}' declares`);
      const out: DevConnectorSweep[] = [];
      for (const row of rows) {
        try {
          out.push({ connectionId: row.id, provider: row.provider, result: await verticalConnectorSweeper(deps, row)(host, row.id, { fetch: globalFetch }) });
        } catch (e) {
          out.push({ connectionId: row.id, provider: row.provider, result: null, error: e instanceof Error ? e.message : String(e) });
        }
      }
      return out;
    },

  };
}
