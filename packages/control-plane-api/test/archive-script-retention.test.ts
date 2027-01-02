import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SCOPE_STORE_BINDING } from './held-manifest.js';
import { plantRetiredChannelMove } from './setup/retired-channel-row.js';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { SIGN_IN_RECORDS_MOVE_ID, ulid, type HostAdmin } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ScriptMissingError } from '../src/wfp.js';
import {
  ARCHIVE_SCRIPTS_READ_PER_APP,
  archiveScriptDeleteRefusal,
  createWfpScriptBindingsReader,
  deploymentRefFor,
  DEV_ACTOR_HEADER,
  pruneArchiveScripts,
  recentlyPromotedVersions,
  UNSAFE_devPlatformActorAuth,
  type ArchiveScriptHolds,
} from '../src/index.js';
import { brokerSafeDeleter, brokerScriptHoldKey } from '../src/broker-script-hold.js';

const DAY = 86_400_000;

const bound = (name: string, class_name: string) => ({ type: 'durable_object_namespace', name, class_name });
/** The manifest of an app that keeps nothing but the scope's own store, and the bindings its scripts answer. */
const PLAIN = JSON.stringify({
  version: '1.0.0', entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'], bindings: [SCOPE_STORE_BINDING],
  digests: { manifest: 'm', permission: 'p', migration: 'g' }, registry: { permissions: [], roles: [], entityGrants: [] },
});
const plainBindings = async (): Promise<readonly unknown[]> => [SCOPE_STORE_BINDING];

describe('archiveScriptDeleteRefusal', () => {
  const slug = 'acme-ledger';
  const id = ulid();
  const ref = deploymentRefFor(slug, id);
  const now = Date.parse('2026-12-21T12:00:00Z');
  const version = { id, deploymentRef: ref, admission: 'admitted' as const, createdAt: new Date(now - 30 * DAY).toISOString(), bundlePrunedAt: null };
  const holds: ArchiveScriptHolds = {
    vertical: { servingRef: 'acme-ledger', servingVersionId: ulid(), earlierMajors: [] },
    recentlyPromoted: new Set(),
    wayBacks: new Set(),
    unreadablyPromoted: new Set(),
    scopes: [],
    environments: [],
    copies: [],
  };
  const scope = { id: scopeId.parse(ulid()), tenantId: tenantId.parse(ulid()), status: 'active' as const, servingRef: null, verticalVersionId: null, provisionedVersionId: null };

  it('lets go a script nothing holds, past its grace', () => {
    expect(archiveScriptDeleteRefusal({ slug, version, holds, now })).toBeNull();
  });

  it.each([
    ['a script not minted for the version', { version: { ...version, deploymentRef: slug } }, 'not the script a push'],
    ['an already pruned version', { version: { ...version, bundlePrunedAt: '2026-12-01T00:00:00Z' } }, 'was pruned'],
    ['a pending admission', { version: { ...version, admission: 'pending' as const } }, 'admission is pending'],
    ['the version production runs', { holds: { ...holds, vertical: { ...holds.vertical, servingVersionId: id } } }, 'production runs'],
    ['an earlier major', { holds: { ...holds, vertical: { ...holds.vertical, earlierMajors: [{ major: 1, ref: `${slug}_m1`, versionId: id, doClasses: [], migrationTag: 'v1', supersededAt: version.createdAt, endsAt: version.createdAt }] } } }, 'earlier major'],
    ['a scope served from it', { holds: { ...holds, scopes: [{ ...scope, status: 'archived' as const, servingRef: ref }] } }, 'is served from it'],
    ['a scope bound to the version', { holds: { ...holds, scopes: [{ ...scope, verticalVersionId: id }] } }, 'bound to the version'],
    ['a scope provisioned at the version', { holds: { ...holds, scopes: [{ ...scope, provisionedVersionId: id }] } }, 'bound to the version'],
    ['an environment serving from it', { holds: { ...holds, environments: [{ serving: { ref, versionId: id } as never }] } }, 'environment serves'],
    ['a copy not done', { holds: { ...holds, copies: [{ tenantId: scope.tenantId, scopeId: scope.id, scriptRef: ref, state: 'kept' as const }] } }, 'kept copy'],
    ['a living scope moved from it, its own copy there done', { holds: { ...holds, scopes: [{ ...scope, status: 'archived' as const, servingRef: slug }], copies: [{ tenantId: scope.tenantId, scopeId: scope.id, scriptRef: ref, state: 'done' as const }] } }, '(archived) was moved from it'],
    ['a push inside the grace', { version: { ...version, createdAt: new Date(now - 13 * DAY).toISOString() } }, 'less than 14 days'],
    ['the way back of a script on the host', { holds: { ...holds, wayBacks: new Set([id]) } }, 'way back'],
    ['a recent promotion', { holds: { ...holds, recentlyPromoted: new Set([id]) } }, 'last 5 promotions'],
    ['a history row that cannot be read', { holds: { ...holds, unreadablyPromoted: new Set([id]) } }, 'cannot read'],
  ])('keeps it for %s', (_what, change, reason) => {
    expect(archiveScriptDeleteRefusal({ slug, version, holds, now, ...change })).toContain(reason);
  });

  it('holds a script older than what the ledger covers, unless it is deleted already', () => {
    const at = (createdAt: string) => ({ slug, version: { ...version, createdAt }, holds, now });
    expect(archiveScriptDeleteRefusal(at('2026-10-31T23:59:59.999Z'))).toMatch(/older than the record of moves/);
    expect(archiveScriptDeleteRefusal(at('2026-11-01T00:00:00.000Z'))).toBeNull();
    expect(archiveScriptDeleteRefusal({ ...at('2026-10-01T00:00:00.000Z'), gone: true })).toBeNull();
  });

  it('holds nothing for a reaped scope, its done copy or its stranded one (#5537: deleting the script ends it)', () => {
    const reaped = { ...holds, scopes: [{ ...scope, status: 'reaped' as const, servingRef: ref, verticalVersionId: id }], copies: (['done', 'stranded'] as const).map((state) => ({ tenantId: scope.tenantId, scopeId: scope.id, scriptRef: ref, state })) };
    expect(archiveScriptDeleteRefusal({ slug, version, holds: reaped, now })).toBeNull();
  });
});

