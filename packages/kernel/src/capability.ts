import {
  BECOME_LINK_STATES_MAX_IDS,
  CAPABILITY_BECOME_MINTED,
  CAPABILITY_BIND_MINTED,
  CAPABILITY_EXERCISED,
  CAPABILITY_MINTED,
  CAPABILITY_REVOKED,
  CAPABILITY_SECRET_PREFIX,
  CAPABILITY_SESSION_PREFIX,
  CAPABILITY_SESSION_TTL_MS,
  becomeCapabilityInput,
  capabilityAction,
  capabilityAuthor,
  capabilityFilter,
  capabilityId as capabilityIdSchema,
  capabilityMintInput,
  capabilityRecord,
  permissionKey,
  principalBecomeCapabilityInput,
  principalBindLinkInput,
  principalId as principalIdSchema,
  substratError,
  entityObjectRef,
  type BecomeCapabilityInput,
  type BecomeLinkState,
  type BecomeMintRefusal,
  type BoundedBecomeRevoke,
  type BoundedBindLinkMint,
  type Coverage,
  type CapabilityAction,
  type CapabilityAuthor,
  type CapabilityBecomeMintedPayload,
  type CapabilityBindMintedPayload,
  type CapabilityExchange,
  type CapabilityExercisedPayload,
  type CapabilityFilter,
  type CapabilityId,
  type CapabilityMintInput,
  type CapabilityMintedPayload,
  type CapabilityPage,
  type CapabilityRecord,
  type CapabilityRevokedPayload,
  type CheckSubject,
  type Decision,
  type DomainEventInput,
  type EntityRef,
  type Instant,
  type MintedCapability,
  type Node,
  type PermissionKey,
  type PlatformActorId,
  type PrincipalBecomeCapabilityInput,
  type PrincipalBindLinkInput,
  type PrincipalId,
} from '@substrat-run/contracts';
import { toBase64url } from './base64url.js';
import { bindIn, judgeBind } from './entity-binding.js';
import { PermissionDenied, type Holdings, type PermissionChecker } from './permission-checker.js';
import type { ScopedSql, SqlValue } from './scope-host.js';
import { ulid } from './ulid.js';

/**
 * The kernel half of capabilities (#1672) — the directory, the secret, and every decision
 * read off them, written ONCE for both adapters.
 *
 * `@substrat-run/contracts` owns the shapes (what may be minted, what a record and an
 * exchange look like); this owns the tables and the rules. The pure adapter and the
 * Durable-Object adapter each hand these functions a raw SQL seam over the scope's own
 * storage and their own `emit`, and nothing else — so "is this capability usable", "may
 * this secret be exchanged" and "what does a mint check" have one definition rather than
 * two that the contract suite has to keep in step. Same move `createTupleEvaluator` made
 * for the checker (#969), for the same reason.
 *
 * ## The directory is the scope's own spine
 *
 * A connection's directory row lives in the control plane because a connection is keyed
 * (tenant, vertical, provider) and reaches many scopes. A capability is minted by a
 * principal, inside one scope's operation, about one entity in that scope — and a hosted
 * vertical has no control plane to reach. So the row lives beside the entity: the mint
 * is transactional with the operation that makes it, a revoke is the very next read, the
 * checker (which runs inside the scope) reads it synchronously, and a secret presented to
 * another scope simply finds nothing.
 *
 * ## The secret
 *
 * 32 bytes from `crypto.getRandomValues` (256 bits), base64url, behind a recognisable
 * prefix so a secret scanner can flag a leaked one. Only its SHA-256 is stored, and every
 * lookup is an indexed equality on that hash inside SQL — no comparison of secrets ever
 * happens in JavaScript, so there is no timing channel to make constant-time. The session
 * token an exchange hands out is the same construction with its own prefix.
 */

// Declared locally so the kernel needs no platform type packages (§5.8) — the same
// posture `ulid.ts` and `sealed-box.ts` take.
declare const crypto: {
  getRandomValues<T extends Uint8Array>(array: T): T;
  subtle: { digest(algorithm: 'SHA-256', data: Uint8Array): Promise<ArrayBuffer> };
};
declare const TextEncoder: new () => { encode(input: string): Uint8Array };

/**
 * The two spine tables, kernel-owned so no vertical carries a migration for them. Shared by
 * both adapters' `KERNEL_DDL` (interpolated, like `IDEMPOTENCY_DDL`), so the shape
 * self-host builds and the shape production builds cannot part company.
 */
