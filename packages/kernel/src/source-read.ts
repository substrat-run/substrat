import {
  SOURCE_READ_PROOF_PREFIX,
  SOURCE_READ_PROOF_TTL_SECONDS,
  SOURCE_READ_REASON,
  SOURCE_READ_RETENTION_DAYS,
  isSourceReadProofShape,
  sourceItemIdRefusal,
  sourceReadAudience,
  sourceReadOutcome,
  substratError,
  type CheckSubject,
  type Decision,
  type EntityRef,
  type Instant,
  type PermissionKey,
  type SourceReadOutcome,
  type SourceReadAudience,
  type SourceReadProof,
  type SourceReadRedeemed,
} from '@substrat-run/contracts';
import { toBase64url } from './base64url.js';
import { capabilityTokenHash } from './capability.js';
import { assertAllowed } from './permission-checker.js';
import type { ScopedSql } from './scope-host.js';
import { ulid } from './ulid.js';

/**
 * The kernel half of presigned source reads (#4315, `docs/rfc/source-item-presign.md` §4.2, §4.8),
 * written once for both adapters, as `store-proof.ts` is for store calls.
 *
 * **The mint.** `ctx.sourceItems.mintRead({ provider, connectionId, itemId, entity })` checks the key
 * the app declared for that provider's items (`sourceReads` on a module manifest) on that entity, as
 * the operation's caller, and writes one row in the scope's own spine inside the operation's
 * transaction. The secret leaves the kernel once, in the return value. A rollback takes the row, so a
 * proof from a failed operation redeems nothing.
 *
 * **Who may mint.** A person, in a call no agent made. A consumer's checks allow unconditionally, a
 * schedule or a module's system door has no person's read behind it, a capability or a peer has no
 * browser to hand a link to, and a link handed to an agent lands in a model provider's context for its
 * whole life. Each is refused `forbidden`, reason `source_link_delegation`.
 *
 * **The redemption.** The platform redeems the proof in this scope (`/internal/source-read/redeem`)
 * before it asks the connector anything. The proof must name a row of this scope, for the provider,
 * connection and item the platform was asked about (the item by its SHA-256), unexpired and unspent,
 * and its minter must still pass the declared key on the entity, checked again now. It is spent by the
 * redemption whatever then happens. Every refusal is the same `forbidden` with reason
 * `source_read_refused`, so a holder of a wrong proof learns nothing about which part was wrong.
 *
 * **The row is the audit row.** It records who was issued a link to which entity's item, when, and
 * how it ended (`settleSourceRead`), never the item id, a path or the link: the item is kept as its
 * SHA-256. It records issue, not use: the bytes never pass the platform. Rows are kept
 * {@link SOURCE_READ_RETENTION_DAYS} days from their mint (the owner's answer to §11 Q5), and each
 * mint deletes the older ones, so the table grows with the scope's reads in that window, not with
 * time.
 */

declare const crypto: {
  getRandomValues<T extends Uint8Array>(array: T): T;
};

