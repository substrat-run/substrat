import {
  SOURCE_LINK_MAX_TTL_SECONDS,
  SOURCE_READ_REASON,
  SOURCE_UPLOAD_REASON,
  SOURCE_UPLOAD_RECORD_PREFIX,
  fileSourceRoot,
  isVerticalConnectorProvider,
  judgeSourceUploadLink,
  planSourceUpload,
  renamedSourceUploadName,
  resolvedInsideRoot,
  sourceUploadExpiry,
  sourceUploadKey,
  type SourceUploadFolder,
  sourceUploadLinkHeaders,
  sourceUploadPartSize,
  sourceUploadPartsRefusal,
  sourceUploadRecord,
  sourceUploadRecordKey,
  sourceUploadRelayRequest,
  substratError,
  type Connection,
  type FileSourceRoot,
  type PlatformActorId,
  type ResolvedItem,
  type ScopeId,
  type SourceUploadCallRefusal,
  type SourceUploadRecord,
  type SourceUploadRedeemBody,
  type SourceUploadRedeemed,
  type SourceUploadRefusal,
  type SourceUploadRelayResult,
  type SourceUploadSettleBody,
  type SourceUploadStep,
  type TenantId,
} from '@substrat-run/contracts';
import { connectionUsableBy, type ScopeHost } from '@substrat-run/kernel';
import { sourceConnectionLive } from './source-connection-live.js';
import { effectScope } from './connection-binding-relay.js';
import type { SourceInstallCap } from './source-item-presign.js';
import type { SourceUploadPrepared } from './vertical-connectors.js';

/**
 * `/internal/connections/upload/{start,parts,status,complete,abort}` (#4315,
 * `docs/rfc/source-item-presign.md` §5): one step of an upload straight to the customer's own storage,
 * for the person whose operation minted the step's proof. Nothing the caller names is trusted:
 *
 * 1. **The caller** is proven to be the scope it names, a primary one (the binding relays' gate).
 * 2. **The proof** is redeemed in that scope, once, matching the provider, the connection, the session
 *    and the step (a start also its file), and its minter's key is checked again there.
 * 3. **The connection** is live, usable by the scope and bound to it; its connector declares `presign`
 *    and `upload`; the binding is `read-write` (§5.3). An abort skips the mode: it only ends what the
 *    platform started.
 * 4. **The key** is built here from the binding's stored root and the grammar-checked directory and
 *    name, never taken from the app (§5.3). It lives on the platform's own record of the open upload
 *    (`vc:upload:<sessionId>`), never in the scope's row or an answer.
 * 5. **Every link** the connector signs is judged (§4.6) before the app sees it, and comes with every
 *    header the client must send (§5.6). One link that fails drops them all.
 * 6. **Completion** checks what arrived against the plan from ListParts or a `HEAD` (§5.9), never from
 *    the client's word, completes with `If-None-Match: *` where the provider honours it, judges the
 *    resolved item inside the root, and lands it through the binding's operation as the connection.
 *
 * A refused start ends its session. A refused later step leaves it open: the platform still holds the
 * record, and the upload is aborted at expiry (§5.8). Nothing here deletes an object: a finished one
 * stays where the provider put it, whatever else is refused (the owner's rule).
 */
export interface SourceUploadRelayOptions {
  /** Whether the caller was established as the scope it names. */
  proven: boolean;
  /** Redeem the step's proof in the scope's deployment: the redemption, or null when the scope refused it. */
  redeem(scope: { tenantId: TenantId; scopeId: ScopeId }, body: SourceUploadRedeemBody): Promise<SourceUploadRedeemed | null>;
  /** Move the session on in the scope's deployment. */
  settle(scope: { tenantId: TenantId; scopeId: ScopeId }, body: SourceUploadSettleBody): Promise<void>;
  /** The binding, its mode, the declarations, the typed host, the calls and the landing (`verticalConnectorUploader`). */
  uploader(connection: Connection, scopeId: ScopeId): Promise<SourceUploadPrepared>;
  /**
   * §4.14: the install's (tenant, app) hourly cap on STARTS (`SourceInstallCap`): looked at before the
   * proof is redeemed, so a start refused for the install spends no proof, and counted once the person's
   * share admitted it. Later steps are not counted: they belong to an upload already started. Absent:
   * nothing is counted.
   */
  installCap?: SourceInstallCap;
  /**
   * §4.14: counts one start against the person's hourly share of the install, across all its scopes;
   * false when the share is used. The person is known only from the redemption, so it is asked after
   * it: a refused start has spent its proof, and its session is ended. It is not counted against the
   * install. Absent: nothing is counted.
   */
  withinPersonCap?(install: { tenantId: TenantId; vertical: string; person: string }): Promise<boolean>;
  /** The platform's clock, in milliseconds. */
  now(): number;
  /** A link the connector answered and the platform refused: the connector-fault counter (§4.6). Never handed the link. */
  linkRefused?(connection: Connection, why: string): void;
}

