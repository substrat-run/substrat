import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import type { SqlExec } from '../src/introspect.js';
import { partitionCount, switchOnPartitions } from '../src/partition-switch.js';

/** An issuer's own SQLite, as its object creates it. */
function issuer(): SqlExec {
  const db = new Database(':memory:');
  for (const statement of SCHEMA_STATEMENTS) db.exec(statement);
  return {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = db.prepare(query);
      const rows = stmt.reader ? (stmt.all(...(bindings as [])) as Record<string, unknown>[]) : (stmt.run(...(bindings as [])), []);
      return { columnNames: [], toArray: () => rows, raw: () => [][Symbol.iterator]() };
    },
  };
}

describe('the partition switch (K-71)', () => {
  it('is off until turned on, then on at its count, and the same delivery again does nothing', () => {
    const sql = issuer();
    expect(partitionCount(sql)).toBeUndefined();
    expect(switchOnPartitions(sql, '256')).toBe(true);
    expect(partitionCount(sql)).toBe(256);
    expect(switchOnPartitions(sql, ' 256 ')).toBe(false);
  });

  it.each([['0'], ['1'], ['3'], ['two'], ['-4'], ['']])('refuses %j, which is no partition count', (value) => {
    const sql = issuer();
    expect(() => switchOnPartitions(sql, value)).toThrow(/partition count|power of two/);
    expect(partitionCount(sql)).toBeUndefined();
  });

  it('refuses an issuer holding even one person’s row, and a pending sign-up counts', () => {
    const sql = issuer();
    sql.exec("INSERT INTO verification (id, identifier, value, expires_at, created_at, updated_at) VALUES ('v', 'a@b.c', 'x', 0, 0, 0)");
    expect(() => switchOnPartitions(sql, '256')).toThrow(/already holds people/);
    expect(partitionCount(sql)).toBeUndefined();
  });
});
