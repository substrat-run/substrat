import { describe, expect, it } from 'vitest';
import { directoryFor } from '../src/directory-shadow.js';
import { FALLBACK_LOG_EVERY_MS, STATUS_TTL_MS, newSharedModeMemo, sharedModeStub, type SharedModeMemo } from '../src/directory-shared.js';

/**
 * #1343 phase 6: the cut-over stub, between two directories that answer the stub methods the
 * dashboard's host calls. Each holds tenants, identity links (with the scope each names) and pools,
 * and records the order its writes arrived in.
 */
type Link = { provider: string; externalId: string; principal: string; tenant: string; scope: string | null };

class Directory {
  tenants = new Map<string, { id: string; slug: string; name: string; status: string }>();
  links: Link[] = [];
  pools = new Map([['platform', { topology: 'central', tenant_id: null as string | null }]]);
  writes: string[] = [];
  /** The admin rows an unlink writes, as the host's `unlinkIdentity` writes them: `before` names the principal. */
  audit: { id: string; tenantId: string; action: string; before: unknown }[] = [];
  refuse = new Set<string>();
  down = false;

  constructor(readonly name: string) {}

  team(id: string, status = 'active') {
    this.tenants.set(id, { id, slug: id, name: id, status });
    return this;
  }
  link(tenant: string, externalId: string, principal: string, scope: string | null) {
    this.links.push({ provider: 'platform', externalId, principal, tenant, scope });
    return this;
  }
  private up() {
    if (this.down) throw new Error(`${this.name} unreachable`);
  }
  async getTenant(id: string) {
    this.up();
    return this.tenants.get(id);
  }
  async readPool(provider: string) {
    return this.pools.get(provider);
  }
  async identityMemberships(provider: string, externalId: string, access: { linkScope?: boolean }) {
    this.up();
    const memberships = this.links
      .filter((l) => l.provider === provider && l.externalId === externalId && this.tenants.has(l.tenant))
      .map((l) => ({
        tenant: this.tenants.get(l.tenant)!,
        principal: l.principal,
        // Neither directory here holds a row for the dashboard scope, as the shared one does not.
        scope: null,
        ...(access.linkScope ? { linkScopeId: l.scope } : {}),
      }));
    return { topology: 'central', memberships };
  }
  async identityTenants(provider: string, externalId: string) {
    this.up();
    return this.links.filter((l) => l.provider === provider && l.externalId === externalId).map((l) => l.tenant);
  }
  async resolveIdentity(tenant: string, provider: string, externalId: string) {
    this.up();
    const l = this.links.find((x) => x.tenant === tenant && x.provider === provider && x.externalId === externalId);
    return l && { principal: l.principal, scopeId: l.scope };
  }
  /** A staff offboarding through the control plane's own route: an unlink, with its admin row. */
  offboard(tenant: string, principal: string) {
    this.links = this.links.filter((l) => !(l.tenant === tenant && l.principal === principal));
    this.audit.push({ id: `a${String(this.audit.length).padStart(6, '0')}`, tenantId: tenant, action: 'unlinkIdentity', before: { principal } });
  }
  async auditLog(q: { tenantId: string; action: string[]; limit: number; cursor?: string }) {
    this.up();
    return this.audit
      .filter((r) => r.tenantId === q.tenantId && q.action.includes(r.action) && (q.cursor === undefined || r.id > q.cursor))
      .slice(0, q.limit);
  }
  async scopeAccessRefusal(tenant: string, scope: string) {
    this.writes.push(`scopeAccessRefusal ${scope}`);
    const t = this.tenants.get(tenant);
    return t?.status === 'active' ? null : { code: 'conflict', message: `local: ${t?.status ?? 'none'}` };
  }
  async reply(method: string, args: unknown[]) {
    if (this.refuse.has(method)) return { failure: { name: 'SubstratError', code: 'conflict', message: `${this.name} refused ${method}` } };
    this.writes.push(method);
    if (method === 'linkIdentityAndAudit') {
      const [provider, externalId, principal, tenant, scope] = args as string[];
      this.links.push({ provider: provider!, externalId: externalId!, principal: principal!, tenant: tenant!, scope: scope ?? null });
    } else if (method === 'unlinkIdentityAndAudit') {
      this.offboard(args[0] as string, args[1] as string);
    } else if (method === 'createTenant') this.team(args[0] as string);
    else if (method === 'setTenantStatus') this.tenants.get(args[0] as string)!.status = args[1] as string;
    return { value: true };
  }
}

const DASH = 'dash-scope';
const access = { id: 'a1', actor: 'staff:dashboard', onBehalfOf: null, at: '2026-12-24T00:00:00.000Z' };

