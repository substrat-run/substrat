/**
 * Where an approved outside connector release runs (docs/rfc/outside-connectors.md §4; Q1, owner
 * decision 2026-12-08): a script of its own per digest, in a dispatch namespace that holds nothing
 * else, reached by the control plane alone and leaving only through a narrow relay.
 *
 * - {@link createOutsideConnectorScriptUploader} puts a release's modules up as that script, exactly
 *   as they were approved, with **no bindings**: no platform secret, no directory, no connection
 *   store, no service. The uploader that pushes a vertical is deliberately not reused, since it adds
 *   the platform's verification secrets and Workers AI to every script it uploads.
 * - {@link outsideConnectorWorkerTransport} is the `OutsideConnectorTransport` `callOutsideConnector`
 *   sends through: a dispatch into that script, under the CPU and subrequest ceilings the dispatch
 *   sets, carrying {@link OUTSIDE_CONNECTOR_EGRESS_PARAMETER} for the relay. The relay is the
 *   namespace's outbound worker (`apps/vertical-egress`, `outside-connector-egress.ts`): every request
 *   the script makes reaches it, and it admits only the hosts the manifest declares and adds a
 *   credential the script names by reference, for the one connection the control plane named here.
 *
 * Which connection a call is for, and that its release is approved, is decided before the transport
 * is reached (`callOutsideConnector`); the transport only carries that decision to the relay.
 */
import {
  OUTSIDE_CONNECTOR_CALL_LIMITS,
  OUTSIDE_CONNECTOR_START_EXPIRED_STATUS,
  OUTSIDE_CONNECTOR_START_LEASE_HEADER,
  OUTSIDE_CONNECTOR_START_REFUSED_HEADER,
  substratError,
  OUTSIDE_CONNECTOR_EGRESS_PARAMETER,
  outsideConnectorEgressCall,
  outsideConnectorScriptName,
  type OutsideConnectorEgressCall,
} from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type { OutsideConnectorRelease, OutsideConnectorTransport } from './outside-connectors.js';
import { clip } from './wfp.js';

/** The runtime date a release's script runs on. A release declares none; the platform chooses one for all. */
export const OUTSIDE_CONNECTOR_COMPATIBILITY_DATE = '2026-12-01';

/** Puts one release up as its script. Idempotent: the same digest is the same name and the same bytes. */
export type OutsideConnectorScriptUploader = (release: OutsideConnectorRelease) => Promise<void>;

export interface OutsideConnectorScriptUploaderOptions {
  accountId: string;
  /** The outside connectors' own dispatch namespace. Never the one verticals are pushed to. */
  namespace: string;
  /** A Cloudflare API token with dispatch-namespace script write. Platform-held. */
  apiToken: string;
  /** Tests hand a recorder; the deployment uses the runtime's. */
  fetch?: typeof fetch;
}

/**
 * The module the script starts in, which the platform adds beside the release's own (RFC §3): it
 * refuses a call whose start lease has run out, and only then loads the release's entry, by a dynamic
 * import, so none of the release's code has run when it refuses. The lease header is removed before
 * the release sees the request. The release's bytes, and so its digest, are untouched.
 */
export const OUTSIDE_CONNECTOR_START_MODULE = '__substrat_start.js';

export function outsideConnectorStartModule(entry: string): string {
  const lease = JSON.stringify(OUTSIDE_CONNECTOR_START_LEASE_HEADER);
  return [
    `// The platform's start check, added beside the release at upload (outside-connectors.md §3).`,
    `export default {`,
    `  async fetch(request, env, ctx) {`,
    `    const expires = Date.parse(request.headers.get(${lease}) ?? '');`,
    `    if (!(expires > Date.now())) {`,
    `      return new Response('the start lease ran out before the release was loaded', {`,
    `        status: ${OUTSIDE_CONNECTOR_START_EXPIRED_STATUS},`,
    `        headers: { ${JSON.stringify(OUTSIDE_CONNECTOR_START_REFUSED_HEADER)}: 'expired' },`,
    `      });`,
    `    }`,
    `    const headers = new Headers(request.headers);`,
    `    headers.delete(${lease});`,
    `    const release = await import(${JSON.stringify(`./${entry}`)});`,
    `    // Any default export Workers takes as a fetch handler: an object, or a class (a WorkerEntrypoint),`,
    `    // made as the runtime makes it, with fetch on its prototype.`,
    `    const handler = typeof release.default === 'function' ? new release.default(ctx, env) : release.default;`,
    `    return handler.fetch(new Request(request, { headers }), env, ctx);`,
    `  },`,
    `};`,
    ``,
  ].join('\n');
}

