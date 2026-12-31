import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, type HostAdmin, type ScopeDumpTable } from '@substrat-run/kernel';
import { platformActorId, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import {
  createControlPlaneApi, DEV_ACTOR_HEADER, mintPushToken, pushActorFor, pushTokenBuilderAuth, SERVICE_TOKEN_HEADER, tenantTokenAuth,
  UNSAFE_devPlatformActorAuth, type VerticalClient,
} from '../src/index.js';
import { heldVersion } from './held-manifest.js';

/** D-91's answer 4: a tenant narrows, per app, which outside hosts the app may call. */
describe("a tenant's own egress policy for one app (D-91)", () => {
  const SECRET = 'test-tenant-token-secret';
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const person = principalId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const versions: Record<string, string> = {};

  const client = {
    exportScopeStamped: async () => ({ tables: [] as ScopeDumpTable[], loadStamp: null, revision: null }),
    loadMarker: async () => 'unfenced',
    restoreScope: async () => ({ tables: 0 }),
  } as unknown as VerticalClient;

  const api = (admin?: (a: HostAdmin) => HostAdmin, plane: VerticalClient = client) => createControlPlaneApi({
    host: admin ? new Proxy(host, { get: (t, k) => (k === 'admin' ? admin(t.admin) : Reflect.get(t, k) as unknown) }) : host,
    authenticate: UNSAFE_devPlatformActorAuth(),
    authenticateTenantService: tenantTokenAuth(SECRET, serviceActor),
    authenticateBuilder: pushTokenBuilderAuth(SECRET),
    tenantTokenSecret: SECRET,
    resolveVerticalRef: async () => plane,
    resolveVerticalVersion: async () => plane,
  });

  const newTenant = async () => {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
    const token = async (more: object) => {
      const res = await app.request('/tenant-tokens', { method: 'POST', headers: asStaff, body: JSON.stringify({ tenantId: t, ...more }) });
      return { [SERVICE_TOKEN_HEADER]: ((await res.json()) as { token: string }).token, 'content-type': 'application/json' };
    };
    // `bare` names no person, so its request goes through the host's own admin, which a test wraps.
    return { t, as: await token({ principal: person }), bare: await token({}) };
  };
  const install = async (t: TenantId, slug: string): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
    await host.admin.activateScope(staff, t, s);
    await host.admin.bindScopeVersion(staff, t, s, versions[slug]!);
    return s;
  };
  const path = (t: TenantId, slug: string) => `/tenants/${t}/verticals/${encodeURIComponent(slug)}/egress-policy`;
  const read = async (t: TenantId, slug: string, headers: Record<string, string>, on = app) => {
    const res = await on.request(path(t, slug), { headers });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const write = async (t: TenantId, slug: string, headers: Record<string, string>, policy: unknown, on = app) => {
    const res = await on.request(path(t, slug), { method: 'PUT', headers, body: JSON.stringify({ policy }) });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const rows = async (t: TenantId) => (await host.admin.auditLog(staff, { tenantId: t })).filter((r) => r.action === 'setEgressPolicy');

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-egress-policy-'));
    host = new SqliteScopeHost({ dir });
    app = api();
    for (const slug of ['crm', 'board']) {
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
      const id = (versions[slug] = ulid());
      await host.admin.publishVersion(staff, await heldVersion({
        id, verticalSlug: slug, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: `${slug}-${id.toLowerCase()}`, manifestJson: JSON.stringify({ outbound: ['api.example.com', '*.files.example.com'] }),
      }));
      await host.admin.admitVersion(staff, id);
      await host.admin.setVerticalServing(staff, slug, { ref: `serving-${slug}`, versionId: id, doClasses: [], migrationTag: 't' });
      await host.admin.setVerticalListed(staff, slug, true);
    }
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is none until the tenant sets one, and the write is audited with who made it', async () => {
    const { t, as } = await newTenant();
    await install(t, 'crm');
    const none = { vertical: 'crm', policy: null, unreadable: false, declared: ['*.files.example.com', 'api.example.com'], inEffect: false };
    expect(await read(t, 'crm', as)).toEqual({ status: 200, body: none });
    const policy = { deny: ['api.example.com'] };
    expect(await write(t, 'crm', as, policy)).toEqual({ status: 200, body: { ...none, policy } });
    expect(await read(t, 'crm', as)).toEqual({ status: 200, body: { ...none, policy } });
    // Saved again unchanged, nothing is recorded; cleared, it is none again.
    expect((await write(t, 'crm', as, policy)).status).toBe(200);
    expect((await write(t, 'crm', as, null)).body).toEqual(none);
    const audited = await rows(t);
    expect(audited).toHaveLength(2);
    for (const r of audited) expect([r.actor, r.onBehalfOf?.principal]).toEqual([serviceActor, person]);
  });

  it.each([
    ['a URL', { deny: ['https://api.example.com'] }],
    ['a capital letter, not normalised', { deny: ['API.example.com'] }],
    ['a wildcard in the middle', { allow: ['api.*.com'] }],
    ['an empty allow list', { allow: [] }],
    ['more hosts than a list holds', { deny: Array.from({ length: 65 }, (_, i) => `h${i}.example.com`) }],
    ['a field it does not know', { deny: [], widen: ['evil.example'] }],
  ])('refuses %s at the write, and stores nothing', async (_, policy) => {
    const { t, as } = await newTenant();
    await install(t, 'crm');
    expect((await write(t, 'crm', as, policy)).status).toBe(400);
    expect([(await read(t, 'crm', as)).body.policy, await rows(t)]).toEqual([null, []]);
  });

  it("reaches no other tenant's: not to read, not to write", async () => {
    const [a, b] = [await newTenant(), await newTenant()];
    for (const { t } of [a, b]) await install(t, 'crm');
    expect((await write(b.t, 'crm', b.as, { deny: ['api.example.com'] })).status).toBe(200);
    expect((await read(b.t, 'crm', a.as)).status).toBe(403);
    expect((await write(b.t, 'crm', a.as, null)).status).toBe(403);
    expect([(await read(b.t, 'crm', b.as)).body.policy, (await read(a.t, 'crm', a.as)).body.policy]).toEqual([{ deny: ['api.example.com'] }, null]);
  });

  it('is read and not written by staff, and neither by a push token', async () => {
    const { t, as } = await newTenant();
    await install(t, 'crm');
    expect((await write(t, 'crm', as, { deny: ['api.example.com'] })).status).toBe(200);
    expect((await read(t, 'crm', asStaff)).body.policy).toEqual({ deny: ['api.example.com'] });
    expect((await write(t, 'crm', asStaff, null)).status).toBe(403);
    const push = { [SERVICE_TOKEN_HEADER]: await mintPushToken(SECRET, { tenantId: t, tenantSlug: `t-${t.toLowerCase()}`, actor: await pushActorFor(t) }), 'content-type': 'application/json' };
    expect((await app.request('/verticals', { headers: push })).status).toBe(200);
    expect([(await read(t, 'crm', push)).status, (await write(t, 'crm', push, null)).status]).toEqual([403, 403]);
  });

  it('is set only for an app the tenant runs or keeps one for, and outlives the install', async () => {
    const { t, as } = await newTenant();
    expect((await write(t, 'crm', as, { deny: ['api.example.com'] })).status).toBe(404);
    expect((await read(t, 'crm', as)).status).toBe(404);
    await host.admin.setEgressPolicy!(staff, t, 'crm', { deny: ['api.example.com'] });
    expect((await read(t, 'crm', as)).body).toMatchObject({ policy: { deny: ['api.example.com'] }, declared: null });
    expect((await write(t, 'crm', as, null)).status).toBe(200);
    expect((await read(t, 'crm', as)).status).toBe(404);
  });

  it('says so when what is stored cannot be read, and a write replaces it', async () => {
    const { t, bare: as } = await newTenant();
    await install(t, 'crm');
    let unreadable = true;
    const on = api((a) => new Proxy(a, { get: (o, k) => (k === 'egressPolicyOf' && unreadable ? async () => 'unreadable' : Reflect.get(o, k) as unknown) }));
    expect((await read(t, 'crm', as, on)).body).toMatchObject({ policy: null, unreadable: true });
    unreadable = false;
    expect((await write(t, 'crm', as, { allow: ['api.example.com'] }, on)).body).toMatchObject({ policy: { allow: ['api.example.com'] }, unreadable: false });
  });

  it('answers 501 on a host that keeps none', async () => {
    const { t, bare: as } = await newTenant();
    await install(t, 'crm');
    const on = api((a) => new Proxy(a, { get: (o, k) => (k === 'setEgressPolicy' ? undefined : Reflect.get(o, k) as unknown) }));
    expect([(await read(t, 'crm', as, on)).status, (await write(t, 'crm', as, null, on)).status]).toEqual([501, 501]);
  });

  describe('an install moved onto another app', () => {
    const A = 'api.example.com', B = 'b.files.example.com';
    type Client = Partial<Record<keyof VerticalClient, unknown>>;
    /** The control plane with `during` run while the scope's data is restored, and an `admin` of a test's own. */
    const moving = (during?: () => Promise<unknown>, admin?: (a: HostAdmin) => HostAdmin) => api(admin, {
      ...client, restoreScope: async () => { await during?.(); return { tables: 0 }; },
    } as Client as VerticalClient);
    const rebind = async (t: TenantId, s: ScopeId, as: Record<string, string>, to = 'board', on = app, more: object = {}) => {
      const res = await on.request(`/tenants/${t}/scopes/${s}/rebind-vertical`, { method: 'POST', headers: as, body: JSON.stringify({ vertical: to, ackMigrations: true, ...more }) });
      return { status: res.status, body: await res.text() };
    };
    const held = (t: TenantId, slug: string) => host.admin.egressPolicyOf!(staff, t, slug);
    const runs = async (t: TenantId, s: ScopeId) => (await host.admin.getScopeRecord(staff, t, s))?.vertical;
    const starting = async () => {
      const team = await newTenant();
      return { ...team, s: await install(team.t, 'crm') };
    };
    const fresh = async (t: TenantId) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'crm' });
      await host.admin.bindScopeVersion(staff, t, s, versions.crm!);
      return s;
    };

    it.each([['with its data', false], ['without it', true]])('takes the list along, written while it still runs the old app (%s)', async (_, abandonData) => {
      const { t, bare: as } = await newTenant();
      const s = abandonData ? await fresh(t) : await install(t, 'crm');
      expect((await write(t, 'crm', as, { allow: [A] })).status).toBe(200);
      let ranAtWrite: string | null | undefined;
      const on = moving(undefined, (a) => new Proxy(a, {
        get: (o, k) => (k === 'setEgressPolicy'
          ? async (...args: Parameters<NonNullable<HostAdmin['setEgressPolicy']>>) => { ranAtWrite = await runs(t, s); return o.setEgressPolicy!(...args); }
          : Reflect.get(o, k) as unknown),
      }));
      expect(await rebind(t, s, as, 'board', on, abandonData ? { abandonData } : {})).toMatchObject({ status: 200 });
      expect([ranAtWrite, await runs(t, s), await held(t, 'board'), await held(t, 'crm')]).toEqual(['crm', 'board', { allow: [A] }, { allow: [A] }]);
      // The row says it is a copy and of which app's list, so it does not read as a choice made for this one.
      expect((await rows(t)).map((r) => r.after)).toContainEqual({ vertical: 'board', policy: { allow: [A] }, carriedFrom: 'crm' });
    });

    it.each([['with its data', false], ['without it', true]])('is refused, naming both apps, where the other app keeps a different list (%s)', async (_, abandonData) => {
      const { t, as } = await newTenant();
      const s = abandonData ? await fresh(t) : await install(t, 'crm');
      await install(t, 'board');
      await write(t, 'crm', as, { deny: [A, B] });
      await write(t, 'board', as, { deny: [A] });
      // Judged before anything moves: no data is copied for a move that is refused.
      let copies = 0;
      const refused = await rebind(t, s, as, 'board', moving(async () => { copies += 1; }), abandonData ? { abandonData } : {});
      expect([refused.status, await runs(t, s), await held(t, 'board'), copies]).toEqual([409, 'crm', { deny: [A] }, 0]);
      expect(refused.body).toMatch(/'crm' and 'board'.*Save the same list for both apps, then retry\. Nothing was moved/);
      // The way past it: the same hosts for both, in any order.
      await write(t, 'board', as, { deny: [B, A] });
      expect((await rebind(t, s, as, 'board', app, abandonData ? { abandonData } : {})).status).toBe(200);
      expect(await held(t, 'board')).toEqual({ deny: [B, A] });
    });

    it('leaves nothing behind when it fails while copying, so the retry takes the list as it then is', async () => {
      const { t, bare: as, s } = await starting();
      await write(t, 'crm', as, { deny: [A] });
      const failed = await rebind(t, s, as, 'board', moving(async () => { throw new Error('restore failed'); }));
      expect([failed.status >= 500, await runs(t, s), await held(t, 'board')]).toEqual([true, 'crm', null]);
      await write(t, 'crm', as, { deny: [A, B] });
      expect((await rebind(t, s, as, 'board', moving())).status).toBe(200);
      expect(await held(t, 'board')).toEqual({ deny: [A, B] });
    });

    it('is refused on the way back too, and says what to save where no install shows the other list', async () => {
      const { t, as, s } = await starting();
      await write(t, 'crm', as, { deny: [A] });
      expect((await rebind(t, s, as)).status).toBe(200);
      await write(t, 'board', as, { deny: [A, B] });
      const refused = await rebind(t, s, as, 'crm');
      expect([refused.status, await runs(t, s)]).toEqual([409, 'board']);
      expect(refused.body).toContain(`No install shows the list for 'crm' (never call ${A}): save the same one for 'board', then retry`);
      await write(t, 'board', as, { deny: [A] });
      expect((await rebind(t, s, as, 'crm')).status).toBe(200);
      await write(t, 'crm', as, { deny: [A, B] });
      expect(await held(t, 'crm')).toEqual({ deny: [A, B] });
    });

    it.each([['tightened', { deny: [A] }], ['set for the first time', null]])('takes a list %s while the data is copied', async (_, before) => {
      const { t, bare: as, s } = await starting();
      if (before) await write(t, 'crm', as, before);
      const on = moving(async () => expect((await write(t, 'crm', as, { deny: [A, B] })).status).toBe(200));
      expect((await rebind(t, s, as, 'board', on)).status).toBe(200);
      expect(await held(t, 'board')).toEqual({ deny: [A, B] });
    });

    it('stops before the route flips where the other app got a list of its own while the data was copied', async () => {
      const { t, bare: as, s } = await starting();
      await write(t, 'crm', as, { deny: [A, B] });
      const on = moving(() => host.admin.setEgressPolicy!(staff, t, 'board', { deny: [A] }));
      expect((await rebind(t, s, as, 'board', on)).status).toBe(409);
      expect([await runs(t, s), await held(t, 'board')]).toEqual(['crm', { deny: [A] }]);
    });

    it('never narrows an install that did not move: refused where the team runs the other app with no list', async () => {
      const { t, as, s } = await starting();
      const other = await install(t, 'board');
      await write(t, 'crm', as, { allow: [A] });
      const refused = await rebind(t, s, as);
      expect([refused.status, await runs(t, s), await held(t, 'board')]).toEqual([409, 'crm', null]);
      expect(refused.body).toContain("already runs 'board' without one");
      // One removed for good is no install, and an app with no list of its own takes none along.
      await host.admin.archiveScope(staff, t, other);
      await host.admin.reapScope(staff, t, other);
      expect((await rebind(t, s, as)).status).toBe(200);
      const plain = await starting();
      await install(plain.t, 'board');
      expect((await rebind(plain.t, plain.s, plain.as)).status).toBe(200);
      expect(await held(plain.t, 'board')).toBeNull();
    });

    it.each([
      ['its own list, whatever the other app holds', ['crm', 'board'], /for 'crm' cannot be read.*Save it again or clear it/],
      ["the other app's", ['board'], /for 'board' cannot be read.*Clear the list for 'crm'/],
    ])('is refused while %s cannot be read', async (_, unreadable, says) => {
      const { t, bare: as, s } = await starting();
      await write(t, 'crm', as, { allow: [A] });
      const on = moving(undefined, (a) => new Proxy(a, {
        get: (o, k) => (k === 'egressPolicyOf'
          ? async (actor: typeof staff, tenant: TenantId, slug: string) => (unreadable.includes(slug) ? 'unreadable' : o.egressPolicyOf!(actor, tenant, slug))
          : Reflect.get(o, k) as unknown),
      }));
      const refused = await rebind(t, s, as, 'board', on);
      expect([refused.status, await runs(t, s)]).toEqual([409, 'crm']);
      expect(refused.body).toMatch(says);
    });
  });
});
