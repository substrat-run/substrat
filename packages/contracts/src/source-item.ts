import { z } from 'zod';
import { entityRef } from './events.js';
import { permissionKey, scopeId, tenantId } from './ids.js';
import { connectionProvider } from './connections.js';
import { isKernelNamespace } from './object-ref.js';

/**
 * Presigned reads of file-source items whose bytes stay at the source (#4315,
 * `docs/rfc/source-item-presign.md`). An app lands an item of a customer's own storage without its
 * bytes (`fileSourceChange.content: 'at-source'`); a person opens it through a link the customer's
 * server answers directly, valid for one object and a few minutes.
 *
 * This file is the vocabulary and the pure checks, so every side reads one rule:
 *
 * - {@link sourceItemIdRefusal}: the grammar an item id is held to before any provider is asked (§4.5);
 * - {@link resolvedInsideRoot}: the fence, judged on what the connector resolved, never on the id
 *   the caller sent (§4.5);
 * - {@link judgeSourceReadLink}: the link itself, parsed by its scheme (§4.6), so the link and the
 *   resolution cannot name different objects, and no bucket-level operation passes;
 * - {@link sourceReadResponseHeaders}: the type and disposition a link binds, so a third party's
 *   stored page is never served as a page (§4.9).
 *
 * Uploads (§5) sit beside these names in `source-upload.ts`, judged by the same link core
 * ({@link judgeSigV4Link}).
 */

/** How long a link lives unless asked for less (§4.7). */
export const SOURCE_LINK_DEFAULT_TTL_SECONDS = 60;
/** The longest a link may live, against SigV4's seven days (§4.7). Applied to the request and judged on the link. */
export const SOURCE_LINK_MAX_TTL_SECONDS = 300;
/** How far a link's `X-Amz-Date` may sit from the platform's clock (§4.6). */
export const SOURCE_LINK_CLOCK_SKEW_SECONDS = 60;
/** How long a read proof may wait for its redemption (§4.2): one hop, so a minute. */
export const SOURCE_READ_PROOF_TTL_SECONDS = 60;
/** How long a read's audit row is kept after its mint, then deleted (§11 Q5, the owner's answer). */
export const SOURCE_READ_RETENTION_DAYS = 90;
/** The longest item id the grammar admits, encoded as UTF-8 (S3's own key limit). */
export const SOURCE_ITEM_ID_MAX_BYTES = 1024;

/** What a read proof's secret starts with, so a secret scanner can flag a leaked one. */
export const SOURCE_READ_PROOF_PREFIX = 'sbsr_';
/** The prefix, then 32 random bytes as unpadded base64url. */
export const SOURCE_READ_PROOF_SHAPE = /^sbsr_[A-Za-z0-9_-]{43}$/;
/** Could `proof` be one the kernel minted? Says nothing about whether it names a live proof. */
export const isSourceReadProofShape = (proof: unknown): proof is string =>
  typeof proof === 'string' && SOURCE_READ_PROOF_SHAPE.test(proof);

/**
 * The reasons a read is refused for (§4.13), each the `reason` of a problem document and the outcome
 * a settled audit row records. One reason for every part of a proof that does not verify, so a
 * holder of a wrong proof learns nothing about which part was wrong.
 */
export const SOURCE_READ_REASON = {
  /** The open route was loaded by another site (§4.12). Nothing was minted. */
  openCrossSite: 'source_open_cross_site',
  /** The minter is not a person in a browser: a consumer, a schedule, a capability, a peer, an agent (§4.2). */
  linkDelegation: 'source_link_delegation',
  /** The proof is unknown, spent, expired, another scope's, or its minter lost the key since. */
  readRefused: 'source_read_refused',
  /** The binding or the connection is not live. */
  disconnected: 'source_disconnected',
  /** The connector declares no presign, an unknown scheme, or the connection has not passed the header check. */
  presignUnsupported: 'source_presign_unsupported',
  /** Missing, a folder, or outside the bound folder: one answer for the three. */
  itemGone: 'source_item_gone',
  /** The storage did not answer, or the connector answered a link the platform refused. */
  unreachable: 'source_unreachable',
  /** The storage refused the connection's credential. */
  credentialRefused: 'source_credential_refused',
} as const;
export type SourceReadReason = (typeof SOURCE_READ_REASON)[keyof typeof SOURCE_READ_REASON];
export const sourceReadReason = z.enum(Object.values(SOURCE_READ_REASON) as [SourceReadReason, ...SourceReadReason[]]);

/** What a settled read's audit row records: the link was issued, or why not. */
export const sourceReadOutcome = z.union([z.literal('issued'), sourceReadReason]);
export type SourceReadOutcome = z.infer<typeof sourceReadOutcome>;

/** Who a read is for: a person's browser, or the app's own server through a `process` call (§4.11, a later build). */
export const sourceReadAudience = z.enum(['browser', 'process']);
export type SourceReadAudience = z.infer<typeof sourceReadAudience>;

// ─── The item grammar (§4.5) ─────────────────────────────────────────────────────────────────────

