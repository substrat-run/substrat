import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { orgId, permissionKey, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import {
  adminTeamRecordDirectory,
  copyTeamRecord,
  planTeamRecordCopy,
  readTeamRecord,
  sharedTeamRecordDirectory,
  sweepTeamRecords,
  type SharedDirectoryObject,
  type CopiedLink,
  type TeamRecord,
} from '../src/team-record-copy.js';

const DASH = 'dash-scope';
const link = (externalId: string, principal: string, scope: string | null = null): CopiedLink => ({ provider: 'platform', externalId, principal, scopeId: scope });
const record = (over: Partial<TeamRecord['tenant']> = {}, links: CopiedLink[] = [], orgs: TeamRecord['orgs'] = []): TeamRecord => ({
  tenant: { id: 't1', slug: 'team', name: 'Team', status: 'active', ...over },
  links,
  orgs,
});

// #1343 phase 4: every fact the copy carries, and what it writes or reports for each.
describe('planTeamRecordCopy', () => {
  it.each<[string, TeamRecord, TeamRecord | undefined, { writes: unknown[]; findings: unknown[] }]>([
    [
      'a team the shared side lacks: the tenant, each link named for the dashboard scope, the org',
      record({}, [link('a', 'p1'), link('b', 'p2', 'old-scope')], [{ id: 'o1', slug: 'o', name: 'Org' }]),
      undefined,
      {
        writes: [
          { kind: 'create-tenant', tenant: { id: 't1', slug: 'team', name: 'Team' } },
          { kind: 'link', link: link('a', 'p1', DASH) },
          { kind: 'link', link: link('b', 'p2', DASH) },
          { kind: 'create-org', org: { id: 'o1', slug: 'o', name: 'Org' } },
        ],
        findings: [],
      },
    ],
    ['a closed team the shared side lacks is not created open', record({ status: 'suspended' }, [link('a', 'p1')]), undefined, { writes: [], findings: [{ kind: 'local-closed-not-created' }] }],
    ['a local reaped team is not copied', record({ status: 'reaped' }), record(), { writes: [], findings: [{ kind: 'local-reaped' }] }],
    ['a shared tombstone is never resurrected', record({}, [link('a', 'p1')]), record({ status: 'reaped' }), { writes: [], findings: [{ kind: 'shared-tombstone' }] }],
    [
      'a team being deleted locally gets no new row: its status is reported, never written',
      record({ status: 'deleting', name: 'New' }, [link('a', 'p1')], [{ id: 'o1', slug: 'o', name: 'Org' }]),
      record({ status: 'active' }),
      { writes: [], findings: [{ kind: 'status-differs', local: 'deleting', shared: 'active' }, { kind: 'team-not-active', local: 'deleting', shared: 'active' }] },
    ],
    [
      'a team being deleted on the shared side gets no new row either',
      record({ name: 'New' }, [link('a', 'p1')], [{ id: 'o1', slug: 'o', name: 'Org' }]),
      record({ status: 'deleting' }),
      { writes: [], findings: [{ kind: 'status-differs', local: 'active', shared: 'deleting' }, { kind: 'team-not-active', local: 'active', shared: 'deleting' }] },
    ],
    [
      'a team closed on both sides alike gets no new row, and no difference is reported',
      record({ status: 'suspended' }, [link('a', 'p1')]),
      record({ status: 'suspended' }),
      { writes: [], findings: [{ kind: 'team-not-active', local: 'suspended', shared: 'suspended' }] },
    ],
    ['a name that differs is written; the slug is not compared', record({ name: 'New' }), record({ slug: 'other', name: 'Old' }), { writes: [{ kind: 'set-name', name: 'New' }], findings: [] }],
    [
      'links: another principal is a conflict, another scope is reported, a shared-only link is extra; none is written',
      record({}, [link('a', 'p1'), link('b', 'p2')]),
      record({}, [link('a', 'p9', DASH), link('b', 'p2', 'other'), link('c', 'p3', 'builder-scope')]),
      {
        writes: [],
        findings: [
          { kind: 'link-conflicting', provider: 'platform' },
          { kind: 'link-other-scope', provider: 'platform' },
          { kind: 'link-extra', provider: 'platform' },
        ],
      },
    ],
    [
      // #5136 review: a removal whose shared unlink did not land would land the person once shared decides.
      'a shared link naming the dashboard scope, of a person local no longer holds, is taken back once; one of a person local still holds is extra',
      record({}, [link('a', 'p1', DASH)]),
      record({}, [link('a', 'p1', DASH), link('gone', 'p7', DASH), link('gone-2', 'p7', DASH), link('other-login', 'p1', DASH)]),
      {
        writes: [{ kind: 'take-back', principal: 'p7', provider: 'platform' }],
        findings: [{ kind: 'link-extra', provider: 'platform' }],
      },
    ],
    [
      "a scopeless shared link (the /api/me mirror's) is given the dashboard scope in place",
      record({}, [link('a', 'p1'), link('b', 'p1')]),
      record({}, [link('a', 'p1', null), link('b', 'p1', DASH)]),
      { writes: [{ kind: 'scope-link', link: link('a', 'p1', DASH) }], findings: [] },
    ],
    [
      'orgs: a differing org is a conflict and a shared-only org is extra',
      record({}, [], [{ id: 'o1', slug: 'o', name: 'Org' }]),
      record({}, [], [{ id: 'o1', slug: 'o', name: 'Renamed' }, { id: 'o2', slug: 'x', name: 'X' }]),
      { writes: [], findings: [{ kind: 'org-conflicting', orgId: 'o1' }, { kind: 'org-extra', orgId: 'o2' }] },
    ],
    ['an agreeing team plans nothing', record({}, [link('a', 'p1')]), record({}, [link('a', 'p1', DASH)]), { writes: [], findings: [] }],
  ])('%s', (_, local, shared, expected) => {
    expect(planTeamRecordCopy(local, shared, DASH)).toEqual(expected);
  });
});

// The copy against two real directories: the dashboard's and a second standing in for the shared one.
describe('copyTeamRecord between two directories', () => {
  const staff = platformActorId.parse(ulid());
  let dirs: string[];
  let local: SqliteScopeHost;
  let shared: SqliteScopeHost;
  const team = tenantId.parse(ulid());
  const dash = scopeId.parse(ulid());
  const [p1, p2] = [principalId.parse(ulid()), principalId.parse(ulid())];
  const org = orgId.parse(ulid());

  const open = () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-team-copy-'));
    dirs.push(dir);
    return new SqliteScopeHost({ dir });
  };
  const localRecord = async () => (await readTeamRecord(adminTeamRecordDirectory(local.admin, staff), team))!;
  // The shared side over a second real directory. `HostAdmin` has no door that names a link's scope in
  // place, so this stand-in does it with an unlink and a link; the shared directory's own one-statement
  // door (`scopeIdentityLink`) is held in adapter-cloudflare's cut-over suite.
  const sharedSide = () => ({
    ...adminTeamRecordDirectory(shared.admin, staff),
    scopeLink: async (id: string, l: CopiedLink & { scopeId: string }) => {
      const held = await shared.admin.resolveIdentity(tenantId.parse(id), l.provider, l.externalId);
      if (held?.principal !== l.principal || held.scopeId !== null) return;
      await shared.admin.unlinkIdentity(staff, tenantId.parse(id), principalId.parse(l.principal));
      await shared.admin.linkIdentity(staff, { provider: l.provider, externalId: l.externalId, principal: principalId.parse(l.principal), tenantId: tenantId.parse(id), scopeId: scopeId.parse(l.scopeId) });
    },
  });
  const localDir = () => adminTeamRecordDirectory(local.admin, staff);

  beforeEach(async () => {
    dirs = [];
    [local, shared] = [open(), open()];
    for (const host of [local, shared]) await host.admin.registerIdentityPool(staff, { provider: 'platform', topology: 'central', tenantId: null });
    await local.admin.createTenant(staff, { id: team, slug: `team-${team.toLowerCase()}`, name: 'Team' });
    await local.admin.linkIdentity(staff, { provider: 'platform', externalId: 'sub-1', principal: p1, tenantId: team });
    await local.admin.linkIdentity(staff, { provider: 'platform', externalId: 'sub-2', principal: p2, tenantId: team, scopeId: dash });
    await local.admin.createOrg(staff, { id: org, tenantId: team, slug: 'org', name: 'Org' });
    // What the copy must never carry: a role, an entitlement.
    await local.admin.defineRole(staff, team, { key: 'admin', permissions: [permissionKey.parse('dashboard:read')], source: 'vertical' });
    await local.admin.grantEntitlement(staff, team, 'dashboard');
  });
  afterEach(async () => {
    await Promise.all([local.close(), shared.close()]);
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  it('makes the two agree, names every link for the dashboard scope, carries no permission row, and writes nothing a second time', async () => {
    const dry = await copyTeamRecord(await localRecord(), sharedSide(), dash, { local: localDir(), dryRun: true });
    expect(dry.written).toEqual(['create-tenant', 'link', 'link', 'create-org']);
    expect(await shared.admin.getTenant(staff, team)).toBeUndefined();

    const first = await copyTeamRecord(await localRecord(), sharedSide(), dash, { local: localDir() });
    expect(first).toMatchObject({ written: ['create-tenant', 'link', 'link', 'create-org'], findings: [] });
    const copied = (await readTeamRecord(sharedSide(), team))!;
    expect(copied.tenant).toMatchObject({ id: team, name: 'Team', status: 'active' });
    expect(copied.links.map((l) => [l.externalId, l.principal, l.scopeId]).sort()).toEqual([
      ['sub-1', p1, dash],
      ['sub-2', p2, dash],
    ]);
    expect(copied.orgs).toEqual([{ id: org, slug: 'org', name: 'Org' }]);
    expect(await shared.admin.listRoles(staff, { tenantId: team })).toEqual([]);
    expect(await shared.admin.listEntitlements(staff, team)).toEqual([]);

    const second = await copyTeamRecord(await localRecord(), sharedSide(), dash, { local: localDir() });
    expect(second).toMatchObject({ writes: [], written: [], findings: [] });
  });

  it('reports a status that differs without writing it, and a conflicting link without overwriting it', async () => {
    await copyTeamRecord(await localRecord(), sharedSide(), dash, { local: localDir() });
    await local.admin.setTenantStatus(staff, team, 'deleting');
    const closed = await copyTeamRecord(await localRecord(), sharedSide(), dash, { local: localDir() });
    expect(closed).toMatchObject({
      written: [],
      findings: [{ kind: 'status-differs', local: 'deleting', shared: 'active' }, { kind: 'team-not-active', local: 'deleting', shared: 'active' }],
    });
    expect((await shared.admin.getTenant(staff, team))?.status).toBe('active');
    await local.admin.setTenantStatus(staff, team, 'active');

    // A login the shared side holds for another principal is reported and left as it is.
    const other = principalId.parse(ulid());
    await shared.admin.linkIdentity(staff, { provider: 'platform', externalId: 'sub-3', principal: other, tenantId: team, scopeId: dash });
    await local.admin.linkIdentity(staff, { provider: 'platform', externalId: 'sub-3', principal: principalId.parse(ulid()), tenantId: team });
    const conflict = await copyTeamRecord(await localRecord(), sharedSide(), dash, { local: localDir() });
    expect(conflict.findings).toContainEqual({ kind: 'link-conflicting', provider: 'platform' });
    expect((await shared.admin.resolveIdentity(team, 'platform', 'sub-3'))?.principal).toBe(other);
  });

  // A member removed while a copy is under way (#5086 review): `removeMemberIn` unlinks locally, then
  // unlinks on the shared side; a copy that read the link before both must not link the person again.
  it('never leaves a removed member linked on the shared side, whichever side of the copy the removal lands', async () => {
    const remove = async () => {
      await local.admin.unlinkIdentity(staff, team, p2);
      await shared.admin.unlinkIdentity(staff, team, p2);
    };
    // The removal lands after the copy read the team and before it writes the person's link: not written.
    const before = { ...sharedSide(), createTenant: async (t: { id: string; slug: string; name: string }) => {
      await sharedSide().createTenant(t);
      await remove();
    } };
    const skipped = await copyTeamRecord(await localRecord(), before, dash, { local: localDir() });
    expect(await shared.admin.resolveIdentity(team, 'platform', 'sub-2')).toBeUndefined();
    expect((await shared.admin.resolveIdentity(team, 'platform', 'sub-1'))?.principal).toBe(p1);
    expect(skipped.findings).toContainEqual({ kind: 'link-gone-locally', provider: 'platform' });

    // The removal, its shared unlink included, lands while the write is in flight: the copy reads the
    // person gone after its write, and takes that write back.
    await local.admin.linkIdentity(staff, { provider: 'platform', externalId: 'sub-2', principal: p2, tenantId: team });
    const during = { ...sharedSide(), link: async (id: string, l: CopiedLink) => {
      if (l.principal === p2) await remove();
      await sharedSide().link(id, l);
    } };
    const undone = await copyTeamRecord(await localRecord(), during, dash, { local: localDir() });
    expect(await shared.admin.resolveIdentity(team, 'platform', 'sub-2')).toBeUndefined();
    expect(undone.findings).toContainEqual({ kind: 'link-undone', provider: 'platform' });
  });

  // #5136 review: under `local` a removal's shared unlink is best-effort, and the link it leaves would land
  // the person once the shared side decides. The sweep takes it back, reading local again right before.
  it('takes back the shared link of a person removed locally whose shared unlink never landed, and not one held again', async () => {
    await copyTeamRecord(await localRecord(), sharedSide(), dash, { local: localDir() });
    await local.admin.unlinkIdentity(staff, team, p2);
    const taken = await copyTeamRecord(await localRecord(), sharedSide(), dash, { local: localDir() });
    expect(taken.written).toEqual(['take-back']);
    expect(await shared.admin.resolveIdentity(team, 'platform', 'sub-2')).toBeUndefined();
    expect((await shared.admin.resolveIdentity(team, 'platform', 'sub-1'))?.principal).toBe(p1);
    // A per-request copy never takes anything back.
    await shared.admin.linkIdentity(staff, { provider: 'platform', externalId: 'sub-2', principal: p2, tenantId: team, scopeId: dash });
    const mine = await copyTeamRecord(await localRecord(), sharedSide(), dash, { local: localDir(), only: { provider: 'platform', externalId: 'sub-1' } });
    expect(mine.written).toEqual([]);
    // The person is linked locally again between the plan and the take: their shared link stays.
    const relinking = { ...localDir(), links: async (id: string) => {
      await local.admin.linkIdentity(staff, { provider: 'platform', externalId: 'sub-2', principal: p2, tenantId: team, scopeId: dash });
      return localDir().links(id);
    } };
    const kept = await copyTeamRecord(await localRecord(), sharedSide(), dash, { local: relinking });
    expect(kept.findings).toContainEqual({ kind: 'link-held-again', provider: 'platform' });
    expect((await shared.admin.resolveIdentity(team, 'platform', 'sub-2'))?.principal).toBe(p2);
  });

  // The copy a request makes (#5086 review): the caller's own link and the team, never another member's.
  it("writes only the caller's link on a per-request copy, and reports no other member's", async () => {
    const mine = await copyTeamRecord(await localRecord(), sharedSide(), dash, { local: localDir(), only: { provider: 'platform', externalId: 'sub-1' } });
    expect(mine).toMatchObject({ written: ['create-tenant', 'link', 'create-org'], findings: [] });
    expect(await shared.admin.resolveIdentity(team, 'platform', 'sub-2')).toBeUndefined();
    expect((await shared.admin.resolveIdentity(team, 'platform', 'sub-1'))?.scopeId).toBe(dash);
  });

  // A link the `/api/me` mirror wrote names no scope (#5086 review): the copy gives it the dashboard's,
  // and leaves a link held for another scope as it is.
  it("gives a scopeless shared link the dashboard scope, and never moves one naming another scope", async () => {
    await shared.admin.createTenant(staff, { id: team, slug: `team-${team.toLowerCase()}`, name: 'Team' });
    await shared.admin.linkIdentity(staff, { provider: 'platform', externalId: 'sub-1', principal: p1, tenantId: team });
    const elsewhere = scopeId.parse(ulid());
    await shared.admin.linkIdentity(staff, { provider: 'platform', externalId: 'sub-2', principal: p2, tenantId: team, scopeId: elsewhere });
    const done = await copyTeamRecord(await localRecord(), sharedSide(), dash, { local: localDir() });
    expect((await shared.admin.resolveIdentity(team, 'platform', 'sub-1'))?.scopeId).toBe(dash);
    expect((await shared.admin.resolveIdentity(team, 'platform', 'sub-2'))?.scopeId).toBe(elsewhere);
    expect(done.findings).toEqual([{ kind: 'link-other-scope', provider: 'platform' }]);
    const again = await copyTeamRecord(await localRecord(), sharedSide(), dash, { local: localDir() });
    expect(again.written).toEqual([]);

  });

  // A team being deleted gets no new row (#5086 review), even when its deletion starts mid-copy.
  it('writes nothing more once the team starts closing while a copy runs', async () => {
    const closing = { ...sharedSide(), createTenant: async (t: { id: string; slug: string; name: string }) => {
      await sharedSide().createTenant(t);
      await local.admin.setTenantStatus(staff, team, 'deleting');
    } };
    const done = await copyTeamRecord(await localRecord(), closing, dash, { local: localDir() });
    expect(done.written).toEqual(['create-tenant']);
    expect(done.findings).toEqual([{ kind: 'team-not-active', local: 'deleting', shared: null }]);
    expect((await readTeamRecord(sharedSide(), team))).toMatchObject({ links: [], orgs: [] });
  });

  it('copies no link into a pool the shared side would refuse, and nothing after a tenant it refused', async () => {
    const elsewhere = tenantId.parse(ulid());
    await shared.admin.createTenant(staff, { id: elsewhere, slug: 'elsewhere', name: 'Elsewhere' });
    await shared.admin.registerIdentityPool(staff, { provider: 'bound', topology: 'tenant-bound', tenantId: elsewhere });
    await local.admin.registerIdentityPool(staff, { provider: 'bound', topology: 'tenant-bound', tenantId: team });
    await local.admin.linkIdentity(staff, { provider: 'bound', externalId: 'sub-b', principal: p1, tenantId: team });
    const pooled = await copyTeamRecord(await localRecord(), sharedSide(), dash, { local: localDir() });
    expect(pooled.findings).toEqual([{ kind: 'link-pool-refused', provider: 'bound' }]);
    expect(pooled.written).toEqual(['create-tenant', 'link', 'link', 'create-org']);

    // A second team whose slug the shared side already gave to another tenant: refused, and no link lands.
    const clash = tenantId.parse(ulid());
    await local.admin.createTenant(staff, { id: clash, slug: 'elsewhere', name: 'Clash' });
    await local.admin.linkIdentity(staff, { provider: 'platform', externalId: 'sub-c', principal: p2, tenantId: clash });
    const refused = await copyTeamRecord((await readTeamRecord(adminTeamRecordDirectory(local.admin, staff), clash))!, sharedSide(), dash, { local: localDir() });
    expect(refused.written).toEqual([]);
    expect(refused.findings).toEqual([{ kind: 'write-refused', write: 'create-tenant', code: expect.any(String) }]);
    expect(await shared.admin.getTenant(staff, clash)).toBeUndefined();
  });
});

// The paged staff sweep over the same two directories.
describe('sweepTeamRecords', () => {
  const staff = platformActorId.parse(ulid());
  it('reports a team with no dashboard scope, counts an unreadable shared side as unreachable, and writes nothing on a dry run', async () => {
    const dirs = [mkdtempSync(join(tmpdir(), 'substrat-team-sweep-')), mkdtempSync(join(tmpdir(), 'substrat-team-sweep-'))];
    const [local, shared] = dirs.map((dir) => new SqliteScopeHost({ dir }));
    try {
      for (const host of [local!, shared!]) await host.admin.registerIdentityPool(staff, { provider: 'platform', topology: 'central', tenantId: null });
      const [a, b] = [tenantId.parse(ulid()), tenantId.parse(ulid())].sort();
      for (const t of [a!, b!]) {
        await local!.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'Team' });
        await local!.admin.linkIdentity(staff, { provider: 'platform', externalId: `sub-${t}`, principal: principalId.parse(ulid()), tenantId: t });
      }
      const scopes: Record<string, string | null> = { [a!]: 'dash-a', [b!]: null };
      const deps = {
        teams: (page: { limit: number; cursor?: string }) => local!.admin.listTenants(staff, page),
        local: adminTeamRecordDirectory(local!.admin, staff),
        dashboardScope: async (id: string) => scopes[id] ?? null,
        shared: adminTeamRecordDirectory(shared!.admin, staff),
      };
      const dry = await sweepTeamRecords(deps, { limit: 1 }, { dryRun: true });
      expect(dry).toEqual({ dryRun: true, teams: [{ teamId: a, outcome: 'copied', written: ['create-tenant', 'link'], findings: [] }], nextCursor: a });
      expect(await shared!.admin.getTenant(staff, a!)).toBeUndefined();
      const rest = await sweepTeamRecords(deps, { limit: 1, cursor: a }, { dryRun: false });
      expect(rest.teams).toEqual([{ teamId: b, outcome: 'no-dashboard-scope' }]);

      const lines: Record<string, unknown>[] = [];
      const broken = { ...deps.shared, tenant: async () => Promise.reject(Object.assign(new Error('down'), { code: 'unavailable' })) };
      const down = await sweepTeamRecords({ ...deps, shared: broken, log: (l) => lines.push(l) }, { limit: 1 }, { dryRun: false });
      expect(down.teams).toEqual([{ teamId: a, outcome: 'unreachable' }]);
      expect(lines).toEqual([{ event: 'dashboard.team-record-copy.unreachable', tenantId: a, code: 'unavailable' }]);
    } finally {
      await Promise.all([local!.close(), shared!.close()]);
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    }
  });
});

