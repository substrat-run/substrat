import { z } from 'zod';
import { sourceBindOptions } from './source-bind-options.js';
import { entityRef } from './events.js';
import { instant, permissionKey, scopeId, tenantId } from './ids.js';
import { connectionProvider } from './connections.js';
import { isKernelNamespace } from './object-ref.js';
import { uploadLinkContentType } from './attachments.js';
import {
  SOURCE_ITEM_ID_MAX_BYTES,
  SOURCE_READ_REASON,
  SOURCE_LINK_MAX_TTL_SECONDS,
  judgeSigV4Link,
  resolvedItem,
  sourceItemIdRefusal,
  type FileSourceRoot,
  type SigV4LinkTarget,
  type SourceLinkJudgement,
} from './source-item.js';

/**
 * Presigned uploads of one file straight to the customer's own storage (#4315,
 * `docs/rfc/source-item-presign.md` §5). The vocabulary and the pure rules, beside the read half in
 * `source-item.ts`, so the kernel, the hosts and the control plane read one rule:
 *
 * - {@link providerUploadLimits}: what a connector declares its provider enforces, refused at push when
 *   it contradicts itself (§5.2);
 * - {@link planSourceUpload}: one `PUT` up to 16 MiB, else equal 16 MiB parts raised only as far as the
 *   provider's part count needs (§5.2, the owner's 16 MiB); on a server without conditional writes,
 *   always parts (§5.4);
 * - {@link sourceUploadNameRefusal} and {@link sourceUploadKey}: the key is built by the platform from
 *   grammar segments, never taken from the app (§5.3); {@link renamedSourceUploadName} is the `rename`
 *   rule's name, picked by the platform, never by the provider (§5.4);
 * - {@link judgeSourceUploadLink} and {@link sourceUploadLinkHeaders}: a single `PUT` or a part link,
 *   judged by the same SigV4 core as a read (§4.6, §5.6);
 * - {@link sourceBindingModeOf}: a binding is `read` unless its tenant chose `read-write` for that very
 *   binding (§5.3, §11 Q4).
 *
 * Everything here sits behind the platform's switch: nothing in an environment calls an upload yet.
 */

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

/** The largest file a single `PUT` carries, and the size of every part but the last (§5.2, the owner's choice). */
export const SOURCE_UPLOAD_PART_BYTES = 16 * MiB;
/** The platform's ceiling on one file in v1 (§5.2). A declaration's `maxBytes` sits under it. */
export const SOURCE_UPLOAD_MAX_BYTES = 50 * GiB;
/** How long an upload proof may wait for its redemption: one hop, as a read proof (§5.3). */
export const SOURCE_UPLOAD_PROOF_TTL_SECONDS = 60;
/** A session with no call for this long has expired (§5.5). */
export const SOURCE_UPLOAD_IDLE_SECONDS = 24 * 60 * 60;
/** A session expires this long after its start, however active (§5.5). */
export const SOURCE_UPLOAD_MAX_LIFE_SECONDS = 7 * 24 * 60 * 60;
/** How long an upload's audit row is kept after its start, then deleted (§11 Q5). */
export const SOURCE_UPLOAD_RETENTION_DAYS = 90;
/** Part links one call presigns (§5.1). */
export const SOURCE_UPLOAD_PARTS_PER_CALL = 100;
/**
 * What one session's later steps may ask, counted as proofs minted for it (§4.14), reserved in the
 * transaction that writes each proof so proofs minted in parallel cannot pass it. A `parts` call may ask
 * for a single part, so the ceiling is on calls: twice the plan's parts, and two more for a resume. A call
 * asks for at most the plan's parts, which the relay holds.
 */
export const sourceUploadPartsCallCeiling = (planParts: number): number => 2 * planParts + 2;
/** Resume reads (`status`) one session may be given proofs for (§4.14). */
export const SOURCE_UPLOAD_STATUS_CALLS_PER_SESSION = 20;
/** Completions one session may be given proofs for (§4.14): a failed one leaves the session open. Aborting is never limited. */
export const SOURCE_UPLOAD_COMPLETE_ATTEMPTS_PER_SESSION = 5;
/** Open sessions one person may hold in a scope (§4.14). */
export const SOURCE_UPLOADS_OPEN_PER_PERSON = 5;
/** Declared bytes of one person's open sessions in a scope (§4.14). */
export const SOURCE_UPLOAD_OPEN_BYTES_PER_PERSON = 100 * GiB;
/** Uploads one install (tenant, app) may start in an hour (§4.14, counted by the control plane). */
export const SOURCE_UPLOAD_STARTS_PER_INSTALL_PER_HOUR = 5000;
/**
 * One person's share of an install's hour of upload starts, across every scope of the install: a
 * fifth of the install's line, so reaching the line takes several people.
 */
export const SOURCE_UPLOAD_STARTS_PER_INSTALL_PERSON_PER_HOUR = 1000;
/** The longest file name the grammar admits, as UTF-8. */
export const SOURCE_UPLOAD_NAME_MAX_BYTES = 255;

/** What an upload proof's secret starts with, so a secret scanner can flag a leaked one. */
export const SOURCE_UPLOAD_PROOF_PREFIX = 'sbsu_';
/** The prefix, then 32 random bytes as unpadded base64url. */
export const SOURCE_UPLOAD_PROOF_SHAPE = /^sbsu_[A-Za-z0-9_-]{43}$/;
export const isSourceUploadProofShape = (proof: unknown): proof is string => typeof proof === 'string' && SOURCE_UPLOAD_PROOF_SHAPE.test(proof);

/**
 * The reasons an upload is refused for (§5.11), each the `reason` of a problem document and, where it
 * ends a session, the outcome its audit row records. The read reasons for the shared checks
 * (`source_disconnected`, `source_unreachable`, …) are {@link SOURCE_READ_REASON}'s.
 */
