/**
 * An outside connector's releases: stored, approved by a person on their exact bytes, and revoked
 * (docs/rfc/outside-connectors.md §1–§2, #2614).
 *
 * A release is named by the digest the control plane takes of the modules it received:
 * `bundleDigestOf`, the same digest a vertical's version is admitted on (#3612), so one rule says
 * what "these bytes" means for both. The bytes are kept content-addressed under
 * `outside-connectors/<provider>/<digest>`, and every read of them hashes them again; bytes that are
 * not the ones named are refused, never served.
 *
 * The admin log is the record, as it is for a version's admission (#3612): an upload, an approval and
 * a revoke are each one row naming the provider and the digest, and a release's live approval is the
 * newest approval or revoke row naming it, read on every ask with nothing cached. A log that cannot
 * be read refuses (503) and never reads as approved. Only a person's staff sign-in writes either
 * (the routes in `api.ts`), and the approval records the isolation review beside the reason.
 *
 * Nothing here runs a release. `admitOutsideConnectorRelease` is the check a selection or an
 * invocation is to make before it uses one; neither exists yet, and neither does the worker that
 * would serve it (the RFC's §3–§4 and its open questions).
 */
import {
  OUTSIDE_CONNECTOR_ISOLATION_CONDITIONS,
  OUTSIDE_CONNECTOR_MANIFEST_MODULE,
  OUTSIDE_CONNECTOR_PROTOCOL_MAJORS,
  OUTSIDE_CONNECTOR_RELEASE_ACTIONS,
  OUTSIDE_CONNECTOR_RELEASE_MAX_BYTES,
  outsideConnectorManifest,
  outsideConnectorReleaseUpload,
  substratError,
  type OutsideConnectorIsolationCondition,
  type OutsideConnectorManifest,
  type OutsideConnectorReleaseAudit,
  type PlatformActorId,
} from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import { bundleDigestOf } from './bundle-digest.js';
import { PLATFORM_MODULES } from './platform-entry.js';
import { newestAdminRow } from './store-releases.js';

/** Where a release's bytes are kept. The store-driver release bucket's interface satisfies it. */
export interface OutsideConnectorReleaseBytes {
  get(key: string): Promise<Uint8Array | undefined>;
  put(key: string, bytes: Uint8Array): Promise<void>;
}

/** The key a release's bytes are stored under. */
export const outsideConnectorReleaseKey = (provider: string, digest: string): string => `outside-connectors/${provider}/${digest}`;

/** The JSON/base64 envelope around at most the release cap of module bytes. */
export const OUTSIDE_CONNECTOR_RELEASE_REQUEST_MAX_BYTES = Math.ceil((OUTSIDE_CONNECTOR_RELEASE_MAX_BYTES * 4) / 3) + 1024 * 1024;

/** How many approval and revoke rows a live-approval read walks, newest first, before it stops. */
export const OUTSIDE_CONNECTOR_APPROVAL_SCAN = 500;

/** The `reason` on a refusal of a release no live approval names. */
export const OUTSIDE_CONNECTOR_NOT_APPROVED_REASON = 'outside_connector_not_approved';

type Module = { name: string; content: Uint8Array; contentType: string };

/** A release decoded and judged: its modules, its manifest and the references the uploader gave. */
export interface DecodedOutsideConnectorRelease {
  readonly modules: readonly Module[];
  readonly manifest: OutsideConnectorManifest;
  readonly sourceReferences: readonly { readonly repository: string; readonly commit: string }[];
}

/** A stored release, its bytes hashed again on the way out. */
export interface OutsideConnectorRelease extends DecodedOutsideConnectorRelease {
  readonly provider: string;
  readonly digest: string;
}

/** A live approval, as read back from its row. */
export interface OutsideConnectorApproval {
  readonly approvalId: string;
  readonly approvedBy: string;
  readonly approvedAt: string;
  readonly isolationReview: OutsideConnectorReleaseAuditApproval['isolationReview'];
  /** The isolation conditions the review recorded unmet (RFC Q3: whether they block is open). */
  readonly unmet: readonly OutsideConnectorIsolationCondition[];
}
type OutsideConnectorReleaseAuditApproval = Extract<OutsideConnectorReleaseAudit, { action: 'approve' }>;

