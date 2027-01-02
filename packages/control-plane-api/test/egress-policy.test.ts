import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, type HostAdmin, type ScopeDumpTable } from '@substrat-run/kernel';
import { platformActorId, principalId, scopeId, substratError, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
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

  const api = (admin?: (a: HostAdmin) => HostAdmin, more: Partial<Parameters<typeof createControlPlaneApi>[0]> = {}) => createControlPlaneApi({
    ...more,
    host: admin ? new Proxy(host, { get: (t, k) => (k === 'admin' ? admin(t.admin) : Reflect.get(t, k) as unknown) }) : host,
    authenticate: UNSAFE_devPlatformActorAuth(),
    authenticateTenantService: tenantTokenAuth(SECRET, serviceActor),
    authenticateBuilder: pushTokenBuilderAuth(SECRET),
    tenantTokenSecret: SECRET,
    resolveVerticalRef: async () => client,
    resolveVerticalVersion: async () => client,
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
    for (const slug of ['crm', 'board', 'undeclared']) {
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
      const id = (versions[slug] = ulid());
      await host.admin.publishVersion(staff, await heldVersion({
        id, verticalSlug: slug, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: `${slug}-${id.toLowerCase()}`, manifestJson: JSON.stringify(slug === 'undeclared' ? {} : { outbound: ['api.example.com', '*.files.example.com'] }),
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
    const none = { vertical: 'crm', policy: null, unreadable: false, declared: ['*.files.example.com', 'api.example.com'], inEffect: 'none' };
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

  it("tells staff which team an app's refused deletion waits for, and the app's owner only that one does", async () => {
    const { t, bare } = await newTenant();
    const waitedFor = tenantId.parse(ulid());
    const slug = `own-${ulid().toLowerCase()}`;
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: t });
    const waits = api((a) => new Proxy(a, {
      get: (o, k) => (k === 'deleteVertical'
        ? async (...[, app_, opts]: Parameters<HostAdmin['deleteVertical']>) => { throw substratError('unavailable', `app '${app_}' was not deleted${opts?.nameTenant ? ` (team ${waitedFor})` : ''}; try again`); }
        : Reflect.get(o, k) as unknown),
    }));
    const ask = async (headers: Record<string, string>) => {
      const res = await waits.request(`/verticals/${slug}`, { method: 'DELETE', headers });
      return [res.status, await res.text()] as const;
    };
    const [asked, owner] = [await ask(asStaff), await ask(bare)];
    expect([asked[0], owner[0]]).toEqual([503, 503]);
    expect(asked[1]).toContain(waitedFor);
    expect(owner[1]).toContain('try again');
    expect(owner[1]).not.toContain(waitedFor);
  });

  describe('whether the list is in effect', () => {
    const digest = (c: string) => c.repeat(64);
    const builds = [
      { digest: digest('a'), version: '1.0.0', state: 'trusted' as const },
      { digest: digest('b'), version: '1.0.1', state: 'revoked' as const, revoked: { on: '2026-01-01', reason: 'test' } },
    ];
    const uploaded = (deploymentRef: string, verticalSlug: string, build: string | null) => host.admin.recordWireAuth!(staff, {
      deploymentRef, verticalSlug, versionId: versions[verticalSlug]!, recordedAt: new Date().toISOString(),
      record: { envelope: null, entrySkipped: 'test', state: 'legacy-only', audience: null, routerKids: [], platformKids: [], withheld: 'unconfigured', ...(build ? { platformHost: { digest: build } } : {}) },
    });
    /** The control plane with the fence as given, and the directory reads made for the mark. */
    const plane = (gatedFence?: { apps: ReadonlySet<string> | 'all'; builds: typeof builds }) => {
      const asked: (string | undefined)[] = [];
      const on = api((a) => new Proxy(a, {
        get: (o, k) => (k === 'listWireAuth'
          ? async (...args: Parameters<NonNullable<HostAdmin['listWireAuth']>>) => { asked.push(args[1].deploymentRef); return o.listWireAuth!(...args); }
          : Reflect.get(o, k) as unknown),
      }), gatedFence ? { gatedFence } : {});
      return { on, asked };
    };

    it('says so only for an app the fence holds, asking once for each script when the page is read or saved, and never while the fence is off', async () => {
      const { t, bare: as } = await newTenant();
      const s = await install(t, 'crm');
      await install(t, 'crm');
      const script = 'serving-crm';
      const own = (await host.admin.getVersion(staff, versions.crm!))!.deploymentRef!;
      await uploaded(script, 'crm', digest('a'));

      const off = plane();
      expect([(await read(t, 'crm', as, off.on)).body.inEffect, (await write(t, 'crm', as, { deny: ['api.example.com'] }, off.on)).body.inEffect, off.asked]).toEqual(['none', 'none', []]);
      const other = plane({ apps: new Set(['board']), builds });
      expect([(await read(t, 'crm', as, other.on)).body.inEffect, other.asked]).toEqual(['none', []]);

      // A host older than the gate takes sends nothing, so no list is in effect for it.
      const old = plane({ apps: 'all', builds: [{ ...builds[0]!, version: '0.312.0' }, builds[1]!] });
      expect((await read(t, 'crm', as, old.on)).body.inEffect).toBe('none');

      // Two installs on one script: one read for the page, one for the save.
      const on = plane({ apps: new Set(['crm']), builds });
      expect([(await read(t, 'crm', as, on.on)).body.inEffect, on.asked]).toEqual(['all', [script]]);
      expect([(await write(t, 'crm', as, null, on.on)).body.inEffect, on.asked]).toEqual(['all', [script, script]]);

      // One install on its version's own script: a read each, in effect for some while one is held and for all when both are.
      await host.admin.setScopeServingRef(staff, t, s, null);
      on.asked.length = 0;
      expect((await read(t, 'crm', as, on.on)).body.inEffect).toBe('some');
      expect([...on.asked].sort()).toEqual([script, own].sort());
      await uploaded(own, 'crm', digest('a'));
      expect((await read(t, 'crm', as, on.on)).body.inEffect).toBe('all');
    });

    it.each([['no host of the platform', null], ['a revoked one', digest('b')], ['one this plane does not know', digest('c')]])('is not in effect for a script uploaded on %s', async (_, held) => {
      const { t, bare: as } = await newTenant();
      await install(t, 'board');
      await uploaded('serving-board', 'board', held);
      expect((await read(t, 'board', as, plane({ apps: 'all', builds }).on)).body.inEffect).toBe('none');
    });

    it('is not in effect for a version that declares no hosts, nor for an app with nothing running, and asks for neither', async () => {
      const { t, bare: as } = await newTenant();
      await install(t, 'undeclared');
      await uploaded('serving-undeclared', 'undeclared', digest('a'));
      await host.provisionScope(staff, { tenantId: t, scopeId: scopeId.parse(ulid()), vertical: 'crm' });
      const on = plane({ apps: 'all', builds });
      expect([(await read(t, 'undeclared', as, on.on)).body, (await read(t, 'crm', as, on.on)).body, on.asked])
        .toEqual([expect.objectContaining({ declared: null, inEffect: 'none' }), expect.objectContaining({ inEffect: 'none' }), []]);
    });
  });
});