export const SOURCE_UPLOAD_REASON = {
  /** The binding is `read`, or no module declares which key uploads to the provider. */
  writeRefused: 'source_write_refused',
  /** The proof does not verify, or the caller is not the session's minter (an abort excepted). */
  uploadRefused: 'source_upload_refused',
  /** The session ended, or passed its idle or total life. */
  uploadExpired: 'source_upload_expired',
  /** The directory or the name is outside the grammar. */
  nameRefused: 'source_name_refused',
  /** Over the declaration, the platform's 50 GiB, or the provider's limits. */
  tooLarge: 'source_upload_too_large',
  /** The type is not admitted by the declaration, or is active and not named exactly. */
  typeRefused: 'source_type_refused',
  /** The name is taken (`fail`), at the start or at completion. */
  itemExists: 'source_item_exists',
  /** At completion the parts do not match the plan, or the total the declared size. The session stays open. */
  uploadIncomplete: 'source_upload_incomplete',
  /**
   * At completion the folder the app names is not the one the upload was started for, or the folder the
   * binding names now no longer holds its key. Refused before the provider is asked; the session stays open.
   */
  folderChanged: 'source_upload_folder_changed',
} as const;
export type SourceUploadReason = (typeof SOURCE_UPLOAD_REASON)[keyof typeof SOURCE_UPLOAD_REASON];
const UPLOAD_REASONS = Object.values(SOURCE_UPLOAD_REASON) as SourceUploadReason[];
const SHARED_REASONS = [
  SOURCE_READ_REASON.disconnected,
  SOURCE_READ_REASON.presignUnsupported,
  SOURCE_READ_REASON.itemGone,
  SOURCE_READ_REASON.unreachable,
  SOURCE_READ_REASON.credentialRefused,
] as const;
export type SourceUploadRefusal = SourceUploadReason | (typeof SHARED_REASONS)[number];
export const sourceUploadReason = z.enum([...UPLOAD_REASONS, ...SHARED_REASONS] as unknown as [SourceUploadRefusal, ...SourceUploadRefusal[]]);

/**
 * How a session ended (§5.10): `completed`, `aborted` (by the person, or on revoke, unbind or the
 * switch to `read`), `expired`, `landed-by-sync` (a single `PUT` whose browser never completed), or the
 * reason it was refused.
 */
export const sourceUploadOutcome = z.union([z.enum(['completed', 'aborted', 'expired', 'landed-by-sync']), sourceUploadReason]);
export type SourceUploadOutcome = z.infer<typeof sourceUploadOutcome>;

/** The calls of one upload, each behind its own proof (§5.1, §5.3). `start` is minted with the session. */
export const sourceUploadStep = z.enum(['start', 'parts', 'status', 'complete', 'abort']);
export type SourceUploadStep = z.infer<typeof sourceUploadStep>;
/** The steps `ctx.sourceItems.continueUpload` mints. */
export const sourceUploadContinueStep = z.enum(['parts', 'status', 'complete', 'abort']);
export type SourceUploadContinueStep = z.infer<typeof sourceUploadContinueStep>;

/** What happens when the name is taken (§5.4). No `replace` in v1. */
export const sourceUploadConflict = z.enum(['fail', 'rename']);
export type SourceUploadConflict = z.infer<typeof sourceUploadConflict>;

// ─── The binding's mode (§5.3, §11 Q4) ───────────────────────────────────────────────────────────

/** Whether a connected folder only reads, or may also be uploaded to. `read` unless the tenant chose otherwise. */
export const sourceBindingMode = z.enum(['read', 'read-write']);
export type SourceBindingMode = z.infer<typeof sourceBindingMode>;
export const SOURCE_BINDING_MODE_DEFAULT: SourceBindingMode = 'read';

/**
 * The connector-state key the tenant's choice is kept under, beside the binding and never inside it:
 * the binding travels on every connector call, whose wire an older app parses strictly, so a field
 * there would refuse every sweep of a connection whose tenant chose `read-write`. Outside both
 * `vc:binding:` and `vc:state:`, so neither the binding listing nor the connector's state carries it.
 */
export const SOURCE_BINDING_MODE_PREFIX = 'vc:mode:';
export function sourceBindingModeKey(scopeId: string): string {
  return `${SOURCE_BINDING_MODE_PREFIX}${scopeId}`;
}

/**
 * The stored choice: the mode, when it was chosen, and the `boundAt` of the binding it was chosen for.
 * A binding made again (unbound and bound, or re-bound to another folder) has another `boundAt`, so a
 * choice made for the old one reads as `read` for the new one, and is never carried over silently.
 */
/**
 * #4315: a connection's credential generation, kept at {@link SOURCE_CREDENTIAL_GENERATION_KEY}. Every rotation a
 * person or an app makes (one that names who rotated it) raises it before the new credential is written; a token
 * refresh never does. Absent until the first such rotation after it was introduced.
 */
export const SOURCE_CREDENTIAL_GENERATION_KEY = 'vc:credential-generation';
export const storedCredentialGeneration = z.object({ generation: z.number().int().positive(), rotatedAt: instant }).strict();
export type StoredCredentialGeneration = z.infer<typeof storedCredentialGeneration>;

/** The generation a stored value names, or `null` while none is kept (or it cannot be read). */
export function credentialGenerationOf(stored: unknown): number | null {
  const parsed = storedCredentialGeneration.safeParse(stored);
  return parsed.success ? parsed.data.generation : null;
}

/**
 * A folder's chosen mode, for one binding (`boundAt`) and one credential (`generation`, #4315). A choice made
 * with no generation counts only while the connection keeps none, so a choice made before generations existed
 * keeps working until the next rotation.
 */
export const storedSourceBindingMode = z
  .object({ mode: sourceBindingMode, boundAt: instant, setAt: instant, generation: z.number().int().positive().optional() })
  .strict();
export type StoredSourceBindingMode = z.infer<typeof storedSourceBindingMode>;

/**
 * The binding's mode: `read-write` only when the stored choice says so for this very binding and this very
 * credential. `generation` is the connection's stored generation ({@link SOURCE_CREDENTIAL_GENERATION_KEY});
 * once a rotation has raised it, a choice made for an earlier credential reads `read`. Anything unreadable is `read`.
 */
export function sourceBindingModeOf(binding: { boundAt: string }, stored: unknown, generation?: unknown): SourceBindingMode {
  const parsed = storedSourceBindingMode.safeParse(stored);
  if (!parsed.success || parsed.data.boundAt !== binding.boundAt) return SOURCE_BINDING_MODE_DEFAULT;
  if ((parsed.data.generation ?? null) !== credentialGenerationOf(generation)) return SOURCE_BINDING_MODE_DEFAULT;
  return parsed.data.mode;
}

