import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { heldVersion } from './held-manifest.js';
import {
  DEV_ACTOR_HEADER,
  installReviewFactsOf,
  SERVICE_TOKEN_HEADER,
  stableDeploymentRefFor,
  tenantTokenAuth,
  UNSAFE_devPlatformActorAuth,
  type InstallReview,
} from '../src/index.js';

/**
 * #3613, the read half: the install review of the version an install would bind, read from its
 * stored rows, with the digest an install acknowledging it would carry. The read refuses nothing, so
 * what is asserted is the answer, what moves its digest, and who may read it; an install that carries
 * the binding is refused when it no longer holds, and records it when it does.
 */
describe('the install review (#3613)', () => {
  const SECRET = 'install-review-tenant-secret';
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse('01JZ00000000000000000000SV');
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  const installer = tenantId.parse(ulid());
  const publisher = tenantId.parse(ulid());

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let asInstaller: Record<string, string>;
  let asPublisher: Record<string, string>;

  const registry = {
    permissions: [
      { key: 'note:read', description: 'Read notes', declaredBy: ['notes'] },
      { key: 'note:sweep', description: 'Sweep notes', declaredBy: ['notes'], holder: 'system' },
    ],
    roles: [{ key: 'reader', permissions: ['note:read'], source: 'vertical' }],
    entityGrants: [],
  };
  const migrations = [{ moduleId: 'notes', version: '0001-notes', sql: 'CREATE TABLE notes (id TEXT PRIMARY KEY)', discards: { 'old.body': 'never shipped' } }];

  /** Serve one admitted version of `slug` carrying `manifest` in place, as `publisher`'s app. */
  const serve = async (slug: string, version: string, manifest: Record<string, unknown>): Promise<string> => {
    const id = ulid();
    await host.admin.publishVersion(staff, await heldVersion({
      id, verticalSlug: slug, version, manifestDigest: `m-${slug}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${slug}-${id.toLowerCase()}`, manifestJson: JSON.stringify({ doClasses: ['ScopeDO'], ...manifest }),
    }));
    await host.admin.admitVersion(staff, id).catch(() => undefined);
    await host.admin.setVerticalServing(staff, slug, { ref: stableDeploymentRefFor(slug), versionId: id, doClasses: ['ScopeDO'], migrationTag: 'v1' });
    return id;
  };
  const read = (vertical: string, headers: Record<string, string> = asInstaller, t = installer) =>
    app.request(`/tenants/${t}/install-review?vertical=${encodeURIComponent(vertical)}`, { headers });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-install-review-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(SECRET, service),
      tenantTokenSecret: SECRET,
    });
    for (const [id, name] of [[installer, 'installer'], [publisher, 'publisher']] as const) {
      await host.admin.createTenant(staff, { id, slug: name, name });
    }
    const token = async (t: typeof installer) => {
      const minted = await app.request('/tenant-tokens', { method: 'POST', headers: { ...asStaff, 'content-type': 'application/json' }, body: JSON.stringify({ tenantId: t }) });
      return { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token };
    };
    asInstaller = await token(installer);
    asPublisher = await token(publisher);
    for (const [slug, listed] of [['notes', true], ['hidden', false], ['idle', true], ['board', true]] as const) {
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: publisher, listed });
    }
    await serve('hidden', '1.0.0', {});
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("shows the bound version's two checkpoints, the apps it names and the hosts it declares, withholding the SQL from a non-owner only", async () => {
    const v1 = await serve('notes', '1.2.0', {
      registry, migrations, ownerGrants: ['note:read'], calls: ['todo'], people: { master: 'todo' },
      dependencies: [{ app: 'todo', people: {} }], outbound: ['api.example.com'], publicRead: { maxBytes: 1024 },
    });
    const res = await read('notes');
    expect(res.status, await res.clone().text()).toBe(200);
    const shown = (await res.json()) as InstallReview;
    expect(shown).toEqual({
      vertical: 'notes',
      version: { versionId: v1, version: '1.2.0', major: 1 },
      permissions: registry,
      ownerGrants: ['note:read'],
      migrations: [{ ...migrations[0], sql: null }],
      migrationsWithheld: true,
      apps: { declared: true, named: [{ app: 'todo', via: ['calls', 'people'] }] },
      dependencies: [{ app: 'todo', people: {} }],
      outbound: ['api.example.com'],
      publicRead: { maxBytes: 1024 },
      connectors: null,
      unreadable: [],
      review: { versionId: v1, digest: expect.stringMatching(/^[0-9a-f]{64}$/) },
    });
    // The owner and staff read the SQL, and are bound to the same digest: it covers the SQL whoever reads.
    for (const [headers, t] of [[asPublisher, publisher], [asStaff, installer]] as const) {
      const full = (await (await read('notes', headers, t)).json()) as InstallReview;
      expect(full).toMatchObject({ migrationsWithheld: false, migrations: [{ sql: migrations[0]!.sql }], review: shown.review });
    }

    // The version an install would bind moves, and so does the digest; the same rows give the same one.
    const v2 = await serve('notes', '1.3.0', { registry, migrations, ownerGrants: ['note:read'], calls: [] });
    const moved = (await (await read('notes')).json()) as InstallReview;
    expect(moved.review.versionId).toBe(v2);
    expect(moved.review.digest).not.toBe(shown.review.digest);
    expect(((await (await read('notes')).json()) as InstallReview).review).toEqual(moved.review);
  });

  it('names a present field it cannot read rather than leaving it out', () => {
    const facts = installReviewFactsOf({
      vertical: 'notes', versionId: 'v', version: '1.0.0', migrations: null,
      manifestJson: JSON.stringify({ registry: { permissions: 'all' }, ownerGrants: ['NOT A KEY'], outbound: 'everywhere', connectors: [{}] }),
    });
    expect(facts).toMatchObject({ permissions: null, ownerGrants: null, migrations: null, unreadable: ['connectors', 'outbound', 'ownerGrants', 'registry'] });
    expect(installReviewFactsOf({ vertical: 'notes', versionId: 'v', version: '1.0.0', migrations: null, manifestJson: '[' }).unreadable).toEqual(['manifest']);
  });

  it("answers another tenant's private app as an unknown one, refuses another tenant's path, and 409s an app nothing serves", async () => {
    const [hidden, unknown] = [await read('hidden'), await read('nope')];
    expect([hidden.status, unknown.status]).toEqual([404, 404]);
    expect(await hidden.text()).toBe(await unknown.text());
    expect((await read('hidden', asPublisher, publisher)).status).toBe(200);
    expect((await read('notes', asInstaller, publisher)).status).toBe(403);
    expect((await read('idle')).status).toBe(409);
  });

  it('binds an install to the review its admin acknowledged: refused when stale or altered, recorded when current', async () => {
    const v1 = await serve('board', '1.0.0', { registry, migrations, calls: [] });
    const review = ((await (await read('board')).json()) as InstallReview).review;
    const install = (binding: unknown, extra: Record<string, unknown> = { install: true }) => {
      const id = scopeId.parse(ulid());
      const res = app.request('/scopes', {
        method: 'POST',
        headers: { ...asInstaller, 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId: installer, scopeId: id, vertical: 'board', ...extra, installReview: binding }),
      });
      return { id, res };
    };
    const refusedStale = async (binding: unknown) => {
      const { id, res } = install(binding);
      const answer = await res;
      expect(answer.status, await answer.clone().text()).toBe(412);
      expect(((await answer.json()) as { reason: string }).reason).toBe('install_review_stale');
      expect(await host.admin.getScopeRecord(staff, installer, id)).toBeUndefined();
    };
    // A binding is only for an install of an app.
    expect((await install(review, {}).res).status).toBe(400);
    // Another digest over the same version, and a review of a version an install no longer binds.
    await refusedStale({ ...review, digest: '0'.repeat(64) });
    const v2 = await serve('board', '1.1.0', { registry, migrations, calls: [], ownerGrants: ['note:read'] });
    expect(v2).not.toBe(v1);
    await refusedStale(review);

    const current = ((await (await read('board')).json()) as InstallReview).review;
    const { id, res } = install(current);
    expect((await res).status).toBe(201);
    const rows = (await host.admin.auditLog(staff, { tenantId: installer })).filter((r) => r.action === 'provisionScope' && r.scopeId === id);
    expect(rows.map((r) => (r.after as { installReview?: unknown }).installReview)).toEqual([current]);
  });
});
