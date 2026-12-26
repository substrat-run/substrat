// `node:sqlite` needs Node >= 22.13, as facet-events.test.ts says.
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { facetEvents, ulid, ulidFloor, type ScopedSql } from '../src/index.js';

/**
 * The event explorer's window (`facetEvents` with `since`/`until`) bounds the outbox's key as well as
 * its time, so a type's window seeks `(type, id)` rather than walking every event of the type: the
 * index `(type, occurred_at)` it used to ride is then needed by nothing. An id is minted at its event's
 * time on a floor that only rises, never before it; an id lifted past its time (a clock stepped back)
 * stays inside a minute of slack past `until`.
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
  /** One event at `atMs`, its id minted at `idMs` (its own time unless the floor lifted it). */
  const put = (atMs: number, idMs = atMs, type = TYPE) => {
    const id = ulidFloor(idMs).slice(0, 10) + ulid().slice(10);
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

it('a type window counts exactly its events, by a seek on (type, id), with ids lifted ahead of their time inside the slack', () => {
  const o = outbox();
  for (let h = 0; h < 48; h++) o.put(T0 + h * HOUR);
  o.put(T0 + 30 * HOUR, T0 + 30 * HOUR, 'other.type');
  // In the window's last second, its id lifted 30 s past `until` by a floor ahead of the clock.
  const until = T0 + 40 * HOUR;
  o.put(until - 1_000, until + 30_000);
  const window = { type: TYPE, since: new Date(T0 + 24 * HOUR).toISOString(), until: new Date(until).toISOString() };
  const facet = facetEvents({ sql: o.planned }, { groupBy: { kind: 'type' }, ...window });
  // Hours 24 to 39, and the lifted one; `since` inclusive, `until` exclusive.
  expect(facet.total).toBe(17);
  expect(facet.buckets).toEqual([{ value: TYPE, count: 17, lastSeen: new Date(until - 1_000).toISOString() }]);
  for (const plan of o.plans) expect(plan).toMatch(/USING (COVERING )?INDEX _substrat_outbox_type_id \(type=\? AND id>\? AND id<\?\)/);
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
