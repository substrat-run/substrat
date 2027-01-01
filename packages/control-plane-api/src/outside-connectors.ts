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
 * An upload, an approval and a revoke are each one admin row naming the provider and the digest, and
 * the release's own record (`HostAdmin.outsideConnectorReleases`, K-70) is caught up from each in the
 * unit that writes it: its newest upload row and its newest approval or revoke row. A release's live
 * approval is that newest decision when it is an approval, read on every ask with nothing cached, and
 * never from the admin log, which may keep only a window. A record that cannot be read refuses (503)
 * and never reads as approved. Only a person's staff sign-in writes either (the routes in `api.ts`),
 * and the approval records the isolation review beside the reason.
 *
 * `admitOutsideConnectorRelease` is the check a selection or an invocation makes before it uses a
 * release, and `callOutsideConnector` is the invocation: one call of the connector worker protocol
 * (contracts' `outsideConnectorCallRequest`) to the release's entry, through a transport its caller
 * supplies. Nothing calls it in a deployment: where the entry runs (Q1) is the transport's, not this
 * file's.
 *
 * A connection selects its release by digest and moves between approved ones explicitly
 * (`selectOutsideConnectorRelease`, RFC §3, Q2). A normal revoke refuses while a connection holds the
 * digest; an emergency one leaves such a connection refused at every use until it is moved.
 */
import {
  connectorCallResponse,
  OUTSIDE_CONNECTOR_ISOLATION_CONDITIONS,
  OUTSIDE_CONNECTOR_MANIFEST_MODULE,
  OUTSIDE_CONNECTOR_PROTOCOL_HEADER,
  OUTSIDE_CONNECTOR_START_EXPIRED_STATUS,
  OUTSIDE_CONNECTOR_START_LEASE_HEADER,
  OUTSIDE_CONNECTOR_START_LEASE_MS,
  OUTSIDE_CONNECTOR_START_REFUSED_HEADER,
  type OutsideConnectorStart,
  type OutsideConnectorStartAsk,
  OUTSIDE_CONNECTOR_PROTOCOL_MAJORS,
  OUTSIDE_CONNECTOR_RESPONSE_MAX_BYTES,
  outsideConnectorCallPath,
  outsideConnectorCallRequest,
  outsideConnectorResultOf,
  type ConnectionId,
  type ConnectorCallResponse,
  type OutsideConnectorCallRequest,
  type OutsideConnectorRole,
  OUTSIDE_CONNECTOR_RELEASE_MAX_BYTES,
  outsideConnectorManifest,
  outsideConnectorProvider,
  outsideConnectorReleaseUpload,
  SubstratError,
  substratError,
  type OutsideConnectorIsolationCondition,
  type OutsideConnectorBindingOption,
  type OutsideConnectorManifest,
  type OutsideConnectorReleaseAudit,
  type PlatformActorId,
  type TenantId,
} from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { ulid, type HostAdmin, type OutsideConnectorReleaseFilter, type OutsideConnectorReleaseRecord } from '@substrat-run/kernel';
import { bundleDigestOf } from './bundle-digest.js';
import type { OutsideConnectorReleaseOf } from './connection-relay.js';
import { reservedModuleName } from './platform-entry.js';

/** Where a release's bytes are kept. The store-driver release bucket's interface satisfies it. */
export interface OutsideConnectorReleaseBytes {
  get(key: string): Promise<Uint8Array | undefined>;
  put(key: string, bytes: Uint8Array): Promise<void>;
}

/** The key a release's bytes are stored under. */
export const outsideConnectorReleaseKey = (provider: string, digest: string): string => `outside-connectors/${provider}/${digest}`;

/** The JSON/base64 envelope around at most the release cap of module bytes. */
export const OUTSIDE_CONNECTOR_RELEASE_REQUEST_MAX_BYTES = Math.ceil((OUTSIDE_CONNECTOR_RELEASE_MAX_BYTES * 4) / 3) + 1024 * 1024;

/**
 * How many release records a provider's read takes, newest decision first: the current release is the
 * newest admitted one among them, and the catalog lists the providers they name.
 */
export const OUTSIDE_CONNECTOR_APPROVAL_SCAN = 500;

/** The `reason` on a refusal of a release no live approval names. */
export const OUTSIDE_CONNECTOR_NOT_APPROVED_REASON = 'outside_connector_not_approved';
/** The `reason` on a refusal of a use whose live approval records an isolation condition unmet (RFC Q3). */
export const OUTSIDE_CONNECTOR_ISOLATION_UNMET_REASON = 'outside_connector_isolation_unmet';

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
  /** The isolation conditions the review recorded unmet. Any one refuses every use of the release (RFC Q3). */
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
    if (reservedModuleName([m.name])) throw new ControlPlaneError(422, `'${m.name}' is a module the platform adds; a release may not ship it`);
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

/** Release records, from their own record (K-70). One that cannot be read refuses (503), never reads as none. */
async function releaseRecords(
  admin: HostAdmin,
  actor: PlatformActorId,
  filter: OutsideConnectorReleaseFilter,
  unreadable: string,
): Promise<OutsideConnectorReleaseRecord[]> {
  if (!admin.outsideConnectorReleases) throw new ControlPlaneError(501, 'this control plane keeps no outside connector releases');
  try {
    return await admin.outsideConnectorReleases(actor, filter);
  } catch {
    throw new ControlPlaneError(503, unreadable);
  }
}

/** A release's live approval, read off its record: its newest decision, when that is an approval. */
function approvalOf(record: OutsideConnectorReleaseRecord | undefined): OutsideConnectorApproval | undefined {
  const decision = record?.decision;
  if (!decision || decision.entry.action !== 'approve') return undefined;
  const approved = decision.entry;
  return {
    approvalId: approved.approvalId,
    approvedBy: decision.actor,
    approvedAt: decision.at,
    isolationReview: approved.isolationReview,
    unmet: OUTSIDE_CONNECTOR_ISOLATION_CONDITIONS.filter((c) => approved.isolationReview?.[c]?.met !== true),
  };
}

/**
 * Store an uploaded release (RFC §2): inert until a person approves its digest. The provider in the
 * path must be the manifest's, and must not be one a compiled connector registers (409). The bytes
 * go first, then one upload row. Whether an upload is a repeat is decided by its ROW, not its bytes:
 * a retry after the row's write failed finds the bytes and still writes the row, so a release never
 * has bytes and no record of who uploaded it. A release whose record holds an upload is a repeat,
 * which writes nothing. A record that cannot be read refuses (503).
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
  const [found] = await releaseRecords(
    input.admin,
    input.actor,
    { provider: input.provider, digest, limit: 1 },
    `the uploads of outside connector '${input.provider}' could not be read; try again shortly`,
  );
  const recorded = found?.upload != null;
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
 * row is an approval, read off the release's own record on every ask (K-70), so an approval stays
 * live however long ago it was written. A record that cannot be read is 503.
 */
export async function liveOutsideConnectorApproval(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  provider: string;
  digest: string;
  /** Unused since K-70: one release's record is one row, with no log to scan. */
  scan?: number;
}): Promise<OutsideConnectorApproval | undefined> {
  const [record] = await releaseRecords(
    input.admin,
    input.actor,
    { provider: input.provider, digest: input.digest, limit: 1 },
    `the approvals of outside connector '${input.provider}' could not be read; try again shortly`,
  );
  return approvalOf(record);
}

