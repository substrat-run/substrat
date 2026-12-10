import { z } from 'zod';
import { connectionProbe, connectionProvider, type ConnectionId } from './connections.js';
import { permissionKey } from './ids.js';
import { outboundHost } from './outbound-host.js';
import {
  CONNECTOR_CALL_PATH,
  CONNECTOR_PROBE_PATH,
  connectorBindResult,
  connectorScriptCallRequest,
  connectorSweepResult,
} from './vertical-connector.js';

/**
 * A connector that lives outside this repository, uploaded as a release and run only after a staff
 * approval of its exact bytes (docs/rfc/outside-connectors.md §1–§2, #2614).
 *
 * A release is a set of modules, one of which is {@link OUTSIDE_CONNECTOR_MANIFEST_MODULE}: the
 * manifest below, as JSON. The control plane names the release by the digest it takes of the bytes
 * it received (the same digest a vertical's version is admitted on, #3612), so the manifest is
 * covered by the digest and its facts cannot change under an approval. A release's worker speaks the
 * connector worker protocol below; where that worker runs (RFC Q1) is not built. A connection selects
 * its release by digest and moves between approved ones explicitly (Q2, {@link OutsideConnectorSelection}).
 */

/** The module that carries a release's manifest. */
export const OUTSIDE_CONNECTOR_MANIFEST_MODULE = 'substrat-connector.json';
/** The connector worker protocol majors this platform accepts. A release naming another is refused at upload. */
export const OUTSIDE_CONNECTOR_PROTOCOL_MAJORS: readonly number[] = [1];
/** A release's bytes, all modules together, as the control plane receives them. */
export const OUTSIDE_CONNECTOR_RELEASE_MAX_BYTES = 10 * 1024 * 1024;
/** How many modules one release may carry. */
export const OUTSIDE_CONNECTOR_RELEASE_MAX_MODULES = 1000;

/**
 * The roles a first outside connector may declare (RFC §6 Q6): probe, bind, sweep and dispatch.
 * Callback, consent and mail need worker protocols of their own and are not offered.
 */
export const outsideConnectorRole = z.enum(['probe', 'bind', 'sweep', 'dispatch']);
export type OutsideConnectorRole = z.infer<typeof outsideConnectorRole>;

/**
 * An outside provider's slug: a plain lowercase slug. A dotted `<namespace>.<name>` is a
 * vertical-defined connector's (vertical-connectors.md §4), which a release can never claim.
 */
export const outsideConnectorProvider = connectionProvider.refine((p) => !p.includes('.'), {
  message: 'an outside connector provider is a plain slug; a dotted name is a namespaced connector',
});

/** A module's name in a release: relative, printable ASCII without spaces, never climbing out. */
export const outsideConnectorModuleName = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[\x21-\x7e]+$/, 'a module name is printable ASCII without spaces')
  .refine((name) => !name.startsWith('/') && !name.includes('\\') && name.split('/').every((p) => p !== '' && p !== '.' && p !== '..'), {
    message: 'a module name is a relative path that does not climb',
  });

const uniqueStrings = <T extends z.ZodType<string>>(item: T, max: number) =>
  z.array(item).max(max).refine((list) => new Set(list).size === list.length, { message: 'each entry once' });

/**
 * What a release says about itself (RFC §1). Fixed by the digest: the manifest is one of the modules
 * the digest covers, so a later approval of the same digest sees the same facts.
 */