const CODE_OF: Record<SourceUploadRefusal, 'forbidden' | 'conflict' | 'not_found' | 'unavailable' | 'validation_failed'> = {
  source_write_refused: 'forbidden',
  source_upload_refused: 'forbidden',
  source_upload_expired: 'not_found',
  source_name_refused: 'validation_failed',
  source_upload_too_large: 'validation_failed',
  source_type_refused: 'validation_failed',
  source_item_exists: 'conflict',
  source_upload_incomplete: 'conflict',
  source_upload_folder_changed: 'conflict',
  source_disconnected: 'forbidden',
  source_presign_unsupported: 'conflict',
  source_item_gone: 'not_found',
  source_unreachable: 'unavailable',
  source_credential_refused: 'unavailable',
};

const SAID: Record<SourceUploadRefusal, string> = {
  // #4315: where uploads are allowed, and why a new key ended them, so nobody is left guessing.
  source_write_refused:
    "this folder is connected to read only. Uploads are allowed when the connection's key is entered on the platform's credential form, in the space the connection belongs to; a new key sets every folder of the connection back to read, a shared one's in other spaces included",
  source_upload_refused: 'source upload refused: the proof is not a live one this scope minted for this upload',
  source_upload_expired: 'the upload has ended, or passed its life; start it again',
  source_name_refused: 'the directory or the name is not one the platform writes',
  source_upload_too_large: 'the file is larger than this storage takes',
  source_type_refused: 'the file type is not one this app uploads',
  source_item_exists: 'a file of that name is already in the folder',
  source_upload_incomplete: 'what arrived is not the whole file; send the missing parts and complete again',
  source_upload_folder_changed: 'the upload completes only into the folder it was started for; it is still open, and may be aborted',
  source_disconnected: 'the storage connection is not live or not bound to this scope',
  source_presign_unsupported: "the storage's connector cannot take uploads from a browser",
  source_item_gone: 'the file did not land inside the connected folder',
  source_unreachable: 'the storage did not answer',
  source_credential_refused: "the storage refused the connection's credential; reconnect it",
};

/** The one refusal a reason is answered with: its code, its reason, a sentence naming nothing. */
export function sourceUploadRefusal(reason: SourceUploadRefusal) {
  return substratError(CODE_OF[reason], SAID[reason], { reason });
}

/** The reason for a connector's refusal of a step. */
function callReason(refused: SourceUploadCallRefusal): SourceUploadRefusal {
  switch (refused) {
    case 'exists':
      return SOURCE_UPLOAD_REASON.itemExists;
    case 'incomplete':
      return SOURCE_UPLOAD_REASON.uploadIncomplete;
    case 'credential':
      return SOURCE_READ_REASON.credentialRefused;
    case 'unsupported':
      return SOURCE_READ_REASON.presignUnsupported;
    default:
      return SOURCE_READ_REASON.unreachable;
  }
}

