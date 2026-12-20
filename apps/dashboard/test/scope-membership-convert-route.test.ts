import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, principalId, scopeId, tenantId, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';
import { registerDashboardMembership } from '../src/membership.js';
import { convertScopeMembership, takeUnmatchedSeat, type ConvertTuple, type ScopeMembershipConvertAnswer, type ScopeMembershipConvertDeps } from '../src/scope-membership-convert.js';

/**
 * `POST /api/internal/scope-membership-convert` (#1343 step 3, K-82): the one-time conversion that
 * seats every person's team role in the team's dashboard scope before `DASHBOARD_SCOPE_MEMBERSHIP`
 * goes on. Driven through the WORKER over a SQLite host; the directory's `dumpTenantTuples` (a
 * Cloudflare directory method) is read from the SQLite directory's own copy of the table.
 */
const shared = vi.hoisted(() => ({
  host: null as unknown,
  /** Run once, just before the conversion's conditional seat: what commits between its read and its write. */
  beforeSeat: undefined as ((principal: string) => Promise<void>) | undefined,
  /** How many of the conversion's own takes at a scope node fail before one goes through. */
  failUnseats: 0,
}));

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
vi.mock('@substrat-run/adapter-cloudflare', () => ({
  defineScopeDO: () => class {},
  defineScopeSweeperDO: () => class {},
  SCOPE_SWEEPER_NAME: 'scope-sweeper',
  ControlPlaneDO: class {},
  CloudflareScopeHost: class {
    constructor() {
      return new Proxy(shared.host as object, {
        get(t, key) {
          if (key === 'registerModule') return () => undefined;
          if (key === 'admin') {
            const admin = Reflect.get(t, key) as Record<string, unknown>;
            return new Proxy(admin, {
              get(a, k) {
                const f = Reflect.get(a, k) as unknown;
                if ((k !== 'seatScopeRoleUnlessRemoved' && k !== 'unassignRole') || typeof f !== 'function') return f;
                return async (...args: unknown[]) => {
                  if (k === 'unassignRole') {
                    if (shared.failUnseats > 0) {
                      shared.failUnseats -= 1;
                      throw new Error('scope unavailable');
                    }
                  } else {
                    const hook = shared.beforeSeat;
                    shared.beforeSeat = undefined;
                    await hook?.((args[1] as { principalId: string }).principalId);
                  }
                  return (f as (...a: unknown[]) => unknown).apply(a, args);
                };
              },
            });
          }
          const v = Reflect.get(t, key) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      });
    }
  },
}));

const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown): Response | Promise<Response> };
};

const staff = platformActorId.parse(ulid());
const TOKEN = 'convert-credential';

let dir: string;
let host: SqliteScopeHost;

const open = (ownRoles: boolean): SqliteScopeHost => {
  const h = new SqliteScopeHost({ dir, ownRoles });
  for (const m of MODULES) h.registerModule(m);
  shared.host = h;
  return h;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'substrat-scope-membership-convert-'));
  host = open(false);
});

afterEach(async () => {
  shared.beforeSeat = undefined;
  shared.failUnseats = 0;
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

async function team(): Promise<{ id: TenantId; scope: ScopeId; owner: PrincipalId }> {
  const id = tenantId.parse(ulid());
  const scope = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());
  await provisionDashboard(host, { tenantId: id, scopeId: scope, owner, slug: `t-${id.slice(-6).toLowerCase()}`, name: 'Team' });
  await login(id, scope, owner);
  return { id, scope, owner };
}

const PROVIDER = 'oidc:convert-test';
/** The login every member has, and that leaving and being removed both sever. */
async function login(tenant: TenantId, scope: ScopeId, principal: PrincipalId): Promise<void> {
  await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
  await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: principal, principal, tenantId: tenant, scopeId: scope });
}
/** A member as an accepted invite leaves one: the role at the tenant node, and a login. */
async function member(tenant: TenantId, scope: ScopeId, roleKey = 'member'): Promise<PrincipalId> {
  const principal = principalId.parse(ulid());
  await host.admin.assignRole(staff, { principalId: principal, roleKey, node: { tenantId: tenant, scopeId: null } });
  await login(tenant, scope, principal);
  return principal;
}

