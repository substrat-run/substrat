import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  KEPT_ADDRESSES_ENTITLEMENT, platformActorId, scopeId, tenantId, type PlatformActorId, type ScopeId, type TenantId,
} from '@substrat-run/contracts';
import { KEPT_ADDRESS_LIMIT, ulid, type ScopeHost } from '@substrat-run/kernel';

export interface KeptAddressLimitFixture {
  host: ScopeHost;
  /** Run statements on the shared directory in one batch: how a team comes to keep many addresses already. */
  exec(statements: readonly (readonly [sql: string, params: readonly (string | null)[]])[]): Promise<void>;
  /** Move the team's directory to its own object, for a run where it is not the shared one's. */
  move?(tenant: TenantId): Promise<void>;
  cleanup(): Promise<void>;
}

/**
 * #5796: how many platform addresses one team's archived apps keep (`heldHostnamesToRelease`). Run for a
 * team in the shared directory and for one moved to its own object: the rule is the same.
 */
export function keptAddressLimitContractSuite(adapterName: string, makeFixture: () => Promise<KeptAddressLimitFixture>): void {
  describe(`how many addresses a team's archived apps keep [${adapterName}]`, () => {
    let fixture: KeptAddressLimitFixture;
    let host: ScopeHost;
    const staff: PlatformActorId = platformActorId.parse(ulid());

    const app = async (tenant: TenantId): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: tenant, scopeId: s, jurisdiction: 'eu' });
      await host.admin.activateScope(staff, tenant, s);
      return s;
    };
    const serve = async (tenant: TenantId, scope: ScopeId, label = 'app'): Promise<string> => {
      const hostname = `${label}-${ulid().toLowerCase()}.kept.example.com`;
      await host.admin.bindHostname(staff, { hostname, tenantId: tenant, scopeId: scope, surface: 'app', region: null, canonical: false });
      await host.admin.setHostnameStatus(staff, hostname, 'active');
      return hostname;
    };
    /** A team that already keeps `count` addresses; answers them, the longest archived first. `before` runs before it is moved. */
    const teamKeeping = async (count: number, before?: (tenant: TenantId) => Promise<void>): Promise<{ tenant: TenantId; kept: string[] }> => {
      const tenant = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: tenant, slug: `kept-${tenant.slice(-10).toLowerCase()}`, name: 'Kept' });
      const rows = Array.from({ length: count }, (_, i) => ({
        scope: ulid(),
        // Names run against the order of age, so an order by name would release another one.
        hostname: `z${String(count - i).padStart(2, '0')}-${ulid().toLowerCase()}.kept.example.com`,
        at: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(),
      }));
      await fixture.exec(rows.flatMap((r) => [
        [`INSERT INTO scopes (scope_id, tenant_id, jurisdiction, status, created_at, archived_at) VALUES (?, ?, 'eu', 'archived', ?, ?)`, [r.scope, tenant, r.at, r.at]],
        [`INSERT INTO hostnames (hostname, tenant_id, scope_id, surface, status, created_at) VALUES (?, ?, ?, 'app', 'active', ?)`, [r.hostname, tenant, r.scope, r.at]],
      ] as const));
      await before?.(tenant);
      await fixture.move?.(tenant);
      return { tenant, kept: rows.map((r) => r.hostname) };
    };
    const keeps = async (tenant: TenantId): Promise<string[]> =>
      (await host.admin.listHostnames(staff, { tenantId: tenant, held: 'only' })).map((h) => h.hostname).sort();
    const forecast = (tenant: TenantId, ...archiving: ScopeId[]) => host.admin.keptAddresses(staff, tenant, { archiving });

    // A fixture each: moving a team compares its whole directory, so one test's teams would slow the next one's move.
    beforeEach(async () => {
      fixture = await makeFixture();
      host = fixture.host;
    });
    afterEach(async () => {
      await fixture.cleanup();
    });

    it.each([
      ['one below', KEPT_ADDRESS_LIMIT - 1, 0],
      ['at', KEPT_ADDRESS_LIMIT, 1],
      // One in, one out: a team over the limit is not cut down to it.
      ['over', KEPT_ADDRESS_LIMIT + 3, 1],
    ] as const)('%s the limit, an archive keeps its own address and releases the forecast ones', async (_what, count, releases) => {
      const { tenant, kept } = await teamKeeping(count);
      const s = await app(tenant);
      const hostname = await serve(tenant, s);
      const oldest = kept.slice(0, releases);

      expect(await forecast(tenant)).toEqual({ kept: count, limit: 20, releases: [] });
      expect(await forecast(tenant, s)).toEqual({ kept: count, limit: KEPT_ADDRESS_LIMIT, releases: oldest });
      expect(await host.admin.archiveScope(staff, tenant, s)).toEqual({ released: oldest });
      expect(await keeps(tenant)).toEqual([...kept.slice(releases), hostname].sort());

      const rows = (await host.admin.auditLog(staff, { tenantId: tenant, action: 'unbindHostname' }));
      expect(rows.map((r) => ({ actor: r.actor, before: r.before, after: r.after }))).toEqual(oldest.map((name) => ({
        actor: staff,
        before: { hostname: name, status: 'active' },
        after: { freed: true, reason: 'kept-address-limit', limit: KEPT_ADDRESS_LIMIT, archivedScopeId: s },
      })));
      // Its undo finds the address it had.
      await host.admin.unarchiveScope(staff, tenant, s);
      expect(await host.admin.resolveHostname(hostname)).toMatchObject({ scopeId: s });
    });

    it('a released address is free for another team, and one still kept is not', async () => {
      const { tenant, kept } = await teamKeeping(KEPT_ADDRESS_LIMIT);
      const s = await app(tenant);
      await serve(tenant, s);
      await host.admin.archiveScope(staff, tenant, s);
      const other = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: other, slug: `kept-${other.slice(-10).toLowerCase()}`, name: 'Other' });
      const theirs = await app(other);
      const bind = (hostname: string) =>
        host.admin.bindHostname(staff, { hostname, tenantId: other, scopeId: theirs, surface: 'app', region: null, canonical: false });
      await bind(kept[0]!);
      await expect(bind(kept[1]!)).rejects.toMatchObject({ code: 'conflict' });
    });

    it('two archives at once do not pass it together', async () => {
      const { tenant, kept } = await teamKeeping(KEPT_ADDRESS_LIMIT - 1);
      const apps = [await app(tenant), await app(tenant)];
      for (const s of apps) await serve(tenant, s);
      // Nor does a forecast of them: each alone fits, both do not.
      expect((await forecast(tenant, apps[0]!)).releases).toEqual([]);
      expect((await forecast(tenant, ...apps)).releases).toEqual([kept[0]]);
      const answers = await Promise.all(apps.map((s) => host.admin.archiveScope(staff, tenant, s)));
      expect(answers.flatMap((a) => a.released)).toEqual([kept[0]]);
      expect((await forecast(tenant)).kept).toBe(KEPT_ADDRESS_LIMIT);
    });

    it('counts the children archived with their parent, and releases none of what the same archive keeps', async () => {
      let [parent, child] = [] as unknown as [ScopeId, ScopeId];
      const { tenant, kept } = await teamKeeping(KEPT_ADDRESS_LIMIT, async (team) => {
        [parent, child] = [await app(team), await app(team)];
        // The link alone: no scope type is declared here, and the archive reads only the link.
        await fixture.exec([['UPDATE scopes SET parent_scope_id = ? WHERE scope_id = ?', [parent, child]]]);
      });
      const own = [await serve(tenant, parent, 'aa'), await serve(tenant, child, 'ab')];
      const oldest = kept.slice(0, 2);
      expect((await forecast(tenant, parent)).releases).toEqual(oldest);
      expect(await host.admin.archiveScope(staff, tenant, parent)).toEqual({ released: oldest });
      expect(await keeps(tenant)).toEqual([...kept.slice(2), ...own].sort());
    });

    it('an archive that adds no kept address releases none, over the limit too', async () => {
      const { tenant, kept } = await teamKeeping(KEPT_ADDRESS_LIMIT + 1);
      const s = await app(tenant);
      await serve(tenant, s, 'app--pr1');
      expect((await forecast(tenant, s)).releases).toEqual([]);
      expect(await host.admin.archiveScope(staff, tenant, s)).toEqual({ released: [] });
      expect(await keeps(tenant)).toEqual([...kept].sort());
    });

    it('staff raise it for one team, until the grant ends; a lower number does not lower it', async () => {
      const { tenant } = await teamKeeping(KEPT_ADDRESS_LIMIT);
      const limitWith = async (grant: { quota: number; expiresAt: string | null }) => {
        await host.admin.grantEntitlement(staff, tenant, KEPT_ADDRESSES_ENTITLEMENT, grant);
        return (await forecast(tenant)).limit;
      };
      expect(await limitWith({ quota: KEPT_ADDRESS_LIMIT + 1, expiresAt: '2020-01-01T00:00:00.000Z' })).toBe(KEPT_ADDRESS_LIMIT);
      expect(await limitWith({ quota: 3, expiresAt: null })).toBe(KEPT_ADDRESS_LIMIT);
      expect(await limitWith({ quota: KEPT_ADDRESS_LIMIT + 1, expiresAt: null })).toBe(KEPT_ADDRESS_LIMIT + 1);
      const s = await app(tenant);
      await serve(tenant, s);
      expect(await host.admin.archiveScope(staff, tenant, s)).toEqual({ released: [] });
    });
  });
}
