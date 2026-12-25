import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { INSTALL_REVIEW_SOURCES, platformActorId, tenantId } from '@substrat-run/contracts';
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
 * stored rows, with the digest an install acknowledging it would carry. It refuses nothing, so what
 * is asserted is the answer, what moves its digest, and who may read it.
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
    for (const [slug, listed] of [['notes', true], ['hidden', false], ['idle', true], ['shelf', true], ['plug', true]] as const) {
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
      contracts: null,
      unreadable: [],
      review: { versionId: v1, digest: expect.stringMatching(/^[0-9a-f]{64}$/) },
      binding: null,
      hostUses: [],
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
      manifestJson: JSON.stringify({
        registry: { permissions: 'all' }, ownerGrants: ['NOT A KEY'], outbound: 'everywhere', connectors: [{}], model: { uses: 'everything' },
      }),
    });
    expect(facts).toMatchObject({
      permissions: null, ownerGrants: null, migrations: null, contracts: null,
      unreadable: ['connectors', 'model.contracts', 'outbound', 'ownerGrants', 'registry'],
    });
    expect(installReviewFactsOf({ vertical: 'notes', versionId: 'v', version: '1.0.0', migrations: null, manifestJson: '[' }).unreadable).toEqual(['manifest']);
  });

  it("shows the contracts a version uses, in its digest, and on a tenant's read what each use would bind to there (guard 2)", async () => {
    const person = '@substrat/identity.person@1';
    const shape = { type: 'object', properties: { sub: { type: 'string' } }, required: ['sub'] };
    const declared = { plugin: true, uses: { [person]: { operations: { resolve: { input: shape, output: shape } } } } };
    const v = await serve('plug', '1.0.0', { calls: [], model: { entities: {}, ...declared } });
    const tenantRead = (await (await read('plug')).json()) as InstallReview;
    expect(tenantRead).toMatchObject({
      contracts: declared,
      binding: { plugin: true, hosts: [], refusals: [{ code: 'contract_not_offered', contract: person }] },
    });
    // A read of one version is about no tenant: the same contracts and digest, and no plan.
    const versionRead = (await (await app.request(`/verticals/plug/versions/${v}/install-review`, { headers: asStaff })).json()) as InstallReview;
    expect(versionRead.contracts).toEqual(declared);
    expect(versionRead.review).toEqual(tenantRead.review);
    expect(versionRead).not.toHaveProperty('binding');
  });

  it("answers another tenant's private app as an unknown one, refuses another tenant's path, and 409s an app nothing serves", async () => {
    const [hidden, unknown] = [await read('hidden'), await read('nope')];
    expect([hidden.status, unknown.status]).toEqual([404, 404]);
    expect(await hidden.text()).toBe(await unknown.text());
    expect((await read('hidden', asPublisher, publisher)).status).toBe(200);
    expect((await read('notes', asInstaller, publisher)).status).toBe(403);
    expect((await read('idle')).status).toBe(409);

    // A listing's approval reads one version, a pending one included: its owner and staff, by version.
    const pending = ulid();
    await host.admin.publishVersion(staff, await heldVersion({
      id: pending, verticalSlug: 'idle', version: '2.0.0', manifestDigest: 'm-idle', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `idle-${pending.toLowerCase()}`, manifestJson: JSON.stringify({ doClasses: ['ScopeDO'], registry, migrations }),
    }));
    const byVersion = (headers: Record<string, string>, slug = 'idle', id = pending) =>
      app.request(`/verticals/${slug}/versions/${id}/install-review`, { headers });
    const owned = await byVersion(asPublisher);
    expect(owned.status, await owned.clone().text()).toBe(200);
    expect(await owned.json()).toMatchObject({ version: { versionId: pending, version: '2.0.0' }, migrationsWithheld: false, migrations: [{ sql: migrations[0]!.sql }], review: { versionId: pending } });
    expect((await byVersion(asStaff)).status).toBe(200);
    // An installer, a version the app does not have and a version of another app are the same 404.
    const answers = [await byVersion(asInstaller), await byVersion(asPublisher, 'idle', ulid()), await byVersion(asPublisher, 'hidden')];
    expect(answers.map((r) => r.status)).toEqual([404, 404, 404]);
    expect(new Set(await Promise.all(answers.map((r) => r.text()))).size).toBe(1);
  });

  it("binds a staff admission to the review it was made on: refused when stale, recorded when current", async () => {
    const pending = ulid();
    await host.admin.publishVersion(staff, await heldVersion({
      id: pending, verticalSlug: 'shelf', version: '1.0.0', manifestDigest: 'm-shelf', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `shelf-${pending.toLowerCase()}`, manifestJson: JSON.stringify({ doClasses: ['ScopeDO'], registry, migrations }),
      // The digest a push stores: an admission is of exactly those bytes (D-84).
      bundleDigest: 'b'.repeat(64),
    }));
    const { review } = (await (await app.request(`/verticals/shelf/versions/${pending}/install-review`, { headers: asStaff })).json()) as InstallReview;
    const admit = (body: unknown) =>
      app.request(`/verticals/shelf/versions/${pending}/admit`, { method: 'POST', headers: { ...asStaff, 'content-type': 'application/json' }, body: JSON.stringify(body) });

    // A misspelt key is refused rather than dropped, and a digest the stored rows do not give is stale.
    expect((await admit({ reviewed: { digest: review.digest } })).status).toBe(400);
    const stale = await admit({ review: { digest: '0'.repeat(64) } });
    expect(stale.status).toBe(412);
    expect(((await stale.json()) as { reason: string }).reason).toBe('install_review_stale');
    expect((await host.admin.getVersion(staff, pending))?.admission).toBe('pending');

    expect((await admit({ review: { digest: review.digest } })).status).toBe(200);
    const rows = (await host.admin.auditLog(staff, { action: 'admitVersion' })).filter((r) => (r.after as { admission?: string }).admission === 'admitted');
    expect(rows.map((r) => (r.after as { review?: unknown }).review)).toContainEqual({ digest: review.digest });
  });
});

