import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { JOB_RUN_DDL, jobRunDueAt, releaseFreeSlots, takePassSlot, type PassSlotSql, type DeclaredJob } from '@substrat-run/kernel';

// #3823: which passes a job's slots go to, and who is made due when one frees, on the table both adapters keep runs in.
const NOW = '2026-01-01T00:00:30.000Z';
const HOUR_ON = '2026-01-01T01:00:00.000Z';
const STARTED = '2026-01-01T00:00:00.000Z';
const open = () => {
  const db = new Database(':memory:');
  db.exec(JOB_RUN_DDL);
  const sql: PassSlotSql = {
    first: <T>(q: string, ...p: unknown[]) => db.prepare(q).get(...p) as T | undefined,
    run: (q: string, ...p: unknown[]) => db.prepare(q).run(...p).changes,
  };
  const add = (id: string, state: 'live' | 'due' | 'parked' | 'later' | 'done' | 'claimed') =>
    db
      .prepare(
        `INSERT INTO _substrat_job_runs (id, module_id, job, instance, payload, status, counters, attempts, started_at, updated_at, next_attempt_at, lease_owner, lease_began_at, queued_at)
         VALUES (?, 'm', 'j', ?, '{}', ?, '{}', 0, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        id,
        state === 'done' ? 'done' : 'running',
        STARTED,
        STARTED,
        state === 'live' ? '2026-01-01T03:00:00.000Z' : state === 'parked' ? HOUR_ON : state === 'later' ? '2026-01-01T00:10:00.000Z' : null,
        state === 'live' || state === 'claimed' ? 'owner' : null,
        state === 'live' ? '2026-01-01T00:00:01.000Z' : null,
        state === 'parked' ? STARTED : null,
      );
  const col = (id: string, c: string) => (db.prepare(`SELECT ${c} AS v FROM _substrat_job_runs WHERE id = ?`).get(id) as { v: string | null }).v;
  return { db, sql, add, nextOf: (id: string) => col(id, 'next_attempt_at'), queuedOf: (id: string) => col(id, 'queued_at') };
};

describe('a job’s slots go to its runs in the order they were asked', () => {
  it('admits a run only when the passes running and the older runs still to start leave it a slot', () => {
    const { sql, add } = open();
    add('a', 'live');
    add('b', 'due');
    add('c', 'due');
    expect(takePassSlot(sql, NOW, 'm', 'j', 'b', 2)).toEqual({ admitted: true, live: 1, ahead: 0 });
    expect(takePassSlot(sql, NOW, 'm', 'j', 'c', 2)).toEqual({ admitted: false, live: 1, ahead: 1 });
    expect(takePassSlot(sql, NOW, 'm', 'j', 'c', 1)).toMatchObject({ admitted: false });
  });

  it('keeps a waiting run ahead of one asked later, and a retry still backing off ahead of nobody', () => {
    const { sql, add, queuedOf } = open();
    add('b', 'parked');
    add('c', 'due');
    add('d', 'later');
    expect(takePassSlot(sql, NOW, 'm', 'j', 'c', 1)).toMatchObject({ admitted: false, ahead: 1 });
    expect(queuedOf('c')).toBe(NOW); // refused: it takes its place in the queue, once
    expect(takePassSlot(sql, '2026-01-01T00:00:40.000Z', 'm', 'j', 'c', 1)).toMatchObject({ admitted: false });
    expect(queuedOf('c')).toBe(NOW);
    expect(takePassSlot(sql, NOW, 'm', 'j', 'b', 1)).toMatchObject({ admitted: true, ahead: 0 });
    expect(queuedOf('b')).toBeNull(); // admitted: it leaves the queue
  });
});

describe('a run that will not be driven holds nobody up', () => {
  it('does not count one that has ended, or one a claim holds', () => {
    const { sql, add } = open();
    add('a', 'done');
    add('b', 'claimed');
    add('c', 'due');
    expect(takePassSlot(sql, NOW, 'm', 'j', 'c', 1)).toEqual({ admitted: true, live: 0, ahead: 0 });
  });
});

describe('a pass that ends makes due exactly as many waiting runs as there are free slots', () => {
  it('releases the oldest first, and none more when a second end finds the slot taken', () => {
    const { sql, add, nextOf } = open();
    add('a', 'live');
    for (const id of ['b', 'c', 'd']) add(id, 'parked');
    expect(releaseFreeSlots(sql, NOW, 'm', 'j', 2)).toBe(1);
    expect([nextOf('b'), nextOf('c'), nextOf('d')]).toEqual([STARTED, HOUR_ON, HOUR_ON]);
    // `b` is due (as of when it was asked) and will take the free slot, so a second end finds none to give.
    expect(releaseFreeSlots(sql, NOW, 'm', 'j', 2)).toBe(0);
  });

  it('gives nothing while a lowered cap is still over, and nothing when nobody waits', () => {
    const { sql, add } = open();
    add('a', 'live');
    add('b', 'live');
    add('c', 'parked');
    expect(releaseFreeSlots(sql, NOW, 'm', 'j', 1)).toBe(0);
    expect(releaseFreeSlots(sql, NOW, 'm', 'j', 2)).toBe(0);
    expect(releaseFreeSlots(sql, NOW, 'm', 'j', 3)).toBe(1);
    expect(releaseFreeSlots(sql, NOW, 'm', 'other', 3)).toBe(0);
  });
});

describe('the scope’s alarm for a waiting run', () => {
  it('is the hour it is parked for, never the time it was started', () => {
    const { db, add } = open();
    add('a', 'live');
    for (const id of ['b', 'c']) add(id, 'parked');
    const jobs = new Map<string, DeclaredJob>([['j', { moduleId: 'm' } as DeclaredJob]]);
    const asSql = { query: (q: string, p: unknown[] = []) => db.prepare(q).all(...p) } as never;
    // The live pass's lease runs to 03:00; the waiters' hour is earlier, and is what the alarm is armed for.
    expect(jobRunDueAt(asSql, jobs)).toBe(Date.parse(HOUR_ON));
  });
});