const CONTROL = /[\u0000-\u001f\u007f]/;
/** A percent-encoded `/`, `\` or `.`: a self-hosted server may decode it into a separator or a dot segment. */
const ENCODED_SEPARATOR_OR_DOT = /%(2f|5c|2e)/i;

/**
 * Why `itemId` is not an item id the platform asks a provider about, or `null`. Checked in the
 * control plane before any provider call, so a name crafted to escape the bound folder never
 * reaches a server that would normalise it. The answer never echoes the id.
 */
export function sourceItemIdRefusal(itemId: unknown): string | null {
  if (typeof itemId !== 'string') return 'not a string';
  if (itemId.length === 0) return 'empty';
  if (new TextEncoder().encode(itemId).length > SOURCE_ITEM_ID_MAX_BYTES) return `longer than ${SOURCE_ITEM_ID_MAX_BYTES} bytes`;
  if (itemId.normalize('NFC') !== itemId) return 'not NFC';
  if (CONTROL.test(itemId)) return 'a control character';
  if (itemId.includes('\\')) return 'a backslash';
  if (ENCODED_SEPARATOR_OR_DOT.test(itemId)) return 'a percent-encoded separator or dot';
  for (const segment of itemId.split('/')) {
    if (segment.length === 0) return 'an empty segment';
    if (segment === '.' || segment === '..') return 'a dot segment';
  }
  return null;
}

const grammarPath = (allowEmpty: boolean) =>
  z.string().refine((p) => (allowEmpty && p === '') || sourceItemIdRefusal(p) === null, {
    message: 'a path outside the item grammar',
  });

// ─── The root and the resolution (§4.5) ──────────────────────────────────────────────────────────

/**
 * Where a file-source binding is fenced, in a form the platform reads: the binding's options carry it
 * as `fileSourceRoot`, normalised by the connector's `bind` and checked when it is stored. The bucket
 * is held to a DNS label grammar, since a virtual-hosted link puts it in front of the typed host.
 * `prefix` is `''` for the whole bucket, else grammar segments with no leading or trailing `/`.
 * `itemId` is the root's own id, for a provider that addresses items by id.
 */
export const fileSourceRoot = z
  .object({
    bucket: z.string().regex(/^[a-z0-9](?:[a-z0-9.-]{1,61})[a-z0-9]$/, 'a bucket name a host can carry'),
    prefix: grammarPath(true),
    itemId: z.string().min(1).max(1024).optional(),
  })
  .strict();
export type FileSourceRoot = z.infer<typeof fileSourceRoot>;

/** What the connector found when it resolved an item, before it signed (§4.4). */
export const resolvedItem = z
  .object({
    /** The provider's identity for the item after resolution: must be the id asked for. */
    itemId: z.string().min(1).max(2048),
    /** Relative to the bucket, as the provider will serve it. */
    path: z.string().min(1).max(2048),
    /** For an id-addressed provider: the ids up to its root. */
    ancestors: z.array(z.string().min(1).max(1024)).max(64).optional(),
    size: z.number().int().nonnegative().nullable(),
    /** What the provider stores, before the platform's choice overrides it (§4.9). */
    contentType: z.string().max(255).nullable(),
    etag: z.string().max(256).nullable(),
  })
  .strict();
export type ResolvedItem = z.infer<typeof resolvedItem>;

/**
 * Whether `resolved` is the item asked for and lies inside `root` (§4.5): the resolved path under the
 * prefix at a segment boundary and in the grammar, and, for an id-addressed root, the root's id among
 * the ancestors. Anything else is refused as `source_item_gone`, the same answer as a missing item.
 */
export function resolvedInsideRoot(root: FileSourceRoot, resolved: ResolvedItem, askedItemId: string): boolean {
  if (resolved.itemId !== askedItemId) return false;
  if (sourceItemIdRefusal(resolved.path) !== null) return false;
  if (root.prefix !== '' && !resolved.path.startsWith(`${root.prefix}/`)) return false;
  if (root.itemId !== undefined && !(resolved.ancestors ?? []).includes(root.itemId)) return false;
  return true;
}

// ─── The connector's role (§4.4) ─────────────────────────────────────────────────────────────────

const signingField = z.string().max(64).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, 'a field key is an identifier');

/**
 * #4315 (`docs/rfc/source-item-presign.md` §11 Q2, §18): the fields of the scheme's key, for the
 * platform's own signer. The connector names which of its fields hold the access key id, the secret, an
 * optional session token and the region; the three key fields declare `injectAs: { as: 'sigv4' }`, so no
 * hook is ever handed them, and the region is a plain field (an empty one signs for
 * {@link SOURCE_SIGNING_DEFAULT_REGION}, which most S3-compatible servers expect). Today the platform
 * signs uploads with it; it sits on the scheme, not on `upload`, so reads can move to the same signer
 * with no second field.
 */
export const sourcePresignSigning = z
  .object({ accessKeyId: signingField, secretAccessKey: signingField, sessionToken: signingField.optional(), region: signingField })
  .strict();