function world(opts: { receipts?: Record<string, string>; memo?: SharedModeMemo } = {}) {
  const local = new Directory('local');
  const shared = new Directory('shared');
  const lines: Record<string, unknown>[] = [];
  let now = 1_000;
  // The scope's own answer: `recorded` only for the team its receipt names.
  const receipts = opts.receipts ?? { [DASH]: 't1' };
  const stub = sharedModeStub(local, shared, {
    receipt: async (scope, tenant) => (receipts[scope] === undefined ? 'unknown' : receipts[scope] === tenant ? 'recorded' : 'foreign'),
    vertical: 'dashboard',
    memo: opts.memo ?? newSharedModeMemo(),
    now: () => now,
    log: (l) => void lines.push(l),
  }) as Record<string, (...a: unknown[]) => Promise<any>>;
  const memberships = async (sub = 'alice') => (await stub.identityMemberships!('platform', sub, access)).memberships as { tenant: { id: string; status: string }; principal: string; scope: { id: string; vertical: string } | null }[];
  return { local, shared, stub, lines, memberships, tick: (ms: number) => void (now += ms) };
}

describe('DASHBOARD_DIRECTORY=shared (#1343 phase 6)', () => {
  const ns = (stub: unknown) => ({ idFromName: (name: string) => ({ name }), get: () => stub }) as unknown as DurableObjectNamespace;

  it('refuses without the shared binding or phase 4 running, and lets the shared side decide with both', async () => {
    const local = new Directory('local').team('t1');
    const env = { CONTROL_PLANE: ns(local), SCOPE: ns({}), DASHBOARD_DIRECTORY: 'shared' };
    expect(() => directoryFor({ ...env, DASHBOARD_TEAM_RECORD_COPY: 'on' })).toThrow(/needs SHARED_CONTROL_PLANE/);
    expect(() => directoryFor({ ...env, SHARED_CONTROL_PLANE: ns(new Directory('shared')) })).toThrow(/DASHBOARD_TEAM_RECORD_COPY='on'/);
    const dir = directoryFor({ ...env, SHARED_CONTROL_PLANE: ns(new Directory('shared')), DASHBOARD_TEAM_RECORD_COPY: 'on' });
    const stub = dir.get(dir.idFromName('control-plane')) as unknown as Directory;
    // The shared side holds no tenant `t1`: local answers, as a fallback.
    expect(await stub.getTenant('t1')).toMatchObject({ id: 't1' });
  });

  it('lands a login in the scope its shared link names once the scope\'s receipt names the team', async () => {
    const w = world();
    w.shared.team('t1').link('t1', 'alice', 'p1', DASH);
    w.local.team('t1').link('t1', 'alice', 'p1', null);
    expect(await w.memberships()).toEqual([
      { tenant: expect.objectContaining({ id: 't1' }), principal: 'p1', scope: { id: DASH, vertical: 'dashboard', status: 'active' } },
    ]);
    expect(await w.stub.resolveIdentity!('t1', 'platform', 'alice')).toEqual({ principal: 'p1', scopeId: DASH });
    expect(w.lines).toEqual([]);
  });

  it.each<[string, (w: ReturnType<typeof world>) => void, string]>([
    ['the shared side has no link', () => undefined, 'no-shared-membership'],
    ['the shared link names no scope', (w) => void w.shared.link('t1', 'alice', 'p1', null), 'no-link-scope'],
    ['the shared link names a scope whose receipt names another team', (w) => void w.shared.link('t1', 'alice', 'p1', 'other-team-scope'), 'scope-unconfirmed'],
  ])('falls back to local, with one line, when %s', async (_, arrange, reason) => {
    const w = world({ receipts: { [DASH]: 't1', 'other-team-scope': 't9' } });
    w.shared.team('t1');
    w.local.team('t1').link('t1', 'alice', 'p1', DASH);
    arrange(w);
    const [m, ...rest] = await w.memberships();
    expect(rest).toEqual([]);
    expect(m).toMatchObject({ tenant: { id: 't1' }, principal: 'p1' });
    expect(w.lines).toEqual([{ event: 'dashboard.directory-fallback', read: 'identityMemberships', reason }]);
  });

  it('never lands a login in a team local does not hold it in when the shared link cannot be confirmed', async () => {
    const w = world({ receipts: { 'app-scope': 't9' } });
    w.shared.team('t1').link('t1', 'alice', 'p1', 'app-scope');
    w.local.team('t1');
    expect(await w.memberships()).toEqual([]);
    expect(await w.stub.resolveIdentity!('t1', 'platform', 'alice')).toBeUndefined();
    expect(w.lines).toEqual([]);
  });

  it('a pause still pauses: a team the shared side has closed is never taken from local, and is not admitted', async () => {
    const w = world();
    w.shared.team('t1', 'suspended').link('t1', 'alice', 'p1', DASH);
    w.shared.team('t2', 'suspended');
    w.local.team('t1').link('t1', 'alice', 'p1', DASH).team('t2').link('t2', 'alice', 'p2', 'dash-2');
    const ms = await w.memberships();
    expect(ms.map((m) => [m.tenant.id, m.tenant.status])).toEqual([['t1', 'suspended']]);
    expect(await w.stub.resolveIdentity!('t2', 'platform', 'alice')).toBeUndefined();
    expect(await w.stub.identityTenants!('platform', 'alice')).toEqual(['t1']);
    expect(await w.stub.scopeAccessRefusal!('t1', DASH)).toMatchObject({ code: 'conflict' });
    expect(w.lines).toEqual([]);
  });

  it('admits on the shared status cached at most 60 seconds, the receipt, then local\'s own row', async () => {
    const w = world();
    w.shared.team('t1');
    w.local.team('t1');
    expect(await w.stub.scopeAccessRefusal!('t1', DASH)).toBeNull();
    expect(await w.stub.scopeAccessRefusal!('t1', 'app-scope')).toMatchObject({ code: 'not_found' });
    // Local's refusal of the scope itself still stands (its lifecycle, a failed migration).
    w.local.tenants.get('t1')!.status = 'deleting';
    expect(await w.stub.scopeAccessRefusal!('t1', DASH)).toMatchObject({ message: 'local: deleting' });
    w.local.tenants.get('t1')!.status = 'active';

    w.shared.tenants.get('t1')!.status = 'suspended';
    w.tick(STATUS_TTL_MS - 1);
    expect(await w.stub.scopeAccessRefusal!('t1', DASH)).toBeNull();
    w.tick(1);
    expect(await w.stub.scopeAccessRefusal!('t1', DASH)).toMatchObject({ code: 'conflict' });

    // A status written in this isolate drops the cache at once.
    w.shared.tenants.get('t1')!.status = 'active';
    await w.stub.reply!('setTenantStatus', ['t1', 'active', {}]);
    expect(await w.stub.scopeAccessRefusal!('t1', DASH)).toBeNull();
    // Only local takes a status: the shared side's is moved by the doors that own it.
    expect(w.shared.writes).toEqual([]);
  });

  it('admits a team the shared side does not hold on local alone, as a fallback, and fails on an outage', async () => {
    const w = world();
    w.local.team('t1').link('t1', 'alice', 'p1', DASH);
    expect(await w.stub.scopeAccessRefusal!('t1', DASH)).toBeNull();
    expect(w.lines).toEqual([{ event: 'dashboard.directory-fallback', read: 'scopeAccessRefusal', reason: 'no-shared-tenant' }]);

    const down = world();
    down.local.team('t1').link('t1', 'alice', 'p1', DASH);
    down.shared.down = true;
    await expect(down.memberships()).rejects.toThrow(/shared unreachable/);
    await expect(down.stub.scopeAccessRefusal!('t1', DASH)).rejects.toThrow(/shared unreachable/);
  });

  it('writes a team\'s record to local first, then the shared side, and fails unless both take it', async () => {
    const link = ['platform', 'bob', 'p2', 't1', DASH, '2026-12-24T00:00:00.000Z', {}];
    const w = world();
    w.shared.team('t1');
    w.local.team('t1');
    expect(await w.stub.reply!('linkIdentityAndAudit', link)).toEqual({ value: true });
    expect([w.local.writes, w.shared.writes]).toEqual([['linkIdentityAndAudit'], ['linkIdentityAndAudit']]);

    // The shared side refuses: the call fails, local is ahead by one grant, which the fallback finds.
    w.shared.refuse.add('linkIdentityAndAudit');
    const refused = await w.stub.reply!('linkIdentityAndAudit', ['platform', 'carol', 'p3', 't1', DASH, '', {}]);
    expect(refused.failure).toBeDefined();
    expect(w.local.links.map((l) => l.externalId)).toEqual(['bob', 'carol']);

    // A pool the shared side would refuse: refused before local takes anything.
    const p = world();
    p.shared.team('t1').pools.delete('platform');
    p.local.team('t1');
    expect((await p.stub.reply!('linkIdentityAndAudit', ['platform', 'dan', 'p4', 't1', DASH, '', {}])).failure.message).toMatch(/not registered in the shared directory/);
    expect([p.local.writes, p.shared.writes]).toEqual([[], []]);
  });

  it('a revoked membership does not come back through the fallback: a removal leaves local first', async () => {
    const w = world();
    w.shared.team('t1').link('t1', 'alice', 'p1', DASH);
    w.local.team('t1').link('t1', 'alice', 'p1', DASH);
    // Local refuses the removal: nothing changed on the shared side, the person is still a member.
    w.local.refuse.add('unlinkIdentityAndAudit');
    expect((await w.stub.reply!('unlinkIdentityAndAudit', ['t1', 'p1', {}])).failure).toBeDefined();
    expect(w.shared.writes).toEqual([]);
    // The shared side refuses after local took it: the removal failed and says so, the shared side still
    // holds the person, and local does not, so nothing local holds can stand in for the shared answer.
    w.local.refuse.clear();
    w.shared.refuse.add('unlinkIdentityAndAudit');
    expect((await w.stub.reply!('unlinkIdentityAndAudit', ['t1', 'p1', {}])).failure).toBeDefined();
    expect(w.local.links).toEqual([]);
    // Asked again, it completes, and no fallback brings the person back.
    w.shared.refuse.clear();
    expect(await w.stub.reply!('unlinkIdentityAndAudit', ['t1', 'p1', {}])).toEqual({ value: true });
    expect(await w.memberships()).toEqual([]);
    expect(await w.stub.resolveIdentity!('t1', 'platform', 'alice')).toBeUndefined();
    expect(await w.stub.identityTenants!('platform', 'alice')).toEqual([]);
    expect(w.lines).toEqual([]);
  });

  it('a flip either way with writes in flight loses none: local holds every write, and the fallback finds one shared lacks', async () => {
    const w = world();
    w.shared.team('t1');
    w.local.team('t1');
    // A write cut after its local half (here: refused by the shared side) is in local.
    w.shared.refuse.add('linkIdentityAndAudit');
    await w.stub.reply!('linkIdentityAndAudit', ['platform', 'erin', 'p5', 't1', DASH, '', {}]);
    // Selecting `local` again reads local's directory itself, which holds it.
    expect(w.local.links.map((l) => [l.externalId, l.principal])).toEqual([['erin', 'p5']]);
    // Staying on `shared`, the fallback lands the person until phase 4's sweep copies the link forward.
    expect(await w.memberships('erin')).toMatchObject([{ tenant: { id: 't1' }, principal: 'p5' }]);
    expect(w.lines).toEqual([{ event: 'dashboard.directory-fallback', read: 'identityMemberships', reason: 'no-shared-membership' }]);
  });

  // #5136 review: the control plane's offboarding route unlinks on the shared side only. Local still holds
  // the link, and the fallback must not land the person through it.
  it('a staff offboarding on the shared side alone is not undone by the fallback at the next sign-in', async () => {
    const w = world();
    w.shared.team('t1').link('t1', 'alice', 'p1', DASH).link('t1', 'bob', 'p2', DASH);
    w.local.team('t1').link('t1', 'alice', 'p1', DASH).link('t1', 'bob', 'p2', DASH);
    w.shared.offboard('t1', 'p1');
    expect(await w.memberships('alice')).toEqual([]);
    expect(await w.stub.resolveIdentity!('t1', 'platform', 'alice')).toBeUndefined();
    expect(await w.stub.identityTenants!('platform', 'alice')).toEqual([]);
    // Bob, never offboarded, still lands through the shared side, and nothing fell back.
    expect((await w.memberships('bob')).map((m) => m.principal)).toEqual(['p2']);
    expect(w.lines).toEqual([]);
  });

  it('reads every page of the shared unlinks, and still falls back for a principal none of them names', async () => {
    const w = world();
    w.shared.team('t1');
    w.local.team('t1').link('t1', 'alice', 'p1', DASH).link('t1', 'new', 'p-new', DASH);
    for (let i = 0; i < 450; i++) w.shared.offboard('t1', `old-${i}`);
    w.shared.offboard('t1', 'p1');
    expect(await w.memberships('alice')).toEqual([]);
    expect((await w.memberships('new')).map((m) => m.principal)).toEqual(['p-new']);
  });

  it('logs one fallback a minute per read, reason and team, however many sign-ins fall back', async () => {
    const w = world();
    w.shared.team('t1').team('t2');
    w.local.team('t1').link('t1', 'alice', 'p1', DASH).team('t2').link('t2', 'alice', 'p2', 'dash-2');
    await w.memberships();
    await w.memberships();
    expect(w.lines).toHaveLength(2);
    w.tick(FALLBACK_LOG_EVERY_MS);
    await w.memberships();
    expect(w.lines).toHaveLength(4);
  });
});
