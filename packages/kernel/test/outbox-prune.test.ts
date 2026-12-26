import { DatabaseSync } from 'node:sqlite';
import { ENTITY_STATE_MOVE_TYPES, MEMBERSHIP_ROLES_CHANGED } from '@substrat-run/contracts';
import { describe, expect, it } from 'vitest';
import { ENTITY_SEQ_SQL, entitySeqParams, rowSequencesOf } from '../src/entity-seq.js';
import { OUTBOX_PRUNED_DDL, outboxPruneDue, outboxPruneHour, outboxPruneHourStart, outboxSubscriberDigest, prunableOutbox, pruneDrainedOutbox, walkCursorAt, walkCursorPastFloor, WatermarkPruned, type OutboxPruneInput } from '../src/outbox-prune.js';
import { COPY_ORIGIN_DDL } from '../src/scope-copy.js';
import type { SwitchSql } from '../src/system-switch.js';
import { streamPosition } from '../src/timeline.js';

/**
 * #1334: the prune's rule, over real SQLite. Each case builds one old drained row (`T`) that the
 * baseline prunes, then changes one fact about its world; the row must stay. The adapters run
 * this same function inside their own transaction, and the contract suite drives it through both.
 */
const OLD = '2026-01-01T00:00:00.000Z';
const BEFORE = '2026-02-01T00:00:00.000Z';
const T = 'E05';
const MOVE = ENTITY_STATE_MOVE_TYPES[0]!;