export const outsideConnectorManifest = z
  .object({
    provider: outsideConnectorProvider,
    /** The package and version the release was built from, recorded for review. Never what names it. */
    packageName: z.string().min(1).max(214).regex(/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/),
    packageVersion: z.string().min(1).max(64).regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/),
    /** The connector worker protocol major the bundle targets. */
    protocolMajor: z.number().int().min(1),
    /** The module the worker's entry is. */
    entry: outsideConnectorModuleName,
    roles: uniqueStrings(outsideConnectorRole, 4).refine((r) => r.length > 0, { message: 'at least one role' }),
    /** The permission keys a connection of it holds standing (its landing keys). */
    grants: uniqueStrings(permissionKey, 64),
    /** The hosts it may call. */
    outbound: uniqueStrings(outboundHost, 64),
    /** The credential's input fields, each with the hosts its value may be sent to (D-81). */
    credentialFields: z
      .array(z.object({ name: z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/), sentTo: uniqueStrings(outboundHost, 16).refine((h) => h.length > 0, { message: 'at least one host' }) }).strict())
      .max(16)
      .refine((fields) => new Set(fields.map((f) => f.name)).size === fields.length, { message: 'each field once' }),
    /** The file-source contract version, for a connector that lands `fileSourceChange`. */
    fileSourceContract: z.number().int().min(1).optional(),
  })
  .strict();
export type OutsideConnectorManifest = z.infer<typeof outsideConnectorManifest>;

/** A source reference a reviewer records: an HTTPS repository and a full commit. */
export const outsideConnectorSourceReference = z
  .object({
    repository: z.string().min(1).max(1024).refine((value) => {
      try {
        const url = new URL(value);
        return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password && !url.search && !url.hash;
      } catch {
        return false;
      }
    }, { message: 'a source repository is an HTTPS URL with no credentials, query or fragment' }),
    commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  })
  .strict();

/** A release as it is uploaded: every module, base64. The control plane computes the digest itself. */
export const outsideConnectorReleaseUpload = z
  .object({
    modules: z
      .array(z.object({ name: outsideConnectorModuleName, contentBase64: z.string() }).strict())
      .min(1)
      .max(OUTSIDE_CONNECTOR_RELEASE_MAX_MODULES),
    /** Where the uploader says it came from. Recorded, never trusted: the digest names the release. */
    sourceReferences: z.array(outsideConnectorSourceReference).max(16).optional(),
  })
  .strict();
export type OutsideConnectorReleaseUpload = z.infer<typeof outsideConnectorReleaseUpload>;

/**
 * The isolation review an approval records (RFC §2): each condition, whether it is met and the
 * evidence. A condition recorded unmet is visible on the release and blocks its activation (Q3, owner
 * decision 2026-12-08): the platform refuses every use of the release while its live approval has one.
 */
export const OUTSIDE_CONNECTOR_ISOLATION_CONDITIONS = ['egressLimitedToDeclaredHosts', 'credentialBehindRelay', 'resourceLimitsEnforced'] as const;
export type OutsideConnectorIsolationCondition = (typeof OUTSIDE_CONNECTOR_ISOLATION_CONDITIONS)[number];

/** The audit rows of a release's life, written by `HostAdmin.recordOutsideConnectorRelease`. */
export type OutsideConnectorReleaseAudit =
  | {
      readonly action: 'upload';
      readonly provider: string;
      readonly digest: string;
      readonly manifest: OutsideConnectorManifest;
      readonly sourceReferences: readonly { readonly repository: string; readonly commit: string }[];
    }
  | {
      readonly action: 'approve';
      readonly provider: string;
      readonly digest: string;
      readonly approvalId: string;
      readonly reason: string;
      readonly manifest: OutsideConnectorManifest;
      readonly sourceReferences: readonly { readonly repository: string; readonly commit: string }[];
      readonly isolationReview: { readonly [C in OutsideConnectorIsolationCondition]: { readonly met: boolean; readonly evidence: string } };
    }
  | {
      readonly action: 'revoke';
      readonly provider: string;
      readonly digest: string;
      readonly approvalId: string;
      readonly reason: string;
      readonly emergency: boolean;
    };

/**
 * A connection's move to a release (RFC §3, Q2): `from` is the digest the caller read on it (`null`
 * when it has chosen none), `to` the approved one it holds afterwards, and `approvalId` the live
 * approval the move was admitted on. A rollback is the same move to an earlier digest.
 */
export interface OutsideConnectorSelection {
  readonly connectionId: ConnectionId;
  readonly from: string | null;
  readonly to: string;
  readonly approvalId: string;
}