/** The upload's metadata: the platform's start module, the runtime date, and no bindings at all. */
export function outsideConnectorScriptMetadata(release: OutsideConnectorRelease): Record<string, unknown> {
  return {
    main_module: OUTSIDE_CONNECTOR_START_MODULE,
    compatibility_date: OUTSIDE_CONNECTOR_COMPATIBILITY_DATE,
    // Nothing: the script reaches the world through the namespace's outbound worker alone, and holds
    // no value it could hand there. An empty list, written out, so a default never adds one.
    bindings: [],
    // The script's own lines are kept for its reviewers; the runtime's record of each request is not,
    // as for a vertical, since it carries request headers.
    observability: { enabled: true, logs: { enabled: true, invocation_logs: false } },
    tags: [`outside-connector:${release.provider}`],
  };
}

export function createOutsideConnectorScriptUploader(opts: OutsideConnectorScriptUploaderOptions): OutsideConnectorScriptUploader {
  const send = opts.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  return async (release) => {
    const scriptName = outsideConnectorScriptName(release.digest);
    if (release.modules.some((m) => m.name === OUTSIDE_CONNECTOR_START_MODULE)) {
      throw new ControlPlaneError(409, `release ${release.digest} names a module ${OUTSIDE_CONNECTOR_START_MODULE}, which is the platform's own`);
    }
    const form = new FormData();
    form.set('metadata', new Blob([JSON.stringify(outsideConnectorScriptMetadata(release))], { type: 'application/json' }), 'metadata.json');
    form.set(
      OUTSIDE_CONNECTOR_START_MODULE,
      new Blob([outsideConnectorStartModule(release.manifest.entry)], { type: 'application/javascript+module' }),
      OUTSIDE_CONNECTOR_START_MODULE,
    );
    for (const m of release.modules) form.set(m.name, new Blob([m.content as BlobPart], { type: m.contentType }), m.name);
    const url =
      `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}` +
      `/workers/dispatch/namespaces/${opts.namespace}/scripts/${encodeURIComponent(scriptName)}`;
    const res = await send(url, { method: 'PUT', headers: { authorization: `Bearer ${opts.apiToken}` }, body: form });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new ControlPlaneError(502, `the script of outside connector release ${release.digest} could not be uploaded (${res.status}): ${clip(body, 500)}`);
    }
  };
}

/** The slice of a dispatch namespace binding the transport uses. */
export interface OutsideConnectorNamespace {
  get(
    name: string,
    args?: Record<string, unknown>,
    options?: { limits?: { cpuMs?: number; subRequests?: number }; outbound?: Record<string, unknown> },
  ): { fetch(request: Request): Promise<Response> };
}

/** The `reason` on a call into an approved release whose script is not in the namespace. */
export const OUTSIDE_CONNECTOR_NOT_DEPLOYED_REASON = 'outside_connector_not_deployed';

/** The runtime's words for a dispatch to a script the namespace does not hold. */
const isWorkerNotFound = (e: unknown): boolean => e instanceof Error && /worker not found/i.test(e.message);

/**
 * The transport for calls made for one connection: a dispatch into the release's script, the relay
 * told which connection, tenant and app it is for and which hosts the manifest declares. A script the
 * namespace does not hold is a 503 naming the deploy route, never a call sent elsewhere.
 */
export function outsideConnectorWorkerTransport(
  namespace: OutsideConnectorNamespace,
  target: { tenantId: string; vertical: string; connectionId: string },
  limits: { cpuMs: number; subRequests: number } = OUTSIDE_CONNECTOR_CALL_LIMITS,
): OutsideConnectorTransport {
  return async (release, request) => {
    const egress: OutsideConnectorEgressCall = outsideConnectorEgressCall.parse({
      provider: release.provider,
      digest: release.digest,
      vertical: target.vertical,
      tenant: target.tenantId,
      connection: target.connectionId,
      hosts: release.manifest.outbound,
    });
    const script = namespace.get(outsideConnectorScriptName(release.digest), {}, {
      limits: { cpuMs: limits.cpuMs, subRequests: limits.subRequests },
      outbound: { [OUTSIDE_CONNECTOR_EGRESS_PARAMETER]: egress },
    });
    try {
      return await script.fetch(request);
    } catch (e) {
      if (!isWorkerNotFound(e)) throw e;
      throw substratError(
        'unavailable',
        `release ${release.digest} of outside connector '${release.provider}' is approved but its script is not deployed; ` +
          `POST /connectors/outside/${release.provider}/releases/${release.digest}/deploy`,
        { reason: OUTSIDE_CONNECTOR_NOT_DEPLOYED_REASON },
      );
    }
  };
}