/**
 * #4315 (A2): a person's choice of `read-write` on the platform's credential form, made before the folder it is
 * for was bound in the scope, kept at {@link sourceUploadPendingKey}. It is consumed by the scope's first bind of
 * the connection, whatever that bind names, and becomes the folder's mode only when that bind comes before
 * `adoptBefore`, the connection still holds the credential generation the submit wrote (`credential`, `null` for
 * a connection that keeps none), the binding is new, and both the options the app sent the bind and the options
 * the connector stored are canonically `bindOptions`. Anything else reads `read`. Every submit of the form for the
 * connection and scope replaces it; `requestId` is the request that wrote it, the one its page may take it back by.
 */
export const SOURCE_UPLOAD_PENDING_PREFIX = 'vc:mode-pending:';
export function sourceUploadPendingKey(scopeId: string): string {
  return `${SOURCE_UPLOAD_PENDING_PREFIX}${scopeId}`;
}
/** How long a pending choice waits for the scope's first bind: 10 minutes from the submit. */
export const SOURCE_UPLOAD_PENDING_MS = 10 * 60 * 1000;
export const storedSourceUploadPending = z
  .object({
    requestId: z.string().min(1).max(64),
    mode: z.literal('read-write'),
    chosenBy: z.string().min(1).max(200),
    chosenAt: instant,
    adoptBefore: instant,
    bindOptions: sourceBindOptions,
    credential: storedCredentialGeneration.nullable(),
  })
  .strict();
export type StoredSourceUploadPending = z.infer<typeof storedSourceUploadPending>;
/**
 * What the scope's first bind leaves at {@link sourceUploadPendingKey} once it consumed a pending choice: which request
 * it was, and whether the bind opened the folder with it, so that request's page can say so truly. `opened` is the
 * folder's mode row as the adoption wrote it ({@link storedSourceBindingMode}'s `boundAt` and `setAt`), added once that
 * write landed: while the row is still exactly that, the folder is open because of this request and its page may set
 * it back to read; once anything else has written the row since, it is not this request's to change. Every later
 * submit replaces it, as it replaces a pending choice.
 */
export const storedSourceUploadConsumed = z
  .object({
    requestId: z.string().min(1).max(64),
    chosenBy: z.string().min(1).max(200),
    consumedAt: instant,
    adopted: z.boolean(),
    opened: z.object({ boundAt: instant, setAt: instant }).strict().optional(),
  })
  .strict();
export type StoredSourceUploadConsumed = z.infer<typeof storedSourceUploadConsumed>;
/** What a writer hands {@link storedSourceUploadPending}: the same fields, instants as plain ISO strings. */
export type SourceUploadPendingInput = z.input<typeof storedSourceUploadPending>;

/**
 * What a person reads as "the folder" for one binding, in the connector's own words (#4315): the text its
 * `bind` answered beside the options it normalised (`connectorBindResult.label`). Kept beside the binding
 * and never inside it, for the reason {@link SOURCE_BINDING_MODE_PREFIX} gives, and keyed to the binding's
 * `boundAt`, so a binding made again never shows the text of the one before. The platform reads no root
 * of its own here: a connector with any kind of root names it the same way.
 */
export const SOURCE_BINDING_LABEL_PREFIX = 'vc:root-label:';
export function sourceBindingLabelKey(scopeId: string): string {
  return `${SOURCE_BINDING_LABEL_PREFIX}${scopeId}`;
}
/** The longest root text a connector may give. */
export const SOURCE_BINDING_LABEL_MAX = 200;
export const sourceBindingLabel = z.string().min(1).max(SOURCE_BINDING_LABEL_MAX);
export const storedSourceBindingLabel = z.object({ label: sourceBindingLabel, boundAt: instant }).strict();
export type StoredSourceBindingLabel = z.infer<typeof storedSourceBindingLabel>;

/** The most option entries {@link sourceBindingRootText} shows, and the longest each value is shown. */
const ROOT_TEXT_ENTRIES = 6;
const ROOT_TEXT_VALUE_MAX = 120;

/**
 * The text a page shows for a binding's root: the connector's own (`stored`, when it was given for this very
 * binding), else the binding's normalised options as the connector answered them, `key: value` for each
 * string, number or boolean, in key order and bounded, so a binding made before connectors gave a text still
 * names where it points. `null` when neither says anything.
 */
export function sourceBindingRootText(binding: { boundAt: string; options: Record<string, unknown> }, stored: unknown): string | null {
  const given = storedSourceBindingLabel.safeParse(stored);
  if (given.success && given.data.boundAt === binding.boundAt) return given.data.label;
  const flat = (v: unknown): string | null =>
    typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v).slice(0, ROOT_TEXT_VALUE_MAX) : null;
  const parts: string[] = [];
  const walk = (prefix: string, value: unknown) => {
    if (parts.length >= ROOT_TEXT_ENTRIES) return;
    const scalar = flat(value);
    if (scalar !== null) {
      if (scalar !== '') parts.push(`${prefix}: ${scalar}`);
      return;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const key of Object.keys(value).sort()) walk(prefix ? `${prefix}.${key}` : key, (value as Record<string, unknown>)[key]);
    }
  };
  walk('', binding.options);
  return parts.length > 0 ? parts.join(', ') : null;
}

/**
 * What the tenant's door answers for one bound folder (§11 Q3, Q4): its mode, and whether the
 * provider refuses an overwrite by itself. `conditionalCreate: false` is the server whose window the
 * connection's page states (§5.4). `folder` names where uploads go. `setAt` is when the mode was chosen,
 * null while it is the default.
 */
export const sourceBindingModeView = z
  .object({
    connectionId: z.string().min(1),
    scopeId,
    mode: sourceBindingMode,
    conditionalCreate: z.boolean(),
    /** The folder uploads go to: the binding root's `bucket/prefix`, or the bucket alone for an empty prefix. */
    folder: z.string().min(1),
    /**
     * The connection is not the scope's own: the tenant's, shared with this scope by its holder (D-99) or
     * bound here by an `every-install` landing, so only that holder may let the app upload to it. Anyone permitted may still switch it back to `read`.
     */
    holderOnly: z.boolean(),
    /** Whether the person asking may choose `read-write`: false only where `holderOnly` and they are not the holder. */
    mayAllowUploads: z.boolean(),
    setAt: instant.nullable(),
  })
  .strict();