const decodeBase64 = (text: string): Uint8Array => {
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    throw new ControlPlaneError(422, 'an outside connector release module is not base64');
  }
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
};
const encodeBase64 = (bytes: Uint8Array): string => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};
const contentTypeOf = (name: string): string =>
  name.endsWith('.js') || name.endsWith('.mjs') ? 'application/javascript+module' : name.endsWith('.json') ? 'application/json' : 'application/octet-stream';

/**
 * An upload body (or the stored form, which is the same shape) decoded and judged. Refused (422,
 * 413 for size): a body that is not the upload's shape, a module named twice or by a name the
 * platform adds to a bundle (the digest leaves those out, so it would not cover them), no manifest
 * module or one that is not the manifest, an entry that is not a module, and a protocol major this
 * platform does not speak.
 */
export function decodeOutsideConnectorRelease(raw: unknown): DecodedOutsideConnectorRelease {
  const parsed = outsideConnectorReleaseUpload.safeParse(raw);
  if (!parsed.success) {
    throw new ControlPlaneError(422, `not an outside connector release: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`).join('; ')}`);
  }
  const names = new Set<string>();
  let total = 0;
  const modules = parsed.data.modules.map((m): Module => {
    if (names.has(m.name)) throw new ControlPlaneError(422, `an outside connector release ships '${m.name}' twice`);
    if (PLATFORM_MODULES.has(m.name)) throw new ControlPlaneError(422, `'${m.name}' is a module the platform adds; a release may not ship it`);
    names.add(m.name);
    const content = decodeBase64(m.contentBase64);
    total += content.byteLength;
    if (total > OUTSIDE_CONNECTOR_RELEASE_MAX_BYTES) {
      throw new ControlPlaneError(413, `an outside connector release carries at most ${OUTSIDE_CONNECTOR_RELEASE_MAX_BYTES} module bytes`);
    }
    return { name: m.name, content, contentType: contentTypeOf(m.name) };
  });
  const manifestModule = modules.find((m) => m.name === OUTSIDE_CONNECTOR_MANIFEST_MODULE);
  if (!manifestModule) throw new ControlPlaneError(422, `an outside connector release carries its manifest as '${OUTSIDE_CONNECTOR_MANIFEST_MODULE}'`);
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestModule.content));
  } catch {
    throw new ControlPlaneError(422, `'${OUTSIDE_CONNECTOR_MANIFEST_MODULE}' is not JSON`);
  }
  const manifest = outsideConnectorManifest.safeParse(json);
  if (!manifest.success) {
    throw new ControlPlaneError(422, `not an outside connector manifest: ${manifest.error.issues.map((i) => `${i.path.join('.') || '(manifest)'}: ${i.message}`).join('; ')}`);
  }
  if (!names.has(manifest.data.entry) || manifest.data.entry === OUTSIDE_CONNECTOR_MANIFEST_MODULE) {
    throw new ControlPlaneError(422, `the manifest's entry '${manifest.data.entry}' is not one of the release's code modules`);
  }
  if (!OUTSIDE_CONNECTOR_PROTOCOL_MAJORS.includes(manifest.data.protocolMajor)) {
    throw new ControlPlaneError(422, `connector protocol major ${manifest.data.protocolMajor} is not one this platform speaks (${OUTSIDE_CONNECTOR_PROTOCOL_MAJORS.join(', ')})`);
  }
  return { modules, manifest: manifest.data, sourceReferences: parsed.data.sourceReferences ?? [] };
}

const audit = (admin: HostAdmin): NonNullable<HostAdmin['recordOutsideConnectorRelease']> => {
  if (!admin.recordOutsideConnectorRelease) throw new ControlPlaneError(501, 'this control plane keeps no outside connector releases');
  return admin.recordOutsideConnectorRelease.bind(admin);
};

/**
 * Store an uploaded release (RFC §2): inert until a person approves its digest. The provider in the
 * path must be the manifest's, and must not be one a compiled connector registers (409). The bytes
 * go first, then one upload row. Whether an upload is a repeat is decided by its ROW, not its bytes:
 * a retry after the row's write failed finds the bytes and still writes the row, so a release never
 * has bytes and no record of who uploaded it. An upload row naming the digest makes it a repeat,
 * which writes nothing; one older than the scan reads as none and writes a second row, which is
 * harmless. A log that cannot be read refuses (503).
 */
export async function storeOutsideConnectorRelease(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  bytes: OutsideConnectorReleaseBytes;
  provider: string;
  compiledProviders: ReadonlySet<string>;
  body: unknown;
}): Promise<{ release: OutsideConnectorRelease; stored: boolean }> {
  const record = audit(input.admin);
  const decoded = decodeOutsideConnectorRelease(input.body);
  if (decoded.manifest.provider !== input.provider) {
    throw new ControlPlaneError(422, `the release's manifest names provider '${decoded.manifest.provider}', not '${input.provider}'`);
  }
  if (input.compiledProviders.has(input.provider)) {
    throw new ControlPlaneError(409, `provider '${input.provider}' is a connector compiled into this control plane; an outside release cannot claim it`);
  }
  const digest = await bundleDigestOf([...decoded.modules]);
  const key = outsideConnectorReleaseKey(input.provider, digest);
  const release: OutsideConnectorRelease = { ...decoded, provider: input.provider, digest };
  const recorded = await newestAdminRow<true>({
    admin: input.admin,
    actor: input.actor,
    action: OUTSIDE_CONNECTOR_RELEASE_ACTIONS.upload,
    max: OUTSIDE_CONNECTOR_APPROVAL_SCAN,
    unreadable: `the uploads of outside connector '${input.provider}' could not be read; try again shortly`,
    match: (entry) => {
      const after = entry.after as { provider?: unknown; digest?: unknown } | null;
      return after?.provider === input.provider && after.digest === digest ? true : undefined;
    },
  });
  if (!(await input.bytes.get(key))) {
    await input.bytes.put(
      key,
      new TextEncoder().encode(JSON.stringify({
        modules: decoded.modules.map((m) => ({ name: m.name, contentBase64: encodeBase64(m.content) })),
        ...(decoded.sourceReferences.length ? { sourceReferences: decoded.sourceReferences } : {}),
      })),
    );
  }
  if (recorded) return { release, stored: false };
  await record(input.actor, { action: 'upload', provider: input.provider, digest, manifest: decoded.manifest, sourceReferences: decoded.sourceReferences });
  return { release, stored: true };
}

