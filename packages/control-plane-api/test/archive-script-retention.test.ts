import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plantRetiredChannelMove } from './setup/retired-channel-row.js';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { SIGN_IN_RECORDS_MOVE_ID, ulid, type HostAdmin } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import {
  archiveScriptDeleteRefusal,
  deploymentRefFor,
  DEV_ACTOR_HEADER,
  pruneArchiveScripts,
  recentlyPromotedVersions,
  UNSAFE_devPlatformActorAuth,
  type ArchiveScriptHolds,
} from '../src/index.js';
import { brokerSafeDeleter, brokerScriptHoldKey } from '../src/broker-script-hold.js';

const DAY = 86_400_000;

describe('archiveScriptDeleteRefusal', () => {
  const slug = 'acme-ledger';
  const id = ulid();
  const ref = deploymentRefFor(slug, id);
  const now = Date.parse('2026-12-21T12:00:00Z');
  const version = { id, deploymentRef: ref, admission: 'admitted' as const, createdAt: new Date(now - 30 * DAY).toISOString(), bundlePrunedAt: null };
  const holds: ArchiveScriptHolds = {
    vertical: { servingRef: 'acme-ledger', servingVersionId: ulid(), earlierMajors: [] },
    recentlyPromoted: new Set(),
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
      await host.admin.publishVersion(staff, { id, verticalSlug: 'ledger', version: `1.0.${i}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: refs[i]! });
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
    const run = (subrequests: number) => {
      [calls, at] = [0, 0];
      return pruneArchiveScripts({ admin: counted, actor: staff, deleteScript, now: Date.now() + 30 * DAY }, { mode: 'delete', rotation: 0, subrequests });
    };
    // The first reads, the holds twice and the moved-from names twice are 13; each version is five more.
    expect(await run(17)).toMatchObject({ skipped: ['ledger'], deleted: [] });
    const first = await run(23);
    expect([first.skipped, first.failed, first.deleted.length]).toEqual([[], [], 2]);
    expect(first.subrequests).toBe(calls);
    expect(calls).toBeLessThanOrEqual(23);

    const [left] = refs.filter((ref) => !first.deleted.includes(ref));
    await host.admin.holdStoreDriver(staff, { driver: brokerScriptHoldKey(left!), holder: 'move', mode: 'exclusive', ttlMs: 60_000 });
    const kept = await run(150);
    // Nothing was sent, so its version is no pruned one: it is served and judged again.
    expect([kept.failed, kept.held]).toEqual([[], [{ ref: left, reason: expect.stringMatching(/is being moved, or is shut/) }]]);
    expect(kept.deleted).not.toContain(left);
    expect((await host.admin.listVersions(staff, 'ledger')).find((v) => v.deploymentRef === left)?.bundlePrunedAt ?? null).toBeNull();

    // A ledger longer than the page the estimate counts: read whole where that fits, and else not used.
    await host.admin.releaseStoreDriverHold(staff, { driver: brokerScriptHoldKey(left!), holder: 'move' });
    const s = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: owner2, slug: 'other', name: 'Other' });
    await host.provisionScope(staff, { tenantId: owner2, scopeId: s, vertical: 'ledger' });
    for (const i of [3, 4]) await publish(i);
    pages = 6;
    const short = await run(29);
    expect([short.skipped, short.deleted]).toEqual([['ledger'], []]);
    expect(calls).toBeLessThanOrEqual(29);
    // By the estimate all three fit; by what the read cost, one.
    const whole = await run(30);
    expect([whole.skipped, whole.deleted.length]).toEqual([[], 1]);
    expect(calls).toBeLessThanOrEqual(30);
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
      await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: `1.0.${i}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id) });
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
    const young = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, now: Date.now() }, { mode: 'delete', rotation: 0 });
    const report = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, now: later() }, { mode: 'report', rotation: 0 });
    expect([young.candidates, report.candidates, report.deleted]).toEqual([0, 2, []]);
    expect(deleteScript).not.toHaveBeenCalled();
  });

  it('deletes at most its bound a pass, marks each version before its delete, and keeps the promoted one', async () => {
    const first = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, now: later() }, { mode: 'delete', rotation: 0, deletesPerPass: 1 });
    const second = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, now: later() }, { mode: 'delete', rotation: 0, deletesPerPass: 1 });
    const third = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, now: later() }, { mode: 'delete', rotation: 0 });
    expect([first.deleted, second.deleted, third.candidates]).toEqual([[deploymentRefFor(slug, versions[1]!)], [deploymentRefFor(slug, versions[2]!)], 0]);
    const pruned = await Promise.all(versions.map(async (v) => Boolean((await host.admin.getVersion(staff, v))?.bundlePrunedAt)));
    expect(pruned).toEqual([false, true, true]);
  });

  it('keeps a marked version a candidate while its delete fails, and deletes it on a later pass', async () => {
    const id = ulid();
    await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: '1.0.9', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id) });
    await host.admin.admitVersion(staff, id);
    const ref = deploymentRefFor(slug, id);
    const failing = vi.fn(async () => { throw new Error('upstream 503'); });
    // No grace, so the mark lands inside the retry window of the next pass.
    const pass = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript: failing, now: Date.now() + 1000 }, { mode: 'delete', rotation: 0, graceDays: 0 });
    expect(pass.failed).toContainEqual({ ref, error: 'upstream 503' });
    expect((await host.admin.getVersion(staff, id))?.bundlePrunedAt).toEqual(expect.any(String));
    const retried = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, now: Date.now() + 1000 }, { mode: 'delete', rotation: 0, graceDays: 0 });
    expect(retried.deleted).toContain(ref);
  });

  it('takes a new candidate before retrying one an earlier pass marked, so a busy app keeps draining', async () => {
    for (let i = 0; i < 2; i++) {
      const id = ulid();
      await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id) });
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
    const run = () => pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript: once, now: at }, { mode: 'delete', rotation: 0, graceDays: 0, deletesPerPass: 1 });
    const first = await run();
    const second = await run();
    expect(first.deleted).toHaveLength(1);
    expect(second.deleted).toHaveLength(1);
    expect(second.deleted[0]).not.toBe(first.deleted[0]);
  });

  it('keeps the script of a version a scope came onto between the first read and the mark, and takes the mark back', async () => {
    const id = ulid();
    await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: '1.0.10', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id) });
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
    const pass = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, now: later() + 1000 }, { mode: 'delete', rotation: 0 });
    spy.mockRestore();
    expect(pass.held.map((h) => h.ref)).toEqual([ref]);
    expect(deleteScript).not.toHaveBeenCalledWith(ref);
    expect((await host.admin.getVersion(staff, id))?.bundlePrunedAt ?? null).toBeNull();
  });

  describe('a script a scope was moved from, the scope since of another app', () => {
    const pushed = async () => {
      const id = ulid();
      await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id) });
      await host.admin.admitVersion(staff, id);
      return { id, ref: deploymentRefFor(slug, id) };
    };
    const prune = (now = later() + 1000) => pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, now }, { mode: 'delete', rotation: 0, deletesPerPass: 1 });
    const marked = async (id: string) => Boolean((await host.admin.getVersion(staff, id))?.bundlePrunedAt);
    /** A scope whose directory record names another app, with a `done` entry for its old copy on `ref`. */
    const movedAway = (ref: string, status = 'active') => {
      const at = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
      return { copies: [{ ...at, scriptRef: ref, state: 'done' as const }], scopes: [{ id: at.scopeId, tenantId: at.tenantId, status, servingRef: 'other', vertical: 'other' }], environmentRefs: [] };
    };
    // What the cases above left is pruned first, so each pass here judges only what its case pushed.
    beforeAll(async () => void (await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, now: later() }, { mode: 'delete', rotation: 0 })));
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
    await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id) });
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
    const pass = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, now: later() + 1000 }, { mode: 'delete', rotation: 0 });
    spy.mockRestore();
    expect(pass.held).toContainEqual({ ref, reason: expect.stringContaining('production runs the version') });
    expect(deleteScript).not.toHaveBeenCalledWith(ref);
    expect((await host.admin.getVersion(staff, id))?.bundlePrunedAt ?? null).toBeNull();
  });

  it('skips an app whose holds would not fit the pass budget, and spends nothing more on it', async () => {
    const pass = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, now: later() + 3000 }, { mode: 'report', rotation: 0, subrequests: 3 });
    expect([pass.skipped, pass.candidates]).toEqual([[slug], 0]);
    expect(pass.subrequests).toBeLessThanOrEqual(3);
  });

  it('reads the whole copy ledger of a scope, past its first page, and keeps a script an entry on a later page names', async () => {
    const id = ulid();
    await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: '1.0.11', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id) });
    await host.admin.admitVersion(staff, id);
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'copies-co', name: 'Copies Co' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
    const report = () => pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, now: later() + 2000 }, { mode: 'report', rotation: 0 });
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