/**
 * The release a new connection of `provider` runs (RFC §3, Q2): its newest live approval that records
 * no isolation condition unmet, admitted on this read. Approving is the staff action that sets it, so a
 * newer approval becomes the default for new connections and an existing connection stays where it is
 * until it is moved. Undefined when no such approval is among the newest records read
 * ({@link OUTSIDE_CONNECTOR_APPROVAL_SCAN}).
 */
export async function currentOutsideConnectorRelease(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  bytes: OutsideConnectorReleaseBytes;
  provider: string;
  scan?: number;
}): Promise<{ release: OutsideConnectorRelease; approval: OutsideConnectorApproval } | undefined> {
  // A record's newest decision is its state: an approval is live, a revoke is not.
  const records = await releaseRecords(
    input.admin,
    input.actor,
    { provider: input.provider, decided: true, limit: input.scan ?? OUTSIDE_CONNECTOR_APPROVAL_SCAN },
    `the approvals of outside connector '${input.provider}' could not be read; try again shortly`,
  );
  const digest = records.find((r) => approvalOf(r)?.unmet.length === 0)?.digest;
  return digest === undefined ? undefined : admitOutsideConnectorRelease({ ...input, digest });
}

/**
 * #2614 (RFC §3): the release an outside provider's connection is held to at every door into the
 * upsert relay (the tenant's, a consent round's, a vertical's own relay): the one `digest` names,
 * admitted, or the provider's current release. A provider `compiled` names, a provider no outside
 * connector may be, or one with no admitted release, is no outside connector here, and is connected
 * as before. One function, so no door holds a connection to the caller's grants by leaving it out.
 */
