import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  coverage,
  moduleId,
  permissionKey,
  platformActorId,
  orgId,
  principalId,
  scopeId,
  tenantId,
  type EntityRef,
  type Instant,
  type PermissionKey,
  type OrgId,
  type PrincipalId,
  delegatedReadParams,
  errorCodeOf,
  moduleManifest,
  PERMISSION_KEY_MAX_LENGTH,
} from '@substrat-run/contracts';
import { ulid, type GrantedEntitiesPage, type ScopeHost } from '@substrat-run/kernel';
import { expectRefusal, type ScopeHostFixture } from './scope-host-suite.js';
import { permMod, permModManifest } from './modules.js';

const PERM_USE = permissionKey.parse('perm:use');
const PERM_READ = permissionKey.parse('perm:read');
const PERM_ADMIN = permissionKey.parse('perm:admin');
const ENGINE_SOURCE = moduleId.parse('@substrat-run/engine-workorder');

/**
 * The same instant, written with a `+14:00` offset and deliberately NOT parsed —
 * the shape a value has when it arrives as JSON and is cast rather than validated.
 * The cast is the point: it is how an un-normalised offset used to reach the store,
 * where liveness is a lexicographic comparison against a `Z` now-string (#963).
 */
const atOffsetPlus14 = (at: Date): Instant =>
  `${new Date(at.getTime() + 14 * 3_600_000).toISOString().slice(0, -1)}+14:00` as Instant;

/**
 * Contract suite for the default (tuple) permission checker (design doc §4.2,
 * D-23). The fixture host must use the adapter's DEFAULT checker — no
 * UNSAFE_allowAllChecker.
 */