/** The SQLite directory's tenant tuples, in the shape the Cloudflare directory dumps them. */
const directory = {
  idFromName: () => 'control-plane',
  get: () => ({
    dumpTenantTuples: async (tenant: string) => {
      const table = (await host.admin.exportDirectory(staff)).tables.find((t) => t.name === '_substrat_tenant_tuples')!;
      return table.rows
        .map((r) => Object.fromEntries(table.columns.map((c, i) => [c, r[i]])) as Record<string, string | null>)
        .filter((r) => r.tenant_id === tenant);
    },
  }),
};

const convert = (env: Record<string, unknown>, query = '', authorization: string | null = `Bearer ${TOKEN}`) =>
  app.request(
    `/api/internal/scope-membership-convert${query}`,
    { method: 'POST', headers: authorization ? { authorization } : {} },
    { SCOPE: {}, CONTROL_PLANE: directory, ...env },
  );

const ENV = { SCOPE_MEMBERSHIP_CONVERT_TOKEN: TOKEN };

describe('POST /api/internal/scope-membership-convert (#1343 step 3)', () => {
  it('does not exist without its own credential: unset, missing, wrong, or the reconcile walk’s', async () => {
    const { id, scope } = await team();
    for (const [env, auth] of [
      [{}, `Bearer ${TOKEN}`],
      [ENV, null],
      [ENV, 'Bearer wrong'],
      [{ PROJECTION_RECONCILE_TOKEN: TOKEN }, `Bearer ${TOKEN}`],
    ] as const) {
      expect((await convert(env, '', auth)).status).toBe(404);
    }
    expect(await host.listScopeRoleHolders(id, scope)).toEqual([]);
  });

  it('answers the before-and-after table, writes nothing on a dry run, seats once, and removes nothing', async () => {
    const { id, scope, owner } = await team();
    const ownerRole = { principal: owner, roleKey: 'owner', tenantNode: true, scopeBefore: false, scopeAfter: true };

    const dry = (await (await convert(ENV, '?dryRun=1')).json()) as Record<string, unknown>;
    expect(dry).toMatchObject({ dryRun: true, switchOn: false, inactive: 0, noScope: [], failed: [], nextCursor: null });
    expect(dry.teams).toEqual([
      {
        teamId: id,
        scopeId: scope,
        roleDefinitions: expect.arrayContaining(['owner']),
        entitlements: expect.arrayContaining(['dashboard', 'invites']),
        otherTenantTuples: expect.any(Array),
        roles: [ownerRole],
        seated: 1,
      },
    ]);
    expect(await host.listScopeRoleHolders(id, scope)).toEqual([]);

    const run = (await (await convert(ENV)).json()) as { dryRun: boolean; teams: { roles: unknown[]; seated: number }[] };
    expect(run.dryRun).toBe(false);
    expect(run.teams[0]).toMatchObject({ roles: [ownerRole], seated: 1 });
    expect(await host.listScopeRoleHolders(id, scope)).toEqual([{ principal: owner, roleKey: 'owner' }]);

    // Idempotent: the second run finds the role in the scope and seats nothing.
    const again = (await (await convert(ENV)).json()) as { teams: { roles: unknown[]; seated: number }[] };
    expect(again.teams[0]).toMatchObject({ roles: [{ ...ownerRole, scopeBefore: true }], seated: 0 });
    // The tenant-node seat is still there: the rollback copy a switch back reads.
    const tuples = await directory.get().dumpTenantTuples(id);
    expect(tuples).toContainEqual(expect.objectContaining({ subject: `principal:${owner}`, relation: 'role:owner', object: `tenant:${id}`, revoked_at: null }));
  });

  it('is what keeps a team its owner once the scope’s roles are its own', async () => {
    const { id, scope, owner } = await team();
    const listMembers = (h: SqliteScopeHost) => h.getScope(owner, id, scope).then((s) => s.invoke('dashboard/list-members', { limit: 1 }));
    const reopen = async (ownRoles: boolean) => {
      await host.close();
      host = open(ownRoles);
    };

    await reopen(true);
    await expect(listMembers(host)).rejects.toThrow('permission denied');

    await reopen(false);
    expect((await convert(ENV)).status).toBe(200);
    await reopen(true);
    await expect(listMembers(host)).resolves.toBeDefined();
  });

  it('catches up, with the switch on, a role written at the tenant node only, and never reseats a person the scope removed', async () => {
    await host.close();
    host = open(true);
    const { id, scope } = await team();
    const at = (scopeAt: ScopeId | null) => ({ tenantId: id, scopeId: scopeAt });
    // An invite accepted after the team's first pass and before the switch: its role is at the tenant node only.
    const late = await member(id, scope);
    // A person seated, then removed at the scope while the tenant-node copy still names the role.
    const removed = await member(id, scope);
    await host.admin.assignRole(staff, { principalId: removed, roleKey: 'member', node: at(scope) });
    await host.admin.unassignRole(staff, { principalId: removed, roleKey: 'member', node: at(scope) });

    // Only the exact value turns the switch on: a padded one is off, and seats nothing here.
    const padded = (await (await convert({ ...ENV, DASHBOARD_SCOPE_MEMBERSHIP: ' on ' }, '?dryRun=1')).json()) as { switchOn: boolean };
    expect(padded.switchOn).toBe(false);
    // With the switch on a seat records a membership event only the sweeper delivers there, so the
    // pass puts the team scope on its roster before it seats.
    const enrolled: string[] = [];
    const SWEEPER = { idFromName: (n: string) => n, get: () => ({ noteScope: async (t: string, sc: string) => void enrolled.push(`${t}/${sc}`) }) };
    const run = (await (await convert({ ...ENV, DASHBOARD_SCOPE_MEMBERSHIP: 'on', SWEEPER })).json()) as { switchOn: boolean; teams: { roles: unknown[]; seated: number }[] };
    expect(run.switchOn).toBe(true);
    expect(new Set(enrolled)).toEqual(new Set([`${id}/${scope}`]));
    expect(run.teams[0]!.roles).toEqual(expect.arrayContaining([
      { principal: late, roleKey: 'member', tenantNode: true, scopeBefore: false, scopeAfter: true },
      { principal: removed, roleKey: 'member', tenantNode: true, scopeBefore: false, scopeAfter: false, skipped: expect.stringMatching(/^removed at the scope \(record \w+\); invite again to restore$/) },
    ]));
    const holders = (await host.listScopeRoleHolders(id, scope)).map((h) => h.principal);
    expect([holders.includes(late), holders.includes(removed)]).toEqual([true, false]);
  });

  it('does not undo a removal at the scope that commits between the pass reading the person and seating them', async () => {
    await host.close();
    host = open(true);
    const { id, scope } = await team();
    const late = await member(id, scope);
    // The pass reads no removal for `late`; the removal commits after that read and before the seat.
    shared.beforeSeat = () => host.admin.unassignRole(staff, { principalId: late, roleKey: 'member', node: { tenantId: id, scopeId: scope } });

    const run = (await (await convert({ ...ENV, DASHBOARD_SCOPE_MEMBERSHIP: 'on' })).json()) as { teams: { roles: unknown[]; seated: number }[] };
    expect(run.teams[0]!.roles).toContainEqual({
      principal: late, roleKey: 'member', tenantNode: true, scopeBefore: false, scopeAfter: false,
      skipped: expect.stringMatching(/^removed at the scope \(record \w+\); invite again to restore$/),
    });
    expect(run.teams[0]!.seated).toBe(0);
    expect((await host.listScopeRoleHolders(id, scope)).map((h) => h.principal)).not.toContain(late);
  });

  it('with the switch off, takes back a seat whose tenant role a removal took between the pass reading it and seating it', async () => {
    const { id, scope } = await team();
    const late = await member(id, scope);
    // A removal takes the tenant role after the pass read it; with the switch off it records no take
    // at the scope for the conditional seat to see, so the seat lands. The pass's re-read takes it back.
    shared.beforeSeat = () => host.admin.unassignRole(staff, { principalId: late, roleKey: 'member', node: { tenantId: id, scopeId: null } });

    const run = (await (await convert(ENV)).json()) as { teams: { roles: unknown[]; seated: number }[] };
    expect(run.teams[0]!.roles).toContainEqual({
      principal: late, roleKey: 'member', tenantNode: false, scopeBefore: false, scopeAfter: false,
      skipped: 'no longer a member once seated; the seat was taken',
    });
    expect(run.teams[0]!.seated).toBe(1); // the owner's seat alone
    expect((await host.listScopeRoleHolders(id, scope)).map((h) => h.principal)).not.toContain(late);
  });

  /**
   * Two members where the pass is overtaken and then stops: a removal takes the first one's tenant
   * role just before their seat, and the second one's seat throws.
   */
  async function overtakenThenFailing() {
    const { id, scope } = await team();
    const [first, second] = [await member(id, scope), await member(id, scope)].sort() as [PrincipalId, PrincipalId];
    const at = { tenantId: id, scopeId: null };
    const onSeat = async (principal: string): Promise<void> => {
      if (principal === second) throw new Error('scope unavailable');
      if (principal === first) await host.admin.unassignRole(staff, { principalId: first, roleKey: 'member', node: at });
      shared.beforeSeat = onSeat;
    };
    shared.beforeSeat = onSeat;
    const holders = async () => (await host.listScopeRoleHolders(id, scope)).map((h) => h.principal);
    return { id, first, second, holders };
  }
  type Run = ScopeMembershipConvertAnswer;
  const take = (body: unknown, env: Record<string, unknown> = ENV) =>
    app.request('/api/internal/scope-membership-take', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }, { SCOPE: {}, CONTROL_PLANE: directory, ...env });

  it('takes back a removed person’s seat though a later seat of the team fails', async () => {
    const { id, first, holders } = await overtakenThenFailing();
    const run = (await (await convert(ENV)).json()) as Run;
    expect(run).toMatchObject({ teams: [], failed: [{ teamId: id, detail: 'scope unavailable' }] });
    expect(await holders()).not.toContain(first);
  });

  it('names a seat it could not take back in `failed`, then in `unmatched`, and takes it only when asked to by name', async () => {
    const { id, first, second, holders } = await overtakenThenFailing();
    shared.failUnseats = 1;
    const run = (await (await convert(ENV)).json()) as Run;
    expect(run.failed).toEqual([{ teamId: id, detail: expect.stringContaining(`${first}/member: scope unavailable`) }]);
    expect(await holders()).toContain(first);

    // The retry converts the team. The seat is another pass's now, so it is named and left.
    const seat = { teamId: id, principal: first, roleKey: 'member' };
    const retry = (await (await convert(ENV)).json()) as Run;
    expect(retry.failed).toEqual([]);
    expect(retry.unmatched).toEqual([{ ...seat, why: expect.stringMatching(/^taken at the tenant node \(/) }]);
    expect(retry.teams[0]!.roles.map((x) => x.principal)).not.toContain(first);
    expect(await holders()).toContain(first);

    expect((await take(seat, { ...ENV, SCOPE_MEMBERSHIP_CONVERT_TOKEN: 'another' })).status).toBe(404);
    expect((await take({ teamId: id })).status).toBe(400);
    expect(await (await take({ ...seat, principal: second })).json()).toEqual({ taken: false, why: 'the person is a member who holds this role' });
    expect(await (await take(seat, { ...ENV, DASHBOARD_SCOPE_MEMBERSHIP: 'on' })).json()).toMatchObject({ taken: false });
    expect(await holders()).toEqual(expect.arrayContaining([first, second]));
    expect(await (await take(seat)).json()).toMatchObject({ taken: true });
    expect(await holders()).not.toContain(first);
    expect(await (await take(seat)).json()).toMatchObject({ taken: false });
    expect(((await (await convert(ENV, '?dryRun=1')).json()) as Run).unmatched).toEqual([]);
  });

  it('seats nobody whose login has gone: a person who left still holds the tenant-node role', async () => {
    const { id, scope } = await team();
    const left = await member(id, scope);
    await host.admin.unlinkIdentity(staff, id, left);
    const run = (await (await convert(ENV)).json()) as Run;
    expect(run.teams[0]!.roles).toContainEqual(expect.objectContaining({ principal: left, scopeAfter: false, skipped: expect.stringMatching(/^no login in this team/) }));
    expect((await host.listScopeRoleHolders(id, scope)).map((h) => h.principal)).not.toContain(left);
  });

  it('seats the owner in the scope at provisioning where the scope’s roles are its own', async () => {
    await host.close();
    host = open(true);
    const { id, scope, owner } = await team();
    expect(await host.listScopeRoleHolders(id, scope)).toEqual([{ principal: owner, roleKey: 'owner' }]);
  });
});

