import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MEMBERSHIP_ROLES_CHANGED, permissionKey, scopeId, tenantId } from '@substrat-run/contracts';
import {
  SCOPE_MEMBERSHIP_DDL,
  createUlid,
  declaredRoleSource,
  declaredRolesRefusal,
  fencedOut,
  raiseScopeMembershipFence,
  recordScopeAdmin,
  recordScopeMembership,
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

  it('records each door\'s write as one event on the person, a take raising the fence to its id, a no-op take included', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(SCOPE_MEMBERSHIP_DDL);
    db.exec(`CREATE TABLE _substrat_outbox (
      id TEXT PRIMARY KEY, type TEXT, schema_version INTEGER, occurred_at TEXT, tenant_id TEXT,
      scope_id TEXT, actor TEXT, entity_type TEXT, entity_id TEXT, pii_class TEXT, subject_id TEXT,
      authorization TEXT, impersonation TEXT, operation TEXT, version TEXT, caused_by TEXT,
      invocation_id TEXT, entity_seq INTEGER, payload TEXT
    )`);
    const sql: SwitchSql = {
      all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[],
      run: (q, ...p) => {
        db.prepare(q).run(...p);
      },
    };
    const mint = createUlid();
    // One instant for all three: the mint orders them, never the clock.
    const stamp = {
      tenantId: tenantId.parse('01JZ00000000000000000000T1'),
      scopeId: scopeId.parse('01JZ00000000000000000000S1'),
      now: '2026-12-17T12:00:00.000Z',
      mintEventId: (ms: number) => mint(ms),
      version: '01JZ00000000000000000000V1',
    };
    const person = '01JZ00000000000000000000P1';
    const give = recordScopeMembership(sql, stamp, {
      door: 'assignScopeRoleBounded', actor: '01JZ00000000000000000000P0', principal: person, granted: ['member'], revoked: [], take: false,
    });
    expect(scopeMembershipFence(sql, person)).toBeNull();
    const noop = recordScopeMembership(sql, stamp, {
      door: 'unassignRole', actor: 'staff', principal: person, granted: [], revoked: [], take: true,
    });
    expect(scopeMembershipFence(sql, person)).toBe(noop);
    const take = recordScopeMembership(sql, stamp, {
      door: 'revokeScopeRolesBounded', actor: '01JZ00000000000000000000P0', principal: person, granted: [], revoked: ['member'], take: true,
      onBehalfOf: { principal: '01JZ00000000000000000000P0', tenantId: stamp.tenantId }, causedBy: give,
    });
    expect([give < noop, noop < take]).toEqual([true, true]);
    expect(scopeMembershipFence(sql, person)).toBe(take);

    expect(db.prepare('SELECT id, type, entity_type, entity_id, actor, version, payload FROM _substrat_outbox ORDER BY id').all()).toEqual(
      [
        [give, { door: 'assignScopeRoleBounded', granted: ['member'], revoked: [], take: false }],
        [noop, { door: 'unassignRole', granted: [], revoked: [], take: true }],
        [take, { door: 'revokeScopeRolesBounded', granted: [], revoked: ['member'], take: true, causedBy: give }],
      ].map(([id, payload]) => ({
        id,
        type: MEMBERSHIP_ROLES_CHANGED,
        entity_type: 'membership',
        entity_id: person,
        actor: JSON.stringify({ system: '@substrat-run/kernel' }),
        version: stamp.version,
        payload: JSON.stringify({ principal: person, ...(payload as object) }),
      })),
    );
    // One admin row per role moved, none for the take that moved nothing (K-21).
    expect(db.prepare('SELECT actor, action, role_key, caused_by, on_behalf_of, position FROM _substrat_scope_admin_log ORDER BY position').all()).toEqual([
      { actor: '01JZ00000000000000000000P0', action: 'role.granted', role_key: 'member', caused_by: null, on_behalf_of: null, position: give },
      {
        actor: '01JZ00000000000000000000P0', action: 'role.revoked', role_key: 'member', caused_by: give,
        on_behalf_of: JSON.stringify({ principal: '01JZ00000000000000000000P0', tenantId: stamp.tenantId }), position: take,
      },
    ]);
  });
});

/** #1343 2b: a declared role set never passes a role door, so it is judged once, as `defineRole` would judge it. */
describe('declared role definitions (#1343 2b)', () => {
  const reserved = new Set(['assistant:run']);
  const role = (key: string, permissions: string[], holder?: 'system') => ({
    key,
    permissions: permissions.map((p) => permissionKey.parse(p)),
    source: 'vertical' as const,
    ...(holder ? { holder } : {}),
  });

  it.each([
    ['a person\'s role holding a reserved key', [role('admin', ['perm:use', 'assistant:run'])], /role admin → assistant:run/],
    ['a system-held role holding a person\'s key', [role('runner', ['assistant:run', 'perm:use'], 'system')], /system-held role runner → perm:use/],
    ['a key declared twice', [role('admin', ['perm:use']), role('admin', ['perm:read'])], /'admin' is declared twice/],
  ])('refuses %s', (_, roles, message) => {
    expect(declaredRolesRefusal(roles, reserved)).toMatch(message);
    expect(() => declaredRoleSource(roles, reserved, () => true)).toThrow(message);
  });

  it('reads a declared role by key while active, and reads the switch on every call', () => {
    let on = true;
    const source = declaredRoleSource([role('admin', ['perm:use']), role('runner', ['assistant:run'], 'system')], reserved, () => on);
    expect(source.role('admin')?.permissions).toEqual(['perm:use']);
    expect(source.role('missing')).toBeUndefined();
    expect(source.active()).toBe(true);
    on = false;
    expect(source.active()).toBe(false);
  });
});