it('keeps the last N promotions, a version counted once, and every version an unreadable row names', async () => {
  const entry = (channel: string, versionId: string, day: number, fromVersionId: string | null = null) =>
    ({ id: ulid(), verticalSlug: 'ledger', channel, versionId, fromVersionId, actor: 'a', at: new Date(Date.UTC(2026, 11, day)).toISOString() });
  const history = [
    entry('prod', 'a', 1), entry('prod', 'b', 2), entry('prod', 'a', 3), entry('prod', 'c', 4),
    // Three on a retired channel: all are kept, the oldest and what it replaced included.
    entry('dev', 'd', 1, 'e'), entry('dev', 'f', 2), entry('dev', 'g', 3),
    // A prod row that fails the schema some other way is held the same way.
    { ...entry('prod', 'h', 1), at: 'not a date' },
  ];
  const admin = { listStoredChannelHistory: async () => history } as unknown as HostAdmin;
  expect([...(await recentlyPromotedVersions(admin, platformActorId.parse(ulid()), 'ledger', 2))].sort()).toEqual(['a', 'c', 'd', 'e', 'f', 'g', 'h']);
});

/** #3466: the deleter every pass is given takes a hold on the script, two calls more a version. */
it('takes the versions its budget pays for, and leaves the script whose broker is held', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-archive-budget-'));
  const host = new SqliteScopeHost({ dir });
  try {
    const staff = platformActorId.parse(ulid());
    const owner = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: owner, slug: 'acme', name: 'Acme' });
    await host.admin.registerVertical(staff, { slug: 'ledger', name: 'Ledger', source: 'cli', ownerTenant: owner });
    const refs: string[] = [];
    const publish = async (i: number) => {
      const id = ulid();
      refs.push(deploymentRefFor('ledger', id));
      await host.admin.publishVersion(staff, { id, verticalSlug: 'ledger', version: `1.0.${i}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: refs[i]!, manifestJson: PLAIN });
      await host.admin.admitVersion(staff, id);
    };
    for (const i of [0, 1, 2]) await publish(i);
    let calls = 0;
    const owner2 = tenantId.parse(ulid());
    /** How many pages the copy ledger answers with, all of another script. */
    let pages = 0;
    let at = 0;
    const ledger = async () => {
      at = (at + 1) % pages;
      return Array.from({ length: at === 0 ? 1 : 100 }, () => ({ scriptRef: 'another', moveId: ulid(), state: 'live' }));
    };
    const counted = new Proxy(host.admin, {
      get: (admin, key) => {
        const value = (key === 'listScopeScriptCopies' && pages > 0 ? ledger : Reflect.get(admin, key)) as unknown;
        return typeof value === 'function' ? (...args: unknown[]) => (calls++, (value as (...a: unknown[]) => unknown).apply(admin, args)) : value;
      },
    });
    const deleteScript = brokerSafeDeleter(counted, staff, async () => (calls++, { deleted: true }));
    const run = (subrequests: number, { now = Date.now() + 30 * DAY, ...opts }: { now?: number; graceDays?: number } = {}) => {
      [calls, at] = [0, 0];
      return pruneArchiveScripts({ admin: counted, actor: staff, deleteScript, readBindings: async () => (calls++, plainBindings()), now }, { mode: 'delete', rotation: 0, subrequests, ...opts });
    };
    // The first reads, the holds twice, the names and the serving script twice, and three calls for each of the
    // three scripts read are 24; each version deleted is five more.
    expect(await run(28)).toMatchObject({ skipped: ['ledger'], deleted: [] });
    const first = await run(34);
    expect([first.skipped, first.failed, first.deleted.length]).toEqual([[], [], 2]);
    expect(first.subrequests).toBe(calls);
    expect(calls).toBeLessThanOrEqual(34);

    const [left] = refs.filter((ref) => !first.deleted.includes(ref));
    await host.admin.holdStoreDriver(staff, { driver: brokerScriptHoldKey(left!), holder: 'move', mode: 'exclusive', ttlMs: 60_000 });
    const kept = await run(150);
    // Nothing was sent, so its version is no pruned one: it is served and judged again.
    expect([kept.failed, kept.held]).toEqual([[], [{ ref: left, reason: expect.stringMatching(/is being moved, or is shut/) }]]);
    expect(kept.deleted).not.toContain(left);
    const leftVersion = async () => (await host.admin.listVersions(staff, 'ledger')).find((v) => v.deploymentRef === left)!;
    expect((await leftVersion()).bundlePrunedAt ?? null).toBeNull();
    // An earlier pass's mark is taken back too: the script is there.
    await host.admin.markVersionBundlePruned(staff, 'ledger', (await leftVersion()).id);
    const again = await run(150, { now: Date.now() + 1000, graceDays: 0 });
    expect([again.failed, again.held.map((h) => h.ref)]).toEqual([[], [left]]);
    expect((await leftVersion()).bundlePrunedAt ?? null).toBeNull();

    // A ledger longer than the page the estimate counts: read whole where that fits, and else not used.
    await host.admin.releaseStoreDriverHold(staff, { driver: brokerScriptHoldKey(left!), holder: 'move' });
    const s = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: owner2, slug: 'other', name: 'Other' });
    await host.provisionScope(staff, { tenantId: owner2, scopeId: s, vertical: 'ledger' });
    for (const i of [3, 4]) await publish(i);
    pages = 6;
    const short = await run(40);
    expect([short.skipped, short.deleted]).toEqual([['ledger'], []]);
    expect(calls).toBeLessThanOrEqual(40);
    // By the estimate all three fit; by what the read cost, one.
    const whole = await run(41);
    expect([whole.skipped, whole.deleted.length]).toEqual([[], 1]);
    expect(calls).toBeLessThanOrEqual(41);
  } finally {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('the retention and the refusals it leads to, over the pure host', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  const slug = 'ledger';
  const deleteScript = vi.fn(async () => ({ deleted: true }));
  const deployVertical = vi.fn(async () => {});
  const fetchVerticalModules = vi.fn(async () => [
    { name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' },
  ]);
  let app: ReturnType<typeof createControlPlaneApi>;
  const versions: string[] = [];
  const later = () => Date.now() + 30 * DAY;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-archive-retention-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), deployVertical, fetchVerticalModules, deleteVerticalScript: deleteScript });
    const owner = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: owner, slug: 'acme', name: 'Acme' });
    await host.admin.registerVertical(staff, { slug, name: 'Ledger', source: 'cli', ownerTenant: owner });
    for (let i = 0; i < 3; i++) {
      const id = ulid();
      await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: `1.0.${i}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id), manifestJson: PLAIN });
      await host.admin.admitVersion(staff, id);
      versions.push(id);
    }
    await host.admin.promoteVersion(staff, slug, 'prod', versions[0]!);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('reports and deletes nothing inside the grace, nor in report mode', async () => {
    const young = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, readBindings: plainBindings, now: Date.now() }, { mode: 'delete', rotation: 0 });
    const report = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, readBindings: plainBindings, now: later() }, { mode: 'report', rotation: 0 });
    expect([young.candidates, report.candidates, report.deleted]).toEqual([0, 2, []]);
    expect(deleteScript).not.toHaveBeenCalled();
  });

  it('deletes at most its bound a pass, marks each version before its delete, and keeps the promoted one', async () => {
    const first = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, readBindings: plainBindings, now: later() }, { mode: 'delete', rotation: 0, deletesPerPass: 1 });
    const second = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, readBindings: plainBindings, now: later() }, { mode: 'delete', rotation: 0, deletesPerPass: 1 });
    const third = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, readBindings: plainBindings, now: later() }, { mode: 'delete', rotation: 0 });
    expect([first.deleted, second.deleted, third.candidates]).toEqual([[deploymentRefFor(slug, versions[1]!)], [deploymentRefFor(slug, versions[2]!)], 0]);
    const pruned = await Promise.all(versions.map(async (v) => Boolean((await host.admin.getVersion(staff, v))?.bundlePrunedAt)));
    expect(pruned).toEqual([false, true, true]);
  });

  it('keeps a marked version a candidate while its delete fails, and deletes it on a later pass', async () => {
    const id = ulid();
    await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: '1.0.9', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id), manifestJson: PLAIN });
    await host.admin.admitVersion(staff, id);
    const ref = deploymentRefFor(slug, id);
    const failing = vi.fn(async () => { throw new Error('upstream 503'); });
    // No grace, so the mark lands inside the retry window of the next pass.
    const pass = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript: failing, readBindings: plainBindings, now: Date.now() + 1000 }, { mode: 'delete', rotation: 0, graceDays: 0 });
    expect(pass.failed).toContainEqual({ ref, error: 'upstream 503' });
    expect((await host.admin.getVersion(staff, id))?.bundlePrunedAt).toEqual(expect.any(String));
    const retried = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, readBindings: plainBindings, now: Date.now() + 1000 }, { mode: 'delete', rotation: 0, graceDays: 0 });
    expect(retried.deleted).toContain(ref);
  });

  it('takes a new candidate before retrying one an earlier pass marked, so a busy app keeps draining', async () => {
    for (let i = 0; i < 2; i++) {
      const id = ulid();
      await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id), manifestJson: PLAIN });
      await host.admin.admitVersion(staff, id);
    }
    const gone = new Set<string>();
    const once = vi.fn(async (ref: string) => {
      const deleted = !gone.has(ref);
      gone.add(ref);
      return { deleted };
    });
    // One `now`, inside the retry window of the first pass's mark.
    const at = Date.now() + 1000;
    const run = () => pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript: once, readBindings: plainBindings, now: at }, { mode: 'delete', rotation: 0, graceDays: 0, deletesPerPass: 1 });
    const first = await run();
    const second = await run();
    expect(first.deleted).toHaveLength(1);
    expect(second.deleted).toHaveLength(1);
    expect(second.deleted[0]).not.toBe(first.deleted[0]);
  });

  it('keeps the script of a version a scope came onto between the first read and the mark, and takes the mark back', async () => {
    const id = ulid();
    await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: '1.0.10', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id), manifestJson: PLAIN });
    await host.admin.admitVersion(staff, id);
    const ref = deploymentRefFor(slug, id);
    const real = host.admin.listScopes.bind(host.admin);
    let reads = 0;
    const spy = vi.spyOn(host.admin, 'listScopes').mockImplementation(async (...args: Parameters<typeof real>) => {
      const scopes = await real(...args);
      // The second read is the one after the mark: a bind that landed before the mark shows up there.
      return ++reads === 2 ? [...scopes, { id: scopeId.parse(ulid()), status: 'active', servingRef: null, verticalVersionId: id, provisionedVersionId: id } as unknown as (typeof scopes)[number]] : scopes;
    });
    deleteScript.mockClear();
    const pass = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, readBindings: plainBindings, now: later() + 1000 }, { mode: 'delete', rotation: 0 });
    spy.mockRestore();
    expect(pass.held.map((h) => h.ref)).toEqual([ref]);
    expect(deleteScript).not.toHaveBeenCalledWith(ref);
    expect((await host.admin.getVersion(staff, id))?.bundlePrunedAt ?? null).toBeNull();
  });

  describe('a script a scope was moved from, the scope since of another app', () => {
    const pushed = async () => {
      const id = ulid();
      await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id), manifestJson: PLAIN });
      await host.admin.admitVersion(staff, id);
      return { id, ref: deploymentRefFor(slug, id) };
    };
    const prune = (now = later() + 1000) => pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, readBindings: plainBindings, now }, { mode: 'delete', rotation: 0, deletesPerPass: 1 });
    const marked = async (id: string) => Boolean((await host.admin.getVersion(staff, id))?.bundlePrunedAt);
    /** A scope whose directory record names another app, with a `done` entry for its old copy on `ref`. */
    const movedAway = (ref: string, status = 'active') => {
      const at = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
      return { copies: [{ ...at, scriptRef: ref, state: 'done' as const }], scopes: [{ id: at.scopeId, tenantId: at.tenantId, status, servingRef: 'other', vertical: 'other' }], environmentRefs: [] };
    };
    // What the cases above left is pruned first, so each pass here judges only what its case pushed.
    beforeAll(async () => void (await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, readBindings: plainBindings, now: later() }, { mode: 'delete', rotation: 0 })));
    afterEach(() => void vi.restoreAllMocks());

    it('is passed over before the mark, and lets the pass take the next one; a reaped scope holds none', async () => {
      const [kept, next] = [await pushed(), await pushed()];
      deleteScript.mockClear();
      const asked = vi.spyOn(host.admin, 'scriptHolds').mockResolvedValue(movedAway(kept.ref));
      expect((await prune()).deleted).toEqual([next.ref]);
      expect(await marked(kept.id)).toBe(false);
      asked.mockResolvedValue(movedAway(kept.ref, 'reaped'));
      expect((await prune(later() + 40 * DAY)).deleted).toEqual([kept.ref]);
    });

    it('deletes the script a removed scope left sign-in records in, and the entry ends with it', async () => {
      const { ref } = await pushed();
      const [t, sc] = [tenantId.parse(ulid()), scopeId.parse(ulid())];
      await host.admin.createTenant(staff, { id: t, slug: 'records-co', name: 'Records Co' });
      await host.provisionScope(staff, { tenantId: t, scopeId: sc, vertical: slug });
      await host.admin.archiveScope(staff, t, sc);
      await host.admin.beginScopeScriptReap(staff, t, sc);
      await host.admin.settleScopeScriptCopy(staff, t, sc, ref, SIGN_IN_RECORDS_MOVE_ID, 'eligible');
      await host.admin.reapScope(staff, t, sc);
      deleteScript.mockClear();
      expect((await prune(later() + 40 * DAY)).deleted).toEqual([ref]);
      expect((await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: sc })).map((c) => c.state)).toEqual(['done']);
    });

    it('is passed over with no ledger row at all, where the script is older than what the ledger covers', async () => {
      const [old, next] = [await pushed(), await pushed()];
      const directory = (host as unknown as { directory: { prepare(q: string): { run(...a: unknown[]): unknown } } }).directory;
      directory.prepare('UPDATE vertical_versions SET created_at = ? WHERE id = ?').run('2026-10-01T00:00:00.000Z', old.id);
      deleteScript.mockClear();
      expect((await prune(later() + 40 * DAY)).deleted).toEqual([next.ref]);
      expect(await marked(old.id)).toBe(false);
    });

    it('is kept, and its mark taken back, where the scope moved between the first read and the mark, or the second read fails', async () => {
      const { id, ref } = await pushed();
      deleteScript.mockClear();
      const free = { copies: [], scopes: [], environmentRefs: [] };
      vi.spyOn(host.admin, 'scriptHolds')
        .mockResolvedValueOnce(free).mockResolvedValueOnce(movedAway(ref))
        .mockResolvedValueOnce(free).mockRejectedValueOnce(new Error('directory unavailable'));
      for (const reason of ['was moved from it', 'could not be read: directory unavailable']) {
        expect((await prune(later() + 40 * DAY)).held).toEqual([{ ref, reason: expect.stringContaining(reason) }]);
        expect(await marked(id)).toBe(false);
      }
      expect(deleteScript).not.toHaveBeenCalled();
      // Nothing holds it any more, so the next case starts without it.
      vi.restoreAllMocks();
      expect((await prune(later() + 40 * DAY)).deleted).toEqual([ref]);
    });
  });

  it('keeps the script of a version production came onto between the first read and the mark', async () => {
    const id = ulid();
    await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id), manifestJson: PLAIN });
    await host.admin.admitVersion(staff, id);
    const ref = deploymentRefFor(slug, id);
    const real = host.admin.listVerticals.bind(host.admin);
    let reads = 0;
    const spy = vi.spyOn(host.admin, 'listVerticals').mockImplementation(async (...args: Parameters<typeof real>) => {
      const verticals = await real(...args);
      // The second read is the app's own, after the mark: a serve that landed before the mark shows up there.
      return ++reads === 2 ? verticals.map((v) => (v.slug === slug ? { ...v, servingVersionId: id } : v)) : verticals;
    });
    deleteScript.mockClear();
    const pass = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, readBindings: plainBindings, now: later() + 1000 }, { mode: 'delete', rotation: 0 });
    spy.mockRestore();
    expect(pass.held).toContainEqual({ ref, reason: expect.stringContaining('production runs the version') });
    expect(deleteScript).not.toHaveBeenCalledWith(ref);
    expect((await host.admin.getVersion(staff, id))?.bundlePrunedAt ?? null).toBeNull();
  });

  it('skips an app whose holds would not fit the pass budget, and spends nothing more on it', async () => {
    const pass = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, readBindings: plainBindings, now: later() + 3000 }, { mode: 'report', rotation: 0, subrequests: 3 });
    expect([pass.skipped, pass.candidates]).toEqual([[slug], 0]);
    expect(pass.subrequests).toBeLessThanOrEqual(3);
  });

  it('spends no more than its budget where the app has environments, each with a script of its own to ask about', async () => {
    const verticals = (await host.admin.listVerticals(staff)).filter((v) => v.slug === slug).map((v) => ({ ...v, ownerTenant: ulid() }));
    const environments = Array.from({ length: 8 }, (_, i) => ({ serving: { ref: `${slug}-env${i}` }, earlierMajors: [{ ref: `${slug}-env${i}-old` }] }));
    const apps = vi.spyOn(host.admin, 'listVerticals').mockResolvedValue(verticals as never);
    const envs = vi.spyOn(host.admin, 'listEnvironments').mockResolvedValue(environments as never);
    const run = (subrequests?: number) => pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, readBindings: plainBindings, now: later() + 3000 }, { mode: 'report', rotation: 0, ...(subrequests ? { subrequests } : {}) });
    try {
      const whole = (await run()).subrequests;
      for (let budget = 4; budget <= whole; budget++) expect((await run(budget)).subrequests, `a budget of ${budget}`).toBeLessThanOrEqual(budget);
    } finally {
      apps.mockRestore();
      envs.mockRestore();
    }
  });

  it('reads the whole copy ledger of a scope, past its first page, and keeps a script an entry on a later page names', async () => {
    const id = ulid();
    await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: '1.0.11', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id), manifestJson: PLAIN });
    await host.admin.admitVersion(staff, id);
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'copies-co', name: 'Copies Co' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
    const report = () => pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, readBindings: plainBindings, now: later() + 2000 }, { mode: 'report', rotation: 0 });
    const without = (await report()).candidates;
    // 100 entries on other scripts fill the first page; the one that names this version's script is the 101st.
    for (let i = 0; i < 100; i++) await host.admin.recordScopeScriptCopy(staff, t, s, `aaa-filler-${String(i).padStart(3, '0')}`, ulid(), { role: 'source' });
    await host.admin.recordScopeScriptCopy(staff, t, s, deploymentRefFor(slug, id), ulid(), { role: 'source' });
    expect((await report()).candidates).toBe(without - 1);
  });

  it('refuses to promote a pruned version, naming the retention, before anything moves', async () => {
    fetchVerticalModules.mockClear();
    const res = await app.request(`/verticals/${slug}/channels/prod/promote`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ versionId: versions[1] }),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { detail: string }).detail).toMatch(/bundle was deleted on .* by the archive-script retention/);
    expect((await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId).toBe(versions[0]);
    expect(fetchVerticalModules).not.toHaveBeenCalled();
  });

  it('refuses to bind a scope to a pruned version, or to preview one, before anything moves', async () => {
    const bind = await app.request(`/tenants/${tenantId.parse(ulid())}/scopes/${scopeId.parse(ulid())}/version`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ versionId: versions[1] }),
    });
    expect(bind.status).toBe(409);
    expect(((await bind.json()) as { detail: string }).detail).toMatch(/bundle was deleted on/);
    const preview = await app.request(`/verticals/${slug}/previews`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ tag: 'pr-1', versionId: versions[1], empty: true }),
    });
    expect([preview.status, ((await preview.json()) as { detail?: string }).detail]).toEqual([409, expect.stringMatching(/bundle was deleted on/)]);
  });
});