/**
 * A stored release, read back and hashed again (#3612's rule: what is used is what was named). Not
 * stored is 404. Stored bytes that are not the digest's, or no longer decode, are refused (409) and
 * never handed on.
 */
export async function readOutsideConnectorRelease(input: {
  bytes: OutsideConnectorReleaseBytes;
  provider: string;
  digest: string;
}): Promise<OutsideConnectorRelease> {
  const stored = await input.bytes.get(outsideConnectorReleaseKey(input.provider, input.digest));
  if (!stored) throw new ControlPlaneError(404, `no release ${input.digest} of outside connector '${input.provider}' is stored`);
  let decoded: DecodedOutsideConnectorRelease;
  try {
    decoded = decodeOutsideConnectorRelease(JSON.parse(new TextDecoder().decode(stored)));
  } catch {
    throw substratError('conflict', `the stored bytes of release ${input.digest} of '${input.provider}' do not decode`, { reason: OUTSIDE_CONNECTOR_NOT_APPROVED_REASON });
  }
  const digest = await bundleDigestOf([...decoded.modules]);
  if (digest !== input.digest || decoded.manifest.provider !== input.provider) {
    throw substratError('conflict', `the stored bytes of release ${input.digest} of '${input.provider}' are not the ones that digest names`, { reason: OUTSIDE_CONNECTOR_NOT_APPROVED_REASON });
  }
  return { ...decoded, provider: input.provider, digest };
}

/**
 * The live approval of `(provider, digest)`: the newest approval or revoke row naming it, when that
 * row is an approval. Read on every ask, newest first, at most {@link OUTSIDE_CONNECTOR_APPROVAL_SCAN}
 * rows; an approval older than that reads as none, which refuses rather than admits. A log that
 * cannot be read is 503.
 */
