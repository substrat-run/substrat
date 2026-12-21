import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { permissionDigestOf, platformActorId } from '@substrat-run/contracts';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { heldManifest, heldVersion } from './held-manifest.js';

/**
 * The permission digest a promote compares is the one the control plane computes from the registry a
 * version carries, on both routes that store one. The digest sent beside it decides nothing.
 */
describe('the permission digest of a stored version', () => {
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let api: ReturnType<typeof createControlPlaneApi>;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-permission-digest-'));
    host = new SqliteScopeHost({ dir });
    api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), deployVertical: async () => undefined });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  type Registry = Record<string, unknown>;
  const registry = (...keys: string[]): Registry => ({
    permissions: keys.map((key) => ({ key, description: key, declaredBy: ['app'] })),
    roles: [{ key: 'owner', permissions: keys, source: 'vertical' }],
    entityGrants: [],
  });
  const manifest = async (version: string, carried: Registry | undefined, sent: string) => {
    const held = await heldManifest({
      version, entry: 'worker.js', compatibilityDate: '2026-06-01', doClasses: [], bindings: [],
      digests: { manifest: 'm', permission: sent, migration: 'g' },
      ...(carried ? { registry: carried } : {}),
    });
    return { ...held, digests: { ...held.digests, permission: sent } };
  };

  interface Stored { id: string; permissionDigest: string; warnings?: string[] }
  /** A version stored without the control plane's routes, as one stored before this rule is. */
  const before = async (slug: string, carried: Registry | undefined, sent: string): Promise<Stored> => {
    const id = ulid();
    const version = `1.0.${id.toLowerCase()}`;
    await host.admin.publishVersion(staff, await heldVersion({
      id, verticalSlug: slug, version, manifestDigest: 'm', permissionDigest: sent, migrationDigest: 'g', deploymentRef: null,
      manifestJson: JSON.stringify(await manifest(version, carried, sent)),
    }));
    return { id, permissionDigest: sent };
  };
  const doors = {
    push: async (slug: string, carried: Registry | undefined, sent: string): Promise<Stored> => {
      const form = new FormData();
      form.set('manifest', JSON.stringify(await manifest(`1.0.${ulid().toLowerCase()}`, carried, sent)));
      form.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
      const res = await api.request(`/verticals/${slug}/deploy`, { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: form });
      expect(res.status, await res.clone().text()).toBe(201);
      return (await res.json()) as Stored;
    },
    publish: async (slug: string, carried: Registry | undefined, sent: string): Promise<Stored> => {
      const id = ulid();
      const held = await manifest(`1.0.${id.toLowerCase()}`, carried, sent);
      const res = await api.request(`/verticals/${slug}/versions`, {
        method: 'POST', headers,
        body: JSON.stringify({
          id, verticalSlug: slug, version: held.version, manifestDigest: 'm', permissionDigest: sent,
          migrationDigest: held.digests.migration, deploymentRef: null, manifestJson: JSON.stringify(held),
        }),
      });
      expect(res.status, await res.clone().text()).toBe(201);
      return (await res.json()) as Stored;
    },
  };
  const app = async () => {
    const slug = `app-${ulid().toLowerCase()}`;
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: null });
    return slug;
  };
  /** A promote with nothing acknowledged. */
  const promote = async (slug: string, version: Stored) => {
    await host.admin.admitVersion(staff, version.id);
    return host.admin.promoteVersion(staff, slug, 'prod', version.id).then(() => 'promoted', (e: Error) => e.message);
  };
  const ASKS = /changes the permission surface/;

  describe.each(['push', 'publish'] as const)('%s', (door) => {
    it("an unchanged registry keeps the digest of a version stored before, and its promote asks nothing", async () => {
      const slug = await app();
      const sent = await permissionDigestOf(registry('a:read'));
      expect(await promote(slug, await before(slug, registry('a:read'), sent))).toBe('promoted');
      const next = await doors[door](slug, registry('a:read'), sent);
      expect(next.permissionDigest).toBe(sent);
      expect(next.warnings).toBeUndefined();
      expect(await promote(slug, next)).toBe('promoted');
    });

    it('a registry that differs is asked about, whatever digest was sent', async () => {
      const slug = await app();
      const sent = await permissionDigestOf(registry('a:read'));
      expect(await promote(slug, await before(slug, registry('a:read'), sent))).toBe('promoted');
      const wider = await doors[door](slug, registry('a:read', 'a:write'), sent);
      expect(wider.permissionDigest).toBe(await permissionDigestOf(registry('a:read', 'a:write')));
      // The push is not refused; it is told.
      if (door === 'push') expect(wider.warnings).toEqual([expect.stringContaining(`(${sent}) is not the digest of the permission registry`)]);
      expect(await promote(slug, wider)).toMatch(ASKS);
    });

    it('is taken of the registry as sent: a field this build does not know, and a default it would fill in', async () => {
      const slug = await app();
      const { entityGrants: _, ...sparse } = { ...registry('a:read'), later: [{ some: 'fact' }] };
      const sent = await permissionDigestOf(sparse);
      const version = await doors[door](slug, sparse, sent);
      expect(version.permissionDigest).toBe(sent);
      expect(version.warnings).toBeUndefined();
    });
  });

  it('a published version that carries no registry is always asked about', async () => {
    const slug = await app();
    expect(await promote(slug, await before(slug, undefined, 'same'))).toBe('promoted');
    const bare = await doors.publish(slug, undefined, 'same');
    expect(bare.permissionDigest).toBe(`unheld:${bare.id}`);
    expect(await promote(slug, bare)).toMatch(ASKS);
  });

  it('versions stored before are compared by the digests they hold', async () => {
    const slug = await app();
    expect(await promote(slug, await before(slug, registry('a:read'), 'old-1'))).toBe('promoted');
    expect(await promote(slug, await before(slug, registry('a:read'), 'old-1'))).toBe('promoted');
    expect(await promote(slug, await before(slug, registry('a:read'), 'old-2'))).toMatch(ASKS);
  });
});