describe("a script that declares a data class of the app's own", () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const deleteScript = vi.fn(async () => ({ deleted: true }));
  const NOTES = [SCOPE_STORE_BINDING, bound('NOTES', 'NotesDO')];
  let apps = 0;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-retention-own-classes-'));
    host = new SqliteScopeHost({ dir });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** An app served from `<slug>`, with old versions nothing holds; each script answers what `scripts` says of it, or fails. */
  const world = async (count = 1, manifest: unknown = { doClasses: ['ScopeDO'], bindings: [SCOPE_STORE_BINDING] }) => {
    deleteScript.mockClear();
    const slug = `own-${++apps}`;
    await host.admin.registerVertical(staff, { slug, name: 'Own', source: 'cli' });
    const olds: { id: string; ref: string }[] = [];
    for (let i = 0; i < count; i++) {
      const id = ulid();
      const ref = deploymentRefFor(slug, id);
      await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: ref, manifestJson: typeof manifest === 'string' ? manifest : JSON.stringify(manifest) });
      await host.admin.admitVersion(staff, id);
      olds.push({ id, ref });
    }
    const scripts = new Map<string, readonly unknown[] | Error>([[slug, [SCOPE_STORE_BINDING]], ...olds.map((o) => [o.ref, typeof manifest === 'string' ? [SCOPE_STORE_BINDING] : (manifest as { bindings: unknown[] }).bindings] as const)]);
    const readBindings = vi.fn(async (ref: string) => {
      const answer = scripts.get(ref) ?? new Error('not asked for');
      if (answer instanceof Error) throw answer;
      return answer;
    });
    const real = host.admin;
    const writes: string[] = [];
    // The pass sees this app alone, served from `<slug>`, and every call it makes is named.
    const admin = new Proxy(real, {
      get: (target, key, receiver) => {
        const value = Reflect.get(target, key, receiver) as unknown;
        if (typeof value !== 'function') return value;
        return async (...args: unknown[]) => {
          if (!/^(list|version|scriptHolds|scriptScopeForm)/.test(String(key))) writes.push(String(key));
          if (key === 'listVerticals') return (await real.listVerticals(staff)).filter((v) => v.slug === slug).map((v) => ({ ...v, servingRef: slug }));
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    const run = (mode: 'report' | 'delete', rotation = 0, now = Date.now() + 30 * DAY) =>
      pruneArchiveScripts({ admin, actor: staff, deleteScript, readBindings, now }, { mode, rotation, graceDays: 0 });
    return { slug, old: olds[0]!, olds, scripts, readBindings, writes, run };
  };

  it('is a candidate where the app has none, and where the serving script binds the same class', async () => {
    const plain = await world();
    expect(await plain.run('report')).toMatchObject({ candidates: 1, held: [], unread: 0 });
    const both = await world(1, { doClasses: ['ScopeDO', 'NotesDO'], bindings: NOTES });
    both.scripts.set(both.slug, NOTES);
    expect(await both.run('report')).toMatchObject({ candidates: 1, held: [] });
    expect((await both.run('delete')).deleted).toEqual([both.old.ref]);
  });

  const declared = { doClasses: ['ScopeDO', 'NotesDO'], bindings: NOTES };
  type World = Awaited<ReturnType<typeof world>>;
  it.each<[string, unknown, (w: World) => void, RegExp]>([
    ['declared by its version and bound there, and not by the serving script', declared, (w) => w.scripts.set(w.old.ref, NOTES), /\(NotesDO\) that the serving script 'own-\d+' does not bind/],
    ['declared by its version and bound by nothing', { ...declared, bindings: [SCOPE_STORE_BINDING] }, () => {}, /\(NotesDO\) that the serving script/],
    ['whose script answers no binding', undefined, (w) => w.scripts.set(w.old.ref, []), /could not be read/],
    ['whose script answers no binding, its version declaring none', { doClasses: [], bindings: [] }, () => {}, /could not be read/],
    ['whose script answers without a class binding its version declares', undefined, (w) => w.scripts.set(w.old.ref, [{ type: 'plain_text', name: 'A' }]), /could not be read/],
    ['bound by the script and not in its version\'s manifest', undefined, (w) => w.scripts.set(w.old.ref, [SCOPE_STORE_BINDING, { ...bound('NOTES', 'NotesDO'), script_name: w.old.ref }]), /\(NotesDO\) that the serving script/],
    ['whose script cannot be read', undefined, (w) => w.scripts.set(w.old.ref, new Error('upstream 503')), /could not be read/],
    ['whose script the namespace does not answer', undefined, (w) => w.scripts.set(w.old.ref, new ScriptMissingError('gone')), /could not be read/],
    ['whose script answers a class binding with no class', undefined, (w) => w.scripts.set(w.old.ref, [{ type: 'durable_object_namespace', name: 'NOTES' }]), /could not be read/],
    ['whose manifest cannot be read', '{ not json', () => {}, /could not be read/],
    ['where the serving script cannot be read', declared, (w) => w.scripts.set(w.slug, new Error('upstream 503')), /which of them the serving script 'own-\d+' binds could not be read/],
  ])('holds one %s, in either mode, and deletes and marks nothing', async (_what, manifest, arrange, reason) => {
    const w = await world(1, manifest);
    arrange(w);
    for (const mode of ['report', 'delete'] as const) {
      expect(await w.run(mode)).toMatchObject({ candidates: 0, deleted: [], failed: [], held: [{ ref: w.old.ref, reason: expect.stringMatching(reason) }] });
    }
    expect([deleteScript.mock.calls, w.writes]).toEqual([[], []]);
  });

  it('is held, and its mark taken back, where the app came to be served without the class after the first read', async () => {
    const w = await world(1, declared);
    w.scripts.set(w.old.ref, NOTES);
    let reads = 0;
    const read = w.readBindings.getMockImplementation()!;
    w.readBindings.mockImplementation(async (ref) => (ref === w.slug ? (++reads === 1 ? NOTES : [SCOPE_STORE_BINDING]) : read(ref)));
    expect(await w.run('delete')).toMatchObject({ candidates: 1, deleted: [], held: [{ ref: w.old.ref, reason: expect.stringContaining('NotesDO') }] });
    expect(deleteScript).not.toHaveBeenCalled();
    expect((await host.admin.getVersion(staff, w.old.id))?.bundlePrunedAt ?? null).toBeNull();
  });

  it('is named in the report where an install was moved from it, and its bindings are not asked for', async () => {
    const w = await world(1, declared);
    const at = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
    const asked = vi.spyOn(host.admin, 'scriptHolds').mockResolvedValue({
      copies: [{ ...at, scriptRef: w.old.ref, moveId: ulid(), state: 'done' }],
      scopes: [{ id: at.scopeId, tenantId: at.tenantId, status: 'active', servingRef: 'other', vertical: 'other' }], environmentRefs: [],
    } as unknown as Awaited<ReturnType<HostAdmin['scriptHolds']>>);
    const pass = await w.run('report');
    asked.mockRestore();
    expect(pass).toMatchObject({ candidates: 0, held: [{ ref: w.old.ref, reason: expect.stringContaining('was moved from it') }] });
    expect(w.readBindings).not.toHaveBeenCalledWith(w.old.ref);
  });

  it('asks no more of one an earlier pass marked and deleted', async () => {
    const w = await world();
    expect((await w.run('delete')).deleted).toEqual([w.old.ref]);
    w.scripts.set(w.old.ref, new ScriptMissingError('gone'));
    deleteScript.mockClear();
    // The mark carries the real clock, so the retry window is judged from it.
    const again = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, readBindings: w.readBindings, now: Date.now() + 1000 }, { mode: 'delete', rotation: 0, graceDays: 0, appsPerPass: 100 });
    expect(again.held.filter((h) => h.ref === w.old.ref)).toEqual([]);
    expect(deleteScript).not.toHaveBeenCalledWith(w.old.ref);
  });

  it.each<[string, (w: World) => void, boolean]>([
    ['is seen there and held', (w) => w.scripts.set(w.old.ref, NOTES), false],
    ['cannot be read, so may be gone', (w) => w.scripts.set(w.old.ref, new Error('upstream 503')), true],
  ])('takes back the mark of an earlier pass only in delete mode, and where the script %s', async (_what, arrange, stays) => {
    const w = await world();
    const at = await host.admin.markVersionBundlePruned(staff, w.slug, w.old.id);
    const run = (mode: 'report' | 'delete') => w.run(mode, 0, Date.now() + 1000);
    arrange(w);
    const mark = async () => (await host.admin.getVersion(staff, w.old.id))?.bundlePrunedAt ?? null;
    expect([(await run('report')).held.length, await mark()]).toEqual([1, at]);
    expect([(await run('delete')).held.length, await mark()]).toEqual([1, stays ? at : null]);
    expect(deleteScript).not.toHaveBeenCalled();
  });

  it('reads at most its bound of an app a visit, and the rest on the next ones', async () => {
    const w = await world(ARCHIVE_SCRIPTS_READ_PER_APP + 2, declared);
    const asked = () => new Set(w.readBindings.mock.calls.map(([ref]) => ref).filter((ref) => ref !== w.slug));
    const first = await w.run('report', 0);
    expect([first.held.length, first.unread, first.candidates, asked().size]).toEqual([ARCHIVE_SCRIPTS_READ_PER_APP, 2, 0, ARCHIVE_SCRIPTS_READ_PER_APP]);
    // The app list, its versions, scopes, environments (none: no owner) and history, what the serving script goes back through, the moves by name, the serving script, and two a script.
    expect(first.subrequests).toBe(7 + 2 * ARCHIVE_SCRIPTS_READ_PER_APP);
    await w.run('report', 1);
    expect(asked().size).toBe(ARCHIVE_SCRIPTS_READ_PER_APP + 2);
  });
});

