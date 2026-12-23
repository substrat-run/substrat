import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plantRetiredChannelMove } from './setup/retired-channel-row.js';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import {
  deploymentRefFor, DEV_ACTOR_HEADER, listAllDispatchScripts, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth,
  UNSAFE_devPlatformActorAuth, type PrunedMarksResult,
} from '../src/index.js';

const DAY = 86_400_000;

describe('POST /verticals/:slug/pruned-marks', () => {
  const staff = platformActorId.parse(ulid());
  const owner = tenantId.parse(ulid());
  const secret = 'pruned-marks-test-secret-0123456789abcdef';
  const slug = 'ledger';
  const deleteVerticalScript = vi.fn(async () => ({ deleted: true }));
  const listNamespaceScripts = vi.fn(async (): Promise<readonly string[]> => []);
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const publish = async () => {
    const id = ulid();
    await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: deploymentRefFor(slug, id) });
    await host.admin.admitVersion(staff, id);
    return id;
  };
  const prunedAt = async (id: string) => (await host.admin.getVersion(staff, id))?.bundlePrunedAt ?? null;
  const rows = async (action: string) => (await host.admin.auditLog(staff, {})).filter((r) => r.action === action);
  const post = (path: string, body: unknown, headers: Record<string, string> = { [DEV_ACTOR_HEADER]: staff }) =>
    app.request(`/verticals/${slug}/pruned-marks${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const mark = async (body: unknown) => {
    const res = await post('', body);
    expect(res.status).toBe(200);
    return (await res.json()) as PrunedMarksResult;
  };
  /** Two days on, so a version just published is past the 24 hours. */
  const later = () => vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * DAY);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-pruned-marks-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, staff), deleteVerticalScript, listNamespaceScripts,
      authenticateBuilder: (req) => (req.headers.get('x-test-builder') ? { actor: staff, tenantId: owner, tenantSlug: 'acme' } : null),
    });
    await host.admin.createTenant(staff, { id: owner, slug: 'acme', name: 'Acme' });
    await host.admin.registerVertical(staff, { slug, name: 'Ledger', source: 'cli', ownerTenant: owner });
    deleteVerticalScript.mockClear();
    listNamespaceScripts.mockReset().mockResolvedValue(['another-app']);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    // No request in this file, whatever it marked, may delete a script.
    expect(deleteVerticalScript).not.toHaveBeenCalled();
    host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes nothing without `apply`, and then marks one bounded batch at a time, oldest first, each with an audit row', async () => {
    const [a, b, c, there] = [await publish(), await publish(), await publish(), await publish()];
    listNamespaceScripts.mockResolvedValue([deploymentRefFor(slug, there)]);
    later();
    const dry = await mark({});
    expect(dry).toMatchObject({ applied: false, versions: 4, present: 1, candidates: 3, marked: [], stopped: null });
    expect(dry.batch).toHaveLength(3);
    expect(await rows('pruneVersionBundle')).toHaveLength(0);

    const first = await mark({ apply: true, limit: 2 });
    expect(first.marked).toHaveLength(2);
    const second = await mark({ apply: true, limit: 2 });
    expect(second).toMatchObject({ alreadyMarked: 2, candidates: 1 });
    expect(new Set([...first.marked, ...second.marked].map((m) => m.versionId))).toEqual(new Set([a, b, c]));
    expect(await prunedAt(first.marked[0]!.versionId)).toBe(first.marked[0]!.markedAt);
    expect(await prunedAt(there)).toBeNull();
    expect(await rows('pruneVersionBundle')).toHaveLength(3);
  });

  it('takes a mark back by its date, and leaves one whose date is not the one given', async () => {
    const [a, b] = [await publish(), await publish()];
    later();
    const { marked } = await mark({ apply: true });
    const at = (id: string) => marked.find((m) => m.versionId === id)!.markedAt;
    const res = await post('/undo', { marks: [{ versionId: a, markedAt: at(a) }, { versionId: b, markedAt: '2020-01-01T00:00:00.000Z' }] });
    expect(await res.json()).toEqual({ slug, cleared: [a], unchanged: [b], stopped: null });
    expect([await prunedAt(a), await prunedAt(b)]).toEqual([null, at(b)]);
    expect(await rows('unpruneVersionBundle')).toHaveLength(1);
  });

  it.each([
    ['is empty', async () => []],
    ['could not be shown to be whole', async () => { throw new Error('the list is not whole'); }],
  ])('marks nothing when the list %s', async (_what, list) => {
    const id = await publish();
    listNamespaceScripts.mockImplementation(list);
    later();
    const res = await post('', { apply: true });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { detail: string }).detail).toContain('nothing was marked');
    expect(await prunedAt(id)).toBeNull();
  });

  it('leaves out a version pushed in the last 24 hours', async () => {
    const id = await publish();
    const result = await mark({ apply: true });
    expect(result.excluded).toEqual([{ versionId: id, ref: deploymentRefFor(slug, id), reason: expect.stringContaining('24 hours') }]);
    expect(result.marked).toEqual([]);
  });

  it('reports a version a channel or a scope needs whose script is gone, and marks only the rest', async () => {
    const [prod, bound, free] = [await publish(), await publish(), await publish()];
    await host.admin.promoteVersion(staff, slug, 'prod', prod);
    const [t, s] = [tenantId.parse(ulid()), scopeId.parse(ulid())];
    await host.admin.createTenant(staff, { id: t, slug: 'tenant-b', name: 'B' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
    const real = host.admin.listScopes.bind(host.admin);
    vi.spyOn(host.admin, 'listScopes').mockImplementation(async (...args: Parameters<typeof real>) =>
      (await real(...args)).map((scope) => ({ ...scope, status: 'archived' as const, servingRef: 'another-app', verticalVersionId: bound as never })));
    later();
    const result = await mark({ apply: true });
    expect(new Map(result.inUseMissing.map((m) => [m.versionId, m.reason]))).toEqual(new Map([
      [prod, expect.stringContaining("channel 'prod'")],
      [bound, expect.stringContaining('(archived)')],
    ]));
    expect(result.marked.map((m) => m.versionId)).toEqual([free]);
  });

  it('marks past a history row on a retired channel, and reports the version it names as in use', async () => {
    const [named, free] = [await publish(), await publish()];
    plantRetiredChannelMove(dir, slug, named, null);
    later();
    const result = await mark({ apply: true });
    expect(result.inUseMissing).toEqual([{ versionId: named, ref: deploymentRefFor(slug, named), reason: expect.stringContaining('cannot read') }]);
    expect(result.marked.map((m) => m.versionId)).toEqual([free]);
    expect(await prunedAt(named)).toBeNull();
  });

  it('marks nothing for an app that is served from a script the list does not hold', async () => {
    const id = await publish();
    const real = host.admin.listVerticals.bind(host.admin);
    vi.spyOn(host.admin, 'listVerticals').mockImplementation(async (...args: Parameters<typeof real>) =>
      (await real(...args)).map((v) => ({ ...v, servingRef: 'ledger-live' })));
    later();
    expect(await mark({ apply: true })).toMatchObject({ applied: false, servingMissing: ['ledger-live'], candidates: 1, marked: [] });
    expect(await prunedAt(id)).toBeNull();
  });

  it('takes the mark back from a version a channel came onto between the first read and the mark', async () => {
    const id = await publish();
    const real = host.admin.listChannels.bind(host.admin);
    let reads = 0;
    vi.spyOn(host.admin, 'listChannels').mockImplementation(async (...args: Parameters<typeof real>) =>
      ++reads === 2 ? [{ verticalSlug: slug, channel: 'beta', versionId: id } as never] : real(...args));
    later();
    const result = await mark({ apply: true });
    expect(result).toMatchObject({ marked: [], takenBack: [{ versionId: id, reason: expect.stringContaining("channel 'beta'") }] });
    expect(await prunedAt(id)).toBeNull();
  });

  it('stops at the first error, and answers what it had marked', async () => {
    await publish(); await publish(); await publish();
    const real = host.admin.markVersionBundlePruned.bind(host.admin);
    let calls = 0;
    vi.spyOn(host.admin, 'markVersionBundlePruned').mockImplementation(async (...args: Parameters<typeof real>) => {
      if (++calls === 2) throw new Error('directory busy');
      return real(...args);
    });
    later();
    const result = await mark({ apply: true });
    expect([calls, result.marked.length, result.stopped]).toEqual([2, 1, 'directory busy']);
  });

  it('refuses everyone who is not staff, the app\'s owner included, and a batch over the bound', async () => {
    const tenant = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(secret, { tenantId: owner }) };
    for (const headers of [{ 'x-test-builder': '1' }, tenant] as Record<string, string>[]) {
      expect((await post('', { apply: true }, headers)).status).toBe(403);
      expect((await post('/undo', { marks: [{ versionId: ulid(), markedAt: 'x' }] }, headers)).status).toBe(403);
    }
    expect(listNamespaceScripts).not.toHaveBeenCalled();
    expect((await post('', { apply: true, limit: 101 })).status).toBe(400);
  });
});

describe('listAllDispatchScripts', () => {
  /** A namespace whose count is read twice, around a list of the given names. */
  const read = (counts: readonly unknown[], names: readonly string[]) => {
    const left = [...counts];
    const asked: string[] = [];
    const answer = listAllDispatchScripts({
      accountId: 'a', apiToken: 't', namespace: 'ns',
      fetch: async (input) => {
        asked.push(input);
        const body = input.includes('/scripts') ? { result: names.map((id) => ({ id })) } : { result: { script_count: left.shift() } };
        return { ok: true, status: 200, text: async () => JSON.stringify(body) };
      },
    });
    return { answer, asked };
  };

  it('answers the names when both counts agree with them', async () => {
    const { answer, asked } = read([2, 2], ['x', 'y']);
    expect(await answer).toEqual(['x', 'y']);
    expect(asked).toHaveLength(3);
  });

  it.each([
    ['a list cut short', [3, 3], ['x', 'y'], 'not whole'],
    ['a namespace that changed during the read', [2, 3], ['x', 'y'], 'not whole'],
    ['an empty namespace', [0, 0], [], 'no script count'],
    ['no count', [undefined, undefined], ['x'], 'no script count'],
  ])('throws on %s', async (_what, counts, names, reason) => {
    await expect(read(counts, names).answer).rejects.toThrow(reason);
  });
});