/** How many of the connections holding a release a refused revoke names. */
export const OUTSIDE_RELEASE_HOLDERS_MAX = 10;

/** The admin action each step of a release's life is recorded as. */
export const OUTSIDE_CONNECTOR_RELEASE_ACTIONS = {
  upload: 'uploadOutsideConnectorRelease',
  approve: 'approveOutsideConnectorRelease',
  revoke: 'revokeOutsideConnectorRelease',
} as const satisfies { readonly [K in OutsideConnectorReleaseAudit['action']]: string };

/**
 * The connector worker protocol, major 1 (RFC §1, D-73): the one call contract every connector speaks,
 * `connectorScriptCallRequest` → `connectorCallResponse`, as a first-party connector script is called,
 * narrowed to what a release may be handed.
 *
 * - **The roles a manifest may declare**, each its own wire role: `probe` (a stored connection's), `bind`,
 *   `sweep`, `dispatch`. A call for a role the release's manifest does not declare is refused before it
 *   is sent. `probe-candidate` is not offered: it exists to carry a credential not stored yet.
 * - **Never a credential value** (target §8): the connection's `secret` is empty on every call. A
 *   credential is used by reference, through the platform's relay or the fence's injection, never read
 *   by the release's code.
 * - **No deployment configuration and nothing opened**: `config` and `opened` are first-party facts.
 *
 * The call is a `POST` of the request as JSON to the release's entry, at {@link outsideConnectorCallPath}
 * of its role, with {@link OUTSIDE_CONNECTOR_PROTOCOL_HEADER} naming the major, and the answer is a 200
 * carrying `connectorCallResponse` as JSON, whose `result` on success is the role's
 * ({@link outsideConnectorResultOf}). It is a fetch handler's contract, so it holds however the entry
 * is reached: a worker of its own per digest, a loaded isolate, or the control plane's own (RFC Q1).
 */
export const OUTSIDE_CONNECTOR_PROTOCOL_HEADER = 'x-substrat-connector-protocol';
/** The most bytes a release's answer may carry, read no further: state writes and a result, bounded. */
export const OUTSIDE_CONNECTOR_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;

/** One call into a release's worker: the connector script's call, narrowed by the protocol. */
export const outsideConnectorCallRequest = connectorScriptCallRequest.superRefine((parsed, ctx) => {
  const req = parsed as { role: string; connection?: { secret: Record<string, string> }; config?: unknown; opened?: unknown };
  if (!outsideConnectorRole.safeParse(req.role).success) {
    ctx.addIssue({ code: 'custom', path: ['role'], message: `an outside connector serves ${outsideConnectorRole.options.join(', ')}, not '${req.role}'` });
  }
  if (req.connection && Object.keys(req.connection.secret).length > 0) {
    ctx.addIssue({ code: 'custom', path: ['connection', 'secret'], message: 'an outside connector is never handed a credential value' });
  }
  if (req.config !== undefined) ctx.addIssue({ code: 'custom', path: ['config'], message: 'an outside connector is handed no deployment configuration' });
  if (req.opened !== undefined) ctx.addIssue({ code: 'custom', path: ['opened'], message: 'an outside connector is handed nothing opened' });
});
export type OutsideConnectorCallRequest = z.infer<typeof outsideConnectorCallRequest>;

/** The path a role's call takes on the release's entry: a probe's is the connection-level path. */
export function outsideConnectorCallPath(role: OutsideConnectorRole): string {
  return role === 'probe' ? CONNECTOR_PROBE_PATH : CONNECTOR_CALL_PATH;
}

/** What a successful answer's `result` is, per role. A dispatch's is the connector's own. */
export function outsideConnectorResultOf(role: OutsideConnectorRole): z.ZodType {
  switch (role) {
    case 'probe':
      return connectionProbe;
    case 'bind':
      return connectorBindResult;
    case 'sweep':
      return connectorSweepResult;
    case 'dispatch':
      return z.unknown();
  }
}