/**
 * #3615: the ranking of a listed plugin's release reads the manifest fields the review is computed
 * from (`INSTALL_REVIEW_SOURCES`). Held here from the review's side: the map names exactly the review's
 * facts, and each field it names moves the fact it is listed under, so a fact the review gains, or a
 * field it stops reading, cannot be left out of the ranking unnoticed. (The type of
 * `InstallReviewFacts` refuses the first at compile time; this refuses a map that lies.)
 */
describe('the install review reads the manifest fields the ranking compares (#3615)', () => {
  const sample: Record<string, unknown> = {
    registry: { permissions: [], roles: [{ key: 'member', permissions: ['note:read'], source: 'vertical' }] },
    ownerGrants: ['note:read'],
    calls: ['todo'],
    people: { master: 'todo' },
    dependencies: [{ app: 'todo' }],
    outbound: ['api.example.com'],
    publicRead: { maxBytes: 1024 },
    connectors: [{ provider: 'acme.calendar', label: 'Calendar', description: 'a calendar', fields: [{ key: 'url', label: 'URL', secret: false }], grants: [], events: [], sweeps: false, binds: false, dispatches: false }],
    'model.contracts': { '@acme/x@1': { operations: {} } },
    'model.offers': { '@acme/o@1': { operations: {} } },
    'model.uses': { '@acme/lists@1': { operations: { list: { input: { type: 'object' }, output: { type: 'object' } } } } },
    'model.plugin': true,
  };
  const manifestWith = (f0: readonly string[]): string => {
    const m: Record<string, any> = {};
    // A plugin must use a contract, or its model does not parse.
    for (const f of f0.includes('model.plugin') ? [...f0, 'model.uses'] : f0) {
      const [a, b] = f.split('.');
      if (b) (m[a!] ??= {})[b] = sample[f];
      else m[a!] = sample[f];
    }
    return JSON.stringify(m);
  };
  const facts = (manifestJson: string) => installReviewFactsOf({ vertical: 'notes', versionId: 'v', version: '1.0.0', manifestJson, migrations: null });

  it('names exactly the facts the review shows besides its labels, migrations and unreadable list', () => {
    const labels = ['versionId', 'version', 'major', 'migrations', 'unreadable'];
    expect(Object.keys(INSTALL_REVIEW_SOURCES).sort()).toEqual(Object.keys(facts('{}')).filter((k) => !labels.includes(k)).sort());
  });

  it.each(Object.entries(INSTALL_REVIEW_SOURCES))('%s moves with each field listed for it', (fact, fields) => {
    const none = facts('{}') as unknown as Record<string, unknown>;
    for (const field of fields) {
      expect(sample, `a sample for ${field}`).toHaveProperty([field]);
      const shown = facts(manifestWith([field])) as unknown as Record<string, unknown>;
      expect(JSON.stringify(shown[fact]), `${field} shows in ${fact}`).not.toBe(JSON.stringify(none[fact]));
    }
  });
});
