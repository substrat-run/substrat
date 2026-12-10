import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAYMENT_METHOD_ENTITLEMENT, orgId, platformActorId, principalId, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { MODULES, provisionDashboard } from '../src/index.js';
import { PROVIDER, loginMemberships, newResolveMemo } from '../src/account.js';
import { TEAM_LIMIT_REASON, TeamLimitRefused, teamLimitRefusal } from '../src/team-limit.js';

/**
 * D-88's team limit (#3186): a login may create a team when it owns none, or when a team it OWNS
 * has an unexpired `payment-method`. A card on a team it is only a member of does not count.
 */
describe('team limit', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const now = '2026-12-09T12:00:00.000Z';

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-team-limit-'));
    host = new SqliteScopeHost({ dir });
    for (const m of MODULES) host.registerModule(m);
    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A team the way `createTeam` makes one, owned by `sub`: roster seeded, login linked. */
  const ownedTeam = async (sub: string): Promise<TenantId> => {
    const tenant = tenantId.parse(ulid());
    const dash = scopeId.parse(ulid());
    const owner = principalId.parse(ulid());
    await provisionDashboard(host, { tenantId: tenant, scopeId: dash, owner, slug: `t-${tenant.slice(-6).toLowerCase()}`, name: 'Team' });
    const org = orgId.parse(ulid());
    await host.admin.createOrg(staff, { id: org, tenantId: tenant, slug: 'team', name: 'Team' });
    await (await host.getScope(owner, tenant, dash)).invoke('dashboard/init-team', { orgId: org, ownerEmail: `${sub}@team.test` });
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: sub, principal: owner, tenantId: tenant, scopeId: dash });
    return tenant;
  };

  const refusalFor = async (sub: string) =>
    teamLimitRefusal(host, staff, await loginMemberships(host, staff, newResolveMemo(), sub), now);

  it('lets a login with no team create its first', async () => {
    expect(await refusalFor('newcomer')).toBeNull();
  });

  it('refuses a second team until a team the login owns has a current card', async () => {
    const mine = await ownedTeam('sam');
    // Sam is also in Alex's team, which has a card, as a viewer: not Sam's team, so not Sam's card.
    const theirs = await ownedTeam('alex');
    await host.admin.grantEntitlement(staff, theirs, PAYMENT_METHOD_ENTITLEMENT, {});
    const sam = principalId.parse(ulid());
    await host.admin.assignRole(staff, { principalId: sam, roleKey: 'viewer', node: { tenantId: theirs, scopeId: null } });
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'sam', principal: sam, tenantId: theirs });

    const refused = await refusalFor('sam');
    expect(refused).toBeInstanceOf(TeamLimitRefused);
    expect(refused?.reason).toBe(TEAM_LIMIT_REASON);

    await host.admin.grantEntitlement(staff, mine, PAYMENT_METHOD_ENTITLEMENT, { expiresAt: '2026-12-01T00:00:00.000Z' });
    expect(await refusalFor('sam')).toBeInstanceOf(TeamLimitRefused);

    await host.admin.grantEntitlement(staff, mine, PAYMENT_METHOD_ENTITLEMENT, { expiresAt: null });
    expect(await refusalFor('sam')).toBeNull();
  });
});
