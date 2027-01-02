import { createControlPlaneApi } from './setup/build-fixtures.js';
import { SCOPE_STORE_BINDING } from './held-manifest.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { supersedeMajor, ulid } from '@substrat-run/kernel';
import { migrationDigestOf, platformActorId, scopeId, tenantId, type DeclaredMigration, type ScopeDumpTable, type ScopeId, type TenantId } from '@substrat-run/contracts';
import {
  ControlPlaneError,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  majorServingRefFor,
  stableDeploymentRefFor,
  tenantTokenAuth,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { storeMarks } from './helpers/store-marks.js';

const marked = storeMarks();

/**
 * K-65 (#3539 part 3): an install of a listed app moves from an earlier major to the newest one by
 * its tenant's choice — K-33's adopt-serving hop between two majors — and each install is told what
 * it runs, what was applied within its major, and that a newer major is there.
 *
 * Each serving script is a fake deployment holding its own store per scope, so what is asserted is
 * where a scope's rows are, and which script the directory routes it to, after every refusal and
 * every failure: the earlier script keeps serving the scope intact unless the move landed whole.
 */
describe('adopt-serving between majors, and the notice to an install (K-65, #3539 part 3)', () => {
  const SECRET = 'adopt-major-tenant-secret';
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse('01JZ00000000000000000000SV');
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const installer = tenantId.parse(ulid());
  const other = tenantId.parse(ulid());
  const slug = 'shelf';
  const stem = stableDeploymentRefFor(slug);
  const m2 = majorServingRefFor(slug, 2);
  const MIGRATION_1: DeclaredMigration = { moduleId: 'shelf', version: '0001-init', sql: 'CREATE TABLE books (id TEXT PRIMARY KEY)' };
  const MIGRATION_2: DeclaredMigration = { moduleId: 'shelf', version: '0002-title', sql: 'ALTER TABLE books ADD COLUMN title TEXT' };

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let asInstaller: Record<string, string>;
  let asOther: Record<string, string>;
  let v100: string;
  let v110: string;
  let v200: string;

  /** Each script's store, per scope: the rows a scope holds where it lives. */
  const stores = new Map<string, Map<string, ScopeDumpTable[]>>();
  const storeOf = (ref: string) => {
    if (!stores.has(ref)) stores.set(ref, new Map());
    return stores.get(ref)!;
  };
  /** Hooks a case sets, read by the fake deployments. */
  const hooks: { onExport?: () => Promise<void>; failRestore?: boolean; size?: number } = {};
  const deployment = (ref: string): VerticalClient =>
    marked(ref, ({
      exportScope: async (sid: string) => storeOf(ref).get(sid) ?? [],
      exportScopeStamped: async (sid: string) => {
        await hooks.onExport?.();
        return { tables: storeOf(ref).get(sid) ?? [], loadStamp: null, revision: null };
      },
      databaseSize: async () => hooks.size ?? 1024,
      restoreScope: async (_t: string, sid: string, tables: ScopeDumpTable[]) => {
        if (hooks.failRestore) throw new ControlPlaneError(500, 'the restore failed');
        storeOf(ref).set(sid, tables);
        return { tables: tables.length };
      },
      snapshotScope: async (input: { sourceScopeId: string; newScopeId: string }) => {
        storeOf(ref).set(input.newScopeId, storeOf(ref).get(input.sourceScopeId) ?? []);
        return { tables: 1 };
      },
      listScopeTables: async () => [],
      loadMarker: async () => 'unfenced',
      wipeCarriedCopy: async () => 'unfenced',
      keptCopy: async () => null,
      deleteScope: async () => undefined,
    }) as unknown as VerticalClient);
  const rows = (...ids: string[]): ScopeDumpTable[] => [
    { name: 'books', ddl: 'CREATE TABLE books (id TEXT PRIMARY KEY)', columns: ['id'], rows: ids.map((id) => [id]) },
  ];

  /** A pushed, admitted version carrying `migrations`; its migration digest is the one the host derives from them. */
  const publish = async (s: string, version: string, migrations: DeclaredMigration[], own: string[] = []): Promise<string> => {
    const id = ulid();
    const doClasses = ['ScopeDO', ...own];
    await host.admin.publishVersion(staff, {
      id, verticalSlug: s, version, manifestDigest: `m-${version}`, permissionDigest: 'p',
      migrationDigest: await migrationDigestOf({ doClasses, migrations }),
      deploymentRef: `${s}-${id.toLowerCase()}`, manifestJson: JSON.stringify({ doClasses, migrations, bindings: [SCOPE_STORE_BINDING] }),
    });
    await host.admin.admitVersion(staff, id).catch(() => undefined);
    return id;
  };
  /** An install born on whatever script `s` serves now, holding `data` there, bound to `bound`. */
  const install = async (s: string, ref: string, bound: string, data: ScopeDumpTable[]): Promise<ScopeId> => {
    const id = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: installer, scopeId: id, vertical: s });
    await host.admin.activateScope(staff, installer, id);
    await host.admin.bindScopeVersion(staff, installer, id, bound);
    expect((await host.admin.getScopeRecord(staff, installer, id))?.servingRef).toBe(ref);
    storeOf(ref).set(id, data);
    return id;
  };
  /** Serve `next` as a new major of `s` from `ref`, superseding what it serves now as `major`. */
  const releaseMajor = async (s: string, ref: string, next: string, major: number) => {
    const before = await host.admin.verticalServing(staff, s);
    await host.admin.setVerticalServing(
      staff, s, { ref, versionId: next, doClasses: ['ScopeDO'], migrationTag: 'v1' },
      before ? { ref: before.ref, versionId: before.versionId, doClasses: before.doClasses, migrationTag: before.migrationTag } : null,
      { supersede: supersedeMajor(major, new Date().toISOString(), '2099-01-01T00:00:00.000Z') },
    );
  };
  const post = (t: TenantId, s: ScopeId, path: string, body: unknown, headers: Record<string, string> = asStaff) =>
    app.request(`/tenants/${t}/scopes/${s}/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const notice = async (s: ScopeId, headers: Record<string, string> = asStaff) => {
    const res = await app.request(`/tenants/${installer}/scopes/${s}/release-notice`, { headers });
    expect(res.status, await res.clone().text()).toBe(200);
    return res.json();
  };
  /** The install review of what a move would bind, as the installer reads it (#3613). */
  const reviewOf = async (): Promise<{ versionId: string; digest: string }> => {
    const res = await app.request(`/tenants/${installer}/install-review?vertical=${encodeURIComponent(slug)}`, { headers: asInstaller });
    expect(res.status, await res.clone().text()).toBe(200);
    return ((await res.json()) as { review: { versionId: string; digest: string } }).review;
  };
  const scope = (s: ScopeId) => host.admin.getScopeRecord(staff, installer, s);
  const forksOf = async (s: ScopeId) =>
    (await host.admin.listScopes(staff, { tenantId: installer })).filter((x) => x.forkedFrom === s);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-adopt-major-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(SECRET, service),
      tenantTokenSecret: SECRET,
      provisionRetryDelaysMs: [1],
      resolveVerticalRef: async (ref: string) => deployment(ref),
    });
    for (const [id, name] of [[installer, 'installer'], [other, 'other']] as const) {
      await host.admin.createTenant(staff, { id, slug: name, name });
    }
    const token = async (t: TenantId) => {
      const minted = await app.request('/tenant-tokens', { method: 'POST', headers: asStaff, body: JSON.stringify({ tenantId: t }) });
      return { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, 'content-type': 'application/json' };
    };
    asInstaller = await token(installer);
    asOther = await token(other);

    // A listed app of another tenant: major 1 served from its stem, then major 2 from a script of its own.
    await host.admin.registerVertical(staff, { slug, name: 'Shelf', source: 'cli', ownerTenant: other, listed: true });
    v100 = await publish(slug, '1.0.0', [MIGRATION_1]);
    v110 = await publish(slug, '1.1.0', [MIGRATION_1]);
    v200 = await publish(slug, '2.0.0', [MIGRATION_1, MIGRATION_2]);
    await host.admin.setVerticalServing(staff, slug, { ref: stem, versionId: v110, doClasses: ['ScopeDO'], migrationTag: 'v1' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('tells an install on the earlier major what was applied within it, and that a newer major is there', async () => {
    const s = await install(slug, stem, v100, rows('a'));
    await releaseMajor(slug, m2, v200, 1);
    expect(await notice(s, asInstaller)).toEqual({
      vertical: slug,
      running: { versionId: v110, version: '1.1.0', major: 1 },
      // Same migration digest: a code-only update, which already runs for the install.
      update: { from: { versionId: v100, version: '1.0.0' }, to: { versionId: v110, version: '1.1.0' }, badge: 'code-only', at: null },
      newerMajor: { versionId: v200, version: '2.0.0', major: 2, endsAt: '2099-01-01T00:00:00.000Z' },
      retirement: null,
    });
  });

  it('refuses a bind that would name another major than the scope runs, and moves nothing', async () => {
    const s = (await host.admin.listScopes(staff, { tenantId: installer }))[0]!.id;
    const res = await post(installer, s, 'version', { versionId: v200 }, asInstaller);
    expect(res.status, await res.clone().text()).toBe(409);
    expect(await res.json()).toMatchObject({ reason: 'cross_major_bind' });
    expect(await scope(s)).toMatchObject({ servingRef: stem, verticalVersionId: v100 });
    // Within its own major, the pointer still moves: that is the install acknowledging what it runs.
    expect((await post(installer, s, 'version', { versionId: v110 }, asInstaller)).status).toBe(200);
    expect((await notice(s)).update).toBeNull();
  });

  it('refuses a move to a major other than the newest, and another tenant reaching the install', async () => {
    const s = (await host.admin.listScopes(staff, { tenantId: installer }))[0]!.id;
    const stale = await post(installer, s, 'adopt-major', { major: 3 }, asInstaller);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ reason: 'major_not_newest' });
    expect((await post(installer, s, 'adopt-major', { major: 2 }, asOther)).status).toBe(403);
    expect(await scope(s)).toMatchObject({ servingRef: stem });
    expect(await forksOf(s)).toEqual([]);
  });

  it('leaves the earlier script serving the scope intact when a promote lands mid-move, or the restore fails', async () => {
    const s = (await host.admin.listScopes(staff, { tenantId: installer }))[0]!.id;
    const v201 = await publish(slug, '2.0.1', [MIGRATION_1, MIGRATION_2]);
    hooks.onExport = async () => {
      hooks.onExport = undefined;
      const now = await host.admin.verticalServing(staff, slug);
      await host.admin.setVerticalServing(staff, slug, { ...now!, versionId: v201 }, now);
    };
    const raced = await post(installer, s, 'adopt-major', { major: 2 }, asInstaller);
    expect(raced.status, await raced.clone().text()).toBe(409);
    expect(await raced.json()).toMatchObject({ reason: 'major_move_stale' });
    expect(await scope(s)).toMatchObject({ servingRef: stem, verticalVersionId: v110 });
    expect(storeOf(stem).get(s)).toEqual(rows('a'));
    // The snapshot taken before the refused flip is reaped with it.
    expect(await forksOf(s)).toEqual([]);

    hooks.failRestore = true;
    try {
      const failed = await post(installer, s, 'adopt-major', { major: 2 }, asInstaller);
      expect(failed.status).toBe(500);
    } finally {
      hooks.failRestore = false;
    }
    expect(await scope(s)).toMatchObject({ servingRef: stem, verticalVersionId: v110 });
    expect(storeOf(stem).get(s)).toEqual(rows('a'));
    expect(await forksOf(s)).toEqual([]);
  });

  it('refuses a scope over the copy size before it binds a store or takes a snapshot', async () => {
    const s = (await host.admin.listScopes(staff, { tenantId: installer }))[0]!.id;
    hooks.size = 1024 ** 4;
    try {
      const big = await post(installer, s, 'adopt-major', { major: 2 }, asInstaller);
      expect(big.status).toBe(413);
    } finally {
      hooks.size = undefined;
    }
    expect(await scope(s)).toMatchObject({ servingRef: stem });
    expect(await forksOf(s)).toEqual([]);
  });

  // D-84 (#3614): the move binds the version whose review the tenant read, and no other.
  it('refuses a move whose review is of a version, or of rows, that are not what it would bind now, and moves nothing', async () => {
    const s = (await host.admin.listScopes(staff, { tenantId: installer }))[0]!.id;
    const read = await reviewOf();
    // The digest of the version it would bind, altered: what the review showed is not what is there.
    const tampered = await post(installer, s, 'adopt-major', { major: 2, review: { ...read, digest: 'f'.repeat(64) } }, asInstaller);
    expect(tampered.status).toBe(409);
    expect(await tampered.json()).toMatchObject({ reason: 'install_review_stale', detail: expect.stringContaining('review it again') });
    // A release published between the review and Move: the version the move would bind is another.
    const v202 = await publish(slug, '2.0.2', [MIGRATION_1, MIGRATION_2]);
    const now = (await host.admin.verticalServing(staff, slug))!;
    await host.admin.setVerticalServing(staff, slug, { ...now, versionId: v202 }, now);
    const late = await post(installer, s, 'adopt-major', { major: 2, review: read }, asInstaller);
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ reason: 'install_review_stale', detail: expect.stringContaining('a newer version') });
    expect(await scope(s)).toMatchObject({ servingRef: stem });
    expect(await forksOf(s)).toEqual([]);
    expect((await reviewOf()).versionId).toBe(v202);
  });

  it('moves the install by its tenant’s choice: snapshot first, data onto the newer script, then the route', async () => {
    const s = (await host.admin.listScopes(staff, { tenantId: installer }))[0]!.id;
    const current = (await host.admin.verticalServing(staff, slug))!;
    const res = await post(installer, s, 'adopt-major', { major: 2, review: await reviewOf() }, asInstaller);
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as { snapshot: ScopeId };
    expect(body).toMatchObject({
      moved: s, vertical: slug, major: 2, servingRef: m2, versionId: current.versionId,
      from: { major: 1, ref: stem, versionId: v110 },
    });
    expect(await scope(s)).toMatchObject({ servingRef: m2, verticalVersionId: current.versionId });
    expect(storeOf(m2).get(s)).toEqual(rows('a'));
    // The rollback point: a fork of the install, on the earlier script, which expires.
    const snap = await host.admin.getScopeRecord(staff, installer, body.snapshot);
    expect(snap).toMatchObject({ forkedFrom: s, servingRef: stem });
    expect(snap?.expiresAt).toEqual(expect.any(String));
    expect(storeOf(stem).get(body.snapshot)).toEqual(rows('a'));

    const told = await notice(s, asInstaller);
    expect(told).toMatchObject({ running: { versionId: current.versionId, major: 2 }, update: null, newerMajor: null });
    // Retried after it landed: answered, and nothing moves again.
    const again = await post(installer, s, 'adopt-major', { major: 2 }, asInstaller);
    expect(await again.json()).toMatchObject({ alreadyOnMajor: true, servingRef: m2 });
    expect((await forksOf(s)).length).toBe(1);
  });

  it('keeps the rollback point when the route has changed and what follows it fails', async () => {
    const apart = 'shelf-r';
    const from = stableDeploymentRefFor(apart);
    const to = majorServingRefFor(apart, 2);
    await host.admin.registerVertical(staff, { slug: apart, name: 'Shelf R', source: 'cli', ownerTenant: other, listed: true });
    const one = await publish(apart, '1.0.0', [MIGRATION_1]);
    const two = await publish(apart, '2.0.0', [MIGRATION_1, MIGRATION_2]);
    await host.admin.setVerticalServing(staff, apart, { ref: from, versionId: one, doClasses: ['ScopeDO'], migrationTag: 'v1' });
    const s = await install(apart, from, one, rows('r'));
    await releaseMajor(apart, to, two, 1);
    const reassert = vi.spyOn(host.admin, 'reassertSystemSwitches').mockRejectedValue(new ControlPlaneError(503, 'the deployment did not answer'));
    try {
      expect((await post(installer, s, 'adopt-major', { major: 2 })).status).toBe(503);
    } finally {
      reassert.mockRestore();
    }
    expect(await scope(s)).toMatchObject({ servingRef: to });
    const [kept] = await forksOf(s);
    expect(storeOf(from).get(kept!.id)).toEqual(rows('r'));
  });

  it('refuses a move whose newer major does not continue from the migrations the scope applied', async () => {
    const diverged = 'shelf-b';
    await host.admin.registerVertical(staff, { slug: diverged, name: 'Shelf B', source: 'cli', ownerTenant: other, listed: true });
    const one = await publish(diverged, '1.0.0', [MIGRATION_1]);
    const two = await publish(diverged, '2.0.0', [{ ...MIGRATION_1, sql: 'CREATE TABLE books (id INTEGER)' }]);
    const stemB = stableDeploymentRefFor(diverged);
    await host.admin.setVerticalServing(staff, diverged, { ref: stemB, versionId: one, doClasses: ['ScopeDO'], migrationTag: 'v1' });
    const s = await install(diverged, stemB, one, rows('b'));
    await releaseMajor(diverged, majorServingRefFor(diverged, 2), two, 1);
    const res = await post(installer, s, 'adopt-major', { major: 2 }, asInstaller);
    expect(res.status).toBe(409);
    const refusal = (await res.json()) as { reason: string; detail: string };
    expect(refusal.reason).toBe('major_migrations_diverge');
    expect(refusal.detail).toContain('shelf@0001-init has different SQL in major 2');
    expect(await scope(s)).toMatchObject({ servingRef: stemB });
    expect(await forksOf(s)).toEqual([]);
    expect(storeOf(stemB).get(s)).toEqual(rows('b'));
  });

  it('refuses a move from a major that holds state the move does not carry, and moves nothing', async () => {
    const own = 'shelf-d';
    await host.admin.registerVertical(staff, { slug: own, name: 'Shelf D', source: 'cli', ownerTenant: other, listed: true });
    const one = await publish(own, '1.0.0', [MIGRATION_1], ['NotesDO']);
    const two = await publish(own, '2.0.0', [MIGRATION_1, MIGRATION_2]);
    const stemD = stableDeploymentRefFor(own);
    await host.admin.setVerticalServing(staff, own, { ref: stemD, versionId: one, doClasses: ['ScopeDO', 'NotesDO'], migrationTag: 'v1' });
    const s = await install(own, stemD, one, rows('d'));
    await releaseMajor(own, majorServingRefFor(own, 2), two, 1);
    const res = await post(installer, s, 'adopt-major', { major: 2 }, asInstaller);
    expect([res.status, await res.json()]).toEqual([409, expect.objectContaining({ detail: expect.stringContaining('holds state the platform cannot move (NotesDO)') })]);
    expect(await scope(s)).toMatchObject({ servingRef: stemD, verticalVersionId: one });
    expect(await forksOf(s)).toEqual([]);
  });

  // The names are the publisher's and staff's: a tenant that installed another's app is told that something stayed.
  it.each([
    ['the publisher, by its name', 'shelf-e', () => installer, true],
    ["another's installer, without it", 'shelf-f', () => other, false],
  ] as const)('moves an install whose app dropped a class of its own within the major it leaves, and tells %s', async (_who, own, owner, named) => {
    await host.admin.registerVertical(staff, { slug: own, name: own, source: 'cli', ownerTenant: owner(), listed: true });
    const one = await publish(own, '1.5.0', [MIGRATION_1]);
    const two = await publish(own, '2.0.0', [MIGRATION_1, MIGRATION_2]);
    const stemE = stableDeploymentRefFor(own);
    // The script was given the class by an earlier 1.x, and keeps it on record.
    await host.admin.setVerticalServing(staff, own, { ref: stemE, versionId: one, doClasses: ['ScopeDO', 'NotesDO'], migrationTag: 'v1' });
    const s = await install(own, stemE, one, rows('e'));
    await releaseMajor(own, majorServingRefFor(own, 2), two, 1);
    const res = await post(installer, s, 'adopt-major', { major: 2 }, asInstaller);
    const names = { vertical: own, script: stemE, classes: ['NotesDO'] };
    const classesLeft = named ? names : { withheld: true };
    expect([res.status, await res.json()]).toEqual([200, expect.objectContaining({ versionId: two, tables: 1, classesLeft })]);
    expect(await scope(s)).toMatchObject({ servingRef: majorServingRefFor(own, 2), verticalVersionId: two });
    const logged = async (headers: Record<string, string>) => {
      const log = await app.request(`/admin-log?tenantId=${installer}&scopeId=${s}&action=bindScopeVersion`, { headers });
      return ((await log.json()) as { entries: { after: Record<string, unknown> }[] }).entries.find((e) => e.after.versionId === two)!.after;
    };
    expect([(await logged(asStaff)).classesLeft, (await logged(asInstaller)).classesLeft]).toEqual([names, classesLeft]);
  });

  // K-65: each install is told about the update within its major after its pointer caught up, from
  // `prod`'s history on the newest major and from the earlier major's own record of its release.
  it('tells an install about the release that landed within the major its script serves, badged and dated', async () => {
    const shelfC = 'shelf-c';
    const stemC = stableDeploymentRefFor(shelfC);
    await host.admin.registerVertical(staff, { slug: shelfC, name: 'Shelf C', source: 'cli', ownerTenant: other, listed: true });
    const c100 = await publish(shelfC, '1.0.0', [MIGRATION_1]);
    const c110 = await publish(shelfC, '1.1.0', [MIGRATION_1]);
    const c111 = await publish(shelfC, '1.1.1', [MIGRATION_1, MIGRATION_2]);
    const c200 = await publish(shelfC, '2.0.0', [MIGRATION_1, MIGRATION_2]);
    const serve = (versionId: string, was: string | null) => host.admin.setVerticalServing(
      staff, shelfC, { ref: stemC, versionId, doClasses: ['ScopeDO'], migrationTag: 'v1' },
      was ? { ref: stemC, versionId: was, doClasses: ['ScopeDO'], migrationTag: 'v1' } : null,
    );
    await host.admin.promoteVersion(staff, shelfC, 'prod', c100);
    await serve(c100, null);
    const s = await install(shelfC, stemC, c100, rows('c'));
    // A promote within major 1, the scope's pointer caught up with it as the promote moves it.
    await host.admin.promoteVersion(staff, shelfC, 'prod', c110);
    await serve(c110, c100);
    await host.admin.bindScopeVersion(staff, installer, s, c110);
    const [moved] = await host.admin.listChannelHistory(staff, shelfC, 'prod', { limit: 1 });
    expect((await notice(s, asInstaller)).update).toEqual({
      from: { versionId: c100, version: '1.0.0' }, to: { versionId: c110, version: '1.1.0' }, badge: 'code-only', at: moved!.at,
    });

    // Major 2 supersedes it; a release into major 1 lands on its own script and is told the same way.
    await releaseMajor(shelfC, majorServingRefFor(shelfC, 2), c200, 1);
    expect((await notice(s)).update).toBeNull();
    await host.admin.setVerticalServing(
      staff, shelfC, { ref: stemC, versionId: c111, doClasses: ['ScopeDO'], migrationTag: 'v1' },
      { ref: stemC, versionId: c110, doClasses: ['ScopeDO'], migrationTag: 'v1' }, { earlierMajor: 1 },
    );
    await host.admin.bindScopeVersion(staff, installer, s, c111);
    expect(await notice(s, asInstaller)).toMatchObject({
      running: { versionId: c111, major: 1 },
      update: { from: { versionId: c110 }, to: { versionId: c111 }, badge: 'schema-change', at: expect.any(String) },
      newerMajor: { versionId: c200, major: 2 },
    });
  });
});