const store = (): { db: DatabaseSync; sql: SwitchSql } => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE _substrat_outbox (id TEXT PRIMARY KEY, type TEXT NOT NULL, entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL, caused_by TEXT, drained_at TEXT, entity_seq INTEGER);
    CREATE TABLE _substrat_deliveries (event_id TEXT NOT NULL, consumer_module TEXT NOT NULL,
      delivered_at TEXT NOT NULL, error TEXT, next_attempt_at TEXT, PRIMARY KEY (event_id, consumer_module));
    CREATE TABLE _substrat_imports (event_id TEXT PRIMARY KEY, hops INTEGER NOT NULL);
    ${COPY_ORIGIN_DDL}
    ${OUTBOX_PRUNED_DDL}
  `);
  return {
    db,
    sql: {
      all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[],
      run: (q, ...p) => void db.prepare(q).run(...p),
    },
  };
};

type Row = { id: string; type?: string; entity?: string; causedBy?: string; drainedAt?: string | null; seq?: number };
const put = (db: DatabaseSync, r: Row): void =>
  void db
    .prepare('INSERT INTO _substrat_outbox (id, type, entity_type, entity_id, caused_by, drained_at, entity_seq) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(r.id, r.type ?? 'x.happened', 'thing', r.entity ?? 'a', r.causedBy ?? null, r.drainedAt === undefined ? OLD : r.drainedAt, r.seq ?? null);
const deliver = (db: DatabaseSync, eventId: string, module: string, outcome: { error?: string; due?: string; at?: string } = {}): void =>
  void db
    .prepare('INSERT INTO _substrat_deliveries (event_id, consumer_module, delivered_at, error, next_attempt_at) VALUES (?, ?, ?, ?, ?)')
    .run(eventId, module, outcome.at ?? OLD, outcome.error ?? null, outcome.due ?? null);
const ids = (db: DatabaseSync): string[] =>
  (db.prepare('SELECT id FROM _substrat_outbox ORDER BY id').all() as { id: string }[]).map((r) => r.id);

const base: OutboxPruneInput = { drainedBefore: BEFORE, limit: 100, due: true, subscribers: [], exportTypes: [] };

/**
 * #3540: `prunableOutbox` is the prune's own judgement with nothing written: it names exactly the rows
 * the prune then deletes, and leaves the outbox, the deliveries and the lap's position as they were.
 */
const judgedThenPruned = (s: ReturnType<typeof store>, input: OutboxPruneInput): number => {
  const state = () => [ids(s.db), s.sql.all('SELECT * FROM _substrat_deliveries ORDER BY event_id'), s.sql.all('SELECT * FROM _substrat_outbox_pruned')];
  const before = state();
  const judged = prunableOutbox(s.sql, input);
  expect(state()).toEqual(before);
  const pruned = pruneDrainedOutbox(s.sql, input);
  expect(before[0]!.filter((id) => !ids(s.db).includes(id as string))).toEqual([...judged].sort());
  return pruned;
};

describe('pruneDrainedOutbox (#1334)', () => {
  // `T` with a newer row about the same entity and of the same type: the baseline prunes it.
  const world = (): ReturnType<typeof store> => {
    const s = store();
    put(s.db, { id: T });
    put(s.db, { id: 'E09', drainedAt: null });
    return s;
  };

  it('prunes a superseded drained row nothing subscribes to, and one its subscriber took', () => {
    const plain = world();
    expect(judgedThenPruned(plain, base)).toBe(1);
    expect(ids(plain.db)).toEqual(['E09']);

    const taken = world();
    deliver(taken.db, T, 'mine');
    expect(pruneDrainedOutbox(taken.sql, { ...base, subscribers: [{ deliveryId: 'mine', eventType: 'x.happened' }] })).toBe(1);
    expect(taken.db.prepare('SELECT COUNT(*) AS n FROM _substrat_deliveries').get()).toEqual({ n: 0 });
  });

  it('keeps the retry material of a delivery that has not succeeded, whatever list the caller names, until it is past its retention', () => {
    // BEFORE is 2026-02-01: a delivery last tried inside the 14 days before it is held, an older one is not.
    const near = '2026-01-25T00:00:00.000Z';
    const far = '2026-01-10T00:00:00.000Z';
    const outcomes: [string, { error?: string; due?: string }, boolean][] = [
      ['pending', { due: '2026-01-26T00:00:00.000Z' }, true],
      ['dead-lettered', { error: 'gave up' }, true],
      ['delivered', {}, false],
    ];
    for (const [label, outcome, kept] of outcomes) {
      const s = world();
      deliver(s.db, T, 'executor:gone', { ...outcome, at: near });
      expect(pruneDrainedOutbox(s.sql, base), `${label} inside the bound`).toBe(kept ? 0 : 1);
      expect(ids(s.db).includes(T), label).toBe(kept);
    }
    // Past the bound a removed executor's rows go, with their journal, so the outbox does not grow for ever.
    for (const outcome of [{ due: '2026-01-11T00:00:00.000Z' }, { error: 'gave up' }]) {
      const gone = world();
      deliver(gone.db, T, 'executor:gone', { ...outcome, at: far });
      expect(pruneDrainedOutbox(gone.sql, base)).toBe(1);
      expect(gone.db.prepare('SELECT COUNT(*) AS n FROM _substrat_deliveries').get()).toEqual({ n: 0 });
    }
    // The named list still decides what it did: a listed executor that has not succeeded keeps its row past the bound.
    const listed = world();
    deliver(listed.db, T, 'executor:live', { error: 'gave up', at: far });
    expect(pruneDrainedOutbox(listed.sql, { ...base, subscribers: [{ deliveryId: 'executor:live', eventType: 'x.happened' }] })).toBe(0);
  });

  it('looks a row\'s deliveries up by the table\'s own key', () => {
    const { db } = store();
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT 1 FROM _substrat_deliveries r
          WHERE r.event_id = ? AND (r.next_attempt_at IS NOT NULL OR r.error IS NOT NULL) AND r.delivered_at >= ?`,
      )
      .all('E05', OLD) as { detail: string }[];
    expect(plan.map((r) => r.detail).join(' ')).toMatch(/SEARCH r USING (COVERING )?INDEX sqlite_autoindex_/);
  });

  it('with a delivery broker bound (K-74), prunes a row it has acknowledged', () => {
    const acked = world();
    expect(pruneDrainedOutbox(acked.sql, { ...base, handedOffThrough: T })).toBe(1);
    expect(ids(acked.db)).toEqual(['E09']);
  });

  it.each<[string, (s: ReturnType<typeof store>) => Partial<OutboxPruneInput> | void]>([
    // K-74: the handoff reads only the outbox, so a row past the broker's mark has to stay.
    ['a bound broker has acknowledged nothing', () => ({ handedOffThrough: null })],
    ['a bound broker has acknowledged only an older row', () => ({ handedOffThrough: 'E04' })],
    ['a dead letter for its subscriber', (s) => {
      deliver(s.db, T, 'mine', { error: 'gave up' });
      return { subscribers: [{ deliveryId: 'mine', eventType: 'x.happened' }] };
    }],
    ['only another subscriber took it', (s) => {
      deliver(s.db, T, 'other');
      return { subscribers: [{ deliveryId: 'mine', eventType: 'x.happened' }] };
    }],
    ['its type is exported', () => ({ exportTypes: ['x.happened'] })],
    ['it was copied in, not emitted here', (s) => {
      s.sql.run("INSERT INTO _substrat_copy_origin (id, events_through, copied_at, is_copy) VALUES (1, 'E06', ?, 1)", OLD);
    }],
    ['the only newer row about its entity is a state move', (s) => {
      s.sql.run('DELETE FROM _substrat_outbox WHERE id = ?', 'E09');
      put(s.db, { id: 'E07', entity: 'b' });
      put(s.db, { id: 'E08', type: MOVE });
    }],
    ['it is the newest of its type', (s) => {
      s.sql.run('DELETE FROM _substrat_outbox WHERE id = ?', 'E09');
      put(s.db, { id: 'E09', type: 'y.happened', drainedAt: null });
    }],
    ["it is the person's latest scope-role record, though a request about them and another person's record are newer", (s) => {
      s.sql.run('UPDATE _substrat_outbox SET type = ? WHERE id = ?', MEMBERSHIP_ROLES_CHANGED, T);
      put(s.db, { id: 'E08', type: MEMBERSHIP_ROLES_CHANGED, entity: 'b' });
    }],
    ['its cause chain reaches an import', (s) => {
      s.sql.run("INSERT INTO _substrat_imports (event_id, hops) VALUES ('I01', 1)");
      s.sql.run("UPDATE _substrat_outbox SET caused_by = 'I01' WHERE id = ?", T);
    }],
    ['it was drained inside retention', () => ({ drainedBefore: OLD })],
    ['it was never drained', (s) => {
      s.sql.run('UPDATE _substrat_outbox SET drained_at = NULL WHERE id = ?', T);
    }],
  ])('keeps the row when %s', (_case, change) => {
    const s = world();
    const input = { ...base, ...(change(s) ?? {}) };
    expect(judgedThenPruned(s, input)).toBe(0);
    expect(ids(s.db)).toContain(T);
  });

  // K-75: what the next event is numbered from stays, whichever build wrote the newest row.
  it.each<[string, [string, number?][], string[], number]>([
    ['a rollback wrote the newest row', [['E03', 49], ['E04', 50], ['E05']], ['E04', 'E05'], 52],
    ['a rollback wrote several', [['E03', 50], ['E04'], ['E05']], ['E03', 'E04', 'E05'], 53],
    ['the newest is numbered again', [['E03', 50], ['E04'], ['E05', 52]], ['E05'], 53],
  ])('numbers on after a prune when %s', (_case, rows, left, next) => {
    const s = store();
    for (const [id, seq] of rows) put(s.db, { id, seq });
    put(s.db, { id: 'E09', entity: 'other' });
    pruneDrainedOutbox(s.sql, base);
    expect(ids(s.db)).toEqual([...left, 'E09']);
    expect(s.sql.all(`SELECT ${ENTITY_SEQ_SQL} AS n`, ...entitySeqParams({ entityType: 'thing', entityId: 'a' }))).toEqual([{ n: next }]);
    // A page's `rowSequences` (#4511): the number the next event follows on from, 1 for a row from
    // before the numbers, and 0 for an entity no event named.
    const reader = { sql: { query: ((q: string, p: (string | number | null)[] = []) => s.sql.all(q, ...p)) as never } };
    expect(rowSequencesOf(reader, 'thing', ['a', 'other', 'nobody'])).toEqual([next - 1, 1, 0]);
  });

  it('keeps the floor at the highest id ever pruned', () => {
    const s = store();
    put(s.db, { id: 'E10' });
    put(s.db, { id: 'E03' });
    deliver(s.db, 'E10', 'mine');
    deliver(s.db, 'E03', 'mine', { due: OLD });
    put(s.db, { id: 'E20', drainedAt: null });
    const mine = { ...base, subscribers: [{ deliveryId: 'mine', eventType: 'x.happened' }] };
    expect(pruneDrainedOutbox(s.sql, mine)).toBe(1); // E10; E03 is still retrying
    s.sql.run('UPDATE _substrat_deliveries SET next_attempt_at = NULL');
    expect(pruneDrainedOutbox(s.sql, mine)).toBe(1); // E03, below the floor
    expect(s.sql.all('SELECT through FROM _substrat_outbox_pruned')).toEqual([{ through: 'E10' }]);
  });

  it('continues a lap a cap stopped on every pass, and waits for its hour once caught up', () => {
    const s = store();
    // Three rows that never qualify (each its entity's only row), then two that do.
    for (const [id, entity] of [['E01', 'p'], ['E02', 'q'], ['E03', 'r'], ['E04', 'a'], ['E05', 'a']] as const) put(s.db, { id, entity });
    put(s.db, { id: 'E09', drainedAt: null });
    const pass = (due: boolean) => judgedThenPruned(s, { ...base, due, limit: 1, scanLimit: 3 });
    expect(pass(true)).toBe(0); // the scan cap stops it at E03
    expect(pass(false)).toBe(1); // continues without its hour: E04, then the delete cap stops it
    expect(pass(false)).toBe(1); // E05, and the delete cap again
    expect(pass(false)).toBe(0); // the window's end: the lap is over
    expect(s.sql.all('SELECT scan_at, scan_id FROM _substrat_outbox_pruned')).toEqual([{ scan_at: null, scan_id: null }]);
    put(s.db, { id: 'E06' });
    expect(pass(false)).toBe(0); // caught up: a new lap waits for the scope's hour
    expect(pass(true)).toBe(0); // its hour: the new lap steps over the front again
    expect(pass(false)).toBe(1); // and continues to E06
    expect(ids(s.db)).toEqual(['E01', 'E02', 'E03', 'E09']);
  });
});