export type SourcePresignSigning = z.infer<typeof sourcePresignSigning>;

/** The region an empty region field signs for. */
export const SOURCE_SIGNING_DEFAULT_REGION = 'us-east-1';

/**
 * How a connector's links are signed, so the platform knows how to parse one (§4.4, §4.6). In v1 the
 * only scheme is S3's SigV4 query signing; a connector declaring another gets no link until its check
 * exists. `urlStyle` fixes the one host rule the link is judged by. `signing` names the key's fields for
 * the platform's signer ({@link sourcePresignSigning}); an upload needs it.
 */
export const sourcePresignDeclaration = z
  .object({
    scheme: z.literal('s3-sigv4'),
    urlStyle: z.enum(['path', 'virtual-hosted']),
    signing: sourcePresignSigning.optional(),
  })
  .strict();
export type SourcePresignDeclaration = z.infer<typeof sourcePresignDeclaration>;

/** The headers a read link binds, chosen by the platform (§4.9). */
export const sourceReadRespond = z
  .object({
    contentType: z.string().min(1).max(255),
    contentDisposition: z.string().min(1).max(2048),
  })
  .strict();
export type SourceReadRespond = z.infer<typeof sourceReadRespond>;

/** What the platform asks the connector's `presign` role for: one item, GET, a capped life, chosen headers. */
export const sourcePresignRequest = z
  .object({
    itemId: z.string().min(1).max(2048),
    method: z.literal('GET'),
    expiresInSeconds: z.number().int().min(1).max(SOURCE_LINK_MAX_TTL_SECONDS),
    respond: sourceReadRespond,
  })
  .strict();
export type SourcePresignRequest = z.infer<typeof sourcePresignRequest>;

/** Why the connector could not sign: the item is gone, the storage did not answer, it refused the credential, or it cannot presign. */
export const sourcePresignRefusal = z.enum(['gone', 'unreachable', 'credential', 'unsupported']);
export type SourcePresignRefusal = z.infer<typeof sourcePresignRefusal>;

/** What the connector's `presign` role answers. The link is judged by the platform before anyone sees it. */
export const sourcePresignAnswer = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), resolved: resolvedItem, url: z.string().min(1).max(8192), expiresAt: z.string().min(1).max(64) }).strict(),
  z.object({ ok: z.literal(false), refused: sourcePresignRefusal }).strict(),
]);
export type SourcePresignAnswer = z.infer<typeof sourcePresignAnswer>;

/** The platform's reason for a connector's refusal. */
export function sourceReadPresignReason(refused: SourcePresignRefusal): SourceReadReason {
  switch (refused) {
    case 'gone':
      return SOURCE_READ_REASON.itemGone;
    case 'unreachable':
      return SOURCE_READ_REASON.unreachable;
    case 'credential':
      return SOURCE_READ_REASON.credentialRefused;
    case 'unsupported':
      return SOURCE_READ_REASON.presignUnsupported;
  }
}

// ─── The headers a link binds (§4.9) ─────────────────────────────────────────────────────────────

/** Types a browser shows rather than runs: images other than SVG, PDF, audio and video. `text/plain` is not one (no `nosniff`). */
function showsInline(type: string): boolean {
  if (type === 'application/pdf') return true;
  if (type === 'image/svg+xml') return false;
  return /^(image|audio|video)\/[a-z0-9.+-]+$/.test(type);
}

/**
 * The type and disposition a read link binds (§4.9). `attachment` unless the app asked for `inline`
 * and the type is one a browser shows rather than runs. The stored type, normalised, unless it is
 * active (`isActive`, K-54's rule, which the kernel holds) or absent, when it is
 * `application/octet-stream`. The filename gets an ASCII fallback with nothing of the name raw, and
 * the exact name as RFC 5987 `filename*`, as the platform writes it for bytes it serves itself.
 */
export function sourceReadResponseHeaders(input: {
  storedType: string | null;
  filename: string;
  inline: boolean;
  isActive: (type: string) => boolean;
}): { contentType: string; disposition: 'attachment' | 'inline'; contentDisposition: string } {
  const stored = input.storedType?.split(';')[0]?.trim().toLowerCase() ?? '';
  const known = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(stored);
  const contentType = known && !input.isActive(stored) ? stored : 'application/octet-stream';
  const disposition = input.inline && showsInline(contentType) ? 'inline' : 'attachment';
  const fallback = input.filename.replace(/[^\x20-\x7e]|["\\]/g, '_') || 'download';
  const exact = encodeURIComponent(input.filename).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return { contentType, disposition, contentDisposition: `${disposition}; filename="${fallback}"; filename*=UTF-8''${exact}` };
}

// ─── The link itself (§4.6) ──────────────────────────────────────────────────────────────────────

/**
 * The type a read link is answered with, chosen by the platform from the file name before the connector
 * resolves the item (§4.9): only a short list of passive types a browser shows rather than runs, by
 * extension, and `null` (served as `application/octet-stream`, `attachment`) for anything else. The
 * stored type is never trusted, so no active type can be bound into a link.
 */
const PASSIVE_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
};
export function sourceReadTypeOfName(filename: string): string | null {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0) return null;
  return PASSIVE_TYPE_BY_EXTENSION[filename.slice(dot + 1).toLowerCase()] ?? null;
}