describe('convertScopeMembership', () => {
  const deps = (tuples: readonly ConvertTuple[], seat: ScopeMembershipConvertDeps['seat'], seats: readonly string[] = []): ScopeMembershipConvertDeps => ({
    switchOn: true,
    now: () => '2026-12-17T12:00:00.000Z',
    teams: async () => [{ id: 't1', status: 'active' }, { id: 't2', status: 'suspended' }],
    dashboardScope: async () => 's1',
    tenantTuples: async () => tuples,
    logins: async () => ['p1', 'p2', 'p3', 'p4', 'p5'],
    scopeRoles: async () => ['p3/member', ...seats].map((h) => ({ principal: h.split('/')[0]!, roleKey: h.split('/')[1]! })),
    roleDefinitions: async () => ['owner', 'member'],
    entitlements: async () => ['invites', 'dashboard'],
    takenAt: async () => null,
    seat,
    unseat: async () => {
      throw new Error('the switch is on: a pass takes no seat back');
    },
  });

  it('leaves an expiring, an expired and a revoked role unseated, lists other tuples, and names a scope-only role apart', async () => {
    const seats: string[] = [];
    const t = (subject: string, relation: string, expires_at: string | null = null, revoked_at: string | null = null) =>
      ({ subject, relation, object: 'tenant:t1', expires_at, revoked_at });
    const answer = await convertScopeMembership(
      deps(
        [
          t('principal:p1', 'role:member', '2027-01-01T00:00:00.000Z'),
          t('principal:p2', 'role:member', '2026-01-01T00:00:00.000Z'),
          t('principal:p4', 'role:owner', null, '2026-12-01T00:00:00.000Z'),
          t('principal:p5', 'role:owner'),
          t('principal:p5', 'dashboard:read'),
        ],
        async (_t, _s, p, r) => { seats.push(`${p}/${r}`); return { seated: true }; },
        seats,
      ),
      { limit: 50 },
      { dryRun: false },
    );
    expect(seats).toEqual(['p5/owner']);
    expect(answer.unmatched).toEqual([{ teamId: 't1', principal: 'p3', roleKey: 'member', why: 'never held at the tenant node' }]);
    expect(answer).toMatchObject({ switchOn: true, inactive: 1, nextCursor: null });
    expect(answer.teams[0]).toEqual({
      teamId: 't1',
      scopeId: 's1',
      roleDefinitions: ['member', 'owner'],
      entitlements: ['dashboard', 'invites'],
      otherTenantTuples: [{ subject: 'principal:p5', relation: 'dashboard:read', object: 'tenant:t1' }],
      roles: [
        { principal: 'p1', roleKey: 'member', tenantNode: true, scopeBefore: false, scopeAfter: false, skipped: 'expires at 2027-01-01T00:00:00.000Z; a scope seat would not' },
        { principal: 'p5', roleKey: 'owner', tenantNode: true, scopeBefore: false, scopeAfter: true },
      ],
      seated: 1,
    });
  });

  it('takes back a seat that committed though its answer was lost', async () => {
    let revoked_at: string | null = null;
    const seats: string[] = [];
    const unseated: string[] = [];
    const answer = await convertScopeMembership(
      {
        ...deps([], async (_t, _s, p, r) => {
          seats.push(`${p}/${r}`);
          revoked_at = '2026-12-17T12:00:00.000Z'; // the removal, once the seat has committed
          throw new Error('reply lost');
        }, seats),
        switchOn: false,
        teams: async () => [{ id: 't1', status: 'active' }],
        tenantTuples: async () => [{ subject: 'principal:p1', relation: 'role:member', object: 'tenant:t1', expires_at: null, revoked_at }],
        unseat: async (_t, _s, p, r) => void unseated.push(`${p}/${r}`),
      },
      { limit: 2 },
      { dryRun: false },
    );
    expect(answer.failed).toEqual([{ teamId: 't1', detail: 'reply lost' }]);
    expect(unseated).toEqual(['p1/member']); // its own seat, and not p3's, which it never asked for
  });

  /**
   * The whole class at once: somebody's membership ends at any step of a pass, and the pass fails at
   * any step, in every way a call can fail. Whatever the combination, a seat with no member behind it
   * is never unspoken: the pass that saw it answers the team in `failed` or the seat in `unmatched`,
   * and one clean pass and the takes it asks for leave the members' seats alone.
   */
  it('leaves no seat unnamed, whichever step a membership ends at and whichever step the pass fails at', async () => {
    type Failure = 'before' | 'after' | 'late' | 'dead';
    type Exit = 'removed' | 'left';
    const run = async (o: { exit: Exit; endsAt: number; takesAt: number; failAt: number; failure: Failure; seatedBefore: boolean }) => {
      const role = new Map<string, string | null>([['p1', null], ['p2', null]]); // tenant-node role → revoked_at
      const logins = new Set(['p1', 'p2']);
      const seats = new Set(o.seatedBefore ? ['p1'] : []);
      const late: (() => void)[] = [];
      let step = 0;
      let faulty = true;
      // p1 goes as the dashboard does it: the membership first, then whatever the scope holds.
      const end = () => { if (o.exit === 'removed') role.set('p1', '2026-12-18T00:00:00.000Z'); logins.delete('p1'); };
      const advance = () => {
        if (step === o.endsAt) end();
        if (step === o.takesAt) seats.delete('p1');
        step += 1;
      };
      const call = async <T>(effect: () => T): Promise<T> => {
        const at = step;
        advance();
        if (faulty && (o.failure === 'dead' ? at >= o.failAt : at === o.failAt)) {
          if (o.failure === 'after') effect();
          if (o.failure === 'late') late.push(effect);
          throw new Error('unavailable');
        }
        return effect();
      };
      const world: ScopeMembershipConvertDeps = {
        switchOn: false,
        now: () => '2026-12-18T12:00:00.000Z',
        teams: async () => [{ id: 't1', status: 'active' }],
        dashboardScope: () => call(() => 's1'),
        tenantTuples: () => call(() => [...role].map(([p, revoked_at]): ConvertTuple => ({ subject: `principal:${p}`, relation: 'role:member', object: 'tenant:t1', expires_at: null, revoked_at }))),
        logins: () => call(() => [...logins]),
        scopeRoles: () => call(() => [...seats].map((principal) => ({ principal, roleKey: 'member' }))),
        roleDefinitions: () => call(() => []),
        entitlements: () => call(() => []),
        takenAt: () => call(() => null),
        seat: (_t, _s, p) => call(() => { seats.add(p); return { seated: true } as const; }),
        unseat: (_t, _s, p) => call(() => void seats.delete(p)),
      };
      const pass = () => convertScopeMembership(world, { limit: 2 }, { dryRun: false });
      const named = (a: ScopeMembershipConvertAnswer) => a.failed.length > 0 || a.unmatched.some((u) => u.principal === 'p1');
      const first = await pass();
      const steps = step;
      while (step <= Math.max(o.endsAt, o.takesAt)) advance(); // an exit still under way ends after the pass
      const unnamed = seats.has('p1') && !named(first);
      for (const effect of late) effect();
      faulty = false;
      const clean = await pass();
      const unnamedAfter = seats.has('p1') && !named(clean);
      for (const u of clean.unmatched) await takeUnmatchedSeat(world, u);
      return { steps, bad: unnamed || unnamedAfter || clean.failed.length > 0 || [...seats].join() !== 'p2' };
    };
    const { steps } = await run({ exit: 'removed', endsAt: 99, takesAt: 99, failAt: 99, failure: 'before', seatedBefore: false });
    expect(steps).toBe(13); // both seats and every read: a shorter walk would prove less than it says
    const bad: unknown[] = [];
    let cases = 0;
    for (const exit of ['removed', 'left'] as const)
      for (const seatedBefore of [false, true])
        for (const failure of ['before', 'after', 'late', 'dead'] as const)
          for (let failAt = 0; failAt <= steps + 1; failAt++)
            for (let endsAt = 0; endsAt <= steps + 1; endsAt++)
              for (let takesAt = endsAt; takesAt <= steps + 1; takesAt++) {
                cases += 1;
                const o = { exit, seatedBefore, failure, failAt, endsAt, takesAt };
                if ((await run(o)).bad) bad.push(o);
              }
    expect(cases).toBeGreaterThan(10_000);
    expect(bad.slice(0, 5)).toEqual([]);
  });

  it('names a team whose seat failed, and goes on to the next', async () => {
    const answer = await convertScopeMembership(
      { ...deps([{ subject: 'principal:p1', relation: 'role:owner', object: 'tenant:t1', expires_at: null, revoked_at: null }], async () => { throw new Error('scope unavailable'); }), teams: async () => [{ id: 't1', status: 'active' }, { id: 't3', status: 'active' }], dashboardScope: async (id) => (id === 't3' ? null : 's1') },
      { limit: 2 },
      { dryRun: false },
    );
    expect(answer).toMatchObject({ teams: [], noScope: ['t3'], failed: [{ teamId: 't1', detail: 'scope unavailable' }], nextCursor: 't3' });
  });
});

describe('registerDashboardMembership (#1343 step 3)', () => {
  const mounted = (h: SqliteScopeHost, ownRoles: boolean): string[] => {
    const ids: string[] = [];
    const recording = new Proxy(h, {
      get(t, key) {
        if (key === 'registerExecutor') return (id: string) => void ids.push(id);
        const v = Reflect.get(t, key) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
    registerDashboardMembership(recording, { ownRoles });
    return ids.sort();
  };

  it('mounts the scope-level executor with its rollback copy only where the scope’s roles are its own', async () => {
    expect(mounted(host, false)).toEqual(['membership', 'membership-remove']);
    await host.close();
    host = open(true);
    expect(mounted(host, true)).toEqual(['membership', 'membership-copy', 'membership-remove']);
  });
});
