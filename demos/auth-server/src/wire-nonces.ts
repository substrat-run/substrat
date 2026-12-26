import { WIRE_NONCE_DDL, WIRE_NONCE_FULL, claimCarryingWireNonceIn, type WireNonceMemo } from '@substrat-run/kernel';
import type { SqlExec } from './introspect.js';

/**
 * Where a hosted issuer spends the nonce of a signed platform call that changes state (K-58, RFC
 * wire-signing §4), so one envelope is accepted once.
 *
 * The platform's entry verifies the envelope in front of this app as it does in front of any other,
 * and asks the host the bundle registered to claim the nonce in the scope the envelope names. A
 * kernel vertical's scope object does that; this app has no scope host, so its issuer object, which
 * the scope id names, does (`worker.ts` registers it). The tables, the statements and the cap are the
 * kernel's own, so the two answer alike.
 *
 * Store-local, as the kernel's is: the rows describe calls this object accepted and not the issuer's
 * data, so an export leaves them out (`dump.ts`).
 *
 * The tables are made by the claim and not with the issuer's schema: an issuer no signed call reaches
 * (standalone, or a partition) has none, and a claim after a wipe finds them again.
 */
export interface NonceStorage {
  sql: SqlExec;
  transactionSync<T>(fn: () => T): T;
}

/**
 * `true` once per nonce; `false` for one already spent or claimed after `until`. Throws at the cap.
 * `memo` is what the issuer object, the store's only writer, keeps between claims (#NONCEPR).
 */
export function claimIssuerNonce(storage: NonceStorage, nonce: string, until: number, nowSeconds: number, memo: WireNonceMemo = {}): boolean {
  const { sql } = storage;
  const over = {
    all: (statement: string, ...params: (string | number | null)[]) => sql.exec(statement, ...params).toArray(),
    run: (statement: string, ...params: (string | number | null)[]) => {
      sql.exec(statement, ...params);
    },
  };
  // A store from before the ledger is carried into it by the first claim this object makes.
  const answer = claimCarryingWireNonceIn(over, (fn) => storage.transactionSync(fn), () => sql.exec(WIRE_NONCE_DDL), nonce, until, nowSeconds, memo);
  // After the transaction: the answer is the claim's, the throw the entry's to count.
  if (answer === 'full') throw new Error(WIRE_NONCE_FULL);
  return answer;
}
