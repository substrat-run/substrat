import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as tokens from '../src/tenant-token.js';
import { TenantPlane } from '../src/tenant-plane.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import {
  PLATFORM_IDENTITY_PROVIDER,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { tenantTokenAuth, UNSAFE_devPlatformActorAuth, type BuilderIdentity } from '../src/index.js';
import { heldVersion } from './held-manifest.js';

/**
 * #4599: a person installs an app their workspace owns, and moves an install to its prod version,
 * from the CLI. Over a real directory and this control plane's own routes, which the two routes call
 * in-process as the tenant; the app's deployment is a fake that records what it was provisioned with.
 */
const SECRET = 'person-install-tenant-secret';
const PERSON = 'person-1';
const TODO = 'acme/todo';
const SETTINGS = [
  { key: 'AUTH_PROVIDER', description: 'how people sign in', default: 'oidc' },
  { key: 'OIDC_ISSUER', description: 'the issuer', default: 'https://login.acme.test' },
  { key: 'GREETING', description: 'the first line', required: true },
];

describe('an install and an update from a person’s CLI sign-in (#4599)', () => {
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse('01JZ00000000000000000000SV');
  const owner = principalId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let tenant: TenantId;
  const allowed = vi.fn<(team: string, subject: string) => Promise<boolean>>();
  let makeApi: (access?: { allowed: typeof allowed }) => typeof app;
  let provisioned: { scopeId: string; owner: string; ownerEmail?: string; config?: unknown }[];
  /** What reached a running install through its live-config door, as the Environment tab delivers. */
  let configured: { scopeId: string; entries: unknown }[];
  /** Who the next request is: a person (verified or not), or a push token, which is no person. */
  /** Whether the plane routes a scope by its version's own script, as the hosted one does. */
  let byVersion: boolean;
  /** The script each provision went to, where the plane routes by version. */
  let provisionedIn: string[];
  let as: { person?: { id: string; verifiedEmail?: string } };

  const publish = async (slug: string, manifest: object = {}) => {
    const id = ulid();
    const version = `1.0.${id.toLowerCase()}`;
    await host.admin.publishVersion(staff, await heldVersion({
      id, verticalSlug: slug, version, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${slug.replace('/', '-')}-${id.toLowerCase()}`,
      manifestJson: JSON.stringify({
        version, entry: 'worker.js', compatibilityDate: '2026-06-01', doClasses: ['ScopeDO'], bindings: [], migrations: [], calls: [],
        digests: { manifest: `m-${id}`, permission: 'p', migration: 'g' },
        envSpec: SETTINGS,
        ...manifest,
      }),
    }));
    await host.admin.admitVersion(staff, id);
    return id;
  };
  const registerApp = async (slug: string, over: object = {}) =>
    host.admin.registerVertical(staff, { slug, name: 'Todo', source: 'cli', ownerTenant: tenant, envSpec: SETTINGS, ...over } as never);
  const post = (path: string, body: object) =>
    app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const install = (body: object) => post(`/tenants/${tenant}/installs`, body);
  const installOf = async (slug: string) =>
    (await host.admin.listScopes(staff, { tenantId: tenant, vertical: slug })).filter((s) => s.status === 'active');
  const liveInstall = async (slug: string, versionId: string): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: slug, name: `${slug} ${s.slice(-4)}` });
    await host.admin.activateScope(staff, tenant, s);
    await host.admin.bindScopeVersion(staff, tenant, s, versionId);
    return s;
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-person-install-'));
    host = new SqliteScopeHost({ dir });
    tenant = tenantId.parse(ulid());
    provisioned = [];
    configured = [];
    byVersion = false;
    provisionedIn = [];
    const inScript = (ref: string | null | undefined) => (ref ? {
      ...deployment, scriptRef: ref,
      provisionInstance: async (input: Parameters<typeof deployment.provisionInstance>[0]) => (provisionedIn.push(ref), deployment.provisionInstance(input)),
    } : undefined) as never;
    as = { person: { id: PERSON, verifiedEmail: 'owner@acme.test' } };
    const builder = async (): Promise<BuilderIdentity> => ({ actor: staff, tenantId: tenant, tenantSlug: 'acme', ...(as.person ? { person: as.person } : {}) });
    const deployment = {
      provisionInstance: async (input: { tenantId: string; scopeId: string; owner: string; ownerEmail?: string; config?: unknown }) => {
        provisioned.push(input);
        return { tenantId: input.tenantId, scopeId: input.scopeId, owner: input.owner, ownerAddressReserved: true };
      },
      configureInstance: async (input: { scopeId: string; entries: unknown }) => void configured.push({ scopeId: input.scopeId, entries: input.entries }),
    };
    allowed.mockReset().mockResolvedValue(true);
    makeApi = (access) => createControlPlaneApi({
      ...(access ? { appManagement: access } : {}),
      host,
      // Only the builder reader answers a request with no credential: every call here is the person's.
      authenticate: async (req) => (req.headers.get('x-substrat-dev-actor') ? UNSAFE_devPlatformActorAuth()(req) : null),
      authenticateBuilder: builder,
      authenticateTenantService: tenantTokenAuth(SECRET, service),
      tenantTokenSecret: SECRET,
      platformHostnameDomain: 'substrat.test',
      selectableModel: (id) => id === 'listed-model',
      verticals: { [TODO]: deployment, 'acme/people': deployment } as never,
      ...(byVersion ? {
        // An app with nothing served in place resolves to its prod version's own script.
        resolveVertical: async (slug: string) => {
          const prod = (await host.admin.listChannels(staff, slug)).find((ch) => ch.channel === 'prod');
          return inScript(prod && (await host.admin.getVersion(staff, prod.versionId))?.deploymentRef);
        },
        verticals: {},
        resolveVerticalVersion: async (_slug: string, id: string) => {
          return inScript((await host.admin.getVersion(staff, id))?.deploymentRef);
        },
      } : {}),
    });
    app = makeApi({ allowed });
    await host.admin.createTenant(staff, { id: tenant, slug: 'acme', name: 'Acme' });
    await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
    await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: PERSON, principal: owner, tenantId: tenant });
    await registerApp(TODO);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(['viewer', 'stranger', 'offline', 'missing binding'])(
    'refuses a %s on both routes before minting a credential or writing',
    async (reason) => {
      const current = await publish(TODO);
      const scope = await liveInstall(TODO, current);
      await host.admin.promoteVersion(staff, TODO, 'prod', await publish(TODO));
      const mint = vi.spyOn(tokens, 'mintTenantToken');
      const before = await host.admin.auditLog(staff);
      if (reason === 'missing binding') app = makeApi();
      if (reason === 'offline') allowed.mockRejectedValue(new Error('unreachable'));
      if (reason === 'viewer') allowed.mockResolvedValue(false);
      if (reason === 'stranger') as = { person: { id: 'unknown' } };
      const unavailable = reason === 'offline' || reason === 'missing binding';
      for (const response of [
        await install({ vertical: 'todo', config: { GREETING: 'hello' } }),
        await post(`/tenants/${tenant}/installs/${scope}/update`, {}),
      ]) {
        expect(response.status).toBe(unavailable ? 503 : 403);
        expect((await response.json() as { detail: string }).detail).toMatch(unavailable ? /try again/i : /app management/i);
      }
      expect(mint).not.toHaveBeenCalled();
      expect(await host.admin.auditLog(staff)).toEqual(before);
      expect(provisioned).toEqual([]);
      expect(configured).toEqual([]);
      expect(await installOf(TODO)).toMatchObject([{ id: scope, verticalVersionId: current }]);
    },
  );

  it('directs issuer setup to the dashboard before creating a scope or requesting credentials', async () => {
    const slug = TODO.replace('/todo', '/auth-server');
    const envSpec = ['ADMIN_EMAIL', 'ADMIN_PASSWORD'].map((key) => ({
      key, description: key, required: true, secret: key === 'ADMIN_PASSWORD',
    }));
    await registerApp(slug, { provides: ['oidc-issuer'], envSpec });
    await host.admin.promoteVersion(staff, slug, 'prod', await publish(slug, { envSpec }));
    for (const config of [{}, { ADMIN_EMAIL: as.person!.verifiedEmail, ADMIN_PASSWORD: 'test-password' }]) {
      const res = await install({ vertical: 'auth-server', config });
      expect(res.status).toBe(409);
      expect((await res.json() as { detail: string }).detail).toContain('install this issuer from the dashboard');
      expect(await host.admin.listScopes(staff, { tenantId: tenant, vertical: slug })).toEqual([]);
      expect(provisioned).toEqual([]);
      expect(configured).toEqual([]);
    }
  });

  it('installs the app the workspace owns at its prod version, with the owner seat reserved for the person’s verified address', async () => {
    const v = await publish(TODO);
    await host.admin.promoteVersion(staff, TODO, 'prod', v);
    // A bare name is the workspace's own app, as `substrat push --slug todo` registered it.
    const res = await install({ vertical: 'todo', config: { GREETING: 'hello' } });
    expect(res.status).toBe(201);
    const [scope] = await installOf(TODO);
    expect(await res.json()).toEqual({
      app_scope_id: scope!.id, name: 'Todo', vertical: TODO, hostname: 'todo-acme.global.substrat.test', status: 'active', ownerSeat: 'reserved', problems: [],
    });
    expect(scope).toMatchObject({ verticalVersionId: v });
    expect(provisioned).toEqual([expect.objectContaining({ scopeId: scope!.id, owner, ownerEmail: 'owner@acme.test' })]);
    // The settings reach the running install too: a deployment may take them only that way.
    expect(configured).toEqual([{ scopeId: scope!.id, entries: [{ key: 'GREETING', value: 'hello' }] }]);
    expect(await host.admin.resolveHostname('todo-acme.global.substrat.test')).toMatchObject({ tenantId: tenant, scopeId: scope!.id });
  });

  it.each([
    ['a push token, which is no person', () => void (as = {}), {}, 403, /push token/],
    ['an address the issuer did not verify', () => void (as = { person: { id: PERSON } }), {}, 409, /verified/],
    ['an app the workspace does not own', () => registerApp('other/todo', { ownerTenant: null, listed: true }), { vertical: 'other/todo' }, 404, /owns/],
    ['a required setting left empty', () => {}, { config: {} }, 400, /--config GREETING=/],
    ['a setting the app does not declare', () => {}, { config: { GREETING: 'hi', NOPE: 'x' } }, 400, /NOPE/],
    ['an issuer nobody could sign in at', () => {}, { config: { GREETING: 'hi', AUTH_PROVIDER: 'none' } }, 409, /--config AUTH_PROVIDER=oidc/],
    ['a people master for an app that takes none', () => {}, { peopleMaster: '01JZ0000000000000000000PM1' }, 400, /--people-master/],
  ])('refuses %s, and makes nothing', async (_what, arrange, body, status, detail) => {
    await host.admin.promoteVersion(staff, TODO, 'prod', await publish(TODO));
    await arrange();
    const res = await install({ vertical: TODO, config: { GREETING: 'hello' }, ...body });
    expect(res.status).toBe(status);
    expect(((await res.json()) as { detail: string }).detail).toMatch(detail);
    expect(provisioned).toEqual([]);
  });

  it.each(['blocked', 'supplied issuer', 'default issuer'])('refuses %s before the directory write', async (reason) => {
    const envSpec = reason === 'default issuer'
      ? SETTINGS.map((s) => s.key === 'OIDC_ISSUER' ? { ...s, default: 'invalid' } : s)
      : SETTINGS;
    await host.admin.promoteVersion(staff, TODO, 'prod', await publish(TODO, { envSpec }));
    if (reason === 'blocked') await host.admin.setVerticalInstallsBlocked(staff, TODO, true);
    const directory = vi.spyOn(TenantPlane.prototype, 'provisionScope');
    const grant = vi.spyOn(TenantPlane.prototype, 'grantEntitlement');
    const res = await install({ vertical: TODO, config: { GREETING: 'hello', ...(reason === 'supplied issuer' ? { OIDC_ISSUER: 'invalid' } : {}) } });
    expect(res.status).toBe(409);
    expect((await res.json() as { detail: string }).detail).toMatch(reason === 'blocked' ? /blocked/ : /issuer/);
    expect(directory).not.toHaveBeenCalled();
    expect(grant).not.toHaveBeenCalled();
  });

  it('a first install of an app that serves nothing in place comes up bound, over a plane that routes by version', async () => {
    const v = await publish(TODO);
    await host.admin.promoteVersion(staff, TODO, 'prod', v);
    byVersion = true;
    app = makeApi({ allowed });
    const res = await install({ vertical: TODO, config: { GREETING: 'hello' } });
    expect(res.status, await res.clone().text()).toBe(201);
    expect(await res.json()).toMatchObject({ hostname: 'todo-acme.global.substrat.test', status: 'active' });
    const [scope] = await installOf(TODO);
    expect(scope).toMatchObject({ verticalVersionId: v });
    expect(scope!.servingRef ?? null).toBeNull();
  });

  it('an install that was bound and did not come up is provisioned again in the script on its record', async () => {
    const first = await publish(TODO);
    await host.admin.promoteVersion(staff, TODO, 'prod', first);
    byVersion = true;
    app = makeApi({ allowed });
    vi.spyOn(TenantPlane.prototype, 'activateScope').mockRejectedValueOnce(new Error('the directory went away'));
    const request = { vertical: TODO, config: { GREETING: 'hello' } };
    expect((await install(request)).ok).toBe(false);
    const [home] = await host.admin.listScopes(staff, { tenantId: tenant, vertical: TODO });
    expect(home).toMatchObject({ status: 'provisioning', verticalVersionId: first });
    await host.admin.promoteVersion(staff, TODO, 'prod', await publish(TODO));
    // It finishes on the version it was seated in, which holds its data: moving it to prod is an update of its own.
    const retry = await install(request);
    expect(retry.status, await retry.clone().text()).toBe(201);
    expect(await installOf(TODO)).toMatchObject([{ id: home!.id, status: 'active', verticalVersionId: first }]);
    const ref = (await host.admin.getVersion(staff, first))!.deploymentRef;
    expect(provisionedIn).toEqual([ref, ref]);
  });

  it.each(['channel read', 'binding'])('a failed %s leaves the install provisioning, and the same request finishes it', async (failure) => {
    const version = await publish(TODO);
    await host.admin.promoteVersion(staff, TODO, 'prod', version);
    if (failure === 'binding') {
      vi.spyOn(TenantPlane.prototype, 'bindScopeVersion').mockRejectedValueOnce(new Error('binding failed'));
    } else {
      const read = TenantPlane.prototype.listChannels;
      const channels = vi.spyOn(TenantPlane.prototype, 'listChannels').mockImplementation(async function (this: TenantPlane, slug, mode) {
        if (provisioned.length === 0) return read.call(this, slug, mode);
        channels.mockRestore();
        if (mode === 'throw') throw new Error('read failed');
        return [];
      });
    }
    const request = { vertical: TODO, config: { GREETING: 'hello' } };
    expect((await install(request)).ok).toBe(false);
    const [home] = await host.admin.listScopes(staff, { tenantId: tenant, vertical: TODO });
    expect(home).toMatchObject({ status: 'provisioning', verticalVersionId: null });
    const retry = await install(request);
    expect(retry.status).toBe(201);
    expect(await retry.json()).toMatchObject({ app_scope_id: home!.id, ownerSeat: 'reserved', hostname: 'todo-acme.global.substrat.test', problems: [] });
    expect(await installOf(TODO)).toMatchObject([{ id: home!.id, verticalVersionId: version }]);
  });

  it('resumes an active home that has no version', async () => {
    const version = await publish(TODO);
    await host.admin.promoteVersion(staff, TODO, 'prod', version);
    const id = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: id, vertical: TODO, name: 'Todo', install: true } as never);
    await host.admin.activateScope(staff, tenant, id);
    const home = { id };
    const request = { vertical: TODO, config: { GREETING: 'hello' } };
    const people = vi.spyOn(TenantPlane.prototype, 'bindPeopleMaster');
    const contracts = vi.spyOn(TenantPlane.prototype, 'bindContracts');
    const update = await post(`/tenants/${tenant}/installs/${home!.id}/update`, {});
    expect(update.status).toBe(409);
    expect((await update.json() as { detail: string }).detail).toContain(`substrat install ${TODO}`);
    expect((await installOf(TODO))[0]?.verticalVersionId).toBeNull();
    const retry = await install(request);
    expect(retry.status).toBe(201);
    expect(await retry.json()).toMatchObject({ app_scope_id: home!.id, ownerSeat: 'unknown', hostname: 'todo-acme.global.substrat.test', problems: [] });
    expect(await installOf(TODO)).toMatchObject([{ id: home!.id, verticalVersionId: version }]);
    expect(provisioned).toEqual([]);
    expect(configured).toMatchObject([{ scopeId: home!.id }]);
    expect(people).toHaveBeenCalled();
    expect(contracts).toHaveBeenCalled();
  });

  it('finishes in place an install an earlier attempt left provisioning, and refuses a second once it is active', async () => {
    await host.admin.promoteVersion(staff, TODO, 'prod', await publish(TODO));
    const stuck = scopeId.parse(ulid());
    // As an attempt of this person's leaves it: its row names them.
    await host.attributed({ principal: owner, tenantId: tenant }).provisionScope(staff, { tenantId: tenant, scopeId: stuck, vertical: TODO, name: 'Desk', install: true } as never);

    const res = await install({ vertical: TODO, config: { GREETING: 'hello' } });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ app_scope_id: stuck, name: 'Desk', status: 'active' });
    expect(await host.admin.getScopeRecord(staff, tenant, stuck)).toMatchObject({ status: 'active' });

    const again = await install({ vertical: TODO, config: { GREETING: 'hello' } });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { detail: string }).detail).toContain(`substrat update ${stuck}`);
  });

  it('validates sign-in and delivers settings from prod despite an unpromoted push', async () => {
    const prod = await publish(TODO);
    await host.admin.promoteVersion(staff, TODO, 'prod', prod);
    const envSpec = [{ key: 'OTHER', description: 'another setting', required: true }];
    await registerApp(TODO, { envSpec, requires: ['oidc-issuer'] });
    await publish(TODO, { envSpec, requires: ['oidc-issuer'] });
    expect((await install({ vertical: TODO, config: { OTHER: 'later' } })).status).toBe(400);
    const res = await install({ vertical: TODO, config: { GREETING: 'hello' } });
    expect(res.status).toBe(201);
    expect(provisioned[0]?.config).toEqual({ GREETING: 'hello' });
    expect(configured[0]?.entries).toEqual([{ key: 'GREETING', value: 'hello' }]);
    expect((await installOf(TODO))[0]?.verticalVersionId).toBe(prod);
  });

  it('leaves the install retryable if prod changes between validation and binding', async () => {
    await host.admin.promoteVersion(staff, TODO, 'prod', await publish(TODO));
    const next = await publish(TODO);
    const provision = TenantPlane.prototype.provisionInstance;
    vi.spyOn(TenantPlane.prototype, 'provisionInstance').mockImplementationOnce(async function (this: TenantPlane, ...args) {
      const made = await provision.apply(this, args);
      await host.admin.promoteVersion(staff, TODO, 'prod', next);
      return made;
    });
    const request = { vertical: TODO, config: { GREETING: 'hello' } };
    const res = await install(request);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ detail: expect.stringMatching(/prod version changed/i) });
    expect(await installOf(TODO)).toEqual([]);
    expect((await install(request)).status).toBe(201);
    expect((await installOf(TODO))[0]?.verticalVersionId).toBe(next);
  });

  it('refuses an update without prod and leaves a directly bound version alone', async () => {
    const version = await publish(TODO);
    const id = await liveInstall(TODO, version);
    const channels = vi.spyOn(TenantPlane.prototype, 'listChannels');
    const res = await post(`/tenants/${tenant}/installs/${id}/update`, {});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ detail: expect.stringMatching(/promote.*prod/i) });
    expect(channels).toHaveBeenCalledWith(TODO, 'throw');
    expect((await installOf(TODO))[0]?.verticalVersionId).toBe(version);
  });

  it('refuses an app with no prod version', async () => {
    await publish(TODO);
    const res = await install({ vertical: TODO, config: { GREETING: 'hello' } });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { detail: string }).detail).toMatch(/prod/);
  });

  it('refuses a failed choice check before provisioning and allows a corrected retry', async () => {
    await host.admin.promoteVersion(staff, TODO, 'prod', await publish(TODO));
    const read = TenantPlane.prototype.installPreflight;
    vi.spyOn(TenantPlane.prototype, 'installPreflight')
      .mockImplementationOnce(read)
      .mockRejectedValueOnce(new ControlPlaneError(503, 'preflight unavailable'));
    const request = { vertical: TODO, config: { GREETING: 'hello' } };
    expect((await install({ ...request, host: ulid() })).status).toBe(503);
    expect(provisioned).toEqual([]);
    expect(await installOf(TODO)).toEqual([]);
    expect((await install(request)).status).toBe(201);
  });

  it('retries a missing surface after a transient bind failure even when prod is current', async () => {
    await host.admin.promoteVersion(staff, TODO, 'prod', await publish(TODO));
    const installed = await install({ vertical: TODO, config: { GREETING: 'hello' } });
    const { app_scope_id } = await installed.json() as { app_scope_id: ScopeId };
    const surfaces = [{ name: 'app', label: 'App' }, { name: 'admin', label: 'Admin' }];
    await registerApp(TODO, { surfaces });
    await host.admin.promoteVersion(staff, TODO, 'prod', await publish(TODO, { surfaces }));
    const bind = vi.spyOn(TenantPlane.prototype, 'bindHostname').mockRejectedValueOnce(new Error('temporary failure'));
    const update = () => post(`/tenants/${tenant}/installs/${app_scope_id}/update`, {});
    expect(await (await update()).json()).toMatchObject({ updated: true });
    expect(bind).toHaveBeenCalledTimes(1);
    expect(await (await update()).json()).toMatchObject({ updated: false });
    expect(bind).toHaveBeenCalledTimes(2);
    expect(await host.admin.resolveHostname('todo-acme-admin.global.substrat.test')).toMatchObject({ scopeId: app_scope_id });
    await update();
    expect(bind).toHaveBeenCalledTimes(2);
  });

  it('refuses to guess which install a dependent takes its people from, naming the flag and the candidates, then installs with it', async () => {
    await registerApp('acme/people', { name: 'People', envSpec: [] });
    const master = await publish('acme/people');
    const [a, b] = [await liveInstall('acme/people', master), await liveInstall('acme/people', master)];
    await host.admin.promoteVersion(staff, TODO, 'prod', await publish(TODO, { calls: ['people'], people: { master: 'people' } }));

    const refused = await install({ vertical: TODO, config: { GREETING: 'hello' } });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      reason: 'choice_needed', field: 'peopleMaster', detail: expect.stringContaining('--people-master'),
      candidates: expect.arrayContaining([expect.objectContaining({ scopeId: a }), expect.objectContaining({ scopeId: b })]),
    });
    expect(provisioned).toEqual([]);

    const res = await install({ vertical: TODO, config: { GREETING: 'hello' }, peopleMaster: b });
    expect(res.status).toBe(201);
    const { app_scope_id } = (await res.json()) as { app_scope_id: ScopeId };
    expect(await host.admin.peerBinding(staff, tenant, app_scope_id, 'acme/people')).toMatchObject({ targetScopeId: b });
  });

  it('a permitted person can install and update until access is removed', async () => {
    const v1 = await publish(TODO);
    await host.admin.promoteVersion(staff, TODO, 'prod', v1);
    const { app_scope_id } = (await (await install({ vertical: TODO, config: { GREETING: 'hello' } })).json()) as { app_scope_id: ScopeId };
    const v2 = await publish(TODO);
    await host.admin.promoteVersion(staff, TODO, 'prod', v2);

    const update = () => post(`/tenants/${tenant}/installs/${app_scope_id}/update`, {});
    const moved = await update();
    expect(moved.status).toBe(200);
    const label = (id: string) => `1.0.${id.toLowerCase()}`;
    expect(await moved.json()).toEqual({
      app_scope_id, updated: true, version: label(v2), previousVersion: label(v1), hostname: 'todo-acme.global.substrat.test',
    });
    expect(await host.admin.getScopeRecord(staff, tenant, app_scope_id)).toMatchObject({ verticalVersionId: v2 });
    expect(await (await update()).json()).toMatchObject({ updated: false, version: label(v2) });
    expect(allowed.mock.calls).toEqual(Array(3).fill([tenant, PERSON]));
    allowed.mockResolvedValue(false);
    const mint = vi.spyOn(tokens, 'mintTenantToken');
    expect((await update()).status).toBe(403);
    expect((await install({ vertical: TODO })).status).toBe(403);
    expect(mint).not.toHaveBeenCalled();
  });

  it('refuses an update that would break another install’s imports, with the listing a promote is refused with', async () => {
    const TYPE = 'todo.item-done';
    const registry = (extra: object) => ({ registry: { permissions: [], roles: [], entityGrants: [], ...extra } });
    const v1 = await publish(TODO, registry({ exports: [{ type: TYPE, schemaVersion: 1, readPermission: 'todo:read', declaredBy: ['@test/x'] }] }));
    await host.admin.promoteVersion(staff, TODO, 'prod', v1);
    const { app_scope_id } = (await (await install({ vertical: TODO, config: { GREETING: 'hello' } })).json()) as { app_scope_id: ScopeId };
    await registerApp('acme/desk', { name: 'Desk', envSpec: [] });
    await liveInstall('acme/desk', await publish('acme/desk', registry({ imports: [{ from: TODO, type: TYPE, schemaVersion: 1, declaredBy: ['@test/y'] }] })));
    // The promote is acknowledged, as `substrat promote` asks: it moves the channel, not the install.
    await host.admin.promoteVersion(staff, TODO, 'prod', await publish(TODO, registry({})), { exportBreak: true });

    const res = await post(`/tenants/${tenant}/installs/${app_scope_id}/update`, {});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ exportBreaks: { affected: [expect.objectContaining({ type: TYPE })] } });
    expect(await host.admin.getScopeRecord(staff, tenant, app_scope_id)).toMatchObject({ verticalVersionId: v1 });
  });
});
