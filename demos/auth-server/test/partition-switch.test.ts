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

  it('lets a client name a person of a partition, and keeps the clients already registered', () => {
    const sql = issuer();
    const client = (id: string, userId: string | null) =>
      sql.exec("INSERT INTO oauth_client (id, client_id, user_id, redirect_uris) VALUES (?, ?, ?, '[]')", id, id, userId);
    client('platform', null);
    sql.exec("INSERT INTO managed_client (app_scope_id, app_tenant_id, client_id) VALUES ('s', 't', 'platform')");
    expect(() => client('mine', 'in-a-partition')).toThrow(/FOREIGN KEY/);
    // An issuer switched on before the switch did this: the same entry, delivered again, does it.
    sql.exec("INSERT INTO config (key, value) VALUES ('partitions', '256')");
    expect(switchOnPartitions(sql, '256')).toBe(false);
    client('mine', 'in-a-partition');
    expect(sql.exec('SELECT client_id, user_id FROM oauth_client ORDER BY client_id').toArray()).toEqual([
      { client_id: 'mine', user_id: 'in-a-partition' },
      { client_id: 'platform', user_id: null },
    ]);
    // What cascades from a client is still there.
    expect(sql.exec('SELECT client_id FROM managed_client').toArray()).toEqual([{ client_id: 'platform' }]);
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