// The binding to the shared directory's own object: each write carries its admin row as the dashboard's actor.
it('writes through the shared object with an admin row per write, and reads its rows back as the record', async () => {
  const calls: unknown[][] = [];
  const object = {
    getTenant: async () => ({ id: 't1', slug: 's', name: 'N', status: 'active' as const }),
    dumpTenantIdentities: async () => [{ provider: 'platform', external_id: 'x', principal_id: 'p', scope_id: 'd' }],
    listOrgs: async () => [{ org_id: 'o', slug: 'os', name: 'On' }],
    readPool: async () => ({ topology: 'central', tenant_id: null }),
    createTenant: async (...a: unknown[]) => calls.push(['createTenant', ...a]),
    setTenantName: async (...a: unknown[]) => calls.push(['setTenantName', ...a]),
    linkIdentity: async (...a: unknown[]) => calls.push(['linkIdentity', ...a]),
    unlinkIdentity: async (...a: unknown[]) => calls.push(['unlinkIdentity', ...a]),
    scopeIdentityLink: async (...a: unknown[]) => calls.push(['scopeIdentityLink', ...a]),
    insertOrg: async (...a: unknown[]) => calls.push(['insertOrg', ...a]),
  } satisfies SharedDirectoryObject;
  const actor = platformActorId.parse(ulid());
  const dir = sharedTeamRecordDirectory(object, actor, { newId: () => 'row', now: () => '2026-12-24T00:00:00.000Z' });
  expect(await readTeamRecord(dir, 't1')).toEqual({
    tenant: { id: 't1', slug: 's', name: 'N', status: 'active' },
    links: [{ provider: 'platform', externalId: 'x', principal: 'p', scopeId: 'd' }],
    orgs: [{ id: 'o', slug: 'os', name: 'On' }],
  });
  await dir.link('t1', { provider: 'platform', externalId: 'y', principal: 'q', scopeId: 'd' });
  await dir.unlink('t1', 'q');
  await dir.scopeLink('t1', { provider: 'platform', externalId: 'x', principal: 'p', scopeId: 'd' });
  const row = { id: 'row', actor, tenantId: 't1', scopeId: null, vertical: null, causedBy: null, onBehalfOf: null, before: null, at: '2026-12-24T00:00:00.000Z' };
  expect(calls).toEqual([
    ['linkIdentity', 'platform', 'y', 'q', 't1', 'd', '2026-12-24T00:00:00.000Z', { ...row, action: 'linkIdentity', after: { provider: 'platform', scopeId: 'd' } }],
    ['unlinkIdentity', 't1', 'q', { ...row, action: 'unlinkIdentity', after: { unlinked: true } }],
    ['scopeIdentityLink', 't1', 'platform', 'x', 'p', 'd', { ...row, action: 'scopeIdentityLink', after: { provider: 'platform', scopeId: 'd' } }],
  ]);
});

// The port carries the team's record and nothing else: no role, tuple, entitlement or connection door.
it('gives the shared side no door to anything but the team record', () => {
  const doors = Object.keys(adminTeamRecordDirectory({} as HostAdmin, platformActorId.parse(ulid()))).sort();
  expect(doors).toEqual(['createOrg', 'createTenant', 'link', 'links', 'orgs', 'pool', 'scopeLink', 'setName', 'tenant', 'unlink']);
});
