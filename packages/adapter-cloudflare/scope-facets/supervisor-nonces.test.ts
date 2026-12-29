/**
 * The supervisor's own nonce store (#5385): the ledger it spends a relayed call's nonce in, carried
 * from the store before it on the object's first claim, and one row written per claim.
 */
import { runInDurableObject } from 'cloudflare:test';
import { decodeWireEnvelope } from '@substrat-run/contracts/wire-signing';
import { WIRE_NONCE_LEDGER } from '@substrat-run/kernel';
import { describe, expect, it } from 'vitest';
import { e, FINALLY, freshScope, host, post, signed } from './signed-support.js';

const object = (s: string) => e.SIGNED_RELAY_SCOPE.get(e.SIGNED_RELAY_SCOPE.idFromName(s));
const redact = (t: string, s: string) => signed(t, s, post('/internal/redact-subject', { scopeId: s, subjectId: 'person-a' }));
/** The nonce a proof spends, and the `until` the verifier claims it with (exp + skew). */
const spentBy = (envelope: string) => {
  const { claims } = decodeWireEnvelope(envelope)!;
  return { nonce: claims.nonce, until: claims.exp + 30 };
};

describe("the supervisor's nonce ledger", () => {
  it('a store from before the ledger is carried on the first claim after a start, with no gap, and left in place', async () => {
    const { t, s } = await freshScope();
    const proof = await redact(t, s);
    const { nonce, until } = spentBy(proof.envelope);
    await runInDurableObject(object(s), (_o, state) => {
      const sql = state.storage.sql;
      sql.exec(`CREATE TABLE IF NOT EXISTS _substrat_wire_nonces (nonce TEXT PRIMARY KEY, until_s INTEGER NOT NULL) WITHOUT ROWID`);
      sql.exec(`CREATE TABLE IF NOT EXISTS _substrat_wire_nonce_count (slot TEXT PRIMARY KEY, live INTEGER NOT NULL) WITHOUT ROWID`);
      sql.exec(`INSERT INTO _substrat_wire_nonces VALUES (?, ?)`, nonce, until);
    });
    await runInDurableObject(object(s), (_o, state) => state.abort('evicted for the nonce ledger')).catch(() => undefined);
    // Spent under the store before the ledger: refused under the ledger.
    await expect(host.withPlatformProof(proof).redactSubjectLocal(s, 'person-a')).rejects.toThrow(FINALLY);
    await host.withPlatformProof(await redact(t, s)).redactSubjectLocal(s, 'person-a');
    const left = await runInDurableObject(object(s), (_o, state) => ({
      legacy: state.storage.sql.exec(`SELECT nonce FROM _substrat_wire_nonces`).toArray().map((r) => r['nonce']),
      carried: state.storage.sql.exec(`SELECT 1 FROM ${WIRE_NONCE_LEDGER} WHERE until_s = ? AND nonce = ?`, until, nonce).toArray().length,
    }));
    expect(left).toEqual({ legacy: [nonce], carried: 1 });
  });

  /** The budget: the rows one signed call writes in the supervisor's storage, per table (`rowsWritten`, index entries included). */
  it('budget: a signed call writes one nonce row, to the ledger, and a replay writes none', async () => {
    const { t, s } = await freshScope();
    // The first claim builds the ledger; the measured ones find it.
    await host.withPlatformProof(await redact(t, s)).redactSubjectLocal(s, 'person-a');
    const cursors: { table: string; cursor: { rowsWritten: number } }[] = [];
    await runInDurableObject(object(s), (_o, state) => {
      const sql = state.storage.sql;
      const exec = sql.exec.bind(sql);
      // Kept on the storage object across the RPC that follows: the supervisor writes through it.
      sql.exec = ((query: string, ...bindings: unknown[]) => {
        const cursor = exec(query, ...bindings);
        cursors.push({ table: /^\s*(?:INSERT\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM|REPLACE\s+INTO)\s+(\w+)/i.exec(query)?.[1] ?? query.trim().slice(0, 40), cursor });
        return cursor;
      }) as typeof sql.exec;
    });
    const written = () => {
      const out: Record<string, number> = {};
      for (const { table, cursor } of cursors.splice(0)) if (cursor.rowsWritten > 0 && /wire_nonce/.test(table)) out[table] = (out[table] ?? 0) + cursor.rowsWritten;
      return out;
    };
    const proof = await redact(t, s);
    await host.withPlatformProof(proof).redactSubjectLocal(s, 'person-a');
    const once = written();
    await expect(host.withPlatformProof(proof).redactSubjectLocal(s, 'person-a')).rejects.toThrow(FINALLY);
    expect([once, written()]).toEqual([{ [WIRE_NONCE_LEDGER]: 1 }, {}]);
    await runInDurableObject(object(s), (_o, state) => state.abort('drop the counting wrapper')).catch(() => undefined);
  });
});