export type SourceBindingModeView = z.infer<typeof sourceBindingModeView>;

/** The tenant's change of one bound folder's mode, attributed to the person whose check passed, whom it must name. */
export const sourceBindingModeChange = z.object({ mode: sourceBindingMode, changedBy: z.string().min(1).max(200) }).strict();
export type SourceBindingModeChange = z.infer<typeof sourceBindingModeChange>;

/** How many bound folders one connection's list answers (rfc §25): the rest are counted in `total`. */
export const SOURCE_BINDING_FOLDERS_MAX = 200;

/**
 * #4315 (rfc §25): one of a connection's bound folders as the team's list shows it: the scope, when the folder
 * was bound, its mode as it applies now ({@link sourceBindingModeOf}) and when that mode was chosen. It carries
 * no folder name and no binding option, by construction: those come from what the app supplied, and the list is
 * shown to whoever manages the team's integrations, who need not be someone the app lets read its records.
 */
export const sourceBindingFolder = z.object({ scopeId, boundAt: instant, mode: sourceBindingMode, setAt: instant.nullable() }).strict();
export type SourceBindingFolder = z.infer<typeof sourceBindingFolder>;

/**
 * A connection's bound folders, at most {@link SOURCE_BINDING_FOLDERS_MAX}, and how many it has in all. `takesUploads`
 * is false for a connector the app's serving version declares no platform-signed upload for (or one that could not be
 * read): its folders have no mode to show, so none are listed.
 */
export const sourceBindingFolders = z
  .object({
    connectionId: z.string().min(1),
    takesUploads: z.boolean(),
    folders: z.array(sourceBindingFolder).max(SOURCE_BINDING_FOLDERS_MAX),
    total: z.number().int().nonnegative(),
  })
  .strict();
export type SourceBindingFolders = z.infer<typeof sourceBindingFolders>;

// ─── The provider's limits and the plan (§5.2) ───────────────────────────────────────────────────

const bytes = z.number().int().positive();

/**
 * The limits a connector declares its provider enforces, read from the provider's documentation
 * (§5.2). The platform plans within them and refuses a size above them before anything is sent. A
 * declaration that contradicts itself is refused at push.
 */
export const providerUploadLimits = z
  .object({
    singlePutMaxBytes: bytes,
    partMinBytes: bytes,
    partMaxBytes: bytes,
    maxParts: z.number().int().min(1).max(10_000),
    maxObjectBytes: bytes,
    /** Every part but the last must be the same size. The platform's plan always is, so this only documents the provider. */
    uniformParts: z.boolean(),
  })
  .strict()
  .superRefine((l, ctx) => {
    const say = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (l.partMinBytes > l.partMaxBytes) say('partMinBytes is larger than partMaxBytes');
    if (l.partMaxBytes > l.maxObjectBytes) say('partMaxBytes is larger than maxObjectBytes');
    if (l.singlePutMaxBytes > l.maxObjectBytes) say('singlePutMaxBytes is larger than maxObjectBytes');
  });
export type ProviderUploadLimits = z.infer<typeof providerUploadLimits>;

/**
 * What a connector declares beside `presign` when it takes uploads (§5.1): its provider's limits, and
 * whether the provider honours `If-None-Match: *` on `PutObject` and `CompleteMultipartUpload` (§5.4).
 * A connector that declares `false` gets a second `HEAD` just before completing, and the connection's
 * page states the window that leaves (§11 Q3). The platform signs every upload with the key fields
 * `presign.signing` names (§18); a push refuses an upload without them.
 */
export const sourceUploadDeclaration = z.object({ limits: providerUploadLimits, conditionalCreate: z.boolean() }).strict();
export type SourceUploadDeclaration = z.infer<typeof sourceUploadDeclaration>;

/** One `PUT`, or `partCount` parts of `partSize` with a shorter or equal last part (§5.2). */
export const sourceUploadPlan = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('single') }).strict(),
  z.object({ kind: z.literal('multipart'), partSize: bytes, partCount: z.number().int().min(1).max(10_000) }).strict(),
]);
export type SourceUploadPlan = z.infer<typeof sourceUploadPlan>;

/**
 * The plan for `size` bytes (§5.2), or why there is none. A single `PUT` up to 16 MiB (and the
 * provider's single-`PUT` maximum); above, parts of 16 MiB, raised to the provider's minimum part, and
 * raised again to the smallest size that keeps the count within its maximum. Every part but the last
 * is the same size. `ceiling` is the declaration's (or a mint's narrower) maximum, under the platform's
 * 50 GiB.
 *
 * `singlePut: false` plans every file as parts, a small one as one part (S3 takes a last part of any
 * size, an empty one included). The platform asks for that on a server without conditional writes
 * (§5.4): a single `PUT` writes the key itself, so nothing could refuse it once the browser sends it,
 * while a multipart upload writes nothing at the key until its completion, which the platform makes
 * right after its last look at the name.
 */
export function planSourceUpload(
  size: number,
  limits: ProviderUploadLimits,
  ceiling = SOURCE_UPLOAD_MAX_BYTES,
  options: { singlePut?: boolean } = {},
): { plan: SourceUploadPlan } | { refused: 'too-large' | 'invalid' } {
  if (!Number.isSafeInteger(size) || size < 0) return { refused: 'invalid' };
  if (size > Math.min(ceiling, SOURCE_UPLOAD_MAX_BYTES, limits.maxObjectBytes)) return { refused: 'too-large' };
  if (options.singlePut !== false && size <= Math.min(SOURCE_UPLOAD_PART_BYTES, limits.singlePutMaxBytes)) return { plan: { kind: 'single' } };
  let partSize = Math.min(Math.max(SOURCE_UPLOAD_PART_BYTES, limits.partMinBytes), limits.partMaxBytes);
  if (Math.ceil(size / partSize) > limits.maxParts) partSize = Math.ceil(size / limits.maxParts);
  if (partSize > limits.partMaxBytes) return { refused: 'too-large' };
  return { plan: { kind: 'multipart', partSize, partCount: Math.max(1, Math.ceil(size / partSize)) } };
}

