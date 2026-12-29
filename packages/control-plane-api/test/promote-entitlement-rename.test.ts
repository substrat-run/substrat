import { createControlPlaneApi } from './setup/build-fixtures.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, deploymentRefFor, type VerticalClient } from '../src/index.js';
import { entitlementRenameAnswer } from '../src/api.js';
import { heldManifest } from './held-manifest.js';

/**
 * #3721: a release that renames the entitlement key its installs grant strands every tenant
 * provisioned under the old key: after the promote, each operation of their installs answers
 * `not_found`, the public ones included, and nothing migrates the grant. A prod promote reads the
 * tenants it moves and refuses before anything moves, naming the grants that clear it.
 */
describe('a promote that renames the entitlement its installs grant (#3721)', () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  /** The same plane, reading no tenant's entitlements: every rename is past its cap. */
  let capped: ReturnType<typeof createControlPlaneApi>;
  /** What the Substrat plugin's pane knows both refusals by (`renameReviewArgs`): reword it there too. */
  const PANE_PHRASE = 'acknowledge.entitlementChange';
  const client = {
    exportScope: async () => [],
    exportScopeStamped: async () => ({ tables: [], loadStamp: null }),
    wipeCarriedCopy: async () => 'unfenced',
    loadMarker: async () => 'unfenced',
    keptCopy: async () => null,
    readTombstoneTable: async () => ({ table: '_substrat_meta', columns: ['key', 'value'], rows: [] }),
    restoreScope: async () => ({ tables: 0 }),
  } as unknown as VerticalClient;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-promote-entitlement-rename-'));
    host = new SqliteScopeHost({ dir });
    const options: Parameters<typeof createControlPlaneApi>[0] = {
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async () => {},
      fetchVerticalModules: async () => [
        { name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' },
      ],
      resolveVerticalRef: async () => client,
      resolveVerticalVersion: async (slug: string, versionId: string) => (void deploymentRefFor(slug, versionId), client),
    };
    app = createControlPlaneApi(options);
    capped = createControlPlaneApi({ ...options, roleStateScopeCap: 0 });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const manifest = (version: string, entitlements: string[]) => ({
    version,
    entry: 'worker.js',
    compatibilityDate: '2025-01-01',
    doClasses: ['ScopeDO'],
    bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
    digests: { manifest: `m-${version}`, permission: 'p1', migration: 'g1' },
    registry: { permissions: [], roles: [], entityGrants: [] },
    entitlements,
  });
  const push = async (pin: string, m: object): Promise<{ id: string; verticalSlug: string }> => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest(m as Record<string, unknown>)));
    fd.set('tenant', pin);
    fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    const res = await app.request('/verticals/podcasts/deploy', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd });
    if (res.status >= 300) throw new Error(await res.text());
    return (await res.json()) as { id: string; verticalSlug: string };
  };
  const prodOf = async (slug: string) => (await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId;
  const promote = (slug: string, versionId: string, acknowledge: object = {}, plane = app) =>
    plane.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ versionId, acknowledge }),
    });

  /**
   * One private vertical whose running release grants `workorder` (an engine key, declarable), with
   * one install whose tenant holds only that key, and a second release that grants the vertical's
   * own key in its place: the shape of a vertical whose declaration had to move to its slug.
   */
  const setup = async (prefix: string) => {
    const pin = `${prefix}-${ulid().slice(-6).toLowerCase()}`;
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: pin, name: pin });
    const v1 = await push(pin, manifest('0.1.0', ['workorder']));
    const slug = v1.verticalSlug;
    expect((await promote(slug, v1.id)).status).toBe(200);
    const sc = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: sc, vertical: slug });
    await host.admin.activateScope(staff, t, sc);
    await host.admin.bindScopeVersion(staff, t, sc, v1.id);
    await host.admin.grantEntitlement(staff, t, 'workorder');
    const v2 = await push(pin, manifest('0.2.0', ['podcasts']));
    return { t, slug, v1, v2 };
  };

  it('refuses, naming the grant, while a tenant it moves holds only the old key, and passes once the new one is granted', async () => {
    const { t, slug, v1, v2 } = await setup('rename');
    const res = await promote(slug, v2.id);
    expect(res.status).toBe(409);
    const said = (await res.json()) as { detail: string; entitlementRename: { dropped: string[]; added: string[]; affected: { tenantId: string }[] } };
    expect(said.detail).toContain(`substrat entitlements grant podcasts --tenant ${t}`);
    expect(said.detail).toContain(PANE_PHRASE);
    expect(said.entitlementRename).toMatchObject({ dropped: ['workorder'], added: ['podcasts'], affected: [{ tenantId: t }] });
    expect(await prodOf(slug)).toBe(v1.id); // nothing moved

    await host.admin.grantEntitlement(staff, t, 'podcasts');
    expect((await promote(slug, v2.id)).status).toBe(200);
    expect(await prodOf(slug)).toBe(v2.id);
  });

  it('refuses a rename that moves more tenants than one promote reads, in words the pane knows', async () => {
    const { slug, v1, v2 } = await setup('capped');
    const res = await promote(slug, v2.id, { roleStateUnjudged: true }, capped); // past the role read, which has the same cap
    expect(res.status).toBe(503);
    const { detail } = (await res.json()) as { detail: string };
    expect(detail).toContain('this version renames the entitlement');
    expect(detail).toContain(PANE_PHRASE);
    expect(await prodOf(slug)).toBe(v1.id);
  });

  it('moves the installs anyway with acknowledge.entitlementChange', async () => {
    const { slug, v2 } = await setup('acked');
    expect((await promote(slug, v2.id, { entitlementChange: true })).status).toBe(200);
    expect(await prodOf(slug)).toBe(v2.id);
  });

  it('shows a confined caller its own tenant by id and every other tenant as a count', () => {
    const rename = {
      dropped: ['podcast'],
      added: ['podcasts'],
      stranded: [
        { tenantId: 'mine', missing: ['podcasts'] },
        { tenantId: 'theirs', missing: ['podcasts'] },
      ],
    };
    const confined = entitlementRenameAnswer(rename, 'mine')!;
    expect(confined.message).toContain('substrat entitlements grant podcasts --tenant mine');
    expect(confined.message).not.toContain('theirs');
    expect(confined.extra).toEqual({
      entitlementRename: { dropped: ['podcast'], added: ['podcasts'], affected: [rename.stranded[0]], otherTenants: 1 },
    });
    expect(entitlementRenameAnswer({ ...rename, stranded: [] }, null)).toBeNull();
  });
});