export function outsideConnectorReleaseOf(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  bytes: OutsideConnectorReleaseBytes;
  compiled: (provider: string) => boolean;
}): OutsideConnectorReleaseOf {
  return async (provider, digest) => {
    if (input.compiled(provider) || !outsideConnectorProvider.safeParse(provider).success) return undefined;
    try {
      const admitted = digest
        ? await admitOutsideConnectorRelease({ admin: input.admin, actor: input.actor, bytes: input.bytes, provider, digest })
        : await currentOutsideConnectorRelease({ admin: input.admin, actor: input.actor, bytes: input.bytes, provider });
      if (!admitted) return undefined;
      return { digest: admitted.release.digest, approvalId: admitted.approval.approvalId, manifest: admitted.release.manifest };
    } catch (e) {
      // A refusal of the release (403, 404, 409) is the caller's answer. An unreadable admin log
      // (503), or any other 5xx, is the platform's: it reaches the boundary as itself, to be retried.
      if ((e instanceof SubstratError || e instanceof ControlPlaneError) && e.status < 500) {
        return { refused: `the release '${provider}' would run cannot be used: ${e.message}` };
      }
      throw e;
    }
  };
}

/**
 * The providers an approval names among the newest release records read, newest decision first: the
 * outside connectors the catalog may list. Each is then read through {@link outsideConnectorCatalogEntry}, which leaves out
 * one with no admitted release.
 */
export async function outsideConnectorProviders(input: { admin: HostAdmin; actor: PlatformActorId; scan?: number }): Promise<string[]> {
  const records = await releaseRecords(
    input.admin,
    input.actor,
    { decided: true, limit: input.scan ?? OUTSIDE_CONNECTOR_APPROVAL_SCAN },
    'the approvals of outside connectors could not be read; try again shortly',
  );
  const providers = [...new Set(records.map((r) => r.provider))];
  return providers;
}

/** One provider's entry in the catalog a connect form reads: what its current release asks for. */
export interface OutsideConnectorCatalogEntry {
  readonly provider: string;
  readonly digest: string;
  readonly packageName: string;
  readonly packageVersion: string;
  readonly roles: readonly string[];
  readonly grants: readonly string[];
  readonly outbound: readonly string[];
  /** The credential's fields; a value is sent only to its hosts, added by the relay. */
  readonly credentialFields: readonly { readonly name: string; readonly sentTo: readonly string[] }[];
  /** The options a binding takes, as declared: what a bind form draws, and what the platform checks before the release sees them. */
  readonly bindingOptions: readonly OutsideConnectorBindingOption[];
}

/** The catalog entry of `provider`, from its current release (RFC §3), or undefined when it has none. */
export async function outsideConnectorCatalogEntry(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  bytes: OutsideConnectorReleaseBytes;
  provider: string;
}): Promise<OutsideConnectorCatalogEntry | undefined> {
  const current = await currentOutsideConnectorRelease(input);
  if (!current) return undefined;
  const { manifest } = current.release;
  return {
    provider: input.provider,
    digest: current.release.digest,
    packageName: manifest.packageName,
    packageVersion: manifest.packageVersion,
    roles: manifest.roles,
    grants: manifest.grants,
    outbound: manifest.outbound,
    credentialFields: manifest.credentialFields.map((f) => ({ name: f.name, sentTo: f.sentTo })),
    bindingOptions: manifest.bindingOptions ?? [],
  };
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

/** The `reason` on a normal revoke refused because a live connection holds the release (RFC §3). */
export const OUTSIDE_CONNECTOR_SELECTED_REASON = 'outside_connector_release_selected';

/**
 * A person revokes a live approval (RFC §2, §3). A normal revoke is refused (409,
 * {@link OUTSIDE_CONNECTOR_SELECTED_REASON}, naming them) while a live connection holds the digest, judged
 * in the unit that writes the revoke. An emergency one is written whatever holds it, and each such
 * connection is refused at every use until it is moved. Revoking what is not approved is 409.
 */
export async function revokeOutsideConnectorRelease(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  provider: string;
  digest: string;
  reason: string;
  emergency: boolean;
  /** How the wait for earlier starts sleeps between reads. Tests shorten it. */
  sleep?: (ms: number) => Promise<void>;
}): Promise<{ approvalId: string }> {
  const record = audit(input.admin);
  const live = await liveOutsideConnectorApproval(input);
  if (!live) throw new ControlPlaneError(409, `release ${input.digest} of '${input.provider}' has no live approval to revoke`);
  const entry = {
    action: 'revoke', provider: input.provider, digest: input.digest, approvalId: live.approvalId, reason: input.reason, emergency: input.emergency,
  } as const;
  if (input.emergency) {
    await record(input.actor, entry);
    await awaitOutsideConnectorStarts(input);
    return { approvalId: live.approvalId };
  }
  if (!input.admin.revokeOutsideConnectorReleaseUnlessSelected) {
    throw new ControlPlaneError(501, 'this control plane cannot tell which connections hold a release, so it takes only an emergency revoke');
  }
  const holders = await input.admin.revokeOutsideConnectorReleaseUnlessSelected(input.actor, entry);
  if (holders.connections.length > 0) {
    throw substratError('conflict', `release ${input.digest} of '${input.provider}' is held by connections ${holders.connections.join(', ')}; move them to another release first, or revoke it as an emergency`, {
      reason: OUTSIDE_CONNECTOR_SELECTED_REASON,
    });
  }
  if (holders.deliveries.length > 0) {
    throw substratError('conflict', `release ${input.digest} of '${input.provider}' still owes deliveries ${holders.deliveries.join(', ')}; revoke it once they settle, or as an emergency`, {
      reason: OUTSIDE_CONNECTOR_DELIVERIES_OWED_REASON,
    });
  }
  await awaitOutsideConnectorStarts(input);
  return { approvalId: live.approvalId };
}