/** The headers the platform binds into a read link for `itemId` (§4.9): the type by name, the file name its last segment. */
export function sourceReadRespondFor(itemId: string, inline: boolean, isActive: (type: string) => boolean): SourceReadRespond {
  const filename = itemId.slice(itemId.lastIndexOf('/') + 1);
  const { contentType, contentDisposition } = sourceReadResponseHeaders({ storedType: sourceReadTypeOfName(filename), filename, inline, isActive });
  return { contentType, contentDisposition };
}

/**
 * #4315 §4.9: what a connector's `presign-sample` role answers: one file under the binding's root for
 * the platform's header check, or `null` when the folder holds none yet. The platform signs it with the
 * check's own values, so the item is never shown to anyone.
 */
export const sourcePresignSampleAnswer = z.object({ itemId: z.string().min(1).max(2048).nullable() }).strict();
export type SourcePresignSampleAnswer = z.infer<typeof sourcePresignSampleAnswer>;

// ─── Work on the app's server: `process` (§4.11) ──────────────────────────────────────────────────

/** A task a connector's `process` role understands, such as `extract-text` or `thumbnail`: a name, never a path or a URL. */
export const sourceProcessTask = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/, { message: 'a task is a lowercase name of letters, digits and dashes' });
export type SourceProcessTask = z.infer<typeof sourceProcessTask>;

/** How many rows one `process` call may land through the binding's operation. */
export const SOURCE_PROCESS_MAX_LANDINGS = 16;

/**
 * The tasks a connector's `process` role answers (§4.11), declared so the platform asks it no other.
 * Present only when the code supplies the hook.
 */
export const sourceProcessDeclaration = z
  .object({
    tasks: z
      .array(sourceProcessTask)
      .min(1)
      .max(16)
      .refine((ts) => new Set(ts).size === ts.length, { message: 'process tasks must be unique' }),
  })
  .strict();
export type SourceProcessDeclaration = z.infer<typeof sourceProcessDeclaration>;

/** What the platform asks the connector's `process` role for: one item of the scope's binding, and one declared task. */
export const sourceProcessRequest = z.object({ itemId: z.string().min(1).max(2048), task: sourceProcessTask }).strict();
export type SourceProcessRequest = z.infer<typeof sourceProcessRequest>;

/**
 * What the connector's `process` role answers: the item it read, and the inputs the platform lands
 * through the binding's operation, as the connection, once it has judged `resolved` inside the root.
 * The connector lands nothing itself, so an item outside the folder lands nothing at all.
 */
export const sourceProcessAnswer = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), resolved: resolvedItem, land: z.array(z.unknown()).max(SOURCE_PROCESS_MAX_LANDINGS) }).strict(),
  z.object({ ok: z.literal(false), refused: sourcePresignRefusal }).strict(),
]);
export type SourceProcessAnswer = z.infer<typeof sourceProcessAnswer>;

/**
 * The host a read link names (§4.6): the typed host for a path-style link, `<bucket>.<typed host>` for a
 * virtual-hosted one. The link judge holds every link to it, and the header check is recorded against
 * it, so a pass is never lent to a server the check did not reach.
 */
export function sourceReadLinkHost(typedHost: string, urlStyle: SourcePresignDeclaration['urlStyle'], bucket: string): string {
  const typed = typedHost.toLowerCase();
  return urlStyle === 'path' ? typed : `${bucket.toLowerCase()}.${typed}`;
}

/**
 * The prefix of the header check's records in a connection's connector state, outside `vc:state:`, so no
 * connector is handed or writes one. One record per link host ({@link sourceHeaderCheckKey}): two bindings
 * of one connection to different buckets in virtual-hosted style reach two servers, each checked apart.
 */
export const SOURCE_HEADER_CHECK_KEY = 'vc:source-headers';
/** Where the header check's result for one link host is kept. */
export const sourceHeaderCheckKey = (linkHost: string): string => `${SOURCE_HEADER_CHECK_KEY}:${linkHost.toLowerCase()}`;
/** A passed check holds this long; after it the next read checks again (§4.9). */
export const SOURCE_HEADER_CHECK_MAX_AGE_DAYS = 7;
/** A check that did not pass is not tried again by a read sooner than this, so a read cannot make the platform call a server on every click. */
export const SOURCE_HEADER_CHECK_RETRY_MINUTES = 60;
/** The longest the check waits for the customer's server, in milliseconds. */
export const SOURCE_HEADER_CHECK_TIMEOUT_MS = 10_000;

/**
 * What the check came to. Only `verified` admits a browser link:
 * - `ignored`: the server answered but not with the values the link bound, so it would serve a stored type;
 * - `redirected`: it answered a redirect, which the check does not follow (D-98: a redirect is a new request);
 * - `unreachable`: no answer, an error status, or a host the rule refuses at the fetch;
 * - `no-file`: the folder holds no file to check against;
 * - `refused`: the connector could not sign one, or signed a link or an item the platform refused.
 */