describe('the rotation', () => {
  it('visits disjoint apps on consecutive passes', async () => {
    const slugs = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];
    const admin = { listVerticals: async () => slugs.map((s) => ({ slug: s })), listVersions: async () => [] } as unknown as HostAdmin;
    const run = (rotation: number) => pruneArchiveScripts({ admin, actor: platformActorId.parse(ulid()), deleteScript: async () => ({ deleted: true }), now: 0 }, { mode: 'report', rotation, appsPerPass: 4 });
    const [one, two, three] = await Promise.all([run(0), run(1), run(2)]);
    expect([one.visited, two.visited, three.visited]).toEqual([['a', 'b', 'c', 'd'], ['e', 'f', 'g', 'h'], ['i', 'a', 'b', 'c']]);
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
      await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id) });
      await host.admin.admitVersion(staff, id);
      ids.push(id);
    }
    const [named, from, free] = ids as [string, string, string];
    plantRetiredChannelMove(dir, slug, named, from);
    const pass = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, now: Date.now() + 30 * DAY }, { mode: 'delete', rotation: 0 });
    expect(pass.deleted).toEqual([deploymentRefFor(slug, free)]);
    expect(deleteScript.mock.calls).toEqual([[deploymentRefFor(slug, free)]]);
    const pruned = await Promise.all(ids.map(async (v) => Boolean((await host.admin.getVersion(staff, v))?.bundlePrunedAt)));
    expect(pruned).toEqual([false, false, true]);
  } finally {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
