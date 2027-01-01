import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { supersedeMajor, ulid } from '@substrat-run/kernel';
import { KERNEL_SCOPE_MARK, PLATFORM_BROKER_SWEEP_HANDOFF_MARK, PLATFORM_DELIVERY_BROKER_KEY, platformActorId, scopeId, tenantId, type ScopeDumpTable } from '@substrat-run/contracts';
import { heldManifest } from './held-manifest.js';
import { ControlPlaneError, createR2BackupStore, createWfpUploader, DEV_ACTOR_HEADER, majorServingRefFor, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { versionNeedsDrain } from '../src/platform-entry.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';
import { fakeBucket } from './fake-r2-bucket.js';

/**
 * K-74, H (#3473): a suspended or archived install on its version's own script, whose version still needs the drain, where the
 * plane takes no such version any more. Through the real routes and uploader (Cloudflare stubbed at `fetch`); where its data is
 * is read off the fake deployments' stores.
 */
describe('an install brought back from a version that needs the drain (K-74)', () => {
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const kernel = `this.sql.exec("${KERNEL_SCOPE_MARK} (id TEXT)");`;
  const BODIES = {
    old: `class S { init() { ${kernel} } } export default {}`,
    current: `globalThis[Symbol.for("${PLATFORM_DELIVERY_BROKER_KEY}")] ??= () => null; class S { init() { ${kernel} } async ${PLATFORM_BROKER_SWEEP_HANDOFF_MARK}() {} } export default {}`,
  };
  const ROWS: ScopeDumpTable[] = [{ name: 'books', ddl: 'CREATE TABLE books (id TEXT PRIMARY KEY)', columns: ['id'], rows: [['a']] }];
  const acme = tenantId.parse(ulid());
  const other = tenantId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  /** The plane as it is today, and one that takes no version that needs the drain. */
  let today: ReturnType<typeof createControlPlaneApi>;
  let required: ReturnType<typeof createControlPlaneApi>;
  const backups = createR2BackupStore(fakeBucket().bucket);
  const stores = new Map<string, Map<string, ScopeDumpTable[]>>();
  const storeOf = (ref: string) => stores.get(ref) ?? stores.set(ref, new Map()).get(ref)!;
  /** How often each deployment's copy of a scope was written, which is what its marker says. */
  const writes = new Map<string, number>();
  const revisionOf = (ref: string, sid: string) => String(writes.get(`${ref} ${sid}`) ?? 0);
  const write = (ref: string, sid: string, tables: ScopeDumpTable[]) => {
    storeOf(ref).set(sid, tables);
    writes.set(`${ref} ${sid}`, Number(revisionOf(ref, sid)) + 1);
  };
  /** The stamp the last load left in each script's copy. */
  const stamps = new Map<string, string | null>();
  /** Run as a restore lands on a deployment. */
  let landing: ((sid: string) => Promise<void>) | undefined;
  const deployment = (ref: string): VerticalClient =>
    ({
      ...NO_SERVICE_ACCOUNTS,
      appliedMigrations: async () => [{ moduleId: 'fixture', version: '0001-fixture', appliedAt: null, durationMs: null, rowsChanged: null }],
      listScopeTables: async (sid: string) => (storeOf(ref).get(sid) ?? []).map((x) => ({ name: x.name, rowCount: x.rows.length, system: false })),
      readTombstoneTable: async () => ({ table: '_substrat_meta', columns: ['key', 'value'], rows: [] }),
      exportScope: async (sid: string) => storeOf(ref).get(sid) ?? [],
      exportScopeStamped: async (sid: string) => ({ tables: storeOf(ref).get(sid) ?? [], loadStamp: stamps.get(`${ref} ${sid}`) ?? null, revision: revisionOf(ref, sid) }),
      databaseSize: async () => 1024,
      restoreScope: async (_t: string, sid: string, tables: ScopeDumpTable[], opts?: { loadStamp?: string; expect?: { revision: string | null } }) => {
        await landing?.(sid);
        if (opts?.expect && opts.expect.revision !== revisionOf(ref, sid)) throw new ControlPlaneError(412, 'scope store changed since it was read; nothing was loaded');
        write(ref, sid, tables);
        stamps.set(`${ref} ${sid}`, opts?.loadStamp ?? null);
        return { tables: tables.length };
      },
      configureInstance: async () => undefined,
      loadMarker: async (sid: string) => ({ loadStamp: stamps.get(`${ref} ${sid}`) ?? null, revision: revisionOf(ref, sid) }),
      wipeCarriedCopy: async () => 'unfenced',
      keptCopy: async () => null,
    }) as unknown as VerticalClient;
  const archiveOf = async (slug: string, id: string) => (await host.admin.getVersion(staff, id, slug))!.deploymentRef!;

  const push = async (name: string, version: string, kind: keyof typeof BODIES, own: readonly string[] = []): Promise<{ slug: string; id: string }> => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest({
      version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO', ...own],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }, ...own.map((cls) => ({ type: 'durable_object_namespace', name: 'AUTH', class_name: cls }))],
      digests: { manifest: `m-${version}`, permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [] },
    })));
    fd.set('tenant', 'acme');
    fd.set('worker.js', new Blob([BODIES[kind]], { type: 'application/javascript+module' }), 'worker.js');
    const res = await today.request(`/verticals/${name}/deploy`, { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    const v = (await res.json()) as { id: string; verticalSlug: string };
    bodies.set(await archiveOf(v.verticalSlug, v.id), BODIES[kind]);
    return { slug: v.verticalSlug, id: v.id };
  };
  const bodies = new Map<string, string>();

  /** An app serving `serves`, and an install of `t` on the script of the version it is bound to, held with its data there. */
  const held = async (name: string, status: 'suspended' | 'archived', opts: { bound?: keyof typeof BODIES; serves?: keyof typeof BODIES; t?: typeof acme; own?: readonly string[] } = {}) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const { bound = 'old', serves = 'current', t = acme } = opts;
    const { slug, id: from } = await push(name, '1.0.0', bound, opts.own);
    const { id: to } = await push(name, '1.1.0', serves);
    const promoted = await today.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, { method: 'POST', headers, body: JSON.stringify({ versionId: to }) });
    expect(promoted.status, await promoted.clone().text()).toBe(200);
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
    await host.admin.activateScope(staff, t, s);
    await host.admin.bindScopeVersion(staff, t, s, from);
    await host.admin.setScopeServingRef(staff, t, s, null);
    const own = await archiveOf(slug, from);
    storeOf(own).set(s, ROWS);
    await (status === 'suspended' ? host.admin.suspendScope(staff, t, s) : host.admin.archiveScope(staff, t, s));
    return { t, s, from, to, own, serving: (await host.admin.verticalServing(staff, slug))!.ref };
  };
  type Held = Awaited<ReturnType<typeof held>>;
  const post = (app: typeof today, w: Held, action: string) => app.request(`/tenants/${w.t}/scopes/${w.s}/${action}`, { method: 'POST', headers, body: '{}' });
  const record = async (w: Held) => {
    const r = (await host.admin.getScopeRecord(staff, w.t, w.s))!;
    return { status: r.status, servingRef: r.servingRef ?? null, versionId: r.verticalVersionId };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-held-old-delivery-'));
    host = new SqliteScopeHost({ dir });
    const plane = (brokerHandOffRequired: boolean) => createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
      brokerHandOffRequired,
      fetchVerticalModules: async (ref: string) => [{ name: 'worker.js', content: new TextEncoder().encode(bodies.get(ref)!), contentType: 'application/javascript+module' }],
      resolveVerticalRef: async (ref: string) => deployment(ref),
      resolveVerticalVersion: async (slug: string, versionId: string) => deployment(await archiveOf(slug, versionId)),
      scopeBackups: backups,
      provisionRetryDelaysMs: [],
    });
    today = plane(false);
    required = plane(true);
    await host.admin.createTenant(staff, { id: acme, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(staff, { id: other, slug: 'tenant-b', name: 'Tenant B' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  afterEach(() => {
    landing = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([['suspended', 'unsuspend'], ['archived', 'unarchive']] as const)('%s: moved onto the serving script while still held, with a copy, and then active', async (status, action) => {
    const w = await held(`moves-${status}`, status);
    let landedWhile: string | undefined;
    landing = async () => void (landedWhile = (await record(w)).status);
    const res = await post(required, w, action);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'active', servingRef: w.serving, verticalVersionId: w.to, copy: { kind: 'backup' } });
    expect(landedWhile).toBe(status);
    expect(storeOf(w.serving).get(w.s)).toEqual(ROWS);
    expect(await backups.list({ tenantId: w.t, scopeId: w.s })).toHaveLength(1);
  });

  it.each([
    ['the plane still takes such a version', () => today, 'old'],
    ['its version hands everything to its broker', () => required, 'current'],
  ] as const)('comes back as it is where %s', async (_why, app, bound) => {
    const w = await held(`stays-${bound}`, 'archived', { bound });
    const res = await post(app(), w, 'unarchive');
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await record(w)).toEqual({ status: 'active', servingRef: null, versionId: w.from });
  });

  it('stays held, on no script, while an earlier major has its rows and no script is on its record', async () => {
    const w = await held('earlier-major', 'suspended');
    const slug = 'acme/earlier-major';
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: w.t, scopeId: s, vertical: slug });
    await host.admin.activateScope(staff, w.t, s);
    await host.admin.setScopeServingRef(staff, w.t, s, null);
    await host.admin.suspendScope(staff, w.t, s);
    storeOf(w.serving).set(s, ROWS);
    const before = (await host.admin.verticalServing(staff, slug))!;
    await host.admin.setVerticalServing(staff, slug, { ref: majorServingRefFor(slug, 2), versionId: w.to, doClasses: ['ScopeDO'], migrationTag: 'v1' },
      { ref: before.ref, versionId: before.versionId, doClasses: before.doClasses, migrationTag: before.migrationTag },
      { supersede: supersedeMajor(1, new Date().toISOString(), '2099-01-01T00:00:00.000Z') });
    const res = await required.request(`/tenants/${w.t}/scopes/${s}/unsuspend`, { method: 'POST', headers, body: JSON.stringify({ acknowledge: { withoutCopy: true } }) });
    expect([res.status, await res.text()]).toEqual([409, expect.stringContaining(`its rows are in '${w.serving}'`)]);
    expect(await record({ ...w, s })).toEqual({ status: 'suspended', servingRef: null, versionId: null });
  });

  it('is refused, with nothing copied, while the app serves no version that can deliver', async () => {
    const w = await held('unserved', 'archived', { serves: 'old' });
    const res = await post(required, w, 'unarchive');
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: 'scope_needs_drain', detail: expect.stringContaining('Push the app again and promote it') });
    expect(await record(w)).toEqual({ status: 'archived', servingRef: null, versionId: w.from });
    expect(await backups.list({ tenantId: w.t, scopeId: w.s })).toEqual([]);
  });

  it('stays held, its data where it was, while its version holds state the move does not carry', async () => {
    const w = await held('holds-state', 'archived', { own: ['NotesDO'] });
    const res = await post(required, w, 'unarchive');
    expect([res.status, await res.json()]).toEqual([409, expect.objectContaining({ detail: expect.stringContaining('holds state the platform cannot move (NotesDO)') })]);
    expect(await record(w)).toEqual({ status: 'archived', servingRef: null, versionId: w.from });
    expect(storeOf(w.serving).has(w.s)).toBe(false);
  });

  it("another team's install is not moved for it: refused, until adopt-serving has moved it, which it may while archived", async () => {
    const w = await held('shared', 'archived', { t: other });
    const refused = await post(required, w, 'unarchive');
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ reason: 'scope_needs_drain', detail: expect.stringContaining('adopt-serving') });
    const adopted = await post(required, w, 'adopt-serving');
    expect(adopted.status, await adopted.clone().text()).toBe(200);
    expect(await record(w)).toEqual({ status: 'archived', servingRef: w.serving, versionId: w.to });
    expect((await post(required, w, 'unarchive')).status).toBe(200);
  });

  it.each([
    ['is missing', null, true],
    ['does not parse', '{"platformBroker":true,', true],
    ['is no object', '"x"', true],
    ['records both halves', '{"platformBroker":true,"platformBrokerSweepHandOff":true}', false],
  ])('a version whose manifest %s', async (_what, json, needs) => {
    expect(await versionNeedsDrain({ versionManifest: async () => json }, staff, 'acme/app', ulid())).toBe(needs);
  });

  it('a move that fails leaves it held on its own script, its data where it was', async () => {
    const w = await held('fails', 'archived');
    landing = async () => { throw new Error('storage reset'); };
    expect((await post(required, w, 'unarchive')).status).toBeGreaterThanOrEqual(500);
    expect(await record(w)).toEqual({ status: 'archived', servingRef: null, versionId: w.from });
    expect(storeOf(w.own).get(w.s)).toEqual(ROWS);
    landing = undefined;
    expect((await post(required, w, 'unarchive')).status).toBe(200);
  });

  // The route and the version are one write: a move that stopped between them left the new script on record with the old version.
  it('a bind that fails leaves neither the route nor the version moved, and the retry moves both', async () => {
    const w = await held('bind-fails', 'archived');
    vi.spyOn(host.admin, 'bindScopeVersion').mockRejectedValueOnce(new Error('directory reset'));
    expect((await post(required, w, 'unarchive')).status).toBeGreaterThanOrEqual(500);
    expect(await record(w)).toEqual({ status: 'archived', servingRef: null, versionId: w.from });
    expect((await post(required, w, 'unarchive')).status).toBe(200);
    expect(await record(w)).toEqual({ status: 'active', servingRef: w.serving, versionId: w.to });
  });

  it('a promote that lands while the data is copied refuses the move, and the retry takes the version served now', async () => {
    const w = await held('raced', 'archived');
    let newest: string | undefined;
    landing = async () => {
      landing = undefined;
      const { slug, id } = await push('raced', '1.2.0', 'current');
      newest = id;
      expect((await today.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, { method: 'POST', headers, body: JSON.stringify({ versionId: id }) })).status).toBe(200);
    };
    const refused = await post(required, w, 'adopt-serving');
    expect(refused.status).toBe(412);
    expect(await refused.json()).toMatchObject({ detail: expect.stringMatching(/while it was being moved.*[Tt]ry again/) });
    expect(await record(w)).toEqual({ status: 'archived', servingRef: null, versionId: w.from });
    expect((await post(required, w, 'adopt-serving')).status).toBe(200);
    expect(await record(w)).toEqual({ status: 'archived', servingRef: w.serving, versionId: newest });
  });

  // A move is refused when the store it writes to has changed since it was read, whatever brought it there.
  it.each(['adopt-serving', 'unarchive'] as const)('%s: refused when a second move lands first, and what was written after that one stands', async (action) => {
    const w = await held(`late-${action}`, 'archived');
    const LATER: ScopeDumpTable[] = [{ ...ROWS[0]!, rows: [['a'], ['written later']] }];
    let first: Response | undefined;
    landing = async (sid) => {
      landing = undefined;
      first = await post(required, w, action);
      write(w.serving, sid, LATER);
    };
    const late = await post(required, w, action);
    expect(first?.status, await first?.clone().text()).toBe(200);
    expect(late.status, await late.clone().text()).toBe(412);
    expect(storeOf(w.serving).get(w.s)).toEqual(LATER);
    expect(await record(w)).toEqual({ status: action === 'unarchive' ? 'active' : 'archived', servingRef: w.serving, versionId: w.to });
  });
});
