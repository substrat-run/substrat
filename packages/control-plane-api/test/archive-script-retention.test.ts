import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import { platformActorId, tenantId, type ChannelHistoryEntry } from '@substrat-run/contracts';
import {
  archiveScriptDeleteRefusal,
  deploymentRefFor,
  DEV_ACTOR_HEADER,
  pruneArchiveScripts,
  recentlyPromotedVersions,
  UNSAFE_devPlatformActorAuth,
  type ArchiveScriptHolds,
} from '../src/index.js';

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
    scopes: [],
    environments: [],
    copies: [],
  };
  const scope = { id: ulid(), status: 'active' as const, servingRef: null, verticalVersionId: null, provisionedVersionId: null };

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
    ['a copy not done', { holds: { ...holds, copies: [{ scopeId: scope.id, scriptRef: ref, state: 'kept' as const }] } }, 'kept copy'],
    ['a push inside the grace', { version: { ...version, createdAt: new Date(now - 13 * DAY).toISOString() } }, 'less than 14 days'],
    ['a recent promotion', { holds: { ...holds, recentlyPromoted: new Set([id]) } }, 'last 5 promotions'],
  ])('keeps it for %s', (_what, change, reason) => {
    expect(archiveScriptDeleteRefusal({ slug, version, holds, now, ...change })).toContain(reason);
  });

  it('holds nothing for a reaped scope or a done copy', () => {
    const reaped = { ...holds, scopes: [{ ...scope, status: 'reaped' as const, servingRef: ref, verticalVersionId: id }], copies: [{ scopeId: scope.id, scriptRef: ref, state: 'done' as const }] };
    expect(archiveScriptDeleteRefusal({ slug, version, holds: reaped, now })).toBeNull();
  });
});

it('keeps the last N promotions of each channel, newest first, a version counted once', async () => {
  const entry = (channel: string, versionId: string, day: number) =>
    ({ id: ulid(), verticalSlug: 'x', channel, versionId, fromVersionId: null, actor: 'a', at: new Date(Date.UTC(2026, 11, day)).toISOString() }) as ChannelHistoryEntry;
  const history = [entry('prod', 'a', 1), entry('prod', 'b', 2), entry('prod', 'a', 3), entry('prod', 'c', 4), entry('beta', 'd', 1)];
  const admin = { listChannelHistory: async () => history } as unknown as HostAdmin;
  expect([...(await recentlyPromotedVersions(admin, platformActorId.parse(ulid()), 'x', 2))].sort()).toEqual(['a', 'c', 'd']);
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
    await host.admin.registerVertical(staff, { slug, name: 'Ledger', source: 'cli' });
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

  it('deletes at most its bound a pass, marks each version after its delete, and keeps the promoted one', async () => {
    const first = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, now: later() }, { mode: 'delete', rotation: 0, deletesPerPass: 1 });
    const second = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, now: later() }, { mode: 'delete', rotation: 0, deletesPerPass: 1 });
    const third = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript, now: later() }, { mode: 'delete', rotation: 0 });
    expect([first.deleted, second.deleted, third.candidates]).toEqual([[deploymentRefFor(slug, versions[1]!)], [deploymentRefFor(slug, versions[2]!)], 0]);
    const pruned = await Promise.all(versions.map(async (v) => Boolean((await host.admin.getVersion(staff, v))?.bundlePrunedAt)));
    expect(pruned).toEqual([false, true, true]);
  });

  it('leaves a version unmarked when its delete fails, so a later pass asks again', async () => {
    const id = ulid();
    await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: '1.0.9', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id) });
    await host.admin.admitVersion(staff, id);
    const failing = vi.fn(async () => { throw new Error('upstream 503'); });
    const pass = await pruneArchiveScripts({ admin: host.admin, actor: staff, deleteScript: failing, now: later() }, { mode: 'delete', rotation: 0 });
    expect(pass.failed).toEqual([{ ref: deploymentRefFor(slug, id), error: 'upstream 503' }]);
    expect((await host.admin.getVersion(staff, id))?.bundlePrunedAt ?? null).toBeNull();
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