it('reads the bindings of one script of the namespace, and takes no other answer for an empty list', async () => {
  const answers = [
    Response.json({ success: true, result: [SCOPE_STORE_BINDING] }), Response.json({ success: false, result: [] }),
    Response.json({ success: true, result: null }),
    ...[{ total_count: 9 }, { total_pages: 2 }, { cursor: 'next' }].map((result_info) => Response.json({ success: true, result: [SCOPE_STORE_BINDING], result_info })),
    new Response('no', { status: 503 }), new Response('no', { status: 404 }),
  ];
  const asked = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => answers.shift()!);
  try {
    const read = createWfpScriptBindingsReader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' });
    expect(await read('a b')).toEqual([SCOPE_STORE_BINDING]);
    expect(asked.mock.calls[0]![0]).toBe('https://api.cloudflare.com/client/v4/accounts/acct/workers/dispatch/namespaces/ns/scripts/a%20b/bindings');
    await expect(read('x')).rejects.toThrow('answered no list');
    await expect(read('x')).rejects.toThrow('answered no list');
    for (let i = 0; i < 3; i++) await expect(read('x')).rejects.toThrow('part of its list');
    await expect(read('x')).rejects.toThrow('(503)');
    await expect(read('x')).rejects.toBeInstanceOf(ScriptMissingError);
  } finally {
    asked.mockRestore();
  }
});