export const SOURCE_READ_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_source_reads (
    id TEXT PRIMARY KEY,
    -- SHA-256 hex of the proof's secret. The secret itself is stored NOWHERE.
    token_hash TEXT NOT NULL UNIQUE,
    provider TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    -- SHA-256 hex of the item id. For S3 the id is the key, often a file name: never kept as text.
    item_hash TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    -- The person whose operation checked the key, and whose key the redemption checks again.
    minted_by TEXT NOT NULL,
    -- 'browser' (a link handed to a person's browser); 'process' is a later build.
    audience TEXT NOT NULL,
    -- 1 when the app asked to show the file rather than download it; the platform still decides.
    inline INTEGER NOT NULL,
    minted_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    -- Set by the one redemption. A spent proof is refused like an unknown one.
    redeemed_at TEXT,
    -- 'issued', or the reason the read was refused; null until settled.
    outcome TEXT,
    -- For an issued link: when it stops working, and the size the connector resolved.
    link_expires_at TEXT,
    size INTEGER,
    settled_at TEXT
  );
  CREATE INDEX IF NOT EXISTS _substrat_source_reads_minted
    ON _substrat_source_reads (minted_at);
  CREATE INDEX IF NOT EXISTS _substrat_source_reads_minter
    ON _substrat_source_reads (minted_by, minted_at);
`;

/** The tables `SOURCE_READ_DDL` builds — what a copy of a scope leaves behind. */
export const SOURCE_READ_TABLE_NAMES = ['_substrat_source_reads'] as const;

/** How many read links one person may be issued in a minute, in one scope (§4.14). */
export const SOURCE_READS_PER_PERSON_PER_MINUTE = 120;
/** How many `process` calls one person's operations may ask in a minute, in one scope (§4.14). */
export const SOURCE_PROCESS_PER_PERSON_PER_MINUTE = 60;
/**
 * One person's share of an hour, in one scope (§4.14): a tenth of the install's hourly line
 * (`SOURCE_READ_LINKS_PER_INSTALL_PER_HOUR`, `SOURCE_PROCESS_CALLS_PER_INSTALL_PER_HOUR`), so the
 * install's line takes many people to reach and one member cannot close it for the others. The
 * minute counts alone would let one person ask for more in an hour than the whole install may.
 */
export const SOURCE_READS_PER_PERSON_PER_HOUR = 600;
/** One person's share of an hour of `process` calls, in one scope (§4.14). */
export const SOURCE_PROCESS_PER_PERSON_PER_HOUR = 300;

/** Which key reads a provider's items, and on which entity type: a module's `sourceReads` entry. */
export interface SourceReadPolicy {
  permission: PermissionKey;
  entityType: string;
}

/** What `ctx.sourceItems.mintRead` takes. */
export interface SourceReadMintInput {
  /** The connector's provider, `<namespace>.<name>`, as `sourceReads` names it. */
  provider: string;
  /** The connection whose binding the item belongs to. Compared again by the platform. */
  connectionId: string;
  /** The item's id as the binding's sweep landed it (`fileSourceChange.itemId`). */
  itemId: string;
  /** The app's own entity for the item, on which the declared key is checked. */
  entity: EntityRef;
  /** Ask to show the file rather than download it. The platform grants it only for a type a browser shows (§4.9). */
  inline?: boolean;
  /**
   * Who the proof is for (§4.11): `'browser'` (the default), a link for the person, through
   * `presignSourceItem`; or `'process'`, a `process` call the app's server makes for the connection
   * through `processSourceItem`, which issues no link. Each is redeemable only on its own path.
   */
  audience?: SourceReadAudience;
}

/** What the mint needs: the operation's own seams, and the app's declared source reads. */
export interface SourceReadVerbDeps {
  /** RAW spine access inside the operation's own transaction. */
  sql: ScopedSql;
  subject: CheckSubject;
  /** True when this context is a consumer's, whose checks allow unconditionally. */
  consumer: boolean;
  /** True when another app or an agent is acting for the person: the MCP surface's person exchange, a peer's call, any delegation (§4.2). */
  throughAgent: boolean;
  /** The clock read when the proof is minted, so its minute starts at the mint. */
  now: Instant;
  /** The operation's OWN check, so the key's pass is one of its authorizations. */
  check: (permission: PermissionKey, entity?: EntityRef) => Promise<Decision>;
  assertWrites: (verb: string) => void;
  /** This invocation's minted secrets — the tripwire on its writes reads them. */
  minted: string[];
  /** The declared read for a provider, or `undefined`. */
  readOf: (provider: string) => SourceReadPolicy | undefined;
}

const VERB = 'ctx.sourceItems.mintRead';
const DAY_MS = 24 * 60 * 60 * 1000;

/** A fresh proof secret: 256 bits, base64url, prefixed. Only its hash is ever stored. */
function mintSecret(): string {
  return SOURCE_READ_PROOF_PREFIX + toBase64url(crypto.getRandomValues(new Uint8Array(32)));
}

const delegation = (why: string) =>
  substratError('forbidden', `${VERB}: ${why}. Only a person's own call, in a browser, may be handed a link to a file at its source.`, {
    reason: SOURCE_READ_REASON.linkDelegation,
  });

