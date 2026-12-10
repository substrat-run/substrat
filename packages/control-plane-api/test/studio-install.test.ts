import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import {
  STUDIO_BUILDER_CONTRACT,
  STUDIO_BUILDER_MEMBER,
  appContractsOf,
  migrationDigestOf,
  platformActorId,
  scopeId,
  studioBuilderInput,
  studioBuilderOutput,
  tenantId,
  z,
  type ScopeId,
  type ScopeSignIn,
  type StudioInstallRequest,
  type TenantId,
} from '@substrat-run/contracts';
import {
  SERVICE_TOKEN_HEADER,
  mintTenantToken,
  stableDeploymentRefFor,
  studioInstallFor,
  tenantTokenAuth,
  UNSAFE_devPlatformActorAuth,
  type StudioInstallDeps,
  type VerticalClient,
} from '../src/index.js';

/**
 * D-94: a store owner, whom the host app lets build for their store, confirms the install of a plugin
 * built for it. Over a real directory and this control plane's own routes as the holding tenant; the
 * K-67 record, the app's answer, the auth-server and the plugin's deployment are fakes. The store is a child scope of
 * the host app's home scope.
 */
const ISSUER = 'https://login.acme.test';
const SECRET = 'studio-install-tenant-secret';
const HOOKS = '@acme/shop.hooks@1';
const hook = { input: z.object({ orderId: z.string() }), output: z.object({ ok: z.boolean() }) };
const SHOP = 'acme/shop';
const PLUGIN = 'acme/stickers';
const AUTH = 'team-auth';

const shopModel = appContractsOf(
  { 'shop/on-order': hook, 'shop/may-build': { input: studioBuilderInput, output: studioBuilderOutput } },
  {
    offers: {
      [HOOKS]: { operations: { onOrder: 'shop/on-order' } },
      [STUDIO_BUILDER_CONTRACT]: { operations: { [STUDIO_BUILDER_MEMBER]: 'shop/may-build' } },
    },
  },
);
const pluginModel = appContractsOf({}, { plugin: true, uses: { [HOOKS]: { operations: { onOrder: hook } } } });

