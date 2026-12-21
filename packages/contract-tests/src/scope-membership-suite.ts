import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  instant,
  MEMBERSHIP_ROLES_CHANGED,
  orgId,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PrincipalId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import {
  MEMBERSHIP_EXECUTOR_ID,
  membershipCopiesOwed,
  membershipRemoveExecutorId,
  registerMembershipExecutor,
  ulid,
  type ExecutorOutcome,
  type ExecutorScope,
  type HostAdmin,
  type ScopeHost,
} from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { INVITEFIX_A, INVITEFIX_B, membershipFixtureMod } from './membership-module.js';
import { permMod } from './modules.js';

const PERM_USE = permissionKey.parse('perm:use');
const PERM_READ = permissionKey.parse('perm:read');

/**
 * K-82: at a scope whose roles are its own, every door that gives or takes a person's scope role
 * records, in its own task, one `membership.roles-changed` event on the person's `membership`
 * entity. Its id is the person's position, and a take raises their removal fence to it, so the
 * event is what a later add's request is ordered against. A refused write records nothing; a take
 * that found nothing held is recorded all the same, since it raises the fence. A host that does not
 * declare its roles its own records nothing, exactly as before.
 *
 * `makeFixture({ ownRoles })` builds a host whose scopes do (`true`) or do not (`false`) declare
 * their roles their own: `SqliteScopeHostOptions.ownRoles`, or a scope class defined with
 * `defineScopeDO`'s `ownRoles`.
 */