export const sourceHeaderCheckOutcome = z.enum(['verified', 'ignored', 'redirected', 'unreachable', 'no-file', 'refused']);
export type SourceHeaderCheckOutcome = z.infer<typeof sourceHeaderCheckOutcome>;

/** The stored result: the link host it was checked against ({@link sourceReadLinkHost}), when, and the outcome. No item, link or header value. */
export const sourceHeaderCheck = z
  .object({
    host: z.string().min(1).max(253),
    checkedAt: z.string().min(1).max(64),
    outcome: sourceHeaderCheckOutcome,
  })
  .strict();
export type SourceHeaderCheck = z.infer<typeof sourceHeaderCheck>;

/**
 * The values the check binds into its link: a type and a file name no stored object carries, both made
 * of the check's nonce, so a server or a proxy cannot recognise the check and honour only its values.
 * One sample shows that the server honours the overrides in general, which is all §4.9 claims.
 */
export function sourceHeaderCheckRespond(nonce: string): SourceReadRespond {
  return {
    contentType: `application/x-${nonce}`,
    contentDisposition: `attachment; filename="${nonce}.bin"`,
  };
}

/** Whether the server's answer carried exactly the bound values: the type's media type, and the disposition as bound. */
export function sourceHeaderCheckHonoured(
  answered: { contentType: string | null; contentDisposition: string | null },
  respond: SourceReadRespond,
): boolean {
  const media = (v: string | null) => (v ?? '').split(';')[0]!.trim().toLowerCase();
  return media(answered.contentType) === respond.contentType && (answered.contentDisposition ?? '').trim() === respond.contentDisposition;
}

/**
 * Whether a stored check admits a browser link now: it passed, against the host the link will name
 * ({@link sourceReadLinkHost}: an address, bucket or URL style change makes it stale), within
 * {@link SOURCE_HEADER_CHECK_MAX_AGE_DAYS}.
 */
export function sourceHeadersVerified(stored: unknown, linkHost: string, now: number): boolean {
  const check = sourceHeaderCheck.safeParse(stored);
  if (!check.success || check.data.outcome !== 'verified' || check.data.host !== linkHost) return false;
  const at = Date.parse(check.data.checkedAt);
  return Number.isFinite(at) && at <= now && now - at < SOURCE_HEADER_CHECK_MAX_AGE_DAYS * 86_400_000;
}

/**
 * Whether a read may run the check again now: never checked, checked against another host, or a pass
 * that aged out, at once; a check that did not pass, only after {@link SOURCE_HEADER_CHECK_RETRY_MINUTES}.
 */
export function sourceHeaderCheckDue(stored: unknown, linkHost: string, now: number): boolean {
  const check = sourceHeaderCheck.safeParse(stored);
  if (!check.success || check.data.host !== linkHost) return true;
  const at = Date.parse(check.data.checkedAt);
  if (!Number.isFinite(at)) return true;
  if (check.data.outcome === 'verified') return !sourceHeadersVerified(stored, linkHost, now);
  return now - at >= SOURCE_HEADER_CHECK_RETRY_MINUTES * 60_000;
}

/** What a read link must say, from the platform's own record and choices. */
export interface SourceReadLinkExpectation {
  /** The connection's typed host, lower case (D-98). */
  typedHost: string;
  urlStyle: SourcePresignDeclaration['urlStyle'];
  /** From the binding's stored root, never the request. */
  bucket: string;
  /** The resolved path, relative to the bucket. */
  key: string;
  respond: SourceReadRespond;
  /** The platform's clock, in milliseconds. */
  now: number;
  /** What the platform asked for, already within the cap. */
  expiresInSeconds: number;
  /** The connector's `expiresAt`, which must agree with the link. */
  answeredExpiresAt?: string;
}

/** The SigV4 query parameters a presigned link carries; `X-Amz-Security-Token` alone is optional. */
const SIGV4_REQUIRED = ['X-Amz-Algorithm', 'X-Amz-Credential', 'X-Amz-Date', 'X-Amz-Expires', 'X-Amz-SignedHeaders', 'X-Amz-Signature'] as const;
const SIGV4_OPTIONAL = ['X-Amz-Security-Token'] as const;
/**
 * Build note (PR #5162's approval): the JS v3 SDK adds `x-id=<Command>` to a presigned link. It is
 * admitted only with the read's own value; every other SDK extra (`x-amz-sdk-checksum-algorithm`,
 * `x-amz-checksum-*`) is refused, so a connector turns flexible checksums off for presigning.
 */
const READ_X_ID = 'GetObject';

/** A judged link: admitted with its end, or refused with which check, never anything of the link. */
export type SourceLinkJudgement = { ok: true; expiresAt: string } | { ok: false; why: string };
type Judged = SourceLinkJudgement;
const no = (why: string): Judged => ({ ok: false, why });