describe('a store owner’s install of a plugin built for their store (D-94)', () => {
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse('01JZ00000000000000000000SV');
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let tenant: TenantId;
  let home: ScopeId;
  let store: ScopeId;
  let otherStore: ScopeId;
  /** The app's answer now: what it says, or that it does not answer. */
  let answer: () => Promise<unknown>;
  let asked: number;
  let provisioned: { scopeId: string; owner: string; ownerEmail?: string }[];
  let provisionFails: boolean;
  let deps: StudioInstallDeps;
  let login: ScopeId;
  let records: Map<ScopeId, ScopeSignIn>;
  /** What the auth-server was asked for, what it was delivered, and what the plugin was. */
  let ensured: Record<string, unknown>[];
  let toIssuer: { key: string }[];
  let toPlugin: { key: string; value: string }[];
  let removed: number;
  let takesConfig: boolean;

  const publish = async (slug: string, version: string, model: unknown) => {
    const id = ulid();
    const migration = await migrationDigestOf({ doClasses: ['ScopeDO'], migrations: [] });
    await host.admin.publishVersion(staff, {
      id, verticalSlug: slug, version, manifestDigest: `m-${id}`, permissionDigest: `p-${id}`, migrationDigest: migration,
      deploymentRef: `${slug.replace('/', '-')}-${id.toLowerCase()}`, manifestJson: JSON.stringify({
        version, entry: 'worker.js', compatibilityDate: '2026-06-01', doClasses: ['ScopeDO'], bindings: [], migrations: [], calls: [],
        digests: { manifest: `m-${id}`, permission: `p-${id}`, migration },
        model: { entities: {}, ...(model as object) },
      }),
    });
    return id;
  };
  const asTenant = async (path: string, init: RequestInit = {}) =>
    app.request(path, { ...init, headers: { 'content-type': 'application/json', [SERVICE_TOKEN_HEADER]: await mintTenantToken(SECRET, { tenantId: tenant }) } });
  const grant = async (key: string) => expect((await asTenant(`/tenants/${tenant}/entitlements/${key}`, { method: 'PUT' })).status).toBeLessThan(300);
  const request = (versionId: string, over: Partial<StudioInstallRequest> = {}): StudioInstallRequest => ({
    issuer: ISSUER, sub: 'owner-1', verifiedEmail: 'owner@corner.test', scopeId: store, vertical: PLUGIN, versionId, ...over,
  });
  const install = (versionId: string, over: Partial<StudioInstallRequest> = {}) => studioInstallFor(deps, tenant, request(versionId, over));
  /** Read the review, then confirm it: what the studio does. */
  const confirm = async (versionId: string, over: Partial<StudioInstallRequest> = {}) => {
    const read = await install(versionId, over);
    if (read.outcome !== 'review') throw new Error('installed without a confirmation');
    return install(versionId, { ...over, review: read.confirm });
  };
  const held = async () => (await host.admin.listEntitlements(staff, tenant)).map((e) => e.entitlementKey).sort();
  const status = (e: unknown) => (e as { status?: number }).status;
  const installs = async () => (await host.admin.listScopes(staff, { tenantId: tenant, vertical: PLUGIN })).filter((s) => s.status !== 'archived');

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-studio-install-'));
    host = new SqliteScopeHost({
      dir,
      permissions: { modules: [], scopeTypes: [{ name: 'home', modules: [], children: ['store'] }, { name: 'store', modules: [], accepts: ['parent'] }] },
    });
    tenant = tenantId.parse(ulid());
    [home, store, otherStore] = [scopeId.parse(ulid()), scopeId.parse(ulid()), scopeId.parse(ulid())];
    answer = async () => ({ allowed: true });
    asked = 0;
    provisioned = [];
    provisionFails = false;
    [ensured, toIssuer, toPlugin, removed, takesConfig] = [[], [], [], 0, true];
    login = scopeId.parse(ulid());
    records = new Map([[home, { issuer: ISSUER, clientId: 'shop-client' }]]);
    const issuerClient = {
      ensureManagedClient: async (input: Record<string, unknown>) => {
        ensured.push(input);
        return { clientId: 'plugin-client', clientSecret: `s-${ensured.length}`, registered: ensured.length === 1 };
      },
      removeManagedClient: async () => void removed++,
      pauseManagedClient: async () => ({ clientId: 'plugin-client' }),
      configureInstance: async (input: { entries: { key: string }[] }) => void toIssuer.push(...input.entries),
    } as unknown as VerticalClient;
    const pluginClient = {
      configureInstance: async (input: { entries: { key: string; value: string }[] }) => {
        if (!takesConfig) throw new ControlPlaneError(501, 'no live configuration');
        toPlugin.push(...input.entries);
      },
    } as unknown as VerticalClient;
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(SECRET, service),
      tenantTokenSecret: SECRET,
      verticals: {
        [AUTH]: issuerClient,
        [PLUGIN]: {
          provisionInstance: async (input: { tenantId: string; scopeId: string; owner: string; ownerEmail?: string }) => {
            provisioned.push(input);
            if (provisionFails) throw new Error('the deployment stopped half way');
            return { tenantId: input.tenantId, scopeId: input.scopeId, owner: input.owner, ownerAddressReserved: true };
          },
        },
      } as never,
    });
    await host.admin.createTenant(staff, { id: tenant, slug: 'acme', name: 'Acme' });
    await host.admin.registerVertical(staff, { slug: SHOP, name: 'Shop', source: 'cli', ownerTenant: tenant });
    const shop = await publish(SHOP, '1.0.0', shopModel);
    await host.admin.setVerticalServing(staff, SHOP, { ref: stableDeploymentRefFor(SHOP), versionId: shop, doClasses: ['ScopeDO'], migrationTag: 'v1' });
    const scope = async (id: ScopeId, parent?: ScopeId) => {
      await host.provisionScope(staff, { tenantId: tenant, scopeId: id, vertical: SHOP, ...(parent ? { scopeType: 'store', parentScopeId: parent } : {}) });
      await host.admin.activateScope(staff, tenant, id);
      await host.admin.bindScopeVersion(staff, tenant, id, shop);
    };
    await scope(home);
    await scope(store, home);
    await scope(otherStore, home);
    await host.admin.registerVertical(staff, { slug: AUTH, name: 'Team Auth', source: 'builtin', provides: ['oidc-issuer'] });
    await host.provisionScope(staff, { tenantId: tenant, scopeId: login, vertical: AUTH });
    await host.admin.activateScope(staff, tenant, login);
    await host.admin.bindHostname(staff, { hostname: 'login.acme.test', tenantId: tenant, scopeId: login, surface: 'app', region: null, canonical: true });
    await host.admin.setHostnameStatus(staff, 'login.acme.test', 'active');
    await host.admin.registerVertical(staff, { slug: PLUGIN, name: 'Stickers', source: 'cli', ownerTenant: tenant, builtForScope: store });
    const recording: Partial<typeof host.admin> = {
      scopeSignIn: async (_a, _t, s) => records.get(s) ?? null,
      beginScopeSignIn: async () => 'hold',
      recordScopeSignIn: async (_a, _t, s, signIn) => void (signIn ? records.set(s, signIn) : records.delete(s)),
    };
    const admin = new Proxy(host.admin, { get: (target, key, self) => Reflect.get(key in recording ? recording : target, key, key in recording ? recording : self) });
    deps = {
      admin, actor: service,
      hostnameDomain: 'substrat.test',
      recordSignIns: true,
      resolveVerticalForScope: async (s) => (s.vertical === AUTH ? issuerClient : s.vertical === PLUGIN ? pluginClient : undefined),
      ask: async () => {
        asked++;
        return answer();
      },
      asTenant: async (t, path, init) =>
        app.request(path, { ...init, headers: { 'content-type': 'application/json', [SERVICE_TOKEN_HEADER]: await mintTenantToken(SECRET, { tenantId: t }) } }),
    };
  });
  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers the review first, then installs the confirmed version, bound to the store, with the person as its owner', async () => {
    const v = await publish(PLUGIN, '1.0.0', pluginModel);
    const read = await install(v);
    expect(read).toMatchObject({ outcome: 'review', review: { vertical: PLUGIN, version: { versionId: v } }, confirm: { entitlements: [] } });
    expect(await installs()).toEqual([]);

    const done = await confirm(v);
    const [plugin] = await installs();
    const hostname = 'acme-stickers.global.substrat.test';
    expect(done).toEqual({ outcome: 'installed', scopeId: plugin!.id, versionId: v, seated: 'pending', hostname, signsIn: true });
    expect(plugin).toMatchObject({ status: 'active', verticalVersionId: v, parentScopeId: null });
    expect(provisioned).toEqual([expect.objectContaining({ scopeId: plugin!.id, ownerEmail: 'owner@corner.test' })]);
    expect(await host.admin.peerBinding(staff, tenant, plugin!.id, SHOP)).toMatchObject({ targetScopeId: store, contracts: [HOOKS] });
    expect(await host.admin.resolvePeerInstance(tenant, plugin!.id, SHOP)).toMatchObject({ outcome: 'resolved', instance: { scopeId: store } });
    // Who confirmed what, in the holding tenant's log, under the scope it was confirmed for.
    expect(await host.admin.auditLog(staff, { action: ['confirmStudioInstall'], tenantId: tenant })).toEqual([
      expect.objectContaining({ scopeId: store, vertical: PLUGIN, after: expect.objectContaining({ versionId: v, installScopeId: plugin!.id, issuer: ISSUER, sub: 'owner-1' }) }),
    ]);
    // Asked on every call: the two reads and the confirmation.
    expect(asked).toBe(3);
  });

  it("opens the plugin at an address of its own, signed in to where the store is, beside the tenant's other places", async () => {
    const v = await publish(PLUGIN, '1.0.0', pluginModel);
    const { scopeId: plugin } = (await confirm(v)) as { scopeId: ScopeId };
    const hostname = 'acme-stickers.global.substrat.test';
    expect(await host.admin.resolveHostname(hostname)).toMatchObject({ tenantId: tenant, scopeId: plugin });
    // The client is the plugin's own, at the auth-server the store's home scope signs in at.
    expect(ensured).toEqual([
      { tenantId: tenant, scopeId: login, appTenantId: tenant, appScopeId: plugin, hostname, clientName: 'Stickers', place: 'Stickers' },
    ]);
    expect(toPlugin.map((e) => e.key)).toEqual(['substrat:auth', 'substrat:auth:shared-issuer']);
    expect(JSON.parse(toPlugin[0]!.value)).toEqual({ mode: 'oidc', issuer: ISSUER, clientId: 'plugin-client', clientSecret: 's-1' });
    // The tenant's set of places is not delivered: it would drop the ones already listed.
    expect(toIssuer.map((e) => e.key)).toEqual([`substrat:redirects:${plugin}`]);

    // The tenant chose another sign-in for it since. A newer version keeps that one, and the address.
    records.set(plugin, { issuer: 'https://elsewhere.test', clientId: 'chosen' });
    const next = await publish(PLUGIN, '1.1.0', pluginModel);
    expect(await confirm(next)).toMatchObject({ outcome: 'installed', hostname, signsIn: true });
    expect(ensured).toHaveLength(1);
    expect(records.get(plugin)).toEqual({ issuer: 'https://elsewhere.test', clientId: 'chosen' });
  });

  it('installs a plugin that takes no sign-in, or where the platform binds no address, and says so', async () => {
    const v = await publish(PLUGIN, '1.0.0', pluginModel);
    takesConfig = false;
    expect(await confirm(v)).toMatchObject({ outcome: 'installed', signsIn: false, hostname: 'acme-stickers.global.substrat.test' });
    // The client made for it is gone again, and nothing was said of it at the auth-server.
    expect([removed, toIssuer]).toEqual([1, []]);

    deps = { ...deps, hostnameDomain: undefined };
    ensured = [];
    const next = await publish(PLUGIN, '1.1.0', pluginModel);
    expect(await confirm(next)).toMatchObject({ outcome: 'installed', signsIn: false, hostname: null });
    expect(ensured).toEqual([]);
  });

  it('makes nothing when the auth-server cannot be reached', async () => {
    const v = await publish(PLUGIN, '1.0.0', pluginModel);
    const resolve = deps.resolveVerticalForScope;
    deps = { ...deps, resolveVerticalForScope: async (s) => (s.vertical === AUTH ? undefined : resolve(s)) };
    expect(await confirm(v).catch(status)).toBe(503);
    expect(await installs()).toEqual([]);
    expect(await host.admin.auditLog(staff, { action: ['confirmStudioInstall'], tenantId: tenant })).toEqual([]);
  });

  it('asks again for a version the person did not confirm, and moves the install once they do', async () => {
    const first = await publish(PLUGIN, '1.0.0', pluginModel);
    const read = await install(first);
    const done = await confirm(first);
    const second = await publish(PLUGIN, '1.1.0', pluginModel);
    const earlier = read.outcome === 'review' ? read.confirm : undefined;
    const again = await install(second, { review: earlier });
    expect(again).toMatchObject({ outcome: 'review', review: { version: { versionId: second } }, replaces: { version: { versionId: first } }, confirm: { entitlements: [] } });
    expect((await installs()).map((s) => s.verticalVersionId)).toEqual([first]);

    expect(await confirm(second)).toMatchObject({ outcome: 'installed', scopeId: (done as { scopeId: string }).scopeId, versionId: second });
    expect((await installs()).map((s) => s.verticalVersionId)).toEqual([second]);
    expect(provisioned).toHaveLength(1);

    // A confirmation read over a version that is no longer the live one asks again, too.
    const third = await publish(PLUGIN, '1.2.0', pluginModel);
    const stale = again.outcome === 'review' ? { ...again.confirm } : undefined;
    const now = await install(third);
    if (now.outcome !== 'review' || !stale) throw new Error('installed without a confirmation');
    for (const review of [{ ...now.confirm, promote: stale.promote }, { ...now.confirm, digest: stale.digest }]) {
      expect(await install(third, { review })).toMatchObject({ outcome: 'review' });
    }
    expect((await installs()).map((s) => s.verticalVersionId)).toEqual([second]);
  });

  it('installs nothing when the app says no, does not answer, or says something else', async () => {
    const v = await publish(PLUGIN, '1.0.0', pluginModel);
    const read = await install(v);
    const review = read.outcome === 'review' ? read.confirm : undefined;
    const refusedWith = async (next: () => Promise<unknown>) => {
      answer = next;
      return install(v, { review }).then(() => 'installed', status);
    };
    expect(await refusedWith(async () => ({ allowed: false }))).toBe(403);
    expect(await refusedWith(async () => 'yes')).toBe(502);
    answer = async () => { throw new Error('no answer'); };
    await expect(install(v, { review })).rejects.toThrow('no answer');
    expect(await installs()).toEqual([]);
    expect(await host.admin.auditLog(staff, { action: ['confirmStudioInstall'], tenantId: tenant })).toEqual([]);
  });

  it('knows no app but one built for that scope, and takes no version whose uses the app no longer offers or a person without a verified address', async () => {
    const v = await publish(PLUGIN, '1.0.0', pluginModel);
    expect(await install(v, { scopeId: otherStore }).catch(status)).toBe(404);
    expect(await install(v, { vertical: SHOP }).catch(status)).toBe(404);
    expect(await install('v-unknown').catch(status)).toBe(404);
    expect(await confirm(v, { verifiedEmail: null }).catch(status)).toBe(409);
    const odd = await publish(PLUGIN, '2.0.0', appContractsOf({}, { plugin: true, uses: { '@acme/shop.other@1': { operations: { onOrder: hook } } } }));
    expect(await confirm(odd).catch(status)).toBe(409);
    expect(await installs()).toEqual([]);
  });

  it('adds the plugin’s own name to the tenant and no other entitlement: the review names what else it lacks, and the workspace’s owner adds it first', async () => {
    const v = await publish(PLUGIN, '1.0.0', pluginModel);
    const read = await install(v);
    if (read.outcome !== 'review') throw new Error('installed without a confirmation');
    // The keys are the app's, so a push of any version rewrites them under an unchanged review.
    await host.admin.registerVertical(staff, { slug: PLUGIN, name: 'Stickers', source: 'cli', ownerTenant: tenant, entitlements: ['invoicing', 'stickers'] });
    const more = await install(v, { review: read.confirm });
    expect(more).toMatchObject({ outcome: 'review', confirm: { digest: read.confirm.digest, entitlements: ['invoicing'] } });
    if (more.outcome !== 'review') return;
    expect(await install(v, { review: more.confirm }).catch(status)).toBe(409);
    expect(await installs()).toEqual([]);
    expect(await held()).toEqual([]);
    expect(await host.admin.auditLog(staff, { action: ['confirmStudioInstall'], tenantId: tenant })).toEqual([]);

    await grant('invoicing');
    expect(await confirm(v)).toMatchObject({ outcome: 'installed' });
    expect(await held()).toEqual(['invoicing', 'stickers']);
  });

  it('waits for the workspace’s owner when the plugin goes by the name of an engine, of an app it could install, or of one it owns or runs', async () => {
    await host.admin.registerVertical(staff, { slug: 'mail', name: 'Mail', source: 'cli', listed: true });
    await host.admin.registerVertical(staff, { slug: 'maker/till', name: 'Till', source: 'cli' });
    await host.provisionScope(staff, { tenantId: tenant, scopeId: scopeId.parse(ulid()), vertical: 'maker/till' });
    await host.admin.registerVertical(staff, { slug: 'desk', name: 'Desk', source: 'cli', ownerTenant: tenant });
    for (const name of ['invoicing', 'mail', 'till', 'desk']) {
      const slug = `acme/${name}`;
      await host.admin.registerVertical(staff, { slug, name, source: 'cli', ownerTenant: tenant, builtForScope: store });
      const v = await publish(slug, '1.0.0', pluginModel);
      expect(await install(v, { vertical: slug }), name).toMatchObject({ outcome: 'review', confirm: { entitlements: [name] } });
    }
  });

  it('finishes an install that stopped half way, on the same scope and with the same owner', async () => {
    const v = await publish(PLUGIN, '1.0.0', pluginModel);
    provisionFails = true;
    await expect(confirm(v)).rejects.toBeDefined();
    const [half] = await installs();
    expect(half!.status).toBe('provisioning');
    provisionFails = false;
    expect(await confirm(v)).toMatchObject({ outcome: 'installed', scopeId: half!.id });
    expect((await installs()).map((s) => [s.id, s.status])).toEqual([[half!.id, 'active']]);
    expect(new Set(provisioned.map((p) => p.owner)).size).toBe(1);
  });

  it('leaves the plugin to the tenant that holds the store: it sees, disables and removes it, and a confirmation undoes neither (D-80)', async () => {
    const v = await publish(PLUGIN, '1.0.0', pluginModel);
    const done = (await confirm(v)) as { scopeId: ScopeId };
    const listed = (await (await asTenant(`/scopes?tenantId=${tenant}`)).json()) as { entries: { id: string; vertical: string }[] };
    expect(listed.entries).toContainEqual(expect.objectContaining({ id: done.scopeId, vertical: PLUGIN }));
    expect((await asTenant(`/tenants/${tenant}/scopes/${done.scopeId}/suspend`, { method: 'POST' })).status).toBeLessThan(300);
    const next = await publish(PLUGIN, '1.1.0', pluginModel);
    expect(await confirm(next).catch(status)).toBe(409);
    expect((await installs()).map((s) => [s.status, s.verticalVersionId])).toEqual([['suspended', v]]);
    // Refused before anything moved: what the plugin serves is still the version the tenant disabled.
    expect((await host.admin.listChannels(staff, PLUGIN)).map((c) => c.versionId)).toEqual([v]);
    expect((await asTenant(`/tenants/${tenant}/scopes/${done.scopeId}/archive`, { method: 'POST' })).status).toBeLessThan(300);
    expect(await installs()).toEqual([]);
    // Once removed it comes back only as an install the workspace makes, which the person's next version goes to.
    expect(await install(next).catch(status)).toBe(409);
    // An id that lists before the removed one's, so which of the two is live is what decides.
    const again = scopeId.parse(`00${ulid().slice(2)}`);
    await host.provisionScope(staff, { tenantId: tenant, scopeId: again, vertical: PLUGIN });
    await host.admin.activateScope(staff, tenant, again);
    expect(await confirm(next)).toMatchObject({ outcome: 'installed', scopeId: again, versionId: next });
  });
});
