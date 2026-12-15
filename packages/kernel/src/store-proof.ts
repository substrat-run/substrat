import {
  STORE_PROOF_PREFIX,
  STORE_PROOF_REFUSED,
  STORE_PROOF_TTL_SECONDS,
  isStoreProofShape,
  storeCatalogOperation,
  substratError,
  type CheckSubject,
  type Decision,
  type EntityRef,
  type Instant,
  type PermissionKey,
  type StoreProof,
} from '@substrat-run/contracts';
import { toBase64url } from './base64url.js';
import { capabilityTokenHash } from './capability.js';
import { assertAllowed } from './permission-checker.js';
import type { ScopedSql } from './scope-host.js';
import { ulid } from './ulid.js';

/**
 * The kernel half of store proofs (#2996, K-64), written once for both adapters, as
 * `download-link.ts` is for download links.
 *
 * **The mint.** `ctx.storeProof(binding, operation)` checks the key the vertical declared for that
 * store operation (`definePermissions({ stores })`), as the operation's caller, and writes a row in the
 * scope's own spine inside the operation's transaction. The secret leaves the kernel once, in the
 * return value. A rollback takes the row with it, so a proof from an operation that failed redeems
 * nothing: it is worth nothing outside a transaction that committed.
 *
 * **The redemption.** The store's door (the host's `getScopeStore` stub, on every transport) redeems
 * the proof before it sends the call. It must name this scope's row, the same binding, the same
 * operation and the same principal the stub was opened for, be unexpired and unspent. It is spent by
 * the redemption, whether the store then answers or not: one proof is one call, and a retry needs a
 * new one. Every refusal is the same `forbidden` with reason `store_proof_refused`, so a holder of a
 * wrong proof learns nothing about which part was wrong.
 *
 * **What it binds.** Scope: the row lives in the scope's own storage, so another scope finds nothing.
 * Binding and operation: on the row, compared at redemption. Principal: the minting operation's
 * caller, compared with the stub's. Expiry: {@link STORE_PROOF_TTL_SECONDS} from the operation's
 * instant. Replay: the row is spent once.
 *
 * **Who may mint.** A principal, recorded as itself. Or a module's system door (K-64, #2995), recorded
 * as the app through that module ({@link appStoreProofMinter}): the key is checked against the
 * module's own `system:` grants in the scope, and the only door that spends such a proof is the child
 * store door for the app as itself, where the child's type accepts `app` (`getChildScopeStore`). No
 * person's id can be that name, since a principal id is a ULID, and the direct store door refuses it.
 * A consumer's checks allow unconditionally, so "the key was checked" would be vacuous; a capability
 * session and a peer have no host code waiting to make the call. A read-only impersonation is refused,
 * since its transaction never commits.
 *
 * **The secret.** 256 bits behind `sbsp_`; only its SHA-256 is stored, and the lookup is an indexed
 * equality on the hash in SQL, as for every other kernel secret.
 */

declare const crypto: {
  getRandomValues<T extends Uint8Array>(array: T): T;
};