/** The `reason` on a normal revoke refused because a delivery stamped with the release has not settled (RFC §3). */
export const OUTSIDE_CONNECTOR_DELIVERIES_OWED_REASON = 'outside_connector_release_deliveries_owed';

/** The longest a written revoke waits for earlier starts: every lease written before it has run out by then. */
export const OUTSIDE_CONNECTOR_REVOKE_WAIT_MS = OUTSIDE_CONNECTOR_START_LEASE_MS + 1_000;

/**
 * The provider's exclusive hold, once a revoke is written (RFC §3): wait until every start of the
 * release has returned or its lease has run out. A start written after the revoke reads it and is
 * refused, and its row goes as soon as it is; one written before may still begin, and the script's
 * start module refuses it once its lease has run out. So when this returns, no call that read the
 * approval as live can begin. Bounded by {@link OUTSIDE_CONNECTOR_REVOKE_WAIT_MS}, after which every
 * lease written before the revoke has run out, whatever the rows still say. A host that keeps no
 * starts has none to wait for.
 */
export async function awaitOutsideConnectorStarts(input: {
  admin: HostAdmin;
  provider: string;
  digest: string;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<void> {
  const pending = input.admin.outsideConnectorStartsPending;
  if (!pending) return;
  const now = input.now ?? Date.now;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + OUTSIDE_CONNECTOR_REVOKE_WAIT_MS;
  for (;;) {
    const until = await pending.call(input.admin, input.provider, input.digest);
    const at = now();
    if (until === null || at >= deadline) return;
    await sleep(Math.max(1, Math.min(Date.parse(until) - at + 50, deadline - at, 1_000)));
  }
}

/**
 * The admission a use of a release makes (RFC §2: on every selection and invocation, no cache): the
 * stored bytes are the digest's, a live approval names that digest, and its isolation review records
 * every condition met (RFC Q3, owner decision 2026-12-08: an unmet one is recorded, and blocks
 * activation). Refused 403 with {@link OUTSIDE_CONNECTOR_NOT_APPROVED_REASON} when no approval does,
 * or {@link OUTSIDE_CONNECTOR_ISOLATION_UNMET_REASON} when a condition is unmet; 409 when the bytes
 * are not the digest's; 503 when the approvals cannot be read. An approval is never edited, so a
 * condition met later is a revoke and a new approval. The admission read,
 * {@link selectOutsideConnectorRelease} and {@link callOutsideConnector} call it.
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
  if (approval.unmet.length > 0) {
    throw substratError('forbidden', `the approval of release ${input.digest} of outside connector '${input.provider}' records isolation conditions unmet: ${approval.unmet.join(', ')}`, {
      reason: OUTSIDE_CONNECTOR_ISOLATION_UNMET_REASON,
    });
  }
  return { release, approval };
}

/** The `reason` on a refused move between releases whose manifests do not line up (RFC §3). */
export const OUTSIDE_CONNECTOR_INCOMPATIBLE_REASON = 'outside_connector_release_incompatible';
/** The `reason` on a refused move of a connection that does not hold the release the caller read on it. */
export const OUTSIDE_CONNECTOR_SELECTION_MOVED_REASON = 'outside_connector_selection_moved';

/**
 * What a move from one release to another would change under a connection (RFC §3), each in words: the
 * protocol, a role the target drops, the standing grants, the credential's fields or where each is sent,
 * the file-source contract, and a binding option the target would judge differently. Any one refuses the
 * move: the connection's grants and stored credential are the ones its present release was connected
 * with, and its bindings were checked against the present release's options. A binding option the target
 * adds is no change if it is optional, and nor is an option's label or description. The hosts a release
 * may call are not compared: they are the release's own, which a person reviewed when approving it.
 */
export function outsideConnectorMoveProblems(from: OutsideConnectorManifest, to: OutsideConnectorManifest): string[] {
  const set = (list: readonly string[]) => [...list].sort().join(', ');
  const fields = (m: OutsideConnectorManifest) => m.credentialFields.map((f) => `${f.name} → ${set(f.sentTo)}`).sort().join('; ');
  const problems: string[] = [];
  const changed = (what: string, before: string, after: string) => {
    if (before !== after) problems.push(`${what} (${before || 'none'} → ${after || 'none'})`);
  };
  changed('the protocol major', String(from.protocolMajor), String(to.protocolMajor));
  const dropped = from.roles.filter((r) => !to.roles.includes(r));
  if (dropped.length > 0) problems.push(`roles it no longer serves (${set(dropped)})`);
  changed('the standing grants', set(from.grants), set(to.grants));
  changed('the credential fields', fields(from), fields(to));
  changed('the file-source contract', String(from.fileSourceContract ?? ''), String(to.fileSourceContract ?? ''));
  problems.push(...bindingOptionMoveProblems(from.bindingOptions ?? [], to.bindingOptions ?? []));
  return problems;
}

/** How binding options checked against `from` would be judged differently by `to`, each in words. */
function bindingOptionMoveProblems(from: readonly OutsideConnectorBindingOption[], to: readonly OutsideConnectorBindingOption[]): string[] {
  // What judges a value: everything but the words a form shows.
  const judged = (o: OutsideConnectorBindingOption) => {
    const { label: _label, description: _description, ...rest } = o;
    return JSON.stringify(Object.fromEntries(Object.entries({ ...rest, required: rest.required ?? false }).sort(([a], [b]) => a.localeCompare(b))));
  };
  const target = new Map(to.map((o) => [o.name, o]));
  const problems: string[] = [];
  for (const option of from) {
    const next = target.get(option.name);
    if (!next) problems.push(`the binding option '${option.name}', which it no longer takes`);
    else if (judged(option) !== judged(next)) problems.push(`the binding option '${option.name}' (${judged(option)} → ${judged(next)})`);
  }
  const held = new Set(from.map((o) => o.name));
  for (const option of to) if (option.required && !held.has(option.name)) problems.push(`a binding option it now requires ('${option.name}')`);
  return problems;
}

/**
 * Choose the release a connection runs, or move it between two (RFC §3, Q2): always by the caller naming
 * both the digest it read on the connection (`from`, `null` when it holds none) and the one it wants. In
 * order, writing nothing unless every step passes:
 *
 * 1. the connection is this provider's and not revoked (404), and holds `from` (409,
 *    {@link OUTSIDE_CONNECTOR_SELECTION_MOVED_REASON}); one already on `to` is answered `moved: false`;
 * 2. the target is admitted, as any use of it is ({@link admitOutsideConnectorRelease});
 * 3. its manifest lines up with the one the connection holds ({@link outsideConnectorMoveProblems}, 409,
 *    {@link OUTSIDE_CONNECTOR_INCOMPATIBLE_REASON}). The release held is read by its bytes and need not be
 *    approved any more: leaving a revoked one is what a move is for.
 *
 * Then a compare-and-set writes the digest and its admin row. A rollback is the same move to an earlier
 * digest. The approval is read again afterwards: a revoke committed between the admission and the move is
 * answered 409, and the connection, left on that digest, is refused at every use until it is moved.
 */
export async function selectOutsideConnectorRelease(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  bytes: OutsideConnectorReleaseBytes;
  provider: string;
  connectionId: ConnectionId;
  from: string | null;
  to: string;
}): Promise<{ moved: boolean; approvalId: string }> {
  const { admin, actor, bytes, provider, from, to } = input;
  if (!admin.selectOutsideConnectorRelease) throw new ControlPlaneError(501, 'this control plane cannot keep a connection on a chosen release');
  // Live ones only, as the list answers them.
  const connection = (await admin.listConnections(actor, { provider })).find((c) => c.id === input.connectionId);
  if (!connection) throw new ControlPlaneError(404, `no live connection of outside connector '${provider}' has that id`);
  const movedMeanwhile = () =>
    substratError('conflict', `connection ${connection.id} does not hold release ${from ?? '(none)'}; read it again before moving it`, {
      reason: OUTSIDE_CONNECTOR_SELECTION_MOVED_REASON,
    });
  const repeated = connection.releaseDigest === to;
  if (!repeated && connection.releaseDigest !== from) throw movedMeanwhile();
  const target = await admitOutsideConnectorRelease({ admin, actor, bytes, provider, digest: to });
  if (repeated) return { moved: false, approvalId: target.approval.approvalId };
  if (from !== null) {
    const held = await readOutsideConnectorRelease({ bytes, provider, digest: from });
    const problems = outsideConnectorMoveProblems(held.manifest, target.release.manifest);
    if (problems.length > 0) {
      throw substratError('conflict', `release ${to} of '${provider}' changes ${problems.join('; ')}; connect the account again instead of moving it`, {
        reason: OUTSIDE_CONNECTOR_INCOMPATIBLE_REASON,
      });
    }
  }
  // A first pin touches no grant, so a connection holding a key the release does not name is connected again instead.
  if (from === null) {
    const extra = await unnamedConnectionGrants(admin, actor, connection.tenantId, connection.id, target.release.manifest.grants);
    if (extra.length > 0) throw substratError('conflict', `connection ${connection.id} holds keys release ${to} of '${provider}' does not name; connect the account again`, { reason: OUTSIDE_CONNECTOR_INCOMPATIBLE_REASON });
  }
  const { approvalId } = target.approval;
  if (!(await admin.selectOutsideConnectorRelease(actor, { connectionId: connection.id, from, to, approvalId }))) throw movedMeanwhile();
  const still = await liveOutsideConnectorApproval({ admin, actor, provider, digest: to });
  if (!still) {
    throw substratError('conflict', `release ${to} of '${provider}' was revoked while connection ${connection.id} moved to it; move the connection to another release`, {
      reason: OUTSIDE_CONNECTOR_NOT_APPROVED_REASON,
    });
  }
  return { moved: true, approvalId };
}

/** The `reason` on a call refused because no start could be written (RFC §3: a failed hold refuses with 503). */
export const OUTSIDE_CONNECTOR_HOLD_UNAVAILABLE_REASON = 'outside_connector_hold_unavailable';
/** The `reason` on a call the script's start module refused, its lease having run out before it was reached. */
export const OUTSIDE_CONNECTOR_START_EXPIRED_REASON = 'outside_connector_start_expired';

/** Write a start, or refuse the call 503: a host that keeps no starts, or one that cannot write one now. */
async function beginOutsideConnectorStart(admin: HostAdmin, ask: OutsideConnectorStartAsk): Promise<OutsideConnectorStart> {
  const unavailable = (why: string) =>
    substratError('unavailable', `a call into outside connector '${ask.provider}' could not take its hold: ${why}`, {
      reason: OUTSIDE_CONNECTOR_HOLD_UNAVAILABLE_REASON,
    });
  if (!admin.beginOutsideConnectorStart) throw unavailable('this control plane keeps no starts of outside connector releases');
  try {
    return await admin.beginOutsideConnectorStart(ask);
  } catch (e) {
    throw unavailable(String((e as Error)?.message ?? e).slice(0, 200));
  }
}

/** The `reason` on a refusal of a call for a role the release's manifest does not declare (RFC §1). */
export const OUTSIDE_CONNECTOR_ROLE_NOT_DECLARED_REASON = 'outside_connector_role_not_declared';

/**
 * How a call reaches a release's entry: handed the admitted release and the protocol's request, it
 * answers what the entry answered. Which worker that is, and what it may reach, is the RFC's Q1: a
 * worker of its own per digest behind a narrow relay, a loaded isolate, or the control plane's own.
 * Whichever it is, this is its whole interface, so the protocol is the same under every answer.
 */
export type OutsideConnectorTransport = (release: OutsideConnectorRelease, request: Request) => Promise<Response>;

/** Cancels a body the protocol will not read, best-effort: a failed cancel must not mask the refusal. */
async function discard(body: ReadableStream<Uint8Array> | ReadableStreamDefaultReader<Uint8Array> | null | undefined): Promise<void> {
  try {
    await body?.cancel();
  } catch {
    // the refusal the caller is about to throw is the answer; the stream is abandoned either way
  }
}

/**
 * An answer's body, read no further than `max` bytes. Null when it is longer. A read that fails (the
 * connection lost after a 200's headers) rejects, for the caller to read as an answer outside the protocol.
 */
async function boundedText(response: Response, max: number): Promise<string | null> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await discard(reader);
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/**
 * One call of the connector worker protocol into an approved release (RFC §1, §3; contracts'
 * `outsideConnectorCallRequest`). In order, and nothing is sent unless every step passes:
 *
 * 1. the call is the protocol's (422): a role a release may serve, for this provider, carrying no
 *    credential value, no configuration and nothing opened;
 * 2. the release is admitted on this call, with nothing cached (`admitOutsideConnectorRelease`): its
 *    bytes are its digest's (409), a live approval names it and records no isolation condition unmet
 *    (403), or the approvals cannot be read (503);
 * 3. its manifest declares the call's role (403, {@link OUTSIDE_CONNECTOR_ROLE_NOT_DECLARED_REASON}).
 *
 * Then the call is posted to the entry through `transport`, and the answer is held to the protocol: a
 * 200 whose body, at most `OUTSIDE_CONNECTOR_RESPONSE_MAX_BYTES`, is `connectorCallResponse`, with the
 * role's `result` on success. An entry that cannot be reached, or answers anything else, is a 502; a
 * failure it answers (`ok: false`) is returned as it came, for the caller to settle as any connector's.
 *
 * Who may make the call, and for which connection, is the caller's: `digest` is the one that connection
 * holds (`Connection.releaseDigest`).
 */
export async function callOutsideConnector(input: {
  admin: HostAdmin;
  actor: PlatformActorId;
  bytes: OutsideConnectorReleaseBytes;
  provider: string;
  digest: string;
  call: unknown;
  transport: OutsideConnectorTransport;
  /**
   * A delivery the call is one attempt of: its first start stamps the release on it, and every later
   * attempt runs that one, whatever `digest` now names. Absent for a call no retry repeats (a probe, a bind).
   */
  delivery?: { key: string; tenantId: string };
  /** The start's lease. Tests shorten it; the contract's is the ceiling. */
  leaseMs?: number;
}): Promise<ConnectorCallResponse> {
  const parsed = outsideConnectorCallRequest.safeParse(input.call);
  if (!parsed.success) {
    throw new ControlPlaneError(422, `not a call of the connector worker protocol: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(call)'}: ${i.message}`).join('; ')}`);
  }
  const call: OutsideConnectorCallRequest = parsed.data;
  if (call.provider !== input.provider) throw new ControlPlaneError(422, `the call is for provider '${call.provider}', not '${input.provider}'`);
  // The protocol admits only an outside role (`outsideConnectorCallRequest`), so this names one.
  const role = call.role as OutsideConnectorRole;
  const connectionId = (call as { connection?: { id: ConnectionId } }).connection?.id;
  if (!connectionId) throw new ControlPlaneError(422, `a ${role} call into an outside connector names the connection it is for`);
  // The provider's shared hold (RFC §3): the start is written before the approval is read, so a revoke
  // written first is read and refuses the call, and one written after waits for the start to end.
  const start = await beginOutsideConnectorStart(input.admin, {
    provider: input.provider,
    digest: input.digest,
    connectionId,
    ...(input.delivery ? { delivery: input.delivery } : {}),
    leaseMs: input.leaseMs ?? OUTSIDE_CONNECTOR_START_LEASE_MS,
  });
  // A delivery runs the release its first start was stamped with.
  const digest = start.digest;
  let response: Response;
  let release: OutsideConnectorRelease;
  try {
    ({ release } = await admitOutsideConnectorRelease({ ...input, digest }));
    if (!release.manifest.roles.includes(role)) {
      throw substratError('forbidden', `release ${digest} of outside connector '${input.provider}' does not declare the '${role}' role`, {
        reason: OUTSIDE_CONNECTOR_ROLE_NOT_DECLARED_REASON,
      });
    }
    const request = new Request(`https://${input.provider}.outside-connector.invalid${outsideConnectorCallPath(role)}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [OUTSIDE_CONNECTOR_PROTOCOL_HEADER]: String(release.manifest.protocolMajor),
        [OUTSIDE_CONNECTOR_START_LEASE_HEADER]: start.leaseExpiresAt,
      },
      body: JSON.stringify(call),
    });
    try {
      response = await input.transport(release, request);
    } catch (e) {
      // A refusal the transport itself words (a script not deployed) is the answer; anything else is an entry not reached.
      if (e instanceof ControlPlaneError || e instanceof SubstratError) throw e;
      throw new ControlPlaneError(502, `release ${digest} of outside connector '${input.provider}' could not be reached: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
    }
  } finally {
    // The script has answered, or nothing was sent: the start no longer holds a revoke back. Best-effort,
    // since a row left behind only holds a revoke until its lease runs out.
    await input.admin.endOutsideConnectorStart?.(start.startId).catch(() => undefined);
  }
  const broken = (why: string) => new ControlPlaneError(502, `release ${digest} of outside connector '${input.provider}' answered outside the protocol: ${why}`);
  if (response.status === OUTSIDE_CONNECTOR_START_EXPIRED_STATUS && response.headers.get(OUTSIDE_CONNECTOR_START_REFUSED_HEADER) === 'expired') {
    await discard(response.body);
    throw substratError('unavailable', `release ${digest} of outside connector '${input.provider}' was reached after its start lease ran out, so nothing of it ran; try again`, {
      reason: OUTSIDE_CONNECTOR_START_EXPIRED_REASON,
    });
  }
  if (response.status !== 200) {
    await discard(response.body);
    throw broken(`status ${response.status}`);
  }
  let text: string | null;
  try {
    text = await boundedText(response, OUTSIDE_CONNECTOR_RESPONSE_MAX_BYTES);
  } catch (e) {
    throw broken(`an answer that broke off: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
  }
  if (text === null) throw broken(`an answer over ${OUTSIDE_CONNECTOR_RESPONSE_MAX_BYTES} bytes`);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw broken('an answer that is not JSON');
  }
  const answer = connectorCallResponse.safeParse(json);
  if (!answer.success) throw broken(answer.error.issues.map((i) => `${i.path.join('.') || '(answer)'}: ${i.message}`).join('; '));
  if (answer.data.ok) {
    const result = outsideConnectorResultOf(role).safeParse(answer.data.result);
    if (!result.success) throw broken(`a ${role} result: ${result.error.issues.map((i) => `${i.path.join('.') || '(result)'}: ${i.message}`).join('; ')}`);
    return { ...answer.data, result: result.data };
  }
  return answer.data;
}

