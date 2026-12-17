import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  SCOPE_MEMBERSHIP_DDL,
  fencedOut,
  raiseScopeMembershipFence,
  recordScopeAdmin,
  scopeMembershipFence,
  type SwitchSql,
} from '../src/index.js';

/** K-82's scope storage, executed against a real SQLite: the DDL both adapters interpolate. */
describe('a scope that effects membership itself (K-82)', () => {
  const fresh = (): SwitchSql => {
    const db = new DatabaseSync(':memory:');
    db.exec(SCOPE_MEMBERSHIP_DDL);
    return {
      all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[],
      run: (q, ...p) => {
        db.prepare(q).run(...p);
      },
    };
  };
  // Event ids from the scope's floored mint: they order as text, whatever the clock said.
  const [early, removal, late] = ['01JZ0000000000000000000001', '01JZ0000000000000000000002', '01JZ0000000000000000000003'];

  it('raises the fence to the latest removal and never lowers it, so a retry or an older removal moves nothing', () => {
    const sql = fresh();
    expect(scopeMembershipFence(sql, 'p1')).toBeNull();
    raiseScopeMembershipFence(sql, 'p1', removal);
    raiseScopeMembershipFence(sql, 'p1', early);
    raiseScopeMembershipFence(sql, 'p1', removal);
    expect(scopeMembershipFence(sql, 'p1')).toBe(removal);
    expect(scopeMembershipFence(sql, 'p2')).toBeNull();
  });

  it('refuses an add requested before the removal and admits one requested after it, with no skew', () => {
    expect(fencedOut(removal, early)).toBe(true);
    expect(fencedOut(removal, late)).toBe(false);
    expect(fencedOut(null, early)).toBe(false);
  });

  it('keeps the admin row beside the role with the same attribution a directory row carries', () => {
    const sql = fresh();
    recordScopeAdmin(sql, {
      id: 'a1',
      actor: 'platform-actor',
      action: 'removeScopeRole',
      principal: 'p1',
      roleKey: 'member',
      before: { roleKey: 'member' },
      causedBy: removal,
      onBehalfOf: { principal: 'p0', tenantId: 't1' },
      position: removal,
      at: '2026-12-17T12:00:00.000Z',
    });
    expect(sql.all(`SELECT * FROM _substrat_scope_admin_log`)).toEqual([
      {
        id: 'a1',
        actor: 'platform-actor',
        action: 'removeScopeRole',
        principal: 'p1',
        role_key: 'member',
        before: '{"roleKey":"member"}',
        after: null,
        caused_by: removal,
        on_behalf_of: '{"principal":"p0","tenantId":"t1"}',
        position: removal,
        at: '2026-12-17T12:00:00.000Z',
      },
    ]);
  });
});