/** One decoding of a URI component, or null when it is malformed. */
function decodeOnce(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

const NEEDS_SECOND_DECODING = /%[0-9a-f]{2}/i;

/** `YYYYMMDDTHHMMSSZ` → milliseconds, or null. */
function amzDate(value: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);
  if (!m) return null;
  const at = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!);
  return Number.isNaN(at) ? null : at;
}

/**
 * Judge a presigned read link before anyone sees it (§4.6). It is admitted only when every one of
 * these holds; otherwise it is dropped as `source_unreachable`, a connector fault:
 *
 * - `https`, no port but 443, no userinfo, no fragment;
 * - the host is the typed host (path style), or exactly `<bucket>.<typed host>` (virtual-hosted);
 * - the path, read from the raw text (a URL parser would resolve dot segments first) and decoded
 *   once, is exactly `/<bucket>/<key>` or `/<key>`, segment for segment, with nothing left that a
 *   second decoding would change;
 * - the query holds the SigV4 parameters, each once, plus exactly the two `response-*` overrides with
 *   the chosen values, and `x-id` only as `GetObject`. Anything else, `list-type`, `acl`, `policy`,
 *   `cors`, `lifecycle`, `tagging`, `versionId`, `uploads` and `delete` among them, refuses it;
 * - `X-Amz-SignedHeaders` is exactly `host`, the credential's scope is S3's, and the algorithm SigV4's;
 * - `X-Amz-Date` is within {@link SOURCE_LINK_CLOCK_SKEW_SECONDS} of now, `X-Amz-Expires` is no more
 *   than was asked nor than the cap, and the answer's `expiresAt`, when given, agrees.
 *
 * `why` names the check, never the link, the host or the key, since it may reach a log.
 */
export function judgeSourceReadLink(url: string, expect: SourceReadLinkExpectation): Judged {
  return judgeSigV4Link(url, expect, {
    kind: 'a read link',
    extras: { 'response-content-type': expect.respond.contentType, 'response-content-disposition': expect.respond.contentDisposition },
    xId: READ_X_ID,
    signedHeaders: 'host',
  });
}

/** Where a presigned link must point and how long it may live: the part every kind of link shares. */
export type SigV4LinkTarget = Omit<SourceReadLinkExpectation, 'respond'>;

/**
 * What one kind of link carries beyond the SigV4 parameters (§4.6): each extra query parameter with the
 * one value the platform chose, the only `x-id` the SDK may add, and the exact `X-Amz-SignedHeaders`.
 */
export interface SigV4LinkRules {
  /** Named in a refusal, never anything of the link. */
  kind: string;
  extras: Readonly<Record<string, string>>;
  xId: string;
  /** SigV4's own spelling: lower case, sorted, `;`-joined. */
  signedHeaders: string;
}

/**
 * The one SigV4 link check every kind of link is judged by (§4.6): read links
 * ({@link judgeSourceReadLink}), single `PUT`s and parts (`judgeSourceUploadLink`). See
 * {@link judgeSourceReadLink} for the rules; only `rules` differ between kinds.
 */