describe('the rotation', () => {
  it('visits disjoint apps on consecutive passes', async () => {
    const slugs = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];
    const admin = { listVerticals: async () => slugs.map((s) => ({ slug: s })), listVersions: async () => [] } as unknown as HostAdmin;
    const run = (rotation: number) => pruneArchiveScripts({ admin, actor: platformActorId.parse(ulid()), deleteScript: async () => ({ deleted: true }), readBindings: plainBindings, now: 0 }, { mode: 'report', rotation, appsPerPass: 4 });
    const [one, two, three] = await Promise.all([run(0), run(1), run(2)]);
    expect([one.visited, two.visited, three.visited]).toEqual([['a', 'b', 'c', 'd'], ['e', 'f', 'g', 'h'], ['i', 'a', 'b', 'c']]);
  });

  // The apps of a pass share its budget, and 70 live scopes each leave room for the first alone.
  it.each([1, 3, 4, 6, 8, 9, 12])('of %i apps too large to be judged together, judges each, and every script of it', async (count) => {
    const slugs = Array.from({ length: count }, (_, i) => `app-${String(i).padStart(2, '0')}`);
    const versions = new Map(slugs.map((slug) => [slug, Array.from({ length: 40 }, () => ulid()).map((id) => ({
      id, deploymentRef: deploymentRefFor(slug, id), admission: 'admitted', createdAt: '2026-12-01T00:00:00.000Z', bundlePrunedAt: null,
    }))]));
    const admin = {
      listVerticals: async () => slugs.map((slug) => ({ slug, servingRef: slug, servingVersionId: null, earlierMajors: [] })),
      listVersions: async (_a: unknown, slug: string) => versions.get(slug),
      listScopes: async () => Array.from({ length: 70 }, () => ({ id: ulid(), tenantId: 't', status: 'active', servingRef: 'x', verticalVersionId: null, provisionedVersionId: null })),
      listScopeScriptCopies: async () => [], listStoredChannelHistory: async () => [], versionManifest: async () => PLAIN,
      scriptHolds: async () => ({ copies: [], scopes: [], environmentRefs: [] }),
    } as unknown as HostAdmin;
    const read = new Set<string>();
    const readBindings = async (ref: string) => { read.add(ref); return [SCOPE_STORE_BINDING]; };
    // Four pages, each on a visit where the app is first: one in four.
    const passes = Math.ceil((4 * 4 * count) / Math.min(4, count));
    for (let rotation = 0; rotation < passes; rotation++) {
      const pass = await pruneArchiveScripts({ admin, actor: platformActorId.parse(ulid()), deleteScript: async () => ({ deleted: true }), readBindings, now: Date.parse('2027-01-01T00:00:00Z') }, { mode: 'report', rotation });
      expect(pass.subrequests).toBeLessThanOrEqual(150);
    }
    for (const slug of slugs) expect([slug, versions.get(slug)!.filter((v) => read.has(v.deploymentRef)).length]).toEqual([slug, 40]);
  });
});