describe("a scope's prune hour (#3540)", () => {
  it('starts the latest hour of the scope at or before now, which the prune counts as due', () => {
    const scope = '01JSCOPEPRUNEHOUR000000000';
    const hour = outboxPruneHour(scope);
    for (const now of [Date.UTC(2026, 11, 26, 0, 5), Date.UTC(2026, 11, 26, hour, 59), Date.UTC(2026, 11, 26, 23, 59)]) {
      const start = outboxPruneHourStart(scope, now);
      expect(new Date(start).getUTCHours()).toBe(hour);
      expect(start).toBeLessThanOrEqual(now);
      expect(now - start).toBeLessThan(86_400_000);
      expect(outboxPruneDue(scope, start + 1_800_000)).toBe(true);
      expect(outboxPruneDue(scope, start + 3_600_000)).toBe(false);
    }
  });

  it("digests a prune's subscribers by value, in no order", async () => {
    const a = { deliveryId: 'mine', eventType: 'x.happened' };
    const b = { deliveryId: 'executor:mail', eventType: 'x.happened' };
    expect(await outboxSubscriberDigest([a, b, a])).toBe(await outboxSubscriberDigest([b, a]));
    expect(await outboxSubscriberDigest([a])).not.toBe(await outboxSubscriberDigest([a, b]));
  });
});

