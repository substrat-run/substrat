/**
 * RFC wire-signing §4 on the scope's own object: the nonce store is in storage, so it survives an
 * eviction; a claim is bookkeeping, so it advances no write revision a carry fences on; a store
 * at its cap fails the claim across the RPC; a store from before the ledger is carried into it when
 * the object starts (#5385); and one claim writes one row (the budget test). The behaviour both
 * adapters share is `wireNonceContractSuite`, in contract-data.test.ts.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { WIRE_NONCE_CAP, WIRE_NONCE_LEDGER, WRITE_REVISION_KEY, ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

/** One `until` for the whole file, as a replay carries its envelope's signed `exp`: never re-read from the clock. */
const UNTIL = Math.floor(Date.now() / 1000) + 3600;
const until = () => UNTIL;
const nonce = () => `${ulid().toLowerCase()}aaaaA`.slice(-22).replace(/.$/, 'A');

describe('the wire nonce store in the scope object (RFC wire-signing §4)', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  let host: CloudflareScopeHost;

  beforeAll(async () => {
    host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    await host.admin.createTenant(staff, { id: t, slug: `wire-nonce-do-${t.slice(-8).toLowerCase()}`, name: 'Wire nonces' });
  });

  const newScope = async () => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'wire-nonce' });
    await host.admin.activateScope(staff, t, s);
    return s;
  };
  const raw = (s: string) => env.SCOPE.get(env.SCOPE.idFromName(s));
  const revisionOf = async (s: string) =>
    runInDurableObject(raw(s), (_o, state) =>
      (state.storage.sql.exec(`SELECT value FROM _substrat_meta WHERE key = ?`, WRITE_REVISION_KEY).toArray()[0] as { value: string } | undefined)?.value ?? null,
    );

  it('a claim advances no write revision, and an ordinary write beside it still does', async () => {
    const s = await newScope();
    const before = await revisionOf(s);
    expect(await host.claimWireNonceLocal(t, s, nonce(), until())).toBe(true);
    expect(await revisionOf(s)).toBe(before);
    // The twin: the revision is still moved by a write that is the scope's data.
    await host.restoreScope(staff, t, s, await host.admin.exportScope(staff, t, s));
    expect(await revisionOf(s)).not.toBe(before);
  });

  it('a spent nonce stays spent after the object is evicted and woken again', async () => {
    const s = await newScope();
    const a = nonce();
    expect(await host.claimWireNonceLocal(t, s, a, until())).toBe(true);
    await runInDurableObject(raw(s), (_o, state) => {
      state.abort('evicted for the wire nonce store');
    }).catch(() => undefined);
    expect(await host.claimWireNonceLocal(t, s, a, until())).toBe(false);
  });

  it('a deleted scope whose object is still running takes a claim, so a repeated delete reaches it', async () => {
    const s = await newScope();
    const a = nonce();
    expect(await host.claimWireNonceLocal(t, s, a, until())).toBe(true);
    await host.deleteScopeLocal(s, t);
    const b = nonce();
    expect(await host.claimWireNonceLocal(t, s, b, until())).toBe(true);
    expect(await host.claimWireNonceLocal(t, s, b, until())).toBe(false);
    await host.deleteScopeLocal(s, t);
  });

  /** Restart the object, as an eviction does: what it held in memory is gone, its storage is not. */
  const evict = (s: string) =>
    runInDurableObject(raw(s), (_o, state) => {
      state.abort('evicted for the wire nonce store');
    }).catch(() => undefined);

  it('a store at its cap fails the claim through the RPC, never accepts it, and a held nonce is still a replay', async () => {
    const s = await newScope();
    const held = nonce();
    expect(await host.claimWireNonceLocal(t, s, held, until())).toBe(true);
    // Every row live, planted in one batch; the object is restarted so it counts them.
    await runInDurableObject(raw(s), (_o, state) => {
      state.storage.sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
         INSERT INTO ${WIRE_NONCE_LEDGER} (until_s, nonce) SELECT ?, printf('%021dA', i) FROM n`,
        WIRE_NONCE_CAP - 1,
        until(),
      );
    });
    await evict(s);
    await expect(() => host.claimWireNonceLocal(t, s, nonce(), until())).rejects.toThrow(/wire nonce store/);
    expect(await host.claimWireNonceLocal(t, s, held, until())).toBe(false);
  });

  it('a replay is refused while the claims around it reuse expired rows', async () => {
    const s = await newScope();
    const live = nonce();
    expect(await host.claimWireNonceLocal(t, s, live, until())).toBe(true);
    const past = Math.floor(Date.now() / 1000) - 600;
    await runInDurableObject(raw(s), (_o, state) => {
      for (let i = 0; i < 3; i++) state.storage.sql.exec(`INSERT INTO ${WIRE_NONCE_LEDGER} (until_s, nonce) VALUES (?, ?)`, past + i, nonce());
    });
    for (let i = 0; i < 3; i++) {
      expect(await host.claimWireNonceLocal(t, s, nonce(), until())).toBe(true);
      expect(await host.claimWireNonceLocal(t, s, live, until())).toBe(false);
    }
    // The three expired rows were reused, and nothing was added.
    const rows = await runInDurableObject(raw(s), (_o, state) => state.storage.sql.exec(`SELECT COUNT(*) AS n FROM ${WIRE_NONCE_LEDGER}`).one()['n']);
    expect(rows).toBe(4);
  });

  it('two claims of one nonce at the same moment: exactly one is admitted', async () => {
    const s = await newScope();
    const a = nonce();
    const answers = await Promise.all([host.claimWireNonceLocal(t, s, a, until()), host.claimWireNonceLocal(t, s, a, until())]);
    expect(answers.sort()).toEqual([false, true]);
  });

  it('a store from before the ledger is carried into it when the object starts, with no gap, and left in place', async () => {
    const s = await newScope();
    const kept = nonce();
    const old = nonce();
    const stale = nonce();
    expect(await host.claimWireNonceLocal(t, s, kept, until())).toBe(true);
    await runInDurableObject(raw(s), (_o, state) => {
      const sql = state.storage.sql;
      sql.exec(`CREATE TABLE _substrat_wire_nonces (nonce TEXT PRIMARY KEY, until_s INTEGER NOT NULL) WITHOUT ROWID`);
      sql.exec(`CREATE INDEX _substrat_wire_nonces_until ON _substrat_wire_nonces (until_s)`);
      sql.exec(`CREATE TABLE _substrat_wire_nonce_count (slot TEXT PRIMARY KEY, live INTEGER NOT NULL) WITHOUT ROWID`);
      sql.exec(`INSERT INTO _substrat_wire_nonce_count VALUES ('live', 2)`);
      sql.exec(`INSERT INTO _substrat_wire_nonces VALUES (?, ?), (?, ?)`, old, until(), stale, Math.floor(Date.now() / 1000) - 600);
    });
    await evict(s);
    expect(await host.claimWireNonceLocal(t, s, old, until())).toBe(false);
    expect(await host.claimWireNonceLocal(t, s, kept, until())).toBe(false);
    const tables = await runInDurableObject(raw(s), (_o, state) =>
      state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '_substrat_wire_%' ESCAPE '\\' ORDER BY name`).toArray().map((r) => r['name']),
    );
    expect(tables).toEqual(['_substrat_wire_nonce_count', WIRE_NONCE_LEDGER, '_substrat_wire_nonces']);
  });

  /**
   * The budget (#5385): the rows one claim writes, per table, counted by the SQL cursor's
   * `rowsWritten` (index entries included). Before the ledger a claim wrote 3 (the row and its
   * `until_s` index entry, and a purged row), and 4 whenever the count row moved. Now: one row, in
   * the ledger, whether the claim adds a row or reuses an expired one; and a replay writes none.
   */
  it('budget: one claim writes one row, to the ledger, and nothing to any other table', async () => {
    const s = await newScope();
    await host.claimWireNonceLocal(t, s, nonce(), until());
    const past = Math.floor(Date.now() / 1000) - 600;
    await runInDurableObject(raw(s), (_o, state) => {
      state.storage.sql.exec(`INSERT INTO ${WIRE_NONCE_LEDGER} (until_s, nonce) VALUES (?, ?)`, past, nonce());
    });
    const spent = nonce();
    const perClaim = await runInDurableObject(raw(s), (instance, state) => {
      const sql = state.storage.sql;
      const exec = sql.exec.bind(sql);
      const claimOnce = (n: string) => {
        const cursors: { table: string; cursor: { rowsWritten: number } }[] = [];
        sql.exec = ((query: string, ...bindings: unknown[]) => {
          const cursor = exec(query, ...bindings);
          const table = /^\s*(?:INSERT\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM|REPLACE\s+INTO)\s+(\w+)/i.exec(query)?.[1] ?? query.trim().slice(0, 40);
          cursors.push({ table, cursor });
          return cursor;
        }) as typeof sql.exec;
        try {
          (instance as unknown as { claimWireNonce(n: string, u: number): boolean }).claimWireNonce(n, until());
        } finally {
          sql.exec = exec;
        }
        // Read once the claim has consumed every cursor, so each count is final.
        const written: Record<string, number> = {};
        for (const { table, cursor } of cursors) if (cursor.rowsWritten > 0) written[table] = (written[table] ?? 0) + cursor.rowsWritten;
        return written;
      };
      // Reusing the expired row, adding a row, and a replay.
      return [claimOnce(nonce()), claimOnce(spent), claimOnce(spent)];
    });
    expect(perClaim).toEqual([{ [WIRE_NONCE_LEDGER]: 1 }, { [WIRE_NONCE_LEDGER]: 1 }, {}]);
  });
});
