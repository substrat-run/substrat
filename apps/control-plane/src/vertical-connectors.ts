import { egressPolicyAnswerOf, isVerticalConnectorProvider, parsePlatformBaseDomains, type ConnectorHostRelease, type PlatformActorId, type TenantId } from '@substrat-run/contracts';
import {
  resolveVerticalConnectorTarget,
  sealCredentialCandidate,
  verticalConnectorBinder,
  verticalConnectorReadsOf,
  type SourceHeaderCheckDeps,
  type VerticalConnectorDeps,
  type VerticalConnectorTarget,
} from '@substrat-run/control-plane-api';
import type { ConnectionBinder } from '@substrat-run/kernel';
import type { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { createDeploymentHostReader } from '@substrat-run/adapter-cloudflare/routing';
import type { ConnectorScriptCallsBinding } from './connector-scripts.js';
import { secretBoxFor } from './secret-box.js';
import { typedHostsSentBy, type TypedHostEnv } from './typed-hosts.js';

/**
 * The control plane's half of a vertical-defined connector (docs/architecture/vertical-connectors.md
 * §6.3, §6.4): the transport that takes a call to the target `resolveVerticalConnectorTarget`
 * decides from this directory's and registry's reads.
 */

/**
 * The router's `ConnectorCalls` entrypoint, structurally — the router dispatches the call into
 * the target deployment under its `outbound` hosts, which a `dispatch.get(ref)` from here cannot.
 */
export interface ConnectorCallsBinding extends ConnectorScriptCallsBinding {
  call(target: unknown, request: unknown): Promise<{ status: number; body: unknown }>;
}

/**
 * D-91: what the egress worker needs to run a connector's call through its gate, when the script it goes to
 * runs on the platform's host by the directory's own record (written by the uploader from what it sent).
 * Undefined for a script of the app's own, so its calls carry nothing new. The build is not judged here: the
 * egress worker does, against its own table.
 *
 * Undefined, and logged, for a record that cannot be read or names another app: every app's connectors pass here,
 * and one in an app's own script needs no mark. It opens nothing. The platform's host marks its own requests
 * (`EGRESS_MUST_GATE_HEADER`), and the egress worker sends none of them without this. A build that IS known comes
 * with the team's list or not at all: a list that cannot be read fails the call, which is made again.
 */
async function hostReleaseOf(
  env: { CONTROL_PLANE?: DurableObjectNamespace },
  host: CloudflareScopeHost,
  actor: PlatformActorId,
  target: VerticalConnectorTarget,
): Promise<ConnectorHostRelease | undefined> {
  if (!env.CONTROL_PLANE) throw new Error('this control plane has no CONTROL_PLANE binding');
  let record: Awaited<ReturnType<ReturnType<typeof createDeploymentHostReader>>>;
  try {
    record = await createDeploymentHostReader(env.CONTROL_PLANE)(target.deploymentRef);
    if (record && record.verticalSlug !== target.slug) throw new Error('it is of another app');
  } catch (error) {
    console.error(JSON.stringify({ substrat: 'connector-host-record-unusable', vertical: target.slug, deploymentRef: target.deploymentRef, error: error instanceof Error ? error.message : 'error' }));
    return undefined;
  }
  if (!record || record.digest === null) return undefined;
  return { digest: record.digest, egressPolicy: egressPolicyAnswerOf(await host.admin.egressPolicyOf!(actor, target.tenantId as TenantId, target.slug)) };
}

/**
 * The deps every vertical-defined connector role runs on, with its reads made as `actor`.
 *
 * `VERTICAL_CONNECTOR_FAILURE_FACTS=1` (#3377, unset in every environment): a routed event is settled
 * by the HTTP status the vertical's failed answer carries, a non-retryable 4xx final as a first-party
 * dispatch's is, with who refused never taken from the vertical (`verticalFailureOf`). Unset, a
 * failure that is not a refusal is retried, as before.
 *
 * A typed credential is sealed for its trial (#3476) only where this control plane also answers the
 * fence that opens it (`CREDENTIAL_RESOLVER=on`).
 *
 * A call carries the host its connection's customer typed in (D-98, #4846, `typed-hosts.ts`).
 *
 * The header check of a connector that signs read links (#4315 §4.9) runs at bind and at a test only
 * where `SOURCE_ITEM_PRESIGN=on`; off, nothing it reads is asked. The
 * calls of an upload the platform signs (#4315 §18) leave by the same sender (`sendToTypedHost`), so
 * none is made without it, and the upload relay itself is behind `SOURCE_ITEM_UPLOAD=on`, which alone builds that sender.
 */
export function verticalConnectorDepsFor(
  env: {
    CONNECTOR_CALLS?: ConnectorCallsBinding;
    CONTROL_PLANE?: DurableObjectNamespace;
    VERTICAL_CONNECTOR_FAILURE_FACTS?: string;
    CREDENTIAL_RESOLVER?: string;
    SECRET_BOX_KEY?: string;
    SECRET_BOX_KEY_ID?: string;
    SOURCE_ITEM_PRESIGN?: string;
    SOURCE_ITEM_UPLOAD?: string;
  } & Pick<TypedHostEnv, 'SUBSTRAT_PLATFORM_DOMAINS'>,
  host: CloudflareScopeHost,
  actor: PlatformActorId,
  /**
   * #4315 (§5.8): where uploads are on, what an unbind settles the uploads it aborts first with, and the mode door a
   * first bind adopts a pending choice through (`sourceUploadEndingFor`).
   */
  uploads: Pick<VerticalConnectorDeps, 'settleSourceUpload' | 'sourceModes'> = {},
): VerticalConnectorDeps {
  const reads = verticalConnectorReadsOf(host, actor);
  const box = env.CREDENTIAL_RESOLVER === 'on' ? secretBoxFor(env) : undefined;
  return {
    host,
    actor,
    ...uploads,
    ...(env.VERTICAL_CONNECTOR_FAILURE_FACTS === '1' ? { failureFacts: true } : {}),
    ...(box ? { sessionKeyBox: box, sealCandidate: (candidate) => sealCredentialCandidate(box, candidate, new Date().toISOString()) } : {}),
    typedHosts: typedHostsSentBy(env),
    ...(env.SOURCE_ITEM_PRESIGN === 'on' ? { sourceHeaderCheck: sourceHeaderCheckFor(env) } : {}),
    // The uploads' own gate is `SOURCE_ITEM_UPLOAD` alone (#4315 §18): the sender is built for either
    // switch, and only `SOURCE_ITEM_PRESIGN` also runs the header check.
    ...(env.SOURCE_ITEM_PRESIGN === 'on' || env.SOURCE_ITEM_UPLOAD === 'on' ? { typedHostSender: sourceHeaderCheckFor(env) } : {}),
    now: () => new Date().toISOString(),
    resolve: (input) => resolveVerticalConnectorTarget(reads, input),
    call: async (target, request) => {
      if (!env.CONNECTOR_CALLS) throw new Error('this control plane has no CONNECTOR_CALLS binding');
      const hostRelease = await hostReleaseOf(env, host, actor, target);
      return env.CONNECTOR_CALLS.call(hostRelease === undefined ? target : { ...target, hostRelease }, request);
    },
  };
}

/**
 * The `binderFor` every connection-landings read takes: a vertical-defined provider's bindings are
 * its own (vertical-connectors.md §6.1), and every other provider's binder comes from the
 * first-party registry instead. One function, so the sweep and the relay doors cannot disagree on
 * which connections are found bound.
 */
export function verticalConnectorBinderFor(
  env: { CONNECTOR_CALLS?: ConnectorCallsBinding },
  host: CloudflareScopeHost,
  actor: PlatformActorId,
  uploads: Pick<VerticalConnectorDeps, 'settleSourceUpload' | 'sourceModes'> = {},
): (connection: { provider: string }) => ConnectionBinder | undefined {
  return (connection) => (isVerticalConnectorProvider(connection.provider) ? verticalConnectorBinder(verticalConnectorDepsFor(env, host, actor, uploads)) : undefined);
}

/**
 * #4315 §4.9: what the header check runs on here. Its one request leaves through this worker's own
 * `fetch`, which reaches public addresses only, after `runSourceHeaderCheck` held the link to the
 * typed-host rule with the platform's domains named by this deployment.
 */
export function sourceHeaderCheckFor(env: Pick<TypedHostEnv, 'SUBSTRAT_PLATFORM_DOMAINS'>): Omit<SourceHeaderCheckDeps, 'host'> {
  return {
    fetch: (url, init) => fetch(url, init),
    platformDomains: parsePlatformBaseDomains(env.SUBSTRAT_PLATFORM_DOMAINS),
    now: () => Date.now(),
    // The connector-fault counter: the connection and why, never the link.
    linkRefused: (connection, why) => console.warn(JSON.stringify({ event: 'source-link-refused', connectionId: connection.id, provider: connection.provider, why })),
  };
}
