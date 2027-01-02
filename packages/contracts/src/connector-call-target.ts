import { z } from 'zod';
import { scopeId, tenantId, verticalSlug } from './ids.js';
import { credentialCandidateToken } from './credential-injection.js';
import { outboundHost } from './deploy.js';
import { CONNECTOR_SCRIPT_PREFIX } from './script-names.js';
import { connectorLandingDoorAsk } from './connector-landing-door.js';
import { egressTenantPolicySchema, type EgressPolicyAnswer } from './egress-policy.js';

/**
 * D-91: what the egress worker runs a connector's call through its gate by, for a release on the platform's
 * host: the host build the directory records for the script, and the team's own egress policy for the app
 * (`null`: none; `'unreadable'`: what is stored is not one, and nothing is sent). Both or neither: a mark
 * without its policy is no target.
 */
export const connectorHostRelease = z
  .object({ digest: z.string().regex(/^[0-9a-f]{64}$/), egressPolicy: z.union([egressTenantPolicySchema, z.literal('unreadable')]).nullable() })
  .strict();
export type ConnectorHostRelease = { readonly digest: string; readonly egressPolicy: EgressPolicyAnswer };

/**
 * Where the router dispatches one connector call (vertical-connectors.md §6.3), as the control
 * plane hands it to the router's `ConnectorCalls` entrypoint beside the `connectorCallRequest`.
 * `hosts` is the target version's declared `outbound`, which the router passes on as the
 * dispatch's outbound policy, so the egress worker holds the connector to it.
 *
 * Its own module rather than `vertical-connector.ts`: `deploy.ts` imports that file, so reusing
 * `outboundHost` from there would make a module cycle that leaves one side undefined at load.
 */
export const connectorCallTarget = z
  .object({
    deploymentRef: z.string().min(1),
    slug: verticalSlug,
    tenantId,
    /** `null` for a connection-level call (probe, probe-candidate). */
    scopeId: scopeId.nullable(),
    hosts: z.array(outboundHost).max(32),
    /**
     * #4846: the host of the address this connection's customer typed in, for a connector that declares
     * a field holding one. The router puts it on this one dispatch's egress policy, beside `hosts` and
     * never in it, so it is judged by its own rule (`typedHostRefusal`) and metered apart. Absent: the
     * call reaches `hosts` alone.
     */
    connectionHost: outboundHost.refine((h) => !h.startsWith('*.'), 'one exact host, never a wildcard').optional(),
    /**
     * #3476: on a `probe-candidate` whose connector has a field injected (`injectAs`), the typed
     * credential sealed by the control plane. The router puts it on the dispatch's egress policy and
     * never in the request, so the app cannot read it, and it opens only in the control plane.
     */
    candidate: credentialCandidateToken.optional(),
    /**
     * D-91: set by the control plane on a call into a release on the platform's host, and on no other, so a
     * connector an app's own script runs is judged as it always was.
     */
    hostRelease: connectorHostRelease.optional(),
  })
  .strict();
export type ConnectorCallTarget = z.infer<typeof connectorCallTarget>;

/** What `ConnectorCalls.call` resolves with: the vertical's HTTP status and its parsed JSON body (null when not JSON). */
export type ConnectorCallTransportResult = { status: number; body: unknown };

/**
 * Where the router dispatches one call into a first-party connector script
 * (docs/rfc/connector-scripts.md). `hosts` is the connector's declared egress for this call, which
 * the router passes on as the dispatch's outbound policy, exactly as it does a vertical's.
 * It names no scope: a script call is connection-level, or a `dispatch` carrying everything opened for
 * it, whose scope is in the call and whose script is handed no door into it.
 */
export const connectorScriptCallTarget = z
  .object({
    script: z.string().startsWith(CONNECTOR_SCRIPT_PREFIX).max(128).regex(/^[a-z0-9-]+$/),
    /**
     * The tenant the call is metered to: the connection's on a `probe`, which the router holds the
     * connection to, and `null` on a `probe-candidate`, which is made before any connection exists.
     */
    tenantId: tenantId.nullable(),
    hosts: z.array(outboundHost).min(1).max(32),
    /**
     * §5.1 (owner decision 2026-12-08): on a `reconcile` and on a `sweep` only, the door the control plane
     * opened for the call, which the router signs and hands the script in the call (`connector-landing-door.ts`).
     */
    door: connectorLandingDoorAsk.optional(),
  })
  .strict();
export type ConnectorScriptCallTarget = z.infer<typeof connectorScriptCallTarget>;

/**
 * Where the router asks a first-party connector script what its version declares (B16,
 * `CONNECTOR_DESCRIBE_PATH`): the script alone. No tenant is metered and no host is admitted, since
 * the question carries no credential and the script calls nothing to answer it.
 */
export const connectorScriptDescribeTarget = connectorScriptCallTarget.pick({ script: true }).strict();
export type ConnectorScriptDescribeTarget = z.infer<typeof connectorScriptDescribeTarget>;
