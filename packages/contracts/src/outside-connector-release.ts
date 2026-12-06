import { z } from 'zod';
import { connectionProvider } from './connections.js';
import { permissionKey } from './ids.js';
import { outboundHost } from './outbound-host.js';

/**
 * A connector that lives outside this repository, uploaded as a release and run only after a staff
 * approval of its exact bytes (docs/rfc/outside-connectors.md §1–§2, #2614).
 *
 * A release is a set of modules, one of which is {@link OUTSIDE_CONNECTOR_MANIFEST_MODULE}: the
 * manifest below, as JSON. The control plane names the release by the digest it takes of the bytes
 * it received (the same digest a vertical's version is admitted on, #3612), so the manifest is
 * covered by the digest and its facts cannot change under an approval. Nothing here runs a release:
 * which worker serves it, and how a connection selects it, are not built.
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
  message: 'an outside connector provider is a plain slug; a dotted name is a vertical-defined connector',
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
 * evidence. A condition recorded unmet is visible on the release; whether it blocks activation is the
 * RFC's open question Q3, and nothing activates a release yet.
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

/** The admin action each step of a release's life is recorded as. */
export const OUTSIDE_CONNECTOR_RELEASE_ACTIONS = {
  upload: 'uploadOutsideConnectorRelease',
  approve: 'approveOutsideConnectorRelease',
  revoke: 'revokeOutsideConnectorRelease',
} as const satisfies { readonly [K in OutsideConnectorReleaseAudit['action']]: string };
