import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { ScopeLifecycle } from '@substrat-run/contracts';
import {
  backgroundPauseRefusal,
  isLifecycleWrite,
  pausedSql,
  pausedUntilAt,
  lifecycleReceipt,
  lifecycleRefusal,
  readLifecycle,
  settleLifecycleAfterLoad,
  writeLifecycle,
  type SwitchSql,
} from '../src/index.js';
import { lifecycleAfterLoad, WRITE_LIFECYCLE_SQL } from '../src/scope-lifecycle.js';

/**
 * The lifecycle a CP-less deployment holds a scope by (#1713): the one refusal predicate both the
 * request doors and the background entry points ask, the newest-read-wins write, and what a load
 * leaves. The adapters' own suites drive these through a real scope store; this pins the rules.
 */
describe('scope lifecycle (#1713)', () => {
  const fresh = (): SwitchSql => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE _substrat_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    return {
      all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[],
      run: (q, ...p) => {
        db.prepare(q).run(...p);
      },
    };
  };
  /** A delivery at directory revisions (scope `s`, tenant `t`). `at` is fixed: it is never compared. */
  const life = (scope: ScopeLifecycle['scope'], tenant: ScopeLifecycle['tenant'], s: number, t = 0, epoch = 0): ScopeLifecycle => ({
    scope,
    tenant,
    at: '2026-10-01T00:00:00.000Z' as ScopeLifecycle['at'],
    revision: { epoch, scope: s, tenant: t },
  });

  describe('lifecycleRefusal — the directory\'s gate, in its words', () => {
    it('passes no lifecycle, and active/active', () => {
      expect(lifecycleRefusal(null)).toBeNull();
      expect(lifecycleRefusal(life('active', 'active', 0))).toBeNull();
    });
    it('judges the tenant first, then the scope, as scopeAccessRefusal does', () => {
      const ids = { tenantId: 'T', scopeId: 'S' };
      expect(lifecycleRefusal(life('suspended', 'suspended', 0), ids)).toBe('tenant not active (status: suspended): T');
      expect(lifecycleRefusal(life('suspended', 'active', 0), ids)).toBe('scope not active (status: suspended): S');
    });
    it.each(['suspended', 'archiving', 'archived', 'provisioning', 'reaped'] as const)('holds a %s scope', (scope) => {
      expect(lifecycleRefusal(life(scope, 'active', 0))).not.toBeNull();
    });
    it.each(['suspended', 'deleting', 'reaped'] as const)('holds a scope under a %s tenant', (tenant) => {
      expect(lifecycleRefusal(life('active', tenant, 0))).not.toBeNull();
    });
  });

  describe('writeLifecycle — ordered by the directory\'s revisions', () => {
    it('stores the first delivery and reports the gate moving', () => {
      const sql = fresh();
      expect(writeLifecycle(sql, life('suspended', 'active', 1))).toEqual({
        applied: true,
        changed: true,
        lifecycle: life('suspended', 'active', 1),
      });
      expect(readLifecycle(sql)).toEqual(life('suspended', 'active', 1));
    });
    it('keeps a newer one over a late delivery, and answers what it holds', () => {
      const sql = fresh();
      writeLifecycle(sql, life('suspended', 'active', 2));
      expect(writeLifecycle(sql, life('active', 'active', 1))).toEqual({
        applied: false,
        changed: false,
        lifecycle: life('suspended', 'active', 2),
      });
    });
    it('Codex\'s repro: active, then suspended, then a LATE older active — the late one is refused', () => {
      const sql = fresh();
      writeLifecycle(sql, life('active', 'active', 1));
      writeLifecycle(sql, life('suspended', 'active', 2));
      // Same `at` on every delivery here: the clock decides nothing.
      expect(writeLifecycle(sql, life('active', 'active', 1))).toEqual({
        applied: false,
        changed: false,
        lifecycle: life('suspended', 'active', 2),
      });
      expect(lifecycleRefusal(readLifecycle(sql))).not.toBeNull();
    });
    it('an equal revision is refused, even carrying a different state', () => {
      const sql = fresh();
      writeLifecycle(sql, life('suspended', 'active', 3, 1));
      expect(writeLifecycle(sql, life('suspended', 'active', 3, 1))).toMatchObject({ applied: false, changed: false });
      expect(writeLifecycle(sql, life('active', 'active', 3, 1))).toMatchObject({ applied: false });
      expect(readLifecycle(sql)).toEqual(life('suspended', 'active', 3, 1));
    });
    it('interleaved scope and tenant changes: each component only moves forward', () => {
      const sql = fresh();
      // tenant suspended (t1), then scope suspended (s1), then tenant lifted (t2)
      expect(writeLifecycle(sql, life('active', 'suspended', 0, 1)).applied).toBe(true);
      expect(writeLifecycle(sql, life('suspended', 'suspended', 1, 1)).applied).toBe(true);
      expect(writeLifecycle(sql, life('suspended', 'active', 1, 2)).applied).toBe(true);
      // the tenant-suspend and scope-suspend deliveries arrive late: both older, both refused
      expect(writeLifecycle(sql, life('active', 'suspended', 0, 1)).applied).toBe(false);
      expect(writeLifecycle(sql, life('suspended', 'suspended', 1, 1)).applied).toBe(false);
      expect(readLifecycle(sql)).toEqual(life('suspended', 'active', 1, 2));
      // newer on one and older on the other cannot come from one directory read: refused
      expect(writeLifecycle(sql, life('active', 'active', 2, 1)).applied).toBe(false);
      // the scope lifted next (s2): newer on scope, equal on tenant — kept
      expect(writeLifecycle(sql, life('active', 'active', 2, 2))).toMatchObject({ applied: true, changed: true });
    });
    it('a newer epoch (a restored directory) wins whatever its counters; an older one loses whatever its counters', () => {
      const sql = fresh();
      writeLifecycle(sql, life('active', 'active', 9, 9, 0)); // the replaced history, far along
      // the restored directory says suspended at LOWER counters, in a newer epoch: kept
      expect(writeLifecycle(sql, life('suspended', 'active', 1, 0, 5))).toMatchObject({ applied: true, changed: true });
      // the replaced history's next delivery straggles in: older epoch, refused despite its counters
      expect(writeLifecycle(sql, life('active', 'active', 10, 10, 0)).applied).toBe(false);
      // within the new epoch the counters order as before
      expect(writeLifecycle(sql, life('active', 'active', 1, 0, 5)).applied).toBe(false);
      expect(writeLifecycle(sql, life('active', 'active', 2, 0, 5)).applied).toBe(true);
    });
    it('a row stored before revisions is older than any revisioned delivery, and still holds by its status', () => {
      const sql = fresh();
      const legacy = { scope: 'suspended', tenant: 'active', at: '2026-09-30T00:00:00.000Z' };
      sql.run("INSERT INTO _substrat_meta (key, value) VALUES ('scope_lifecycle', ?)", JSON.stringify(legacy));
      expect(readLifecycle(sql)).toEqual(legacy);
      expect(lifecycleRefusal(readLifecycle(sql))).not.toBeNull();
      expect(writeLifecycle(sql, life('active', 'active', 0, 0))).toMatchObject({ applied: true, changed: true });
    });
    it('suspended → archived is a newer state with the same answer: changed is false', () => {
      const sql = fresh();
      writeLifecycle(sql, life('suspended', 'active', 1));
      expect(writeLifecycle(sql, life('archived', 'active', 2))).toMatchObject({ applied: true, changed: false });
    });
    it('writes through the one statement the scope DO admits as bookkeeping, and no other', () => {
      const seen: string[] = [];
      const sql = fresh();
      writeLifecycle({ all: sql.all, run: (q, ...p) => (seen.push(q), sql.run(q, ...p)) }, life('active', 'active', 1));
      expect(seen).toEqual([WRITE_LIFECYCLE_SQL]);
      expect(isLifecycleWrite(`  ${WRITE_LIFECYCLE_SQL.replace(/ /g, '\n ')} `)).toBe(true);
      expect(isLifecycleWrite("INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES ('write_revision', ?)")).toBe(false);
    });
    it('a stored value that does not parse reads as none, and is replaced', () => {
      const sql = fresh();
      sql.run("INSERT INTO _substrat_meta (key, value) VALUES ('scope_lifecycle', 'not json')");
      expect(readLifecycle(sql)).toBeNull();
      expect(writeLifecycle(sql, life('suspended', 'active', 1)).applied).toBe(true);
    });
  });

  describe('lifecycleAfterLoad — what a load leaves', () => {
    const older = life('active', 'active', 1);
    const newer = life('suspended', 'active', 2);
    it('a return keeps the newer of the store and the dump, by revision', () => {
      expect(lifecycleAfterLoad(newer, { ...older, revision: newer.revision }, false)).toEqual(newer); // a tie keeps the store's
      expect(lifecycleAfterLoad(newer, older, false)).toEqual(newer); // a backup from before the suspension
      expect(lifecycleAfterLoad(older, newer, false)).toEqual(newer);
      expect(lifecycleAfterLoad(null, newer, false)).toEqual(newer); // a carry into a fresh store
      expect(lifecycleAfterLoad(newer, null, false)).toEqual(newer);
      expect(lifecycleAfterLoad(null, null, false)).toBeNull();
    });
    it("a copy keeps only its own, never the source's", () => {
      expect(lifecycleAfterLoad(null, newer, true)).toBeNull();
      expect(lifecycleAfterLoad(older, newer, true)).toEqual(older);
    });
    it('settleLifecycleAfterLoad puts the merged row in place, or removes it', () => {
      const sql = fresh();
      writeLifecycle(sql, newer); // what the dump brought
      settleLifecycleAfterLoad(sql, older, false);
      expect(readLifecycle(sql)).toEqual(newer);
      writeLifecycle(sql, newer);
      settleLifecycleAfterLoad(sql, null, true); // a copy with no row of its own
      expect(sql.all('SELECT * FROM _substrat_meta')).toEqual([]);
    });
  });

  it('lifecycleReceipt is the statuses and the full revision, never the read time', () => {
    expect(lifecycleReceipt(life('suspended', 'active', 1, 2, 3))).toBe('suspended/active@3.1.2');
    // a restore that left the statuses alone still reads as a different receipt
    expect(lifecycleReceipt(life('active', 'active', 1, 0, 0))).not.toBe(lifecycleReceipt(life('active', 'active', 1, 0, 7)));
    const readLater: ScopeLifecycle = { ...life('active', 'active', 1), at: '2026-12-31T00:00:00.000Z' as ScopeLifecycle['at'] };
    expect(lifecycleReceipt(readLater)).toBe(lifecycleReceipt(life('active', 'active', 1)));
    // a row stored before revisions carries none
    expect(lifecycleReceipt({ scope: 'suspended', tenant: 'active' })).toBe('suspended/active');
  });
});

