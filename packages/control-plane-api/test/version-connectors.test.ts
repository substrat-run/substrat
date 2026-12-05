import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, tenantId, verticalConnectorDeclaration } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { heldVersion } from './held-manifest.js';

/**
 * `GET /verticals/:slug/versions/:id/connectors` (K-69, #3376): what one version's stored manifest
 * declares about vertical-defined connectors, so staff can see `sweepsConnection` before a connection
 * is picked for the sweep pilot. K-24: read through the audited `admin.versionManifest`, so each
 * read leaves an access-log row naming the vertical and the version.
 */
describe('GET /verticals/:slug/versions/:id/connectors (K-69)', () => {
  const staff = platformActorId.parse(ulid());
  const builderActor = platformActorId.parse(ulid());
  const BUILDER_HEADER = 'x-test-builder';
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  const T = tenantId.parse(ulid());
  const declaration = verticalConnectorDeclaration.parse({
    provider: 'acme.box',
    label: 'Box',
    description: 'A document box.',
    fields: [{ key: 'token', label: 'Token', secret: true }],
    grants: [],
    events: [],
    sweeps: true,
    sweepsConnection: true,
    binds: false,
    dispatches: false,
  });

  let dir: string;
  let host: SqliteScopeHost;
  const v: Record<'declares' | 'silent' | 'broken' | 'other', string> = { declares: '', silent: '', broken: '', other: '' };

  const publish = async (slug: string, manifest: Record<string, unknown>) => {
    const id = ulid();
    await host.admin.publishVersion(
      staff,
      await heldVersion({
        id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`,
        permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${slug}-${id.toLowerCase()}`,
        manifestJson: JSON.stringify(manifest),
      }),
    );
    return id;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-version-connectors-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: T, slug: 'acme', name: 'Acme' });
    for (const slug of ['docs', 'crm']) await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: T });
    v.declares = await publish('docs', { connectors: [declaration] });
    v.silent = await publish('docs', {});
    v.broken = await publish('docs', { connectors: [{ provider: 'acme.box' }] });
    v.other = await publish('crm', { connectors: [declaration] });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("answers a version's stored declaration to staff only, audited, and refuses another vertical's version", async () => {
    const app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: (req: Request) =>
        req.headers.get(BUILDER_HEADER) === T ? { actor: builderActor, tenantId: T, tenantSlug: 'acme' } : null,
    });
    const reads = async (id: string) =>
      (await host.admin.accessLog(staff, { method: 'versionManifest' })).filter((e) => e.params?.includes(id));
    const read = (id: string, headers: Record<string, string> = asStaff, slug = 'docs') =>
      app.request(`/verticals/${slug}/versions/${id}/connectors`, { headers });

    const declares = await read(v.declares);
    expect(declares.status).toBe(200);
    expect(await declares.json()).toEqual({ connectors: { kind: 'connectors', rows: [declaration] } });
    // One access-log row per read: who read, the bounded parameters (vertical, version), and the count.
    const [row, ...more] = await reads(v.declares);
    expect(more).toEqual([]);
    expect(row).toMatchObject({ actor: staff, resultCount: 1, params: JSON.stringify({ verticalSlug: 'docs', versionId: v.declares }) });
    expect(await (await read(v.silent)).json()).toEqual({ connectors: { kind: 'none' } });
    expect(await (await read(v.broken)).json()).toEqual({ connectors: { kind: 'unreadable', reason: "the manifest's connectors are malformed" } });

    // Another vertical's version, and an unknown one, are not this vertical's.
    expect((await read(v.other)).status).toBe(404);
    expect(await reads(v.other)).toEqual([]);
    expect((await read(ulid())).status).toBe(404);
    // Not in BUILDER_ROUTES: a builder is refused even on the vertical its tenant owns.
    expect((await read(v.declares, { [BUILDER_HEADER]: T })).status).toBe(403);
    expect(await reads(v.declares)).toHaveLength(1);
  });
});