export async function liveOutsideConnectorApproval(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  provider: string;
  digest: string;
  scan?: number;
}): Promise<OutsideConnectorApproval | undefined> {
  type Found = { approval: OutsideConnectorApproval | null };
  const found = await newestAdminRow<Found>({
    admin: input.admin,
    actor: input.actor,
    action: [OUTSIDE_CONNECTOR_RELEASE_ACTIONS.approve, OUTSIDE_CONNECTOR_RELEASE_ACTIONS.revoke],
    max: input.scan ?? OUTSIDE_CONNECTOR_APPROVAL_SCAN,
    unreadable: `the approvals of outside connector '${input.provider}' could not be read; try again shortly`,
    match: (entry) => {
      const after = entry.after as Partial<OutsideConnectorReleaseAudit> | null;
      if (after?.provider !== input.provider || after.digest !== input.digest) return undefined;
      if (entry.action === OUTSIDE_CONNECTOR_RELEASE_ACTIONS.revoke) return { approval: null };
      const approved = after as OutsideConnectorReleaseAuditApproval;
      return {
        approval: {
          approvalId: approved.approvalId,
          approvedBy: entry.actor,
          approvedAt: entry.at,
          isolationReview: approved.isolationReview,
          unmet: OUTSIDE_CONNECTOR_ISOLATION_CONDITIONS.filter((c) => approved.isolationReview?.[c]?.met !== true),
        },
      };
    },
  });
  return found?.approval ?? undefined;
}

/**
 * A person approves stored bytes (RFC §2). The bytes are read back and hashed again first, so an
 * approval names bytes the platform holds, and the manifest recorded is the one those bytes carry.
 * At most one live approval per digest: approving a live one is refused (409).
 */
export async function approveOutsideConnectorRelease(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  bytes: OutsideConnectorReleaseBytes;
  provider: string;
  digest: string;
  approval: Pick<OutsideConnectorReleaseAuditApproval, 'reason' | 'sourceReferences' | 'isolationReview'>;
}): Promise<OutsideConnectorApproval> {
  const record = audit(input.admin);
  const release = await readOutsideConnectorRelease(input);
  if (await liveOutsideConnectorApproval(input)) {
    throw new ControlPlaneError(409, `release ${input.digest} of '${input.provider}' is already approved; revoke it first`);
  }
  const approvalId = ulid();
  await record(input.actor, {
    action: 'approve',
    provider: input.provider,
    digest: input.digest,
    approvalId,
    reason: input.approval.reason,
    manifest: release.manifest,
    sourceReferences: input.approval.sourceReferences,
    isolationReview: input.approval.isolationReview,
  });
  const live = await liveOutsideConnectorApproval(input);
  if (!live) throw new ControlPlaneError(503, `the approval of release ${input.digest} of '${input.provider}' was written but does not read back yet; try again shortly`);
  return live;
}

/**
 * A person revokes a live approval (RFC §2, §3). No connection can select a release yet, so there
 * are no references to walk; `emergency` is recorded as given. Revoking what is not approved is 409.
 */
export async function revokeOutsideConnectorRelease(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  provider: string;
  digest: string;
  reason: string;
  emergency: boolean;
}): Promise<{ approvalId: string }> {
  const record = audit(input.admin);
  const live = await liveOutsideConnectorApproval(input);
  if (!live) throw new ControlPlaneError(409, `release ${input.digest} of '${input.provider}' has no live approval to revoke`);
  await record(input.actor, {
    action: 'revoke', provider: input.provider, digest: input.digest, approvalId: live.approvalId, reason: input.reason, emergency: input.emergency,
  });
  return { approvalId: live.approvalId };
}

/**
 * The admission a use of a release makes (RFC §2: on every selection and invocation, no cache): the
 * stored bytes are the digest's, and a live approval names that digest. Refused 403 with
 * {@link OUTSIDE_CONNECTOR_NOT_APPROVED_REASON} when none does; 409 when the bytes are not the
 * digest's; 503 when the approvals cannot be read. Nothing calls it yet but the status read.
 */
export async function admitOutsideConnectorRelease(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  bytes: OutsideConnectorReleaseBytes;
  provider: string;
  digest: string;
}): Promise<{ release: OutsideConnectorRelease; approval: OutsideConnectorApproval }> {
  const release = await readOutsideConnectorRelease(input);
  const approval = await liveOutsideConnectorApproval(input);
  if (!approval) {
    throw substratError('forbidden', `release ${input.digest} of outside connector '${input.provider}' has no live approval`, { reason: OUTSIDE_CONNECTOR_NOT_APPROVED_REASON });
  }
  return { release, approval };
}
