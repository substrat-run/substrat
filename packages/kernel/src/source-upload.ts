import {
  SOURCE_UPLOAD_IDLE_SECONDS,
  SOURCE_UPLOAD_MAX_BYTES,
  SOURCE_UPLOAD_MAX_LIFE_SECONDS,
  SOURCE_UPLOAD_COMPLETE_ATTEMPTS_PER_SESSION,
  SOURCE_UPLOAD_STATUS_CALLS_PER_SESSION,
  sourceUploadPartsCallCeiling,
  SOURCE_UPLOAD_OPEN_BYTES_PER_PERSON,
  SOURCE_UPLOAD_PROOF_PREFIX,
  SOURCE_UPLOAD_PROOF_TTL_SECONDS,
  SOURCE_UPLOAD_REASON,
  SOURCE_UPLOAD_RETENTION_DAYS,
  SOURCE_UPLOADS_OPEN_PER_PERSON,
  isSourceUploadProofShape,
  sourceUploadConflict,
  sourceUploadContinueStep,
  sourceUploadNameRefusal,
  sourceUploadPlan,
  sourceUploadSettleBody,
  substratError,
  type CheckSubject,
  type Decision,
  type EntityRef,
  type Instant,
  type PermissionKey,
  type SourceUploadConflict,
  type SourceUploadContinueStep,
  type SourceUploadPlan,
  type SourceUploadProof,
  type SourceUploadRedeemed,
  type SourceUploadSettleBody,
  type SourceUploadStep,
  type SourceUploadTarget,
} from '@substrat-run/contracts';
import { toBase64url } from './base64url.js';
import { capabilityTokenHash } from './capability.js';
import { assertAllowed } from './permission-checker.js';
import type { ScopedSql } from './scope-host.js';
import { isActiveContentType, isMediaTypeEssence, normalizeUploadMediaType, uploadContentTypeAllowed } from './upload-link.js';
import { ulid } from './ulid.js';

/**
 * The kernel half of presigned uploads to a file source (#4315, `docs/rfc/source-item-presign.md`
 * §5.3, §5.5, §5.10), written once for both adapters, beside `source-read.ts`.
 *
 * **A session, and a proof per call.** `ctx.sourceItems.mintUpload` checks the key the app declared for
 * that provider's writes (`sourceWrites`) on the app's entity, as the caller, and opens a session row
 * (the upload's one audit row) with a single-use proof of its `start`. Every later call (the part
 * links, the status after a dropped connection, the completion, an abort) is a fresh proof,
 * `ctx.sourceItems.continueUpload(sessionId, step)`, minted in an operation that checks the key again.
 * Only the session's minter may continue it; an abort is admitted to any holder of the write key too.
 * There is no long-lived upload secret.
 *
 * **Who may mint:** as for a read, a person's own call, in a browser. Each other caller is refused
 * `forbidden`, reason `source_link_delegation`.
 *
 * **The redemption.** The platform redeems each proof in this scope (`/internal/source-upload/redeem`)
 * before it asks the provider anything: a row of this scope, for the provider, connection, session and
 * step it was asked about (a start also for the same directory, name, size, type and conflict rule),
 * unexpired and unspent, on a session that is still open, and whose minter still passes the declared
 * key on the entity, checked again now. One answer for every refusal: `forbidden`, reason
 * `source_upload_refused`.
 *
 * **The row never holds a key, a name or a link** (§5.10): the start's directory and name are kept as
 * one SHA-256, and a completion records the SHA-256 of the key and of the etag the platform sends.
 * Proofs are spent and deleted once expired; they are not further audit rows. Sessions are kept
 * {@link SOURCE_UPLOAD_RETENTION_DAYS} days from their start (§11 Q5), and each mint deletes older ones.
 *
 * **What the scope does not do.** It never calls a provider, and never expires a session by itself:
 * the platform, which holds the open-upload record and the credential, aborts and settles it (§5.8).
 * A session past its life is refused here whatever its row says.
 */

declare const crypto: {
  getRandomValues<T extends Uint8Array>(array: T): T;
};

/** How many uploads one person may start in a minute, in one scope (§4.14): a burst, as for reads. */
export const SOURCE_UPLOAD_STARTS_PER_PERSON_PER_MINUTE = 60;
/** One person's share of an hour of upload starts, in one scope (§4.14): a fifth of the install's line. */
export const SOURCE_UPLOAD_STARTS_PER_PERSON_PER_HOUR = 1000;

