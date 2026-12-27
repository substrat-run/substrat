import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { ulid, type OwedErasureAttempt } from '@substrat-run/kernel';
import type { AdminEntryInput, ControlPlaneDO } from '../src/control-plane-do.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * #37: what the directory writes for a subject erasure the platform owes, counted as a Durable Object
 * bills it (each statement's `rowsWritten`, index entries included), per table. The scheduled pass
 * reads the due index on every pass, so an idle pass is held at no row written anywhere.
 */
const WRITE = /^\s*(?:INSERT(?: OR \w+)? INTO|UPDATE|DELETE FROM|REPLACE INTO)\s+"?(\w+)"?/i;

describe('the owed-erasure ledger, in rows written', () => {
  const name = `owed-erasures-rows-${ulid()}`;
  const stub = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(name));

  /** Rows written per table while `run` runs, and the rows the due read read. */
  const counted = <T>(run: (cp: ControlPlaneDO) => T | Promise<T>) =>
    runInDurableObject(stub(), async (instance, state) => {
      const sql = state.storage.sql;
      const exec = sql.exec.bind(sql);
      const seen: { table: string | null; due: boolean; cursor: { rowsWritten: number; rowsRead: number } }[] = [];
      sql.exec = ((q: string, ...bindings: SqlStorageValue[]) => {
        const cursor = exec(q, ...bindings);
        seen.push({ table: WRITE.exec(q)?.[1] ?? null, due: /FROM _substrat_owed_erasures WHERE (?:tenant_id = \? AND )?next_at <=/.test(q), cursor });
        return cursor;
      }) as typeof sql.exec;
      try {
        const result = await run(instance as unknown as ControlPlaneDO);
        const written: Record<string, number> = {};
        for (const s of seen) {
          const n = s.cursor.rowsWritten;
          if (n > 0) written[s.table ?? '(a read)'] = (written[s.table ?? '(a read)'] ?? 0) + n;
        }
        return { result, written, dueRead: seen.filter((s) => s.due).reduce((n, s) => n + s.cursor.rowsRead, 0) };
      } finally {
        sql.exec = exec;
      }
    });

  const audit = (tenantId: string, scopeId: string): AdminEntryInput => ({
    id: ulid(), actor: 'staff', action: 'subjectShredOwed', tenantId, scopeId, vertical: null, before: null, after: null, at: new Date().toISOString(),
  });
  const owed: OwedErasureAttempt = { outcome: 'owed', reason: '502: the deployment did not answer', actors: null };

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
  });

  it('an idle pass writes nothing, and reads the due index only', async () => {
    // Something owed later than now, so the ledger is not empty when the pass finds nothing due.
    const t = ulid();
    const s = ulid();
    await counted((cp) => cp.holdOwedErasure(t, s, ulid(), null));
    const idle = await counted((cp) => cp.dueOwedErasures(new Date().toISOString(), 50));
    expect(idle.result).toEqual([]);
    expect(idle.written).toEqual({});
    // The due index's first entry, which is past `now`, and nothing behind it.
    expect(idle.dueRead).toBeLessThanOrEqual(2);
  });

  it('a first try that lands writes the hold and its settle, and no admin row', async () => {
    const [t, s, subject] = [ulid(), ulid(), ulid()];
    const held = await counted((cp) => cp.holdOwedErasure(t, s, subject, null));
    const done = await counted((cp) => cp.recordOwedErasure(t, s, subject, { outcome: 'done' }, audit(t, s)));
    expect(held.result).toMatchObject({ attempts: 0, subjectId: subject });
    expect(done.result).toBeNull();
    expect({ held: held.written, done: done.written }).toEqual({
      // The row, its key and its due entry.
      held: { _substrat_owed_erasures: 3 },
      done: { _substrat_owed_erasures: 1 },
    });
  });

  it('a try still owed moves the row on in place, with its admin row', async () => {
    const [t, s, subject] = [ulid(), ulid(), ulid()];
    await counted((cp) => cp.holdOwedErasure(t, s, subject, null));
    const first = await counted((cp) => cp.recordOwedErasure(t, s, subject, owed, audit(t, s)));
    const second = await counted((cp) => cp.recordOwedErasure(t, s, subject, owed, audit(t, s)));
    expect(second.result).toMatchObject({ attempts: 2 });
    // The row and its due entry; the key does not move.
    expect(first.written._substrat_owed_erasures).toBe(2);
    expect(second.written._substrat_owed_erasures).toBe(2);
    // An admin row costs what every admin row does: the row, its indexes, and what its triggers write.
    expect(second.written).toEqual({ _substrat_owed_erasures: 2, _substrat_admin_log: 7 });
  });

  it("one tenant's due read writes nothing and reads that tenant's rows; a claim moves the row and its due entry", async () => {
    const [t, s, subject] = [ulid(), ulid(), ulid()];
    // Other tenants' rows, due at the same time, which the tenant's read must not walk.
    for (let i = 0; i < 6; i++) await counted((cp) => cp.holdOwedErasure(ulid(), ulid(), ulid(), null));
    const held = await counted((cp) => cp.holdOwedErasure(t, s, subject, null));
    const at = new Date(Date.parse(held.result.nextAt) + 1).toISOString();
    const idle = await counted((cp) => cp.dueOwedErasures(new Date().toISOString(), 50, t));
    expect(idle.result).toEqual([]);
    expect(idle.written).toEqual({});
    // The tenant's own entry on the key, its row, and the probe past it: never the other tenants'.
    expect(idle.dueRead).toBeLessThanOrEqual(3);
    const due = await counted((cp) => cp.dueOwedErasures(at, 50, t));
    expect(due.result).toMatchObject([{ tenantId: t, subjectId: subject }]);
    expect(due.written).toEqual({});
    expect(due.dueRead).toBeLessThanOrEqual(3);

    const until = new Date(Date.parse(at) + 30 * 60_000).toISOString();
    const won = await counted((cp) => cp.claimOwedErasure(t, s, subject, held.result.nextAt, until));
    const lost = await counted((cp) => cp.claimOwedErasure(t, s, subject, held.result.nextAt, until));
    expect([won.result, lost.result]).toEqual([true, false]);
    // The row and its due entry; a claim another starter has already taken writes nothing.
    expect({ won: won.written, lost: lost.written }).toEqual({ won: { _substrat_owed_erasures: 2 }, lost: {} });
  });
});