export function judgeSigV4Link(url: string, expect: SigV4LinkTarget, rules: SigV4LinkRules): Judged {
  const m = /^https:\/\/([^/?#]*)(\/[^?#]*)?(?:\?([^#]*))?$/.exec(url);
  if (!m) return no('not an https link without a fragment');
  const authority = m[1]!;
  if (authority.includes('@')) return no('userinfo');
  const hostPort = /^([^:]+)(?::(\d+))?$/.exec(authority);
  if (!hostPort) return no('an unreadable host');
  if (hostPort[2] !== undefined && hostPort[2] !== '443') return no('a port other than 443');
  const host = hostPort[1]!.toLowerCase();
  const wantHost = sourceReadLinkHost(expect.typedHost, expect.urlStyle, expect.bucket);
  if (host !== wantHost) return no('another host than the connection\'s');

  const rawPath = m[2] ?? '';
  const segments = rawPath.slice(1).split('/');
  const want = [...(expect.urlStyle === 'path' ? [expect.bucket] : []), ...expect.key.split('/')];
  if (segments.length !== want.length) return no('a path other than the item\'s');
  for (let i = 0; i < want.length; i += 1) {
    const decoded = decodeOnce(segments[i]!);
    if (decoded === null) return no('a malformed path encoding');
    if (NEEDS_SECOND_DECODING.test(decoded) && decoded !== want[i]) return no('a path that needs a second decoding');
    if (decoded !== want[i]) return no('a path other than the item\'s');
  }

  const params = new Map<string, string>();
  for (const pair of (m[3] ?? '').split('&')) {
    if (pair === '') continue;
    const eq = pair.indexOf('=');
    const name = decodeOnce(eq === -1 ? pair : pair.slice(0, eq));
    const value = decodeOnce(eq === -1 ? '' : pair.slice(eq + 1));
    if (name === null || value === null) return no('a malformed query encoding');
    if (params.has(name)) return no('a query parameter named twice');
    params.set(name, value);
  }
  const allowed = new Set<string>([...SIGV4_REQUIRED, ...SIGV4_OPTIONAL, ...Object.keys(rules.extras), 'x-id']);
  for (const name of params.keys()) if (!allowed.has(name)) return no(`a query parameter ${rules.kind} does not carry`);
  for (const name of SIGV4_REQUIRED) if (!params.has(name)) return no('a SigV4 parameter missing');
  if (params.has('x-id') && params.get('x-id') !== rules.xId) return no(`an x-id other than ${rules.kind}'s`);
  for (const [name, value] of Object.entries(rules.extras)) {
    if (params.get(name) !== value) return no(`a ${name} other than the platform's`);
  }
  if (params.get('X-Amz-Algorithm') !== 'AWS4-HMAC-SHA256') return no('an algorithm other than SigV4\'s');
  if (params.get('X-Amz-SignedHeaders') !== rules.signedHeaders) return no(`signed headers other than ${rules.kind}'s`);
  if (!/^[0-9a-f]{64}$/.test(params.get('X-Amz-Signature')!)) return no('a malformed signature');

  const date = amzDate(params.get('X-Amz-Date')!);
  if (date === null) return no('a malformed X-Amz-Date');
  const credential = params.get('X-Amz-Credential')!.split('/');
  if (credential.length !== 5 || credential[1] !== params.get('X-Amz-Date')!.slice(0, 8) || credential[3] !== 's3' || credential[4] !== 'aws4_request') {
    return no('a credential scope other than S3\'s on the link\'s day');
  }
  if (Math.abs(date - expect.now) > SOURCE_LINK_CLOCK_SKEW_SECONDS * 1000) return no('a date out of skew');
  const expiresRaw = params.get('X-Amz-Expires')!;
  if (!/^[1-9][0-9]{0,6}$/.test(expiresRaw)) return no('a malformed X-Amz-Expires');
  const expires = Number(expiresRaw);
  if (expires > expect.expiresInSeconds || expires > SOURCE_LINK_MAX_TTL_SECONDS) return no('a life past what was asked');
  const expiresAt = new Date(date + expires * 1000).toISOString();
  if (expect.answeredExpiresAt !== undefined && Date.parse(expect.answeredExpiresAt) !== Date.parse(expiresAt)) {
    return no('an expiresAt that disagrees with the link');
  }
  return { ok: true, expiresAt };
}

/**
 * A namespaced provider, `<namespace>.<name>` (the rule `verticalConnectorProvider` holds), read from
 * the leaf schema so that the manifest and the call contract can import this file without a cycle.
 */
const sourceProvider = connectionProvider.refine((p) => p.includes('.'), 'a namespaced provider is <namespace>.<name>');
/** An app's entity type, as a manifest declares one (`declaredEntityType`): never the kernel's namespace. */
const sourceEntityType = z.string().min(1).refine((t) => !isKernelNamespace(t), { message: "an entity type in the kernel's namespace is not an app's" });

// ─── The app's declaration (§4.2) ────────────────────────────────────────────────────────────────

/**
 * Which key reads a connector's items, and on which of the app's entities (§4.2). A module manifest
 * carries these as `sourceReads`, rendered into `PERMISSIONS.md`, so a new or widened source read is
 * in the reviewed permission diff. `ctx.sourceItems.mintRead` refuses a provider with no entry.
 */
export const sourceReadDeclaration = z
  .object({
    provider: sourceProvider,
    permission: permissionKey,
    entityType: sourceEntityType,
  })
  .strict();
export type SourceReadDeclaration = z.infer<typeof sourceReadDeclaration>;

/**
 * Why a set of source-read declarations does not hold together, one line each: a provider declared
 * twice (which key would read its items?), and a key no registered module declares, which no one
 * could be granted.
 */
export function sourceReadDeclarationOffences(
  reads: readonly { provider: string; permission: string; entityType: string }[],
  modules: readonly { manifest: { id?: string; permissions?: readonly { key: string }[] } }[],
): string[] {
  const offences: string[] = [];
  const declared = new Set(modules.flatMap((m) => (m.manifest.permissions ?? []).map((p) => p.key)));
  const seen = new Set<string>();
  for (const r of reads) {
    if (seen.has(r.provider)) offences.push(`source reads: '${r.provider}' is declared more than once`);
    seen.add(r.provider);
    if (!declared.has(r.permission)) offences.push(`source reads: '${r.provider}' is read with '${r.permission}', which no registered module declares`);
  }
  return offences;
}

// ─── The wires (§4.3) ────────────────────────────────────────────────────────────────────────────

/** A proof's secret on the wire: its shape, and nothing about whether it is live. */
export const sourceReadProofSecret = z.string().regex(SOURCE_READ_PROOF_SHAPE, { message: 'not a source read proof' });

/**
 * What `ctx.sourceItems.mintRead` returns. `proof` is the secret; the scope keeps only its SHA-256.
 * The rest is what host code hands `presignSourceItem` beside it, and is checked against the proof's
 * row at redemption, so changing any of it refuses the proof.
 */
export interface SourceReadProof {
  readonly proof: string;
  readonly provider: string;
  readonly connectionId: string;
  readonly itemId: string;
  readonly entity: z.infer<typeof entityRef>;
  /** Who the proof is for: a person's browser (`presignSourceItem`), or the app's server (`processSourceItem`). */
  readonly audience: SourceReadAudience;
  readonly expiresAt: string;
}

/** The relay path an app's host code asks for a read link on (§4.3), through the proven-caller exit. */
export const SOURCE_ITEM_PRESIGN_PATH = '/internal/connections/presign';

/** What `presignSourceItem` sends the platform. No credential: the exit proves the caller. */
export const sourceItemPresignRequest = z
  .object({
    tenantId,
    scopeId,
    proof: sourceReadProofSecret,
    connectionId: z.string().min(1).max(64),
    itemId: z.string().min(1).max(2048),
  })
  .strict();
export type SourceItemPresignRequest = z.infer<typeof sourceItemPresignRequest>;

/** What the platform answers an issued link. A refusal is a problem document whose `reason` is a {@link SourceReadReason}. */
export const sourceItemPresignResult = z.object({ url: z.string().min(1).max(8192), expiresAt: z.string().min(1) }).strict();
export type SourceItemPresignResult = z.infer<typeof sourceItemPresignResult>;

/** The relay path an app's host code asks for a `process` call on (§4.11), through the proven-caller exit. */
export const SOURCE_ITEM_PROCESS_PATH = '/internal/connections/process';

/** What `processSourceItem` sends the platform: the proof (minted with `audience: 'process'`), the item and the task. */
export const sourceItemProcessRequest = z
  .object({
    tenantId,
    scopeId,
    proof: sourceReadProofSecret,
    connectionId: z.string().min(1).max(64),
    itemId: z.string().min(1).max(2048),
    task: sourceProcessTask,
  })
  .strict();
export type SourceItemProcessRequest = z.infer<typeof sourceItemProcessRequest>;

/** What the platform answers a `process` call: how many rows it landed. A refusal is a problem document whose `reason` is a {@link SourceReadReason}. */
export const sourceItemProcessResult = z.object({ landed: z.number().int().nonnegative() }).strict();
export type SourceItemProcessResult = z.infer<typeof sourceItemProcessResult>;

/** Read links one install (tenant, app) may be issued in an hour (§4.14). */
export const SOURCE_READ_LINKS_PER_INSTALL_PER_HOUR = 6000;
/** `process` calls one install (tenant, app) may make in an hour (§4.14). */
export const SOURCE_PROCESS_CALLS_PER_INSTALL_PER_HOUR = 3000;
/**
 * One person's share of an install's hour (§4.14), across every scope of the install: a tenth of
 * the install's line, so reaching it takes many people. The scope's own hourly count holds a person
 * in one scope; this one, counted by the platform at redemption, holds a person who reads in many.
 */
export const SOURCE_READ_LINKS_PER_INSTALL_PERSON_PER_HOUR = 600;
/** One person's share of an install's hour of `process` calls, across its scopes (§4.14). */
export const SOURCE_PROCESS_CALLS_PER_INSTALL_PERSON_PER_HOUR = 300;

/** The deployment route the platform redeems a read proof on, in the scope that minted it. */
export const SOURCE_READ_REDEEM_PATH = '/internal/source-read/redeem';
/** The deployment route the platform settles a redeemed read's audit row on. */
export const SOURCE_READ_SETTLE_PATH = '/internal/source-read/settle';

/**
 * What the platform sends the deployment to redeem a proof: everything the row binds, checked against
 * it, and the tenant the proven caller acts for. The scope must serve that tenant, and the minter's
 * key is checked again under it.
 */
export const sourceReadRedeemBody = z
  .object({
    tenantId,
    scopeId,
    proof: sourceReadProofSecret,
    provider: sourceProvider,
    connectionId: z.string().min(1).max(64),
    itemId: z.string().min(1).max(2048),
  })
  .strict();
export type SourceReadRedeemBody = z.infer<typeof sourceReadRedeemBody>;

/** What a redeemed proof tells the platform: the row to settle, who minted it, for which entity, and how it may be shown. */
export const sourceReadRedeemed = z
  .object({
    readId: z.string().min(1).max(64),
    mintedBy: z.string().min(1).max(128),
    entity: entityRef,
    audience: sourceReadAudience,
    inline: z.boolean(),
  })
  .strict();
export type SourceReadRedeemed = z.infer<typeof sourceReadRedeemed>;

/** What the platform sends to settle a redeemed read's row: its outcome, and for an issued link its end and the resolved size. */
export const sourceReadSettleBody = z
  .object({
    scopeId,
    readId: z.string().min(1).max(64),
    outcome: sourceReadOutcome,
    linkExpiresAt: z.string().min(1).max(64).optional(),
    size: z.number().int().nonnegative().nullable().optional(),
  })
  .strict();
export type SourceReadSettleBody = z.infer<typeof sourceReadSettleBody>;
