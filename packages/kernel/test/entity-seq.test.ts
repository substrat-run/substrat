import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { ENTITY_SEQ_SQL, entitySeqParams } from '../src/entity-seq.js';

/**
 * K-75: where an entity's next event is numbered from, over real SQLite. The contract suite holds the
 * ordinary run on both hosts; these are the stores a prune, an old row or a rollback leaves behind.
 */
const next = (rows: [entity: string, seq: number | null][], entity = 'a'): number | null => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE _substrat_outbox (id TEXT PRIMARY KEY, entity_type TEXT, entity_id TEXT, entity_seq INTEGER)');
  const put = db.prepare('INSERT INTO _substrat_outbox VALUES (?, ?, ?, ?)');
  rows.forEach(([e, seq], i) => put.run(`E${String(i).padStart(2, '0')}`, 'thing', e, seq));
  db.prepare(`INSERT INTO _substrat_outbox VALUES ('NEW', 'thing', ?, ${ENTITY_SEQ_SQL})`).run(entity, ...entitySeqParams({ entityType: 'thing', entityId: entity }));
  return (db.prepare("SELECT entity_seq AS seq FROM _substrat_outbox WHERE id = 'NEW'").get() as { seq: number | null }).seq;
};

describe('ENTITY_SEQ_SQL', () => {
  it.each([
    ['an entity with no event', [['b', 7]], 1],
    ['after its newest, whatever the prune took before it', [['a', 41], ['b', 2]], 42],
    ['past rows from before the column, never as a first event', [['a', null], ['a', null]], 3],
    ['past what a build without the column wrote after numbered ones, the older rows counted once', [['a', null], ['a', null], ['a', null], ['a', null], ['a', 5], ['a', 6], ['a', null]], 8],
  ] as [string, [string, number | null][], number][])('%s', (_name, rows, expected) => {
    expect(next(rows)).toBe(expected);
  });
});