export function permissionContractSuite(
  adapterName: string,
  makeFixture: () => Promise<ScopeHostFixture>,
): void {
  describe(`permission contract (tuple checker): ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t1 = tenantId.parse(ulid());
    const s1 = scopeId.parse(ulid());
    const s2 = scopeId.parse(ulid()); // same tenant, second scope
    const alice: PrincipalId = principalId.parse(ulid()); // tenant-level admin
    const bob: PrincipalId = principalId.parse(ulid()); // scope role at s1 only
    const carol: PrincipalId = principalId.parse(ulid()); // entity-narrowed grant
    const dave: PrincipalId = principalId.parse(ulid()); // expired grant
    const dora: PrincipalId = principalId.parse(ulid()); // expired grant written with a +14:00 offset
    const erin: PrincipalId = principalId.parse(ulid()); // via org membership
    // Orgs are real records with branded ULID ids (K-22) — `acme` as a bare string
    // used to BE the org, so a typo silently addressed a different one.
    const acme: OrgId = orgId.parse(ulid());
    const beta: OrgId = orgId.parse(ulid());
    const gamma: OrgId = orgId.parse(ulid());
    const delta: OrgId = orgId.parse(ulid());
    const epsilon: OrgId = orgId.parse(ulid());
    const staff = platformActorId.parse(ulid()); // control-plane dev actor (§6)

    const probe = async (
      who: PrincipalId,
      scope: typeof s1,
      permission: PermissionKey,
      entity?: EntityRef,
    ) => {
      const stub = await host.getScope(who, t1, scope);
      return stub.invoke<{ allowed: boolean; proof?: unknown[] }>('perm/probe', {
        permission,
        entity,
      });
    };

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(permMod);
      await host.admin.createTenant(staff, { id: t1, slug: 'perm-tenant', name: 'Perm Tenant' });
      await host.admin.grantEntitlement(staff, t1, 'perm'); // default-deny (§4.3): perm/* needs it
      // Bound to a vertical: a connection is keyed (tenant, vertical, provider),
      // so a connector's authority is only expressible against a scope that runs one.
      await host.provisionScope(staff, { tenantId: t1, scopeId: s1, vertical: 'perm-vertical' });
      await host.admin.activateScope(staff, t1, s1);
      await host.provisionScope(staff, { tenantId: t1, scopeId: s2, vertical: 'perm-vertical' });
      await host.admin.activateScope(staff, t1, s2);

      await host.admin.defineRole(staff, t1, {
        key: 'admin',
        permissions: [PERM_USE, PERM_READ],
        source: 'vertical',
      });
      await host.admin.defineRole(staff, t1, { key: 'tech', permissions: [PERM_READ], source: 'vertical' });
      await host.admin.assignRole(staff, { principalId: alice, roleKey: 'admin', node: { tenantId: t1, scopeId: null } });
      await host.admin.assignRole(staff, { principalId: bob, roleKey: 'tech', node: { tenantId: t1, scopeId: s1 } });

      // Entity graph in s1: item i1 → box b1, item i2 → box b2.
      const stub = await host.getScope(alice, t1, s1);
      await stub.invoke('perm/link', {
        child: { entityType: 'item', entityId: 'i1' },
        parent: { entityType: 'box', entityId: 'b1' },
      });
      await stub.invoke('perm/link', {
        child: { entityType: 'item', entityId: 'i2' },
        parent: { entityType: 'box', entityId: 'b2' },
      });

      await host.admin.grant(staff, {
        principalId: carol,
        permission: PERM_READ,
        node: { tenantId: t1, scopeId: s1 },
        entity: { entityType: 'box', entityId: 'b1' },
        grantedBy: alice,
      });
      await host.admin.grant(staff, {
        principalId: dave,
        permission: PERM_READ,
        node: { tenantId: t1, scopeId: s1 },
        expiresAt: (await import('@substrat-run/contracts')).instant.parse('2000-01-01T00:00:00Z'),
        grantedBy: alice,
      });
      // #963: the same expired grant, written in a zone the checker never runs in.
      // An hour ago at +14:00 is TOMORROW's date in text, so stored verbatim it
      // sorts after the checker's `Z` now-string and the dead grant reads as live.
      // The offset is normalised at the parse, so it is dead here as dave's is.
      await host.admin.grant(staff, {
        principalId: dora,
        permission: PERM_READ,
        node: { tenantId: t1, scopeId: s1 },
        expiresAt: atOffsetPlus14(new Date(Date.now() - 3_600_000)),
        grantedBy: alice,
      });
      await host.admin.createOrg(staff, { id: acme, tenantId: t1, slug: 'acme', name: 'Acme' });
      await host.admin.grantToOrg(staff, acme, PERM_READ, { tenantId: t1, scopeId: s1 });
      await host.admin.addMember(staff, t1, erin, acme);
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    /** A complete page walk is compared with the real checker, never another grant query. */
    const grantedIds = async (who: PrincipalId, entityType: string): Promise<string[] | 'all' | 'incomplete'> => {
      const stub = await host.getScope(who, t1, s1);
      const ids: string[] = [];
      let cursor: string | undefined;
      for (let pageNo = 0; pageNo < 100; pageNo++) {
        const page = await stub.invoke<GrantedEntitiesPage>('perm/granted-entities', {
          permission: PERM_READ, entityType, limit: 2, ...(cursor ? { cursor } : {}),
        });
        if (page.kind !== 'ids') return page.kind;
        ids.push(...page.ids);
        if (page.nextCursor === null) return ids;
        cursor = page.nextCursor;
      }
      throw new Error('grant walk did not terminate');
    };

    it('grant-scoped pages equal ctx.check over generated parent graphs', async () => {
      const owner = await host.getScope(alice, t1, s1);
      for (let graph = 0; graph < 4; graph++) {
        const who = principalId.parse(ulid());
        const folder = (n: number): EntityRef => ({ entityType: 'folder', entityId: `gr-${graph}-f${n}` });
        const item = (n: number): EntityRef => ({ entityType: 'item', entityId: `gr-${graph}-i${n}` });
        let seed = graph + 17;
        const pick = (n: number) => {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          return seed % n;
        };
        const edges = new Set<string>();
        for (let i = 1; i < 6; i++) {
          for (let j = 0; j < 2; j++) {
            const parent = pick(i);
            const key = `${i}:${parent}`;
            if (edges.has(key)) continue;
            edges.add(key);
            await owner.invoke('perm/link', { child: folder(i), parent: folder(parent) });
          }
        }
        for (let i = 0; i < 8; i++) {
          await owner.invoke('perm/link', { child: item(i), parent: folder(pick(6)) });
        }
        for (const entity of [folder(pick(6)), folder(pick(6)), item(pick(8))]) {
          await host.admin.grant(staff, {
            principalId: who, permission: PERM_READ, node: { tenantId: t1, scopeId: s1 },
            entity, grantedBy: alice,
          });
        }
        await host.admin.grant(staff, {
          principalId: who, permission: PERM_READ, node: { tenantId: t1, scopeId: s1 },
          entity: folder(pick(6)), grantedBy: alice,
          expiresAt: (await import('@substrat-run/contracts')).instant.parse('2000-01-01T00:00:00Z'),
        });
        const expected: string[] = [];
        for (let i = 0; i < 8; i++) {
          if ((await probe(who, s1, PERM_READ, item(i))).allowed) expected.push(item(i).entityId);
        }
        const got = await grantedIds(who, 'item');
        expect(got).not.toBe('all');
        expect(got).not.toBe('incomplete');
        expect(new Set(got as string[])).toEqual(new Set(expected));
      }
    });

    it('node roles return all, while an ungranted caller has an empty completed page', async () => {
      expect(await grantedIds(alice, 'item')).toBe('all');
      expect(await grantedIds(principalId.parse(ulid()), 'item')).toEqual([]);
    });

    it('an org entity grant is enumerated only for its live member', async () => {
      const member = principalId.parse(ulid());
      const other = principalId.parse(ulid());
      const org = orgId.parse(ulid());
      const entity: EntityRef = { entityType: 'item', entityId: `org-grant-${ulid()}` };
      await host.admin.createOrg(staff, { id: org, tenantId: t1, slug: `grant-${ulid().toLowerCase()}`, name: 'Grant Org' });
      await host.admin.addMember(staff, t1, member, org);
      await host.admin.grantToOrg(staff, org, PERM_READ, { tenantId: t1, scopeId: s1 }, entity);
      expect(await grantedIds(member, 'item')).toContain(entity.entityId);
      expect(await grantedIds(other, 'item')).toEqual([]);
      await host.admin.removeMember(staff, t1, member, org);
      expect(await grantedIds(member, 'item')).toEqual([]);
    });

    it('a revoked entity grant leaves no id on the next read', async () => {
      const who = principalId.parse(ulid());
      const entity: EntityRef = { entityType: 'item', entityId: `revoked-${ulid()}` };
      await host.admin.grant(staff, {
        principalId: who, permission: PERM_READ, node: { tenantId: t1, scopeId: s1 },
        entity, grantedBy: alice,
      });
      expect(await grantedIds(who, 'item')).toContain(entity.entityId);
      const owner = await host.getScope(alice, t1, s1);
      await owner.invoke('perm/revoke-grant', { principal: who, permission: PERM_READ, entity });
      expect(await grantedIds(who, 'item')).toEqual([]);
    });

    it('an expired entity grant does not enter a grant page', async () => {
      const who = principalId.parse(ulid());
      const entity: EntityRef = { entityType: 'item', entityId: `expired-${ulid()}` };
      await host.admin.grant(staff, {
        principalId: who, permission: PERM_READ, node: { tenantId: t1, scopeId: s1 },
        entity, grantedBy: alice,
        expiresAt: (await import('@substrat-run/contracts')).instant.parse('2000-01-01T00:00:00Z'),
      });
      expect((await probe(who, s1, PERM_READ, entity)).allowed).toBe(false);
      expect(await grantedIds(who, 'item')).toEqual([]);
    });

    /**
     * §5.1's assignment bound (K-21): a principal may assign role `R` at node `N` only
     * if they already hold every permission `R` carries at `N`.
     *
     * Without it, the D-22/D-29 checkpoint that reviews role DEFINITIONS protects
     * nothing — an `admin` assigning themselves `owner` widens no role, calls no
     * `defineRole`, and appears in no permission diff.
     */
    describe('ctx.canAssign bounds assignment by the assigner’s own authority', () => {
      // Parsed, never cast. `covered` and `missing` are two readings of one answer, and
      // an adapter returning them inconsistent — names in `missing` beside a
      // `covered: true` — would refuse for the caller that reads one and allow for the
      // caller that reads the other. The union refuses it here, on both adapters.
      const bound = async (who: PrincipalId, scope: typeof s1, roleKey: string) => {
        const stub = await host.getScope(who, t1, scope);
        return coverage.parse(await stub.invoke('perm/can-assign', { roleKey }));
      };

      it('covers a role whose permissions the assigner holds', async () => {
        // alice holds PERM_USE + PERM_READ at the tenant; `tech` carries PERM_READ.
        expect(await bound(alice, s1, 'tech')).toEqual({ covered: true, missing: [] });
      });

      it('covers a role equal to the assigner’s own', async () => {
        expect((await bound(alice, s1, 'admin')).covered).toBe(true);
      });

      /** The escalation §5.1 exists to stop, in its plainest form. */
      it('refuses a role carrying more than the assigner holds, and names what is missing', async () => {
        // bob holds only PERM_READ at s1; `admin` carries PERM_USE too.
        expect(await bound(bob, s1, 'admin')).toEqual({ covered: false, missing: [PERM_USE] });
      });

      /**
       * The load-bearing case. carol's PERM_READ is narrowed to one entity (`box:b1`).
       * If narrowing satisfied the bound, sharing ONE record would launder into
       * authority over every record by way of assignment.
       */
      it('does not let an entity-narrowed grant satisfy the bound', async () => {
        // The control first: carol really does hold PERM_READ, but only on that entity.
        expect((await probe(carol, s1, PERM_READ, { entityType: 'box', entityId: 'b1' })).allowed).toBe(true);
        expect((await probe(carol, s1, PERM_READ)).allowed).toBe(false);
        expect(await bound(carol, s1, 'tech')).toEqual({ covered: false, missing: [PERM_READ] });
      });

      /** Authority held THROUGH an org is authority that can be conferred (rule 4). */
      it('counts authority a member holds through an org', async () => {
        // erin holds PERM_READ only via membership of acme.
        expect((await probe(erin, s1, PERM_READ)).allowed).toBe(true);
        expect(await bound(erin, s1, 'tech')).toEqual({ covered: true, missing: [] });
      });

      /** Node-scoped, like every other answer here: bob's role is at s1 and not at s2. */
      it('answers per node', async () => {
        expect((await bound(bob, s1, 'tech')).covered).toBe(true);
        expect((await bound(bob, s2, 'tech')).covered).toBe(false);
      });

      /** An expired grant confers nothing, so it cannot be conferred onward either. */
      it('ignores an expired grant', async () => {
        expect(await bound(dave, s1, 'tech')).toEqual({ covered: false, missing: [PERM_READ] });
      });

      /**
       * A typo is a bug in the caller, not a denial. Returning "not covered" would let
       * a misspelled role key read as a permission problem and be handled as one.
       */
      it('throws on a role this tenant does not define', async () => {
        await expect(bound(alice, s1, 'no-such-role')).rejects.toThrow(/no such role/);
      });

      /**
       * The host's `canAssign` (#1931) — the bound for a principal the HOST names, which a
       * harness route (the platform's invite routes) asks outside any operation. It must be
       * the same answer, not a second evaluator's: every case above, asked both ways.
       */
      describe('host.canAssign gives the same answer for a principal the host names', () => {
        const hostBound = async (who: PrincipalId, scope: typeof s1, roleKey: string) =>
          coverage.parse(await host.canAssign(t1, scope, who, roleKey));

        it.each([
          ['a covered role', () => alice, () => s1, 'tech'],
          ['a role equal to the caller’s own', () => alice, () => s1, 'admin'],
          ['a role carrying more than the caller holds', () => bob, () => s1, 'admin'],
          ['an entity-narrowed grant (must NOT satisfy it)', () => carol, () => s1, 'tech'],
          ['authority held through an org', () => erin, () => s1, 'tech'],
          ['the node the role is held at', () => bob, () => s1, 'tech'],
          ['a node the role is not held at', () => bob, () => s2, 'tech'],
          ['an expired grant', () => dave, () => s1, 'tech'],
          ['an expired grant written at +14:00', () => dora, () => s1, 'tech'],
          ['a principal holding nothing', () => principalId.parse(ulid()), () => s1, 'tech'],
        ] as const)('%s', async (_case, who, scope, roleKey) => {
          const principal = who();
          expect(await hostBound(principal, scope(), roleKey)).toEqual(await bound(principal, scope(), roleKey));
        });

        /** The load-bearing case, stated rather than only agreed on. */
        it('refuses an entity-narrowed holder, naming the permission', async () => {
          expect(await hostBound(carol, s1, 'tech')).toEqual({ covered: false, missing: [PERM_READ] });
          expect(await hostBound(bob, s1, 'admin')).toEqual({ covered: false, missing: [PERM_USE] });
          expect(await hostBound(alice, s1, 'admin')).toEqual({ covered: true, missing: [] });
        });

        it('throws not_found, typed, on a role this tenant does not define', async () => {
          await expectRefusal(host.canAssign(t1, s1, alice, 'no-such-role'), 'not_found', /no such role/);
        });

        /** K-3: the (tenant, scope) pair is checked here too — another tenant's scope is unknown. */
        it('refuses a scope named under another tenant, as one that does not exist', async () => {
          await expectRefusal(host.canAssign(tenantId.parse(ulid()), s1, alice, 'tech'), 'not_found', /unknown scope/);
        });
      });

      describe('host.assignScopeRoleBounded checks and grants in one scope task', () => {
        it('refuses an overreaching caller without assigning the role', async () => {
          const assignee = principalId.parse(ulid());
          expect(await host.assignScopeRoleBounded(t1, s1, bob, assignee, 'admin'))
            .toEqual({ covered: false, missing: [PERM_USE] });
          expect((await probe(assignee, s1, PERM_USE)).allowed).toBe(false);
          expect((await probe(assignee, s1, PERM_READ)).allowed).toBe(false);
        });

        it('grants the requested role when the caller covers it', async () => {
          const assignee = principalId.parse(ulid());
          expect(await host.assignScopeRoleBounded(t1, s1, alice, assignee, 'tech'))
            .toEqual({ covered: true, missing: [] });
          expect((await probe(assignee, s1, PERM_READ)).allowed).toBe(true);
        });

        it('refuses an unknown role or another tenant’s scope without a grant', async () => {
          const assignee = principalId.parse(ulid());
          await expectRefusal(host.assignScopeRoleBounded(t1, s1, alice, assignee, 'no-such-role'), 'not_found', /no such role/);
          await expectRefusal(
            host.assignScopeRoleBounded(tenantId.parse(ulid()), s1, alice, assignee, 'tech'),
            'not_found', /unknown scope/,
          );
          expect((await probe(assignee, s1, PERM_READ)).allowed).toBe(false);
        });
      });

      /**
       * The scope's role roster and the two bounded writes over it (#1150) — what a dashboard
       * managing an installed vertical's members reads and calls. Each write is one scope
       * task: the bound over every role it touches, then all of its writes, or none.
       */
      describe('the scope role roster, and bounded change and removal', () => {
        const fresh = () => principalId.parse(ulid());
        const rolesOf = async (who: PrincipalId, scope: typeof s1 = s1) =>
          (await host.listScopeRoleHolders(t1, scope)).filter((h) => h.principal === who).map((h) => h.roleKey).sort();
        const seat = async (who: PrincipalId, roleKey: string) =>
          expect((await host.assignScopeRoleBounded(t1, s1, alice, who, roleKey)).covered).toBe(true);

        it('lists who holds which scope role, at this scope only, and drops a revoked one', async () => {
          const x = fresh();
          await seat(x, 'tech');
          expect(await rolesOf(x)).toEqual(['tech']);
          expect(await rolesOf(x, s2)).toEqual([]);
          expect((await host.revokeScopeRolesBounded(t1, s1, alice, x)).revoked).toEqual(['tech']);
          expect(await rolesOf(x)).toEqual([]);
        });

        it('changes a role in one write when the caller covers both', async () => {
          const x = fresh();
          await seat(x, 'tech');
          expect(await host.changeScopeRoleBounded(t1, s1, alice, x, 'tech', 'admin')).toEqual({ covered: true, missing: [] });
          expect(await rolesOf(x)).toEqual(['admin']);
          expect((await probe(x, s1, PERM_USE)).allowed).toBe(true);
        });

        /** Escalation: bob holds `tech` only, so he can neither promote someone nor demote an admin. */
        it('refuses a change beyond the caller, leaving the old role in place', async () => {
          const x = fresh();
          await seat(x, 'tech');
          expect(await host.changeScopeRoleBounded(t1, s1, bob, x, 'tech', 'admin')).toEqual({ covered: false, missing: [PERM_USE] });
          expect(await rolesOf(x)).toEqual(['tech']);
          const y = fresh();
          await seat(y, 'admin');
          expect(await host.changeScopeRoleBounded(t1, s1, bob, y, 'admin', 'tech')).toEqual({ covered: false, missing: [PERM_USE] });
          expect(await rolesOf(y)).toEqual(['admin']);
          expect((await probe(y, s1, PERM_USE)).allowed).toBe(true);
        });

        it('writes nothing for an unknown target role, or a role the principal does not hold', async () => {
          const x = fresh();
          await seat(x, 'tech');
          await expectRefusal(host.changeScopeRoleBounded(t1, s1, alice, x, 'tech', 'no-such-role'), 'not_found', /no such role/);
          await expectRefusal(host.changeScopeRoleBounded(t1, s1, alice, x, 'admin', 'tech'), 'conflict', /does not hold/);
          expect(await rolesOf(x)).toEqual(['tech']);
        });

        it('removes every scope role a principal holds, bounded by the caller over each', async () => {
          const x = fresh();
          await seat(x, 'tech');
          await seat(x, 'admin');
          // bob covers `tech` but not `admin`: nothing is taken, not even the role he covers.
          expect(await host.revokeScopeRolesBounded(t1, s1, bob, x)).toEqual({
            coverage: { covered: false, missing: [PERM_USE] },
            revoked: [],
          });
          expect(await rolesOf(x)).toEqual(['admin', 'tech']);
          const removed = await host.revokeScopeRolesBounded(t1, s1, alice, x);
          expect(removed.coverage.covered).toBe(true);
          expect([...removed.revoked].sort()).toEqual(['admin', 'tech']);
          expect(await rolesOf(x)).toEqual([]);
          expect((await probe(x, s1, PERM_READ)).allowed).toBe(false);
        });

        it('lets a caller remove a role they hold themselves', async () => {
          const x = fresh();
          await seat(x, 'tech');
          expect((await host.revokeScopeRolesBounded(t1, s1, bob, x)).revoked).toEqual(['tech']);
          expect((await probe(x, s1, PERM_READ)).allowed).toBe(false);
        });

        it('refuses another tenant’s scope as one that does not exist, writing nothing', async () => {
          const x = fresh();
          await seat(x, 'tech');
          const other = tenantId.parse(ulid());
          await expectRefusal(host.listScopeRoleHolders(other, s1), 'not_found', /unknown scope/);
          await expectRefusal(host.changeScopeRoleBounded(other, s1, alice, x, 'tech', 'admin'), 'not_found', /unknown scope/);
          await expectRefusal(host.revokeScopeRolesBounded(other, s1, alice, x), 'not_found', /unknown scope/);
          expect(await rolesOf(x)).toEqual(['tech']);
        });
      });
    });

    // -- runtime delegation: ctx.grant / ctx.revoke ---------------------------
    // The verb user-initiated sharing needs. Every OTHER entity-narrowed grant in
    // this suite is made by `host.admin.grant` — a platform actor at seed time —
    // so without these an app where a person shares their own record with someone
    // has no supported mechanism.
    describe('ctx.grant delegates, and cannot elevate', () => {
      const frank: PrincipalId = principalId.parse(ulid());
      const share = async (who: PrincipalId, permission: PermissionKey, entity: EntityRef) => {
        const stub = await host.getScope(who, t1, s1);
        return stub.invoke('perm/share', { principal: frank, permission, entity });
      };

      it('a caller may narrow a permission it holds onto one entity', async () => {
        expect((await probe(frank, s1, PERM_USE, { entityType: 'item', entityId: 'i1' })).allowed).toBe(false);
        await share(alice, PERM_USE, { entityType: 'item', entityId: 'i1' });
        expect((await probe(frank, s1, PERM_USE, { entityType: 'item', entityId: 'i1' })).allowed).toBe(true);
      });

      it('the grant reaches that entity and nothing else', async () => {
        expect((await probe(frank, s1, PERM_USE, { entityType: 'item', entityId: 'i2' })).allowed).toBe(false);
        expect((await probe(frank, s1, PERM_USE)).allowed).toBe(false);
      });

      it('refuses to grant what the caller does not hold there', async () => {
        // bob holds PERM_READ at s1 and PERM_USE nowhere.
        await expect(share(bob, PERM_USE, { entityType: 'item', entityId: 'i1' })).rejects.toThrow(
          /a grant delegates, it never elevates/,
        );
      });

      it('...while the door bob DOES hold stays open', async () => {
        // The control: without this, the refusal above would pass just as
        // happily if `ctx.grant` were broken for everyone.
        await expect(share(bob, PERM_READ, { entityType: 'item', entityId: 'i1' })).resolves.toBeTruthy();
      });

      it('revoke withdraws it', async () => {
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('perm/unshare', {
          principal: frank,
          permission: PERM_USE,
          entity: { entityType: 'item', entityId: 'i1' },
        });
        expect((await probe(frank, s1, PERM_USE, { entityType: 'item', entityId: 'i1' })).allowed).toBe(false);
      });

      /**
       * K-21 (#2071): a revoke tombstones rather than deletes, so "taken back" and "never held"
       * are two facts. A declared entity-grant shape's top-up reads that difference: it must
       * never hand a person back a key someone revoked from them.
       */
      describe('a revoke leaves a tombstone, and a re-grant clears it (K-21, #2071)', () => {
        const i3 = { entityType: 'item', entityId: 'i3' };
        const rows = async () =>
          (await (await host.getScope(alice, t1, s1)).invoke<{ relation: string; object: string; revokedAt: string | null }[]>(
            'perm/grant-rows',
            { principal: frank },
          )).filter((r) => r.object === 'item:i3');
        const unshare = async () =>
          (await host.getScope(alice, t1, s1)).invoke('perm/unshare', { principal: frank, permission: PERM_USE, entity: i3 });

        it('the revoked row stays, tombstoned, and grants nothing', async () => {
          await share(alice, PERM_USE, i3);
          expect(await rows()).toEqual([{ relation: `granted:${PERM_USE}`, object: 'item:i3', revokedAt: null, expiresAt: null }]);
          await unshare();
          const [row] = await rows();
          expect(row?.revokedAt).toEqual(expect.any(String));
          expect((await probe(frank, s1, PERM_USE, i3)).allowed).toBe(false);
        });

        it('a repeat revoke changes nothing: the first tombstone keeps its instant', async () => {
          const [before] = await rows();
          await unshare();
          expect(await rows()).toEqual([before]);
        });

        it('a re-grant clears the tombstone and grants again', async () => {
          await share(alice, PERM_USE, i3);
          expect(await rows()).toEqual([{ relation: `granted:${PERM_USE}`, object: 'item:i3', revokedAt: null, expiresAt: null }]);
          expect((await probe(frank, s1, PERM_USE, i3)).allowed).toBe(true);
        });

        it('a grant over a live row leaves it as it was', async () => {
          const before = await rows();
          await share(alice, PERM_USE, i3);
          expect(await rows()).toEqual(before);
        });

        it('a copy of the scope carries the tombstone, and it still grants nothing there', async () => {
          await unshare();
          const s3 = scopeId.parse(ulid());
          await host.importScope(
            staff,
            { tenantId: t1, scopeId: s3, vertical: 'perm-vertical' },
            await host.admin.exportScope(staff, t1, s1),
          );
          expect((await probe(frank, s3, PERM_USE, i3)).allowed).toBe(false);
          const [carried] = (
            await (await host.getScope(alice, t1, s3)).invoke<{ object: string; revokedAt: string | null }[]>('perm/grant-rows', {
              principal: frank,
            })
          ).filter((r) => r.object === 'item:i3');
          expect(carried?.revokedAt).toEqual(expect.any(String));
        });
      });
    });

    /**
     * #4586: the platform's door to take back one per-entity grant — `ctx.revoke`'s write,
     * made by staff from outside the scope. A K-21 tombstone, so a later grant revives it and
     * a declared shape's top-up never hands the key back.
     */
    describe('staff take back one per-entity grant (#4586)', () => {
      const s5 = scopeId.parse(ulid());
      const node = { tenantId: t1, scopeId: s5 };
      const crate = (id: string): EntityRef => ({ entityType: 'crate', entityId: id });
      const can = async (who: PrincipalId, permission: PermissionKey, id: string) =>
        (await probe(who, s5, permission, crate(id))).allowed;
      const grantOn = (who: PrincipalId, id: string) =>
        host.admin.grant(staff, { principalId: who, permission: PERM_READ, node, entity: crate(id), grantedBy: alice });
      const revokeOn = (who: PrincipalId, id: string, at: { tenantId: typeof t1; scopeId: typeof s5 } = node) =>
        host.admin.revokeEntityGrant(staff, { principalId: who, permission: PERM_READ, node: at, entity: crate(id) });

      beforeAll(async () => {
        await host.provisionScope(staff, { tenantId: t1, scopeId: s5, vertical: 'perm-vertical' });
        await host.admin.activateScope(staff, t1, s5);
      });

      it('takes the grant on that entity only, is audited, and a later grant gives it back', async () => {
        const who = principalId.parse(ulid());
        await grantOn(who, 'c1');
        await grantOn(who, 'c2');
        expect(await revokeOn(who, 'c1')).toEqual({ changed: true });
        expect(await can(who, PERM_READ, 'c1')).toBe(false);
        expect(await can(who, PERM_READ, 'c2')).toBe(true);
        const rows = (await host.admin.auditLog(staff, { tenantId: t1, scopeId: s5, action: 'revokeEntityGrant' }))
          .filter((r) => (r.before as { principalId?: string } | null)?.principalId === who);
        expect(rows.map((r) => (r.after as { phase: string }).phase)).toEqual(['intent', 'applied']);
        expect(rows[1]!.before).toEqual({ principalId: who, permission: PERM_READ, node, entity: crate('c1') });
        await grantOn(who, 'c1');
        expect(await can(who, PERM_READ, 'c1')).toBe(true);
      });

      it('a second revoke, and a revoke on an entity nobody was granted, change nothing and say so', async () => {
        const who = principalId.parse(ulid());
        await grantOn(who, 'c3');
        expect(await revokeOn(who, 'c3')).toEqual({ changed: true });
        expect(await revokeOn(who, 'c3')).toEqual({ changed: false });
        expect(await revokeOn(who, `unknown-${ulid().toLowerCase()}`)).toEqual({ changed: false });
        const phases = (await host.admin.auditLog(staff, { tenantId: t1, scopeId: s5, action: 'revokeEntityGrant' }))
          .filter((r) => (r.before as { principalId?: string } | null)?.principalId === who)
          .map((r) => (r.after as { phase: string }).phase);
        expect(phases).toEqual(['intent', 'applied', 'intent', 'refused', 'intent', 'refused']);
      });

      it('a scope named under another tenant is unknown, and nothing is revoked', async () => {
        const who = principalId.parse(ulid());
        await grantOn(who, 'c4');
        await expectRefusal(revokeOn(who, 'c4', { tenantId: tenantId.parse(ulid()), scopeId: s5 }), 'not_found', /unknown scope/);
        expect(await can(who, PERM_READ, 'c4')).toBe(true);
      });

      it('a key revoked from a shape holder stays revoked through the next reconcile', async () => {
        const who = principalId.parse(ulid());
        await host.admin.grantEntityShape(staff, { principalId: who, node, entity: crate('c5'), permissions: [PERM_READ, PERM_USE], grantedBy: alice });
        expect(await revokeOn(who, 'c5')).toEqual({ changed: true });
        await host.admin.reconcileEntityGrantShapes(staff, node, [{ entityType: 'crate', permissions: [PERM_READ, PERM_USE], bootstrap: true }]);
        expect(await can(who, PERM_READ, 'c5')).toBe(false);
        expect(await can(who, PERM_USE, 'c5')).toBe(true);
      });
    });

    /**
     * #2071: a vertical's declared entity-grant SHAPE reaches the people who already held it
     * when it grows. The kernel's own edges are in `kernel/test/entity-grant-shape.test.ts`;
     * this is the same reconcile end to end on each adapter, through the admin verbs a
     * vertical calls, with the checker as the judge.
     */
    describe('a declared entity-grant shape reaches existing holders when it grows (#2071)', () => {
      const s4 = scopeId.parse(ulid());
      const OLD = [PERM_READ];
      const GROWN = [PERM_READ, PERM_USE];
      const node = { tenantId: t1, scopeId: s4 };
      const desk = (id: string): EntityRef => ({ entityType: 'desk', entityId: id });
      const hana = principalId.parse(ulid());
      const ivo = principalId.parse(ulid());
      const jon = principalId.parse(ulid());
      const kim = principalId.parse(ulid());
      const shapeTo = (who: PrincipalId, id: string, permissions = OLD) =>
        host.admin.grantEntityShape(staff, { principalId: who, node, entity: desk(id), permissions, grantedBy: alice });
      const reconcile = (permissions: PermissionKey[] = GROWN, batch?: number) =>
        host.admin.reconcileEntityGrantShapes(staff, node, [{ entityType: 'desk', permissions, bootstrap: true }], batch === undefined ? undefined : { batch });
      const can = async (who: PrincipalId, permission: PermissionKey, id: string) =>
        (await probe(who, s4, permission, desk(id))).allowed;
      const toppedUp = async (id: string) =>
        (await host.getScope(alice, t1, s4)).invoke<{ payload: { principal: string; added: string[] }; actor: unknown; operation: string | null; authorization: string | null }[]>(
          'perm/topped-up',
          desk(id),
        );

      beforeAll(async () => {
        await host.provisionScope(staff, { tenantId: t1, scopeId: s4, vertical: 'perm-vertical' });
        await host.admin.activateScope(staff, t1, s4);
      });

      it('the shape grant gives every key of the shape, and is audited', async () => {
        await shapeTo(hana, 'd1');
        expect(await can(hana, PERM_READ, 'd1')).toBe(true);
        expect(await can(hana, PERM_USE, 'd1')).toBe(false);
        const log = await host.admin.auditLog(staff, { tenantId: t1 });
        expect(log.some((e) => e.action === 'grantEntityShape')).toBe(true);
      });

      it('a principal granted before a key was added holds it after the reconcile', async () => {
        expect(await reconcile()).toEqual({ toppedUp: 1, retired: 0 });
        expect(await can(hana, PERM_USE, 'd1')).toBe(true);
        // ...on that entity only: the shape is entity-narrowed, and so is the top-up.
        expect(await can(hana, PERM_USE, 'd2')).toBe(false);
      });

      it('the top-up is an event on the entity, written by the kernel, and the reconcile is audited', async () => {
        const [event, ...rest] = await toppedUp('d1');
        expect(rest).toEqual([]);
        expect(event).toEqual({
          payload: { entity: desk('d1'), principal: hana, added: [PERM_USE] },
          actor: { system: '@substrat-run/kernel' },
          // No operation ran and no check passed: both say so rather than inventing one.
          operation: null,
          authorization: null,
        });
        const log = await host.admin.auditLog(staff, { tenantId: t1 });
        expect(log.filter((e) => e.action === 'reconcileEntityGrantShapes')).toHaveLength(1);
      });

      it('a re-run is a no-op: nobody topped up, no event, no audit row', async () => {
        expect(await reconcile()).toEqual({ toppedUp: 0, retired: 0 });
        expect(await toppedUp('d1')).toHaveLength(1);
        const log = await host.admin.auditLog(staff, { tenantId: t1 });
        expect(log.filter((e) => e.action === 'reconcileEntityGrantShapes')).toHaveLength(1);
      });

      it('a key revoked from the holder (ctx.revoke) is not re-granted by the next top-up', async () => {
        await shapeTo(ivo, 'd3');
        await reconcile();
        await (await host.getScope(alice, t1, s4)).invoke('perm/unshare', { principal: ivo, permission: PERM_USE, entity: desk('d3') });
        expect(await can(ivo, PERM_USE, 'd3')).toBe(false);
        expect(await reconcile([...GROWN, PERM_ADMIN])).toMatchObject({ toppedUp: expect.any(Number) });
        expect(await can(ivo, PERM_USE, 'd3')).toBe(false);
        // The positive twin: the key the shape gained this time DID arrive for the same person.
        expect(await can(ivo, PERM_ADMIN, 'd3')).toBe(true);
      });

      it('someone ctx.granted one key of the shape is not a holder, and is not escalated to all of it', async () => {
        await (await host.getScope(alice, t1, s4)).invoke('perm/share', { principal: jon, permission: PERM_READ, entity: desk('d1') });
        await reconcile([...GROWN, PERM_ADMIN]);
        expect(await can(jon, PERM_READ, 'd1')).toBe(true);
        expect(await can(jon, PERM_USE, 'd1')).toBe(false);
      });

      it('passes are bounded: a small batch still reaches every holder, each exactly once', async () => {
        const people = [0, 1, 2, 3, 4].map(() => principalId.parse(ulid()));
        for (const [i, p] of people.entries()) await shapeTo(p, `b${i}`, OLD);
        expect(await reconcile([...GROWN, PERM_ADMIN], 2)).toEqual({ toppedUp: 5, retired: 0 });
        for (const [i, p] of people.entries()) {
          expect(await can(p, PERM_ADMIN, `b${i}`)).toBe(true);
          expect(await toppedUp(`b${i}`)).toHaveLength(1);
        }
      });

      /**
       * #2083: a rollout on a scope too large for one pass to read. 900 holders already hold the
       * grown shape, sorting before the 100 who do not; with a batch of 10 a pass may read 100
       * markers, so the reconcile only ends because each pass resumes where the last stopped.
       */
      it('a large rollout behind finished holders reaches each holder exactly once, in bounded passes', async () => {
        const s = scopeId.parse(ulid());
        const at = { tenantId: t1, scopeId: s };
        await host.provisionScope(staff, { tenantId: t1, scopeId: s, vertical: 'perm-vertical' });
        await host.admin.activateScope(staff, t1, s);
        const grant = (who: PrincipalId, id: string, permissions: PermissionKey[]) =>
          host.admin.grantEntityShape(staff, { principalId: who, node: at, entity: desk(id), permissions, grantedBy: alice });
        const pad = (i: number) => String(i).padStart(4, '0');
        const late = Array.from({ length: 100 }, () => principalId.parse(ulid()));
        const seeds = [
          ...Array.from({ length: 900 }, (_, i) => () => grant(principalId.parse(ulid()), `a${pad(i)}`, GROWN)),
          ...late.map((p, i) => () => grant(p, `z${pad(i)}`, OLD)),
        ];
        for (let i = 0; i < seeds.length; i += 50) await Promise.all(seeds.slice(i, i + 50).map((f) => f()));
        const shape = [{ entityType: 'desk', permissions: GROWN, bootstrap: true as const }];
        expect(await host.admin.reconcileEntityGrantShapes(staff, at, shape, { batch: 10 })).toEqual({ toppedUp: 100, retired: 0 });
        const events = await (await host.getScope(alice, t1, s)).invoke<unknown[]>('perm/topped-up', desk(`z${pad(0)}`));
        expect(events).toHaveLength(1);
        for (const [i, p] of late.entries()) if (i % 9 === 0) expect(await probe(p, s, PERM_USE, desk(`z${pad(i)}`))).toMatchObject({ allowed: true });
        expect(await host.admin.reconcileEntityGrantShapes(staff, at, shape, { batch: 10 })).toEqual({ toppedUp: 0, retired: 0 });
      }, 120_000);

      it('the shape grant brings back a key a revoke tombstoned — it is the explicit grant', async () => {
        await shapeTo(kim, 'd9', GROWN);
        await (await host.getScope(alice, t1, s4)).invoke('perm/unshare', { principal: kim, permission: PERM_USE, entity: desk('d9') });
        expect(await can(kim, PERM_USE, 'd9')).toBe(false);
        await shapeTo(kim, 'd9', GROWN);
        expect(await can(kim, PERM_USE, 'd9')).toBe(true);
      });

      it('the backfill marks a person on their OWN record only — a one-key grant delegated on another’s is not', async () => {
        const seat = (id: string): EntityRef => ({ entityType: 'seat', entityId: id });
        const shape = (permissions: PermissionKey[]) => [{ entityType: 'seat', permissions, bootstrap: true as const, holder: 'self' as const }];
        const lena = principalId.parse(ulid());
        const max = principalId.parse(ulid());
        // Both granted before markers existed: lena on her own seat, max on lena's (a delegation).
        for (const who of [lena, max]) {
          await host.admin.grant(staff, { principalId: who, permission: PERM_READ, node, entity: seat(lena), grantedBy: alice });
        }
        await host.admin.reconcileEntityGrantShapes(staff, node, shape([PERM_READ]));
        await host.admin.reconcileEntityGrantShapes(staff, node, shape([PERM_READ, PERM_USE]));
        expect((await probe(lena, s4, PERM_USE, seat(lena))).allowed).toBe(true);
        expect((await probe(max, s4, PERM_USE, seat(lena))).allowed).toBe(false);
      });

      /**
       * #2083: `holder: 'grantee'`, for a portal record that names no principal. Everyone holding a
       * key of the shape there is marked, and from that reconcile on `ctx.grant` cannot give those
       * keys on that type — so "holds one" keeps meaning "was given the shape".
       */
      it("a 'grantee' shape reaches people granted before markers, and ctx.grant can no longer give its keys", async () => {
        const room = (id: string): EntityRef => ({ entityType: 'room', entityId: id });
        const shape = (permissions: PermissionKey[]) => [{ entityType: 'room', permissions, bootstrap: true as const, holder: 'grantee' as const }];
        const nils = principalId.parse(ulid());
        const ola = principalId.parse(ulid());
        const pia = principalId.parse(ulid());
        // Two people on one portal record, granted key by key before the declaration.
        for (const who of [nils, ola]) {
          await host.admin.grant(staff, { principalId: who, permission: PERM_READ, node, entity: room('r1'), grantedBy: alice });
        }
        await host.admin.reconcileEntityGrantShapes(staff, node, shape([PERM_READ]));
        const share = async (permission: PermissionKey) =>
          (await host.getScope(alice, t1, s4)).invoke('perm/share', { principal: pia, permission, entity: room('r2') }).then(
            () => 'granted',
            errorCodeOf,
          );
        expect(await share(PERM_READ)).toBe('permission_denied');
        // The twin: a key outside the shape, on the same type, is still delegable.
        expect(await share(PERM_USE)).toBe('granted');
        await host.admin.reconcileEntityGrantShapes(staff, node, shape([PERM_READ, PERM_ADMIN]));
        for (const who of [nils, ola]) expect((await probe(who, s4, PERM_ADMIN, room('r1'))).allowed).toBe(true);
        // ...and the person ctx.granted the other key is no holder.
        expect((await probe(pia, s4, PERM_ADMIN, room('r2'))).allowed).toBe(false);
      });

      it('a grantee retirement finds live retired-key holders, excludes tombstoned keys, and never tops up the retired key', async () => {
        const scope = scopeId.parse(ulid());
        const at = { tenantId: t1, scopeId: scope };
        const room = (id: string): EntityRef => ({ entityType: 'retiringRoom', entityId: id });
        const oldLive = principalId.parse(ulid());
        const oldDead = principalId.parse(ulid());
        const current = principalId.parse(ulid());
        const marked = principalId.parse(ulid());
        await host.provisionScope(staff, { ...at, vertical: 'perm-vertical' });
        await host.admin.activateScope(staff, t1, scope);
        for (const [who, id] of [[oldLive, 'old-live'], [oldDead, 'old-dead']] as const) {
          await host.admin.grant(staff, { principalId: who, permission: PERM_READ, node: at, entity: room(id), grantedBy: alice });
        }
        await (await host.getScope(alice, t1, scope)).invoke('perm/unshare', { principal: oldDead, permission: PERM_READ, entity: room('old-dead') });
        await host.admin.grant(staff, { principalId: current, permission: PERM_USE, node: at, entity: room('current'), grantedBy: alice });
        await host.admin.grantEntityShape(staff, { principalId: marked, node: at, entity: room('marked'), permissions: [PERM_READ], grantedBy: alice });
        const shape = [{ entityType: 'retiringRoom', permissions: [PERM_USE, PERM_ADMIN], retired: [PERM_READ], bootstrap: true as const, holder: 'grantee' as const }];
        expect(await host.admin.reconcileEntityGrantShapes(staff, at, shape)).toEqual({ toppedUp: 3, retired: 2 });
        const marker = async (who: PrincipalId, id: string) =>
          (await host.getScope(alice, t1, scope)).invoke<{ revoked_at: string | null }[]>('perm/shape-marker', {
            principal: who,
            entity: room(id),
          });
        expect((await probe(oldDead, scope, PERM_ADMIN, room('old-dead'))).allowed).toBe(false);
        expect((await probe(oldDead, scope, PERM_USE, room('old-dead'))).allowed).toBe(false);
        expect(await marker(oldDead, 'old-dead')).toEqual([]);
        // The live retired-key holder is marked before retirement; the tombstoned-key twin
        // stays unmarked. Previously marked holders retain their markers.
        expect((await probe(oldDead, scope, PERM_READ, room('old-dead'))).allowed).toBe(false);
        for (const [who, id] of [[oldLive, 'old-live'], [current, 'current'], [marked, 'marked']] as const) {
          expect((await probe(who, scope, PERM_ADMIN, room(id))).allowed).toBe(true);
          expect((await probe(who, scope, PERM_USE, room(id))).allowed).toBe(true);
          expect((await probe(who, scope, PERM_READ, room(id))).allowed).toBe(false);
          expect(await marker(who, id)).toEqual([{ revoked_at: null }]);
        }
        expect(await host.admin.reconcileEntityGrantShapes(staff, at, shape)).toEqual({ toppedUp: 0, retired: 0 });
        for (const [who, id] of [[oldLive, 'old-live'], [marked, 'marked']] as const) {
          expect((await probe(who, scope, PERM_READ, room(id))).allowed).toBe(false);
        }
      });

      it('after a grantee declaration, direct writers refuse current and retired keys; shape grants still work', async () => {
        const scope = scopeId.parse(ulid());
        const at = { tenantId: t1, scopeId: scope };
        const room = (id: string): EntityRef => ({ entityType: 'guardedRoom', entityId: id });
        const [later, shaped] = [principalId.parse(ulid()), principalId.parse(ulid())];
        await host.provisionScope(staff, { ...at, vertical: 'perm-vertical' });
        await host.admin.activateScope(staff, t1, scope);
        await host.admin.reconcileEntityGrantShapes(staff, at, [
          { entityType: 'guardedRoom', permissions: [PERM_USE], retired: [PERM_READ], bootstrap: true, holder: 'grantee' },
        ]);
        for (const permission of [PERM_USE, PERM_READ]) {
          await expectRefusal(host.admin.grant(staff, { principalId: later, permission, node: at, entity: room('r1'), grantedBy: alice }), 'permission_denied');
          await expectRefusal(host.admin.grantToOrg(staff, acme, permission, at, room('r1')), 'permission_denied');
          await expectRefusal(
            (await host.getScope(alice, t1, scope)).invoke('perm/share', { principal: later, permission, entity: room('r1') }),
            'permission_denied',
          );
        }
        expect((await probe(later, scope, PERM_USE, room('r1'))).allowed).toBe(false);
        // Protection is entity-type narrow; an unrelated key on the same type and a scoped
        // grant of the same key remain valid, while the shape grant writes its marker atomically.
        await host.admin.grant(staff, { principalId: later, permission: PERM_ADMIN, node: at, entity: room('r1'), grantedBy: alice });
        await host.admin.grant(staff, { principalId: later, permission: PERM_USE, node: at, grantedBy: alice });
        await host.admin.grantEntityShape(staff, { principalId: shaped, node: at, entity: room('r2'), permissions: [PERM_USE], grantedBy: alice });
        expect((await probe(shaped, scope, PERM_USE, room('r2'))).allowed).toBe(true);
        await host.admin.reconcileEntityGrantShapes(staff, at, [
          { entityType: 'guardedRoom', permissions: [PERM_USE, PERM_ADMIN], retired: [PERM_READ], bootstrap: true, holder: 'grantee' },
        ]);
        expect((await probe(shaped, scope, PERM_ADMIN, room('r2'))).allowed).toBe(true);
        expect((await probe(shaped, scope, PERM_READ, room('r2'))).allowed).toBe(false);
      });

      it.each([0, -1, 1.5, 5001])('refuses batch %s with validation_failed, before touching the scope', async (batch) => {
        const err = await reconcile(GROWN, batch).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(errorCodeOf(err)).toBe('validation_failed');
      });

      it('a sharing shape (no `bootstrap`) passed in is never reconciled, even for a marked holder', async () => {
        await shapeTo(kim, 's1', OLD);
        expect(await host.admin.reconcileEntityGrantShapes(staff, node, [{ entityType: 'desk', permissions: GROWN }])).toEqual({
          toppedUp: 0,
          retired: 0,
        });
        expect(await can(kim, PERM_USE, 's1')).toBe(false);
      });
    });

    /**
     * #2082: a key the declared shape RETIRES is taken back from every holder, end to end on each
     * adapter. The kernel's own edges are in `kernel/test/entity-grant-shape.test.ts`.
     */
    describe('a key a declared shape retires is taken back from its holders (#2082)', () => {
      const s5 = scopeId.parse(ulid());
      const node = { tenantId: t1, scopeId: s5 };
      const desk = (id: string): EntityRef => ({ entityType: 'desk', entityId: id });
      const SHAPE = [PERM_READ, PERM_USE];
      const hana = principalId.parse(ulid());
      const jon = principalId.parse(ulid());
      const shapeTo = (who: PrincipalId, id: string) =>
        host.admin.grantEntityShape(staff, { principalId: who, node, entity: desk(id), permissions: SHAPE, grantedBy: alice });
      const retire = (batch?: number) =>
        host.admin.reconcileEntityGrantShapes(
          staff,
          node,
          [{ entityType: 'desk', permissions: [PERM_READ], bootstrap: true, retired: [PERM_USE] }],
          batch === undefined ? undefined : { batch },
        );
      const can = async (who: PrincipalId, permission: PermissionKey, id: string) => (await probe(who, s5, permission, desk(id))).allowed;
      const scope = () => host.getScope(alice, t1, s5);
      const retiredOn = async (id: string) =>
        (await scope()).invoke<{ payload: unknown; actor: unknown; operation: string | null }[]>('perm/topped-up', {
          ...desk(id),
          type: 'entity.grants-retired',
        });

      beforeAll(async () => {
        await host.provisionScope(staff, { tenantId: t1, scopeId: s5, vertical: 'perm-vertical' });
        await host.admin.activateScope(staff, t1, s5);
        await shapeTo(hana, 'd1');
        // alice holds the shape too, and perm:use through her tenant role as well.
        await shapeTo(alice, 'd2');
        // jon is not a holder: ctx.granted the key on hana's desk.
        await (await scope()).invoke('perm/share', { principal: jon, permission: PERM_USE, entity: desk('d1') });
      });

      it('the holder loses the key after the reconcile, and keeps the rest of the shape', async () => {
        expect(await can(hana, PERM_USE, 'd1')).toBe(true);
        expect(await retire()).toEqual({ toppedUp: 0, retired: 2 });
        expect(await can(hana, PERM_USE, 'd1')).toBe(false);
        expect(await can(hana, PERM_READ, 'd1')).toBe(true);
      });

      it('...while the key held another way stays: a non-holder’s direct grant, and a role', async () => {
        expect(await can(jon, PERM_USE, 'd1')).toBe(true);
        expect(await can(alice, PERM_USE, 'd2')).toBe(true);
      });

      it('the row is tombstoned, not deleted, and the retirement is a kernel event and an audit row', async () => {
        const [row] = (
          await (await scope()).invoke<{ relation: string; object: string; revokedAt: string | null }[]>('perm/grant-rows', { principal: hana })
        ).filter((r) => r.relation === `granted:${PERM_USE}`);
        expect(row?.revokedAt).toEqual(expect.any(String));
        expect(await retiredOn('d1')).toEqual([
          { payload: { entity: desk('d1'), principal: hana, removed: [PERM_USE] }, actor: { system: '@substrat-run/kernel' }, operation: null, authorization: null },
        ]);
        const log = await host.admin.auditLog(staff, { tenantId: t1 });
        expect(log.filter((e) => e.action === 'reconcileEntityGrantShapes' && e.scopeId === s5).map((e) => (e.after as { retired: number }).retired)).toEqual([2]);
      });

      it('runs once: a re-run retires nobody, and the key granted back afterwards stays', async () => {
        await (await scope()).invoke('perm/share', { principal: hana, permission: PERM_USE, entity: desk('d1') });
        expect(await retire()).toEqual({ toppedUp: 0, retired: 0 });
        expect(await can(hana, PERM_USE, 'd1')).toBe(true);
        expect(await retiredOn('d1')).toHaveLength(1);
      });

      it('the shape shrunk WITHOUT `retired` changes nothing for a holder', async () => {
        const kim = principalId.parse(ulid());
        await shapeTo(kim, 'd7');
        expect(await host.admin.reconcileEntityGrantShapes(staff, node, [{ entityType: 'desk', permissions: [PERM_READ], bootstrap: true }])).toEqual({
          toppedUp: 0,
          retired: 0,
        });
        expect(await can(kim, PERM_USE, 'd7')).toBe(true);
      });
    });

    it('denies by default with the checked permission and node', async () => {
      const d = await probe(principalId.parse(ulid()), s1, PERM_READ);
      expect(d.allowed).toBe(false);
    });

    it('tenant-level roles inherit downward into scopes (rule 2), with proof', async () => {
      const d = await probe(alice, s1, PERM_USE);
      expect(d.allowed).toBe(true);
      expect(d.proof!.length).toBeGreaterThanOrEqual(2);
    });

    it('scope roles are confined to their scope — no sideways leakage', async () => {
      await expect(probe(bob, s1, PERM_READ)).resolves.toMatchObject({ allowed: true });
      await expect(probe(bob, s2, PERM_READ)).resolves.toMatchObject({ allowed: false });
    });

    it('entity-narrowed grants resolve through declared parent edges (rule 3)', async () => {
      const own = await probe(carol, s1, PERM_READ, { entityType: 'item', entityId: 'i1' });
      expect(own.allowed).toBe(true);
      // proof contains the parent tuple AND the grant — the walk shown
      expect(JSON.stringify(own.proof)).toContain('"item:i1"');
      expect(JSON.stringify(own.proof)).toContain('"box:b1"');

      const other = await probe(carol, s1, PERM_READ, { entityType: 'item', entityId: 'i2' });
      expect(other.allowed).toBe(false);

      // No node-level access: the narrow grant does not widen.
      await expect(probe(carol, s1, PERM_READ)).resolves.toMatchObject({ allowed: false });
    });

    /**
     * #1864. `ctx.link` had no inverse, so a "move" added a second parent and a grant above
     * the old one kept reaching the entity forever. `ctx.relink` replaces the edge: access
     * follows the move, over the tuple checker, on both adapters.
     */
    describe('access follows a relink (#1864)', () => {
      const ivy: PrincipalId = principalId.parse(ulid()); // a grant on the OLD parent
      const jon: PrincipalId = principalId.parse(ulid()); // a grant on the NEW parent
      const kit: PrincipalId = principalId.parse(ulid()); // a grant at the top of a folder chain
      const lee: PrincipalId = principalId.parse(ulid()); // two levels further down that chain
      const item = (id: string): EntityRef => ({ entityType: 'item', entityId: id });
      const box = (id: string): EntityRef => ({ entityType: 'box', entityId: id });
      const folder = (id: string): EntityRef => ({ entityType: 'folder', entityId: id });
      const link = async (child: EntityRef, parent: EntityRef) =>
        (await host.getScope(alice, t1, s1)).invoke('perm/link', { child, parent });
      const relink = async (child: EntityRef, from: EntityRef, to: EntityRef) =>
        (await host.getScope(alice, t1, s1)).invoke('perm/relink', { child, from, to });
      const grantOn = (principal: PrincipalId, entity: EntityRef) =>
        host.admin.grant(staff, {
          principalId: principal,
          permission: PERM_READ,
          node: { tenantId: t1, scopeId: s1 },
          entity,
          grantedBy: alice,
        });

      beforeAll(async () => {
        await grantOn(ivy, box('mv-old'));
        await grantOn(jon, box('mv-new'));
        // A chain five deep: fd1 ← fd2 ← fd3 ← fd4 ← fd5.
        for (let i = 2; i <= 5; i++) await link(folder(`fd${i}`), folder(`fd${i - 1}`));
        await grantOn(kit, folder('fd1'));
        await grantOn(lee, folder('fd3'));
      });

      it('the grant above the old parent stops reaching; the one above the new parent starts', async () => {
        await link(item('mv1'), box('mv-old'));
        await expect(probe(ivy, s1, PERM_READ, item('mv1'))).resolves.toMatchObject({ allowed: true });
        await expect(probe(jon, s1, PERM_READ, item('mv1'))).resolves.toMatchObject({ allowed: false });

        await relink(item('mv1'), box('mv-old'), box('mv-new'));

        await expect(probe(ivy, s1, PERM_READ, item('mv1'))).resolves.toMatchObject({ allowed: false });
        const d = await probe(jon, s1, PERM_READ, item('mv1'));
        expect(d.allowed).toBe(true);
        expect(JSON.stringify(d.proof)).toContain('"box:mv-new"');
        expect(JSON.stringify(d.proof)).not.toContain('"box:mv-old"');
      });

      it('a refused relink moves nothing: the old grant still reaches', async () => {
        await link(item('mv2'), box('mv-old'));
        await expectRefusal(relink(item('mv2'), box('mv-elsewhere'), box('mv-new')), 'conflict');
        await expectRefusal(
          relink(item('mv2'), box('mv-old'), { entityType: 'widget', entityId: 'w1' }), // declared nowhere
          'validation_failed',
        );
        await expect(probe(ivy, s1, PERM_READ, item('mv2'))).resolves.toMatchObject({ allowed: true });
        await expect(probe(jon, s1, PERM_READ, item('mv2'))).resolves.toMatchObject({ allowed: false });
      });

      it('link after a relink away revives the edge, and the old access returns', async () => {
        await link(item('mv3'), box('mv-old'));
        await relink(item('mv3'), box('mv-old'), box('mv-new'));
        await expect(probe(ivy, s1, PERM_READ, item('mv3'))).resolves.toMatchObject({ allowed: false });
        await link(item('mv3'), box('mv-old'));
        await expect(probe(ivy, s1, PERM_READ, item('mv3'))).resolves.toMatchObject({ allowed: true });
      });

      it('depth follows the new chain: four levels up reaches, five does not', async () => {
        // item → fd4 → fd3 → fd2 → fd1: fd1 is four edges up.
        await link(item('mv4'), box('mv-old'));
        await relink(item('mv4'), box('mv-old'), folder('fd4'));
        await expect(probe(kit, s1, PERM_READ, item('mv4'))).resolves.toMatchObject({ allowed: true });
        // item → fd5 → … → fd1: five edges up, past the walk's depth.
        await relink(item('mv4'), folder('fd4'), folder('fd5'));
        await expect(probe(kit, s1, PERM_READ, item('mv4'))).resolves.toMatchObject({ allowed: false });
        // The twin: fd3 is three edges up the new chain, so its grant reaches.
        await expect(probe(lee, s1, PERM_READ, item('mv4'))).resolves.toMatchObject({ allowed: true });
      });
    });

    /**
     * #1856. Module entity types are camelCase by convention, and the walk used to throw
     * on every tuple whose namespace carried an upper-case letter — so `ctx.link` wrote
     * an edge that `ctx.check` could not read back. The write verbs now hold refs to the
     * walk's own grammar, so the two cannot part company again.
     */
    describe('a camelCase entity type walks like any other (#1856)', () => {
      const fern: PrincipalId = principalId.parse(ulid()); // grants on the two parents
      const gus: PrincipalId = principalId.parse(ulid()); // no grant: the twin
      const turn = (id: string): EntityRef => ({ entityType: 'aiTurn', entityId: id });
      const box = (id: string): EntityRef => ({ entityType: 'box', entityId: id });
      const thread = (id: string): EntityRef => ({ entityType: 'chatThread', entityId: id });
      const link = async (child: EntityRef, parent: EntityRef) =>
        (await host.getScope(alice, t1, s1)).invoke('perm/link', { child, parent });

      beforeAll(async () => {
        await link(turn('t1'), box('b9'));
        await link(turn('t2'), thread('c1'));
        for (const entity of [box('b9'), thread('c1')]) {
          await host.admin.grant(staff, {
            principalId: fern,
            permission: PERM_READ,
            node: { tenantId: t1, scopeId: s1 },
            entity,
            grantedBy: alice,
          });
        }
      });

      it('a grant on the parent reaches a camelCase child, and the proof shows the edge', async () => {
        const d = await probe(fern, s1, PERM_READ, turn('t1'));
        expect(d.allowed).toBe(true);
        expect(JSON.stringify(d.proof)).toContain('"aiTurn:t1"');
        expect(JSON.stringify(d.proof)).toContain('"box:b9"');
      });

      it('...and through a camelCase parent too', async () => {
        const d = await probe(fern, s1, PERM_READ, turn('t2'));
        expect(d.allowed).toBe(true);
        expect(JSON.stringify(d.proof)).toContain('"chatThread:c1"');
      });

      it('the twin with no grant is DENIED — an answer, not a throw', async () => {
        await expect(probe(gus, s1, PERM_READ, turn('t1'))).resolves.toMatchObject({ allowed: false });
        await expect(probe(gus, s1, PERM_READ, turn('t2'))).resolves.toMatchObject({ allowed: false });
      });

      it('...and the grant reaches its own subtree only', async () => {
        await link(turn('t3'), box('b10'));
        await expect(probe(fern, s1, PERM_READ, turn('t3'))).resolves.toMatchObject({ allowed: false });
      });

      it('ctx.grant narrows onto a camelCase entity, and ctx.revoke withdraws it', async () => {
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('perm/share', { principal: gus, permission: PERM_USE, entity: turn('t4') });
        await expect(probe(gus, s1, PERM_USE, turn('t4'))).resolves.toMatchObject({ allowed: true });
        await stub.invoke('perm/unshare', { principal: gus, permission: PERM_USE, entity: turn('t4') });
        await expect(probe(gus, s1, PERM_USE, turn('t4'))).resolves.toMatchObject({ allowed: false });
      });

      /**
       * Refs the walk could never read back — refused where they are written, with
       * `validation_failed`, instead of being stored and throwing out of a later check.
       * Every one was refused by the walk's grammar before #1856 and still is; the only
       * write-side addition is a colon in the TYPE, which the walk would have parsed as a
       * different ref (`a:b` + `c` reads back as `a` + `b:c`).
       */
      const MALFORMED: [string, EntityRef][] = [
        ['a space in the type', { entityType: 'ai Turn', entityId: 't1' }],
        ['a colon in the type', { entityType: 'ai:Turn', entityId: 't1' }],
        ['a dot in the type', { entityType: 'ai.turn', entityId: 't1' }],
        ['a non-ASCII type', { entityType: 'aíTurn', entityId: 't1' }],
        ['an empty type', { entityType: '', entityId: 't1' }],
        ['an empty id', { entityType: 'aiTurn', entityId: '' }],
        ['a space in the id', { entityType: 'aiTurn', entityId: 't 1' }],
        ['a newline in the id', { entityType: 'aiTurn', entityId: 't1\nprincipal:x' }],
        ['a no-break space in the id', { entityType: 'aiTurn', entityId: 't\u00a01' }],
      ];

      it.each(MALFORMED)('ctx.link refuses %s, as the child and as the parent', async (_what, bad) => {
        for (const [child, parent] of [
          [bad, box('b9')],
          [turn('t1'), bad],
        ] as const) {
          await expectRefusal(link(child, parent), 'validation_failed', /^ctx\.link: malformed entity ref/);
        }
      });

      it('ctx.grant refuses the same refs, though the caller holds the key everywhere', async () => {
        const stub = await host.getScope(alice, t1, s1);
        for (const [, bad] of MALFORMED) {
          await expectRefusal(
            stub.invoke('perm/share', { principal: gus, permission: PERM_USE, entity: bad }),
            'validation_failed',
            /^ctx\.grant: malformed entity ref/,
          );
        }
      });

      it('HostAdmin.grant narrowed onto an entity refuses a ref the walk could not read back', async () => {
        await expectRefusal(
          host.admin.grant(staff, {
            principalId: gus,
            permission: PERM_READ,
            node: { tenantId: t1, scopeId: s1 },
            entity: { entityType: 'ai:Turn', entityId: 't1' },
            grantedBy: alice,
          }),
          'validation_failed',
        );
      });

      /**
       * A kernel namespace is not an entity type, in any case: some spine SQL matches a
       * namespace with LIKE, which ignores ASCII case. Refused on both link ends and on
       * grant, on both adapters.
       */
      const RESERVED = ['principal', 'org', 'tenant', 'scope', 'role', 'connection', 'capability', 'system', 'vertical'];
      const spellings = (name: string) => [name, name.toUpperCase(), name[0]!.toUpperCase() + name.slice(1)];

      it.each(RESERVED)('refuses %s as an entity type in any case, on link and on grant', async (name) => {
        const stub = await host.getScope(alice, t1, s1);
        for (const entityType of spellings(name)) {
          const bad: EntityRef = { entityType, entityId: 't1' };
          await expectRefusal(link(bad, box('b9')), 'validation_failed', /^ctx\.link: malformed entity ref/);
          await expectRefusal(link(turn('t1'), bad), 'validation_failed', /^ctx\.link: malformed entity ref/);
          await expectRefusal(
            stub.invoke('perm/share', { principal: gus, permission: PERM_USE, entity: bad }),
            'validation_failed',
            /^ctx\.grant: malformed entity ref/,
          );
        }
      });

      it('...while a type that only contains one is linked, walked and granted like any other', async () => {
        const item: EntityRef = { entityType: 'scopeItem', entityId: 'x1' };
        await link(item, box('b9'));
        await expect(probe(fern, s1, PERM_READ, item)).resolves.toMatchObject({ allowed: true });
        await expect(probe(gus, s1, PERM_READ, item)).resolves.toMatchObject({ allowed: false });
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('perm/share', { principal: gus, permission: PERM_USE, entity: item });
        await expect(probe(gus, s1, PERM_USE, item)).resolves.toMatchObject({ allowed: true });
      });

      it('HostAdmin.grantToOrg narrowed onto an entity refuses the same refs; its twin is granted', async () => {
        const node = { tenantId: t1, scopeId: s1 };
        for (const bad of [
          { entityType: 'ai:Turn', entityId: 't1' },
          { entityType: 'aiTurn', entityId: 't 1' },
          { entityType: 'Scope', entityId: s1 },
        ]) {
          await expectRefusal(host.admin.grantToOrg(staff, acme, PERM_USE, node, bad), 'validation_failed');
        }
        // erin reaches acme's grants through membership (rule 4).
        await expect(probe(erin, s1, PERM_USE, turn('t5'))).resolves.toMatchObject({ allowed: false });
        await host.admin.grantToOrg(staff, acme, PERM_USE, node, turn('t5'));
        await expect(probe(erin, s1, PERM_USE, turn('t5'))).resolves.toMatchObject({ allowed: true });
      });

      it('ctx.revoke does NOT refuse on grammar: it writes nothing to read back, and must stay able to remove an old grant', async () => {
        const stub = await host.getScope(alice, t1, s1);
        await expect(
          stub.invoke('perm/unshare', {
            principal: gus,
            permission: PERM_USE,
            entity: { entityType: 'ai Turn', entityId: 't1' },
          }),
        ).resolves.toEqual({ revoked: true });
      });

      /**
       * The positive twin of the pin above: a malformed grant that is ALREADY stored is
       * actually removed by `ctx.revoke`. No write verb can store one any more, so it is
       * planted the way stored data from before this change would arrive: a restore, which
       * replays spine rows verbatim.
       *
       * Before the revoke, a check that reaches the stored grant throws, because the walk
       * refuses to parse `item:t 1`. That was also true before #1856, and it is pinned here
       * to show the stored row is read exactly as it was. After the revoke the same check
       * denies.
       */
      it('ctx.revoke removes a malformed grant restored from before, and the check then denies', async () => {
        const s3 = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t1, scopeId: s3, vertical: 'perm-vertical' });
        await host.admin.activateScope(staff, t1, s3);
        const backup = await host.admin.exportScope(staff, t1, s3);
        const tuples = backup.tables.find((t) => t.name === '_substrat_tuples');
        // Without the table in the export this would plant nothing and pass vacuously.
        expect(tuples).toBeDefined();
        const planted = { subject: `principal:${gus}`, relation: `granted:${PERM_USE}`, object: 'item:t 1' };
        await host.restoreScope(staff, t1, s3, {
          ...backup,
          tables: backup.tables.map((t) =>
            t === tuples
              ? { ...t, rows: [...t.rows, t.columns.map((c) => (planted as Record<string, unknown>)[c] ?? null)] }
              : t,
          ),
        });
        const malformed = { entityType: 'item', entityId: 't 1' };

        await expect(probe(gus, s3, PERM_USE, malformed)).rejects.toThrow();

        const stub = await host.getScope(alice, t1, s3);
        await expect(
          stub.invoke('perm/unshare', { principal: gus, permission: PERM_USE, entity: malformed }),
        ).resolves.toEqual({ revoked: true });
        await expect(probe(gus, s3, PERM_USE, malformed)).resolves.toMatchObject({ allowed: false });
      });
    });

    it('expired grants are dead', async () => {
      await expect(probe(dave, s1, PERM_READ)).resolves.toMatchObject({ allowed: false });
    });

    it('an expiry written with a UTC offset is dead too (#963)', async () => {
      await expect(probe(dora, s1, PERM_READ)).resolves.toMatchObject({ allowed: false });
    });

    // -- event authorization + denial log (K-34, K-35) --------------------
    // The two completions of the permission/audit story: what authorized a mutation
    // (stamped on the event it produced), and what was refused (recorded even though
    // the operation rolled back).

    type AuthzRow = { id: string; type: string; authorization: string | null };
    const lastActed = async (): Promise<AuthzRow> => {
      const stub = await host.getScope(alice, t1, s1);
      const rows = await stub.invoke<AuthzRow[]>('perm/read-outbox');
      const acted = rows.filter((r) => r.type === 'perm.acted');
      return acted[acted.length - 1]!;
    };

    it('stamps a role-authorized emit with the permission and no grant (K-34)', async () => {
      // alice holds perm:use via the tenant-level `admin` role — a role, not a grant.
      const stub = await host.getScope(alice, t1, s1);
      await stub.invoke('perm/authorized-emit', { permission: PERM_USE });
      const row = await lastActed();
      expect(row.authorization).not.toBeNull();
      expect(JSON.parse(row.authorization!)).toEqual([{ permission: PERM_USE }]);
    });

    it('stamps an entity-grant emit with the granting entity ref (K-34)', async () => {
      // carol's allow walks item i1 → box b1 to a grant ON box b1 — the grant ref.
      const stub = await host.getScope(carol, t1, s1);
      await stub.invoke('perm/authorized-emit', {
        permission: PERM_READ,
        entity: { entityType: 'item', entityId: 'i1' },
      });
      const row = await lastActed();
      expect(JSON.parse(row.authorization!)).toEqual([{ permission: PERM_READ, grant: 'box:b1' }]);
    });

    /**
     * #1856: the event envelope records the grant's object in `authorization[].grant`, and
     * held it to its own copy of the old grammar. An emit authorized by a grant on a
     * camelCase entity then failed its own `domainEvent` parse, so the operation failed.
     */
    describe('an emit authorized through a camelCase entity grant (K-34, #1856)', () => {
      const hal: PrincipalId = principalId.parse(ulid());
      const node = { tenantId: t1, scopeId: s1 };

      beforeAll(async () => {
        await host.admin.grant(staff, {
          principalId: hal,
          permission: PERM_READ,
          node,
          entity: { entityType: 'aiTurn', entityId: 'ax1' },
          grantedBy: alice,
        });
        await host.admin.grant(staff, {
          principalId: hal,
          permission: PERM_READ,
          node,
          entity: { entityType: 'chatThread', entityId: 'ct9' },
          grantedBy: alice,
        });
        await (await host.getScope(alice, t1, s1)).invoke('perm/link', {
          child: { entityType: 'aiTurn', entityId: 'ax2' },
          parent: { entityType: 'chatThread', entityId: 'ct9' },
        });
      });

      it('a grant directly on the entity: the event records aiTurn:ax1', async () => {
        const stub = await host.getScope(hal, t1, s1);
        await stub.invoke('perm/authorized-emit', {
          permission: PERM_READ,
          entity: { entityType: 'aiTurn', entityId: 'ax1' },
        });
        const row = await lastActed();
        expect(JSON.parse(row.authorization!)).toEqual([{ permission: PERM_READ, grant: 'aiTurn:ax1' }]);
      });

      it('a grant on a camelCase parent, reached by the walk: the event records chatThread:ct9', async () => {
        const stub = await host.getScope(hal, t1, s1);
        await stub.invoke('perm/authorized-emit', {
          permission: PERM_READ,
          entity: { entityType: 'aiTurn', entityId: 'ax2' },
        });
        const row = await lastActed();
        expect(JSON.parse(row.authorization!)).toEqual([{ permission: PERM_READ, grant: 'chatThread:ct9' }]);
      });

      it('the twin: a role-authorized emit on the same entity records no grant', async () => {
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('perm/authorized-emit', {
          permission: PERM_USE,
          entity: { entityType: 'aiTurn', entityId: 'ax1' },
        });
        const row = await lastActed();
        expect(JSON.parse(row.authorization!)).toEqual([{ permission: PERM_USE }]);
      });
    });

    it('records a refused check as a denial, though the operation rolled back (K-35)', async () => {
      // bob's `tech` role at s1 holds perm:read, never perm:use.
      const stub = await host.getScope(bob, t1, s1);
      await expect(stub.invoke('perm/authorized-emit', { permission: PERM_USE })).rejects.toThrow(
        /permission denied/,
      );
      // The emit never happened (rolled back), but the denial was recorded.
      const acted = await host.getScope(alice, t1, s1);
      const denials = await acted.invoke<
        { actor: string; permission: string; tenant_id: string; scope_id: string; operation: string }[]
      >('perm/read-denials');
      const mine = denials.find(
        (d) => d.permission === PERM_USE && (JSON.parse(d.actor) as string) === bob,
      );
      expect(mine).toBeDefined();
      expect(mine!.operation).toBe('perm/authorized-emit');
      expect(mine!.scope_id).toBe(s1);
    });

    // -- the key is parsed where it enters ctx.check (#1642, #1655 item 3) ----
    //
    // The `PermissionKey` brand is compile-time only, so a cast gets past it. Each
    // malformed case below has a positive twin with a real key, through the same door
    // and as the same principal — otherwise a refusal would pass just as happily if
    // `ctx.check` were broken for everyone.
    describe('a malformed permission key is a programming error, and fails closed (#1642)', () => {
      const NOT_A_KEY = /not a permission key/;
      // Held by alice under its real spelling — so a refusal of this one is about the
      // SPELLING, never about what alice holds.
      const CAST_KEY = 'Perm:Use' as PermissionKey;
      const LONG_41 = permissionKey.parse('perm:long-key-at-the-like-pattern-limit01');
      // Well-formed in every way but length, and cast past the parse that refuses it.
      const LONG_42 = 'perm:long-key-at-the-like-pattern-limit012' as PermissionKey;
      const lena: PrincipalId = principalId.parse(ulid()); // LONG_41 via a tenant-level role
      const lars: PrincipalId = principalId.parse(ulid()); // LONG_41 via a direct scope grant
      const grantee: PrincipalId = principalId.parse(ulid());

      type DenialRow = { actor: string; permission: string };
      const denialsFor = async (permission: string) => {
        const stub = await host.getScope(alice, t1, s1);
        const rows = await stub.invoke<DenialRow[]>('perm/read-denials');
        return rows.filter((d) => d.permission === permission).length;
      };
      const actedCount = async () => {
        const stub = await host.getScope(alice, t1, s1);
        const rows = await stub.invoke<AuthzRow[]>('perm/read-outbox');
        return rows.filter((r) => r.type === 'perm.acted').length;
      };

      beforeAll(async () => {
        await host.admin.defineRole(staff, t1, { key: 'long', permissions: [LONG_41], source: 'vertical' });
        await host.admin.assignRole(staff, { principalId: lena, roleKey: 'long', node: { tenantId: t1, scopeId: null } });
        await host.admin.grant(staff, {
          principalId: lars,
          permission: LONG_41,
          node: { tenantId: t1, scopeId: s1 },
          grantedBy: alice,
        });
      });

      describe('the length bound (#1655): 41 bytes keeps `granted:<key>%` inside the DO’s 50', () => {
        const manifestWith = (key: string) =>
          moduleManifest.safeParse({
            ...permModManifest,
            permissions: [{ key, description: 'a key at the boundary' }],
          });

        it('a manifest declaring a 41-byte key parses', () => {
          expect(LONG_41).toHaveLength(PERMISSION_KEY_MAX_LENGTH);
          expect(manifestWith(LONG_41).success).toBe(true);
        });

        it('a manifest declaring a 42-byte key is refused at parse', () => {
          expect(LONG_42).toHaveLength(PERMISSION_KEY_MAX_LENGTH + 1);
          expect(permissionKey.safeParse(LONG_42).success).toBe(false);
          expect(manifestWith(LONG_42).success).toBe(false);
        });

        // The half no parse can prove: the LIKE pattern at 50 bytes actually runs on
        // this adapter's store. On a Durable Object that is the real 50-byte limit;
        // one byte more and every read below throws `LIKE or GLOB pattern too complex`.
        it('a 41-byte key is granted and checked, through a role and through a direct grant', async () => {
          expect((await probe(lena, s1, LONG_41)).allowed).toBe(true); // role at the tenant
          expect((await probe(lars, s1, LONG_41)).allowed).toBe(true); // tuple in the scope
          expect((await probe(bob, s1, LONG_41)).allowed).toBe(false); // the door is not open to all
        });

        it('a 42-byte key cast past the parse is refused at ctx.check, before any LIKE runs', async () => {
          await expect(probe(lena, s1, LONG_42)).rejects.toThrow(NOT_A_KEY);
        });
      });

      describe('an operation (the principal’s own check)', () => {
        it('uncaught: the operation fails with the key named — not as a denial — and writes nothing', async () => {
          const deniedBefore = await denialsFor(CAST_KEY);
          const actedBefore = await actedCount();
          const stub = await host.getScope(alice, t1, s1);
          const err = await stub
            .invoke('perm/authorized-emit', { permission: CAST_KEY })
            .then(() => null, (e: unknown) => e as Error);
          expect(err).not.toBeNull();
          expect(err!.message).toMatch(NOT_A_KEY);
          expect(err!.message).toContain('"Perm:Use"');
          expect(err!.message).not.toMatch(/permission denied/);
          expect(await denialsFor(CAST_KEY)).toBe(deniedBefore);
          expect(await actedCount()).toBe(actedBefore); // rolled back
        });

        it('...while a real key alice does not hold is still refused AND recorded', async () => {
          const unheld = permissionKey.parse('perm:admin');
          const deniedBefore = await denialsFor(unheld);
          const stub = await host.getScope(alice, t1, s1);
          await expect(stub.invoke('perm/authorized-emit', { permission: unheld })).rejects.toThrow(
            /permission denied/,
          );
          expect(await denialsFor(unheld)).toBe(deniedBefore + 1);
        });

        it('caught and ignored: the caller is handed nothing, and its event claims no authorization', async () => {
          const stub = await host.getScope(alice, t1, s1);
          const out = await stub.invoke<{ allowed: boolean; threw: string | null }>(
            'perm/swallowed-check',
            { permission: CAST_KEY },
          );
          expect(out.allowed).toBe(false);
          expect(out.threw).toMatch(NOT_A_KEY);
          // The emit after the swallowed throw committed — with no K-34 entry, because
          // no check passed. A caller that ignores the throw has skipped a check; it has
          // not acquired one.
          expect((await lastActed()).authorization).toBeNull();
          expect(await denialsFor(CAST_KEY)).toBe(0);
        });

        it('...while the same op with the real key is allowed and stamped', async () => {
          const stub = await host.getScope(alice, t1, s1);
          const out = await stub.invoke<{ allowed: boolean; threw: string | null }>(
            'perm/swallowed-check',
            { permission: PERM_USE },
          );
          expect(out).toEqual({ allowed: true, threw: null });
          expect(JSON.parse((await lastActed()).authorization!)).toEqual([{ permission: PERM_USE }]);
        });
      });

      // A consumer runs as the system actor, whose check is allowed WITHOUT asking the
      // checker. That early return is why the parse sits above it: below it, a cast key
      // was allowed here, and `ctx.grant` wrote it into `_substrat_tuples`.
      describe('the system-actor path (a consumer), which never reaches the checker', () => {
        type CheckLog = {
          log: { event_id: string; permission: string; allowed: number; threw: string | null; grant_threw: string | null; grant_read_kind: string | null }[];
          deliveries: { event_id: string; error: string | null; permission: string }[];
          tuples: { subject: string; relation: string; object: string }[];
        };
        const requestCheck = async (permission: string, swallow: boolean): Promise<CheckLog> => {
          const stub = await host.getScope(alice, t1, s1);
          await stub.invoke('perm/request-check', { permission, swallow, principal: grantee });
          // Consumers drain in the invoke's tail; this read comes after it.
          return stub.invoke<CheckLog>('perm/read-check-log');
        };

        it('uncaught: the delivery dead-letters naming the key, and the consumer’s write is gone', async () => {
          const out = await requestCheck(CAST_KEY, false);
          const mine = out.deliveries.filter((d) => d.permission === CAST_KEY);
          expect(mine).toHaveLength(1);
          expect(mine[0]!.error).toMatch(NOT_A_KEY);
          expect(out.log.filter((r) => r.permission === CAST_KEY)).toEqual([]);
        });

        it('...while a real key is allowed, delivered, and written', async () => {
          const out = await requestCheck(PERM_READ, false);
          const mine = out.deliveries.filter((d) => d.permission === PERM_READ);
          expect(mine).toHaveLength(1);
          expect(mine[0]!.error).toBeNull();
          expect(out.log.filter((r) => r.permission === PERM_READ).map((r) => [r.allowed, r.grant_read_kind]))
            .toEqual([[1, 'all']]);
        });

        it('caught and ignored: no allow, and ctx.grant writes no tuple under the cast key', async () => {
          const out = await requestCheck(CAST_KEY, true);
          const [row] = out.log.filter((r) => r.permission === CAST_KEY);
          expect(row).toBeDefined();
          expect(row!.allowed).toBe(0);
          expect(row!.threw).toMatch(NOT_A_KEY);
          expect(row!.grant_threw).toMatch(NOT_A_KEY);
          expect(out.tuples.filter((t) => t.relation === `granted:${CAST_KEY}`)).toEqual([]);
        });

        it('...while the real key is allowed and its grant is written', async () => {
          const out = await requestCheck(PERM_USE, true);
          const [row] = out.log.filter((r) => r.permission === PERM_USE);
          expect(row).toMatchObject({ allowed: 1, threw: null, grant_threw: null });
          expect(out.tuples).toContainEqual({
            subject: `principal:${grantee}`,
            relation: `granted:${PERM_USE}`,
            object: 'item:check-requested',
          });
        });
      });
    });

    // -- the invocation a refusal belongs to (#1525) --------------------------
    //
    // #1237 put `invocation_id` on the outbox, which groups everything a call
    // EMITTED. A denial emits nothing — that is the point of it — so it stayed
    // reachable only by actor and time: `operation` says what was attempted, never
    // which attempt, and two refusals a second apart are indistinguishable. On its
    // own scope, because these assert on the whole denial log of the scope they read.

    describe('the invocation a denial belongs to (#1525)', () => {
      const s4 = scopeId.parse(ulid());
      // No role, no grant: every enforced check this principal makes is refused.
      const oscar: PrincipalId = principalId.parse(ulid());
      type DenialRow = { permission: string; operation: string; invocation_id: string | null };

      const readDenials = async (): Promise<DenialRow[]> => {
        const stub = await host.getScope(alice, t1, s4);
        return stub.invoke<DenialRow[]>('perm/read-denials');
      };

      beforeAll(async () => {
        await host.provisionScope(staff, { tenantId: t1, scopeId: s4, vertical: 'perm-vertical' });
        await host.admin.activateScope(staff, t1, s4);
      });

      it('stamps a refusal with the invocation the call carried', async () => {
        const call = ulid();
        const stub = await host.getScope(oscar, t1, s4);
        await expect(
          stub.invoke('perm/authorized-emit', { permission: PERM_USE }, { invocationId: call }),
        ).rejects.toThrow(/permission denied/);

        // The VALUE, not merely the column: a denial that recorded null here would
        // satisfy every "the column exists" assertion and join to nothing.
        const rows = await readDenials();
        expect(rows).toHaveLength(1);
        expect(rows[0]!.invocation_id).toBe(call);

        // A SECOND call is a second id. The field is cleared after each invocation
        // (#1237), so a leak would file this refusal under the previous call — which a
        // single-denial assertion cannot see.
        const next = ulid();
        await expect(
          stub.invoke('perm/authorized-read', { permission: PERM_READ }, { invocationId: next }),
        ).rejects.toThrow(/permission denied/);
        const after = await readDenials();
        expect(after).toHaveLength(2);
        expect(after.map((r) => r.invocation_id)).toEqual([call, next]);
      });

      it('records null when the caller carried no invocation, and still records', async () => {
        // A seed, a test, an internal call. Null is the honest answer — and the denial
        // itself must survive, since a refusal that fails to record because no id was
        // carried is a worse outcome than one that records without the join.
        const stub = await host.getScope(oscar, t1, s4);
        await expect(
          stub.invoke('perm/authorized-read', { permission: PERM_ADMIN }),
        ).rejects.toThrow(/permission denied/);

        const rows = await readDenials();
        const mine = rows.filter((r) => r.permission === PERM_ADMIN);
        expect(mine).toHaveLength(1);
        expect(mine[0]!.invocation_id).toBeNull();
      });

      it('carries the invocation out through the denial read surface', async () => {
        // The column is written; this is what makes it reachable. `listDenials` maps
        // through the kernel's shared query builder, so a column added to the store and
        // missed there would leave the join invisible to every one of the four surfaces
        // that read this log.
        const call = ulid();
        const stub = await host.getScope(oscar, t1, s4);
        await expect(
          stub.invoke('perm/authorized-emit', { permission: PERM_ADMIN }, { invocationId: call }),
        ).rejects.toThrow(/permission denied/);

        const read = await host.admin.listDenials(staff, t1, s4, { operation: 'perm/authorized-emit' });
        expect(read.map((r) => r.invocationId)).toContain(call);
      });
    });

    // -- the denial log's READ path (K-35's stated tail, #867) ----------------
    //
    // The write side above proves a refusal survives the rollback it is evidence of.
    // This is what an operator can then ASK of those rows, and the properties worth
    // pinning are the ones K-35 named as the reasons denials are not admin-log entries:
    //
    //  - the volume is attacker-influenceable, so the bucketed view must order by COUNT.
    //    A newest-first ordering would let whoever wrote the last hundred rows push
    //    every other actor off the page — the exact failure bucketing exists to prevent.
    //  - rows drain rather than expire, so the window's floor is reported unfiltered.
    //    Absence before it is "we no longer hold that far back", not "never happened".
    //
    // On its OWN scope: the suites carry state across `it` blocks, and a count assertion
    // sharing a log with every other test's denials would be a coin flip.

    describe('the denial log read path (K-35, #867)', () => {
      const s3 = scopeId.parse(ulid());
      // Some OTHER tenant. K-3's cross-check is that the pair must resolve, so a
      // tenant that owns nothing here is the cheapest way to name a mismatched one.
      const other = tenantId.parse(ulid());
      // Two principals with no role and no grant anywhere: every enforced check they
      // make is refused, which is precisely what makes them readable here.
      const mallory: PrincipalId = principalId.parse(ulid());
      const trudy: PrincipalId = principalId.parse(ulid());
      let firstAt: string;

      const refuse = async (who: PrincipalId, op: string, permission: PermissionKey) => {
        const stub = await host.getScope(who, t1, s3);
        await expect(stub.invoke(op, { permission })).rejects.toThrow(/permission denied/);
      };

      beforeAll(async () => {
        await host.provisionScope(staff, { tenantId: t1, scopeId: s3, vertical: 'perm-vertical' });
        await host.admin.activateScope(staff, t1, s3);
        firstAt = new Date().toISOString();
        // mallory: 3 × perm:use across TWO operations, then 1 × perm:read.
        await refuse(mallory, 'perm/authorized-emit', PERM_USE);
        await refuse(mallory, 'perm/authorized-emit', PERM_USE);
        await refuse(mallory, 'perm/authorized-read', PERM_USE);
        await refuse(mallory, 'perm/authorized-read', PERM_READ);
        // trudy: 1 × perm:admin. The quietest actor, and so the one a count-ordered
        // page must still carry.
        await refuse(trudy, 'perm/authorized-read', PERM_ADMIN);
      });

      it('reads back the refusals, newest first, fully attributed', async () => {
        const rows = await host.admin.listDenials(staff, t1, s3);
        expect(rows).toHaveLength(5);
        // ULIDs are monotonic, so id order IS creation order: newest first.
        expect(rows.map((r) => r.id)).toEqual([...rows.map((r) => r.id)].sort().reverse());
        const newest = rows[0]!;
        expect(newest.actor).toBe(trudy);
        expect(newest.permission).toBe(PERM_ADMIN);
        expect(newest.operation).toBe('perm/authorized-read');
        expect(newest.tenantId).toBe(t1);
        expect(newest.scopeId).toBe(s3);
        expect(newest.at >= firstAt).toBe(true);
        // Nothing has been shipped to a Tier-2 sink, so nothing is drained.
        expect(newest.drainedAt).toBeNull();
      });

      it('narrows by actor, taking the LOGICAL id rather than its stored encoding', async () => {
        // The writer persists JSON.stringify(actor), so a principal is stored WITH its
        // quotes. A caller holds the bare ULID and should not have to know that.
        const rows = await host.admin.listDenials(staff, t1, s3, { actor: mallory });
        expect(rows).toHaveLength(4);
        expect(rows.every((r) => r.actor === mallory)).toBe(true);
      });

      it('narrows by permission and by operation', async () => {
        expect(await host.admin.listDenials(staff, t1, s3, { permission: PERM_USE })).toHaveLength(3);
        expect(
          await host.admin.listDenials(staff, t1, s3, { operation: 'perm/authorized-emit' }),
        ).toHaveLength(2);
        // A key nobody was refused is empty, not an error.
        expect(await host.admin.listDenials(staff, t1, s3, { permission: 'no:such' })).toEqual([]);
      });

      it('bounds the window: `since` includes, `until` excludes', async () => {
        const all = await host.admin.listDenials(staff, t1, s3);
        const oldest = all[all.length - 1]!;
        expect(await host.admin.listDenials(staff, t1, s3, { since: oldest.at })).not.toHaveLength(0);
        // Exclusive upper bound: bounded at the oldest row's own instant, that row is
        // out — which is what lets adjacent windows tile without double-counting.
        expect(await host.admin.listDenials(staff, t1, s3, { until: oldest.at })).toEqual([]);
      });

      it('caps the page at `limit`', async () => {
        expect(await host.admin.listDenials(staff, t1, s3, { limit: 2 })).toHaveLength(2);
      });

      it('buckets per (actor, permission) with first occurrence and count (K-35)', async () => {
        const summary = await host.admin.summarizeDenials(staff, t1, s3);
        if (summary.groupBy !== 'actor-permission') throw new Error('unreachable');
        const use = summary.buckets.find(
          (b) => b.actor === mallory && b.permission === PERM_USE,
        )!;
        expect(use.count).toBe(3);
        // Refused the same key on two different operations — the discriminator that
        // separates a broken screen from someone walking the surface.
        expect(use.operations).toBe(2);
        expect(use.firstAt <= use.lastAt).toBe(true);
        expect(summary.total).toBe(5);
        expect(summary.actors).toBe(2);
      });

      it('orders buckets by COUNT, so a flood cannot hide the quiet actor', async () => {
        const summary = await host.admin.summarizeDenials(staff, t1, s3);
        if (summary.groupBy !== 'actor-permission') throw new Error('unreachable');
        const counts = summary.buckets.map((b) => b.count);
        expect(counts).toEqual([...counts].sort((a, b) => b - a));
        // trudy wrote one row and mallory four; a recency- or volume-blind page could
        // drop trudy. The count-ordered one carries every distinct pair.
        expect(summary.buckets.some((b) => b.actor === trudy)).toBe(true);
      });

      it('says which grouping it answered with, so a caller cannot mistake one for the other', async () => {
        // The route lives inside each vertical's deploy, so across a version skew a
        // caller asking for one grouping can be answered with the default — the echo
        // is what lets it notice.
        expect((await host.admin.summarizeDenials(staff, t1, s3)).groupBy).toBe('actor-permission');
        expect(
          (await host.admin.summarizeDenials(staff, t1, s3, { groupBy: 'actor-permission' })).groupBy,
        ).toBe('actor-permission');
      });

      it('buckets per OPERATION on request — a different question, not a refinement (#1456)', async () => {
        const summary = await host.admin.summarizeDenials(staff, t1, s3, { groupBy: 'operation' });
        expect(summary.groupBy).toBe('operation');
        if (summary.groupBy !== 'operation') throw new Error('unreachable');
        // perm/authorized-read was refused three times across TWO actors and THREE keys —
        // one bucket here, three under the (actor, permission) grouping.
        expect(summary.buckets.map((b) => [b.operation, b.count])).toEqual([
          ['perm/authorized-read', 3],
          ['perm/authorized-emit', 2],
        ]);
        const read = summary.buckets[0]!;
        expect(read.firstAt <= read.lastAt).toBe(true);
        // The facts beside the buckets are the same ones, so the buckets sum to `total`.
        expect(summary.buckets.reduce((n, b) => n + b.count, 0)).toBe(summary.total);
        expect(summary.total).toBe(5);
        expect(summary.actors).toBe(2);
        expect(summary.windowOldestAt).not.toBeNull();
      });

      it('narrows the per-operation buckets with the same filter', async () => {
        const summary = await host.admin.summarizeDenials(staff, t1, s3, {
          groupBy: 'operation',
          actor: trudy,
        });
        if (summary.groupBy !== 'operation') throw new Error('unreachable');
        expect(summary.buckets).toHaveLength(1);
        expect(summary.buckets[0]).toMatchObject({ operation: 'perm/authorized-read', count: 1 });
        expect(summary.total).toBe(1);
      });

      it('reports the window unfiltered — a bound narrows `total`, never the window', async () => {
        const all = await host.admin.summarizeDenials(staff, t1, s3);
        const narrowed = await host.admin.summarizeDenials(staff, t1, s3, { permission: PERM_USE });
        expect(narrowed.total).toBe(3);
        // The window is a fact about the LOG, not about the query: it is what stops an
        // empty filtered result being read as "this never happened" when the truth is
        // that the rows drained. Same floor and ceiling under either filter.
        expect(narrowed.windowOldestAt).toBe(all.windowOldestAt);
        expect(narrowed.windowNewestAt).toBe(all.windowNewestAt);
        expect(all.windowOldestAt).not.toBeNull();
        expect(all.drained).toBe(0);
      });

      it('a bare ctx.check a module branches on is NOT a denial (K-35)', async () => {
        const before = await host.admin.summarizeDenials(staff, t1, s3);
        const stub = await host.getScope(mallory, t1, s3);
        // `perm/probe` returns the decision rather than asserting it — list filtering,
        // not a refusal. Nothing enforced anything, so the log must stay silent.
        const d = await stub.invoke<{ allowed: boolean }>('perm/probe', { permission: PERM_USE });
        expect(d.allowed).toBe(false);
        expect((await host.admin.summarizeDenials(staff, t1, s3)).total).toBe(before.total);
      });

      it('fails closed on a mismatched (tenantId, scopeId) pair (K-3)', async () => {
        await expect(host.admin.listDenials(staff, other, s3)).rejects.toThrow();
        await expect(host.admin.summarizeDenials(staff, other, s3)).rejects.toThrow();
      });
    });

    it('org membership reaches org grants (rule 4), membership tuple in the proof', async () => {
      const d = await probe(erin, s1, PERM_READ);
      expect(d.allowed).toBe(true);
      expect(JSON.stringify(d.proof)).toContain(`org:${acme}`);
    });

    // -- revocation tombstones (K-21) ----------------------------------------
    // Its own org/principal rather than reusing acme/erin: the suites carry state
    // across `it` blocks, and revoking a fixture others assert on would couple them.

    it('revoking a membership stops it granting, but keeps it readable as evidence', async () => {
      const frank: PrincipalId = principalId.parse(ulid());
      await host.admin.createOrg(staff, { id: beta, tenantId: t1, slug: 'beta', name: 'Beta' });
      await host.admin.grantToOrg(staff, beta, PERM_READ, { tenantId: t1, scopeId: s1 });
      await host.admin.addMember(staff, t1, frank, beta);
      await expect(probe(frank, s1, PERM_READ)).resolves.toMatchObject({ allowed: true });

      await host.admin.removeMember(staff, t1, frank, beta);

      // The walk skips it — access is gone.
      await expect(probe(frank, s1, PERM_READ)).resolves.toMatchObject({ allowed: false });

      // And the row is still here. This is the entire reason K-21 chose a
      // tombstone over a DELETE: a tuple that once granted access is the evidence
      // of why an access was allowed (K-4), which a deleted row cannot provide.
      expect(await host.admin.listMembers(staff, t1, beta)).toEqual([]);
      const withRevoked = await host.admin.listMembers(staff, t1, beta, { includeRevoked: true });
      expect(withRevoked).toHaveLength(1);
      expect(withRevoked[0]!.principal).toBe(frank);
      expect(typeof withRevoked[0]!.revokedAt).toBe('string');
    });

    it('unassigning a role stops it granting (K-21), is idempotent, and re-assign restores it', async () => {
      const ivan: PrincipalId = principalId.parse(ulid());
      await host.admin.assignRole(staff, { principalId: ivan, roleKey: 'tech', node: { tenantId: t1, scopeId: null } });
      await expect(probe(ivan, s1, PERM_READ)).resolves.toMatchObject({ allowed: true });

      // The inverse of assignRole — the walk skips the tombstoned tuple, access gone.
      await host.admin.unassignRole(staff, { principalId: ivan, roleKey: 'tech', node: { tenantId: t1, scopeId: null } });
      await expect(probe(ivan, s1, PERM_READ)).resolves.toMatchObject({ allowed: false });

      // Idempotent: unassigning a role that isn't assigned is a silent no-op.
      await host.admin.unassignRole(staff, { principalId: ivan, roleKey: 'tech', node: { tenantId: t1, scopeId: null } });
      await host.admin.unassignRole(staff, { principalId: principalId.parse(ulid()), roleKey: 'tech', node: { tenantId: t1, scopeId: null } });

      // Re-assigning the same (principal, role, node) reactivates it — the tombstone clears.
      await host.admin.assignRole(staff, { principalId: ivan, roleKey: 'tech', node: { tenantId: t1, scopeId: null } });
      await expect(probe(ivan, s1, PERM_READ)).resolves.toMatchObject({ allowed: true });
    });

    it('enumerates live members of an org', async () => {
      const gina: PrincipalId = principalId.parse(ulid());
      const hank: PrincipalId = principalId.parse(ulid());
      await host.admin.createOrg(staff, { id: gamma, tenantId: t1, slug: 'gamma', name: 'Gamma' });
      await host.admin.addMember(staff, t1, gina, gamma);
      await host.admin.addMember(staff, t1, hank, gamma);
      await host.admin.removeMember(staff, t1, hank, gamma);

      const live = await host.admin.listMembers(staff, t1, gamma);
      expect(live.map((m) => m.principal)).toEqual([gina]);
      expect(live[0]!.revokedAt).toBeNull();
      expect(await host.admin.listMembers(staff, t1, gamma, { includeRevoked: true })).toHaveLength(2);
    });

    it('re-adding a revoked member clears the tombstone', async () => {
      const iris: PrincipalId = principalId.parse(ulid());
      await host.admin.createOrg(staff, { id: delta, tenantId: t1, slug: 'delta', name: 'Delta' });
      await host.admin.grantToOrg(staff, delta, PERM_READ, { tenantId: t1, scopeId: s1 });
      await host.admin.addMember(staff, t1, iris, delta);
      await host.admin.removeMember(staff, t1, iris, delta);
      await expect(probe(iris, s1, PERM_READ)).resolves.toMatchObject({ allowed: false });

      await host.admin.addMember(staff, t1, iris, delta);
      await expect(probe(iris, s1, PERM_READ)).resolves.toMatchObject({ allowed: true });
      const rows = await host.admin.listMembers(staff, t1, delta, { includeRevoked: true });
      expect(rows.find((m) => m.principal === iris)?.revokedAt).toBeNull();
    });

    it('revoking is idempotent — no timestamp drift, no second audit row', async () => {
      const jack: PrincipalId = principalId.parse(ulid());
      await host.admin.createOrg(staff, { id: epsilon, tenantId: t1, slug: 'epsilon', name: 'Eps' });
      await host.admin.addMember(staff, t1, jack, epsilon);
      await host.admin.removeMember(staff, t1, jack, epsilon);
      const first = (await host.admin.listMembers(staff, t1, epsilon, { includeRevoked: true }))[0]!
        .revokedAt;

      await host.admin.removeMember(staff, t1, jack, epsilon);
      await host.admin.removeMember(staff, t1, jack, gamma); // real org, never a member

      const after = (await host.admin.listMembers(staff, t1, epsilon, { includeRevoked: true }))[0]!
        .revokedAt;
      expect(after).toBe(first);
      const removals = (await host.admin.auditLog(staff, { tenantId: t1 })).filter(
        (r) => r.action === 'removeMember',
      );
      expect(removals.filter((r) => JSON.stringify(r.before).includes(jack))).toHaveLength(1);
    });

    // -- organizations are a real record (K-22) ------------------------------

    it('refuses membership and grants for an org that does not exist', async () => {
      const ghost: OrgId = orgId.parse(ulid());
      const kim: PrincipalId = principalId.parse(ulid());
      // This is what the record buys. Before it, every one of these silently
      // succeeded and produced a tuple pointing at a phantom — granting nothing,
      // appearing in no listing, and reading in the permission diff as if access
      // had been conferred.
      await expectRefusal(host.admin.addMember(staff, t1, kim, ghost), 'not_found', /unknown org/);
      await expectRefusal(
        host.admin.grantToOrg(staff, ghost, PERM_READ, { tenantId: t1, scopeId: s1 }),
        'not_found',
        /unknown org/,
      );
      await expectRefusal(host.admin.listMembers(staff, t1, ghost), 'not_found', /unknown org/);
    });

    it("scopes orgs by tenant — another tenant's org reads as absent", async () => {
      // The other tenant's org must not be reachable from t1, or the record would
      // not be the boundary it exists to make explicit.
      const other = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: other, slug: `o-${other.toLowerCase()}`, name: 'O' });
      const foreign: OrgId = orgId.parse(ulid());
      await host.admin.createOrg(staff, { id: foreign, tenantId: other, slug: 'foreign', name: 'F' });
      expect(await host.admin.getOrg(staff, other, foreign)).toMatchObject({ slug: 'foreign' });
      expect(await host.admin.getOrg(staff, t1, foreign)).toBeUndefined();
      const stranger: PrincipalId = principalId.parse(ulid());
      await expect(host.admin.addMember(staff, t1, stranger, foreign)).rejects.toThrow(
        /unknown org/,
      );
    });

    it('creates orgs idempotently and enumerates them per tenant', async () => {
      const dup: OrgId = orgId.parse(ulid());
      await host.admin.createOrg(staff, { id: dup, tenantId: t1, slug: 'dup', name: 'Dup' });
      await host.admin.createOrg(staff, { id: dup, tenantId: t1, slug: 'dup', name: 'Dup' });
      const orgs = await host.admin.listOrgs(staff, t1);
      expect(orgs.filter((o) => o.id === dup)).toHaveLength(1);
      expect(orgs.every((o) => o.tenantId === t1)).toBe(true);
    });

    it('rejects a slug already taken by a different org in the tenant', async () => {
      const first: OrgId = orgId.parse(ulid());
      const second: OrgId = orgId.parse(ulid());
      await host.admin.createOrg(staff, { id: first, tenantId: t1, slug: 'taken', name: 'One' });
      // Fails closed rather than swallowing it: a silent no-op here would report
      // success while not creating the org the caller asked for.
      await expectRefusal(
        host.admin.createOrg(staff, { id: second, tenantId: t1, slug: 'taken', name: 'Two' }),
        'conflict',
        /already taken/,
      );
      expect(await host.admin.getOrg(staff, t1, second)).toBeUndefined();
    });

    // -- identity: pools, topology, and per-tenant keying (§4.3, K-22/K-23) --
    // The first contract coverage identity has had on either adapter, which is part
    // of why the key drifted from what §4.3 requires without anyone noticing.

    it('refuses to link through a provider that has not registered a pool', async () => {
      // Deny-by-default. An unregistered pool has not said whether the same
      // externalId in two tenants is one human or two, and the kernel will not guess.
      await expect(
        host.admin.linkIdentity(staff, {
          provider: 'oidc:unregistered',
          externalId: 'x',
          principal: principalId.parse(ulid()),
          tenantId: t1,
        }),
      ).rejects.toThrow(/not registered/);
    });

    it('keys identities per tenant — the same externalId in two pools is two people', async () => {
      // §4.3: with one auth pool per white-label tenant, an external subject id is
      // unique only WITHIN its pool. Two pools both issuing '123' is normal and they
      // are different people. Two pools means two PROVIDER strings — a provider names
      // exactly one pool, which is what makes the tenant-bound rule enforceable.
      const other = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: other, slug: `p-${other.toLowerCase()}`, name: 'P' });
      await host.admin.registerIdentityPool(staff, {
        provider: 'oidc:shop-a',
        topology: 'tenant-bound',
        tenantId: t1,
      });
      await host.admin.registerIdentityPool(staff, {
        provider: 'oidc:shop-b',
        topology: 'tenant-bound',
        tenantId: other,
      });
      const here: PrincipalId = principalId.parse(ulid());
      const there: PrincipalId = principalId.parse(ulid());

      await host.admin.linkIdentity(staff, {
        provider: 'oidc:shop-a',
        externalId: '123',
        principal: here,
        tenantId: t1,
      });
      await host.admin.linkIdentity(staff, {
        provider: 'oidc:shop-b',
        externalId: '123', // same string, different pool, different person
        principal: there,
        tenantId: other,
      });

      expect((await host.admin.resolveIdentity(t1, 'oidc:shop-a', '123'))?.principal).toBe(here);
      expect((await host.admin.resolveIdentity(other, 'oidc:shop-b', '123'))?.principal).toBe(there);
      // Neither pool's subject is visible through the other.
      expect(await host.admin.resolveIdentity(t1, 'oidc:shop-b', '123')).toBeUndefined();
    });

    it('holds a tenant-bound pool to its own tenant', async () => {
      const other = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: other, slug: `b-${other.toLowerCase()}`, name: 'B' });
      await host.admin.registerIdentityPool(staff, {
        provider: 'oidc:bound',
        topology: 'tenant-bound',
        tenantId: t1,
      });
      await expect(
        host.admin.linkIdentity(staff, {
          provider: 'oidc:bound',
          externalId: 'y',
          principal: principalId.parse(ulid()),
          tenantId: other,
        }),
      ).rejects.toThrow(/bound to tenant/);
    });

    it('lets one central-pool login belong to several tenants (the cross-tenant case)', async () => {
      // The mirror of the bleed: §4.3's central pool is where "someone administering
      // five tenants wants ONE login" — and RallyPoint's player at several clubs is
      // the same shape, since clubs are tenants there. One login, one principal per
      // tenant: shared identity, separate authority.
      const consultant: PrincipalId = principalId.parse(ulid());
      const second: PrincipalId = principalId.parse(ulid());
      const tB = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: tB, slug: `c-${tB.toLowerCase()}`, name: 'C' });
      await host.admin.registerIdentityPool(staff, {
        provider: 'oidc:central',
        topology: 'central',
        tenantId: null,
      });

      await host.admin.linkIdentity(staff, {
        provider: 'oidc:central',
        externalId: 'consultant-1',
        principal: consultant,
        tenantId: t1,
      });
      await host.admin.linkIdentity(staff, {
        provider: 'oidc:central',
        externalId: 'consultant-1', // one login...
        principal: second, // ...one principal per tenant
        tenantId: tB,
      });

      expect((await host.admin.resolveIdentity(t1, 'oidc:central', 'consultant-1'))?.principal).toBe(
        consultant,
      );
      expect((await host.admin.resolveIdentity(tB, 'oidc:central', 'consultant-1'))?.principal).toBe(
        second,
      );
      // The cross-tenant question, answerable ONLY because the pool is central.
      expect(await host.admin.listIdentityTenants(staff, 'oidc:central', 'consultant-1')).toEqual(
        [t1, tB].sort(),
      );
    });

    it('refuses to enumerate tenants for a tenant-bound pool', async () => {
      await host.admin.registerIdentityPool(staff, {
        provider: 'oidc:enum-bound',
        topology: 'tenant-bound',
        tenantId: t1,
      });
      // Not a leak — the caller already knows this pool's tenant. It throws because
      // ASKING is a category error: on a tenant-bound pool the same externalId in
      // another tenant is a different person, so a tenant list has no meaning.
      await expect(host.admin.listIdentityTenants(staff, 'oidc:enum-bound', 'z')).rejects.toThrow(
        /tenant-bound/,
      );
    });

    it('answers a login’s memberships in one read: tenant, principal and linked scope', async () => {
      // What a team switcher composes out of listIdentityTenants + getTenant +
      // resolveIdentity per tenant — asserted AGAINST that composition, so the two
      // can never drift into disagreeing about who somebody is.
      const here: PrincipalId = principalId.parse(ulid());
      const there: PrincipalId = principalId.parse(ulid());
      const asker = platformActorId.parse(ulid());
      const tM = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: tM, slug: `m-${tM.toLowerCase()}`, name: 'Members' });
      await host.admin.registerIdentityPool(staff, {
        provider: 'oidc:members',
        topology: 'central',
        tenantId: null,
      });
      await host.admin.linkIdentity(staff, {
        provider: 'oidc:members',
        externalId: 'm-1',
        principal: here,
        tenantId: t1,
        scopeId: s1,
      });
      // No scope named on this one: `scope` must read null, never a guess.
      await host.admin.linkIdentity(staff, {
        provider: 'oidc:members',
        externalId: 'm-1',
        principal: there,
        tenantId: tM,
      });
      // A non-active tenant is RETURNED, status and all — dropping it is the caller's
      // policy, and a read that filtered would make "suspended" look like "not a member".
      await host.admin.setTenantStatus(staff, tM, 'suspended');

      const got = await host.admin.listIdentityMemberships(asker, 'oidc:members', 'm-1');

      const tenants = await host.admin.listIdentityTenants(staff, 'oidc:members', 'm-1');
      expect(got.map((m) => m.tenant.id)).toEqual(tenants);
      for (const m of got) {
        expect(m.tenant).toEqual(await host.admin.getTenant(staff, m.tenant.id));
        expect(m.principal).toBe(
          (await host.admin.resolveIdentity(m.tenant.id, 'oidc:members', 'm-1'))?.principal,
        );
      }
      const byTenant = new Map(got.map((m) => [m.tenant.id, m]));
      expect(byTenant.get(t1)?.scope).toEqual({ id: s1, vertical: 'perm-vertical', status: 'active' });
      expect(byTenant.get(tM)?.scope).toBeNull();
      expect(byTenant.get(tM)?.tenant.status).toBe('suspended');

      // ONE access row for the whole answer, counting what it returned (K-24).
      const rows = await host.admin.accessLog(staff, { actor: asker });
      expect(rows.map((r) => [r.method, r.resultCount])).toEqual([['listIdentityMemberships', 2]]);

      // Somebody with no links is an empty list, not an error.
      expect(await host.admin.listIdentityMemberships(staff, 'oidc:members', 'nobody')).toEqual([]);
    });

    it('refuses memberships for a tenant-bound or unregistered pool, as listIdentityTenants does', async () => {
      await host.admin.registerIdentityPool(staff, {
        provider: 'oidc:members-bound',
        topology: 'tenant-bound',
        tenantId: t1,
      });
      await expectRefusal(
        host.admin.listIdentityMemberships(staff, 'oidc:members-bound', 'z'),
        'forbidden',
        /tenant-bound/,
      );
      await expectRefusal(
        host.admin.listIdentityMemberships(staff, 'oidc:members-unregistered', 'z'),
        'not_found',
        /not registered/,
      );
    });

    it('is idempotent on an identical pool registration, and refuses a conflicting one', async () => {
      await host.admin.registerIdentityPool(staff, {
        provider: 'oidc:stable',
        topology: 'central',
        tenantId: null,
      });
      await host.admin.registerIdentityPool(staff, {
        provider: 'oidc:stable',
        topology: 'central',
        tenantId: null,
      });
      // Flipping a live pool's topology silently reinterprets every row it owns —
      // the same externalId across tenants would change from one human to two.
      await expect(
        host.admin.registerIdentityPool(staff, {
          provider: 'oidc:stable',
          topology: 'tenant-bound',
          tenantId: t1,
        }),
      ).rejects.toThrow(/already registered/);
    });

    it('resolves only within the tenant asked for', async () => {
      const someone: PrincipalId = principalId.parse(ulid());
      const elsewhere = tenantId.parse(ulid());
      await host.admin.createTenant(staff, {
        id: elsewhere,
        slug: `e-${elsewhere.toLowerCase()}`,
        name: 'E',
      });
      await host.admin.registerIdentityPool(staff, {
        provider: 'oidc:scoped',
        topology: 'tenant-bound',
        tenantId: t1,
      });
      await host.admin.linkIdentity(staff, {
        provider: 'oidc:scoped',
        externalId: 'only-here',
        principal: someone,
        tenantId: t1,
      });
      expect(await host.admin.resolveIdentity(elsewhere, 'oidc:scoped', 'only-here')).toBeUndefined();
    });

    it('refuses to rebind a key to a different principal, loudly', async () => {
      const first: PrincipalId = principalId.parse(ulid());
      const impostor: PrincipalId = principalId.parse(ulid());
      await host.admin.registerIdentityPool(staff, {
        provider: 'oidc:collide',
        topology: 'tenant-bound',
        tenantId: t1,
      });
      const link = (principal: PrincipalId) =>
        host.admin.linkIdentity(staff, {
          provider: 'oidc:collide',
          externalId: 'collide',
          principal,
          tenantId: t1,
        });
      await link(first);
      await link(first); // re-linking the same person stays idempotent
      // ...but a genuine collision must not be swallowed. The old INSERT OR IGNORE
      // silently dropped it and left the second person resolving as the first,
      // without even an audit row to show it happened.
      await expectRefusal(link(impostor), 'conflict', /already bound/);
      expect((await host.admin.resolveIdentity(t1, 'oidc:collide', 'collide'))?.principal).toBe(
        first,
      );
    });

    // -- staff access log (K-24) ---------------------------------------------

    it('records who READ the directory, with what came back', async () => {
      const reader = platformActorId.parse(ulid());
      await host.admin.listTenants(reader);
      const rows = await host.admin.accessLog(staff, { actor: reader });
      const listed = rows.find((r) => r.method === 'listTenants');
      expect(listed?.actor).toBe(reader);
      // result_count is what separates navigation from an incident: "called
      // listTenants" against "enumerated every tenant on the platform".
      expect(listed?.resultCount).toBeGreaterThan(0);
      expect(listed?.drainedAt).toBeNull();
    });

    it('records a question to the console’s assistant, with no tenant and never its words', async () => {
      const asker = platformActorId.parse(ulid());
      const asked = { method: 'assistantAsk', tenantId: null, scopeId: null, resultCount: 0 } as const;
      const params = { askId: ulid(), chars: 27, turns: 1 };
      await host.admin.recordDelegatedRead(asker, { ...asked, params });
      await expect(
        host.admin.recordDelegatedRead(asker, { ...asked, params: { ...params, question: 'Which tenants failed today?' } as never }),
      ).rejects.toThrow();
      const rows = await host.admin.accessLog(staff, { actor: asker });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actor: asker, ...asked });
      expect(JSON.parse(rows[0]!.params!)).toEqual(params);
    });

    it('records a DELEGATED read as the row the co-located branch would leave (#1357)', async () => {
      // A control plane that asked a vertical for a scope's data reports the read here,
      // and the row must be indistinguishable from one the co-located branch wrote:
      // same actor, method, target and params, with the id and the instant stamped by
      // THIS adapter — a caller cannot backdate or collide a row, because it never
      // supplies either. Held on both adapters because only one of them serves
      // production, and it is the one an API test never reaches.
      const reporter = platformActorId.parse(ulid());
      const input = { table: '_substrat_outbox', limit: 5, offset: 0 };
      const before = Date.now();
      await host.admin.recordDelegatedRead(reporter, {
        method: 'readScopeTable',
        tenantId: t1,
        scopeId: s1,
        params: delegatedReadParams.readScopeTable(input),
        resultCount: 3,
      });
      const rows = await host.admin.accessLog(staff, { actor: reporter });
      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      expect(row).toMatchObject({
        actor: reporter,
        method: 'readScopeTable',
        tenantId: t1,
        scopeId: s1,
        resultCount: 3,
        drainedAt: null,
      });
      expect(row.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
      const at = Date.parse(row.at);
      expect(at).toBeGreaterThanOrEqual(before - 1_000);
      expect(at).toBeLessThanOrEqual(Date.now() + 1_000);

      // The same request served co-located leaves the same params: the projection in
      // contracts is what this adapter's own read logs, not merely what it accepts.
      await host.admin.readScopeTable(reporter, t1, s1, input);
      const both = await host.admin.accessLog(staff, { actor: reporter, method: 'readScopeTable' });
      expect(both).toHaveLength(2);
      expect(both[0]!.params).toBe(both[1]!.params);

      // The method set is closed: the seam cannot be used to write an arbitrary row.
      await expect(
        host.admin.recordDelegatedRead(reporter, {
          method: 'listTenants' as never,
          tenantId: t1,
          scopeId: s1,
          params: null,
          resultCount: 0,
        }),
      ).rejects.toThrow();
      expect((await host.admin.accessLog(staff, { actor: reporter })).length).toBe(2);

      // #1334: a lake read spans a tenant's scopes, so its arm takes a null scope…
      await host.admin.recordDelegatedRead(reporter, {
        method: 'lakeEvents',
        tenantId: t1,
        scopeId: null,
        params: { type: 'todo.item-created' },
        resultCount: 7,
      });
      const [lake] = await host.admin.accessLog(staff, { actor: reporter, method: 'lakeEvents' });
      expect(lake).toMatchObject({ method: 'lakeEvents', tenantId: t1, scopeId: null, resultCount: 7 });
      // …and only that arm does: a scope read still cannot be recorded without its scope.
      await expect(
        host.admin.recordDelegatedRead(reporter, {
          method: 'readScopeTable',
          tenantId: t1,
          scopeId: null as never,
          params: null,
          resultCount: 0,
        }),
      ).rejects.toThrow();
      expect((await host.admin.accessLog(staff, { actor: reporter })).length).toBe(3);
    });

    it('records an owner hand-over phase as a `transferOwner` admin row, stamped here (#1665)', async () => {
      // The control plane writes these around a hand-over it ran against a vertical: intent
      // first, then the outcome. Held on both adapters because the one serving production is
      // the one an API test never reaches.
      // As `staff`: the K-20 case below holds every row of this tenant's log to that actor.
      const operator = staff;
      const from = principalId.parse(ulid());
      const to = principalId.parse(ulid());
      const operationId = ulid();
      const base = { tenantId: t1, scopeId: s1, operationId, from, to };
      const before = Date.now();
      await host.admin.recordOwnerTransfer(operator, { ...base, phase: 'intent' });
      await host.admin.recordOwnerTransfer(operator, { ...base, phase: 'applied', outcome: 'transferred', fromRevoked: true });
      const rows = (await host.admin.auditLog(staff, { tenantId: t1 })).filter(
        (r) => r.action === 'transferOwner' && (r.after as { operationId?: string })?.operationId === operationId,
      );
      expect(rows.map((r) => ({ actor: r.actor, scopeId: r.scopeId, before: r.before, after: r.after }))).toEqual([
        { actor: staff, scopeId: s1, before: null, after: { phase: 'intent', operationId, from, to } },
        { actor: staff, scopeId: s1, before: null, after: { phase: 'applied', outcome: 'transferred', fromRevoked: true, operationId, from, to } },
      ]);
      for (const row of rows) {
        expect(row.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
        expect(Date.parse(row.at)).toBeGreaterThanOrEqual(before - 1_000);
      }
      // The entry is parsed: an unknown phase, or a field the schema does not know, writes nothing.
      await expect(host.admin.recordOwnerTransfer(operator, { ...base, phase: 'moved' } as never)).rejects.toThrow();
      await expect(
        host.admin.recordOwnerTransfer(operator, { ...base, phase: 'intent', actor: staff } as never),
      ).rejects.toThrow();
      expect((await host.admin.auditLog(staff, { tenantId: t1 })).filter((r) => r.action === 'transferOwner')).toHaveLength(2);
      // #2064: the platform sweep closes an intent with no outcome as `unknown`, saying why. Its
      // reason is required, as a refusal's is.
      await expect(host.admin.recordOwnerTransfer(operator, { ...base, phase: 'unknown' } as never)).rejects.toThrow();
      await host.admin.recordOwnerTransfer(operator, { ...base, phase: 'unknown', error: 'no outcome was recorded' });
      const settled = (await host.admin.auditLog(staff, { tenantId: t1, action: 'transferOwner' })).at(-1);
      expect(settled?.after).toEqual({ phase: 'unknown', error: 'no outcome was recorded', operationId, from, to });
    });

    it('settles an intent with no outcome ONCE, with its ops-failure row in the same unit (#2064)', async () => {
      // Held on both adapters: the settle's check-then-write is one transaction on each, which is
      // the whole reason two racing sweeps cannot both write `unknown`.
      const from = principalId.parse(ulid());
      const to = principalId.parse(ulid());
      const opsOf = async (operationId: string) =>
        (await host.admin.auditLog(staff, { tenantId: t1, action: 'transferOwner' }))
          .filter((r) => (r.after as { operationId?: string }).operationId === operationId)
          .map((r) => (r.after as { phase: string }).phase);
      const intentOf = async (operationId: string) => {
        await host.admin.recordOwnerTransfer(staff, { tenantId: t1, scopeId: s1, operationId, from, to, phase: 'intent' });
        return (await host.admin.auditLog(staff, { tenantId: t1, action: 'transferOwner', order: 'desc', limit: 1 }))[0]!.id;
      };

      // Two settles racing on one orphan: exactly one writes, and one ops-failure row is left.
      const orphan = ulid();
      const intentId = await intentOf(orphan);
      const raced = await Promise.all([
        host.admin.settleUnrecordedOutcome(staff, { intentId, error: 'no outcome was recorded' }),
        host.admin.settleUnrecordedOutcome(staff, { intentId, error: 'no outcome was recorded' }),
      ]);
      expect(raced.sort()).toEqual([false, true]);
      expect(await opsOf(orphan)).toEqual(['intent', 'unknown']);
      const settled = (await host.admin.auditLog(staff, { tenantId: t1, action: 'transferOwner', order: 'desc', limit: 1 }))[0]!;
      expect(settled.after).toEqual({ phase: 'unknown', error: 'no outcome was recorded', operationId: orphan, from, to });
      const failures = (await host.admin.listOpsFailures(staff, { tenantId: t1, operation: 'audit.transferOwner' }))
        .filter((f) => f.message.includes(orphan));
      expect(failures.map((f) => [f.stage, f.scopeId])).toEqual([['outcome-unknown', s1]]);

      // A real outcome that lands later is still recorded, as the later row, and supersedes it.
      await host.admin.recordOwnerTransfer(staff, { tenantId: t1, scopeId: s1, operationId: orphan, from, to, phase: 'refused', error: 'late' });
      expect(await opsOf(orphan)).toEqual(['intent', 'unknown', 'refused']);
      expect(await host.admin.settleUnrecordedOutcome(staff, { intentId, error: 'again' })).toBe(false);

      // An intent whose outcome landed first is not settled — the twin of the orphan above.
      const answered = ulid();
      const answeredId = await intentOf(answered);
      await host.admin.recordOwnerTransfer(staff, { tenantId: t1, scopeId: s1, operationId: answered, from, to, phase: 'applied', outcome: 'transferred', fromRevoked: true });
      expect(await host.admin.settleUnrecordedOutcome(staff, { intentId: answeredId, error: 'no outcome' })).toBe(false);
      expect(await opsOf(answered)).toEqual(['intent', 'applied']);

      // Only an audited-change intent can be settled: an outcome row's id, or no row, is not_found.
      const outcomeId = (await host.admin.auditLog(staff, { tenantId: t1, action: 'transferOwner', order: 'desc', limit: 1 }))[0]!.id;
      await expect(() => host.admin.settleUnrecordedOutcome(staff, { intentId: outcomeId, error: 'x' })).rejects.toThrow(/no audited-change intent/);
      await expect(() => host.admin.settleUnrecordedOutcome(staff, { intentId: ulid(), error: 'x' })).rejects.toThrow(/no audited-change intent/);
    });

    it('the settle checks the WHOLE operation: the same id answered in another tenant or scope does not settle it (#2064)', async () => {
      const from = principalId.parse(ulid());
      const to = principalId.parse(ulid());
      const otherTenant = tenantId.parse(ulid());
      const settleOf = async (operationId: string) => {
        await host.admin.recordOwnerTransfer(staff, { tenantId: t1, scopeId: s1, operationId, from, to, phase: 'intent' });
        const [intent] = await host.admin.auditLog(staff, { tenantId: t1, action: 'transferOwner', order: 'desc', limit: 1 });
        return () => host.admin.settleUnrecordedOutcome(staff, { intentId: intent!.id, error: 'no outcome was recorded' });
      };
      const failuresOf = async (operationId: string) =>
        (await host.admin.listOpsFailures(staff, { tenantId: t1, operation: 'audit.transferOwner' })).filter((f) => f.reference === operationId);

      // The orphan's id, answered in another tenant AND in another scope: neither is its outcome.
      const collided = ulid();
      const settle = await settleOf(collided);
      const answered = { operationId: collided, from, to, phase: 'applied' as const, outcome: 'transferred' as const, fromRevoked: true };
      await host.admin.recordOwnerTransfer(staff, { ...answered, tenantId: otherTenant, scopeId: s1 });
      await host.admin.recordOwnerTransfer(staff, { ...answered, tenantId: t1, scopeId: s2 });
      expect(await settle()).toBe(true);
      expect((await failuresOf(collided)).map((f) => [f.stage, f.scopeId])).toEqual([['outcome-unknown', s1]]);

      // The twin: answered under its own whole key, the orphan is not one, and nothing is written.
      const own = ulid();
      const settleOwn = await settleOf(own);
      await host.admin.recordOwnerTransfer(staff, { ...answered, operationId: own, tenantId: t1, scopeId: s1 });
      expect(await settleOwn()).toBe(false);
      expect(await failuresOf(own)).toEqual([]);

      // An id that is not well-formed text never reaches the log: matched in SQL and in memory,
      // it would not read the same in both. Its well-formed twin is the case above.
      await expect(
        host.admin.recordOwnerTransfer(staff, { tenantId: t1, scopeId: s1, operationId: 'op\uD800', from, to, phase: 'intent' }),
      ).rejects.toThrow(/well-formed/);
    });

    it('reads exactly the audited operations asked about, in batches a Durable Object can bind (#2064)', async () => {
      const from = principalId.parse(ulid());
      const to = principalId.parse(ulid());
      // More operations than one batch binds, so a hosted read must split them.
      const ops = Array.from({ length: 120 }, () => ulid());
      for (const operationId of ops) {
        await host.admin.recordOwnerTransfer(staff, { tenantId: t1, scopeId: s1, operationId, from, to, phase: 'intent' });
      }
      await host.admin.recordOwnerTransfer(staff, { tenantId: t1, scopeId: s1, operationId: ops[0]!, from, to, phase: 'refused', error: 'no' });
      const refs = ops.map((operationId) => ({ action: 'transferOwner', operationId, tenantId: t1, scopeId: s1 }));
      const rows = await host.admin.auditedOperations(staff, refs);
      expect(rows).toHaveLength(121);
      expect(rows.filter((r) => r.operationId === ops[0]).map((r) => r.phase).sort()).toEqual(['intent', 'refused']);
      // An operation is its action and scope too: the same id asked under another is not it.
      expect(await host.admin.auditedOperations(staff, [{ ...refs[0]!, action: 'manageScopeMember' }])).toEqual([]);
      expect(await host.admin.auditedOperations(staff, [{ ...refs[0]!, scopeId: scopeId.parse(ulid()) }])).toEqual([]);
    });

    it('audits reading the audit trail, and reading the access log itself', async () => {
      const nosy = platformActorId.parse(ulid());
      await host.admin.auditLog(nosy, { tenantId: t1 });
      await host.admin.accessLog(nosy, {});
      const rows = await host.admin.accessLog(staff, { actor: nosy });
      // Who examined the record of who did what is the question an incident asks
      // second, so neither read is exempt from being recorded.
      expect(rows.map((r) => r.method)).toEqual(
        expect.arrayContaining(['auditLog', 'accessLog']),
      );
    });

    it('keeps reads OUT of the mutation trail', async () => {
      // Two logs because they are two things. A read in the admin log would make
      // its "every row is an effect" property false.
      const before = (await host.admin.auditLog(staff, { tenantId: t1 })).length;
      await host.admin.listScopes(staff, { tenantId: t1 });
      expect((await host.admin.auditLog(staff, { tenantId: t1 })).length).toBe(before);
    });

    it('refuses to prune anything undrained', async () => {
      const filler = platformActorId.parse(ulid());
      await host.admin.listTenants(filler);
      const before = (await host.admin.accessLog(staff, { actor: filler })).length;
      expect(before).toBeGreaterThan(0);
      // Nothing has been shipped anywhere, so nothing may be pruned. Expiring on age
      // alone would destroy evidence while calling itself retention — the failure
      // K-21 rejected for tuples, one layer up.
      expect(await host.admin.pruneAccessLog(staff, 100)).toBe(0);
      expect((await host.admin.accessLog(staff, { actor: filler })).length).toBe(before);
    });

    it('drains to Tier 2, then prunes exactly what drained (K-24)', async () => {
      const filler = platformActorId.parse(ulid());
      await host.admin.listTenants(filler);

      // The drain's only query: the oldest rows that have not left yet.
      const pending = await host.admin.accessLog(staff, {
        drained: false,
        order: 'asc',
        limit: 500,
      });
      expect(pending.length).toBeGreaterThan(0);
      expect(pending.every((r) => r.drainedAt === null)).toBe(true);

      // The batch's last id is the watermark — ULID order is chronological, so rows
      // written while a shipment is in flight sort after it and are left for the
      // next pass rather than being stamped unshipped.
      const upToId = pending[pending.length - 1]!.id;
      const marked = await host.admin.markAccessLogDrained(
        staff,
        upToId,
        new Date().toISOString(),
      );
      expect(marked).toBe(pending.length);

      // Idempotent: a retried shipment re-stamps nothing, so the admin log never
      // records an egress that already happened.
      expect(
        await host.admin.markAccessLogDrained(staff, upToId, new Date().toISOString()),
      ).toBe(0);

      const drained = await host.admin.accessLog(staff, { drained: true, limit: 500 });
      expect(drained.length).toBe(marked);
      expect(drained.every((r) => r.drainedAt !== null)).toBe(true);

      // The egress is itself evidence: an operator asking "which rows left, and when"
      // is answered by the mutation log, not by the object store.
      const egress = await host.admin.auditLog(staff, { action: 'drainAccessLog' });
      expect(egress.length).toBeGreaterThanOrEqual(1);
      expect(egress[egress.length - 1]!.after).toMatchObject({ drained: marked, upToId });

      // Only NOW are they deletable, and only they.
      expect(await host.admin.pruneAccessLog(staff, 500)).toBe(marked);
      expect((await host.admin.accessLog(staff, { drained: true, limit: 500 })).length).toBe(0);

      // The prune is evidence too, and its payload is the APPLIED state — `after`,
      // like drainAccessLog's row, per adminLogEntry's contract (before = prior state,
      // after = the applied payload). Pinned because it shipped inverted once (#557).
      const prunes = await host.admin.auditLog(staff, { action: 'pruneAccessLog' });
      expect(prunes.length).toBeGreaterThanOrEqual(1);
      expect(prunes[prunes.length - 1]!.before).toBeNull();
      expect(prunes[prunes.length - 1]!.after).toMatchObject({ pruned: marked });
    });

    it('deletes a confirmed shipment in one write, recorded as the drain and the prune it replaces (K-24)', async () => {
      const filler = platformActorId.parse(ulid());
      await host.admin.listTenants(filler);
      await host.admin.listTenants(filler);
      // A row an earlier release stamped and did not prune: not this shipment's, so left to the prune.
      const oldest = await host.admin.accessLog(staff, { drained: false, order: 'asc', limit: 1 });
      const stamped = oldest[0]!.id;
      expect(await host.admin.markAccessLogDrained(staff, stamped, new Date().toISOString())).toBe(1);

      const pending = await host.admin.accessLog(staff, { drained: false, order: 'asc', limit: 500 });
      const upToId = pending[pending.length - 1]!.id;
      const at = new Date().toISOString();
      const shipment = { ref: `access-log/${pending[0]!.id}-${upToId}.ndjson`, rows: pending.length };
      const left = await host.admin.deleteShippedAccessLog(staff, pending.map((r) => r.id), at, shipment);
      expect(left).toBe(pending.length);

      // Nothing undrained up to the watermark is left; what was read after it is the next shipment's.
      const after = await host.admin.accessLog(staff, { drained: false, order: 'asc', limit: 500 });
      expect(after.filter((r) => r.id <= upToId)).toEqual([]);
      expect((await host.admin.accessLog(staff, { drained: true, limit: 500 })).map((r) => r.id)).toEqual([stamped]);

      // The admin log reads as it did for a stamp and a prune: the egress, then the delete.
      const drains = await host.admin.auditLog(staff, { action: 'drainAccessLog' });
      // Beside it, the object the sink confirmed and the rows put in it.
      expect(drains[drains.length - 1]!.after).toEqual({ drained: left, upToId, drainedAt: at, ...shipment });
      const prunes = await host.admin.auditLog(staff, { action: 'pruneAccessLog' });
      expect(prunes[prunes.length - 1]!.before).toBeNull();
      expect(prunes[prunes.length - 1]!.after).toEqual({ pruned: left });

      // A retried shipment deletes nothing and records nothing.
      expect(await host.admin.deleteShippedAccessLog(staff, pending.map((r) => r.id), new Date().toISOString())).toBe(0);
      // A shipment of nothing, or of more than one batch, is refused rather than read as anything.
      for (const ids of [[], Array.from({ length: 501 }, () => ulid())]) {
        await expect(host.admin.deleteShippedAccessLog(staff, ids, new Date().toISOString())).rejects.toMatchObject({ code: 'validation_failed' });
      }
      // So is a shipment that names no object, or no rows.
      for (const bad of [{ ref: '', rows: 1 }, { ref: 'access-log/x.ndjson', rows: 0 }]) {
        await expect(host.admin.deleteShippedAccessLog(staff, [ulid()], new Date().toISOString(), bad)).rejects.toMatchObject({ code: 'validation_failed' });
      }
      expect((await host.admin.auditLog(staff, { action: 'drainAccessLog' })).length).toBe(drains.length);
      expect((await host.admin.auditLog(staff, { action: 'pruneAccessLog' })).length).toBe(prunes.length);

      // The earlier stamp is the prune's, as before.
      expect(await host.admin.pruneAccessLog(staff, 500)).toBe(1);
      expect(await host.admin.accessLog(staff, { drained: true, limit: 500 })).toEqual([]);
    });

    // -- control-plane audit trail (control-plane.md §4.4) --------------------

    it('records every admin mutation with actor and target, append-only (K-20)', async () => {
      const log = await host.admin.auditLog(staff, { tenantId: t1 });
      // The six seed mutations each left a row; nothing is ever removed.
      expect(log.length).toBeGreaterThanOrEqual(6);
      // Every row is stamped platform-side: our staff actor, this tenant, a timestamp.
      for (const row of log) {
        expect(row.actor).toBe(staff);
        expect(row.tenantId).toBe(t1);
        expect(typeof row.at).toBe('string');
      }
      const actions = log.map((r) => r.action);
      expect(actions).toEqual(
        expect.arrayContaining(['defineRole', 'assignRole', 'grant', 'grantToOrg', 'addMember']),
      );
      // defineRole captures the applied role in `after` — the raw material for
      // the §4.5 permission diff.
      const defined = log.find((r) => r.action === 'defineRole');
      expect(defined?.after).toMatchObject({ permissions: expect.any(Array) });
    });

    it('captures before/after when a role is redefined — the permission-diff seed', async () => {
      await host.admin.defineRole(staff, t1, { key: 'tech', permissions: [PERM_USE], source: 'vertical' });
      const redefines = (await host.admin.auditLog(staff, { tenantId: t1 }))
        .filter(
          (r) =>
            r.action === 'defineRole' &&
            (r.after as { key?: string })?.key === 'tech' &&
            r.before !== null,
        );
      expect(redefines.length).toBeGreaterThanOrEqual(1);
      const last = redefines[redefines.length - 1]!;
      expect((last.before as { permissions: string[] }).permissions).toEqual([PERM_READ]);
      expect((last.after as { permissions: string[] }).permissions).toEqual([PERM_USE]);
    });

    // -- the roles read path (control-plane.md §4.5 console item 4) -----------
    // defineRole shipped with the permission model; nothing could ask what roles
    // exist. CI diffs the roles declared in CODE — this is the only way to see
    // what a live deployment holds, which is a different question.

    it('lists the roles the directory holds, with their tenant (§4.5)', async () => {
      await host.admin.defineRole(staff, t1, {
        key: 'listed-role',
        permissions: [PERM_READ, PERM_USE],
        source: 'vertical',
      });
      const roles = await host.admin.listRoles(staff, { tenantId: t1 });
      const found = roles.find((r) => r.key === 'listed-role');
      expect(found).toMatchObject({
        tenantId: t1,
        key: 'listed-role',
        permissions: [PERM_READ, PERM_USE],
        source: 'vertical',
      });
      // Ordered by (tenantId, key) so the console renders stably.
      expect(roles.map((r) => r.key)).toEqual([...roles.map((r) => r.key)].sort());
    });

    it('reflects a redefinition rather than duplicating the role (§4.5)', async () => {
      await host.admin.defineRole(staff, t1, {
        key: 'listed-role',
        permissions: [PERM_READ, PERM_USE, PERM_ADMIN],
        source: 'vertical',
      });
      const listed = (await host.admin.listRoles(staff, { tenantId: t1 })).filter((r) => r.key === 'listed-role');
      // defineRole is an upsert keyed on (tenant, key) — a redefinition replaces.
      expect(listed).toHaveLength(1);
      expect(listed[0]!.permissions).toContain(PERM_ADMIN);
    });

    it('filters roles by source, and scopes the read by tenant (§4.5)', async () => {
      await host.admin.defineRole(staff, t1, {
        key: 'engine-role',
        permissions: [PERM_READ],
        source: ENGINE_SOURCE,
      });
      const bySource = await host.admin.listRoles(staff, { tenantId: t1, source: 'vertical' });
      expect(bySource.length).toBeGreaterThan(0);
      expect(bySource.every((r) => r.source === 'vertical')).toBe(true);
      expect(bySource.some((r) => r.key === 'engine-role')).toBe(false);

      const engine = await host.admin.listRoles(staff, { source: ENGINE_SOURCE });
      expect(engine.some((r) => r.key === 'engine-role')).toBe(true);

      // Another tenant's roles are not this tenant's, the same way the audit read
      // is scoped — the console must never show one tenant's role design to another.
      const other = await host.admin.listRoles(staff, { tenantId: tenantId.parse(ulid()) });
      expect(other.some((r) => r.key === 'listed-role')).toBe(false);
    });

    it('scopes the audit read by tenant', async () => {
      const otherTenant = tenantId.parse(ulid());
      expect(await host.admin.auditLog(staff, { tenantId: otherTenant })).toEqual([]);
    });

    // -- the inbound authority seam (#97) -------------------------------------
    //
    // A provider's callback must write back into a scope, and it is not a
    // person. A CONNECTION is therefore a subject in this same model — no
    // second gate, no bypass — and what matters is what it cannot reach.

    describe('a connection as a subject', () => {
      const connId = ulid();

      beforeAll(async () => {
        await host.admin.createConnection(staff, {
          id: connId as never,
          tenantId: t1,
          vertical: 'perm-vertical',
          provider: 'inbound',
          label: 'inbound authority',
          secret: { accessToken: 'tok' },
        });
      });

      const connProbe = async (permission: PermissionKey) => {
        const stub = await host.getConnectorScope(connId as never, s1);
        expect(stub.attachments).toBeUndefined(); // #3140: a connection's stub carries no person's files
        return stub.invoke<{ allowed: boolean; proof?: unknown[] }>('perm/probe', { permission });
      };

      it('opens the door but confers nothing — a grant is a separate act', async () => {
        expect((await connProbe(PERM_USE)).allowed).toBe(false);
      });

      it('allows exactly what it was granted, and proves it with a connection tuple', async () => {
        await host.admin.grantToConnection(staff, {
          connectionId: connId,
          permission: PERM_USE,
          node: { tenantId: t1, scopeId: s1 },
          grantedBy: staff,
        });
        const decision = await connProbe(PERM_USE);
        expect(decision.allowed).toBe(true);
        // The proof names a CONNECTION, not a principal. That is the difference
        // between this and minting a principal per connection, and it is the
        // property every audit view depends on.
        expect(JSON.stringify(decision.proof)).toContain(`connection:${connId}`);

        // …and nothing else. One grant, one permission.
        expect((await connProbe(PERM_ADMIN)).allowed).toBe(false);
      });

      // #726 gap 1. The read-back exists so a deployment can answer "may this
      // connection act here" without staff access to the control plane — which is
      // the question nothing could answer when `protocol:attach` went missing from a
      // live connection for months (#716). Its whole worth is agreeing with the
      // checker, so that is what is asserted: not the rows it selected, but that
      // every permission it reports is one the probe allows, and every permission it
      // omits is one the probe denies.
      it('reads back exactly what the checker would allow for this connection', async () => {
        const reported = new Set(
          (await host.connectionGrantsInScope(t1, s1))
            .filter((g) => g.connectionId === connId)
            .map((g) => g.permission),
        );
        // PERM_USE was granted above; PERM_ADMIN never was. Both must agree.
        for (const perm of [PERM_USE, PERM_ADMIN]) {
          const { allowed } = await connProbe(perm);
          expect({ perm, reported: reported.has(perm) }).toEqual({ perm, reported: allowed });
        }
      });

      it('inherits no memberships and no roles — it is not a person', async () => {
        // Roles reach principals through role tuples and orgs through
        // membership. A connection has neither, so a role that carries a
        // permission cannot leak into it.
        await host.admin.defineRole(staff, t1, {
          key: 'conn-role',
          permissions: [PERM_READ],
          source: 'vertical',
        });
        expect((await connProbe(PERM_READ)).allowed).toBe(false);
      });

      it('cannot reach a scope outside its own tenant or vertical', async () => {
        const otherTenant = tenantId.parse(ulid());
        await host.admin.createTenant(staff, {
          id: otherTenant,
          slug: 'other-perm',
          name: 'Other',
        });
        const otherScope = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: otherTenant,
          scopeId: otherScope,
          vertical: 'perm-vertical',
        });
        await host.admin.activateScope(staff, otherTenant, otherScope);
        // Inherited from the (tenant, vertical, provider) key rather than
        // re-declared at the door.
        await expect(host.getConnectorScope(connId as never, otherScope)).rejects.toThrow(
          /unknown scope for connection/,
        );
        await expect(
          host.admin.grantToConnection(staff, {
            connectionId: connId,
            permission: PERM_USE,
            node: { tenantId: otherTenant, scopeId: otherScope },
            grantedBy: staff,
          }),
        ).rejects.toThrow(/belongs? to tenant/);
      });

      // #4857: a connector that files into one folder holds its key on that folder, not the scope.
      // The grant names an entity, and the check takes the walk a principal's narrowed grant takes.
      describe('a key on one entity (#4857)', () => {
        const narrowId = ulid();
        const b1 = { entityType: 'box', entityId: 'b1' };
        const b2 = { entityType: 'box', entityId: 'b2' };
        const i1 = { entityType: 'item', entityId: 'i1' };
        const i2 = { entityType: 'item', entityId: 'i2' };
        const grantOn = (entity: EntityRef) =>
          host.admin.grantToConnection(staff, {
            connectionId: narrowId,
            permission: PERM_USE,
            node: { tenantId: t1, scopeId: s1 },
            entity,
            grantedBy: staff,
          });
        const allowedOn = async (entity?: EntityRef) =>
          (
            await (await host.getConnectorScope(narrowId as never, s1)).invoke<{ allowed: boolean }>('perm/probe', {
              permission: PERM_USE,
              entity,
            })
          ).allowed;
        const reach = async () => ({
          scope: await allowedOn(),
          b1: await allowedOn(b1),
          i1: await allowedOn(i1),
          b2: await allowedOn(b2),
          i2: await allowedOn(i2),
        });

        beforeAll(async () => {
          await host.admin.createConnection(staff, {
            id: narrowId as never,
            tenantId: t1,
            vertical: 'perm-vertical',
            provider: 'inbound-narrow',
            label: 'one box',
            secret: { accessToken: 'tok' },
          });
          await grantOn(b1);
        });

        it('reaches the entity and what lies beneath it, and nothing else in the scope', async () => {
          expect(await reach()).toEqual({ scope: false, b1: true, i1: true, b2: false, i2: false });
        });

        it('is recorded and read back with its entity, so no delivery widens it to the scope', async () => {
          const recorded = (await host.admin.listConnectionGrants(staff, t1)).filter((g) => g.connectionId === narrowId);
          expect(recorded.map((g) => [g.permission, g.scopeId, g.entity])).toEqual([[PERM_USE, s1, b1]]);
          const held = (await host.connectionGrantsInScope(t1, s1)).filter((g) => g.connectionId === narrowId);
          expect(held.map((g) => [g.permission, g.entity])).toEqual([[PERM_USE, b1]]);
        });

        it('moves with a re-grant on another entity, and a revoke takes it back', async () => {
          await grantOn(b2);
          expect(await reach()).toEqual({ scope: false, b1: false, i1: false, b2: true, i2: true });
          await host.admin.revokeFromConnection(staff, {
            connectionId: narrowId,
            permission: PERM_USE,
            node: { tenantId: t1, scopeId: s1 },
          });
          expect(await reach()).toEqual({ scope: false, b1: false, i1: false, b2: false, i2: false });
          expect((await host.admin.listConnectionGrants(staff, t1)).filter((g) => g.connectionId === narrowId)).toEqual([]);
        });

        it('names a scope: an entity at the tenant node is refused', async () => {
          await expect(
            host.admin.grantToConnection(staff, {
              connectionId: narrowId,
              permission: PERM_USE,
              node: { tenantId: t1, scopeId: null },
              entity: b1,
              grantedBy: staff,
            }),
          ).rejects.toThrow(/scope/);
        });
      });

      it('stops working the moment the connection is revoked', async () => {
        const [live] = await host.admin.listConnections(staff, {
          tenantId: t1,
          provider: 'inbound',
        });
        await host.admin.revokeConnection(staff, live!.id);
        // One revoke closes the credential AND the door. Two operations to
        // remember is how one of them gets forgotten.
        await expect(host.getConnectorScope(connId as never, s1)).rejects.toThrow(/revoked/);
      });
    });
  });
}
