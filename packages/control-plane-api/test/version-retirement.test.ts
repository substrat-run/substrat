import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth } from '../src/index.js';

/**
 * #3374 decision (c), K-58 step 7: staff set the date a version stops being served, behind a switch
 * that is off by default, and the platform shows it — on the app owner's version list and in the
 * release notice of every install that runs the version. No mail is sent (the owner's choice).
 */
describe('a version retirement date (#3374 decision (c))', () => {
  const SECRET = 'version-retirement-tenant-secret';
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse('01JZ00000000000000000000SV');
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const owner = tenantId.parse(ulid());
  const installer = tenantId.parse(ulid());
  const slug = 'ledger';
  const retiresAt = new Date(Date.now() + 120 * 86_400_000).toISOString();

  let dir: string;
  let host: SqliteScopeHost;
  let version: string;
  const api = (on: boolean) => createControlPlaneApi({
    host,
    authenticate: UNSAFE_devPlatformActorAuth(),
    authenticateTenantService: tenantTokenAuth(SECRET, service),
    tenantTokenSecret: SECRET,
    ...(on ? { versionRetirement: 'on' as const } : {}),
  });
  const retire = (on: boolean) => api(on).request(`/verticals/${slug}/versions/${version}/retirement`, {
    method: 'POST', headers: asStaff, body: JSON.stringify({ retiresAt }),
  });
  const asTenant = async (t: TenantId) => {
    const minted = await api(false).request('/tenant-tokens', { method: 'POST', headers: asStaff, body: JSON.stringify({ tenantId: t }) });
    return { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-version-retirement-'));
    host = new SqliteScopeHost({ dir });
    for (const [id, name] of [[owner, 'owner'], [installer, 'installer']] as const) {
      await host.admin.createTenant(staff, { id, slug: name, name });
    }
    await host.admin.registerVertical(staff, { slug, name: 'Ledger', source: 'cli', ownerTenant: owner, listed: true });
    version = ulid();
    await host.admin.publishVersion(staff, {
      id: version, verticalSlug: slug, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p',
      migrationDigest: 'g', deploymentRef: `${slug}-${version.toLowerCase()}`,
    });
    await host.admin.admitVersion(staff, version);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('cannot be set while the switch is off', async () => {
    const res = await retire(false);
    expect(res.status, await res.clone().text()).toBe(501);
    expect((await host.admin.getVersion(staff, version))?.retiresAt ?? null).toBeNull();
  });

  it('once set, is shown on the owner’s version list and in the notice of an install running the version', async () => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: installer, scopeId: s, vertical: slug });
    await host.admin.bindScopeVersion(staff, installer, s, version);

    const res = await retire(true);
    expect(res.status, await res.clone().text()).toBe(200);

    const listed = await api(false).request(`/verticals/${slug}/versions`, { headers: await asTenant(owner) });
    expect(((await listed.json()) as { entries: { id: string; retiresAt: string | null }[] }).entries)
      .toEqual([expect.objectContaining({ id: version, retiresAt })]);
    const notice = await api(false).request(`/tenants/${installer}/scopes/${s}/release-notice`, { headers: await asTenant(installer) });
    expect(await notice.json()).toMatchObject({ retirement: { versionId: version, version: '1.0.0', retiresAt } });
  });
});