export const STORE_PROOF_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_store_proofs (
    id TEXT PRIMARY KEY,
    -- SHA-256 hex of the secret. The secret itself is stored NOWHERE.
    token_hash TEXT NOT NULL UNIQUE,
    binding TEXT NOT NULL,
    operation TEXT NOT NULL,
    -- The principal whose operation checked the key, and the only one whose stub may redeem it.
    minted_by TEXT NOT NULL,
    minted_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    -- Set by the one redemption. A spent proof is refused like an unknown one.
    redeemed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS _substrat_store_proofs_expires
    ON _substrat_store_proofs (expires_at);
`;

/** The tables `STORE_PROOF_DDL` builds — what a copy of a scope leaves behind. */
export const STORE_PROOF_TABLE_NAMES = ['_substrat_store_proofs'] as const;

/** What the mint needs: the operation's own seams, and the vertical's declared store keys. */
export interface StoreProofVerbDeps {
  /** RAW spine access inside the operation's own transaction. */
  sql: ScopedSql;
  subject: CheckSubject;
  /** True when this context is a consumer's, whose checks allow unconditionally. */
  consumer: boolean;
  /**
   * The clock read when the proof is minted, not the operation's stable instant: a proof's minute
   * starts at its mint, so a handler that ran long before minting still hands out a whole one.
   */
  now: Instant;
  /** The operation's OWN check, so the key's pass is one of its authorizations. */
  check: (permission: PermissionKey, entity?: EntityRef) => Promise<Decision>;
  assertWrites: (verb: string) => void;
  /** This invocation's minted secrets — the tripwire on its writes reads them. */
  minted: string[];
  /** The key the vertical declared for a store operation, or `undefined`. */
  keyOf: (binding: string, operation: string) => string | undefined;
  /** How long a proof lives. {@link STORE_PROOF_TTL_SECONDS} unless a host is told otherwise. */
  ttlSeconds?: number;
}

const VERB = 'ctx.storeProof';
const BINDING = /^[A-Z][A-Z0-9_]*$/;

/** A fresh proof secret: 256 bits, base64url, prefixed. Only its hash is ever stored. */
function mintStoreProofSecret(): string {
  return STORE_PROOF_PREFIX + toBase64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** What marks a proof minted by the app through one of its modules, never a person's id. */
const APP_MINTER_PREFIX = 'app:';

/**
 * The name a proof minted through `moduleId`'s system door is recorded under, and the name the child
 * store door for the app as itself spends it under (K-64, #2995).
 */
export function appStoreProofMinter(moduleId: string): string {
  return `${APP_MINTER_PREFIX}${moduleId}`;
}

/** Whether `principal` is an app's minter name ({@link appStoreProofMinter}), which only the child store door may spend under. */
export function isAppStoreProofMinter(principal: string): boolean {
  return principal.startsWith(APP_MINTER_PREFIX);
}

/** `ctx.storeProof`: check the store operation's key and record a proof of it. See the file header. */
export async function mintStoreProof(deps: StoreProofVerbDeps, binding: unknown, operation: unknown): Promise<StoreProof> {
  deps.assertWrites(VERB);
  const minter = deps.consumer
    ? undefined
    : deps.subject.kind === 'principal'
      ? deps.subject.id
      : deps.subject.kind === 'system'
        ? appStoreProofMinter(deps.subject.id)
        : undefined;
  if (minter === undefined) {
    throw substratError(
      'forbidden',
      `${VERB}: only an operation a principal called, or a module's system door, may mint a store proof — ` +
        "a consumer's checks allow unconditionally, and a capability or a peer has no host code to make the call",
      { reason: STORE_PROOF_REFUSED },
    );
  }
  if (typeof binding !== 'string' || !BINDING.test(binding)) {
    throw substratError('validation_failed', `${VERB}: '${String(binding)}' is not a store binding`);
  }
  if (!storeCatalogOperation.safeParse(operation).success) {
    throw substratError('validation_failed', `${VERB}: '${String(operation)}' is not a store operation an app may call`);
  }
  const op = operation as string;
  const key = deps.keyOf(binding, op);
  if (key === undefined) {
    throw substratError(
      'forbidden',
      `${VERB}: store '${binding}' operation '${op}' has no permission key, so it cannot be called. ` +
        'Declare it on definePermissions `stores` (K-64).',
      { reason: STORE_PROOF_REFUSED },
    );
  }
  assertAllowed(await deps.check(key as PermissionKey));

  const secret = mintStoreProofSecret();
  const ttl = deps.ttlSeconds ?? STORE_PROOF_TTL_SECONDS;
  const expiresAt = new Date(Date.parse(deps.now) + ttl * 1000).toISOString();
  // A proof past its expiry redeems nothing, so its row is only weight: each mint clears them.
  deps.sql.exec('DELETE FROM _substrat_store_proofs WHERE expires_at <= ?', [deps.now]);
  deps.sql.exec(
    `INSERT INTO _substrat_store_proofs (id, token_hash, binding, operation, minted_by, minted_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [ulid(), await capabilityTokenHash(secret), binding, op, minter, deps.now, expiresAt],
  );
  deps.minted.push(secret);
  return { proof: secret, binding, operation: op, expiresAt };
}

/** One answer for every refused redemption, so a wrong proof says nothing about which part was wrong. */
const refused = () =>
  substratError('forbidden', 'store call refused: it carries no live proof an operation minted for this store operation', {
    reason: STORE_PROOF_REFUSED,
  });

/** The secret a caller handed the stub: the proof `ctx.storeProof` returned, or its `proof` string. */
export function storeProofSecretOf(proof: unknown): string | undefined {
  if (typeof proof === 'string') return proof;
  if (proof !== null && typeof proof === 'object' && typeof (proof as { proof?: unknown }).proof === 'string') {
    return (proof as { proof: string }).proof;
  }
  return undefined;
}

interface StoreProofRow {
  id: string;
  binding: string;
  operation: string;
  minted_by: string;
  expires_at: string;
  redeemed_at: string | null;
}

/**
 * Spend a proof on one store call. Runs on the scope's own queue, outside any operation, so the read
 * and the write below cannot interleave with another redemption. Refuses unless the proof names a row
 * of this scope, for `binding`, `operation` and `principal`, unexpired and unspent.
 */
export async function redeemStoreProof(
  deps: { sql: ScopedSql; now: Instant },
  secret: unknown,
  expect: { binding: string; operation: string; principal: string },
): Promise<void> {
  if (!isStoreProofShape(secret)) throw refused();
  const row = deps.sql.query<StoreProofRow>(
    'SELECT id, binding, operation, minted_by, expires_at, redeemed_at FROM _substrat_store_proofs WHERE token_hash = ?',
    [await capabilityTokenHash(secret)],
  )[0];
  if (
    !row ||
    row.binding !== expect.binding ||
    row.operation !== expect.operation ||
    row.minted_by !== expect.principal ||
    row.redeemed_at !== null ||
    row.expires_at <= deps.now
  ) {
    throw refused();
  }
  // The row the UPDATE returns, not `changes`: a Durable Object counts a trigger's writes in it too
  // (a live capture's log), which would refuse a good proof after spending it.
  const spent = deps.sql.query<{ id: string }>(
    'UPDATE _substrat_store_proofs SET redeemed_at = ? WHERE id = ? AND redeemed_at IS NULL RETURNING id',
    [deps.now, row.id],
  );
  if (spent.length !== 1) throw refused();
}

/**
 * B5 (owner decision 2026-12-08): the router's ask, before it signs a store call to the store,
 * whether the proof the call carries is one this scope's door spent for `binding` and `operation`,
 * still inside its minute. It does not spend the proof (the door did, in {@link redeemStoreProof},
 * before the call left the app's worker): it confirms a spent one once, and deletes its row in the
 * same statement, so a proof the router has confirmed cannot be sent through it again. A proof the
 * door never spent is refused too, so an app that skips its door cannot reach the store with a proof
 * it minted. The principal is the door's to compare: the router does not know the scope's principal.
 * Every refusal is the redemption's one answer. Runs on the scope's own queue, as the redemption does.
 */
export async function confirmStoreProof(
  deps: { sql: ScopedSql; now: Instant },
  secret: unknown,
  expect: { binding: string; operation: string },
): Promise<void> {
  if (!isStoreProofShape(secret)) throw refused();
  const confirmed = deps.sql.query<{ id: string }>(
    `DELETE FROM _substrat_store_proofs
      WHERE token_hash = ? AND binding = ? AND operation = ? AND redeemed_at IS NOT NULL AND expires_at > ?
      RETURNING id`,
    [await capabilityTokenHash(secret), expect.binding, expect.operation, deps.now],
  );
  if (confirmed.length !== 1) throw refused();
}
