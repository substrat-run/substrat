import { createControlPlaneApi } from './setup/build-fixtures.js';
import { SCOPE_STORE_BINDING } from './held-manifest.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { supersedeMajor, ulid } from '@substrat-run/kernel';
import { migrationDigestOf, platformActorId, scopeId, tenantId, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER, majorServingRefFor, stableDeploymentRefFor, tenantTokenAuth, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { storeMarks } from './helpers/store-marks.js';

const marked = storeMarks();

/**
 * K-74: an install of a listed app moves to a newer major by its own choice (adopt-major), which restores its data onto the new script
 * before any bind. A newer major recorded as carrying no kernel scope is refused first, while the install runs a version not known to
 * have none: nothing is restored and the script still serves it. The shared check is `kernelFreeMoveRefusal`, at the head of the move.
 */
describe('adopt-major onto a version with no kernel scope (K-74)', () => {
  const SECRET = 'kernel-free-major-secret';
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse('01JZ00000000000000000000SV');
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const installer = tenantId.parse(ulid());
  const slug = 'shelf';
  const stem = stableDeploymentRefFor(slug);
  const m2 = majorServingRefFor(slug, 2);
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const restores: string[] = [];
  const deployment = (ref: string): VerticalClient =>
    marked(ref, ({
      exportScope: async () => [],
      exportScopeStamped: async () => ({ tables: [] as ScopeDumpTable[], loadStamp: null, revision: null }),
      databaseSize: async () => 1024,
      restoreScope: async (_t: string, sid: string) => {
        restores.push(`${ref}:${sid}`);
        return { tables: 0 };
      },
      snapshotScope: async () => ({ tables: 1 }),
      listScopeTables: async () => [],
      loadMarker: async () => 'unfenced',
      wipeCarriedCopy: async () => 'unfenced',
      keptCopy: async () => null,
      deleteScope: async () => undefined,
    }) as unknown as VerticalClient);
  const publish = async (version: string, extra: object): Promise<string> => {
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id, verticalSlug: slug, version, manifestDigest: `m-${version}`, permissionDigest: 'p',
      migrationDigest: await migrationDigestOf({ doClasses: ['ScopeDO'], migrations: [] }),
      deploymentRef: `${slug}-${id.toLowerCase()}`, manifestJson: JSON.stringify({ doClasses: ['ScopeDO'], migrations: [], bindings: [SCOPE_STORE_BINDING], ...extra }),
    });
    await host.admin.admitVersion(staff, id).catch(() => undefined);
    return id;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-kernel-free-major-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(SECRET, service),
      tenantTokenSecret: SECRET,
      provisionRetryDelaysMs: [1],
      brokerHandOffRequired: true,
      resolveVerticalRef: async (ref: string) => deployment(ref),
    });
    await host.admin.createTenant(staff, { id: installer, slug: 'installer', name: 'installer' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is refused before the data is restored, and the install stays on the script it runs', async () => {
    const other = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: other, slug: 'other', name: 'other' });
    await host.admin.registerVertical(staff, { slug, name: 'Shelf', source: 'cli', ownerTenant: other, listed: true });
    const v1 = await publish('1.0.0', {});
    const v2 = await publish('2.0.0', { platformKernelScope: false });
    await host.admin.setVerticalServing(staff, slug, { ref: stem, versionId: v1, doClasses: ['ScopeDO'], migrationTag: 'v1' });
    const sid: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: installer, scopeId: sid, vertical: slug });
    await host.admin.activateScope(staff, installer, sid);
    await host.admin.bindScopeVersion(staff, installer, sid, v1);
    const before = await host.admin.verticalServing(staff, slug);
    await host.admin.setVerticalServing(
      staff, slug, { ref: m2, versionId: v2, doClasses: ['ScopeDO'], migrationTag: 'v1' },
      { ref: before!.ref, versionId: before!.versionId, doClasses: before!.doClasses, migrationTag: before!.migrationTag },
      { supersede: supersedeMajor(1, new Date().toISOString(), '2099-01-01T00:00:00.000Z') },
    );
    const minted = await app.request('/tenant-tokens', { method: 'POST', headers: asStaff, body: JSON.stringify({ tenantId: installer }) });
    const asInstaller = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, 'content-type': 'application/json' };
    const res = await app.request(`/tenants/${installer}/scopes/${sid}/adopt-major`, { method: 'POST', headers: asInstaller, body: JSON.stringify({ major: 2 }) });
    expect(res.status, await res.clone().text()).toBe(422);
    expect(((await res.json()) as { detail: string }).detail).toMatch(/no kernel scope, but installs of this app may run one.*Nothing was uploaded and nothing moved/);
    expect(restores).toEqual([]);
    expect(await host.admin.getScopeRecord(staff, installer, sid)).toMatchObject({ servingRef: stem, verticalVersionId: v1 });
  });
});