export const SOURCE_UPLOAD_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_source_uploads (
    -- The session id: not a secret. It survives a reload; only its minter continues it.
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    -- The app's entity the file goes under, on which the declared write key is checked.
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    -- The person whose operation started the upload, and the only one who may continue it.
    minted_by TEXT NOT NULL,
    -- SHA-256 hex of the start's [directory, name]. Never kept as text: a name is often personal data.
    target_hash TEXT NOT NULL,
    -- 'fail' or 'rename' (§5.4). No 'replace' in v1.
    conflict TEXT NOT NULL,
    -- The declared size and type, and the declaration's ceiling at the mint.
    size INTEGER NOT NULL,
    content_type TEXT NOT NULL,
    max_bytes INTEGER NOT NULL,
    -- 'minted' (the start not yet made), 'open' (the provider's upload exists), 'ended'.
    status TEXT NOT NULL,
    -- The platform's plan, as JSON, once started: a single PUT or the parts.
    plan TEXT,
    started_at TEXT NOT NULL,
    opened_at TEXT,
    last_active_at TEXT NOT NULL,
    -- A minted session lives as long as its start proof; an open one 24 hours past its last call and
    -- 7 days past its opening, whichever comes first.
    expires_at TEXT NOT NULL,
    ended_at TEXT,
    -- 'completed', 'aborted', 'expired', 'landed-by-sync', or a refusal's reason; null until ended.
    outcome TEXT,
    -- On completion: the final size, and the SHA-256 of the etag and of the key the platform wrote.
    final_size INTEGER,
    etag_hash TEXT,
    key_hash TEXT,
    part_links INTEGER NOT NULL DEFAULT 0,
    resumes INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS _substrat_source_uploads_started
    ON _substrat_source_uploads (started_at);
  CREATE INDEX IF NOT EXISTS _substrat_source_uploads_minter
    ON _substrat_source_uploads (minted_by, status);
  CREATE TABLE IF NOT EXISTS _substrat_source_upload_proofs (
    id TEXT PRIMARY KEY,
    -- SHA-256 hex of the proof's secret. The secret itself is stored NOWHERE.
    token_hash TEXT NOT NULL UNIQUE,
    session_id TEXT NOT NULL,
    -- 'start', 'parts', 'status', 'complete' or 'abort'.
    step TEXT NOT NULL,
    -- Whose operation minted it: the session's minter, or a holder of the write key aborting it.
    minted_by TEXT NOT NULL,
    minted_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    -- Set by the one redemption. A spent proof is refused like an unknown one.
    redeemed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS _substrat_source_upload_proofs_expires
    ON _substrat_source_upload_proofs (expires_at);
`;

/** The tables `SOURCE_UPLOAD_DDL` builds — what a copy of a scope leaves behind. */
export const SOURCE_UPLOAD_TABLE_NAMES = ['_substrat_source_uploads', '_substrat_source_upload_proofs'] as const;

/** Which key uploads to a provider's storage, on which entity type, how large and which types: a module's `sourceWrites` entry. */
export interface SourceWritePolicy {
  permission: PermissionKey;
  entityType: string;
  maxBytes: number;
  /** K-54's allowlist, or `null` for any well-formed type that is not active. */
  contentTypes: readonly string[] | null;
}

/** What `ctx.sourceItems.mintUpload` takes. */
export interface SourceUploadMintInput extends SourceUploadTarget {
  /** The connector's provider, `<namespace>.<name>`, as `sourceWrites` names it. */
  provider: string;
  /** The connection whose binding the file goes into. Compared again by the platform. */
  connectionId: string;
  /** The app's own entity the file goes under, on which the declared key is checked. */
  entity: EntityRef;
}

/** What the mint and the continue need: the operation's own seams, and the app's declared source writes. */
export interface SourceUploadVerbDeps {
  sql: ScopedSql;
  subject: CheckSubject;
  consumer: boolean;
  throughAgent: boolean;
  now: Instant;
  check: (permission: PermissionKey, entity?: EntityRef) => Promise<Decision>;
  assertWrites: (verb: string) => void;
  minted: string[];
  writeOf: (provider: string) => SourceWritePolicy | undefined;
}

const MINT = 'ctx.sourceItems.mintUpload';
const CONTINUE = 'ctx.sourceItems.continueUpload';
const DAY_MS = 24 * 60 * 60 * 1000;
const at = (ms: number) => new Date(ms).toISOString();

function mintSecret(): string {
  return SOURCE_UPLOAD_PROOF_PREFIX + toBase64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** The one hash a start's directory and name are kept as, at the mint and at the redemption. */
const targetHash = (directory: string, name: string) => capabilityTokenHash(JSON.stringify([directory, name]));

function refuseDelegation(verb: string, deps: Pick<SourceUploadVerbDeps, 'consumer' | 'subject' | 'throughAgent'>): void {
  const no = (why: string) =>
    substratError('forbidden', `${verb}: ${why}. Only a person's own call, in a browser, may upload a file to its source.`, { reason: 'source_link_delegation' });
  if (deps.consumer) throw no("a consumer's checks allow unconditionally");
  if (deps.subject.kind !== 'principal') throw no(`a ${deps.subject.kind} has no person behind it`);
  if (deps.throughAgent) throw no('this call came through the MCP surface, so the link would reach an agent');
}

/** Is `type` (normalised) one a declaration admits? K-54's rule; with no list, any essence that is not active. */
export function sourceWriteTypeAdmitted(policy: Pick<SourceWritePolicy, 'contentTypes'>, type: string): boolean {
  const t = normalizeUploadMediaType(type);
  if (policy.contentTypes !== null) return uploadContentTypeAllowed(policy.contentTypes, t);
  return isMediaTypeEssence(t) && !isActiveContentType(t);
}

async function writeProof(deps: SourceUploadVerbDeps, sessionId: string, step: SourceUploadStep): Promise<{ secret: string; expiresAt: string }> {
  const now = Date.parse(deps.now);
  // Spent or not, an expired proof redeems nothing (redemption checks `expires_at`). It is deleted at the
  // next mint, unless its session is still live: those rows are what the per-session ceiling counts, so
  // they stay until the session ends (`settleSourceUpload` deletes them) or expires.
  deps.sql.exec(
    `DELETE FROM _substrat_source_upload_proofs
      WHERE expires_at < ? AND NOT EXISTS (
        SELECT 1 FROM _substrat_source_uploads s
         WHERE s.id = _substrat_source_upload_proofs.session_id AND s.status IN ('minted', 'open') AND s.expires_at > ?)`,
    [deps.now, deps.now],
  );
  const secret = mintSecret();
  const expiresAt = at(now + SOURCE_UPLOAD_PROOF_TTL_SECONDS * 1000);
  deps.sql.exec(
    `INSERT INTO _substrat_source_upload_proofs (id, token_hash, session_id, step, minted_by, minted_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [ulid(), await capabilityTokenHash(secret), sessionId, step, deps.subject.id, deps.now, expiresAt],
  );
  deps.minted.push(secret);
  return { secret, expiresAt };
}

/** `ctx.sourceItems.mintUpload`: check the declared write key on the entity, open a session, and prove its start. See the file header. */
export async function mintSourceUpload(deps: SourceUploadVerbDeps, raw: SourceUploadMintInput): Promise<SourceUploadProof> {
  deps.assertWrites(MINT);
  refuseDelegation(MINT, deps);
  const input = raw ?? ({} as SourceUploadMintInput);
  if (typeof input.provider !== 'string' || typeof input.connectionId !== 'string' || input.connectionId.length === 0 || input.connectionId.length > 64) {
    throw substratError('validation_failed', `${MINT}: name the provider and the connection the file goes to`);
  }
  if (!input.entity || typeof input.entity.entityType !== 'string' || typeof input.entity.entityId !== 'string') {
    throw substratError('validation_failed', `${MINT}: name the app's entity the file goes under, as { entityType, entityId }`);
  }
  const conflict = sourceUploadConflict.safeParse(input.conflict);
  if (!conflict.success) throw substratError('validation_failed', `${MINT}: conflict is 'fail' or 'rename'; there is no silent overwrite`);
  const grammar = sourceUploadNameRefusal(input.directory, input.name, conflict.data);
  if (grammar !== null) {
    throw substratError('validation_failed', `${MINT}: the directory and name are not ones the platform writes (${grammar})`, { reason: SOURCE_UPLOAD_REASON.nameRefused });
  }
  if (!Number.isSafeInteger(input.size) || input.size < 0) throw substratError('validation_failed', `${MINT}: size is the file's length in bytes`);
  const policy = deps.writeOf(input.provider);
  if (!policy) {
    throw substratError('forbidden', `${MINT}: no registered module declares which key uploads to '${input.provider}'. Declare it in a manifest's sourceWrites.`, {
      reason: SOURCE_UPLOAD_REASON.writeRefused,
    });
  }
  if (input.entity.entityType !== policy.entityType) {
    throw substratError('validation_failed', `${MINT}: '${input.provider}' uploads go under '${policy.entityType}' entities, not '${input.entity.entityType}'`);
  }
  const ceiling = Math.min(policy.maxBytes, SOURCE_UPLOAD_MAX_BYTES);
  if (input.size > ceiling) {
    throw substratError('validation_failed', `${MINT}: the file is larger than the ${ceiling} bytes '${input.provider}' uploads take`, { reason: SOURCE_UPLOAD_REASON.tooLarge });
  }
  if (typeof input.contentType !== 'string' || !sourceWriteTypeAdmitted(policy, input.contentType)) {
    throw substratError('validation_failed', `${MINT}: the declared type is not one '${input.provider}' uploads admit (an active type only by an exact entry)`, {
      reason: SOURCE_UPLOAD_REASON.typeRefused,
    });
  }
  // Delegation, never elevation: the declared key, on the app's entity, as the caller.
  assertAllowed(await deps.check(policy.permission, input.entity));

  const minter = deps.subject.id;
  const now = Date.parse(deps.now);
  // Retention (§11 Q5): a session lives at most 7 days, so one started 90 days ago has long ended.
  deps.sql.exec('DELETE FROM _substrat_source_uploads WHERE started_at < ?', [at(now - SOURCE_UPLOAD_RETENTION_DAYS * DAY_MS)]);
  // Starts, ended or not, from the same rows: the minute's burst and the hour's share.
  const started = deps.sql.query<{ minute: number | null; hour: number }>(
    `SELECT SUM(CASE WHEN started_at > ? THEN 1 ELSE 0 END) AS minute, COUNT(*) AS hour
       FROM _substrat_source_uploads WHERE minted_by = ? AND started_at > ?`,
    [at(now - 60_000), minter, at(now - 60 * 60_000)],
  )[0];
  if ((started?.minute ?? 0) >= SOURCE_UPLOAD_STARTS_PER_PERSON_PER_MINUTE) {
    throw substratError('rate_limited', `${MINT}: more than ${SOURCE_UPLOAD_STARTS_PER_PERSON_PER_MINUTE} uploads a minute for one person; ask again shortly`);
  }
  if ((started?.hour ?? 0) >= SOURCE_UPLOAD_STARTS_PER_PERSON_PER_HOUR) {
    throw substratError('rate_limited', `${MINT}: more than ${SOURCE_UPLOAD_STARTS_PER_PERSON_PER_HOUR} uploads an hour for one person; ask again later`);
  }
  const open = deps.sql.query<{ n: number; bytes: number | null }>(
    `SELECT COUNT(*) AS n, SUM(size) AS bytes FROM _substrat_source_uploads
      WHERE minted_by = ? AND status IN ('minted', 'open') AND expires_at > ?`,
    [minter, deps.now],
  )[0] ?? { n: 0, bytes: 0 };
  if (open.n >= SOURCE_UPLOADS_OPEN_PER_PERSON) {
    throw substratError('rate_limited', `${MINT}: one person may hold ${SOURCE_UPLOADS_OPEN_PER_PERSON} open uploads in a scope; finish or abort one first`);
  }
  if ((open.bytes ?? 0) + input.size > SOURCE_UPLOAD_OPEN_BYTES_PER_PERSON) {
    throw substratError('rate_limited', `${MINT}: one person's open uploads may declare at most ${SOURCE_UPLOAD_OPEN_BYTES_PER_PERSON} bytes in a scope; finish or abort one first`);
  }

  const contentType = normalizeUploadMediaType(input.contentType);
  const sessionId = ulid();
  deps.sql.exec(
    `INSERT INTO _substrat_source_uploads
       (id, provider, connection_id, entity_type, entity_id, minted_by, target_hash, conflict, size, content_type, max_bytes,
        status, started_at, last_active_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'minted', ?, ?, ?)`,
    [
      sessionId,
      input.provider,
      input.connectionId,
      input.entity.entityType,
      input.entity.entityId,
      minter,
      await targetHash(input.directory, input.name),
      conflict.data,
      input.size,
      contentType,
      ceiling,
      deps.now,
      deps.now,
      at(now + SOURCE_UPLOAD_PROOF_TTL_SECONDS * 1000),
    ],
  );
  const { secret, expiresAt } = await writeProof(deps, sessionId, 'start');
  return {
    proof: secret,
    sessionId,
    step: 'start',
    provider: input.provider,
    connectionId: input.connectionId,
    entity: { entityType: input.entity.entityType, entityId: input.entity.entityId } as SourceUploadProof['entity'],
    target: { directory: input.directory, name: input.name, size: input.size, contentType, conflict: conflict.data },
    expiresAt,
  };
}

interface SessionRow {
  id: string;
  provider: string;
  connection_id: string;
  entity_type: string;
  entity_id: string;
  minted_by: string;
  target_hash: string;
  conflict: SourceUploadConflict;
  size: number;
  content_type: string;
  max_bytes: number;
  status: 'minted' | 'open' | 'ended';
  plan: string | null;
  opened_at: string | null;
  expires_at: string;
}

const SESSION_COLUMNS =
  'id, provider, connection_id, entity_type, entity_id, minted_by, target_hash, conflict, size, content_type, max_bytes, status, plan, opened_at, expires_at';

/**
 * `ctx.sourceItems.continueUpload`: prove one later call of an open session (§5.3). The caller must be
 * the session's minter, or, for an abort, hold the write key; either way the key is checked again on
 * the session's entity, as the caller.
 */
export async function continueSourceUpload(deps: SourceUploadVerbDeps, sessionId: string, rawStep: SourceUploadContinueStep): Promise<SourceUploadProof> {
  deps.assertWrites(CONTINUE);
  refuseDelegation(CONTINUE, deps);
  const step = sourceUploadContinueStep.safeParse(rawStep);
  if (!step.success) throw substratError('validation_failed', `${CONTINUE}: the step is 'parts', 'status', 'complete' or 'abort'`);
  const refused = () => substratError('forbidden', `${CONTINUE}: no upload of yours by that id`, { reason: SOURCE_UPLOAD_REASON.uploadRefused });
  if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 64) throw refused();
  const row = deps.sql.query<SessionRow>(`SELECT ${SESSION_COLUMNS} FROM _substrat_source_uploads WHERE id = ?`, [sessionId])[0];
  if (!row) throw refused();
  const policy = deps.writeOf(row.provider);
  if (!policy || policy.entityType !== row.entity_type) {
    throw substratError('forbidden', `${CONTINUE}: no registered module declares which key uploads to '${row.provider}' any longer`, { reason: SOURCE_UPLOAD_REASON.writeRefused });
  }
  if (row.status !== 'open' || row.expires_at <= deps.now) {
    throw substratError('not_found', `${CONTINUE}: that upload has ended; start it again`, { reason: SOURCE_UPLOAD_REASON.uploadExpired });
  }
  if (row.minted_by !== deps.subject.id && step.data !== 'abort') throw refused();
  const entity = { entityType: row.entity_type, entityId: row.entity_id } as EntityRef;
  assertAllowed(await deps.check(policy.permission, entity));
  // A ceiling on one session's later steps (§4.14), reserved here: the proofs already minted for the
  // session count, in the transaction that writes this one, whether or not they were redeemed or
  // settled, so proofs minted in parallel cannot pass it. Aborting is never limited.
  const ceiling =
    step.data === 'parts' && row.plan !== null
      ? (() => {
          const plan = sourceUploadPlan.parse(JSON.parse(row.plan) as unknown);
          return sourceUploadPartsCallCeiling(plan.kind === 'single' ? 1 : plan.partCount);
        })()
      : step.data === 'status'
        ? SOURCE_UPLOAD_STATUS_CALLS_PER_SESSION
        : step.data === 'complete'
          ? SOURCE_UPLOAD_COMPLETE_ATTEMPTS_PER_SESSION
          : null;
  if (ceiling !== null) {
    const minted = deps.sql.query<{ n: number }>('SELECT COUNT(*) AS n FROM _substrat_source_upload_proofs WHERE session_id = ? AND step = ?', [row.id, step.data])[0]?.n ?? 0;
    if (minted >= ceiling) {
      throw substratError('rate_limited', `${CONTINUE}: this upload has been given ${minted} '${step.data}' proofs, its limit; abort it and start it again`);
    }
  }
  const { secret, expiresAt } = await writeProof(deps, row.id, step.data);
  return { proof: secret, sessionId: row.id, step: step.data, provider: row.provider, connectionId: row.connection_id, entity, expiresAt };
}

/** One answer for every refused redemption, so a wrong proof says nothing about which part was wrong. */
export const sourceUploadRefused = () =>
  substratError('forbidden', 'source upload refused: it carries no live proof an operation minted for this step of this upload', {
    reason: SOURCE_UPLOAD_REASON.uploadRefused,
  });

/** What redemption needs: as a read's, with the declared writes. */
export interface SourceUploadRedeemDeps {
  sql: ScopedSql;
  now: Instant;
  queue<T>(work: () => Promise<T> | T): Promise<T>;
  writeOf: (provider: string) => SourceWritePolicy | undefined;
  checkAs: (principal: string, permission: PermissionKey, entity: EntityRef) => Promise<boolean>;
}

/** What a redemption must find the rows bound to. */
export interface SourceUploadRedeemExpect {
  provider: string;
  connectionId: string;
  sessionId: string;
  step: SourceUploadStep;
  target?: SourceUploadTarget;
}

/** When an open session expires after a call at `nowMs`: 24 hours idle, and never past 7 days from its opening. */
const openExpiry = (nowMs: number, openedAt: string) => at(Math.min(nowMs + SOURCE_UPLOAD_IDLE_SECONDS * 1000, Date.parse(openedAt) + SOURCE_UPLOAD_MAX_LIFE_SECONDS * 1000));

/**
 * Spend an upload proof for the platform, outside any operation. Refuses (one answer) unless the proof
 * names a row of this scope for the step, the session, the provider and the connection, unexpired and
 * unspent, on a session still awaiting its start (a start, for the same target) or still open (every
 * other step), and its minter still passes the declared key on the session's entity. The proof is spent
 * on the scope's queue before the key is checked; a later step's spend counts as the session's
 * activity. A start refused by the check ends its session `source_upload_refused`; an open session is
 * left open, since the provider's upload exists and only the platform can abort it.
 */
export async function redeemSourceUpload(deps: SourceUploadRedeemDeps, secret: unknown, expect: SourceUploadRedeemExpect): Promise<SourceUploadRedeemed> {
  if (!isSourceUploadProofShape(secret)) throw sourceUploadRefused();
  const tokenHash = await capabilityTokenHash(secret);
  const wantTarget = expect.step === 'start' && expect.target ? await targetHash(expect.target.directory, expect.target.name) : null;
  const found = await deps.queue(() => {
    const proof = deps.sql.query<{ id: string; session_id: string; step: string; minted_by: string; expires_at: string; redeemed_at: string | null }>(
      'SELECT id, session_id, step, minted_by, expires_at, redeemed_at FROM _substrat_source_upload_proofs WHERE token_hash = ?',
      [tokenHash],
    )[0];
    if (!proof || proof.session_id !== expect.sessionId || proof.step !== expect.step || proof.redeemed_at !== null || proof.expires_at <= deps.now) {
      throw sourceUploadRefused();
    }
    const session = deps.sql.query<SessionRow>(`SELECT ${SESSION_COLUMNS} FROM _substrat_source_uploads WHERE id = ?`, [proof.session_id])[0];
    if (!session || session.provider !== expect.provider || session.connection_id !== expect.connectionId || session.expires_at <= deps.now) throw sourceUploadRefused();
    if (expect.step === 'start') {
      const t = expect.target;
      if (
        session.status !== 'minted' ||
        !t ||
        wantTarget !== session.target_hash ||
        t.size !== session.size ||
        normalizeUploadMediaType(t.contentType) !== session.content_type ||
        t.conflict !== session.conflict
      ) {
        throw sourceUploadRefused();
      }
    } else if (session.status !== 'open' || session.opened_at === null) {
      throw sourceUploadRefused();
    }
    // Only an abort may be proved by someone other than the person who started the upload (§5.3). The
    // continue verb already refuses to mint any other step for them; this holds the same line at
    // redemption, so a proof minted through another path still cannot move someone else's upload on.
    if (expect.step !== 'abort' && proof.minted_by !== session.minted_by) throw sourceUploadRefused();
    // The row the UPDATE returns, not `changes`: a Durable Object counts a trigger's writes in it too.
    const spent = deps.sql.query<{ id: string }>(
      'UPDATE _substrat_source_upload_proofs SET redeemed_at = ? WHERE id = ? AND redeemed_at IS NULL RETURNING id',
      [deps.now, proof.id],
    );
    if (spent.length !== 1) throw sourceUploadRefused();
    if (expect.step !== 'start') {
      deps.sql.exec(`UPDATE _substrat_source_uploads SET last_active_at = ?, expires_at = ? WHERE id = ? AND status = 'open'`, [
        deps.now,
        openExpiry(Date.parse(deps.now), session.opened_at!),
        session.id,
      ]);
    }
    return { proof, session };
  });
  const { proof, session } = found;
  const entity = { entityType: session.entity_type, entityId: session.entity_id } as EntityRef;
  const policy = deps.writeOf(session.provider);
  const holds = policy !== undefined && policy.entityType === session.entity_type && (await deps.checkAs(proof.minted_by, policy.permission, entity));
  if (!holds) {
    if (expect.step === 'start') {
      await deps.queue(() => settleSourceUpload(deps, session.id, { kind: 'ended', outcome: SOURCE_UPLOAD_REASON.uploadRefused }));
    }
    throw sourceUploadRefused();
  }
  return {
    sessionId: session.id,
    step: expect.step,
    mintedBy: proof.minted_by,
    sessionMintedBy: session.minted_by,
    entity,
    size: session.size,
    contentType: session.content_type,
    conflict: session.conflict,
    maxBytes: session.max_bytes,
    plan: session.plan === null ? null : sourceUploadPlan.parse(JSON.parse(session.plan) as unknown),
  };
}

/**
 * Move a session on for the platform (§5.10), once per transition, never rewriting history:
 *
 * - `started` opens a session whose start proof was redeemed, with the platform's plan;
 * - `activity` counts part links and resumes on an open session;
 * - `ended` settles a minted or open session with its outcome; `completed` only an open one, with the
 *   final size and the hashes the platform sends.
 *
 * Answers whether the row moved: `false` for a transition its state does not admit.
 */
export function settleSourceUpload(deps: { sql: ScopedSql; now: Instant }, sessionId: string, raw: SourceUploadSettleBody['event']): boolean {
  const event = sourceUploadSettleBody.shape.event.parse(raw);
  const nowMs = Date.parse(deps.now);
  if (event.kind === 'started') {
    const plan: SourceUploadPlan = event.plan;
    return (
      deps.sql.query<{ id: string }>(
        `UPDATE _substrat_source_uploads SET status = 'open', plan = ?, opened_at = ?, last_active_at = ?, expires_at = ?
          WHERE id = ? AND status = 'minted' AND EXISTS (
            SELECT 1 FROM _substrat_source_upload_proofs p
             WHERE p.session_id = _substrat_source_uploads.id AND p.step = 'start' AND p.redeemed_at IS NOT NULL)
          RETURNING id`,
        [JSON.stringify(plan), deps.now, deps.now, openExpiry(nowMs, deps.now), sessionId],
      ).length === 1
    );
  }
  if (event.kind === 'activity') {
    return (
      deps.sql.query<{ id: string }>(
        `UPDATE _substrat_source_uploads SET part_links = part_links + ?, resumes = resumes + ?, last_active_at = ?
          WHERE id = ? AND status = 'open' RETURNING id`,
        [event.partLinks, event.resumed ? 1 : 0, deps.now, sessionId],
      ).length === 1
    );
  }
  const completed = event.outcome === 'completed';
  const moved =
    deps.sql.query<{ id: string }>(
      `UPDATE _substrat_source_uploads SET status = 'ended', outcome = ?, ended_at = ?, final_size = ?, etag_hash = ?, key_hash = ?
        WHERE id = ? AND ${completed ? "status = 'open'" : "status IN ('minted', 'open')"} RETURNING id`,
      [
        event.outcome,
        deps.now,
        completed ? (event.finalSize ?? null) : null,
        completed ? (event.etagHash ?? null) : null,
        event.keyHash ?? null,
        sessionId,
      ],
    ).length === 1;
  // An ended session leaves no proof rows: its ceiling no longer matters.
  if (moved) deps.sql.exec('DELETE FROM _substrat_source_upload_proofs WHERE session_id = ?', [sessionId]);
  return moved;
}