describe('a push whose registration fails after its upload', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const deleteVerticalScript = vi.fn(async () => ({ deleted: true }));

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-unrecorded-upload-'));
    host = new SqliteScopeHost({ dir });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const push = async (slug: string) => {
    await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug, name: slug });
    const app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), deployVertical: async () => {}, deleteVerticalScript });
    const fd = new FormData();
    fd.set('manifest', JSON.stringify({
      version: '0.1.0', entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: 'm1', permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [] },
    }));
    fd.set('tenant', slug);
    fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    return app.request('/verticals/crm/deploy', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd });
  };

  it('deletes the script it uploaded when no version records it, and keeps it when one does', async () => {
    const publish = host.admin.publishVersion.bind(host.admin);
    const refused = vi.spyOn(host.admin, 'publishVersion').mockRejectedValueOnce(new Error('directory unavailable'));
    expect((await push('acme')).status).toBeGreaterThanOrEqual(500);
    expect(deleteVerticalScript).toHaveBeenCalledTimes(1);
    expect(deleteVerticalScript.mock.calls[0]![0]).toMatch(/-crm-[0-9a-z]{26}$/);
    // The write landed but its answer was lost: the version is recorded, so its script stays.
    refused.mockImplementationOnce(async (actor, input) => { await publish(actor, input); throw new Error('answer lost'); });
    expect((await push('acme2')).status).toBeGreaterThanOrEqual(500);
    expect(deleteVerticalScript).toHaveBeenCalledTimes(1);
  });
});

