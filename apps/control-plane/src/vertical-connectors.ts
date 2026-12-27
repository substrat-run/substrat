import { isVerticalConnectorProvider, parsePlatformBaseDomains, type PlatformActorId, type Scope } from '@substrat-run/contracts';
import {
  resolveVerticalConnectorTarget,
  sealCredentialCandidate,
  verticalConnectorBinder,
  verticalConnectorReadsOf,
  type SourceHeaderCheckDeps,
  type VerticalConnectorDeps,
} from '@substrat-run/control-plane-api';
import type { ConnectionBinder } from '@substrat-run/kernel';
import type { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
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
 * A call carries the host its connection's customer typed in (D-98, #4846) only where
 * `CONNECTION_TYPED_HOSTS=on` (`typed-hosts.ts`).
 *
 * The header check of a connector that signs read links (#4315 §4.9) runs at bind and at a test only
 * where `SOURCE_ITEM_PRESIGN=on`; off, nothing it reads is asked. The
 * calls of an upload the platform signs (#4315 §18) leave by the same sender (`sendToTypedHost`), so
 * none is made without it, and the upload relay itself is behind `SOURCE_ITEM_UPLOAD=on`, which alone builds that sender.
 */
export function verticalConnectorDepsFor(
  env: {
    CONNECTOR_CALLS?: ConnectorCallsBinding;
    VERTICAL_CONNECTOR_FAILURE_FACTS?: string;
    CREDENTIAL_RESOLVER?: string;
    SECRET_BOX_KEY?: string;
    SECRET_BOX_KEY_ID?: string;
    SOURCE_ITEM_PRESIGN?: string;
    SOURCE_ITEM_UPLOAD?: string;
  } & Pick<TypedHostEnv, 'CONNECTION_TYPED_HOSTS' | 'SUBSTRAT_PLATFORM_DOMAINS'>,
  host: CloudflareScopeHost,
  actor: PlatformActorId,
  /**
   * #4315 (§5.8): where uploads are on, what an unbind settles the uploads it aborts first with, and the mode door a
   * first bind adopts a pending choice through (`sourceUploadEndingFor`).
   */
  uploads: Pick<VerticalConnectorDeps, 'settleSourceUpload' | 'sourceModes'> = {},
  /**
   * The scope's record when the caller read it for this same run, which `resolve` takes for that scope
   * instead of reading it again: the drain, which decides the run's lifecycle, kind and deployment on it
   * already (`drainOneScope`). Another scope is read as before.
   */
  known?: Scope,
): VerticalConnectorDeps {
  const read = verticalConnectorReadsOf(host, actor);
  const reads = known
    ? { ...read, scope: (t: Scope['tenantId'], s: Scope['id']) => (t === known.tenantId && s === known.id ? Promise.resolve(known) : read.scope(t, s)) }
    : read;
  const typedHosts = typedHostsSentBy(env);
  const box = env.CREDENTIAL_RESOLVER === 'on' ? secretBoxFor(env) : undefined;
  return {
    host,
    actor,
    ...uploads,
    ...(env.VERTICAL_CONNECTOR_FAILURE_FACTS === '1' ? { failureFacts: true } : {}),
    ...(box ? { sealCandidate: (candidate) => sealCredentialCandidate(box, candidate, new Date().toISOString()) } : {}),
    ...(typedHosts ? { typedHosts } : {}),
    ...(env.SOURCE_ITEM_PRESIGN === 'on' ? { sourceHeaderCheck: sourceHeaderCheckFor(env) } : {}),
    // The uploads' own gate is `SOURCE_ITEM_UPLOAD` alone (#4315 §18): the sender is built for either
    // switch, and only `SOURCE_ITEM_PRESIGN` also runs the header check.
    ...(env.SOURCE_ITEM_PRESIGN === 'on' || env.SOURCE_ITEM_UPLOAD === 'on' ? { typedHostSender: sourceHeaderCheckFor(env) } : {}),
    now: () => new Date().toISOString(),
    resolve: (input) => resolveVerticalConnectorTarget(reads, input),
    call: async (target, request) => {
      if (!env.CONNECTOR_CALLS) throw new Error('this control plane has no CONNECTOR_CALLS binding');
      return env.CONNECTOR_CALLS.call(target, request);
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
