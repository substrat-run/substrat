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
 *
 * A platform connector (Planima, Fortnox, Scrive) runs here too, named in `platform` with the network
 * that answers it (D-93 Q2, `dev-platform-connectors.ts`): its own code under the control plane's
 * drivers, connected, bound, swept and dispatched through the same verbs.
 */
import {
  CONNECTOR_DISPATCH_KIND_PREFIX,
  connectionId as connectionIdSchema,
  instant,
  isVerticalConnectorProvider,
  permissionKey,
  platformRequestId,
  typedAddressHost,
  typedHostFieldOf,
  VERTICAL_CONNECTOR_HOST_KEY,
  verticalConnectorHost,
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
import { globalFetch, isPrimaryScope, ulid, webCryptoSecretBox, type ConnectorContext, type ScopeHost } from '@substrat-run/kernel';
import type { ConnectionScopeBinding } from '@substrat-run/control-plane-client';
import { raiseCredentialGeneration } from './credential-generation.js';
import { devPlatformDriver, dispatchDevPlatformEvent, type DevConnectorDriver, type DevPlatformConnector, type DevPlatformConnectors } from './dev-platform-connectors.js';
import {
  verticalConnectorDispatchHandler,
  verticalConnectorInspector,
  verticalConnectorSweeper,
  type VerticalConnectorDeps,
  type VerticalConnectorTarget,
} from './vertical-connectors.js';

/** The deployment a local call names: there is one, the dev server's own process. */
export const DEV_CONNECTOR_DEPLOYMENT = 'local';

/** The platform's own domains, as the hosted environments name them: an address they refuse is refused here too. */
const DEV_PLATFORM_DOMAINS = ['substrat.run', 'substrat.net'] as const;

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
  /** The platform's own connectors this run answers from a recording or a mock, never from the provider (D-93 Q2). */
  platform?: DevPlatformConnectors;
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
   * one it holds — and grant it the connector's standing grants on `scopeId`. Refused when this run
   * has no connector for the provider or the probe does not pass. `externalAccountRef` is the account
   * a keyed platform connector's connection is for (Fortnox's company).
   */
  connect(input: DevConnectorNode & { provider: string; secret: Record<string, string>; label?: string; externalAccountRef?: string }): Promise<{ connectionId: ConnectionId; created: boolean; probe: ConnectionProbe }>;
  /** `probe-candidate`: does a credential work, and for whom, before anything is stored. */
  probeCandidate(input: { tenantId: TenantId; provider: string; secret: Record<string, string> }): Promise<ConnectionProbe>;
  /** `probe`: the live connection, with its state; uses are recorded against it. */
  probe(connectionId: ConnectionId): Promise<ConnectionProbe>;
  /**
   * Bind a connection to one scope's landing operation (`bind`, when the connector normalises options).
   * A platform connector's connection is granted the landing key first, as the dashboard's door does.
   */
  bind(connectionId: ConnectionId, target: { scopeId: ScopeId; operation: string; permission: string } & Record<string, unknown>): Promise<ConnectionScopeBinding>;
  /** One pass of the poll floor: every bound scope of `connectionId`, or of every live connection of a connector this run has. */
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
    // A local run keeps the session key as the platform does, under a key that protects nothing:
    // whoever reads the dev server's files is the developer.
    sessionKeyBox: webCryptoSecretBox('local-run', new Uint8Array(32)),
    actor,
    now,
    // D-98 (#4846): a call carries the address typed at `connect()`, judged by the rule a hosted one meets.
    typedHosts: DEV_PLATFORM_DOMAINS,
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

  const inspector = (provider: string, tenantId: TenantId) => verticalConnectorInspector(deps, provider, { tenantId, vertical, scopeId: null });
  const drivers = new Map<string, DevConnectorDriver>();
  for (const d of options.declarations) {
    drivers.set(d.provider, {
      label: d.label,
      grants: d.grants,
      probeCandidate: (tenantId, secret) => inspector(d.provider, tenantId).probeCandidate(secret),
      probe: (row) => inspector(row.provider, row.tenantId).probe(host, row),
      bind: (row, target) => inspector(row.provider, row.tenantId).bindScope(host, row, target),
      sweep: (row) => verticalConnectorSweeper(deps, row)(host, row.id, { fetch: globalFetch, of: { tenantId: row.tenantId } }),
    });
  }
  const platformConnectors = new Map<string, DevPlatformConnector>();
  for (const c of options.platform?.connectors ?? []) {
    if (drivers.has(c.provider)) throw new Error(`this run has two connectors for '${c.provider}' (one '${vertical}' declares, or one named twice in \`platform\`): a provider has one`);
    platformConnectors.set(c.provider, c);
    drivers.set(c.provider, devPlatformDriver(host, vertical, c, options.platform!.networkFor));
  }
  const driverOf = (provider: string): DevConnectorDriver => {
    const d = drivers.get(provider);
    if (!d) throw new Error(`'${vertical}' does not declare the connector '${provider}' (this run has ${[...drivers.keys()].join(', ') || 'none'})`);
    return d;
  };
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
  const deliver = async (provider: string, executorId: string, ctx: ConnectorContext, event: DomainEvent) => {
    try {
      const platform = platformConnectors.get(provider);
      if (platform?.dispatch) {
        await dispatchDevPlatformEvent(host, { ...platform, dispatch: platform.dispatch }, options.platform!.networkFor, ctx, event);
        log(`connectors: ${provider} dispatched ${event.type} ${event.id}`);
        return;
      }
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
      const outcome = await dispatch({ tenantId: ctx.tenantId, scopeId: ctx.scopeId, vertical: ctx.vertical }, request);
      if (outcome.status === 'done') log(`connectors: ${provider} dispatched ${event.type} ${event.id}`);
      else log(`connectors: ${provider} did not dispatch ${event.type} ${event.id} (${outcome.status}): ${outcome.error ?? 'no reason given'}`);
    } catch (e) {
      log(`connectors: ${provider} did not dispatch ${event.type} ${event.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const routed = [
    ...options.declarations.map((d) => ({ provider: d.provider, events: d.events })),
    ...[...platformConnectors.values()].map((c) => ({ provider: c.provider, events: c.dispatch?.events ?? [] })),
  ];
  for (const { provider, events } of routed) {
    for (const eventType of events) {
      const executorId = `${provider}:${eventType}`;
      host.registerConnector(
        executorId,
        eventType,
        (ctx, event) => {
          const run = new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => deliver(provider, executorId, ctx, event));
          dispatched.add(run);
          void run.finally(() => dispatched.delete(run));
        },
        { provider },
      );
    }
  }

  return {
    async connect({ tenantId, scopeId, provider, secret, label, externalAccountRef }) {
      const driver = driverOf(provider);
      const declaration = declared.get(provider);
      const addressField = declaration && typedHostFieldOf(declaration);
      const address = addressField && typedAddressHost(secret[addressField.key] ?? '', DEV_PLATFORM_DOMAINS);
      if (address && 'refused' in address) throw new Error(`${addressField!.label}: ${address.refused}`);
      const probe = await driver.probeCandidate(tenantId, secret);
      if (!probe.ok) throw new Error(`the ${provider} connection was not made: ${probe.error ?? 'its probe did not pass'}`);
      // A platform connector's connection is keyed on the account, and its probe says whose the credential is.
      if (platformConnectors.has(provider) && externalAccountRef !== undefined && probe.accountRef && probe.accountRef !== externalAccountRef) {
        throw new Error(`this credential belongs to ${provider} account ${probe.accountRef}, not ${externalAccountRef}; nothing was stored`);
      }
      const live = (await host.admin.listConnections(actor, { tenantId, vertical, provider, ownerScopeId: null })).filter(
        (r) => r.externalAccountRef === (externalAccountRef ?? null),
      );
      let id: ConnectionId;
      let created: boolean;
      if (live.length === 0) {
        id = connectionIdSchema.parse(ulid());
        await host.admin.createConnection(actor, { id, tenantId, vertical, provider, label: label ?? driver.label, scopes: [], secret, ...(externalAccountRef === undefined ? {} : { externalAccountRef }) });
        created = true;
      } else {
        id = live[0]!.id;
        // #4315 (B3): as the platform's relay does, so a choice of upload mode made for the key it replaces reads `read`.
        if (isVerticalConnectorProvider(provider)) await raiseCredentialGeneration(host, id, { tenantId });
        await host.admin.updateConnectionSecret(actor, id, secret, undefined, { tenantId });
        created = false;
      }
      if (address) await host.admin.putConnectorState(id, VERTICAL_CONNECTOR_HOST_KEY, verticalConnectorHost.parse({ host: address.host, typedAt: now() }), { tenantId });
      for (const permission of driver.grants) {
        await host.admin.grantToConnection(actor, { connectionId: id, permission: permissionKey.parse(permission), node: { tenantId, scopeId }, grantedBy: actor });
      }
      return { connectionId: id, created, probe };
    },

    probeCandidate: ({ tenantId, provider, secret }) => {
      return driverOf(provider).probeCandidate(tenantId, secret);
    },

    async probe(connectionId) {
      const row = await connectionOf(connectionId);
      return driverOf(row.provider).probe(row);
    },

    async bind(connectionId, target) {
      const row = await connectionOf(connectionId);
      const bind = () => driverOf(row.provider).bind(row, { ...target, tenantId: row.tenantId, vertical });
      if (!platformConnectors.has(row.provider)) return bind();
      const landing = { connectionId: row.id, permission: permissionKey.parse(target.permission), node: { tenantId: row.tenantId, scopeId: target.scopeId } };
      const held = (await host.connectionGrantsInScope(row.tenantId, target.scopeId)).some((g) => g.connectionId === row.id && g.permission === landing.permission && !g.entity); // #4857: on the whole scope
      if (held) return bind();
      await host.admin.grantToConnection(actor, { ...landing, grantedBy: actor });
      try {
        return await bind();
      } catch (err) {
        // As the hosted door: a key this call added has nothing to land for, so it is taken back.
        await host.admin.revokeFromConnection(actor, { ...landing, revokedBy: actor });
        throw err;
      }
    },

    async settled() {
      while (dispatched.size > 0) await Promise.all([...dispatched]);
    },

    async sweep(connectionId) {
      const rows = (await host.admin.listConnections(actor, { vertical })).filter(
        (r) => drivers.has(r.provider) && (connectionId === undefined || r.id === connectionId),
      );
      if (connectionId !== undefined && rows.length === 0) throw new Error(`no live connection ${connectionId} of a connector '${vertical}' declares or this run names`);
      const out: DevConnectorSweep[] = [];
      for (const row of rows) {
        try {
          out.push({ connectionId: row.id, provider: row.provider, result: await driverOf(row.provider).sweep(row) });
        } catch (e) {
          out.push({ connectionId: row.id, provider: row.provider, result: null, error: e instanceof Error ? e.message : String(e) });
        }
      }
      return out;
    },

  };
}