describe('the background pause a scope holds (D-88)', () => {
  const now = new Date('2026-12-21T12:00:00.000Z');

  it('pauses until the lapse, by the clock, and fails open on a value that is no time', () => {
    const at = (pausedUntil?: string) => pausedUntilAt(pausedUntil === undefined ? {} : { pausedUntil: pausedUntil as ScopeLifecycle['at'] }, now);
    expect([at(), at('2027-01-01T00:00:00.000Z'), at('2026-12-21T12:00:00.000Z'), at('not a time')])
      .toEqual([null, '2027-01-01T00:00:00.000Z', null, null]);
    expect(pausedUntilAt(null, now)).toBeNull();
    expect(backgroundPauseRefusal({ pausedUntil: '2027-01-01T00:00:00.000Z' as ScopeLifecycle['at'] }, now)).toMatch(/paused until 2027-01-01/);
  });

  it('lets a paused ctx.sql read, and refuses every statement that can write before it runs', () => {
    const ran: string[] = [];
    const sql = pausedSql({ query: (q) => (ran.push(q), []), exec: (q) => (ran.push(q), { changes: 0 }) }, '2027-01-01T00:00:00.000Z');
    sql.query('SELECT 1');
    sql.query('WITH x AS (SELECT 1) SELECT * FROM x');
    for (const write of ['INSERT INTO t VALUES (1)', 'UPDATE t SET a = 1', 'DELETE FROM t', 'CREATE TABLE t2 (a)', 'SELECT 1; DELETE FROM t']) {
      expect(() => sql.exec(write)).toThrow(expect.objectContaining({ extensions: { reason: 'payment_required' } }));
    }
    expect(() => sql.query('INSERT INTO t VALUES (1) RETURNING a')).toThrow(/read-only/);
    expect(ran).toEqual(['SELECT 1', 'WITH x AS (SELECT 1) SELECT * FROM x']);
  });
});

describe('the serving hold a scope holds (D-88, #4280)', () => {
  const now = new Date('2026-12-21T12:00:00.000Z');
  const HELD = '2027-01-01T00:00:00.000Z' as ScopeLifecycle['at'];

  it('holds the background doors until the lapse, and refuses no write: the router already refuses the traffic', () => {
    expect(backgroundPauseRefusal({ heldUntil: HELD }, now)).toMatch(/held until 2027-01-01.*serving limit/);
    expect(backgroundPauseRefusal({ heldUntil: '2026-12-21T12:00:00.000Z' as ScopeLifecycle['at'] }, now)).toBeNull();
    const held: Pick<ScopeLifecycle, 'pausedUntil' | 'heldUntil'> = { heldUntil: HELD };
    expect(pausedUntilAt(held, now)).toBeNull();
    // Both delivered: the pause's words, since the pause also refuses writes.
    expect(backgroundPauseRefusal({ pausedUntil: HELD, heldUntil: HELD }, now)).toMatch(/paused until/);
  });
});