export function scopeMembershipContractSuite(
  adapterName: string,
  makeFixture: (options: { ownRoles: boolean }) => Promise<ScopeHostFixture>,
): void {
  const staff = platformActorId.parse(ulid());

  /** One tenant, one scope, two roles, and alice holding the wider one tenant-wide. */
  const world = (ownRoles: boolean) => {
    const w = {
      fixture: undefined as unknown as ScopeHostFixture,
      host: undefined as unknown as ScopeHost,
      t: tenantId.parse(ulid()),
      s: scopeId.parse(ulid()),
      alice: principalId.parse(ulid()),
      bob: principalId.parse(ulid()), // holds nothing, so may confer nothing
    };
    beforeAll(async () => {
      w.fixture = await makeFixture({ ownRoles });
      w.host = w.fixture.host;
      w.host.registerModule(permMod);
      const { host, t, s } = w;
      await host.admin.createTenant(staff, { id: t, slug: `own-roles-${t.toLowerCase()}`, name: 'Own roles' });
      await host.admin.grantEntitlement(staff, t, 'perm');
      await host.admin.defineRole(staff, t, { key: 'admin', permissions: [PERM_USE, PERM_READ], source: 'vertical' });
      await host.admin.defineRole(staff, t, { key: 'tech', permissions: [PERM_READ], source: 'vertical' });
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'perm-vertical' });
      await host.admin.activateScope(staff, t, s);
      // K-82: at a scope whose roles are its own only a scope-node role counts there.
      await host.admin.assignRole(staff, { principalId: w.alice, roleKey: 'admin', node: { tenantId: t, scopeId: ownRoles ? s : null } });
    });
    afterAll(async () => {
      await w.fixture?.cleanup();
    });
    /** The person's recorded membership writes, oldest first, as their payloads say. */
    const recorded = async (who: PrincipalId) => {
      const page = await w.host.admin.entityHistory(staff, w.t, w.s, { entityType: 'membership', entityId: who });
      const entries = page.entries.filter((e) => e.type === MEMBERSHIP_ROLES_CHANGED);
      return { ids: entries.map((e) => e.id), writes: entries.map((e) => e.payload) };
    };
    return { w, recorded };
  };

  describe(`a scope whose roles are its own records every role door's write (K-82): ${adapterName}`, () => {
    const { w, recorded } = world(true);

    it('records one event per write, through every door, a take marked as one whether or not it took anything', async () => {
      const { host, t, s, alice, bob } = w;
      const dan = principalId.parse(ulid());
      const node = { tenantId: t, scopeId: s };
      expect((await host.assignScopeRoleBounded(t, s, alice, dan, 'tech')).covered).toBe(true);
      // Refused by the bound: nothing written, so nothing recorded.
      expect((await host.assignScopeRoleBounded(t, s, bob, dan, 'admin')).covered).toBe(false);
      await host.changeScopeRoleBounded(t, s, alice, dan, 'tech', 'admin');
      expect((await host.revokeScopeRolesBounded(t, s, alice, dan)).revoked).toEqual(['admin']);
      expect((await host.revokeScopeRolesBounded(t, s, alice, dan)).revoked).toEqual([]);
      await host.admin.assignRole(staff, { principalId: dan, roleKey: 'tech', node });
      await host.admin.unassignRole(staff, { principalId: dan, roleKey: 'tech', node });
      await host.admin.unassignRole(staff, { principalId: dan, roleKey: 'tech', node });

      const { ids, writes } = await recorded(dan);
      const write = (door: string, granted: string[], revoked: string[], take: boolean) => ({ principal: dan, door, granted, revoked, take });
      expect(writes).toEqual([
        write('assignScopeRoleBounded', ['tech'], [], false),
        write('changeScopeRoleBounded', ['admin'], ['tech'], true),
        write('revokeScopeRolesBounded', [], ['admin'], true),
        write('revokeScopeRolesBounded', [], [], true),
        write('assignRole', ['tech'], [], false),
        write('unassignRole', [], ['tech'], true),
        write('unassignRole', [], [], true),
      ]);
      // Positions from the scope's own floored mint: strictly increasing, in the order written.
      expect(ids).toEqual([...ids].sort());
      expect(new Set(ids).size).toBe(ids.length);
    });

    it("seats a scope role only while the person's latest record is not a take, judged in the seat's own unit", async () => {
      const { host, t, s } = w;
      const [fay, gus] = [principalId.parse(ulid()), principalId.parse(ulid())];
      const node = { tenantId: t, scopeId: s };
      const seat = (who: PrincipalId, at: { tenantId: TenantId; scopeId: ScopeId | null } = node) =>
        host.admin.seatScopeRoleUnlessRemoved!(staff, { principalId: who, roleKey: 'tech', node: at });
      const holds = async (who: PrincipalId) => (await host.listScopeRoleHolders(t, s, who)).map((h) => h.roleKey);

      // No record yet: seated, and the seat is itself recorded.
      expect(await seat(fay)).toEqual({ seated: true });
      expect(await holds(fay)).toEqual(['tech']);
      expect((await recorded(fay)).writes).toEqual([{ principal: fay, door: 'seatScopeRoleUnlessRemoved', granted: ['tech'], revoked: [], take: false }]);

      // Removed at the scope (a take that took nothing counts): refused at that record, nothing written.
      await host.admin.unassignRole(staff, { principalId: gus, roleKey: 'tech', node });
      const { ids } = await recorded(gus);
      expect(await seat(gus)).toEqual({ seated: false, removedAt: ids.at(-1) });
      expect(await holds(gus)).toEqual([]);
      expect((await recorded(gus)).ids).toEqual(ids);

      // Given a role at the scope since: the latest record grants, so the seat is made.
      await host.admin.assignRole(staff, { principalId: gus, roleKey: 'admin', node });
      expect(await seat(gus)).toEqual({ seated: true });
      expect((await holds(gus)).sort()).toEqual(['admin', 'tech']);

      // Never the tenant node.
      await expect(() => seat(gus, { tenantId: t, scopeId: null })).rejects.toThrow('seats at a scope node');
    });

    it("keeps an attributed view's person and cause on every bounded door's admin row (K-82 Q2)", async () => {
      const { host, t, s, alice } = w;
      const erin = principalId.parse(ulid());
      const onBehalfOf = { principal: alice, tenantId: t };
      const causedBy = ulid();
      const view = host.attributed!(onBehalfOf, { causedBy });
      expect((await view.assignScopeRoleBounded(t, s, alice, erin, 'tech')).covered).toBe(true);
      await view.changeScopeRoleBounded(t, s, alice, erin, 'tech', 'admin');
      expect((await view.revokeScopeRolesBounded(t, s, alice, erin)).revoked).toEqual(['admin']);

      const table = (await host.admin.exportScope(staff, t, s)).tables.find((x) => x.name === '_substrat_scope_admin_log')!;
      const col = (row: readonly unknown[], name: string) => row[table.columns.indexOf(name)];
      const rows = table.rows.filter((r) => col(r, 'principal') === erin);
      expect(rows.map((r) => [col(r, 'action'), col(r, 'role_key')])).toEqual([
        ['role.granted', 'tech'],
        ['role.granted', 'admin'],
        ['role.revoked', 'tech'],
        ['role.revoked', 'admin'],
      ]);
      for (const r of rows) {
        expect(col(r, 'actor')).toBe(alice);
        expect(JSON.parse(col(r, 'on_behalf_of') as string)).toEqual(onBehalfOf);
        expect(col(r, 'caused_by')).toBe(causedBy);
      }
    });
  });

  describe(`a person's latest record outlives the outbox prune (K-82): ${adapterName}`, () => {
    const { w, recorded } = world(true);
    beforeAll(async () => {
      w.host.registerModule(membershipFixtureMod);
      await w.host.admin.grantEntitlement(staff, w.t, 'invitefix');
    });

    it('still refuses the conditional seat once the removal was drained, two newer rows exist and the prune ran', async () => {
      const { host, t, s, alice } = w;
      const [gus, hal] = [principalId.parse(ulid()), principalId.parse(ulid())];
      const node = { tenantId: t, scopeId: s };
      const seat = () => host.admin.seatScopeRoleUnlessRemoved!(staff, { principalId: gus, roleKey: 'tech', node });
      await host.admin.assignRole(staff, { principalId: gus, roleKey: 'tech', node });
      await host.admin.unassignRole(staff, { principalId: gus, roleKey: 'tech', node });
      const [given, taken] = (await recorded(gus)).ids;
      // Newer than the take: another kind of event about him, and somebody else's role record.
      await (await host.getScope(alice, t, s)).invoke('invitefix/remove', { principal: gus, orgId: orgId.parse(ulid()), roleKey: 'tech' });
      await host.admin.assignRole(staff, { principalId: hal, roleKey: 'tech', node });

      expect(await host.admin.markEventsDrained(staff, t, s, [given!, taken!])).toBe(2);
      const stamp = (await host.admin.auditLog(staff, { tenantId: t })).find((r) => r.action === 'drainEvents' && r.scopeId === s)!;
      const drainedBefore = new Date(Date.parse((stamp.after as { drainedAt: string }).drainedAt) + 1).toISOString();
      while (Date.now() <= Date.parse(drainedBefore)) await new Promise((r) => setTimeout(r, 1)); // a future horizon is refused
      // The grant the take superseded goes, so the prune did run over both; the take stays.
      expect(await host.admin.pruneDrainedEvents!(staff, t, s, { drainedBefore, limit: 100 })).toBe(1);
      expect((await recorded(gus)).ids).toEqual([taken]);
      expect(await seat()).toEqual({ seated: false, removedAt: taken });
      expect(await host.listScopeRoleHolders(t, s, gus)).toEqual([]);
    });
  });

  describe(`a scope whose roles are its own reads no tenant-node role (K-82): ${adapterName}`, () => {
    const { w } = world(true);
    const holds = async (who: PrincipalId, permission = PERM_USE) =>
      ((await (await w.host.getScope(who, w.t, w.s)).invoke('perm/probe', { permission })) as { allowed: boolean }).allowed;

    it('confers nothing through a role held at the tenant node, and keeps every other tenant-level grant', async () => {
      const { host, t, s, alice } = w;
      const erin = principalId.parse(ulid());
      await host.admin.assignRole(staff, { principalId: erin, roleKey: 'admin', node: { tenantId: t, scopeId: null } });
      expect(await holds(erin)).toBe(false);
      await host.admin.grant(staff, { principalId: erin, permission: PERM_READ, node: { tenantId: t, scopeId: null }, grantedBy: alice });
      expect(await holds(erin, PERM_READ)).toBe(true);
      await host.admin.assignRole(staff, { principalId: erin, roleKey: 'admin', node: { tenantId: t, scopeId: s } });
      expect(await holds(erin)).toBe(true);
    });
  });

  describe(`a tenant-node role still answers at the tenant node, where it is that node's own (K-82): ${adapterName}`, () => {
    let fixture: ScopeHostFixture | undefined;
    afterAll(async () => {
      await fixture?.cleanup();
    });

    it('admits a tenant-level add whose inviter holds the bound through a tenant-node role', async () => {
      fixture = await makeFixture({ ownRoles: true });
      const { host } = fixture;
      host.registerModule(membershipFixtureMod);
      registerMembershipExecutor(host, { actor: staff });
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      const [alice, joe] = [principalId.parse(ulid()), principalId.parse(ulid())];
      await host.admin.createTenant(staff, { id: t, slug: `tenant-exec-${t.toLowerCase()}`, name: 'Tenant executor' });
      await host.admin.grantEntitlement(staff, t, 'invitefix');
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'invitefix-vertical' });
      await host.admin.activateScope(staff, t, s);
      await host.admin.defineRole(staff, t, { key: 'lead', permissions: [INVITEFIX_A, INVITEFIX_B], source: 'vertical' });
      await host.admin.defineRole(staff, t, { key: 'member', permissions: [INVITEFIX_A], source: 'vertical' });
      await host.admin.assignRole(staff, { principalId: alice, roleKey: 'lead', node: { tenantId: t, scopeId: null } });

      const inv = { invitationId: ulid(), orgId: orgId.parse(ulid()), roleKey: 'member' };
      await (await host.getScope(alice, t, s)).invoke('invitefix/send', inv);
      const outcomes: ExecutorOutcome[] = [];
      await (await host.getScope(joe, t, s)).invoke('invitefix/accept', inv, { onExecutorOutcomes: (o) => outcomes.push(...o) });
      expect(outcomes.filter((o) => o.eventType === 'member.add-requested').map((o) => o.outcome)).toEqual(['delivered']);
    });
  });

  describe(`a scope whose roles are not its own records nothing: ${adapterName}`, () => {
    const { w, recorded } = world(false);

    it('writes the role through the same doors and leaves no membership event', async () => {
      const { host, t, s, alice } = w;
      const dan = principalId.parse(ulid());
      expect((await host.assignScopeRoleBounded(t, s, alice, dan, 'tech')).covered).toBe(true);
      await host.admin.unassignRole(staff, { principalId: dan, roleKey: 'tech', node: { tenantId: t, scopeId: s } });
      expect((await recorded(dan)).writes).toEqual([]);
    });
  });

  /**
   * K-82's rollback copy: the directory sets a person's tenant-node roles to what a scope whose roles
   * are its own decided, only at a later position, asking no bound and raising no fence. The copy is a
   * directory write, so a host whose scopes do not declare their roles their own runs it the same.
   */
  describe(`the rollback copy of a scope's roles into its tenant's directory (K-82): ${adapterName}`, () => {
    const { w } = world(false);
    /** Positions as a scope's floored mint hands them out: ordered as text. */
    const at = (n: number) => `01JZ0000000000000000000${String(n).padStart(3, '0')}`;
    const reads = async (who: PrincipalId) =>
      ((await (await w.host.getScope(who, w.t, w.s)).invoke('perm/probe', { permission: PERM_READ })) as { allowed: boolean }).allowed;

    it('sets the roles at a later position only, a refusal writing nothing, with no bound and no fence', async () => {
      const { host, t, s, alice } = w;
      const dan = principalId.parse(ulid());
      const copy = (roles: string[], position: string) =>
        host.admin.copyScopeMembership(staff, { tenantId: t, scopeId: s, principal: dan, roles, position });
      expect(await copy(['tech'], at(2))).toEqual({ applied: true, granted: ['tech'], revoked: [] });
      expect(await reads(dan)).toBe(true);
      // A copy delivered after a newer one, or delivered again, changes nothing.
      expect(await copy([], at(1))).toEqual({ applied: false, heldAt: at(2) });
      expect(await copy(['tech'], at(2))).toEqual({ applied: false, heldAt: at(2) });
      // A refusal records no position either, so the next copy at it still lands.
      expect(await copy(['nope'], at(3))).toEqual({ applied: false, unknownRole: 'nope' });
      expect(await copy(['admin'], at(3))).toEqual({ applied: true, granted: ['admin'], revoked: ['tech'] });
      expect(await copy([], at(4))).toEqual({ applied: true, granted: [], revoked: ['admin'] });
      expect(await reads(dan)).toBe(false);
      // No fence: an add requested at any time before the copy's removal still lands, so a
      // re-invite the scope admitted is not undone by switching off.
      const add = { op: 'add' as const, tenantId: t, principal: dan, roleKey: 'tech', boundedBy: alice };
      expect(await host.admin.applyMembership(staff, { ...add, unlessRemovedSince: instant.parse('1970-01-01T00:00:00.000Z') })).toEqual({ applied: true });
      // One admin row for each copy that moved a role, naming the scope that decided and its position.
      const rows = (await host.admin.auditLog(staff, { action: ['copyScopeMembership'] })).filter((r) => r.tenantId === t);
      expect(rows.map((r) => [r.scopeId, r.before, r.after])).toEqual([
        [null, { principal: dan, roles: [] }, { principal: dan, roles: ['tech'], scopeId: s, position: at(2) }],
        [null, { principal: dan, roles: ['tech'] }, { principal: dan, roles: ['admin'], scopeId: s, position: at(3) }],
        [null, { principal: dan, roles: ['admin'] }, { principal: dan, roles: [], scopeId: s, position: at(4) }],
      ]);
    });
  });

  /**
   * K-82's executor cases: an invite accepted in a scope whose roles are its own is effected in that
   * scope, and a removal recorded there after the request, by any door, wins over it by position.
   */
  describe(`the membership executor at level 'scope' (K-82): ${adapterName}`, () => {
    const w = {
      fixture: undefined as unknown as ScopeHostFixture,
      host: undefined as unknown as ScopeHost,
      t: tenantId.parse(ulid()),
      s: scopeId.parse(ulid()),
      org: orgId.parse(ulid()),
      alice: principalId.parse(ulid()), // lead at the scope: may confer and take either role
      /** Fail this many adds' scope units outright: the transient failure a retry absorbs. */
      failNextAdds: 0,
      /** Commit this many removals' scope units, then fail them: a retry must find its own record. */
      loseNextRemovals: 0,
      /** Answer this many units as a scope whose class does not declare its roles its own yet. */
      notOwnNext: 0,
    };

    /** `host`, with every executor's scope failing an add's unit while `w.failNextAdds` counts down. */
    const failing = (host: ScopeHost): ScopeHost =>
      new Proxy(host, {
        get: (t, key) => {
          if (key === 'registerExecutor') {
            return (...[id, type, handler, retry]: Parameters<ScopeHost['registerExecutor']>) =>
              t.registerExecutor(id, type, (admin, event, scope) => handler(admin, event, unitFailing(scope)), retry);
          }
          const v = Reflect.get(t, key) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      });
    const unitFailing = (scope: ExecutorScope): ExecutorScope => ({
      ...scope,
      history: scope.history.bind(scope),
      covers: scope.covers.bind(scope),
      applyScopeMembership: async (change) => {
        if (change.op === 'add' && w.failNextAdds > 0) {
          w.failNextAdds -= 1;
          throw new Error('scope unavailable');
        }
        if (w.notOwnNext > 0) {
          w.notOwnNext -= 1;
          return { applied: false, notOwn: true };
        }
        const result = await scope.applyScopeMembership!(change);
        if (change.op === 'remove' && w.loseNextRemovals > 0) {
          w.loseNextRemovals -= 1;
          throw new Error('answer lost after the unit committed');
        }
        return result;
      },
    });

    beforeAll(async () => {
      w.fixture = await makeFixture({ ownRoles: true });
      w.host = w.fixture.host;
      w.host.registerModule(membershipFixtureMod);
      // `baseDelayMs: 0` so a retry comes due inside a test.
      registerMembershipExecutor(failing(w.host), { actor: staff, level: 'scope', retry: { baseDelayMs: 0 } });
      const { host, t, s } = w;
      await host.admin.createTenant(staff, { id: t, slug: `scope-exec-${t.toLowerCase()}`, name: 'Scope executor' });
      await host.admin.grantEntitlement(staff, t, 'invitefix');
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'invitefix-vertical' });
      await host.admin.activateScope(staff, t, s);
      await host.admin.defineRole(staff, t, { key: 'lead', permissions: [INVITEFIX_A, INVITEFIX_B], source: 'vertical' });
      await host.admin.defineRole(staff, t, { key: 'member', permissions: [INVITEFIX_A], source: 'vertical' });
      await host.admin.assignRole(staff, { principalId: w.alice, roleKey: 'lead', node: { tenantId: t, scopeId: w.s } });
    });
    afterAll(async () => {
      await w.fixture?.cleanup();
    });

    /** alice invites to `roleKey`, `who` accepts; what the accept's own tail did with the add. */
    const join = async (who: PrincipalId, roleKey = 'member'): Promise<ExecutorOutcome[]> => {
      const inv = { invitationId: ulid(), orgId: w.org, roleKey };
      await (await w.host.getScope(w.alice, w.t, w.s)).invoke('invitefix/send', inv);
      const outcomes: ExecutorOutcome[] = [];
      await (await w.host.getScope(who, w.t, w.s)).invoke('invitefix/accept', inv, { onExecutorOutcomes: (o) => outcomes.push(...o) });
      return outcomes.filter((o) => o.eventType === 'member.add-requested' && o.entity === `membership:${who}`);
    };
    const holds = async (who: PrincipalId, permission = INVITEFIX_A) =>
      ((await (await w.host.getScope(who, w.t, w.s)).invoke('invitefix/probe', { permission })) as { allowed: boolean }).allowed;
    const lastRecord = async (who: PrincipalId) => {
      const page = await w.host.admin.entityHistory(staff, w.t, w.s, { entityType: 'membership', entityId: who });
      return page.entries.filter((e) => e.type === MEMBERSHIP_ROLES_CHANGED).at(-1);
    };
    /** Let a failed add's retry come due, drain it, and answer its journal row's error. */
    const retried = async (eventId: string) => {
      await new Promise((r) => setTimeout(r, 10));
      await w.host.drainDue(w.t, w.s);
      return (await w.host.executorDeadLetters(w.t, w.s)).find((d) => d.eventId === eventId)?.error ?? 'delivered';
    };

    it('effects an accepted invite in the scope it was asked in, its record naming the request', async () => {
      const joe = principalId.parse(ulid());
      const outcomes = await join(joe);
      expect(outcomes.map((o) => o.outcome)).toEqual(['delivered']);
      expect(await holds(joe)).toBe(true);
      expect((await lastRecord(joe))?.payload).toEqual({
        principal: joe, door: `executor:${MEMBERSHIP_EXECUTOR_ID}`, granted: ['member'], revoked: [], take: false, causedBy: outcomes[0]!.eventId,
      });
    });

    const doors: [string, (joe: PrincipalId) => Promise<unknown>][] = [
      ['revokeScopeRolesBounded', (joe) => w.host.revokeScopeRolesBounded(w.t, w.s, w.alice, joe)],
      ['HostAdmin.unassignRole at the scope node', (joe) =>
        w.host.admin.unassignRole(staff, { principalId: joe, roleKey: 'member', node: { tenantId: w.t, scopeId: w.s } })],
      ['the seam (member.remove-requested)', async (joe) =>
        (await w.host.getScope(w.alice, w.t, w.s)).invoke('invitefix/remove', { principal: joe, orgId: w.org, roleKey: 'member' })],
    ];
    it.each(doors)('an add requested before a removal through %s, and delivered after it, is refused', async (_door, remove) => {
      const joe = principalId.parse(ulid());
      w.failNextAdds = 1;
      const inline = await join(joe);
      expect(inline.map((o) => o.outcome)).toEqual(['retrying']);
      // Nothing held yet, so the removal takes nothing; it still raises the fence past the request.
      await remove(joe);
      expect(await retried(inline[0]!.eventId)).toMatch(/^refused: .* was removed after this request was made/);
      expect(await holds(joe)).toBe(false);
    });

    it('lands an add requested after the removal at once, with no skew (Q1)', async () => {
      const joe = principalId.parse(ulid());
      await w.host.revokeScopeRolesBounded(w.t, w.s, w.alice, joe);
      expect((await join(joe)).map((o) => o.outcome)).toEqual(['delivered']);
      expect(await holds(joe)).toBe(true);
    });

    it('takes every scope role the person holds on a removal, the fence at its own record', async () => {
      const joe = principalId.parse(ulid());
      await join(joe);
      await w.host.admin.assignRole(staff, { principalId: joe, roleKey: 'lead', node: { tenantId: w.t, scopeId: w.s } });
      expect(await holds(joe, INVITEFIX_B)).toBe(true);
      await (await w.host.getScope(w.alice, w.t, w.s)).invoke('invitefix/remove', { principal: joe, orgId: w.org, roleKey: 'member' });
      expect([await holds(joe), await holds(joe, INVITEFIX_B)]).toEqual([false, false]);
      expect((await lastRecord(joe))?.payload).toMatchObject({ revoked: ['lead', 'member'], take: true });
    });

    it('takes every held role and raises the fence when the removal names a role the tenant does not define', async () => {
      const joe = principalId.parse(ulid());
      await join(joe);
      await w.host.admin.assignRole(staff, { principalId: joe, roleKey: 'lead', node: { tenantId: w.t, scopeId: w.s } });
      const outcomes: ExecutorOutcome[] = [];
      await (await w.host.getScope(w.alice, w.t, w.s)).invoke(
        'invitefix/remove',
        { principal: joe, orgId: w.org, roleKey: 'retired-role' },
        { onExecutorOutcomes: (o) => outcomes.push(...o) },
      );
      expect(outcomes.filter((o) => o.eventType === 'member.remove-requested').map((o) => o.outcome)).toEqual(['delivered']);
      expect([await holds(joe), await holds(joe, INVITEFIX_B)]).toEqual([false, false]);
      expect((await lastRecord(joe))?.payload).toMatchObject({ revoked: ['lead', 'member'], take: true });
    });

    it('writes nothing new when a removal whose unit committed is retried, its one record still the position', async () => {
      const joe = principalId.parse(ulid());
      await join(joe);
      w.loseNextRemovals = 1;
      const outcomes: ExecutorOutcome[] = [];
      await (await w.host.getScope(w.alice, w.t, w.s)).invoke(
        'invitefix/remove',
        { principal: joe, orgId: w.org, roleKey: 'member' },
        { onExecutorOutcomes: (o) => outcomes.push(...o) },
      );
      const removal = outcomes.find((o) => o.eventType === 'member.remove-requested')!;
      expect(removal.outcome).toBe('retrying');
      expect(await retried(removal.eventId)).toBe('delivered');
      const page = await w.host.admin.entityHistory(staff, w.t, w.s, { entityType: 'membership', entityId: joe });
      const takes = page.entries.filter((e) => e.type === MEMBERSHIP_ROLES_CHANGED && (e.payload as { take: boolean }).take);
      expect(takes.map((e) => e.payload)).toEqual([
        { principal: joe, door: `executor:${membershipRemoveExecutorId(MEMBERSHIP_EXECUTOR_ID)}`, granted: [], revoked: ['member'], take: true, causedBy: removal.eventId },
      ]);
      expect(await holds(joe)).toBe(false);
    });

    it('retries an accepted invite and a removal the scope answers are not its own to effect, and refuses neither', async () => {
      const joe = principalId.parse(ulid());
      w.notOwnNext = 1;
      const added = await join(joe);
      expect(added).toEqual([expect.objectContaining({ outcome: 'retrying', error: expect.stringMatching(/not its own/) })]);
      expect(await holds(joe)).toBe(false);
      expect(await retried(added[0]!.eventId)).toBe('delivered');
      expect(await holds(joe)).toBe(true);

      w.notOwnNext = 1;
      const outcomes: ExecutorOutcome[] = [];
      await (await w.host.getScope(w.alice, w.t, w.s)).invoke(
        'invitefix/remove',
        { principal: joe, orgId: w.org, roleKey: 'member' },
        { onExecutorOutcomes: (o) => outcomes.push(...o) },
      );
      const removal = outcomes.find((o) => o.eventType === 'member.remove-requested')!;
      expect(removal.outcome).toBe('retrying');
      expect(await holds(joe)).toBe(true);
      expect(await retried(removal.eventId)).toBe('delivered');
      expect(await holds(joe)).toBe(false);
    });

    it('refuses the mount on a host whose scopes do not hold their roles as their own, and an org join at scope level', async () => {
      expect(() => registerMembershipExecutor(w.host, { actor: staff, level: 'scope', orgs: 'join', id: 'membership-orgs' })).toThrow(/orgs: 'join'/);
      const plain = await makeFixture({ ownRoles: false });
      try {
        expect(() => registerMembershipExecutor(plain.host, { actor: staff, level: 'scope' })).toThrow(/declare their roles their own/);
      } finally {
        await plain.cleanup();
      }
    });
  });

  /**
   * K-82's rollback copy, delivered: a scope-level mount with `copy` sends every recorded write to
   * the tenant node, journaled as delivered only once it lands. The copy's admin rows show what the
   * directory holds.
   */
  describe(`the rollback copy a scope-level mount sends (K-82): ${adapterName}`, () => {
    const w = {
      fixture: undefined as unknown as ScopeHostFixture,
      host: undefined as unknown as ScopeHost,
      t: tenantId.parse(ulid()),
      s: scopeId.parse(ulid()),
      org: orgId.parse(ulid()),
      alice: principalId.parse(ulid()),
      /** Fail this many copies outright: the transient failure a retry absorbs. */
      failNextCopies: 0,
    };
    /** `host`, with every executor's admin failing a copy while `w.failNextCopies` counts down. */
    const failingCopies = (host: ScopeHost): ScopeHost =>
      new Proxy(host, {
        get: (t, key) => {
          if (key === 'registerExecutor') {
            return (...[id, type, handler, retry]: Parameters<ScopeHost['registerExecutor']>) =>
              t.registerExecutor(id, type, (admin, event, scope) => handler(copyFailing(admin), event, scope), retry);
          }
          const v = Reflect.get(t, key) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      });
    const copyFailing = (admin: HostAdmin): HostAdmin =>
      new Proxy(admin, {
        get: (a, key) => {
          const v = Reflect.get(a, key) as unknown;
          if (key === 'copyScopeMembership') {
            return async (...args: Parameters<HostAdmin['copyScopeMembership']>) => {
              if (w.failNextCopies > 0) {
                w.failNextCopies -= 1;
                throw new Error('directory unavailable');
              }
              return a.copyScopeMembership(...args);
            };
          }
          return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(a) : v;
        },
      });

    beforeAll(async () => {
      w.fixture = await makeFixture({ ownRoles: true });
      w.host = w.fixture.host;
      w.host.registerModule(membershipFixtureMod);
      registerMembershipExecutor(failingCopies(w.host), { actor: staff, level: 'scope', copy: true, retry: { baseDelayMs: 0 } });
      const { host, t } = w;
      await host.admin.createTenant(staff, { id: t, slug: `scope-copy-${t.toLowerCase()}`, name: 'Scope copy' });
      await host.admin.grantEntitlement(staff, t, 'invitefix');
      await host.provisionScope(staff, { tenantId: t, scopeId: w.s, vertical: 'invitefix-vertical' });
      await host.admin.activateScope(staff, t, w.s);
      await host.admin.defineRole(staff, t, { key: 'lead', permissions: [INVITEFIX_A, INVITEFIX_B], source: 'vertical' });
      await host.admin.defineRole(staff, t, { key: 'member', permissions: [INVITEFIX_A], source: 'vertical' });
      await host.admin.assignRole(staff, { principalId: w.alice, roleKey: 'lead', node: { tenantId: t, scopeId: w.s } });
    });
    afterAll(async () => {
      await w.fixture?.cleanup();
    });

    const join = async (who: PrincipalId) => {
      const inv = { invitationId: ulid(), orgId: w.org, roleKey: 'member' };
      await (await w.host.getScope(w.alice, w.t, w.s)).invoke('invitefix/send', inv);
      await (await w.host.getScope(who, w.t, w.s)).invoke('invitefix/accept', inv);
    };
    /** The roles the directory last copied for `who` at the tenant node, read off its admin rows. */
    const directoryHolds = async (who: PrincipalId) => {
      const rows = (await w.host.admin.auditLog(staff, { action: ['copyScopeMembership'] })).filter(
        (r) => r.tenantId === w.t && (r.after as { principal: string }).principal === who,
      );
      return ((rows.at(-1)?.after as { roles: string[] } | undefined)?.roles ?? []).includes('member');
    };
    const settle = async () => {
      await new Promise((r) => setTimeout(r, 10));
      await w.host.drainDue(w.t, w.s);
    };

    it('copies every recorded write, through the executor and through a door, and owes nothing once they land', async () => {
      const joe = principalId.parse(ulid());
      await join(joe);
      await settle();
      expect(await membershipCopiesOwed(w.host, w.t, w.s)).toEqual([]);
      expect(await directoryHolds(joe)).toBe(true);
      await w.host.revokeScopeRolesBounded(w.t, w.s, w.alice, joe);
      await settle();
      expect(await membershipCopiesOwed(w.host, w.t, w.s)).toEqual([]);
      expect(await directoryHolds(joe)).toBe(false);
    });

    it('owes a copy that has not landed, and stops owing it once its retry lands', async () => {
      const joe = principalId.parse(ulid());
      // Failing through the inline attempt and one drained retry, well under the attempts allowed.
      w.failNextCopies = 1_000;
      await join(joe);
      await w.host.drainDue(w.t, w.s);
      expect(await membershipCopiesOwed(w.host, w.t, w.s)).toEqual([
        { eventId: expect.any(String), attempts: expect.any(Number), error: expect.stringMatching(/directory unavailable/), nextAttemptAt: expect.any(String) },
      ]);
      expect(await directoryHolds(joe)).toBe(false);
      w.failNextCopies = 0;
      await settle();
      expect(await membershipCopiesOwed(w.host, w.t, w.s)).toEqual([]);
      expect(await directoryHolds(joe)).toBe(true);
    });

    it('refuses copy at the tenant level, and a switch-off read for an executor this host does not register', async () => {
      expect(() => registerMembershipExecutor(w.host, { actor: staff, copy: true, id: 'membership-tenant-copy' })).toThrow(/level 'scope' only/);
      await expect(membershipCopiesOwed(w.host, w.t, w.s, { id: 'unmounted' })).rejects.toThrow(/no executor 'unmounted-copy'/);
    });
  });
}
