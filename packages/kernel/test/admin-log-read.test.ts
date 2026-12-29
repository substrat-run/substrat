import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { adminAction } from '@substrat-run/contracts';
import { ADMIN_LOG_INDEXES_SQL } from '../src/admin-log-ddl.js';
import { AUDITED_CHANGE_ACTIONS, adminActionCondition } from '../src/index.js';

describe("the admin log's condition on the action", () => {
  it('writes names of the known list, each once, and binds nothing', () => {
    expect(adminActionCondition(['grant', 'transferOwner', 'grant'], false)).toEqual({ sql: "action IN ('grant', 'transferOwner')", params: [] });
    expect(adminActionCondition(['grant'], true)).toEqual({ sql: "+action IN ('grant')", params: [] });
    // A quote in a name of the list itself would end the literal it is written as.
    for (const name of adminAction.options) expect(name).toMatch(/^[A-Za-z0-9]+$/);
  });

  it('never writes a string that is not on the list: such a list is bound whole', () => {
    for (const sent of ["x') OR 1=1 --", 'notAnAction', 'Grant', '', 'constructor']) {
      expect(adminActionCondition(['grant', sent], false)).toEqual({
        sql: 'action IN (SELECT value FROM json_each(?))',
        params: [JSON.stringify(['grant', sent])],
      });
    }
  });

  it('keeps every read on the index a bound list uses, whatever else the read is narrowed by', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE _substrat_admin_log (
      id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, tenant_id TEXT, scope_id TEXT,
      vertical TEXT, before TEXT, after TEXT, caused_by TEXT, on_behalf_of TEXT, at TEXT NOT NULL)`);
    db.exec(ADMIN_LOG_INDEXES_SQL);
    const columns = ['tenant_id', 'scope_id', 'actor', 'vertical'];
    const subsets = Array.from({ length: 16 }, (_, mask) => columns.filter((_c, i) => (mask >> i) & 1).map((c) => `${c} = 'x'`));
    const tails = [[], ["at >= 'x'"], ["id > 'x'"], ["id < 'x'"], ["at >= 'x'", "at < 'y'", "id > 'x'"]];
    const lists = [['grant'], ['grant', 'transferOwner'], [...AUDITED_CHANGE_ACTIONS]];
    const access = (where: string[], order: string, params: string[] = []) =>
      (db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM _substrat_admin_log WHERE ${where.join(' AND ')} ORDER BY id ${order} LIMIT 50`).all(...params) as { detail: string }[])
        .map((r) => r.detail).filter((d) => /(SEARCH|SCAN) _substrat_admin_log/.test(d));
    const used = new Set<string>();
    for (const narrow of subsets) for (const tail of tails) for (const actions of lists) for (const order of ['ASC', 'DESC']) {
      const { sql, params } = adminActionCondition(actions, narrow.length > 0);
      expect(params).toEqual([]);
      const written = access([...narrow, sql, ...tail], order);
      const bound = access([...narrow, 'action IN (SELECT value FROM json_each(?))', ...tail], order, [JSON.stringify(actions)]);
      expect(written, [...narrow, ...tail, `${actions.length} action(s)`, order].join(' ')).toEqual(bound);
      used.add(/INDEX (\w+)/.exec(written[0]!)![1]!);
    }
    // The comparison is over real choices, not one index throughout.
    expect(used).toContain('_substrat_admin_log_action');
    expect(used).toContain('_substrat_admin_log_tenant');
    db.close();
  });
});