/** The size of part `number` (1-based) of a multipart plan for `size` bytes. */
export function sourceUploadPartSize(plan: Extract<SourceUploadPlan, { kind: 'multipart' }>, size: number, number: number): number {
  if (!Number.isInteger(number) || number < 1 || number > plan.partCount) throw new RangeError('a part outside the plan');
  return number < plan.partCount ? plan.partSize : size - plan.partSize * (plan.partCount - 1);
}

// ─── The key (§5.3, §5.4) ────────────────────────────────────────────────────────────────────────

/**
 * Why `directory` and `name` do not make a key the platform builds, or `null`. The directory is `''`
 * (the bound folder itself) or grammar segments, relative to the bound prefix; the name is ONE grammar
 * segment of at most 255 bytes. Under the `rename` rule the name it may be renamed to is held to the
 * same 255 bytes, here, before any session exists: the tag is always eight characters, so the length
 * is known at mint and an upload is never refused later only because its file was already there. The
 * answer never echoes either.
 */
export function sourceUploadNameRefusal(directory: unknown, name: unknown, conflict?: SourceUploadConflict): string | null {
  if (typeof directory !== 'string' || typeof name !== 'string') return 'not strings';
  if (directory !== '') {
    const why = sourceItemIdRefusal(directory);
    if (why !== null) return `the directory: ${why}`;
  }
  if (name.includes('/')) return 'the name is more than one segment';
  const why = sourceItemIdRefusal(name);
  if (why !== null) return `the name: ${why}`;
  if (new TextEncoder().encode(name).length > SOURCE_UPLOAD_NAME_MAX_BYTES) return `the name is longer than ${SOURCE_UPLOAD_NAME_MAX_BYTES} bytes`;
  if (conflict === 'rename' && new TextEncoder().encode(renamedSourceUploadName(name, RENAME_TAG_LENGTH_PROBE)).length > SOURCE_UPLOAD_NAME_MAX_BYTES) {
    return `the name, renamed on a conflict, would be longer than ${SOURCE_UPLOAD_NAME_MAX_BYTES} bytes`;
  }
  return null;
}

/** Any id: only the tag's length matters when judging a renamed name's length. */
const RENAME_TAG_LENGTH_PROBE = '00000000';

/**
 * The key the platform writes to: `prefix/directory/name` from the binding's stored root, never a key
 * from the app. `null` when the parts are outside the grammar or the key would pass S3's 1024 bytes.
 */
export function sourceUploadKey(root: Pick<FileSourceRoot, 'prefix'>, directory: string, name: string): string | null {
  if (sourceUploadNameRefusal(directory, name) !== null) return null;
  const key = [root.prefix, directory, name].filter((s) => s !== '').join('/');
  return new TextEncoder().encode(key).length <= SOURCE_ITEM_ID_MAX_BYTES ? key : null;
}

/**
 * The name the `rename` rule writes under (§5.4): `name (xxxxxxxx).ext`, the eight characters the last
 * of the session id, lower case. Picked by the platform, never by the provider, so the session's own
 * record says which name it wrote. A name whose only dot leads it (`.env`) has no extension.
 */