export const CAPABILITY_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_capabilities (
    id TEXT PRIMARY KEY,
    -- #1672: SHA-256 hex of the secret. The secret itself is stored NOWHERE — it leaves
    -- the kernel once, in the mint's return value, and a lookup is this indexed equality.
    token_hash TEXT NOT NULL UNIQUE,
    -- 'act': the holder acts AS the capability ({ capability } on the spine), bounded by
    -- entity + permissions (+ operations + attachments). 'become': exchanging it yields \`principal\`.
    -- 'bind' (#2817): presented by \`principal\`'s own session, it binds them to \`action\`'s record.
    mode TEXT NOT NULL,
    label TEXT,
    entity_type TEXT,
    entity_id TEXT,
    -- JSON array of permission keys (act). The capability's whole authority: no
    -- \`capability:\` tuple is ever written, so none can be forged through the tuple table.
    permissions TEXT,
    -- JSON array of operation names, or NULL = any operation the keys allow (act).
    operations TEXT,
    -- NULL = no attachment read opt-in; 'read' explicitly allows attachment readers.
    attachments TEXT,
    principal TEXT,
    -- #1686: a principal-minted 'become' only — the digest of what \`principal\` held when it was
    -- minted (\`holdingsDigest\`). The exchange recomputes it, and a link whose principal's
    -- holdings have changed since is revoked rather than exchanged. NULL on every other row.
    target_digest TEXT,
    -- #1686: why the kernel itself revoked it ('holdings-changed'); NULL for any other revoke.
    revoked_reason TEXT,
    -- #1686: JSON capabilityAction — what a principal-minted 'become' also does at its exchange
    -- ({"kind":"bind","entity":…}, a binding invite), and what a 'bind' link does (#2817).
    -- NULL = a plain become, or an 'act' row.
    action TEXT,
    -- JSON capabilityAuthor: a principal id (a module minted it, and its authority is
    -- re-checked on every use) or {"platform": …} (HostAdmin minted it).
    minted_by TEXT NOT NULL,
    minted_at TEXT NOT NULL,
    expires_at TEXT,
    -- NULL = unlimited. A use is an EXCHANGE of the secret, never an invocation.
    max_uses INTEGER,
    uses INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT,
    -- Tombstone, never a delete: a capability that once admitted someone is evidence
    -- of why they were admitted (K-4, K-21).
    revoked_at TEXT,
    revoked_by TEXT
  );
  CREATE INDEX IF NOT EXISTS _substrat_capabilities_entity
    ON _substrat_capabilities (entity_type, entity_id);
  -- #1672: what an exchange hands out instead of the secret — a session token, of which
  -- again only the hash is kept. Each session acts as its capability until the earlier of
  -- its own expiry and the capability's; the capability is re-read on every invoke, so
  -- revoking it ends every session at once — a revoke touches only the capability row,
  -- and it is that per-invoke read, not a cascade here, that refuses the next call.
  -- Expired rows are pruned on exchange, at most CAPABILITY_SESSION_PRUNE_BATCH at a time,
  -- on the only path that adds one — so an exchange's write is bounded however many expired.
  CREATE TABLE IF NOT EXISTS _substrat_capability_sessions (
    token_hash TEXT PRIMARY KEY,
    capability_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS _substrat_capability_sessions_expiry
    ON _substrat_capability_sessions (expires_at);
`;

/** The tables `CAPABILITY_DDL` builds — what a copy of a scope leaves behind (`capabilitiesForLoad`, #1686). */
export const CAPABILITY_TABLE_NAMES = ['_substrat_capabilities', '_substrat_capability_sessions'] as const;

/** One capability row as the spine stores it — snake_case, because that is what both adapters `SELECT`. */
export interface CapabilityRow {
  id: string;
  mode: string;
  label: string | null;
  entity_type: string | null;
  entity_id: string | null;
  permissions: string | null;
  operations: string | null;
  attachments: string | null;
  principal: string | null;
  minted_by: string;
  minted_at: string;
  expires_at: string | null;
  max_uses: number | null;
  uses: number;
  last_used_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  /** #1686: a principal-minted `become`'s holdings digest at mint; NULL elsewhere. */
  target_digest?: string | null;
  /** #1686: why the kernel itself revoked it; NULL otherwise. */
  revoked_reason?: string | null;
  /** #1686: a `become`'s carried action (JSON `capabilityAction`); NULL otherwise. */
  action?: string | null;
}

/** Every column a read returns — everything but `token_hash`, which no reader has a use for. */
const CAPABILITY_COLUMNS =
  'id, mode, label, entity_type, entity_id, permissions, operations, attachments, principal, minted_by, ' +
  'minted_at, expires_at, max_uses, uses, last_used_at, revoked_at, revoked_by, target_digest, revoked_reason, action';

/** The row the permission checker reads for a capability subject (`ScopeTupleReader.capability`). */
export function capabilityByIdQuery(id: string): { sql: string; params: SqlValue[] } {
  return {
    sql: `SELECT ${CAPABILITY_COLUMNS} FROM _substrat_capabilities WHERE id = ?`,
    params: [id],
  };
}

/**
 * The SELECT behind every read of a scope's capabilities — `ctx.capabilities.list` and the
 * operator's `HostAdmin.listCapabilities` (#1686) both build it here, so "newest first" and
 * "live only unless asked" have one definition. Columns are `CAPABILITY_COLUMNS`, which never
 * includes `token_hash`: no reader of this query can return a hash. The filter is re-parsed
 * (bounded: `limit` is 1..200, default 50; a `cursor` must be a capability id) and every value
 * is bound.
 *
 * Keyset-paged on `id`, the table's primary key, walked backwards: a ULID id IS creation
 * order, and a record minted mid-walk gets a LARGER id than any cursor already handed out, so
 * a concurrent mint can neither repeat a record nor make the walk skip one. `extra` reads that
 * many rows beyond the page, which is how `readCapabilityPage` knows more follow.
 */
export function capabilityListQuery(
  raw?: CapabilityFilter,
  extra = 0,
): { sql: string; params: SqlValue[] } {
  const filter = capabilityFilter.parse(raw ?? {});
  const where: string[] = [];
  const params: SqlValue[] = [];
  if (filter.entity) {
    where.push('entity_type = ? AND entity_id = ?');
    params.push(filter.entity.entityType, filter.entity.entityId);
  }
  if (!filter.includeRevoked) where.push('revoked_at IS NULL');
  if (filter.cursor !== undefined) {
    where.push('id < ?');
    params.push(filter.cursor);
  }
  params.push((filter.limit ?? DEFAULT_CAPABILITY_LIMIT) + extra);
  return {
    sql:
      `SELECT ${CAPABILITY_COLUMNS} FROM _substrat_capabilities` +
      `${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`,
    params,
  };
}

/** A read that names no `limit` gets this many records. */
export const DEFAULT_CAPABILITY_LIMIT = 50;

/**
 * The directory read, decoded — the ONE function behind `ctx.capabilities.list`, and (as
 * `readCapabilityPage`) `HostAdmin.listCapabilities` on both adapters, so "a reader returns
 * records and never a hash" is held in one place: the query selects no `token_hash`, and the
 * decode keeps only the record schema's fields.
 */
function readCapabilities(sql: ScopedSql, filter?: CapabilityFilter): CapabilityRecord[] {
  const q = capabilityListQuery(filter);
  return sql.query<CapabilityRow>(q.sql, q.params).map(capabilityRecordOf);
}

/**
 * One page of the operator's read. Reads one row past the page: `nextCursor` is the last
 * returned record's id when that extra row exists, and `null` when the walk is complete — so
 * the caller can always tell "that is all" from "there is more", and a console never has to
 * guess from a full page whether it truncated.
 */
export function readCapabilityPage(sql: ScopedSql, filter?: CapabilityFilter): CapabilityPage {
  const parsed = capabilityFilter.parse(filter ?? {});
  const limit = parsed.limit ?? DEFAULT_CAPABILITY_LIMIT;
  const q = capabilityListQuery(parsed, 1);
  const rows = sql.query<CapabilityRow>(q.sql, q.params);
  const entries = rows.slice(0, limit).map(capabilityRecordOf);
  const last = entries[entries.length - 1];
  return { entries, nextCursor: rows.length > limit && last ? last.id : null };
}

/**
 * Is this capability USABLE — not revoked, not expired? The ONE predicate for it: the
 * permission checker, the session door and the exchange all call this, so the three can
 * never disagree about whether a revoked or expired capability still acts. Same shape as
 * the evaluator's `live()` for tuples, and ISO instants compare lexically.
 */
export const capabilityLive = (
  row: Pick<CapabilityRow, 'revoked_at' | 'expires_at'>,
  now: string,
): boolean => row.revoked_at === null && (row.expires_at === null || row.expires_at > now);

/**
 * May this capability's secret be EXCHANGED now — usable, and under its use limit? The use
 * limit bounds exchanges only: a session handed out by an earlier exchange keeps acting
 * after the limit is reached, until the capability expires or is revoked.
 */
export const capabilityExchangeable = (
  row: Pick<CapabilityRow, 'revoked_at' | 'expires_at' | 'max_uses' | 'uses'>,
  now: string,
): boolean => capabilityLive(row, now) && (row.max_uses === null || row.uses < row.max_uses);

/**
 * What an `act` capability grants, decoded for the checker — or `null` for anything that
 * cannot act (a `become` capability, a row whose JSON does not decode). Null DENIES: a row
 * the checker cannot read in full grants nothing, rather than whatever part of it parsed.
 */
export interface CapabilityGrantView {
  entity: EntityRef;
  permissions: PermissionKey[];
  /** Null when a platform actor minted it — which an `act` capability never is. */
  mintedBy: PrincipalId | null;
}

export function capabilityGrantOf(row: CapabilityRow): CapabilityGrantView | null {
  if (row.mode !== 'act' || row.entity_type === null || row.entity_id === null) return null;
  try {
    const permissions = (JSON.parse(row.permissions ?? 'null') as unknown[]).map((p) =>
      permissionKey.parse(p),
    );
    const author = capabilityAuthor.parse(JSON.parse(row.minted_by));
    return {
      entity: { entityType: row.entity_type, entityId: row.entity_id },
      permissions,
      mintedBy: typeof author === 'string' ? author : null,
    };
  } catch {
    return null;
  }
}

/** The record a caller reads back — never the secret, never its hash. */
export function capabilityRecordOf(row: CapabilityRow): CapabilityRecord {
  const common = {
    id: row.id,
    label: row.label,
    mintedBy: JSON.parse(row.minted_by),
    mintedAt: row.minted_at,
    expiresAt: row.expires_at,
    maxUses: row.max_uses,
    uses: row.uses,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    revokedBy: row.revoked_by === null ? null : JSON.parse(row.revoked_by),
    revokedReason: row.revoked_reason ?? null,
  };
  return capabilityRecord.parse(
    row.mode === 'become' || row.mode === 'bind'
      ? { mode: row.mode, ...common, principal: row.principal, action: actionOf(row) }
      : {
          mode: 'act',
          ...common,
          entity: { entityType: row.entity_type, entityId: row.entity_id },
          permissions: JSON.parse(row.permissions ?? '[]'),
          operations: row.operations === null ? null : JSON.parse(row.operations),
          attachments: row.attachments === null ? null : 'read',
        },
  );
}

/**
 * A bind link's stored holdings digest starts with this (#1686). A host from before binding
 * invites reads no `action` and would spend such a link as a plain `become` — the use taken,
 * nothing bound. It compares the plain digest with this stored one, finds them different, and
 * revokes the link (`holdings-changed`) instead: an old host fails closed.
 */
const BIND_DIGEST_PREFIX = 'bind:';

/** What a row's `target_digest` must read for `held`: the plain digest, prefixed on a bind link. */
async function storedDigest(row: CapabilityRow, held: Holdings): Promise<string> {
  const digest = await holdingsDigest(held);
  return row.action ? `${BIND_DIGEST_PREFIX}${digest}` : digest;
}

/** A `become` row's carried action (#1686) — or a `bind` row's (#2817) — or null for a plain one. */
function actionOf(row: CapabilityRow): CapabilityAction | null {
  return row.action ? capabilityAction.parse(JSON.parse(row.action)) : null;
}

/** A fresh capability secret: 256 bits, base64url, prefixed. Only its hash is ever stored. */
export function mintCapabilitySecret(): string {
  return CAPABILITY_SECRET_PREFIX + toBase64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** A fresh session token — the same construction, its own prefix. */
function mintCapabilitySessionToken(): string {
  return CAPABILITY_SESSION_PREFIX + toBase64url(crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * SHA-256 hex of a secret or session token (Web Crypto — the same call in workerd, node and
 * browsers). Unkeyed on purpose: with 256 bits of entropy there is no dictionary to defend
 * against, and a key would be one more secret to hold and rotate.
 */
export async function capabilityTokenHash(token: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  let hex = '';
  for (const b of new Uint8Array(buf)) hex += b.toString(16).padStart(2, '0');
  return hex;
}

/**
 * How many expired sessions one exchange prunes, at most. An unlimited link can hand out any
 * number of sessions, so pruning every expired row at once would make one visitor's request
 * an unbounded write — and a Durable Object's transaction a large one. A fixed batch keeps
 * each exchange's cost constant, and the table still drains: every exchange takes another
 * batch, and an expired session acts as nobody whether or not it has been pruned yet.
 */
export const CAPABILITY_SESSION_PRUNE_BATCH = 100;

/** A secret or token that cannot be one of ours is refused before it is ever hashed. */
const TOKEN_MAX_LENGTH = 128;
const plausible = (token: unknown, prefix: string): token is string =>
  typeof token === 'string' && token.startsWith(prefix) && token.length <= TOKEN_MAX_LENGTH;

// ---------------------------------------------------------------------------
// The minting invocation's secrets — a tripwire, not a boundary.
// ---------------------------------------------------------------------------
//
// **What this guard is, and what it is not.** It catches a module ACCIDENTALLY persisting
// the secret it just minted — writing the link it built into its own table, putting it on
// an event, keying a map by it, handing it to an intent. Those are the mistakes an honest
// vertical makes, and each would leave a plaintext credential in a row the platform keeps
// forever, undoing "only the hash is stored" without anyone noticing.
//
// It is **not** a boundary against a module that MEANS to leak one. Module code holds the
// secret in memory and can transform it before writing (base64 it, reverse it, split it
// across two rows) and no scan of what reaches storage can recognise every encoding. That
// is a statement about module code, which is trusted with the secret it minted by
// construction: the secret has to be returned through it. The kernel's own guarantee is
// narrower and holds absolutely — nothing the KERNEL writes carries the secret, only its
// hash — and this tripwire extends it, best-effort, to what module code writes by accident.

// Declared locally for the same reason `TextEncoder` is above.
declare const TextDecoder: new () => { decode(input: Uint8Array): string };

const decodeBytes = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/**
 * The text a value would persist as — ONE serialization of the COMPLETE record, keys
 * included, byte values decoded as UTF-8. The guard scans this rather than walking chosen
 * fields, so a secret used as an entity id, a request kind, an object key or a BLOB
 * parameter is found exactly as one in a payload value is: there is no field list to
 * forget a field from. The secret's alphabet (base64url behind `sbcap_`) contains nothing
 * JSON escapes, so the serialization contains the secret exactly when the value does.
 */
export function persistedText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return decodeBytes(value);
  return (
    JSON.stringify(value, (_key, v: unknown) =>
      v instanceof Uint8Array ? decodeBytes(v) : typeof v === 'bigint' ? v.toString() : v,
    ) ?? ''
  );
}

/** Does `value`, serialized as it would persist (`persistedText`), contain any of `secrets`? */
export function carriesSecret(value: unknown, secrets: readonly string[]): boolean {
  if (secrets.length === 0) return false;
  const text = persistedText(value);
  return secrets.some((s) => text.includes(s));
}

/** What a recorded response carries in place of a minted secret. */
export const WITHHELD_SECRET = '[capability secret withheld]';

/**
 * `value` with every minted secret replaced by `WITHHELD_SECRET` — what an idempotency
 * recording stores. A replayed mint therefore returns the placeholder, never the secret:
 * the caller that lost the first response mints again, which is the honest outcome, since
 * the alternative is a plaintext secret in a spine table for a day.
 *
 * Done on the serialization, like the guard, so a secret in a key is withheld as surely as
 * one in a value. The recording is JSON already, so round-tripping through it changes
 * nothing the recording would have kept — and a value carrying no secret is returned as is.
 */
export function redactSecrets<T>(value: T, secrets: readonly string[]): T {
  if (value === undefined || !carriesSecret(value, secrets)) return value;
  let text = persistedText(value);
  for (const s of secrets) text = text.split(s).join(WITHHELD_SECRET);
  return JSON.parse(text) as T;
}

/**
 * `text` with every minted secret replaced by `WITHHELD_SECRET` — the string twin of
 * `redactSecrets`, for a value that is text rather than a record (#1746: `ctx.log`).
 *
 * Not `redactSecrets(text)`: that one works on the serialization and parses it back, and a
 * bare string's serialization is the string itself, so the parse throws on any text that is
 * not JSON — which, in a log line, is all of it.
 */
export function redactSecretText(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (s.length > 0) out = out.split(s).join(WITHHELD_SECRET);
  return out;
}

/**
 * The tripwire (see above): refuse a write whose COMPLETE record, as it would persist,
 * carries a secret this invocation minted. Thrown from `ctx.emit` (the whole parsed event),
 * `ctx.requestPlatform` (the whole parsed request) and `ctx.sql` (the statement and every
 * parameter, bytes decoded) while the minting invocation runs.
 */
export function assertNoSecret(where: string, record: unknown, secrets: readonly string[]): void {
  if (carriesSecret(record, secrets)) {
    throw substratError(
      'forbidden',
      `${where} would store a capability secret. Only its hash is ever kept — return the ` +
        'secret to the caller once, and never write it to a row or an event.',
      { reason: 'capability_secret' },
    );
  }
}

/** `ctx.sql` with every statement — its text and all its parameters — held to `assertNoSecret`. */
export function guardSecrets(inner: ScopedSql, secrets: readonly string[]): ScopedSql {
  return {
    query: (sql, params) => {
      assertNoSecret('ctx.sql', [sql, ...(params ?? [])], secrets);
      return inner.query(sql, params);
    },
    exec: (sql, params) => {
      assertNoSecret('ctx.sql', [sql, ...(params ?? [])], secrets);
      return inner.exec(sql, params);
    },
  };
}

// ---------------------------------------------------------------------------
// ctx.capabilities — mint, revoke, list, from inside an operation.
// ---------------------------------------------------------------------------

/** What an operation handler sees as `ctx.capabilities`. Nothing here checks a permission for the caller — the operation's own `assertAllowed` comes first. */
export interface CapabilityVerbs {
  /**
   * Mint an `act` capability over one entity and return its secret — the only time the
   * secret exists outside the caller's hands. Build the link from it (as a URL FRAGMENT,
   * so it never reaches a server log or a `Referer`) and return it once.
   *
   * **Delegation, never elevation, and on every use.** Every key is re-checked here on the
   * entity with the operation's own check, so a principal can only mint what they hold
   * there; and the checker re-checks the minter on every later use, so a capability never
   * grants more than its minter holds NOW. Revoke the minter's access and their links stop
   * granting it.
   *
   * Only a principal may mint — a capability, connection or schedule cannot delegate.
   * Transactional with the operation: a mint whose operation throws never happened.
   */
  mint(input: CapabilityMintInput): Promise<MintedCapability>;
  /**
   * Revoke an `act` capability. Takes effect on the very next check, for every session it
   * handed out. Allowed to anyone who could have minted it — every key it carries, held on
   * its entity — which is `ctx.revoke`'s rule. Idempotent on an already-revoked one.
   */
  revoke(id: CapabilityId): Promise<void>;
  /** This scope's capabilities, newest first. Revoked ones only when asked for. */
  list(filter?: CapabilityFilter): CapabilityRecord[];
}

export interface CapabilityVerbDeps {
  /** RAW spine access inside the operation's own transaction — not the guarded `ctx.sql`. */
  sql: ScopedSql;
  /** Who is minting. */
  subject: CheckSubject;
  /** The operation's instant. */
  now: Instant;
  /** The operation's OWN check — the same one `ctx.check` and `ctx.grant` use. */
  check: (permission: PermissionKey, entity?: EntityRef) => Promise<Decision>;
  /**
   * The minter's standing authority, without the roles a call carries for itself alone (D-96).
   * Absent when the call carries none, and `check` is then the same answer. A capability outlives
   * the call, and each later use re-checks the minter with this, so a key held only for the call is
   * refused at mint rather than minted into a capability every use would deny.
   */
  standing?: (permission: PermissionKey, entity?: EntityRef) => Promise<Decision>;
  /** `ctx.emit` — stamps the minter as actor, K-34 authorization, the operation. */
  emit: (event: DomainEventInput) => void;
  /** Is this an operation registered on this host? An allowlist naming none is a typo. */
  isOperation: (name: string) => boolean;
  /** K-42's read-only refusal, for the effecting verbs. */
  assertWrites: (verb: string) => void;
  /** This invocation's minted secrets — appended to by `mint`, read by the secret guards. */
  minted: string[];
}

const refToString = (e: EntityRef): string => `${e.entityType}:${e.entityId}`;

function principalOf(subject: CheckSubject, verb: string): PrincipalId {
  if (subject.kind !== 'principal') {
    throw substratError(
      'forbidden',
      `${verb}: only a principal may ${verb.endsWith('mint') ? 'mint' : 'revoke'} a capability — ` +
        `a ${subject.kind} actor cannot delegate authority it holds on someone else's behalf`,
      { reason: 'capability_delegation' },
    );
  }
  return subject.id;
}

export function createCapabilityVerbs(deps: CapabilityVerbDeps): CapabilityVerbs {
  const readRow = (id: string): CapabilityRow | undefined => {
    const q = capabilityByIdQuery(id);
    return deps.sql.query<CapabilityRow>(q.sql, q.params)[0];
  };

  return {
    async mint(raw) {
      deps.assertWrites('ctx.capabilities.mint');
      const minter = principalOf(deps.subject, 'ctx.capabilities.mint');
      const input = capabilityMintInput.parse(raw);
      // #1856: the walk reads the root back as `<entityType>:<entityId>`.
      const root = entityObjectRef(input.entity, 'ctx.capabilities.mint');
      const permissions = [...new Set(input.permissions)];
      const operations = input.operations ? [...new Set(input.operations)] : null;
      const attachments = input.attachments ?? null;
      for (const op of operations ?? []) {
        if (!deps.isOperation(op)) {
          throw substratError(
            'validation_failed',
            `ctx.capabilities.mint: '${op}' is not an operation on this host — an allowlist ` +
              'naming nothing would read as a narrowing and narrow nothing',
          );
        }
      }
      if (input.expiresAt !== undefined && input.expiresAt <= deps.now) {
        throw substratError(
          'validation_failed',
          `ctx.capabilities.mint: expiresAt ${input.expiresAt} is not in the future`,
        );
      }
      // Delegation, never elevation — the SAME check the operation passes, per key, on the
      // entity. A plain `PermissionDenied` with no detail, like `ctx.grant`'s refusal: it is
      // the module's attempt that failed, and K-35 records enforced checks, not this.
      for (const permission of permissions) {
        const held = await deps.check(permission, input.entity);
        if (!held.allowed) {
          throw new PermissionDenied(
            `cannot mint a capability carrying '${permission}' on ${root} — ` +
              'the caller does not hold it there (a capability delegates, it never elevates)',
          );
        }
        if (deps.standing && !(await deps.standing(permission, input.entity)).allowed) {
          throw new PermissionDenied(
            `cannot mint a capability carrying '${permission}' on ${root} — the caller holds it only ` +
              'through roles carried with this call, which a capability would outlive (D-96)',
          );
        }
      }
      const id = capabilityIdSchema.parse(ulid());
      const secret = mintCapabilitySecret();
      const tokenHash = await capabilityTokenHash(secret);
      deps.sql.exec(
        `INSERT INTO _substrat_capabilities
           (id, token_hash, mode, label, entity_type, entity_id, permissions, operations, attachments,
            principal, minted_by, minted_at, expires_at, max_uses, uses)
         VALUES (?, ?, 'act', ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 0)`,
        [
          id,
          tokenHash,
          input.label ?? null,
          input.entity.entityType,
          input.entity.entityId,
          JSON.stringify(permissions),
          operations === null ? null : JSON.stringify(operations),
          attachments,
          JSON.stringify(minter),
          deps.now,
          input.expiresAt ?? null,
          input.maxUses ?? null,
        ],
      );
      deps.minted.push(secret);
      const payload: CapabilityMintedPayload = {
        capabilityId: id,
        entity: input.entity,
        permissions,
        operations,
        expiresAt: input.expiresAt ?? null,
        maxUses: input.maxUses ?? null,
        label: input.label ?? null,
        mintedBy: minter,
      };
      deps.emit({
        type: CAPABILITY_MINTED,
        schemaVersion: 1,
        entity: input.entity,
        piiClass: 'none',
        payload,
      });
      return { id, secret, expiresAt: input.expiresAt ?? null };
    },

    async revoke(rawId) {
      deps.assertWrites('ctx.capabilities.revoke');
      const revoker = principalOf(deps.subject, 'ctx.capabilities.revoke');
      const id = capabilityIdSchema.parse(rawId);
      const row = readRow(id);
      if (!row) throw substratError('not_found', `no capability ${id} in this scope`);
      const grant = capabilityGrantOf(row);
      if (!grant) {
        // A `become` row: the platform's (HostAdmin) or a member invite's (the host's
        // principal revoke, #1686) — or a `bind` link (#2817, withdrawn by an unbind) — never
        // module code's.
        throw substratError(
          'forbidden',
          `capability ${id} is a ${row.mode} capability and is revoked by the host that minted it, not ctx.capabilities`,
          // The reason predates principal-minted `become` rows and is kept: a caller may match on it.
          { reason: 'capability_platform_minted' },
        );
      }
      if (row.revoked_at !== null) return;
      for (const permission of grant.permissions) {
        const held = await deps.check(permission, grant.entity);
        if (!held.allowed) {
          throw new PermissionDenied(
            `cannot revoke capability ${id} — the caller does not hold '${permission}' on ` +
              `${refToString(grant.entity)} (a revoke is open to whoever could have minted it)`,
          );
        }
      }
      markRevoked(deps.sql, id, revoker, deps.now);
      const payload: CapabilityRevokedPayload = {
        capabilityId: id,
        entity: grant.entity,
        revokedBy: revoker,
      };
      deps.emit({
        type: CAPABILITY_REVOKED,
        schemaVersion: 1,
        entity: grant.entity,
        piiClass: 'none',
        payload,
      });
    },

    list: (raw) => readCapabilities(deps.sql, raw),
  };
}

// ---------------------------------------------------------------------------
// The host-level verbs: exchange, the session door, and the platform's mint/revoke.
// ---------------------------------------------------------------------------

/** The pseudo-operation an exchange's spine event names, on `attachments.upload`'s pattern. */
export const CAPABILITY_EXCHANGE_OPERATION = 'capabilities.exchange';
const CAPABILITY_ATTACHMENT_READ_OPERATIONS = new Set(['attachments.list', 'attachments.open', 'attachments.search']);

/** What an exchange runs against — one scope's storage, its clock, its spine, and its checker. */
export interface CapabilityExchangeDeps {
  sql: ScopedSql;
  now: Instant;
  emit: (capability: CapabilityId, event: DomainEventInput) => void;
  /**
   * What a principal holds now (#1686) — the checker's `holdings` at this scope. A
   * principal-minted `become` is exchanged only while its principal's holdings digest is the
   * one recorded at mint; absent, such a link is refused.
   */
  holdings?: (principal: PrincipalId) => Promise<Holdings>;
  /**
   * Does `principal` hold `permission` on `entity` now (#1686) — the checker's `check`. A link
   * carrying a `bind` is exchanged only while its minter still holds the binding's key on the
   * record; absent, such a link is refused.
   */
  allowed?: (principal: PrincipalId, permission: PermissionKey, entity: EntityRef) => Promise<boolean>;
}

/**
 * Trade a secret for what it grants — ONE counted use. Runs inside the scope's
 * serialization domain and a transaction the adapter opened; `emit` writes the
 * `capability.exercised` event with the capability as its actor.
 *
 * The use is taken with an `UPDATE … WHERE uses = ?` on the row just read, so it is atomic
 * even without the scope's single-writer guarantee: two exchanges racing for a single-use
 * capability cannot both see `uses = 0` and both win.
 *
 * `null` for an unknown, expired, revoked or used-up secret — one answer for all four, so
 * a caller probing for secrets learns nothing it can act on. Refused exchanges are not
 * recorded: their volume is whatever an attacker chooses, and with 256 bits of entropy
 * there is nothing a record of guesses would ever show (#130 is the rate control).
 */
export async function exchangeCapability(
  deps: CapabilityExchangeDeps,
  secret: unknown,
  /**
   * The only mode the caller can handle. A secret of the OTHER mode answers `null` without
   * taking a use: a claim link pasted into a share-link exchange must not be spent by a
   * route that would then throw away the principal it yielded. A `bind` link (#2817) is
   * exchanged ONLY when asked for by name, with its presenter: no other route spends one.
   */
  mode?: 'act' | 'become' | 'bind',
  /**
   * `bind` only (#2817): the principal whose own session presents the link, as the caller's
   * authentication resolved it. The link is exchanged only by the member it names.
   */
  presenter?: PrincipalId,
): Promise<CapabilityExchange | null> {
  if (!plausible(secret, CAPABILITY_SECRET_PREFIX)) return null;
  const tokenHash = await capabilityTokenHash(secret);
  const row = deps.sql.query<CapabilityRow>(
    `SELECT ${CAPABILITY_COLUMNS} FROM _substrat_capabilities WHERE token_hash = ?`,
    [tokenHash],
  )[0];
  return row ? exchangeRow(deps, row, mode, presenter) : null;
}

/**
 * A MEMBER INVITE's link, exchanged by its id rather than its secret (K-61 phase 3): for the door
 * that found the invite by the address the issuer verified, and so holds no secret to present.
 * The address is the door's judgement; everything the capability judges is judged here exactly
 * as `exchangeCapability` judges it — expiry, revocation, the single use, the principal's holdings
 * unchanged since the mint — and the exchange is on the spine the same way, as
 * `capability.exercised` with the capability as its actor.
 *
 * Narrower than the secret's exchange, on purpose: only a plain `become` a PRINCIPAL minted with
 * the `label` the caller names — a member invite's shape and label — is exchanged. The platform's
 * own `become` (an owner claim link), a binding invite (a `become` carrying a `bind`), a `bind`
 * link, an `act` share and a principal's `become` minted for anything else answer `null` with their
 * use untaken: each of those is redeemed by its secret, by whoever presents it. A host verb, never a
 * module one — `ctx` has no way to name a capability to exchange.
 */
export async function exchangeBecomeLinkById(
  deps: CapabilityExchangeDeps,
  id: unknown,
  label: string,
): Promise<CapabilityExchange | null> {
  const parsed = capabilityIdSchema.safeParse(id);
  if (!parsed.success) return null;
  const row = deps.sql.query<CapabilityRow>(
    `SELECT ${CAPABILITY_COLUMNS} FROM _substrat_capabilities WHERE id = ?`,
    [parsed.data],
  )[0];
  if (!row || row.mode !== 'become' || row.label !== label || actionOf(row) !== null) return null;
  if (typeof capabilityAuthor.parse(JSON.parse(row.minted_by)) !== 'string') return null;
  return exchangeRow(deps, row, 'become');
}

/** The exchange of a row already found — by its secret's hash, or (a member invite) by its id. */
async function exchangeRow(
  deps: CapabilityExchangeDeps,
  row: CapabilityRow,
  mode?: 'act' | 'become' | 'bind',
  presenter?: PrincipalId,
): Promise<CapabilityExchange | null> {
  if (!capabilityExchangeable(row, deps.now)) return null;
  if (mode !== undefined && row.mode !== mode) return null;
  const author = capabilityAuthor.parse(JSON.parse(row.minted_by));
  const minter = typeof author === 'string' ? author : null;
  // A `bind` link (#2817) is presented by the member it names, who must still be one: the
  // exchange yields nobody new, it binds someone who already is somebody here. Without a
  // presenter — any exchange but `bind`'s — it is refused here, its use untaken.
  if (row.mode === 'bind') {
    if (presenter === undefined || presenter !== row.principal || !deps.holdings) return null;
    if ((await deps.holdings(presenter)).permissions.length === 0) return null;
  }
  if (row.mode === 'become' && minter) {
    // A principal minted it (#1686): the bound held against what its principal held THEN. If
    // that has changed in any way since — a role raised or lowered, a grant added, an org joined,
    // a role redefined — the link is revoked here, with no revoker, and refused: the one answer
    // a refusal always gets, and nothing written beyond the revoke. Its use is never taken.
    if (!deps.holdings || !row.target_digest) return null;
    const held = await deps.holdings(principalIdSchema.parse(row.principal));
    if ((await storedDigest(row, held)) !== row.target_digest) {
      markRevoked(deps.sql, capabilityIdSchema.parse(row.id), null, deps.now, 'holdings-changed');
      return null;
    }
  }
  // A binding invite (#1686): the record must still be bindable by this link's minter — the
  // binding declared, the record there and naming nobody, the minter still holding the key on it.
  // Judged before the use is taken, so a refusal writes nothing and the link stays as it was:
  // a minter who has lost the key, or left, makes the link refuse, with the one answer.
  const action = row.mode === 'act' ? null : actionOf(row);
  if (row.mode === 'bind' && !action) return null;
  let bind: { entity: EntityRef; binding: Parameters<typeof bindIn>[1]; mintedBy: PrincipalId } | null = null;
  if (action) {
    const allowed = deps.allowed;
    if (!allowed || !minter) return null;
    const judged = await judgeBind(deps.sql, (p, e) => allowed(minter, p, e), action.entity);
    if (!judged.ok) return null;
    bind = { entity: action.entity, binding: judged.binding, mintedBy: minter };
  }
  const taken = deps.sql.exec(
    `UPDATE _substrat_capabilities SET uses = uses + 1, last_used_at = ?
     WHERE id = ? AND uses = ?`,
    [deps.now, row.id, row.uses],
  );
  if (taken.changes !== 1) return null;
  const id = capabilityIdSchema.parse(row.id);
  const uses = row.uses + 1;

  if (row.mode === 'bind') {
    // The link's own spine record is the record's `entity.holder-bound`, which names it. `bind`
    // is set: a `bind` row without an action was refused above, and its judgement passed.
    const { entity, binding, mintedBy } = bind!;
    const principal = principalIdSchema.parse(row.principal);
    bindIn(deps.sql, binding, entity, principal, { capabilityId: id, mintedBy }, (event) => deps.emit(id, event));
    return { kind: 'principal', capabilityId: id, principal, bound: entity };
  }
  if (row.mode === 'become') {
    const principal = principalIdSchema.parse(row.principal);
    // In the same transaction as the use: a fault inside rolls the use back with it.
    if (bind) bindIn(deps.sql, bind.binding, bind.entity, principal, { capabilityId: id, mintedBy: bind.mintedBy }, (event) => deps.emit(id, event));
    const payload: CapabilityExercisedPayload = {
      capabilityId: id,
      mode: 'become',
      uses,
      maxUses: row.max_uses,
      sessionExpiresAt: null,
      principal,
    };
    deps.emit(id, {
      type: CAPABILITY_EXERCISED,
      schemaVersion: 1,
      entity: { entityType: 'capability', entityId: id },
      piiClass: 'none',
      payload,
    });
    return { kind: 'principal', capabilityId: id, principal, ...(bind ? { bound: bind.entity } : {}) };
  }

  const grant = capabilityGrantOf(row);
  if (!grant) return null;
  const ttlEnd = new Date(Date.parse(deps.now) + CAPABILITY_SESSION_TTL_MS).toISOString();
  const expiresAt = (row.expires_at !== null && row.expires_at < ttlEnd
    ? row.expires_at
    : ttlEnd) as Instant;
  const sessionToken = mintCapabilitySessionToken();
  // Bounded (see CAPABILITY_SESSION_PRUNE_BATCH) — a subquery LIMIT rather than
  // `DELETE … LIMIT`, which SQLite accepts only when built with an option neither host
  // promises. The expiry index makes the inner select a range seek.
  deps.sql.exec(
    `DELETE FROM _substrat_capability_sessions WHERE token_hash IN (
       SELECT token_hash FROM _substrat_capability_sessions WHERE expires_at <= ? LIMIT ?)`,
    [deps.now, CAPABILITY_SESSION_PRUNE_BATCH],
  );
  deps.sql.exec(
    `INSERT INTO _substrat_capability_sessions (token_hash, capability_id, created_at, expires_at)
     VALUES (?, ?, ?, ?)`,
    [await capabilityTokenHash(sessionToken), id, deps.now, expiresAt],
  );
  const payload: CapabilityExercisedPayload = {
    capabilityId: id,
    mode: 'act',
    uses,
    maxUses: row.max_uses,
    sessionExpiresAt: expiresAt,
    principal: null,
  };
  deps.emit(id, {
    type: CAPABILITY_EXERCISED,
    schemaVersion: 1,
    entity: grant.entity,
    piiClass: 'none',
    payload,
  });
  return { kind: 'session', capabilityId: id, sessionToken, expiresAt, entity: grant.entity };
}

/**
 * The session door's decision, re-made on EVERY invoke inside the operation's transaction
 * (impersonation's per-invoke re-read, for the same reason): a stub is a capability of its
 * own and nothing takes it away, so a revocation checked only when the stub was minted
 * would stop everyone except the one caller holding it.
 *
 * Refuses an unknown or expired session and a revoked or expired capability as
 * `unauthenticated` — the credential no longer works, and re-opening a live link is the
 * remedy — and an operation outside the capability's allowlist as `forbidden`. None of
 * these is a K-35 denial: no permission key was checked, and the denial log records
 * enforced checks. The handler's own checks, once it runs, are.
 * `attachmentRead` is true only at the dedicated attachment reader boundary; ordinary
 * operation resolution leaves the independent attachment field out of its decision.
 */
export function resolveCapabilitySession(
  sql: ScopedSql,
  sessionHash: string,
  now: Instant,
  operation: string,
  attachmentRead = false,
): CapabilityId {
  const session = sql.query<{ capability_id: string; expires_at: string }>(
    `SELECT capability_id, expires_at FROM _substrat_capability_sessions WHERE token_hash = ?`,
    [sessionHash],
  )[0];
  if (!session || session.expires_at <= now) {
    throw substratError('unauthenticated', 'capability session is unknown or has expired');
  }
  const q = capabilityByIdQuery(session.capability_id);
  const row = sql.query<CapabilityRow>(q.sql, q.params)[0];
  if (!row || row.mode !== 'act' || !capabilityLive(row, now)) {
    throw substratError('unauthenticated', 'capability has been revoked or has expired');
  }
  if (row.operations !== null) {
    const allowed = JSON.parse(row.operations) as string[];
    const optedIntoAttachmentRead =
      attachmentRead && row.attachments === 'read' && CAPABILITY_ATTACHMENT_READ_OPERATIONS.has(operation);
    if (!allowed.includes(operation) && !optedIntoAttachmentRead) {
      throw substratError(
        'forbidden',
        `capability ${row.id} may not invoke '${operation}' — it is not on the capability's ` +
          'operation list',
        { reason: 'capability_operation' },
      );
    }
  }
  return capabilityIdSchema.parse(row.id);
}

/**
 * The refusal of an attachment WRITE through a capability (#1686) — an upload or a remove,
 * whatever keys the capability carries. The ONE refusal for it: both adapters' capability
 * attachment surfaces throw this, so "a link share cannot write a file" has one wording.
 *
 * Why not the write key's own check: a capability that carries `writePermission` would pass
 * it. A link share's use is delivering files to whoever holds the link; letting it put bytes
 * into the tenant's store, or take them out, is a different grant that nothing has designed
 * — so the surface refuses it structurally, and the key never gets a say.
 *
 * It IS a K-35 denial when the target's write key is known: the session was live, the call
 * was an ordinary attempt, and the log should show the capability trying. `permission` is
 * that key; left out (a remove naming an id this scope does not know) the refusal still
 * throws — the same answer either way, so a holder cannot learn which ids exist — but
 * carries no key, and the denial log records only enforced checks.
 */
export function capabilityAttachmentWriteRefused(
  capability: CapabilityId,
  operation: 'attachments.upload' | 'attachments.remove',
  node: { tenantId: Node['tenantId']; scopeId: Node['scopeId'] },
  permission?: PermissionKey,
): PermissionDenied {
  return new PermissionDenied(
    `capability ${capability} may not ${operation === 'attachments.upload' ? 'upload' : 'remove'} ` +
      'an attachment — a link share reads files, it never writes them',
    permission === undefined ? undefined : { permission, node },
  );
}

/** Is `token` shaped like a session token at all? Checked before it is hashed or sent anywhere. */
export const plausibleSessionToken = (token: unknown): token is string =>
  plausible(token, CAPABILITY_SESSION_PREFIX);

/** Is `secret` shaped like a capability secret at all — the exchange's own first check (#1686). */
export const plausibleCapabilitySecret = (secret: unknown): secret is string =>
  plausible(secret, CAPABILITY_SECRET_PREFIX);

/**
 * The platform's mint (`HostAdmin.mintCapability`) — a `become` capability, which is the
 * only kind the platform mints and the only way one is minted in this first cut (see
 * `becomeCapabilityInput`). No spine event: a platform actor's act is the admin log's to
 * record, and the adapter records it there.
 */
/**
 * A platform mint's input, parsed and held to its one rule beyond the shape: an expiry in
 * the future. Its own function so a host whose storage sits across an RPC boundary can run
 * it on the near side, where a typed refusal still reaches the caller as one — the same
 * check `mintBecomeCapability` makes, not a second copy of it.
 */
export function checkBecomeInput(raw: BecomeCapabilityInput, now: Instant): BecomeCapabilityInput {
  const input = becomeCapabilityInput.parse(raw);
  if (input.expiresAt <= now) {
    throw substratError(
      'validation_failed',
      `mintCapability: expiresAt ${input.expiresAt} is not in the future`,
    );
  }
  return input;
}

export async function mintBecomeCapability(
  sql: ScopedSql,
  raw: BecomeCapabilityInput,
  actor: PlatformActorId,
  now: Instant,
): Promise<MintedCapability> {
  const input = checkBecomeInput(raw, now);
  return insertBecome(sql, input, { platform: actor }, now);
}

/**
 * The one `become` row write, for the platform's mint and a principal's alike: a fresh id and
 * secret, the secret's hash stored, the secret returned once.
 */
async function insertBecome(
  sql: ScopedSql,
  input: { principal: PrincipalId; expiresAt?: Instant; maxUses: number; label?: string },
  author: CapabilityAuthor,
  now: Instant,
  /** A principal's mint only: the target's `holdingsDigest` now. */
  targetDigest: string | null = null,
  /** A principal's mint only (#1686): the action the exchange also does. */
  action: CapabilityAction | null = null,
  /** #2817: a `bind` link is the same row, presented by its principal rather than becoming them. */
  mode: 'become' | 'bind' = 'become',
): Promise<MintedCapability> {
  const id = capabilityIdSchema.parse(ulid());
  const secret = mintCapabilitySecret();
  sql.exec(
    `INSERT INTO _substrat_capabilities
       (id, token_hash, mode, label, entity_type, entity_id, permissions, operations, attachments,
        principal, minted_by, minted_at, expires_at, max_uses, uses, target_digest, action)
     VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, 0, ?, ?)`,
    [
      id,
      await capabilityTokenHash(secret),
      mode,
      input.label ?? null,
      input.principal,
      JSON.stringify(author),
      now,
      input.expiresAt ?? null,
      input.maxUses,
      targetDigest,
      action === null ? null : JSON.stringify(action),
    ],
  );
  return { id, secret, expiresAt: input.expiresAt ?? null };
}

/**
 * The one revoke write: stamps `author` once, on a row not yet revoked. True when this call did.
 * `null` is the kernel's own revoke — a link whose principal's holdings changed (#1686) — which no
 * person or platform actor made, and is recorded with no revoker.
 */
function markRevoked(
  sql: ScopedSql,
  id: CapabilityId,
  author: CapabilityAuthor | null,
  now: string,
  /** The kernel's own revoke says why. */
  reason: 'holdings-changed' | null = null,
): boolean {
  return (
    sql.exec(
      `UPDATE _substrat_capabilities SET revoked_at = ?, revoked_by = ?, revoked_reason = ?
       WHERE id = ? AND revoked_at IS NULL`,
      [now, author === null ? null : JSON.stringify(author), reason, id],
    ).changes === 1
  );
}

/**
 * Revoke every binding link (#2818) still exchangeable on `entity` — unrevoked, unexpired, under
 * its use limit, its `bind` naming that record — with `by` as the revoker, and name them, sorted.
 * An unbind and a person's erasure run it inside their own transaction: a link must not outlive
 * the binding it was made for. A used-up or expired link is left as it reads; a row whose action
 * does not decode is skipped, since it names no record (its exchange refuses it all the same).
 * `by` null is the kernel's own revoke (an erasure's), recorded with no revoker.
 */
export function revokeBindLinksIn(sql: ScopedSql, entity: EntityRef, by: PrincipalId | null, now: string): CapabilityId[] {
  const revoked: CapabilityId[] = [];
  for (const row of sql.query<{ id: string; action: string }>(
    `SELECT id, action FROM _substrat_capabilities
      WHERE mode IN ('become', 'bind') AND action IS NOT NULL AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > ?) AND (max_uses IS NULL OR uses < max_uses)`,
    [now],
  )) {
    const action = decodedAction(row.action);
    if (action?.entity.entityType !== entity.entityType || action.entity.entityId !== entity.entityId) continue;
    const id = capabilityIdSchema.parse(row.id);
    if (markRevoked(sql, id, by, now)) revoked.push(id);
  }
  return revoked.sort();
}

/**
 * Revoke every `bind` link (#2817) still exchangeable for `principal` — unrevoked, unexpired, under
 * its use limit — what a person's erasure runs, by the kernel itself (no revoker): a link naming
 * someone who is being erased must not bind them afterwards. A used or expired link is left as it
 * reads, as `revokeBindLinksIn` leaves one: it is evidence of what happened, and binds nobody. Only
 * `bind` rows: a `become` link's principal is the seat it yields, not a person.
 */
export function revokeBindLinksFor(sql: ScopedSql, principal: string, now: string): void {
  // Read first: an erasure that holds nothing for its subject writes nothing.
  for (const { id } of sql.query<{ id: string }>(
    `SELECT id FROM _substrat_capabilities
      WHERE mode = 'bind' AND principal = ? AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > ?) AND (max_uses IS NULL OR uses < max_uses)`,
    [principal, now],
  )) {
    markRevoked(sql, capabilityIdSchema.parse(id), null, now);
  }
}

/**
 * A person's erasure also ends what they made and what would make somebody else them: every
 * capability minted by `principal`, every `become` link to them, and every download or upload link
 * they minted, each with no revoker. An `act` capability is taken while unexpired, used up or not,
 * since a session it already gave out still acts; a `become` or `bind` link only while it can still
 * be exchanged, since a used one is evidence. Returns how many it revoked.
 */
export function revokeLinksOfErased(sql: ScopedSql, principal: string, now: string): number {
  // Read first: an erasure that holds nothing for its subject writes nothing.
  let revoked = 0;
  for (const { id } of sql.query<{ id: string }>(
    `SELECT id FROM _substrat_capabilities
      WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
        AND (mode = 'act' OR max_uses IS NULL OR uses < max_uses)
        AND (minted_by = ? OR (mode = 'become' AND principal = ?))`,
    [now, JSON.stringify(principal), principal],
  )) {
    if (markRevoked(sql, capabilityIdSchema.parse(id), null, now)) revoked += 1;
  }
  // A download or upload link reads or writes as its minter, whose roles an erasure leaves.
  for (const { id } of sql.query<{ id: string }>(
    'SELECT id FROM _substrat_download_links WHERE minted_by = ? AND revoked_at IS NULL AND expires_at > ?',
    [principal, now],
  )) {
    sql.exec('UPDATE _substrat_download_links SET revoked_at = ? WHERE id = ?', [now, id]);
    revoked += 1;
  }
  for (const { id } of sql.query<{ id: string }>(
    `SELECT id FROM _substrat_upload_links
      WHERE minted_by = ? AND revoked_at IS NULL AND redeemed_at IS NULL AND expires_at > ?`,
    [principal, now],
  )) {
    sql.exec('UPDATE _substrat_upload_links SET revoked_at = ? WHERE id = ?', [now, id]);
    revoked += 1;
  }
  return revoked;
}

/** A stored action, or null when it does not decode. */
function decodedAction(text: string): CapabilityAction | null {
  try {
    const parsed = capabilityAction.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Where each named `become` link stands (#1686), in the order asked — what a pending-invite list
 * shows beside each invite. A capability the scope does not hold reads as `revoked`, never `open`.
 *
 * A principal-minted link that would otherwise read `open` is judged as its exchange would judge
 * it: its principal's holdings are read now (`holdings`) and compared with the digest taken at
 * mint, and a link whose principal changed since reads `revoked` / `holdings-changed` — before
 * anybody has tried it. Nothing is written on a read: the exchange is what revokes it. One with no
 * digest, or with no `holdings` to judge it by, reads `revoked`, as its exchange refuses it.
 */
export async function readBecomeLinkStates(
  sql: ScopedSql,
  ids: readonly string[],
  now: Instant,
  holdings?: (principal: PrincipalId) => Promise<Holdings>,
): Promise<BecomeLinkState[]> {
  assertBecomeLinkStateIds(ids);
  const states: BecomeLinkState[] = [];
  for (const raw of ids) {
    const q = capabilityByIdQuery(capabilityIdSchema.parse(raw));
    const row = sql.query<CapabilityRow>(q.sql, q.params)[0];
    states.push(await becomeLinkStateOf(row, now, holdings));
  }
  return states;
}

/**
 * `becomeLinkStates`' bound on how many links one call names (`BECOME_LINK_STATES_MAX_IDS`):
 * refused over it, never truncated — a caller asks in pages. Its own function so a host whose
 * storage sits across an RPC boundary checks on the near side, where the typed refusal survives.
 */
export function assertBecomeLinkStateIds(ids: readonly string[]): void {
  if (ids.length > BECOME_LINK_STATES_MAX_IDS) {
    throw substratError(
      'validation_failed',
      `becomeLinkStates: ${ids.length} ids is more than ${BECOME_LINK_STATES_MAX_IDS} — ask in pages`,
    );
  }
}

async function becomeLinkStateOf(
  row: CapabilityRow | undefined,
  now: Instant,
  holdings: ((principal: PrincipalId) => Promise<Holdings>) | undefined,
): Promise<BecomeLinkState> {
  if (!row || row.mode !== 'become') return { state: 'revoked', reason: null };
  if (row.revoked_at !== null) {
    return { state: 'revoked', reason: row.revoked_reason === 'holdings-changed' ? 'holdings-changed' : null };
  }
  if (row.expires_at !== null && row.expires_at <= now) return { state: 'expired', reason: null };
  if (row.max_uses !== null && row.uses >= row.max_uses) return { state: 'used', reason: null };
  if (typeof JSON.parse(row.minted_by) === 'string') {
    if (!holdings || !row.target_digest) return { state: 'revoked', reason: null };
    const held = await holdings(principalIdSchema.parse(row.principal));
    if ((await storedDigest(row, held)) !== row.target_digest) return { state: 'revoked', reason: 'holdings-changed' };
  }
  return { state: 'open', reason: null };
}

/**
 * A canonical digest of what a principal holds (#1686): the role KEYS it holds at the node, as
 * assigned, the permissions granted to it directly at the node, and its entity-narrowed grants —
 * at scope and tenant level, through its orgs — each sorted and deduplicated, so two reads of the
 * same holdings in any order give the same digest. Taken when a principal mints a `become` for it,
 * and again at the exchange: a role assigned or taken away, a grant added or removed, an org joined
 * or left, all change it, and the link dies.
 *
 * Role KEYS, not their expansions, deliberately: a role's definition is the vertical's code,
 * re-projected on a push and reviewed at the permission-diff checkpoint — nothing an inviter
 * controls. Expanding it would revoke every open invite at a role whenever a release adds a key to
 * that role. The price, by design: a REDEFINITION can make the invitee hold more than the minter
 * held when it minted — a release that widens the role widens what the link becomes. That is a
 * change only code or staff make (`defineRole` has no HTTP route), never an inviter.
 *
 * What the digest deliberately does not see, so nobody relies on it as a reach check:
 * - the LEVEL a grant is held at — a key moved between the scope and the tenant node leaves it
 *   unchanged, as the mint bound compares the same flattened set (`holdingsOf` merges the levels);
 * - reach that grows under a narrowed grant's entity through `ctx.link` / `ctx.relink` — the
 *   minter's coverage of that entity was checked through `check`, whose reach grows the same way;
 * - module authority decided from a principal column (an assignee, an author) rather than a tuple
 *   — neither the bound nor the digest sees it.
 * None of these three lets the link yield more than its minter held (a role redefinition can, by
 * design — see above): the identity a link binds is per
 * (scope, sub), so what it becomes is this principal in this scope only. The first two are judged
 * by the same checker, over the same flattened set and the same walk, that bounded the minter;
 * the third is a row the scope itself points at this principal, as it would for any member it
 * names — and a member invite's principal is minted fresh, so no row names it when its link is.
 */
export async function holdingsDigest(held: Holdings): Promise<string> {
  const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort();
  const canonical = JSON.stringify({
    roles: sorted(held.roles),
    granted: sorted(held.granted),
    narrowed: sorted(held.narrowed.map((n) => `${n.permission} ${n.entity.entityType}:${n.entity.entityId}`)),
  });
  return capabilityTokenHash(canonical);
}

/**
 * The platform's revoke (`HostAdmin.revokeCapability`) — of any capability in the scope,
 * the operator's lever for a leaked link. Returns the row as it stood before, for the admin
 * log, or `undefined` when there is no such capability. Idempotent.
 */
export function revokeCapabilityAsPlatform(
  sql: ScopedSql,
  rawId: string,
  actor: PlatformActorId,
  now: Instant,
): CapabilityRecord | undefined {
  const id = capabilityIdSchema.parse(rawId);
  const q = capabilityByIdQuery(id);
  const row = sql.query<CapabilityRow>(q.sql, q.params)[0];
  if (!row) return undefined;
  markRevoked(sql, id, { platform: actor }, now);
  return capabilityRecordOf(row);
}

// ---------------------------------------------------------------------------
// A principal's `become` (#1686): the bound, the mint, and the revoke a member invite runs.
// ---------------------------------------------------------------------------

/** The pseudo-operation a principal's `become` mint names on its spine event. */
export const CAPABILITY_BECOME_MINT_OPERATION = 'capabilities.mint-become';

/**
 * May `caller` mint a `become` capability for `target` at `node`? (#1686) Becoming someone
 * acquires everything they hold, so the bound is the assignment bound (K-21) applied to the
 * whole of it: the caller must already hold, at the node, every permission the target holds
 * there, and must be able to exercise every entity-narrowed grant the target holds on that same
 * entity. Anything less mints impersonation upward — a lead inviting a stranger in as the owner.
 *
 * The bound is evaluated at mint, against what the target holds then; the exchange does not
 * re-check the minter. It compares the target's holdings instead: a link whose principal's
 * holdings have changed since the mint is revoked rather than exchanged (`exchangeCapability`). So a target holding nothing at the node is refused outright: its empty set would
 * cover trivially, and the link would yield whatever that principal is granted later. A member
 * invite never meets this — it grants the role before it mints.
 *
 * It is also refused for a target some `become` capability has already been exchanged into in
 * this scope (`target-already-claimed`): a principal-minted `become` is for a seat nobody has
 * taken, never a second key to someone who already exists. Whether a login is bound to the
 * target outside the scope (an identity directory) is not visible here; the one caller today,
 * a member invite, always targets a principal it has just minted.
 *
 * When the mint may go ahead, the target's `holdingsDigest` — what the mint records, and what the
 * exchange compares against. Otherwise the refusal, as the host answers it — a `Coverage` naming
 * what the caller lacks, as `canAssign`'s does, `target-holds-nothing`, or
 * `target-already-claimed`. A checker with
 * no `holdings` cannot say what the target holds, so the bound refuses rather than guess.
 */
export async function becomeMintCheck(
  deps: { sql: ScopedSql; checker: Pick<PermissionChecker, 'check' | 'covers' | 'holdings'> },
  caller: PrincipalId,
  target: PrincipalId,
  node: Node,
  /**
   * #1686: the record a binding invite binds its claimant to. The caller must hold the binding's
   * key on it, and it must exist and name nobody (`judgeBind`) — the same judgement the exchange
   * makes again.
   */
  bind?: { entity: EntityRef },
): Promise<BecomeMintRefusal | { ok: true; targetDigest: string }> {
  const { checker } = deps;
  if (becomeClaimed(deps.sql, target)) return { ok: false, refused: 'target-already-claimed' };
  if (!checker.holdings) {
    throw substratError('unavailable', 'this permission checker cannot read what a principal holds — refusing to mint a become capability');
  }
  const held = await checker.holdings({ kind: 'principal', id: target }, node);
  if (held.permissions.length === 0) return { ok: false, refused: 'target-holds-nothing' };
  const coverage = await coversHoldings(checker, caller, held, node);
  if (coverage) return { ok: false, coverage };
  if (bind) {
    const judged = await judgeBind(deps.sql, allowedFor(checker, caller, node), bind.entity);
    if (!judged.ok) return judged;
  }
  return { ok: true, targetDigest: await holdingsDigest(held) };
}

/** Has any `become` capability for `principal` been exchanged in this scope — platform-minted or not? */
function becomeClaimed(sql: ScopedSql, principal: PrincipalId): boolean {
  return (
    sql.query<{ one: number }>(
      `SELECT 1 AS one FROM _substrat_capabilities WHERE mode = 'become' AND principal = ? AND uses > 0 LIMIT 1`,
      [principal],
    ).length > 0
  );
}

/** Does `principal` hold a key on an entity at `node` now — the checker's `check`, as a binding's bound asks it (#1686). */
export const allowedFor =
  (checker: Pick<PermissionChecker, 'check'>, principal: PrincipalId, node: Node) =>
  async (permission: PermissionKey, entity: EntityRef): Promise<boolean> =>
    (await checker.check({ kind: 'principal', id: principal }, permission, node, entity)).allowed;

/**
 * Does `caller` hold everything in `held` at `node`? Node-level keys compared as `covers`
 * compares, and each entity-narrowed grant re-asked through `check` on its entity. Null when it
 * does; otherwise the refusal naming what is lacked.
 */
async function coversHoldings(
  checker: Pick<PermissionChecker, 'check' | 'covers'>,
  caller: PrincipalId,
  held: Holdings,
  node: Node,
): Promise<Extract<Coverage, { covered: false }> | null> {
  const nodeLevel = await checker.covers({ kind: 'principal', id: caller }, held.permissions, node);
  const missing = new Set<PermissionKey>(nodeLevel.covered ? [] : nodeLevel.missing);
  for (const { permission, entity } of held.narrowed) {
    if (missing.has(permission)) continue;
    if (!(await checker.check({ kind: 'principal', id: caller }, permission, node, entity)).allowed) missing.add(permission);
  }
  return missing.size === 0 ? null : { covered: false, missing: [...missing] as [PermissionKey, ...PermissionKey[]] };
}

/**
 * A principal's `become` mint (#1686) — the write a member invite makes once `becomeMintCheck`
 * has said yes, in the same scope task. Recorded with the principal as its minter, and on the
 * spine as `capability.become-minted` through `emit`, whose actor the host stamps as `minter`.
 * No expiry unless one is given, as an invite has never had one; the use limit is required.
 */
export async function mintBecomeCapabilityAsPrincipal(
  deps: { sql: ScopedSql; now: Instant; emit: (event: DomainEventInput) => void },
  minter: PrincipalId,
  raw: PrincipalBecomeCapabilityInput,
  /** `becomeMintCheck`'s answer: the target's holdings now, which the exchange compares against. */
  targetDigest: string,
): Promise<MintedCapability> {
  const input = principalBecomeCapabilityInput.parse(raw);
  if (input.expiresAt !== undefined && input.expiresAt <= deps.now) {
    throw substratError('validation_failed', `mintBecomeCapability: expiresAt ${input.expiresAt} is not in the future`);
  }
  const action: CapabilityAction | null = input.bind ? { kind: 'bind', entity: input.bind.entity } : null;
  const minted = await insertBecome(deps.sql, input, minter, deps.now, action ? `${BIND_DIGEST_PREFIX}${targetDigest}` : targetDigest, action);
  const payload: CapabilityBecomeMintedPayload = {
    capabilityId: minted.id,
    principal: input.principal,
    expiresAt: input.expiresAt ?? null,
    maxUses: input.maxUses,
    label: input.label ?? null,
    mintedBy: minter,
    ...(action ? { action } : {}),
  };
  deps.emit({
    type: CAPABILITY_BECOME_MINTED,
    schemaVersion: 1,
    entity: { entityType: 'capability', entityId: minted.id },
    piiClass: 'none',
    payload,
  });
  return minted;
}

/** The pseudo-operation a principal's `bind` link mint names on its spine event (#2817). */
export const CAPABILITY_BIND_MINT_OPERATION = 'capabilities.mint-bind';

/**
 * May `caller` mint a `bind` link (#2817) binding `target` to `entity` at `node`? The binding's own
 * judgement (`judgeBind`, the caller's key asked first, so a caller without it learns nothing about
 * the record), and then the target: a member, holding something at the node — a link for nobody
 * the scope knows would bind whoever is later given that id. Neither `target-already-claimed` nor
 * a holdings bound: no principal changes hands, so nothing the target holds is acquired by anyone.
 * The exchange makes both judgements again.
 */
export async function bindLinkMintCheck(
  deps: { sql: ScopedSql; checker: Pick<PermissionChecker, 'check' | 'holdings'> },
  caller: PrincipalId,
  target: PrincipalId,
  node: Node,
  entity: EntityRef,
): Promise<Exclude<BoundedBindLinkMint, { ok: true }> | { ok: true }> {
  const judged = await judgeBind(deps.sql, allowedFor(deps.checker, caller, node), entity);
  if (!judged.ok) return judged;
  if (!deps.checker.holdings) {
    throw substratError('unavailable', 'this permission checker cannot read what a principal holds — refusing to mint a bind link');
  }
  const held = await deps.checker.holdings({ kind: 'principal', id: target }, node);
  if (held.permissions.length === 0) return { ok: false, refused: 'target-holds-nothing' };
  return { ok: true };
}

/**
 * A principal's `bind` link mint (#2817) — the write a host makes once `bindLinkMintCheck` has said
 * yes, in the same scope task. Single use; on the spine as `capability.bind-minted` on the record,
 * through `emit`, whose actor the host stamps as `minter`.
 */
export async function mintBindLinkAsPrincipal(
  deps: { sql: ScopedSql; now: Instant; emit: (event: DomainEventInput) => void },
  minter: PrincipalId,
  raw: PrincipalBindLinkInput,
): Promise<MintedCapability> {
  const input = principalBindLinkInput.parse(raw);
  if (input.expiresAt !== undefined && input.expiresAt <= deps.now) {
    throw substratError('validation_failed', `mintBindLink: expiresAt ${input.expiresAt} is not in the future`);
  }
  const minted = await insertBecome(
    deps.sql,
    { principal: input.principal, expiresAt: input.expiresAt, maxUses: 1, label: input.label },
    minter,
    deps.now,
    null,
    { kind: 'bind', entity: input.entity },
    'bind',
  );
  const payload: CapabilityBindMintedPayload = {
    capabilityId: minted.id,
    principal: input.principal,
    entity: input.entity,
    expiresAt: input.expiresAt ?? null,
    label: input.label ?? null,
    mintedBy: minter,
  };
  deps.emit({ type: CAPABILITY_BIND_MINTED, schemaVersion: 1, entity: input.entity, piiClass: 'none', payload });
  return minted;
}

/**
 * Revoke a `become` capability a PRINCIPAL minted (#1686) — what withdrawing a member invite
 * does to its link, recorded with `by` as the revoker. Only such a row: a platform-minted one
 * (an owner claim link) is the platform's to revoke, and an `act` one is `ctx.capabilities`'.
 *
 * Bounded here, not only by the caller: `by` must be the link's minter, or hold everything its
 * principal holds now — whoever could have minted it, as a module's revoke of an `act` link is
 * open to whoever could have minted that. A refusal writes nothing. `revoked` is true when this
 * call revoked it; false when it was already revoked or is not such a row.
 */
export async function revokeBecomeCapabilityAsPrincipal(
  deps: { sql: ScopedSql; checker: Pick<PermissionChecker, 'check' | 'covers' | 'holdings'>; node: Node; now: Instant },
  rawId: string,
  by: PrincipalId,
): Promise<BoundedBecomeRevoke> {
  const id = capabilityIdSchema.parse(rawId);
  const q = capabilityByIdQuery(id);
  const row = deps.sql.query<CapabilityRow>(q.sql, q.params)[0];
  const minter: unknown = row ? JSON.parse(row.minted_by) : null;
  if (!row || row.mode !== 'become' || typeof minter !== 'string') return { ok: true, revoked: false };
  if (minter !== by) {
    if (!deps.checker.holdings) {
      throw substratError('unavailable', 'this permission checker cannot read what a principal holds — refusing to revoke a become capability');
    }
    const held = await deps.checker.holdings({ kind: 'principal', id: principalIdSchema.parse(row.principal) }, deps.node);
    const coverage = await coversHoldings(deps.checker, by, held, deps.node);
    if (coverage) return { ok: false, coverage };
  }
  return { ok: true, revoked: markRevoked(deps.sql, id, by, deps.now) };
}
