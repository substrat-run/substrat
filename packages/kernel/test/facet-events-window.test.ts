// `node:sqlite` needs Node >= 22.13, as facet-events.test.ts says.
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { createUlid, facetEvents, ulid, ulidFloor, ulidTime, type ScopedSql } from '../src/index.js';

/**
 * The event explorer's window (`facetEvents` with `since`/`until`) bounds the outbox's key as well as
 * its time, so a type's window seeks `(type, id)` rather than walking every event of the type: the
 * index `(type, occurred_at)` it used to ride is then needed by nothing. Only `since` bounds the key:
 * an id is minted at its event's time on a floor that only rises, so it is never before its time, but
 * the floor can run any distance ahead (a host clock stepped back, a scope loaded from one), so `until`
 * bounds the time alone.
 */
const T0 = Date.parse('2026-09-01T00:00:00.000Z');
const HOUR = 3_600_000;
const TYPE = 'lead.created';

function outbox() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE _substrat_outbox (
    id TEXT PRIMARY KEY, type TEXT NOT NULL, occurred_at TEXT NOT NULL, actor TEXT NOT NULL, operation TEXT,
    version TEXT, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, payload TEXT, pii_class TEXT, invocation_id TEXT)`);
  db.exec(`CREATE INDEX _substrat_outbox_type_id ON _substrat_outbox (type, id)`);
  const ins = db.prepare(
    `INSERT INTO _substrat_outbox (id, type, occurred_at, actor, entity_type, entity_id, pii_class) VALUES (?, ?, ?, '"a"', 'lead', ?, 'none')`,
  );
  /** One event at `atMs`, its id minted at `idMs` (its own time unless the floor lifted it), or by `mint`. */
  const put = (atMs: number, idMs = atMs, type = TYPE, mint?: (ms: number) => string) => {
    const id = mint ? mint(atMs) : ulidFloor(idMs).slice(0, 10) + ulid().slice(10);
    ins.run(id, type, new Date(atMs).toISOString(), id);
  };
  const reader: Pick<ScopedSql, 'query'> = {
    query: (<T>(sql: string, params?: unknown[]) => db.prepare(sql).all(...((params ?? []) as never[])) as T[]) as ScopedSql['query'],
  };
  const plans: string[] = [];
  const planned: Pick<ScopedSql, 'query'> = {
    query: (<T>(sql: string, params?: unknown[]) => {
      plans.push(
        (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...((params ?? []) as never[])) as { detail: string }[]).map((r) => r.detail).join(' | '),
      );
      return reader.query<T>(sql, params as never);
    }) as ScopedSql['query'],
  };
  return { put, reader, planned, plans };
}

const MINUTE = 60_000;

it('no mint gives an id a time before the instant it is asked for: unseeded, seeded behind or far ahead (a load), or with the clock stepping back', () => {
  for (const seedMs of [null, T0 - HOUR, T0 + 10 * MINUTE, T0 + 400 * 24 * HOUR]) {
    const mint = createUlid();
    // A load seeds the scope's mint from the highest id it brought (`afterLoad`), as here.
    if (seedMs !== null) mint.seedFrom(ulidFloor(seedMs).slice(0, 10) + ulid().slice(10));
    for (const ms of [T0, T0 - 2 * HOUR, T0 + 5 * MINUTE, T0 - 1, T0 + HOUR]) expect(ulidTime(mint(ms))).toBeGreaterThanOrEqual(ms);
  }
});

it('a type window counts exactly its events by a seek from since on (type, id), however far the floor has run ahead of until', () => {
  const o = outbox();
  for (let h = 0; h < 48; h++) o.put(T0 + h * HOUR);
  o.put(T0 + 30 * HOUR, T0 + 30 * HOUR, 'other.type');
  const until = T0 + 40 * HOUR;
  // In the window's last second, minted by a mint whose floor a load put 10 minutes ahead.
  const mint = createUlid();
  mint.seedFrom(ulidFloor(until + 10 * MINUTE).slice(0, 10) + ulid().slice(10));
  o.put(until - 1_000, undefined, TYPE, (ms) => mint(ms));
  const window = { type: TYPE, since: new Date(T0 + 24 * HOUR).toISOString(), until: new Date(until).toISOString() };
  const facet = facetEvents({ sql: o.planned }, { groupBy: { kind: 'type' }, ...window });
  // Hours 24 to 39, and the lifted one; `since` inclusive, `until` exclusive.
  expect(facet.total).toBe(17);
  expect(facet.buckets).toEqual([{ value: TYPE, count: 17, lastSeen: new Date(until - 1_000).toISOString() }]);
  for (const plan of o.plans) expect(plan).toMatch(/USING (COVERING )?INDEX _substrat_outbox_type_id \(type=\? AND id>\?\)/);
});

it('a window with no type bounds the key alone, and a since that is not a canonical instant reads by its text, as before', () => {
  const o = outbox();
  for (let h = 0; h < 10; h++) o.put(T0 + h * HOUR);
  const since = new Date(T0 + 5 * HOUR).toISOString();
  const keyed = facetEvents({ sql: o.planned }, { groupBy: { kind: 'type' }, since });
  expect(keyed.total).toBe(5);
  expect(o.plans[0]).toMatch(/USING .*PRIMARY KEY \(id>\?\)|USING INDEX sqlite_autoindex__substrat_outbox_1 \(id>\?\)/);
  // A date alone: the same rows by the text, and no key bound is taken from it.
  const dated = facetEvents({ sql: o.reader }, { groupBy: { kind: 'type' }, since: '2026-09-01' });
  expect(dated.total).toBe(10);
});