/** K-75: the position a list's first page hands out is one a walk takes, whatever the prune did before. */
describe('streamPosition', () => {
  const at = (s: ReturnType<typeof store>, cursor?: string) =>
    streamPosition({ sql: { query: ((q: string) => s.sql.all(q)) as never } }, { cursor });
  const floorAt = (s: ReturnType<typeof store>, through: string) =>
    s.sql.run('INSERT INTO _substrat_outbox_pruned (id, through) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET through = excluded.through', through);

  it.each<[string, string[], string | undefined, string]>([
    ['the newest event', ['01A', '01C'], undefined, '01C'],
    ['the newest event above the floor', ['01C'], '01B', '01C'],
    ['the floor, where every row kept is below it', ['01A'], '01B', '01B'],
    ['the floor, where no row is kept', [], '01B', '01B'],
  ])('is %s', (_name, rows, floor, expected) => {
    const s = store();
    for (const id of rows) put(s.db, { id });
    if (floor !== undefined) floorAt(s, floor);
    expect(at(s)).toBe(expected);
    expect(walkCursorPastFloor(expected, floor)).toBe(expected);
  });

  it('is before every event where none was emitted, and refused once a prune removed one', () => {
    const s = store();
    const start = at(s)!;
    expect(start < '01A' && walkCursorPastFloor(start, undefined)).toBe(start);
    floorAt(s, '01A');
    expect(() => walkCursorPastFloor(start, '01A')).toThrow(WatermarkPruned);
  });

  it('is null on a later page', () => {
    expect(at(store(), 'any')).toBeNull();
  });
});

it("starts a lap only in the scope's own UTC hour", () => {
  // Pinned literally: a flipped comparison would start a lap in 23 hours of 24.
  const scope = '01JZ0000000000000000SCOPE1';
  expect(outboxPruneDue(scope, Date.UTC(2026, 10, 3, 1, 30))).toBe(true);
  expect(outboxPruneDue(scope, Date.UTC(2026, 10, 3, 2, 30))).toBe(false);
  expect(outboxPruneDue(scope, Date.UTC(2026, 10, 3, 0, 30))).toBe(false);
});

describe('scope walk cursors against the pruned floor (#1334)', () => {
  it.each<[string, string, string | undefined, string | 'refused']>([
    ['a bare id above the floor', 'E09', 'E05', 'E09'],
    ['a bare id with no floor', 'E01', undefined, 'E01'],
    ['a bare watermark below the floor', 'E02', 'E05', 'refused'],
    ['a continuation minted under this floor', 'E02~E05', 'E05', 'E02'],
    ['a continuation a later prune overtook', 'E02~E05', 'E07', 'refused'],
  ])('%s', (_case, cursor, floor, expected) => {
    if (expected === 'refused') expect(() => walkCursorPastFloor(cursor, floor)).toThrow(WatermarkPruned);
    else expect(walkCursorPastFloor(cursor, floor)).toBe(expected);
  });

  it('mints a continuation only below the floor', () => {
    expect(walkCursorAt('E02', 'E05')).toBe('E02~E05');
    expect(walkCursorAt('E06', 'E05')).toBe('E06');
    expect(walkCursorAt(null, 'E05')).toBeNull();
  });
});