const hex = async (value: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** The platform's record of an open upload, or null when there is none for this scope. */
export async function readSourceUploadRecord(host: ScopeHost, connection: Connection, sessionId: string, scopeId: string): Promise<SourceUploadRecord | null> {
  const parsed = sourceUploadRecord.safeParse(await host.admin.getConnectorState(connection.id, sourceUploadRecordKey(sessionId), { tenantId: connection.tenantId }));
  return parsed.success && parsed.data.scopeId === scopeId ? parsed.data : null;
}

async function writeRecord(host: ScopeHost, connection: Connection, record: SourceUploadRecord | null, sessionId: string): Promise<void> {
  await host.admin.putConnectorState(connection.id, sourceUploadRecordKey(sessionId), record, { tenantId: connection.tenantId });
}

type Ready = Extract<SourceUploadPrepared, { ok: true }>;

/** The item id of `key` relative to the bound folder, as every other change of the binding names it. */
/** Whether `key` is under the binding's root prefix (any key, when the prefix is empty). */
function keyInsideRoot(root: FileSourceRoot, key: string): boolean {
  return root.prefix === '' || key.startsWith(`${root.prefix}/`);
}

function itemIdOf(root: FileSourceRoot, key: string): string {
  return root.prefix === '' ? key : key.slice(root.prefix.length + 1);
}

export async function relaySourceUpload<S extends SourceUploadStep>(
  host: ScopeHost,
  actor: PlatformActorId,
  step: S,
  body: unknown,
  options: SourceUploadRelayOptions,
): Promise<SourceUploadRelayResult<S>> {
  const parsed = sourceUploadRelayRequest[step].safeParse(body);
  if (!parsed.success) throw substratError('validation_failed', `invalid upload request: ${parsed.error.issues[0]?.path.join('.') || '(root)'}`);
  const input = parsed.data as { tenantId: TenantId; scopeId: ScopeId; proof: string; connectionId: string; sessionId: string } & Record<string, unknown>;
  const scope = await effectScope(host, actor, input, options);
  const at = { tenantId: input.tenantId, scopeId: input.scopeId };
  const connection = (await host.admin.listConnections(actor, { tenantId: scope.tenantId, vertical: scope.vertical })).find((c) => c.id === input.connectionId);
  // An unknown connection cannot match a row, so it is the proof's refusal, and spends nothing.
  if (!connection) throw sourceUploadRefusal(SOURCE_UPLOAD_REASON.uploadRefused);
  const install = { tenantId: scope.tenantId, vertical: scope.vertical };
  const installCap = step === 'start' ? options.installCap : undefined;
  if (installCap && !(await installCap.hasRoom(install))) {
    throw substratError('rate_limited', "this app's hourly count of uploads to the customer's storage is reached; ask again later");
  }
  const target = step === 'start' ? (input.target as SourceUploadRedeemBody['target']) : undefined;
  const redeemed = await options.redeem(at, {
    tenantId: input.tenantId,
    scopeId: input.scopeId,
    proof: input.proof,
    provider: connection.provider,
    connectionId: connection.id,
    sessionId: input.sessionId,
    step,
    ...(target ? { target } : {}),
  });
  if (!redeemed) throw sourceUploadRefusal(SOURCE_UPLOAD_REASON.uploadRefused);
  if (
    step === 'start' &&
    options.withinPersonCap &&
    !(await options.withinPersonCap({ ...install, person: redeemed.mintedBy }))
  ) {
    // The session ends with a reason a deployment already reads; the caller is told why.
    await options.settle(at, { scopeId: input.scopeId, sessionId: redeemed.sessionId, event: { kind: 'ended', outcome: SOURCE_UPLOAD_REASON.uploadRefused } });
    throw substratError('rate_limited', "one person's hourly share of uploads to the customer's storage for this app is used; ask again later");
  }
  if (installCap) {
    try {
      await installCap.count(install);
    } catch (e) {
      await options.settle(at, { scopeId: input.scopeId, sessionId: redeemed.sessionId, event: { kind: 'ended', outcome: SOURCE_UPLOAD_REASON.uploadRefused } });
      throw e;
    }
  }

  const settle = (event: SourceUploadSettleBody['event']) => options.settle(at, { scopeId: input.scopeId, sessionId: redeemed.sessionId, event });
  // A start's refusal ends its session; a later step's leaves it open for its record's expiry.
  const refuse = async (reason: SourceUploadRefusal, end = step === 'start'): Promise<never> => {
    if (end) await settle({ kind: 'ended', outcome: reason });
    throw sourceUploadRefusal(reason);
  };

  if (!sourceConnectionLive(connection) || !connectionUsableBy(scope.reach, scope.id, connection)) return refuse(SOURCE_READ_REASON.disconnected);
  if (!isVerticalConnectorProvider(connection.provider)) return refuse(SOURCE_READ_REASON.presignUnsupported);
  const prepared = await options.uploader(connection, scope.id);
  if (!prepared.ok) return refuse(prepared.why === 'disconnected' ? SOURCE_READ_REASON.disconnected : SOURCE_READ_REASON.presignUnsupported);
  if (step !== 'abort' && prepared.mode !== 'read-write') return refuse(SOURCE_UPLOAD_REASON.writeRefused);
  const root = fileSourceRoot.safeParse(prepared.binding.options.fileSourceRoot);
  if (!root.success) return refuse(SOURCE_READ_REASON.presignUnsupported);

  const run = { host, connection, prepared, root: root.data, redeemed, options, settle, refuse };
  if (step === 'start') return (await start(run, target!)) as SourceUploadRelayResult<S>;
  const record = await readSourceUploadRecord(host, connection, redeemed.sessionId, input.scopeId);
  if (!record) return refuse(SOURCE_UPLOAD_REASON.uploadExpired);
  switch (step) {
    case 'parts':
      return (await parts(run, record, input.parts as { number: number; sha256?: string }[])) as SourceUploadRelayResult<S>;
    case 'status':
      return (await status(run, record)) as SourceUploadRelayResult<S>;
    case 'complete':
      return (await complete(run, record, input.etags as { number: number; etag: string }[] | undefined, input.folder as SourceUploadFolder | undefined)) as SourceUploadRelayResult<S>;
    default:
      return (await abort(run, record)) as SourceUploadRelayResult<S>;
  }
}

interface Run {
  host: ScopeHost;
  connection: Connection;
  prepared: Ready;
  root: FileSourceRoot;
  redeemed: SourceUploadRedeemed;
  options: SourceUploadRelayOptions;
  settle(event: SourceUploadSettleBody['event']): Promise<void>;
  refuse(reason: SourceUploadRefusal, end?: boolean): Promise<never>;
}

/** A `HEAD` of `key`: the object there, or null; a refusal for a provider that did not answer as one. */
async function head(run: Run, key: string): Promise<ResolvedItem | null> {
  const asked = await run.prepared.call({ op: 'status', key, uploadId: null });
  if (!asked.ok) return run.refuse(SOURCE_READ_REASON.unreachable);
  const answer = asked.answer;
  if (!answer.ok) return run.refuse(callReason(answer.refused));
  if (!('single' in answer)) return run.refuse(SOURCE_READ_REASON.unreachable);
  return answer.single;
}

/** Abort what the provider started, best effort, before a refusal: nothing is left that nobody recorded. */
async function abortAtOnce(run: Run, key: string, uploadId: string | null): Promise<void> {
  if (uploadId === null) return;
  try {
    await run.prepared.call({ op: 'abort', key, uploadId });
  } catch {
    // The customer's lifecycle rule is the backstop for an abort that failed here.
  }
}

async function start(run: Run, target: NonNullable<SourceUploadRedeemBody['target']>): Promise<SourceUploadRelayResult<'start'>> {
  const { redeemed, prepared, root } = run;
  // §5.4: without conditional writes, never a single PUT, which would write the key before the last look.
  const plan = planSourceUpload(target.size, prepared.upload.limits, redeemed.maxBytes, { singlePut: prepared.upload.conditionalCreate });
  if ('refused' in plan) return run.refuse(SOURCE_UPLOAD_REASON.tooLarge);
  // `fail` takes the name or nothing; `rename` takes it when free, else the platform's own name (§5.4).
  let key = sourceUploadKey(root, target.directory, target.name);
  if (key === null) return run.refuse(SOURCE_UPLOAD_REASON.nameRefused);
  if ((await head(run, key)) !== null) {
    if (target.conflict === 'fail') return run.refuse(SOURCE_UPLOAD_REASON.itemExists);
    key = sourceUploadKey(root, target.directory, renamedSourceUploadName(target.name, redeemed.sessionId));
    if (key === null) return run.refuse(SOURCE_UPLOAD_REASON.nameRefused);
    if ((await head(run, key)) !== null) return run.refuse(SOURCE_UPLOAD_REASON.itemExists);
  }
  const started = await prepared.call({ op: 'start', key, size: target.size, contentType: target.contentType, plan: plan.plan });
  if (!started.ok) return run.refuse(SOURCE_READ_REASON.unreachable);
  if (!started.answer.ok) return run.refuse(callReason(started.answer.refused));
  const uploadId = started.answer.uploadId;
  // A multipart plan needs the provider's handle, and a single `PUT` has none.
  if ((plan.plan.kind === 'multipart') !== (uploadId !== null)) {
    await abortAtOnce(run, key, uploadId);
    return run.refuse(SOURCE_READ_REASON.unreachable);
  }
  const now = run.options.now();
  const startedAt = new Date(now).toISOString();
  const record: SourceUploadRecord = sourceUploadRecord.parse({
    sessionId: redeemed.sessionId,
    scopeId: prepared.binding.scopeId as ScopeId,
    key,
    uploadId,
    plan: plan.plan,
    size: target.size,
    contentType: target.contentType,
    startedAt,
    expiresAt: sourceUploadExpiry(startedAt, now),
    aborts: 0,
  });
  // The record first, then the session row (§5.1): an upload nobody recorded is aborted at once.
  try {
    await writeRecord(run.host, run.connection, record, record.sessionId);
  } catch {
    await abortAtOnce(run, key, uploadId);
    return run.refuse(SOURCE_READ_REASON.unreachable);
  }
  try {
    await run.settle({ kind: 'started', plan: plan.plan });
  } catch (e) {
    await abortAtOnce(run, key, uploadId);
    await writeRecord(run.host, run.connection, null, record.sessionId);
    throw e;
  }
  return { sessionId: record.sessionId, plan: plan.plan, expiresAt: record.expiresAt };
}

/** Any call moves an open upload's expiry on: 24 hours idle, never past 7 days from its start. */
async function touched(run: Run, record: SourceUploadRecord): Promise<void> {
  await writeRecord(run.host, run.connection, sourceUploadRecord.parse({ ...record, expiresAt: sourceUploadExpiry(record.startedAt, run.options.now()) }), record.sessionId);
}

async function parts(run: Run, record: SourceUploadRecord, asked: { number: number; sha256?: string }[]): Promise<SourceUploadRelayResult<'parts'>> {
  const { plan } = record;
  const count = plan.kind === 'single' ? 1 : plan.partCount;
  const numbers = new Set(asked.map((p) => p.number));
  if (numbers.size !== asked.length || asked.some((p) => p.number > count)) {
    throw substratError('validation_failed', 'the parts asked for are not parts of this upload, each once');
  }
  const sized = asked.map((p) => ({ ...p, size: plan.kind === 'single' ? record.size : sourceUploadPartSize(plan, record.size, p.number) }));
  const expiresInSeconds = SOURCE_LINK_MAX_TTL_SECONDS;
  // A single PUT always carries If-None-Match: it is planned only where the server takes the header
  // (§5.4), and one planned before a redeploy that dropped conditional writes fails loudly rather than
  // overwrite. A part never carries it.
  const ifNoneMatch = record.uploadId === null;
  const signed = await run.prepared.call({ op: 'parts', key: record.key, uploadId: record.uploadId, contentType: record.contentType, parts: sized, expiresInSeconds, ifNoneMatch });
  if (!signed.ok) return run.refuse(SOURCE_READ_REASON.unreachable);
  if (!signed.answer.ok) return run.refuse(callReason(signed.answer.refused));
  const links = signed.answer.parts;
  if (links.length !== sized.length || new Set(links.map((l) => l.number)).size !== links.length || links.some((l) => !numbers.has(l.number))) {
    return run.refuse(SOURCE_READ_REASON.unreachable);
  }
  const now = run.options.now();
  const answered = [];
  for (const link of links) {
    const part = sized.find((p) => p.number === link.number)!;
    const base = {
      typedHost: run.prepared.typedHost,
      urlStyle: run.prepared.presign.urlStyle,
      bucket: run.root.bucket,
      key: record.key,
      now,
      expiresInSeconds,
      answeredExpiresAt: link.expiresAt,
      ...(part.sha256 !== undefined ? { sha256: part.sha256 } : {}),
    };
    const judged =
      record.uploadId === null
        ? judgeSourceUploadLink(link.url, { ...base, kind: 'put', ifNoneMatch })
        : judgeSourceUploadLink(link.url, { ...base, kind: 'part', partNumber: link.number, uploadId: record.uploadId });
    if (!judged.ok) {
      run.options.linkRefused?.(run.connection, judged.why);
      return run.refuse(SOURCE_READ_REASON.unreachable);
    }
    const headers =
      record.uploadId === null
        ? sourceUploadLinkHeaders({ kind: 'put', contentLength: part.size, contentType: record.contentType, ifNoneMatch, ...(part.sha256 !== undefined ? { sha256: part.sha256 } : {}) })
        : sourceUploadLinkHeaders({ kind: 'part', contentLength: part.size, ...(part.sha256 !== undefined ? { sha256: part.sha256 } : {}) });
    answered.push({ number: link.number, url: link.url, expiresAt: judged.expiresAt, headers });
  }
  await touched(run, record);
  await run.settle({ kind: 'activity', partLinks: answered.length, resumed: false });
  return { links: answered.sort((a, b) => a.number - b.number) };
}

async function status(run: Run, record: SourceUploadRecord): Promise<SourceUploadRelayResult<'status'>> {
  let result: SourceUploadRelayResult<'status'>;
  if (record.plan.kind === 'single') {
    result = { kind: 'single', present: (await head(run, record.key)) !== null };
  } else {
    const listed = await listParts(run, record);
    const received = listed.map((p) => ({ number: p.number, size: p.size }));
    const have = new Set(listed.filter((p) => p.size === sourceUploadPartSize(record.plan as never, record.size, p.number)).map((p) => p.number));
    const missing = Array.from({ length: record.plan.partCount }, (_, i) => i + 1).filter((n) => !have.has(n));
    result = { kind: 'multipart', received, missing };
  }
  await touched(run, record);
  // A status read is how a dropped upload resumes: it is counted as one.
  await run.settle({ kind: 'activity', partLinks: 0, resumed: true });
  return result;
}

/** ListParts: what the provider says arrived, the only list a completion is made from (§5.7). */
async function listParts(run: Run, record: SourceUploadRecord): Promise<{ number: number; size: number; etag: string }[]> {
  const asked = await run.prepared.call({ op: 'status', key: record.key, uploadId: record.uploadId });
  if (!asked.ok) return run.refuse(SOURCE_READ_REASON.unreachable);
  const answer = asked.answer;
  if (!answer.ok) return run.refuse(callReason(answer.refused));
  if (!('parts' in answer)) return run.refuse(SOURCE_READ_REASON.unreachable);
  return answer.parts;
}

async function complete(run: Run, record: SourceUploadRecord, etags: { number: number; etag: string }[] | undefined, folder: SourceUploadFolder | undefined): Promise<SourceUploadRelayResult<'complete'>> {
  const { prepared } = run;
  // The upload completes only into the folder it was started for, judged before the provider is asked
  // (§5.3): the key stays inside the root the binding names now, and, when the app names the folder, it is
  // the key that folder builds. A refusal leaves the session open: nothing is aborted.
  if (!keyInsideRoot(run.root, record.key)) return run.refuse(SOURCE_UPLOAD_REASON.folderChanged);
  if (folder !== undefined) {
    const own = sourceUploadKey(run.root, folder.directory, folder.name);
    const renamed = sourceUploadKey(run.root, folder.directory, renamedSourceUploadName(folder.name, record.sessionId));
    if (record.key !== own && record.key !== renamed) return run.refuse(SOURCE_UPLOAD_REASON.folderChanged);
  }
  let resolved: ResolvedItem;
  if (record.plan.kind === 'single' || record.uploadId === null) {
    // The `PUT` itself was the write: a `HEAD` says whether the whole file is there.
    const there = await head(run, record.key);
    if (there === null || (there.size !== null && there.size !== record.size)) return run.refuse(SOURCE_UPLOAD_REASON.uploadIncomplete);
    resolved = there;
  } else {
    const listed = await listParts(run, record);
    if (sourceUploadPartsRefusal(record.plan, record.size, listed, etags) !== null) return run.refuse(SOURCE_UPLOAD_REASON.uploadIncomplete);
    // Without the provider's own condition, a second `HEAD` narrows the window; the connection's page states what is left (§11 Q3).
    if (!prepared.upload.conditionalCreate && (await head(run, record.key)) !== null) return run.refuse(SOURCE_UPLOAD_REASON.itemExists);
    const done = await prepared.call({
      op: 'complete',
      key: record.key,
      uploadId: record.uploadId,
      parts: [...listed].sort((a, b) => a.number - b.number).map((p) => ({ number: p.number, etag: p.etag })),
      ifNoneMatch: prepared.upload.conditionalCreate,
    });
    if (!done.ok) return run.refuse(SOURCE_READ_REASON.unreachable);
    if (!done.answer.ok) return run.refuse(callReason(done.answer.refused));
    resolved = done.answer.resolved;
  }
  const itemId = itemIdOf(run.root, record.key);
  // Judged inside the root again; outside it, nothing is landed and nothing is deleted (§5.11).
  const end = async (outcome: SourceUploadSettleBody['event']) => {
    await run.settle(outcome);
    await writeRecord(run.host, run.connection, null, record.sessionId);
  };
  if (resolved.path !== record.key || !resolvedInsideRoot(run.root, resolved, itemId)) {
    await end({ kind: 'ended', outcome: SOURCE_READ_REASON.itemGone });
    throw sourceUploadRefusal(SOURCE_READ_REASON.itemGone);
  }
  const size = resolved.size ?? record.size;
  try {
    await prepared.land({
      change: 'upsert',
      connectionId: run.connection.id,
      itemId,
      kind: 'file',
      path: itemId,
      name: itemId.slice(itemId.lastIndexOf('/') + 1),
      previousPath: null,
      size,
      contentType: resolved.contentType ?? record.contentType,
      lastModifiedAt: null,
      webUrl: null,
      content: 'at-source',
    });
  } catch {
    // The file is at the source; the binding's next sync lands it by the same itemId.
    await end({ kind: 'ended', outcome: SOURCE_READ_REASON.unreachable });
    throw sourceUploadRefusal(SOURCE_READ_REASON.unreachable);
  }
  await end({
    kind: 'ended',
    outcome: 'completed',
    finalSize: size,
    ...(resolved.etag !== null ? { etagHash: await hex(resolved.etag) } : {}),
    keyHash: await hex(record.key),
  });
  return { itemId };
}

async function abort(run: Run, record: SourceUploadRecord): Promise<SourceUploadRelayResult<'abort'>> {
  if (record.uploadId !== null) {
    const asked = await run.prepared.call({ op: 'abort', key: record.key, uploadId: record.uploadId });
    // A failed abort keeps its record, for the connection's alarm to retry.
    if (!asked.ok) return run.refuse(SOURCE_READ_REASON.unreachable);
    if (!asked.answer.ok) return run.refuse(callReason(asked.answer.refused));
  }
  // A single `PUT` started nothing to abort; an object it already wrote is left where it is.
  await run.settle({ kind: 'ended', outcome: 'aborted' });
  await writeRecord(run.host, run.connection, null, record.sessionId);
  return {};
}

// ─── Clean-up at expiry (§5.8, §12 step 12) ──────────────────────────────────────────────────────

export interface SourceUploadCleanUpDeps {
  host: ScopeHost;
  uploader(connection: Connection, scopeId: ScopeId): Promise<SourceUploadPrepared>;
  settle(scope: { tenantId: TenantId; scopeId: ScopeId }, body: SourceUploadSettleBody): Promise<void>;
  now(): number;
}

/**
 * How many alarms in a row may find an expired upload's binding or scope gone before the clean-up stops
 * asking: the upload is then settled `source_disconnected` and left to the customer's lifecycle rule.
 * More than one, since a deployment that cannot be resolved for a moment reads the same way.
 */
export const SOURCE_UPLOAD_GONE_ATTEMPTS = 3;

export interface SourceUploadCleanUp {
  /** Multipart uploads aborted, their sessions settled `expired`. */
  aborted: number;
  /** Single `PUT`s whose file is there: the next sync lands it, and the session is settled `landed-by-sync`. */
  landedBySync: number;
  /** Single `PUT`s that never wrote anything, settled `expired`. */
  expired: number;
  /** Aborts that failed: each keeps its record, and is retried at the next alarm. */
  failed: number;
  /**
   * Uploads whose binding or scope stayed gone for {@link SOURCE_UPLOAD_GONE_ATTEMPTS} alarms (an unbind or
   * an archive whose abort did not get through): settled `source_disconnected`, the record deleted, left to
   * the customer's lifecycle rule.
   */
  left: number;
}

/**
 * Abort the expired open uploads of ONE connection, from its own alarm (§5.8; K-69: work starts from
 * the owning object, not a walk over every tenant). Only the uploads the platform recorded are touched:
 * anything else in the bucket, the customer's own tools' uploads included, is left alone. No object is
 * ever deleted. A failed abort keeps its record and counts, for the next alarm to retry.
 */
export async function cleanUpExpiredSourceUploads(deps: SourceUploadCleanUpDeps, connection: Connection): Promise<SourceUploadCleanUp> {
  const out: SourceUploadCleanUp = { aborted: 0, landedBySync: 0, expired: 0, failed: 0, left: 0 };
  const rows = await deps.host.admin.listConnectorState(connection.id, SOURCE_UPLOAD_RECORD_PREFIX, { tenantId: connection.tenantId });
  const now = deps.now();
  for (const row of rows) {
    const parsed = sourceUploadRecord.safeParse(row.value);
    if (!parsed.success || Date.parse(parsed.data.expiresAt) > now) continue;
    const record = parsed.data;
    const failed = async () => {
      out.failed += 1;
      await writeRecord(deps.host, connection, { ...record, aborts: record.aborts + 1 }, record.sessionId);
    };
    let outcome: 'expired' | 'landed-by-sync' | typeof SOURCE_READ_REASON.disconnected;
    try {
      const prepared = await deps.uploader(connection, record.scopeId);
      if (!prepared.ok && (prepared.why !== 'disconnected' || record.aborts + 1 < SOURCE_UPLOAD_GONE_ATTEMPTS)) {
        await failed();
        continue;
      }
      if (!prepared.ok) {
        // The binding or the scope has stayed gone: nothing can abort through it any more.
        outcome = SOURCE_READ_REASON.disconnected;
        out.left += 1;
      } else if (record.uploadId !== null) {
        const asked = await prepared.call({ op: 'abort', key: record.key, uploadId: record.uploadId });
        if (!asked.ok || !asked.answer.ok) {
          await failed();
          continue;
        }
        outcome = 'expired';
        out.aborted += 1;
      } else {
        const asked = await prepared.call({ op: 'status', key: record.key, uploadId: null });
        if (!asked.ok || !asked.answer.ok || !('single' in asked.answer)) {
          await failed();
          continue;
        }
        outcome = asked.answer.single !== null ? 'landed-by-sync' : 'expired';
        if (outcome === 'landed-by-sync') out.landedBySync += 1;
        else out.expired += 1;
      }
    } catch {
      await failed();
      continue;
    }
    try {
      await deps.settle({ tenantId: connection.tenantId, scopeId: record.scopeId }, { scopeId: record.scopeId, sessionId: record.sessionId, event: { kind: 'ended', outcome } });
    } catch {
      // The provider's upload is gone; the scope's row reads as expired by its own clock.
    }
    await writeRecord(deps.host, connection, null, record.sessionId);
  }
  return out;
}

// ─── Abort before revoke, unbind, the switch to `read`, a team's delete and an app's archive (§5.8, §12 step 13) ───

/** The most provider calls one ending makes; every recorded upload past it is left or kept, unasked. */
export const SOURCE_UPLOAD_END_ABORTS = 20;
/** How long one ending's aborts may take, and then again its settlements. */
export const SOURCE_UPLOAD_END_MS = 5_000;

export interface SourceUploadEndDeps extends SourceUploadCleanUpDeps {
  /** Who lists the tenant's connections when the ending names none. */
  actor: PlatformActorId;
  /** Provider calls at most. Default {@link SOURCE_UPLOAD_END_ABORTS}. */
  maxAborts?: number;
  /** The bound on the aborts, and again on the settlements. Default {@link SOURCE_UPLOAD_END_MS}. */
  ms?: number;
}

export interface SourceUploadEnd {
  /** Uploads ended: multipart ones aborted at the provider, single `PUT`s with nothing to abort. Settled `aborted`. */
  aborted: number;
  /** Not aborted, and the platform will not be able to again: settled `source_disconnected`, left to the customer's lifecycle rule. */
  left: number;
  /** Not aborted while the credential and the binding stay (the switch to `read`): kept, made due, for the next alarm's clean-up. */
  kept: number;
}

/** Wait for `work` at most until `deadline`; past it, answer `late`. */
async function by<T>(deadline: Promise<'late'>, work: Promise<T>): Promise<T | 'late'> {
  return Promise.race([work, deadline]);
}

function deadlineIn(ms: number): { at: Promise<'late'>; clear(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const at = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), ms);
  });
  return { at, clear: () => timer !== undefined && clearTimeout(timer) };
}