/** A live grant of a connection that its release's manifest does not name. */
export type UnnamedGrant = { permission: string; scopeId: string | null };

/** Every live grant `connection` holds, on any scope, that `named` does not list. */
export async function unnamedConnectionGrants(
  admin: Pick<HostAdmin, 'listConnectionGrants'>,
  actor: PlatformActorId,
  tenantId: TenantId,
  connectionId: string,
  named: readonly string[],
): Promise<UnnamedGrant[]> {
  const kept = new Set(named);
  return (await admin.listConnectionGrants(actor, tenantId))
    .filter((g) => g.connectionId === connectionId && g.revokedAt === null && !kept.has(g.permission))
    .map((g) => ({ permission: g.permission, scopeId: g.scopeId }));
}

/**
 * A connection pinned to its release holds the release's grants. Before the pin, every other key it holds is
 * taken back, on every scope it holds one, so a failure leaves it unpinned and the next try does it all again.
 * A tenant-wide key has no scope-level take-back: it is refused, and the account is connected again.
 */
export async function takeBackUnnamedGrants(
  admin: Pick<HostAdmin, 'listConnectionGrants' | 'revokeFromConnection'>,
  actor: PlatformActorId,
  tenantId: TenantId,
  connectionId: string,
  named: readonly string[],
): Promise<void> {
  const extra = await unnamedConnectionGrants(admin, actor, tenantId, connectionId, named);
  if (extra.some((g) => g.scopeId === null)) throw substratError('conflict', 'this connection holds keys its release does not name; connect the account again', { reason: OUTSIDE_CONNECTOR_INCOMPATIBLE_REASON });
  const seen = new Set<string>();
  for (const g of extra) {
    const key = `${g.scopeId}\u0000${g.permission}`;
    if (seen.has(key)) continue;
    seen.add(key);
    await admin.revokeFromConnection(actor, { connectionId, permission: g.permission as never, node: { tenantId, scopeId: g.scopeId as never } });
  }
}