/** `ctx.sourceItems.mintRead`: check the declared key on the entity, and record a proof of it. See the file header. */
export async function mintSourceRead(deps: SourceReadVerbDeps, raw: SourceReadMintInput): Promise<SourceReadProof> {
  deps.assertWrites(VERB);
  if (deps.consumer) throw delegation("a consumer's checks allow unconditionally");
  if (deps.subject.kind !== 'principal') throw delegation(`a ${deps.subject.kind} has no person's read behind it`);
  if (deps.throughAgent) throw delegation('another app or an agent is acting for the person (the MCP surface, a peer), so the link would reach it');
  const input = raw ?? ({} as SourceReadMintInput);
  if (typeof input.provider !== 'string' || typeof input.connectionId !== 'string' || input.connectionId.length === 0 || input.connectionId.length > 64) {
    throw substratError('validation_failed', `${VERB}: name the provider and the connection the item belongs to`);
  }
  if (!input.entity || typeof input.entity.entityType !== 'string' || typeof input.entity.entityId !== 'string') {
    throw substratError('validation_failed', `${VERB}: name the app's entity the item is, as { entityType, entityId }`);
  }
  // The grammar here too, so an item the platform would refuse never takes a row or a minute of the cap.
  const grammar = sourceItemIdRefusal(input.itemId);
  if (grammar !== null) throw substratError('validation_failed', `${VERB}: the item id is not one a provider is asked about (${grammar})`);
  const policy = deps.readOf(input.provider);
  if (!policy) {
    throw substratError(
      'forbidden',
      `${VERB}: no registered module declares which key reads '${input.provider}' items. Declare it in a manifest's sourceReads.`,
      { reason: SOURCE_READ_REASON.readRefused },
    );
  }
  if (input.entity.entityType !== policy.entityType) {
    throw substratError('validation_failed', `${VERB}: '${input.provider}' items are read as '${policy.entityType}' entities, not '${input.entity.entityType}'`);
  }
  // Delegation, never elevation: the declared key, on the app's entity, as the caller.
  assertAllowed(await deps.check(policy.permission, input.entity));

  const audience = sourceReadAudience.safeParse(input.audience ?? 'browser');
  if (!audience.success) throw substratError('validation_failed', `${VERB}: audience is 'browser' or 'process'`);
  const minter = deps.subject.id;
  const now = Date.parse(deps.now);
  // Retention (§11 Q5): a row older than the window is deleted here, so no sweep is needed.
  deps.sql.exec('DELETE FROM _substrat_source_reads WHERE minted_at < ?', [new Date(now - SOURCE_READ_RETENTION_DAYS * DAY_MS).toISOString()]);
  // Both counts from the same rows, in one read: the minute's burst and the hour's share.
  const counted = deps.sql.query<{ minute: number | null; hour: number }>(
    `SELECT SUM(CASE WHEN minted_at > ? THEN 1 ELSE 0 END) AS minute, COUNT(*) AS hour
       FROM _substrat_source_reads WHERE minted_by = ? AND audience = ? AND minted_at > ?`,
    [new Date(now - 60_000).toISOString(), minter, audience.data, new Date(now - 60 * 60_000).toISOString()],
  )[0];
  const forProcess = audience.data === 'process';
  const what = forProcess ? 'process calls' : 'read links';
  const perMinute = forProcess ? SOURCE_PROCESS_PER_PERSON_PER_MINUTE : SOURCE_READS_PER_PERSON_PER_MINUTE;
  const perHour = forProcess ? SOURCE_PROCESS_PER_PERSON_PER_HOUR : SOURCE_READS_PER_PERSON_PER_HOUR;
  if ((counted?.minute ?? 0) >= perMinute) {
    throw substratError('rate_limited', `${VERB}: more than ${perMinute} ${what} a minute for one person; ask again shortly`);
  }
  if ((counted?.hour ?? 0) >= perHour) {
    throw substratError('rate_limited', `${VERB}: more than ${perHour} ${what} an hour for one person; ask again later`);
  }

  const secret = mintSecret();
  const expiresAt = new Date(now + SOURCE_READ_PROOF_TTL_SECONDS * 1000).toISOString();
  deps.sql.exec(
    `INSERT INTO _substrat_source_reads
       (id, token_hash, provider, connection_id, item_hash, entity_type, entity_id, minted_by, audience, inline, minted_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      ulid(),
      await capabilityTokenHash(secret),
      input.provider,
      input.connectionId,
      await capabilityTokenHash(input.itemId),
      input.entity.entityType,
      input.entity.entityId,
      minter,
      audience.data,
      input.inline === true ? 1 : 0,
      deps.now,
      expiresAt,
    ],
  );
  deps.minted.push(secret);
  return {
    proof: secret,
    provider: input.provider,
    connectionId: input.connectionId,
    itemId: input.itemId,
    entity: { entityType: input.entity.entityType, entityId: input.entity.entityId } as SourceReadProof['entity'],
    audience: audience.data,
    expiresAt,
  };
}

/** One answer for every refused redemption, so a wrong proof says nothing about which part was wrong. */
export const sourceReadRefused = () =>
  substratError('forbidden', 'source read refused: it carries no live proof an operation minted for this item', {
    reason: SOURCE_READ_REASON.readRefused,
  });

interface SourceReadRow {
  id: string;
  provider: string;
  connection_id: string;
  item_hash: string;
  entity_type: string;
  entity_id: string;
  minted_by: string;
  audience: 'browser' | 'process';
  inline: number;
  expires_at: string;
  redeemed_at: string | null;
}

/** What redemption needs: the scope's spine and queue, the clock, the declared reads, and a check made as the minter. */
export interface SourceReadRedeemDeps {
  sql: ScopedSql;
  now: Instant;
  /**
   * Run `work` on the scope's own queue, so the spend and a settle never land inside an operation's
   * open transaction. The key check runs outside it, since an adapter's checker may need the scope.
   */
  queue<T>(work: () => Promise<T> | T): Promise<T>;
  readOf: (provider: string) => SourceReadPolicy | undefined;
  /** Whether `principal` passes `permission` on `entity` in this scope now. */
  checkAs: (principal: string, permission: PermissionKey, entity: EntityRef) => Promise<boolean>;
}

/**
 * Spend a read proof for the platform, outside any operation. Refuses (one answer) unless the proof
 * names a row of this scope for `provider`, `connectionId` and `itemId`, unexpired and unspent, whose
 * provider is still declared with the same entity type, and whose minter still passes the key on the
 * entity. The proof is spent on the scope's queue before the key is checked, so two redemptions of one
 * proof cannot both pass; a proof refused by the check stays spent, and its row is settled
 * `source_read_refused`, so the audit row says what happened.
 */
export async function redeemSourceRead(
  deps: SourceReadRedeemDeps,
  secret: unknown,
  expect: { provider: string; connectionId: string; itemId: string },
): Promise<SourceReadRedeemed> {
  if (!isSourceReadProofShape(secret) || typeof expect.itemId !== 'string') throw sourceReadRefused();
  const tokenHash = await capabilityTokenHash(secret);
  const itemHash = await capabilityTokenHash(expect.itemId);
  const row = await deps.queue(() => {
    const found = deps.sql.query<SourceReadRow>(
      `SELECT id, provider, connection_id, item_hash, entity_type, entity_id, minted_by, audience, inline, expires_at, redeemed_at
         FROM _substrat_source_reads WHERE token_hash = ?`,
      [tokenHash],
    )[0];
    if (
      !found ||
      found.provider !== expect.provider ||
      found.connection_id !== expect.connectionId ||
      found.item_hash !== itemHash ||
      found.redeemed_at !== null ||
      found.expires_at <= deps.now
    ) {
      throw sourceReadRefused();
    }
    // The row the UPDATE returns, not `changes`: a Durable Object counts a trigger's writes in it too.
    const spent = deps.sql.query<{ id: string }>(
      'UPDATE _substrat_source_reads SET redeemed_at = ? WHERE id = ? AND redeemed_at IS NULL RETURNING id',
      [deps.now, found.id],
    );
    if (spent.length !== 1) throw sourceReadRefused();
    return found;
  });
  const entity = { entityType: row.entity_type, entityId: row.entity_id } as EntityRef;
  const policy = deps.readOf(row.provider);
  const holds = policy !== undefined && policy.entityType === row.entity_type && (await deps.checkAs(row.minted_by, policy.permission, entity));
  if (!holds) {
    await deps.queue(() => settleSourceRead(deps, { readId: row.id, outcome: SOURCE_READ_REASON.readRefused }));
    throw sourceReadRefused();
  }
  return { readId: row.id, mintedBy: row.minted_by, entity, audience: row.audience, inline: row.inline === 1 };
}

/**
 * Settle a redeemed read's audit row once: `issued` with the link's end and the resolved size, or the
 * reason it was refused. A row that was never redeemed, or is settled already, is left as it is and
 * answers `false`, so a settle cannot rewrite history.
 */
export function settleSourceRead(
  deps: { sql: ScopedSql; now: Instant },
  input: { readId: string; outcome: SourceReadOutcome; linkExpiresAt?: string; size?: number | null },
): boolean {
  const outcome = sourceReadOutcome.parse(input.outcome);
  const issued = outcome === 'issued';
  const settled = deps.sql.query<{ id: string }>(
    `UPDATE _substrat_source_reads SET outcome = ?, link_expires_at = ?, size = ?, settled_at = ?
      WHERE id = ? AND redeemed_at IS NOT NULL AND settled_at IS NULL RETURNING id`,
    [outcome, issued ? (input.linkExpiresAt ?? null) : null, issued ? (input.size ?? null) : null, deps.now, input.readId],
  );
  return settled.length === 1;
}

/** A row of the audit, as a staff or tenant read shows it: never the item, a path or a link. */
export interface SourceReadAuditRow {
  id: string;
  provider: string;
  connectionId: string;
  itemHash: string;
  entity: EntityRef;
  mintedBy: string;
  mintedAt: string;
  redeemedAt: string | null;
  outcome: SourceReadOutcome | null;
  linkExpiresAt: string | null;
  size: number | null;
}

/** The scope's source-read audit, newest first, at most `limit` rows. */
export function listSourceReads(sql: ScopedSql, limit = 100): SourceReadAuditRow[] {
  return sql
    .query<{
      id: string;
      provider: string;
      connection_id: string;
      item_hash: string;
      entity_type: string;
      entity_id: string;
      minted_by: string;
      minted_at: string;
      redeemed_at: string | null;
      outcome: SourceReadOutcome | null;
      link_expires_at: string | null;
      size: number | null;
    }>(
      `SELECT id, provider, connection_id, item_hash, entity_type, entity_id, minted_by, minted_at, redeemed_at, outcome, link_expires_at, size
         FROM _substrat_source_reads ORDER BY minted_at DESC, id DESC LIMIT ?`,
      [Math.max(1, Math.min(1000, Math.floor(limit)))],
    )
    .map((r) => ({
      id: r.id,
      provider: r.provider,
      connectionId: r.connection_id,
      itemHash: r.item_hash,
      entity: { entityType: r.entity_type, entityId: r.entity_id } as EntityRef,
      mintedBy: r.minted_by,
      mintedAt: r.minted_at,
      redeemedAt: r.redeemed_at,
      outcome: r.outcome,
      linkExpiresAt: r.link_expires_at,
      size: r.size,
    }));
}