/**
 * End the open uploads the platform recorded, before what lets it act on them goes (§5.8): a revoke
 * deletes the credential, an unbind the binding, a team's delete stops its connections opening, and an
 * app's archive stops its scope being served. `scopeId` narrows it to one scope's uploads.
 *
 * Only recorded uploads are touched, so nothing the customer's own tools started is. At most
 * `maxAborts` provider calls are made, all at once, and none still running after `ms` is waited for.
 * Each upload aborted (or a single `PUT`, which has nothing to abort) is settled `aborted` and its
 * record deleted. The rest: with `keep` (the switch to `read`, called once `read` is written so that no
 * upload starts between this listing and the write; the abort needs no `read-write`, and the credential
 * and the binding stay), the record is kept and made due, so the next alarm's clean-up retries it;
 * otherwise it is
 * settled `source_disconnected`, its record deleted, and counted as left to the customer's lifecycle
 * rule. No object is deleted. Never throws, and never inside a storage transaction: the caller's
 * change goes ahead whatever happened here.
 */
export async function endSourceUploads(
  deps: SourceUploadEndDeps,
  ending: { tenantId: TenantId; connectionId?: string; scopeId?: ScopeId; keep?: boolean },
): Promise<SourceUploadEnd> {
  const out: SourceUploadEnd = { aborted: 0, left: 0, kept: 0 };
  const ms = deps.ms ?? SOURCE_UPLOAD_END_MS;
  const open: { connection: Connection; record: SourceUploadRecord }[] = [];
  try {
    const connections = (await deps.host.admin.listConnections(deps.actor, { tenantId: ending.tenantId })).filter(
      (c) => sourceConnectionLive(c) && isVerticalConnectorProvider(c.provider) && (ending.connectionId === undefined || c.id === ending.connectionId),
    );
    for (const connection of connections) {
      for (const row of await deps.host.admin.listConnectorState(connection.id, SOURCE_UPLOAD_RECORD_PREFIX, { tenantId: connection.tenantId })) {
        const parsed = sourceUploadRecord.safeParse(row.value);
        if (parsed.success && (ending.scopeId === undefined || parsed.data.scopeId === ending.scopeId)) open.push({ connection, record: parsed.data });
      }
    }
  } catch {
    return out; // Nothing could be read, so nothing is known to end; the records stay as they were.
  }
  if (open.length === 0) return out;

  // The aborts: one preparation per (connection, scope), one provider call per multipart upload, all at once.
  const aborts = deadlineIn(ms);
  const prepared = new Map<string, Promise<SourceUploadPrepared>>();
  const prepare = (connection: Connection, scopeId: ScopeId) => {
    const key = `${connection.id}\n${scopeId}`;
    if (!prepared.has(key)) prepared.set(key, deps.uploader(connection, scopeId));
    return prepared.get(key)!;
  };
  let calls = 0;
  const maxAborts = deps.maxAborts ?? SOURCE_UPLOAD_END_ABORTS;
  const ended = await Promise.all(
    open.map(async ({ connection, record }) => {
      if (record.uploadId === null) return true; // A single `PUT` started nothing to abort.
      if (calls >= maxAborts) return false;
      calls += 1;
      const uploadId = record.uploadId;
      try {
        const asked = await by(
          aborts.at,
          prepare(connection, record.scopeId).then((p) => (p.ok ? p.call({ op: 'abort', key: record.key, uploadId }) : { ok: false as const })),
        );
        return asked !== 'late' && asked.ok && asked.answer.ok;
      } catch {
        return false;
      }
    }),
  );
  aborts.clear();

  // The settlements and the records, bounded again: the scope's deployment may be as slow as the provider.
  const settlements = deadlineIn(ms);
  const now = new Date(deps.now()).toISOString();
  await by(
    settlements.at,
    Promise.allSettled(
      open.map(async ({ connection, record }, i) => {
        const keep = !ended[i] && ending.keep === true;
        if (ended[i]) out.aborted += 1;
        else if (keep) out.kept += 1;
        else out.left += 1;
        if (keep) {
          await writeRecord(deps.host, connection, sourceUploadRecord.parse({ ...record, expiresAt: now, aborts: record.aborts + 1 }), record.sessionId);
          return;
        }
        const outcome = ended[i] ? ('aborted' as const) : SOURCE_READ_REASON.disconnected;
        await deps
          .settle({ tenantId: connection.tenantId, scopeId: record.scopeId }, { scopeId: record.scopeId, sessionId: record.sessionId, event: { kind: 'ended', outcome } })
          .catch(() => undefined); // The scope's row reads as expired by its own clock.
        await writeRecord(deps.host, connection, null, record.sessionId);
      }),
    ),
  );
  settlements.clear();
  return out;
}
