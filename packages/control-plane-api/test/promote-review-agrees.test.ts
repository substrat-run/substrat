import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import {
  migrationDigestOf,
  permissionDigestOf,
  platformActorId,
  scopeId,
  tenantId,
  type PromotionNeeds,
  type PromotionReviewBinding,
  type StoreClassDiff,
  type TenantId,
} from '@substrat-run/contracts';
import { createControlPlaneApi, deploymentRefFor, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';

/**
 * The review and the promote judge by one rule. A review once worked its answer out from the diffs
 * it could show, so a version that only added a Durable Object class read "nothing to acknowledge"
 * and was then refused. For every acknowledgement a review can foresee, this reads the review, then
 * promotes adding only the acknowledgement each refusal asks for: the two sets must be the same.
 */

type Need = 'permissionChange' | 'migrationChange' | 'exportBreak' | 'entitlementChange';
interface Release {
  /** Absent: the version recorded no classes. */
  classes?: string[];
  /** Null: the push carried no SQL. */
  sql?: string[] | null;
  registry?: object;
  entitlements?: string[];
}

const INIT = 'CREATE TABLE note (id TEXT PRIMARY KEY);';
const BASE: Release = { classes: ['ScopeDO'], sql: [INIT] };
const EXPORTS = { exports: [{ type: 'feed.posted', schemaVersion: 1, readPermission: 'feed:read', declaredBy: ['@test/feed'] }] };
const known = (diff: Partial<StoreClassDiff>) => ({ known: true, added: [], removed: [], relisted: false, ...diff });

const cases: { what: string; from: Release; to: Release; needs: Need[]; classes: object }[] = [
  { what: 'nothing moved', from: BASE, to: BASE, needs: [], classes: known({}) },
  {
    what: 'a permission is added', from: BASE, needs: ['permissionChange'], classes: known({}),
    to: { ...BASE, registry: { permissions: [{ key: 'feed:read', description: 'read', declaredBy: ['@test/feed'] }] } },
  },
  { what: 'a registry field no permission line lists', from: BASE, to: { ...BASE, registry: EXPORTS }, needs: ['permissionChange'], classes: known({}) },
  { what: 'a migration is added', from: BASE, to: { ...BASE, sql: [INIT, 'ALTER TABLE note ADD COLUMN body TEXT;'] }, needs: ['migrationChange'], classes: known({}) },
  { what: 'a migration is gone', from: { ...BASE, sql: [INIT, 'SELECT 1;'] }, to: BASE, needs: ['migrationChange'], classes: known({}) },
  { what: 'a class is added', from: BASE, to: { ...BASE, classes: ['ScopeDO', 'CounterDO'] }, needs: ['migrationChange'], classes: known({ added: ['CounterDO'] }) },
  { what: 'a class is removed', from: { ...BASE, classes: ['ScopeDO', 'CounterDO'] }, to: BASE, needs: ['migrationChange'], classes: known({ removed: ['CounterDO'] }) },
  { what: 'the classes are reordered', from: { ...BASE, classes: ['A', 'B'] }, to: { ...BASE, classes: ['B', 'A'] }, needs: ['migrationChange'], classes: known({ relisted: true }) },
  { what: 'the serving version recorded no classes', from: { sql: [INIT] }, to: BASE, needs: ['migrationChange'], classes: { known: false, unrecorded: 'serving' } },
  { what: 'neither recorded classes', from: { sql: [INIT] }, to: { sql: [INIT] }, needs: [], classes: { known: false, unrecorded: 'both' } },
  { what: 'the incoming version carries no SQL', from: BASE, to: { ...BASE, sql: null }, needs: ['migrationChange'], classes: known({}) },
  // Dropping an export changes the registry too, so the promote asks for both.
  { what: 'an export another app reads is dropped', from: { ...BASE, registry: EXPORTS }, to: BASE, needs: ['exportBreak', 'permissionChange'], classes: known({}) },
  { what: 'the entitlement its installs grant is renamed', from: { ...BASE, entitlements: ['workorder'] }, to: { ...BASE, entitlements: ['booking'] }, needs: ['entitlementChange'], classes: known({}) },
];

describe('the promote review asks for what the promote refuses', () => {
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let tenant: TenantId;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-review-agrees-'));
    host = new SqliteScopeHost({ dir });
    // A plane that serves releases: the entitlement read judges only installs a promote moves.
    const client = {
      exportScope: async () => [],
      exportScopeStamped: async () => ({ tables: [], loadStamp: null }),
      wipeCarriedCopy: async () => 'unfenced',
      loadMarker: async () => 'unfenced',
      keptCopy: async () => null,
      readTombstoneTable: async () => ({ table: '_substrat_meta', columns: ['key', 'value'], rows: [] }),
      restoreScope: async () => ({ tables: 0 }),
    } as unknown as VerticalClient;
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async () => {},
      fetchVerticalModules: async () => [{ name: 'index.js', content: new Uint8Array([1]), contentType: 'application/javascript+module' }],
      resolveVerticalRef: async () => client,
      resolveVerticalVersion: async () => client,
    });
    tenant = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: tenant, slug: 'acme', name: 'Acme' });
    await host.admin.grantEntitlement(staff, tenant, 'workorder');
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const publish = async (slug: string, r: Release): Promise<string> => {
    const id = ulid();
    const registry = { permissions: [], roles: [], entityGrants: [], ...r.registry };
    const migrations = r.sql?.map((sql, i) => ({ moduleId: 'feed', version: `000${i + 1}`, sql }));
    const digests = {
      manifest: `m-${id}`,
      permission: await permissionDigestOf(registry),
      migration: await migrationDigestOf({ doClasses: r.classes ?? [], migrations: migrations ?? [] }),
    };
    const manifest = {
      version: `1.0.${id.toLowerCase()}`, entry: 'index.js', compatibilityDate: '2026-07-01', registry, digests,
      ...(r.classes ? { doClasses: r.classes } : {}), ...(migrations ? { migrations } : {}), ...(r.entitlements ? { entitlements: r.entitlements } : {}),
    };
    await host.admin.publishVersion(staff, {
      id, verticalSlug: slug, version: manifest.version, deploymentRef: deploymentRefFor(slug, id), manifestJson: JSON.stringify(manifest),
      manifestDigest: digests.manifest, permissionDigest: digests.permission, migrationDigest: digests.migration,
    });
    await host.admin.admitVersion(staff, id);
    return id;
  };
  const install = async (slug: string, version: string) => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: slug });
    await host.admin.activateScope(staff, tenant, s);
    await host.admin.bindScopeVersion(staff, tenant, s, version);
  };
  const get = async <T>(path: string): Promise<T> => {
    const res = await app.request(path, { headers });
    if (res.status !== 200) throw new Error(await res.text());
    return (await res.json()) as T;
  };

  it.each(cases.map((c, i) => ({ ...c, slug: `acme/feed-${i}` })))('$what: $needs', async ({ slug, from, to, needs, classes }) => {
    await host.admin.registerVertical(staff, { slug, name: 'Feed', source: 'cli', ownerTenant: tenant });
    await host.admin.registerVertical(staff, { slug: `${slug}-reader`, name: 'Reader', source: 'cli' });
    const v1 = await publish(slug, from);
    await host.admin.promoteVersion(staff, slug, 'prod', v1);
    await install(slug, v1);
    await install(`${slug}-reader`, await publish(`${slug}-reader`, { ...BASE, registry: { imports: [{ from: slug, type: 'feed.posted', schemaVersion: 1, declaredBy: ['@test/reader'] }] } }));
    const v2 = await publish(slug, to);

    const at = `/verticals/${encodeURIComponent(slug)}`;
    const read = await get<{ needs: PromotionNeeds; classes: StoreClassDiff; review: PromotionReviewBinding }>(`${at}/versions/${v2}/migrations?base=${v1}`);
    const impact = await get<{ affected: unknown[]; entitlementRename?: object }>(`${at}/channels/prod/promote-impact?versionId=${v2}`);
    const reviewed: Need[] = [
      ...(read.needs.permissionChange ? ['permissionChange' as const] : []),
      ...(read.needs.migrationChange ? ['migrationChange' as const] : []),
      ...(impact.affected.length > 0 ? ['exportBreak' as const] : []),
      ...(impact.entitlementRename ? ['entitlementChange' as const] : []),
    ];

    const refused: Need[] = [];
    for (;;) {
      // `withoutCopy` waives a safety copy that failed (the client above copies nothing). It answers an
      // event during the promote, not a change, so no review can foresee it and it is not judged here.
      const acknowledge = { ...Object.fromEntries(refused.map((n) => [n, true])), withoutCopy: true, review: read.review };
      const res = await app.request(`${at}/channels/prod/promote`, { method: 'POST', headers, body: JSON.stringify({ versionId: v2, acknowledge }) });
      if (res.status === 200) break;
      const body = (await res.json()) as { detail: string; exportBreaks?: object; entitlementRename?: object };
      const need: Need | undefined = body.entitlementRename ? 'entitlementChange'
        : body.exportBreaks ? 'exportBreak'
        : body.detail.includes('permission surface') ? 'permissionChange'
        : body.detail.includes('changes migrations') ? 'migrationChange'
        : undefined;
      // Anything else, or the same refusal twice, is not an acknowledgement the review could have named.
      if (!need || refused.includes(need)) throw new Error(`${res.status}: ${body.detail}`);
      refused.push(need);
    }
    expect(refused.sort()).toEqual([...needs].sort());
    expect(reviewed.sort()).toEqual(refused);
    expect(read.classes).toEqual(classes);
  });
});