// Rows from before the dev and staging channels were retired are still in the history, and today's schema refuses them.
it('runs past a history row on a retired channel, keeping both versions it names and pruning the rest', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-retired-channel-'));
  const host = new SqliteScopeHost({ dir });
  const staff = platformActorId.parse(ulid());
  const deleteScript = vi.fn(async () => ({ deleted: true }));
  const slug = 'ledger';
  try {
    const owner = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: owner, slug: 'acme', name: 'Acme' });
    await host.admin.registerVertical(staff, { slug, name: 'Ledger', source: 'cli', ownerTenant: owner });
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const id = ulid();
      await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id), manifestJson: PLAIN });
      await host.admin.admitVersion(staff, id);
      ids.push(id);
    }
    const [named, from, free] = ids as [string, string, string];
    plantRetiredChannelMove(dir, slug, named, from);
    const pass = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, readBindings: plainBindings, now: Date.now() + 30 * DAY }, { mode: 'delete', rotation: 0 });
    expect(pass.deleted).toEqual([deploymentRefFor(slug, free)]);
    expect(deleteScript.mock.calls).toEqual([[deploymentRefFor(slug, free)]]);
    const pruned = await Promise.all(ids.map(async (v) => Boolean((await host.admin.getVersion(staff, v))?.bundlePrunedAt)));
    expect(pruned).toEqual([false, false, true]);
  } finally {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