export function renamedSourceUploadName(name: string, sessionId: string): string {
  const tag = sessionId.slice(-8).toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} (${tag})${name.slice(dot)}` : `${name} (${tag})`;
}

// ─── The links (§4.6, §5.6) ──────────────────────────────────────────────────────────────────────

/** A SHA-256 as S3's `x-amz-checksum-sha256` carries it: 32 bytes, padded base64. */
export const sourceUploadSha256 = z.string().regex(/^[A-Za-z0-9+/]{43}=$/, 'a SHA-256 as padded base64');

/** What a single `PUT` or a part link must say, beside where it points (§4.6, §5.6). */
export type SourceUploadLinkExpectation = SigV4LinkTarget &
  (
    | { kind: 'put'; ifNoneMatch: boolean; sha256?: string }
    | { kind: 'part'; partNumber: number; uploadId: string; sha256?: string }
  );

/**
 * Judge a presigned upload link before the app sees it (§4.6), by the SigV4 core a read is judged by:
 *
 * - a single `PUT`: no query parameter but SigV4's (and `x-id=PutObject`), and `X-Amz-SignedHeaders`
 *   exactly `content-length;content-type;host;if-none-match` when `ifNoneMatch`, and
 *   `content-length;content-type;host` when not. The relay always asks for the header: it plans a
 *   single `PUT` only on a server with conditional writes, and every upload as parts elsewhere (§5.4);
 * - a part: exactly `partNumber` and `uploadId` with the planned values (and `x-id=UploadPart`), and
 *   `X-Amz-SignedHeaders` exactly `content-length;host`. `If-None-Match` is never signed into a part:
 *   UploadPart takes no conditional, and a server answering 501 to one would break every upload (§5.4);
 * - either adds `x-amz-checksum-sha256` to the signed set when the client gave a checksum.
 *
 * A signed header's VALUE is not in the link, so it cannot be judged here: the platform hands the client
 * the values it chose ({@link sourceUploadLinkHeaders}), and a link signed over other values is refused
 * by the provider's own signature check.
 */
export function judgeSourceUploadLink(url: string, expect: SourceUploadLinkExpectation): SourceLinkJudgement {
  const checksum = expect.sha256 !== undefined ? ';x-amz-checksum-sha256' : '';
  if (expect.kind === 'put') {
    const conditional = expect.ifNoneMatch ? ';if-none-match' : '';
    return judgeSigV4Link(url, expect, { kind: 'a single PUT link', extras: {}, xId: 'PutObject', signedHeaders: `content-length;content-type;host${conditional}${checksum}` });
  }
  return judgeSigV4Link(url, expect, {
    kind: 'a part link',
    extras: { partNumber: String(expect.partNumber), uploadId: expect.uploadId },
    xId: 'UploadPart',
    signedHeaders: `content-length;host${checksum}`,
  });
}

/**
 * The headers the client must send with an upload link (§5.6): every one signed, every value the
 * platform's. `Content-Length` is the browser's own to set; it is named so a client that sets it
 * otherwise fails at the provider rather than writing a different length.
 */
export function sourceUploadLinkHeaders(
  input: { kind: 'put'; contentLength: number; contentType: string; ifNoneMatch: boolean; sha256?: string } | { kind: 'part'; contentLength: number; sha256?: string },
): Record<string, string> {
  const headers: Record<string, string> = { 'content-length': String(input.contentLength) };
  if (input.kind === 'put') {
    headers['content-type'] = input.contentType;
    if (input.ifNoneMatch) headers['if-none-match'] = '*';
  }
  if (input.sha256 !== undefined) headers['x-amz-checksum-sha256'] = input.sha256;
  return headers;
}

// ─── The app's declaration (§5.3) ────────────────────────────────────────────────────────────────

const sourceProvider = connectionProvider.refine((p) => p.includes('.'), 'a namespaced provider is <namespace>.<name>');
const sourceEntityType = z.string().min(1).refine((t) => !isKernelNamespace(t), { message: "an entity type in the kernel's namespace is not an app's" });

/**
 * Which key uploads to a connector's storage, on which of the app's entities (the folder or the parent
 * the file goes under), how large a file may be, and which types (§5.3). A module manifest carries these
 * as `sourceWrites`, rendered into `PERMISSIONS.md` as K-54's `uploadLinks` are, so a new or widened
 * upload door is a reviewed permission diff. Reading never implies writing: `sourceReads` is separate.
 * `contentTypes` is K-54's allowlist: a family admits no active type, an exact entry admits itself.
 * Absent, any well-formed type that is not active.
 */
export const sourceWriteDeclaration = z
  .object({
    provider: sourceProvider,
    permission: permissionKey,
    entityType: sourceEntityType,
    maxBytes: z.number().int().positive().max(SOURCE_UPLOAD_MAX_BYTES),
    contentTypes: z.array(uploadLinkContentType).min(1).max(32).optional(),
  })
  .strict();
export type SourceWriteDeclaration = z.infer<typeof sourceWriteDeclaration>;

/**
 * Why a set of source-write declarations does not hold together, one line each, as
 * `sourceReadDeclarationOffences` says it for reads: a provider declared twice (which key would upload
 * to it?), and a key no registered module declares, which no one could be granted. `substrat push`
 * refuses either before anything uploads.
 */
export function sourceWriteDeclarationOffences(
  writes: readonly { provider: string; permission: string }[],
  modules: readonly { manifest: { id?: string; permissions?: readonly { key: string }[] } }[],
): string[] {
  const offences: string[] = [];
  const declared = new Set(modules.flatMap((m) => (m.manifest.permissions ?? []).map((p) => p.key)));
  const seen = new Set<string>();
  for (const w of writes) {
    if (seen.has(w.provider)) offences.push(`source writes: '${w.provider}' is declared more than once`);
    seen.add(w.provider);
    if (!declared.has(w.permission)) offences.push(`source writes: '${w.provider}' is uploaded to with '${w.permission}', which no registered module declares`);
  }
  return offences;
}

// ─── The wires (§5.1) ────────────────────────────────────────────────────────────────────────────

export const sourceUploadProofSecret = z.string().regex(SOURCE_UPLOAD_PROOF_SHAPE, { message: 'not a source upload proof' });

/** What a start names, checked against its session row at redemption. */
export const sourceUploadTarget = z
  .object({
    directory: z.string().max(SOURCE_ITEM_ID_MAX_BYTES),
    name: z.string().min(1).max(1024),
    size: z.number().int().nonnegative().max(SOURCE_UPLOAD_MAX_BYTES),
    contentType: z.string().min(1).max(127),
    conflict: sourceUploadConflict,
  })
  .strict();
export type SourceUploadTarget = z.infer<typeof sourceUploadTarget>;

/**
 * The folder a completion is for, as the app derives it when it completes: the directory and the name it
 * started the upload with. The platform completes only into the folder the upload was started for.
 */
export const sourceUploadFolder = z
  .object({
    directory: z.string().max(SOURCE_ITEM_ID_MAX_BYTES),
    name: z.string().min(1).max(1024),
  })
  .strict();
export type SourceUploadFolder = z.infer<typeof sourceUploadFolder>;

/**
 * What `ctx.sourceItems.mintUpload` and `continueUpload` return. `proof` is the secret; the scope keeps
 * only its SHA-256. The session id is no secret: it survives a reload, and only its minter continues it.
 * A start carries its `target`, which host code hands the platform beside the proof.
 */
export interface SourceUploadProof {
  readonly proof: string;
  readonly sessionId: string;
  readonly step: SourceUploadStep;
  readonly provider: string;
  readonly connectionId: string;
  readonly entity: z.infer<typeof entityRef>;
  readonly target?: SourceUploadTarget;
  /**
   * On a `complete` proof, the folder the app derives now (from the folder's id, not from a name it looks
   * up). The platform completes only if the upload was started for it. Absent, the check is not made.
   */
  readonly folder?: SourceUploadFolder;
  readonly expiresAt: string;
}

/** The deployment routes the platform redeems an upload proof on, and settles its session on, in the scope that minted it. */
export const SOURCE_UPLOAD_REDEEM_PATH = '/internal/source-upload/redeem';
export const SOURCE_UPLOAD_SETTLE_PATH = '/internal/source-upload/settle';

/** What the platform sends the deployment to redeem an upload proof: everything the rows bind, checked against them. */
export const sourceUploadRedeemBody = z
  .object({
    tenantId,
    scopeId,
    proof: sourceUploadProofSecret,
    provider: sourceProvider,
    connectionId: z.string().min(1).max(64),
    sessionId: z.string().min(1).max(64),
    step: sourceUploadStep,
    /** A start's file; absent on every other step. */
    target: sourceUploadTarget.optional(),
  })
  .strict();
export type SourceUploadRedeemBody = z.infer<typeof sourceUploadRedeemBody>;

/** What a redeemed upload proof tells the platform. */
export const sourceUploadRedeemed = z
  .object({
    sessionId: z.string().min(1).max(64),
    step: sourceUploadStep,
    /** Who minted this step's proof: the session's minter, or a holder of the write key aborting it. */
    mintedBy: z.string().min(1).max(128),
    sessionMintedBy: z.string().min(1).max(128),
    entity: entityRef,
    size: z.number().int().nonnegative(),
    contentType: z.string().min(1).max(127),
    conflict: sourceUploadConflict,
    /** The declaration's ceiling at the mint, which the plan is held under. */
    maxBytes: z.number().int().positive(),
    plan: sourceUploadPlan.nullable(),
  })
  .strict();
export type SourceUploadRedeemed = z.infer<typeof sourceUploadRedeemed>;

const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/, 'a SHA-256 as hex');

/**
 * What the platform sends to move a session on (§5.10): `started` with its plan, `activity` counting
 * part links and resumes, or `ended` with its outcome. On completion it sends the final size and the
 * SHA-256 of the etag and of the key, never either itself.
 */
export const sourceUploadSettleBody = z
  .object({
    scopeId,
    sessionId: z.string().min(1).max(64),
    event: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('started'), plan: sourceUploadPlan }).strict(),
      z.object({ kind: z.literal('activity'), partLinks: z.number().int().nonnegative().max(SOURCE_UPLOAD_PARTS_PER_CALL), resumed: z.boolean() }).strict(),
      z
        .object({
          kind: z.literal('ended'),
          outcome: sourceUploadOutcome,
          finalSize: z.number().int().nonnegative().optional(),
          etagHash: sha256Hex.optional(),
          keyHash: sha256Hex.optional(),
        })
        .strict(),
    ]),
  })
  .strict();
export type SourceUploadSettleBody = z.infer<typeof sourceUploadSettleBody>;

// ─── The connector's upload role (§5.1) ──────────────────────────────────────────────────────────

const partNumber = z.number().int().min(1).max(10_000);
const uploadKey = z.string().min(1).max(SOURCE_ITEM_ID_MAX_BYTES);
/** A provider's handle on a multipart upload. Not a credential; kept on the platform's own record. */
const uploadId = z.string().min(1).max(1024);
const etag = z.string().min(1).max(256);

/**
 * What the platform asks a connector's `upload` role for, one S3 step each, named generically (§5.1).
 * Every key is the one the platform built (§5.3); the connector never chooses one.
 *
 * - `start`: CreateMultipartUpload for a multipart plan; nothing at the provider for a single `PUT`.
 * - `parts`: sign one link per part (a single `PUT` is part 1), each of `size` bytes, at most 100 a call.
 * - `status`: ListParts for a multipart upload; a `HEAD` of the key when `uploadId` is null.
 * - `complete`: CompleteMultipartUpload with the parts the platform read from ListParts, sent with
 *   `If-None-Match: *` where the connector declares `conditionalCreate`.
 * - `abort`: AbortMultipartUpload. Idempotent: an upload already gone is answered `ok`.
 */
export const sourceUploadCall = z.discriminatedUnion('op', [
  z
    .object({ op: z.literal('start'), key: uploadKey, size: z.number().int().nonnegative(), contentType: z.string().min(1).max(127), plan: sourceUploadPlan })
    .strict(),
  z
    .object({
      op: z.literal('parts'),
      key: uploadKey,
      uploadId: uploadId.nullable(),
      contentType: z.string().min(1).max(127),
      parts: z
        .array(z.object({ number: partNumber, size: z.number().int().nonnegative(), sha256: sourceUploadSha256.optional() }).strict())
        .min(1)
        .max(SOURCE_UPLOAD_PARTS_PER_CALL),
      expiresInSeconds: z.number().int().min(1).max(SOURCE_LINK_MAX_TTL_SECONDS),
      /** A single PUT's link signs `If-None-Match: *` only when this is true; a part's never does. */
      ifNoneMatch: z.boolean(),
    })
    .strict(),
  z.object({ op: z.literal('status'), key: uploadKey, uploadId: uploadId.nullable() }).strict(),
  z
    .object({
      op: z.literal('complete'),
      key: uploadKey,
      uploadId,
      parts: z.array(z.object({ number: partNumber, etag }).strict()).min(1).max(10_000),
      ifNoneMatch: z.boolean(),
    })
    .strict(),
  z.object({ op: z.literal('abort'), key: uploadKey, uploadId }).strict(),
]);
export type SourceUploadCall = z.infer<typeof sourceUploadCall>;

/** Why a connector could not do an upload step. `exists` and `incomplete` are a completion's only. */
export const sourceUploadCallRefusal = z.enum(['exists', 'incomplete', 'unreachable', 'credential', 'unsupported']);
export type SourceUploadCallRefusal = z.infer<typeof sourceUploadCallRefusal>;
const refusedAnswer = z.object({ ok: z.literal(false), refused: sourceUploadCallRefusal }).strict();

/** What each step answers, by `op`. The platform judges every link and every resolution before anyone sees it. */
export const sourceUploadAnswers = {
  start: z.union([z.object({ ok: z.literal(true), uploadId: uploadId.nullable() }).strict(), refusedAnswer]),
  parts: z.union([
    z
      .object({
        ok: z.literal(true),
        parts: z.array(z.object({ number: partNumber, url: z.string().min(1).max(8192), expiresAt: z.string().min(1).max(64) }).strict()).max(SOURCE_UPLOAD_PARTS_PER_CALL),
      })
      .strict(),
    refusedAnswer,
  ]),
  status: z.union([
    z.object({ ok: z.literal(true), parts: z.array(z.object({ number: partNumber, size: z.number().int().nonnegative(), etag }).strict()).max(10_000) }).strict(),
    z.object({ ok: z.literal(true), single: resolvedItem.nullable() }).strict(),
    refusedAnswer,
  ]),
  complete: z.union([z.object({ ok: z.literal(true), resolved: resolvedItem }).strict(), refusedAnswer]),
  abort: z.union([z.object({ ok: z.literal(true) }).strict(), refusedAnswer]),
} as const;
export type SourceUploadAnswer<Op extends SourceUploadCall['op']> = z.infer<(typeof sourceUploadAnswers)[Op]>;

/** Read a connector's answer to `op`, held to that step's schema. */
export function sourceUploadAnswerOf<Op extends SourceUploadCall['op']>(op: Op, answer: unknown): SourceUploadAnswer<Op> {
  return (sourceUploadAnswers[op] as unknown as z.ZodType<SourceUploadAnswer<Op>>).parse(answer);
}

// ─── The app's relay paths (§5.1) ────────────────────────────────────────────────────────────────

/** The relay paths an app's host code reaches each step on, through the proven-caller exit: `<prefix><step>`. */
export const SOURCE_UPLOAD_RELAY_PREFIX = '/internal/connections/upload/';
export function sourceUploadRelayPath(step: SourceUploadStep): string {
  return `${SOURCE_UPLOAD_RELAY_PREFIX}${step}`;
}

const relayCommon = {
  tenantId,
  scopeId,
  proof: sourceUploadProofSecret,
  connectionId: z.string().min(1).max(64),
  sessionId: z.string().min(1).max(64),
};

/** What host code sends for each step. No credential: the exit proves the caller. */
export const sourceUploadRelayRequest = {
  start: z.object({ ...relayCommon, target: sourceUploadTarget }).strict(),
  parts: z
    .object({
      ...relayCommon,
      parts: z.array(z.object({ number: partNumber, sha256: sourceUploadSha256.optional() }).strict()).min(1).max(SOURCE_UPLOAD_PARTS_PER_CALL),
    })
    .strict(),
  status: z.object(relayCommon).strict(),
  /** `etags` are what the browser read, if the server exposes them; compared with ListParts, never trusted instead of it (§5.7). */
  complete: z
    .object({ ...relayCommon, etags: z.array(z.object({ number: partNumber, etag }).strict()).max(10_000).optional(), folder: sourceUploadFolder.optional() })
    .strict(),
  abort: z.object(relayCommon).strict(),
} as const;
export type SourceUploadRelayRequest<S extends SourceUploadStep> = z.infer<(typeof sourceUploadRelayRequest)[S]>;

/** One link the client sends bytes on, with every header it must send (§5.6). */
export const sourceUploadLink = z
  .object({ number: partNumber, url: z.string().min(1).max(8192), expiresAt: z.string().min(1).max(64), headers: z.record(z.string(), z.string()) })
  .strict();
export type SourceUploadLink = z.infer<typeof sourceUploadLink>;

/** What the platform answers each step. A refusal is a problem document whose `reason` is a {@link SourceUploadRefusal}. */
export const sourceUploadRelayResult = {
  start: z.object({ sessionId: z.string().min(1).max(64), plan: sourceUploadPlan, expiresAt: z.string().min(1).max(64) }).strict(),
  parts: z.object({ links: z.array(sourceUploadLink).max(SOURCE_UPLOAD_PARTS_PER_CALL) }).strict(),
  /** What has arrived: for multipart the parts ListParts reports and the numbers still missing; for a single `PUT`, whether the object is there. */
  status: z.union([
    z.object({ kind: z.literal('multipart'), received: z.array(z.object({ number: partNumber, size: z.number().int().nonnegative() }).strict()), missing: z.array(partNumber) }).strict(),
    z.object({ kind: z.literal('single'), present: z.boolean() }).strict(),
  ]),
  complete: z.object({ itemId: z.string().min(1).max(2048) }).strict(),
  abort: z.object({}).strict(),
} as const;
export type SourceUploadRelayResult<S extends SourceUploadStep> = z.infer<(typeof sourceUploadRelayResult)[S]>;

// ─── The platform's record of an open upload (§5.8) ──────────────────────────────────────────────

/**
 * The connector-state key an open upload is recorded under on its connection, written after the
 * provider's start and deleted when the session ends. Outside `vc:binding:` and `vc:state:`, so no
 * connector call carries it. It lives only while the upload is open, so it does not grow with time.
 */
export const SOURCE_UPLOAD_RECORD_PREFIX = 'vc:upload:';
export function sourceUploadRecordKey(sessionId: string): string {
  return `${SOURCE_UPLOAD_RECORD_PREFIX}${sessionId}`;
}

/**
 * What the platform keeps of an open upload: enough to continue it, resume it, and abort it at expiry
 * as the connection. The key and the `uploadId` live here, on the platform's side, never in the
 * scope's audit row. `aborts` counts failed aborts, each retried at the connection's next alarm.
 */
export const sourceUploadRecord = z
  .object({
    sessionId: z.string().min(1).max(64),
    scopeId,
    key: uploadKey,
    uploadId: uploadId.nullable(),
    plan: sourceUploadPlan,
    size: z.number().int().nonnegative(),
    contentType: z.string().min(1).max(127),
    startedAt: instant,
    expiresAt: instant,
    aborts: z.number().int().nonnegative(),
  })
  .strict();
export type SourceUploadRecord = z.infer<typeof sourceUploadRecord>;

/** When an open upload expires after activity at `now`: 24 hours idle, and never past 7 days from its start (§5.5). */
export function sourceUploadExpiry(startedAt: string, now: number): string {
  const end = Math.min(now + SOURCE_UPLOAD_IDLE_SECONDS * 1000, Date.parse(startedAt) + SOURCE_UPLOAD_MAX_LIFE_SECONDS * 1000);
  return new Date(end).toISOString();
}

/**
 * Whether ListParts' `parts` are exactly the plan for `size` bytes (§5.9): numbers 1 to the count with
 * none missing, every size as planned, and so the total the declared size. `null` when they are, else
 * why not. Client-reported `etags`, when given, must each match the part ListParts reports.
 */
export function sourceUploadPartsRefusal(
  plan: Extract<SourceUploadPlan, { kind: 'multipart' }>,
  size: number,
  parts: readonly { number: number; size: number; etag: string }[],
  etags?: readonly { number: number; etag: string }[],
): string | null {
  if (parts.length !== plan.partCount) return `${parts.length} parts arrived, ${plan.partCount} planned`;
  const sorted = [...parts].sort((a, b) => a.number - b.number);
  for (const [i, p] of sorted.entries()) {
    if (p.number !== i + 1) return 'the part numbers are not 1 to the planned count';
    if (p.size !== sourceUploadPartSize(plan, size, p.number)) return `part ${p.number} is not its planned size`;
  }
  for (const e of etags ?? []) {
    const listed = sorted[e.number - 1];
    if (!listed || listed.etag !== e.etag) return `part ${e.number}'s etag is not the one the storage lists`;
  }
  return null;
}
