/**
 * SPIKE (D-80, target §1 "Any tenant may own apps"). Not for merge: spikes/any-tenant-owns/README.md
 * cites the commit that holds this.
 *
 * What in the registry, push and billing assumes the owner is a team signed up on the dashboard (or
 * the platform)? Drives the real control-plane API on the SQLite host with a MANAGED tenant (one a
 * manager provisioned, `provisionedByTenant`) as the owner, and prints what each step answered.
 */
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import {
  PLATFORM_IDENTITY_PROVIDER,
  entitlementNamespaceRefusal,
  platformActorId,
  principalId,
  tenantId,
} from '@substrat-run/contracts';
import {
  firstBuilderAuth,
  mintPushToken,
  pushActorFor,
  pushTokenBuilderAuth,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
} from '../src/index.js';

const log = (line: string) => console.log(`[d80] ${line}`);

describe('SPIKE D-80: a managed tenant as an app owner', () => {
  const TENANT_SECRET = 'spike-tenant-token-secret';
  const PUSH_SECRET = 'spike-push-token-secret';
  const staff = platformActorId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const manager = tenantId.parse(ulid());
  const managed = tenantId.parse(ulid());
  const json = { 'content-type': 'application/json' };

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const tokenFor = async (tenant: string) => {
    const res = await app.request('/tenant-tokens', { method: 'POST', headers: asStaff, body: JSON.stringify({ tenantId: tenant }) });
    return { [SERVICE_TOKEN_HEADER]: ((await res.json()) as { token: string }).token, ...json };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-d80-spike-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      authenticateBuilder: firstBuilderAuth(pushTokenBuilderAuth(PUSH_SECRET)),
      tenantTokenSecret: TENANT_SECRET,
      pushTokenSecret: PUSH_SECRET,
    });
    // A manager signed up as a team; the tenant it provisioned carries `provisionedByTenant`.
    await host.admin.createTenant(staff, { id: manager, slug: 'acme', name: 'Acme back office' });
    await host.admin.createTenant(staff, { id: managed, slug: 'tenant-a', name: 'Tenant A', provisionedByTenant: manager });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('registry and push: a managed tenant can own an app once it has a builder principal', async () => {
    const t = await host.admin.getTenant(staff, managed);
    log(`managed tenant: provisionedByTenant=${t?.provisionedByTenant === manager ? 'the manager' : String(t?.provisionedByTenant)}`);

    // 1. A push token for the managed tenant: the staff mint checks only that the tenant exists.
    const minted = await app.request('/push-tokens', { method: 'POST', headers: asStaff, body: JSON.stringify({ tenantId: managed }) });
    log(`POST /push-tokens for the managed tenant (staff): ${minted.status}`);
    expect(minted.status).toBe(201);
    const asManagedBuilder = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, ...json };

    // 2. It claims and registers an app under its own prefix.
    const reg = await app.request('/verticals', {
      method: 'POST',
      headers: asManagedBuilder,
      body: JSON.stringify({ slug: 'field-notes', name: 'Field notes', source: 'cli' }),
    });
    const body = (await reg.json()) as { slug?: string; ownerTenant?: string };
    log(`POST /verticals as the managed tenant's builder: ${reg.status}, slug ${body.slug}, owner ${body.ownerTenant === managed ? 'the managed tenant' : String(body.ownerTenant)}`);
    expect(reg.status).toBeLessThan(300);
    const slug = body.slug!;

    // 3. The owner history names it, the period open.
    const owners = await app.request(`/verticals/${encodeURIComponent(slug)}/owners`, { headers: asStaff });
    const periods = ((await owners.json()) as { owners: { owner: string | null; until: string | null }[] }).owners;
    log(`GET /verticals/:slug/owners: ${periods.map((p) => `${p.owner === managed ? 'managed' : p.owner}${p.until ? '' : ' (open)'}`).join(', ')}`);
    expect(periods).toMatchObject([{ owner: managed, until: null }]);

    // 4. Its own dashboard credential sees it; the manager's does not, and cannot ask for it.
    const asManaged = await tokenFor(managed);
    const asManager = await tokenFor(manager);
    const mine = await app.request(`/verticals?ownerTenant=${managed}`, { headers: asManaged });
    const mineSlugs = ((await mine.json()) as { entries?: { slug: string }[] }).entries?.map((v) => v.slug) ?? [];
    const theirs = await app.request(`/verticals?ownerTenant=${managed}`, { headers: asManager });
    const theirsBody = theirs.ok ? (((await theirs.json()) as { entries?: { slug: string }[] }).entries?.map((v) => v.slug) ?? []) : await theirs.text();
    log(`GET /verticals?ownerTenant=managed as the managed tenant: ${mine.status} ${JSON.stringify(mineSlugs)}; as the manager: ${theirs.status} ${JSON.stringify(theirsBody)}`);
    const managerOwn = await app.request(`/verticals?ownerTenant=${manager}`, { headers: asManager });
    const managerOwnSlugs = ((await managerOwn.json()) as { entries?: { slug: string }[] }).entries?.map((v) => v.slug) ?? [];
    log(`GET /verticals?ownerTenant=manager as the manager: ${managerOwn.status} ${JSON.stringify(managerOwnSlugs)}`);

    // 5. The manager's builder cannot push to it (a host never co-owns, and here cannot).
    const managerPush = await mintPushToken(PUSH_SECRET, { actor: await pushActorFor(manager), tenantId: manager, tenantSlug: 'acme' });
    const steal = await app.request('/verticals', {
      method: 'POST',
      headers: { [SERVICE_TOKEN_HEADER]: managerPush, ...json },
      body: JSON.stringify({ slug, name: 'taken', source: 'cli' }),
    });
    const stolen = (await steal.json().catch(() => ({}))) as { slug?: string; detail?: string };
    log(`POST /verticals with the managed tenant's slug as the manager's builder: ${steal.status}${stolen.slug ? `, registered as ${stolen.slug}` : ''}${stolen.detail ? ` (${stolen.detail.slice(0, 160)})` : ''}`);
    expect(stolen.slug).not.toBe(slug);
  });

  it('who can be a builder: only a login in the platform pool, linked at dashboard sign-up', async () => {
    // A person of the managed tenant signs in at the manager's issuer (D-72), so their link is in
    // that issuer's pool, not the platform's. `builderTenantsFor` (apps/control-plane/src/builder-auth.ts)
    // asks the platform pool only.
    const managerIssuer = 'oidc:https://auth.acme.example';
    const sub = `user-${ulid()}`;
    await host.admin.registerIdentityPool(staff, { provider: managerIssuer, topology: 'central', tenantId: null });
    await host.admin.linkIdentity(staff, { provider: managerIssuer, externalId: sub, principal: principalId.parse(ulid()), tenantId: managed });
    await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
    const platformPool = await host.admin.listIdentityTenants(staff, PLATFORM_IDENTITY_PROVIDER, sub);
    const issuerPool = await host.admin.listIdentityTenants(staff, managerIssuer, sub);
    log(`the managed tenant's person: platform pool -> ${platformPool.length} tenant(s); manager's issuer pool -> ${issuerPool.length === 1 && issuerPool[0] === managed ? 'the managed tenant' : JSON.stringify(issuerPool)}`);
    expect(platformPool).toEqual([]);
  });

  it('billing: the managed tenant is metered against itself, and the manager cannot read it', async () => {
    const asManaged = await tokenFor(managed);
    const asManager = await tokenFor(manager);
    const own = await app.request(`/tenants/${managed}/metered-usage`, { headers: asManaged });
    const viaManager = await app.request(`/tenants/${managed}/metered-usage`, { headers: asManager });
    log(`GET /tenants/managed/metered-usage as the managed tenant: ${own.status}; as the manager: ${viaManager.status}`);
    expect(viaManager.status).toBe(403);

    // The studio's entitlement is a platform key: a manager's manifest cannot declare it, so it
    // cannot grant it to a tenant it provisions; only staff can.
    for (const key of ['builder', 'review', 'dashboard']) {
      log(`a manager ('acme/back-office') declaring '${key}': ${entitlementNamespaceRefusal('acme/back-office', [key]) ? 'refused' : 'allowed'}`);
    }
  });
});
