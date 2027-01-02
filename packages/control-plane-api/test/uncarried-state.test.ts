import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { previewScopeSlug, supersedeMajor, ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, signInStoreWarning, tenantId, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import { heldManifest, SCOPE_STORE_BINDING } from './held-manifest.js';
import { createR2BackupStore, createWfpUploader, DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { bindsSignInStore, classesLeftBy, classesNotNamedRefusal, uncarriedClassesOf } from '../src/uncarried-state.js';
import { fakeBucket } from './fake-r2-bucket.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';
import { storeMarks } from './helpers/store-marks.js';

const marked = storeMarks();

/** A Durable Object binding of a pushed manifest. */
const bound = (name: string, class_name: string, script_name?: string) => ({ type: 'durable_object_namespace', name, class_name, ...(script_name ? { script_name } : {}) });

describe('uncarriedClassesOf', () => {
  it.each([
    ['the scope store alone', { doClasses: ['ScopeDO'], bindings: [SCOPE_STORE_BINDING] }, []],
    ['a scope store under a class name of its own', { doClasses: ['LedgerDO'], bindings: [bound('SCOPE', 'LedgerDO')] }, []],
    ['a class called ScopeDO that is not bound as SCOPE', { doClasses: ['ScopeDO', 'LedgerDO'], bindings: [bound('SCOPE', 'LedgerDO'), bound('OTHER', 'ScopeDO')] }, ['ScopeDO']],
    ['the scope store, bound under a second name too', { doClasses: ['ScopeDO'], bindings: [SCOPE_STORE_BINDING, bound('ALSO', 'ScopeDO')] }, ['ScopeDO']],
    ['the classes the platform supplies', { doClasses: ['ScopeDO', 'SweeperDO', 'SupervisedScopeDO', 'SubstratDeliveryBrokerDO', 'SubstratPassBox'], bindings: [SCOPE_STORE_BINDING, bound('SWEEPER', 'SweeperDO')] }, []],
    ['a class of the app, whatever its binding is called', { doClasses: ['ScopeDO', 'IdentityDO'], bindings: [SCOPE_STORE_BINDING, bound('WHO', 'IdentityDO')] }, ['IdentityDO']],
    ['a class declared and bound by nothing', { doClasses: ['ScopeDO', 'NotesDO'], bindings: [SCOPE_STORE_BINDING] }, ['NotesDO']],
    ['a class bound and declared nowhere', { bindings: [SCOPE_STORE_BINDING, bound('N', 'NotesDO')] }, ['NotesDO']],
    ["another script's class", { doClasses: ['ScopeDO'], bindings: [SCOPE_STORE_BINDING, bound('PEER', 'PeerDO', 'peer-script')] }, []],
    ['no bindings recorded', { doClasses: ['ScopeDO'] }, null],
    ['bindings that are no list', { doClasses: ['ScopeDO'], bindings: 'SCOPE' }, null],
  ])('%s', (_what, manifest, classes) => {
    expect(uncarriedClassesOf(JSON.stringify(manifest))).toEqual(classes);
  });

  it.each([[null], [undefined], [''], ['{ not json']])('cannot be read: %s', (json) => {
    expect(uncarriedClassesOf(json)).toBeNull();
    expect(bindsSignInStore(json)).toBe(false);
  });

  it.each([
    ['by its class, whatever the binding is called', [bound('WHO', 'IdentityDO')], true],
    ['not bound twice, where it may hold objects a move does not know of', [bound('WHO', 'IdentityDO'), bound('ALSO', 'IdentityDO')], false],
    ["not another script's", [bound('WHO', 'IdentityDO', 'peer-script')], false],
    ['not under another name', [bound('AUTH', 'PeopleDO')], false],
  ])('the sign-in store is told %s', (_what, more, binds) => {
    expect(bindsSignInStore(JSON.stringify({ doClasses: ['ScopeDO', 'IdentityDO'], bindings: [SCOPE_STORE_BINDING, ...more] }))).toBe(binds);
  });
});

/**
 * Every route that moves a scope to another script, over fake deployments that each hold their own store per
 * scope: a refused move has recorded no move and put the data nowhere else.
 * The moves with a harness of their own are held beside it: a major (`adopt-major`, `child-scopes-follow`),
 * a named environment (`environment-serving`), a held scope brought back (`held-scope-old-delivery`).
 */
describe('a scope whose version holds state a move does not carry stays where it is', () => {
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  const ROWS: ScopeDumpTable[] = [{ name: 'books', ddl: 'CREATE TABLE books (id TEXT PRIMARY KEY)', columns: ['id'], rows: [['a']] }];
  const OWN = ['NotesDO'];
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const stores = new Map<string, Map<string, ScopeDumpTable[]>>();
  const storeOf = (ref: string) => stores.get(ref) ?? stores.set(ref, new Map()).get(ref)!;
  const deployment = (ref: string): VerticalClient =>
    marked(ref, ({
      ...NO_SERVICE_ACCOUNTS,
      appliedMigrations: async () => [{ moduleId: 'fixture', version: '0001-fixture', appliedAt: null, durationMs: null, rowsChanged: null }],
      listScopeTables: async (sid: string) => (storeOf(ref).get(sid) ?? []).map((x) => ({ name: x.name, rowCount: x.rows.length, system: false })),
      readTombstoneTable: async () => ({ table: '_substrat_meta', columns: ['key', 'value'], rows: [] }),
      exportScope: async (sid: string) => storeOf(ref).get(sid) ?? [],
      exportScopeStamped: async (sid: string) => ({ tables: storeOf(ref).get(sid) ?? [], loadStamp: null, revision: null }),
      databaseSize: async () => 1024,
      restoreScope: async (_t: string, sid: string, tables: ScopeDumpTable[]) => { storeOf(ref).set(sid, tables); return { tables: tables.length }; },
      configureInstance: async () => undefined,
      loadMarker: async () => 'unfenced',
      wipeCarriedCopy: async () => 'unfenced',
      keptCopy: async () => null,
    }) as unknown as VerticalClient);
  const archiveOf = async (slug: string, id: string) => (await host.admin.getVersion(staff, id, slug))!.deploymentRef!;

  const push = async (name: string, version: string, own: readonly string[] = [], more: readonly { type: string; name: string; id: string }[] = [], publisher = 'acme', history: readonly string[] = []) => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest({
      version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO', ...own, ...history],
      bindings: [SCOPE_STORE_BINDING, ...own.map((cls) => bound('AUTH', cls)), ...more],
      digests: { manifest: `m-${version}`, permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [] },
    })));
    fd.set('tenant', publisher);
    fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    const res = await app.request(`/verticals/${name}/deploy`, { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    const v = (await res.json()) as { id: string; verticalSlug: string };
    return { slug: v.verticalSlug, id: v.id };
  };
  const post = async (path: string, body: unknown = {}) => {
    const res = await app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const promote = (slug: string, versionId: string) => post(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, { versionId });
  /** An install on the script of the version it is bound to, with its data there. */
  const installed = async (slug: string, versionId: string, opts: { preview?: boolean } = {}): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, ...(opts.preview ? { kind: 'preview' as const, slug: previewScopeSlug(slug, 'pr-1') } : {}) });
    await host.admin.activateScope(staff, t, s);
    await host.admin.bindScopeVersion(staff, t, s, versionId);
    await host.admin.setScopeServingRef(staff, t, s, null);
    storeOf(await archiveOf(slug, versionId)).set(s, ROWS);
    return s;
  };
  const where = async (s: ScopeId) => {
    const r = (await host.admin.getScopeRecord(staff, t, s))!;
    return { servingRef: r.servingRef ?? null, versionId: r.verticalVersionId, moves: (await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: s })).length, stores: [...stores.values()].filter((held) => held.has(s)).length };
  };
  const stayed = (versionId: string) => ({ servingRef: null, versionId, moves: 0, stores: 1 });
  const why = "holds state the platform cannot move (NotesDO)";

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-uncarried-state-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth('uncarried-tenant-secret', platformActorId.parse(ulid())),
      tenantTokenSecret: 'uncarried-tenant-secret',
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
      fetchVerticalModules: async () => [{ name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' }],
      resolveVerticalRef: async (ref: string) => deployment(ref),
      resolveVerticalVersion: async (slug: string, versionId: string) => deployment(await archiveOf(slug, versionId)),
      scopeBackups: createR2BackupStore(fakeBucket().bucket),
      platformBaseDomains: ['substrat.run'],
      provisionRetryDelaysMs: [],
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: 'maker', name: 'Maker' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('at a promote, which goes through, moves the installs it can and names the one it left; and at adopt-serving, of one or of all', async () => {
    const own = await push('shelf', '1.0.0', OWN);
    const plain = await push('shelf', '1.1.0');
    const next = await push('shelf', '1.2.0');
    const left = await installed(own.slug, own.id);
    const moved = await installed(own.slug, plain.id);

    const res = await promote(own.slug, next.id);
    expect([res.status, res.body.installsNotMoved]).toEqual([200, [{ scopeId: left, reason: expect.stringContaining(why), intact: true }]]);
    const serving = (await host.admin.verticalServing(staff, own.slug))!;
    expect(serving.versionId).toBe(next.id);
    expect(await where(left)).toEqual(stayed(own.id));
    expect(await where(moved)).toMatchObject({ servingRef: serving.ref, versionId: next.id });

    const one = await post(`/tenants/${t}/scopes/${left}/adopt-serving`);
    expect([one.status, one.body.detail]).toEqual([409, expect.stringContaining(why)]);
    const later = await installed(own.slug, plain.id);
    const all = await post(`/verticals/${encodeURIComponent(own.slug)}/adopt-serving`);
    expect([all.status, all.body]).toEqual([409, expect.objectContaining({
      adopted: [later], alreadyAdopted: [moved], installsNotMoved: [{ scopeId: left, reason: expect.stringContaining(why), intact: true }],
    })]);
    expect(await where(left)).toEqual(stayed(own.id));
  });

  it('and a release that changes where installs keep sign-in says so in its review and its answer, and goes through', async () => {
    // A version keeps every class its migrations named, also one it binds no more.
    const keeping = (version: string, own: string, history: string[], more: Parameters<typeof push>[3] = []) => push('desk', version, [own], more, 'acme', history);
    const [config, identity, identityLater, configLater, identityAgain] = [
      await keeping('1.0.0', 'ConfigDO', []), await keeping('1.1.0', 'IdentityDO', ['ConfigDO']), await keeping('1.2.0', 'IdentityDO', ['ConfigDO'], [bound('ALSO', 'IdentityDO')]),
      await keeping('1.3.0', 'ConfigDO', ['IdentityDO']), await keeping('1.4.0', 'IdentityDO', ['ConfigDO']),
    ];
    const versions = `/verticals/${encodeURIComponent(config.slug)}/versions`;
    /** Reads the review, then promotes what it showed: what each of the two says of sign-in. */
    const release = async (from: string, to: string) => {
      const review = (await (await app.request(`${versions}/${to}/migrations?base=${from}`, { headers })).json()) as Record<string, any>;
      const res = await post(`/verticals/${encodeURIComponent(config.slug)}/channels/prod/promote`, { versionId: to, acknowledge: { migrationChange: true, review: review.review } });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.warnings).toEqual(review.classes.signIn ? [signInStoreWarning(review.classes.signIn)] : undefined);
      return review.classes.signIn;
    };
    expect((await promote(config.slug, config.id)).body.warnings).toBeUndefined();
    // A preview on the script is not an install, so nobody is told of one.
    const s = await installed(config.slug, config.id, { preview: true });
    const ref = (await host.admin.verticalServing(staff, config.slug))!.ref;
    await host.admin.setScopeServingRef(staff, t, s, ref);
    expect(await release(config.id, identity.id)).toBeUndefined();
    expect(await release(identity.id, config.id)).toBeUndefined();

    const install = await installed(config.slug, config.id);
    await host.admin.setScopeServingRef(staff, t, install, ref);
    storeOf(ref).set(install, ROWS);
    // The script was given the class above, so it does not start empty here.
    expect(await release(config.id, identity.id)).toEqual({ store: 'returning', dropped: ['ConfigDO'] });
    expect(await release(identity.id, identityLater.id)).toBeUndefined();
    expect(await release(identityLater.id, configLater.id)).toEqual({ store: 'left', dropped: [] });
    expect(await release(configLater.id, identityAgain.id)).toEqual({ store: 'returning', dropped: ['ConfigDO'] });
  });

  it('and one onto a script that never had the sign-in store says that it starts empty', async () => {
    const before = await push('till', '1.0.0', ['ConfigDO']);
    const next = await push('till', '1.1.0', ['IdentityDO']);
    await promote(before.slug, before.id);
    const install = await installed(before.slug, before.id);
    const script = (await host.admin.verticalServing(staff, before.slug))!.ref;
    await host.admin.setScopeServingRef(staff, t, install, script);
    storeOf(script).set(install, ROWS);
    const said = async (version: string, base: string = before.id) => {
      const review = await app.request(`/verticals/${encodeURIComponent(before.slug)}/versions/${version}/migrations?base=${base}`, { headers });
      return ((await review.json()) as Record<string, any>).classes.signIn;
    };
    const starts = { store: 'new', dropped: ['ConfigDO'] };
    expect(await said(next.id)).toEqual(starts);

    // Over a version production does not run, as an environment's review is, nothing is said of the installs here.
    // It binds the store twice, which is the store too.
    const later = await push('till', '1.2.0', ['IdentityDO'], [bound('ALSO', 'IdentityDO')]);
    expect(await said(later.id, next.id)).toBeUndefined();
    // After a serve that failed the channel names that version, and what runs is still the one before it.
    vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 500 }));
    const review = await (await app.request(`/verticals/${encodeURIComponent(before.slug)}/versions/${next.id}/migrations?base=${before.id}`, { headers })).json() as { review: unknown };
    expect((await post(`/verticals/${encodeURIComponent(before.slug)}/channels/prod/promote`, { versionId: next.id, acknowledge: { migrationChange: true, review: review.review } })).status).toBe(502);
    expect((await host.admin.verticalServing(staff, before.slug))!.versionId).toBe(before.id);
    expect(await said(later.id, next.id)).toEqual(starts);

    // A listed app's new major is served from a script of its own (K-65): the installs here stay on theirs, and
    // a release into their major still reaches them.
    const major = await push('till', '2.0.0', ['IdentityDO']);
    await host.admin.setVerticalListed(staff, before.slug, true);
    expect(await said(major.id)).toBeUndefined();
    const { ref, versionId, doClasses, migrationTag } = (await host.admin.verticalServing(staff, before.slug))!;
    await host.admin.setVerticalServing(
      staff, before.slug, { ref: `${ref}-v2`, versionId: major.id, doClasses: ['ScopeDO', 'IdentityDO'], migrationTag: 'v1' }, { ref, versionId, doClasses, migrationTag },
      { supersede: supersedeMajor(1, new Date().toISOString()) },
    );
    expect(await said(next.id)).toEqual(starts);
  });

  it('at a rebind onto another app, with its data or without it', async () => {
    const own = await push('ledger', '1.0.0', OWN);
    const target = await push('ledger-two', '1.0.0');
    expect((await promote(target.slug, target.id)).status).toBe(200);
    const s = await installed(own.slug, own.id);
    for (const extra of [{}, { abandonData: true }]) {
      const res = await post(`/tenants/${t}/scopes/${s}/rebind-vertical`, { vertical: target.slug, ...extra });
      expect([res.status, res.body.detail]).toEqual([409, expect.stringContaining(why)]);
      expect(await where(s)).toEqual(stayed(own.id));
    }
  });

  it('at a rebind onto another app, while a class its script was given earlier is not named as left; named, it moves and both the answer and the admin log say so', async () => {
    const own = await push('gazette', '1.1.0');
    const target = await push('gazette-two', '1.0.0');
    for (const v of [own, target]) expect((await promote(v.slug, v.id)).status).toBe(200);
    const script = (await host.admin.verticalServing(staff, own.slug))!.ref;
    // As the script stands after a 1.0.0 that declared the class: a serve adds to this record and takes nothing off it.
    await host.admin.setVerticalServing(staff, own.slug, { ref: script, versionId: own.id, doClasses: ['ScopeDO', ...OWN], migrationTag: 'v1' });
    const s = await installed(own.slug, own.id);
    expect((await post(`/tenants/${t}/scopes/${s}/adopt-serving`)).status).toBe(200);
    const before = await where(s);
    const rebind = (body: object) => post(`/tenants/${t}/scopes/${s}/rebind-vertical`, { vertical: target.slug, ...body });

    for (const [body, says] of [
      [{}, /state the platform cannot move \(NotesDO\).*`leaveClasses`/],
      [{ abandonData: true }, /state the platform cannot move \(NotesDO\)/],
      [{ leaveClasses: ['NoteDO', ...OWN] }, /`leaveClasses` names NoteDO, and only/],
      [{ leaveClasses: ['ScopeDO', ...OWN] }, /`leaveClasses` names ScopeDO, and only/],
    ] as const) {
      const res = await rebind(body);
      expect([res.status, res.body.detail]).toEqual([409, expect.stringMatching(says)]);
      expect(await where(s)).toEqual(before);
    }
    // Within its app a class is named by the answer, never by the request.
    const other = await installed(own.slug, own.id);
    expect((await post(`/tenants/${t}/scopes/${other}/rebind-vertical`, { vertical: own.slug, leaveClasses: OWN })).status).toBe(400);

    const classesLeft = { vertical: own.slug, script, classes: OWN };
    const moved = await rebind({ leaveClasses: OWN });
    expect([moved.status, moved.body]).toEqual([200, expect.objectContaining({ tables: 1, classesLeft })]);
    const rows = await host.admin.auditLog(staff, { tenantId: t, scopeId: s, action: 'bindScopeVersion' });
    expect(rows.filter((r) => (r.after as { classesLeft?: unknown })?.classesLeft)).toEqual([expect.objectContaining({ after: expect.objectContaining({ versionId: target.id, classesLeft }) })]);
    // The same request again, as a caller sends that never got its answer: the scope is there, and it says so.
    // It asserts the switches again too, since the first may have ended before it did.
    const asserts = vi.spyOn(host.admin, 'reassertSystemSwitches');
    const again = await rebind({ leaveClasses: OWN });
    expect([again.status, again.body.alreadyBound, asserts.mock.calls.length]).toEqual([200, true, 1]);
    asserts.mockRestore();
  });

  it("at a move that goes on, whose answer to a team that installed another's app says only that something stayed", async () => {
    const [own, next] = [await push('almond', '1.0.0', [], [], 'maker'), await push('almond', '1.1.0', [], [], 'maker')];
    const target = await push('almond-two', '1.0.0', [], [], 'maker');
    const ours = await push('almond-three', '1.0.0');
    for (const v of [own, target, ours]) {
      expect((await promote(v.slug, v.id)).status).toBe(200);
      if (v !== ours) await host.admin.setVerticalListed(staff, v.slug, true);
    }
    const script = (await host.admin.verticalServing(staff, own.slug))!.ref;
    await host.admin.setVerticalServing(staff, own.slug, { ref: script, versionId: own.id, doClasses: ['ScopeDO', ...OWN], migrationTag: 'v1' });
    const { token } = (await post('/tenant-tokens', { tenantId: t })).body;
    const asTeam = async (path: string, body: object) => {
      const res = await app.request(path, { method: 'POST', headers: { [SERVICE_TOKEN_HEADER]: token as string, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, body: (await res.json()) as Record<string, any> };
    };
    const onScript = async (opts?: { preview: boolean }) => {
      const s = await installed(own.slug, own.id, opts);
      await host.admin.setScopeServingRef(staff, t, s, script);
      storeOf(script).set(s, ROWS);
      return s;
    };
    const bound = await asTeam(`/tenants/${t}/scopes/${await onScript({ preview: true })}/version`, { versionId: next.id });
    const moved = await asTeam(`/tenants/${t}/scopes/${await onScript()}/rebind-vertical`, { vertical: target.slug, leaveClasses: OWN });
    // Onto an app of the team's own: the classes are still of the app it left.
    const home = await onScript();
    const taken = await asTeam(`/tenants/${t}/scopes/${home}/rebind-vertical`, { vertical: ours.slug, leaveClasses: OWN });
    for (const res of [bound, moved, taken]) expect([res.status, res.body.classesLeft], JSON.stringify(res.body)).toEqual([200, { withheld: true }]);
    const log = await app.request(`/admin-log?tenantId=${t}&scopeId=${home}&action=bindScopeVersion`, { headers: { [SERVICE_TOKEN_HEADER]: token as string } });
    const row = ((await log.json()) as { entries: { after: Record<string, unknown> }[] }).entries.find((e) => e.after.classesLeft)!;
    expect(row.after).toMatchObject({ vertical: ours.slug, classesLeft: { withheld: true } });
  });

  it('at a rebind onto another app, where its script is given a class while the data is copied', async () => {
    const [own, target] = [await push('herald', '1.0.0'), await push('herald-two', '1.0.0')];
    for (const v of [own, target]) expect((await promote(v.slug, v.id)).status).toBe(200);
    const s = await installed(own.slug, own.id);
    expect((await post(`/tenants/${t}/scopes/${s}/adopt-serving`)).status).toBe(200);
    const { servingRef, versionId } = await where(s);
    // As the copy begins, two versions of the app it leaves are served, and the second drops what the first gave.
    const record = host.admin.recordScopeScriptCopy.bind(host.admin);
    const given = vi.spyOn(host.admin, 'recordScopeScriptCopy').mockImplementationOnce(async (...copy) => {
      await host.admin.setVerticalServing(staff, own.slug, { ref: servingRef!, versionId: own.id, doClasses: ['ScopeDO', ...OWN], migrationTag: 'v2' });
      return record(...copy);
    });
    const res = await post(`/tenants/${t}/scopes/${s}/rebind-vertical`, { vertical: target.slug });
    given.mockRestore();
    expect([res.status, res.body.detail]).toEqual([409, expect.stringMatching(/\(NotesDO\).*`leaveClasses`/)]);
    expect(await where(s)).toMatchObject({ servingRef, versionId });
  });

  it('at a rebind onto another app, where what its script was given cannot be read; one its version still declares is not let through by its name', async () => {
    const own = await push('courier', '1.0.0', OWN);
    const target = await push('courier-two', '1.0.0');
    for (const v of [own, target]) expect((await promote(v.slug, v.id)).status).toBe(200);
    const s = await installed(own.slug, own.id);
    const named = await post(`/tenants/${t}/scopes/${s}/rebind-vertical`, { vertical: target.slug, leaveClasses: OWN });
    expect([named.status, named.body.detail]).toEqual([409, expect.stringContaining(why)]);
    expect(await where(s)).toEqual(stayed(own.id));

    const at = { id: s, tenantId: t, vertical: own.slug, verticalVersionId: own.id, servingRef: 'a-script' };
    const environments = [{ earlierMajors: [{ ref: 'a-script', versionId: own.id }] }] as unknown as Awaited<ReturnType<typeof host.admin.listEnvironments>>;
    const read = vi.spyOn(host.admin, 'listEnvironments').mockResolvedValue(environments);
    try {
      const left = await classesLeftBy(host.admin, staff, at);
      expect(left).toEqual({ vertical: own.slug, script: 'a-script', classes: null });
      expect(classesNotNamedRefusal(at, left, OWN)?.message).toMatch(/could not be read\. Nothing was moved/);
    } finally {
      read.mockRestore();
    }
  });

  it('at a rebind onto another app, where its version names a database the other does not; one that names it too, and its own app, take it', async () => {
    const own = await push('almanac', '1.0.0', [], [{ type: 'd1', name: 'PAGES', id: 'db-1' }]);
    const target = await push('almanac-two', '1.0.0', [], [{ type: 'd1', name: 'PAGES', id: 'db-2' }]);
    const same = await push('almanac-three', '1.0.0', [], [{ type: 'd1', name: 'LEAVES', id: 'db-1' }]);
    for (const v of [own, target, same]) expect((await promote(v.slug, v.id)).status).toBe(200);
    const s = await installed(own.slug, own.id);
    const res = await post(`/tenants/${t}/scopes/${s}/rebind-vertical`, { vertical: target.slug });
    expect([res.status, res.body.detail]).toEqual([409, expect.stringContaining("the app's own database PAGES")]);
    expect(await where(s)).toEqual(stayed(own.id));

    const review = async (slug: string) => ((await (await app.request(`/tenants/${t}/scopes/${s}/rebind-review?vertical=${encodeURIComponent(slug)}`, { headers })).json()) as { storesNotMoved: string[] }).storesNotMoved;
    expect([await review(target.slug), await review(same.slug)]).toEqual([["the app's own database PAGES"], []]);

    for (const [slug, versionId] of [[own.slug, own.id], [same.slug, same.id]] as const) {
      const moved = await post(`/tenants/${t}/scopes/${s}/rebind-vertical`, { vertical: slug });
      expect([moved.status, moved.body.tables]).toEqual([200, 1]);
      expect(await where(s)).toMatchObject({ servingRef: moved.body.servingRef, versionId });
    }
  });

  it('but a push onto an existing preview goes on, and says beside the copied data what stayed', async () => {
    const own = await push('primer', '1.0.0', OWN);
    const next = await push('primer', '1.1.0');
    const after = await push('primer', '1.2.0');
    const preview = await installed(own.slug, own.id, { preview: true });
    const pushed = async (versionId: string) => {
      const res = await post(`/verticals/${encodeURIComponent(own.slug)}/previews`, { tenantId: t, tag: 'pr-1', versionId, empty: true });
      expect([res.status, res.body.scopeId, res.body.reused], JSON.stringify(res.body)).toEqual([200, preview, true]);
      return (res.body.notes as string[]).find((n) => n.startsWith('Data:'));
    };
    expect(await pushed(next.id)).toMatch(/was copied into .*Not copied: version 1\.0\.0 .*\(NotesDO\)\. .*invited again\.$/);
    // From a version that keeps nothing beside its store, nothing more is said.
    expect(await pushed(after.id)).toMatch(/while this push ran may be lost\.$/);
  });

  it.each([
    ['what the version it leaves declares', 'versionManifest', undefined],
    ['which classes its script was given', 'listEnvironments', 'pinned-script'],
  ] as const)('and a push onto an existing preview that cannot read %s puts its copy aside', async (_what, read, pin) => {
    const own = await push(`folio-${read.toLowerCase()}`, '1.0.0');
    const next = await push(`folio-${read.toLowerCase()}`, '1.1.0');
    const preview = await installed(own.slug, own.id, { preview: true });
    const copy = storeOf(await archiveOf(own.slug, next.id));
    if (pin) {
      await host.admin.setScopeServingRef(staff, t, preview, pin);
      storeOf(pin).set(preview, ROWS);
    }
    // Away once the copy has landed, for as long as this push runs. The bind's own read is the only one of the
    // script's classes; the one before it reads the manifest of a version, which a pinned preview has none of.
    const real = (host.admin[read] as (...a: unknown[]) => Promise<unknown>).bind(host.admin);
    let seen = 0;
    const away = vi.spyOn(host.admin, read as 'versionManifest').mockImplementation(async (...a) => {
      if (copy.has(preview) && ++seen > (pin ? 1 : 0)) throw new Error('directory away');
      return (await real(...a)) as string | null;
    });
    const res = await post(`/verticals/${encodeURIComponent(own.slug)}/previews`, { tenantId: t, tag: 'pr-1', versionId: next.id, empty: true });
    away.mockRestore();
    expect(res.status, JSON.stringify(res.body)).toBe(500);
    expect((await host.admin.getScopeRecord(staff, t, preview))!.verticalVersionId).toBe(own.id);
    const copies = await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: preview });
    expect(copies.map((e) => [e.role, e.state]).sort()).toEqual([['destination', 'retained'], ['source', 'done']]);
  });

  it("at a bind that would carry an install to another version's script; a preview's goes on, and its answer says what stayed", async () => {
    const own = await push('diary', '1.0.0', OWN);
    const next = await push('diary', '1.1.0');
    const after = await push('diary', '1.2.0');
    const s = await installed(own.slug, own.id);
    const res = await post(`/tenants/${t}/scopes/${s}/version`, { versionId: next.id });
    expect([res.status, res.body.detail]).toEqual([409, expect.stringContaining(why)]);
    expect(await where(s)).toEqual(stayed(own.id));

    const preview = await installed(own.slug, own.id, { preview: true });
    const bound = await post(`/tenants/${t}/scopes/${preview}/version`, { versionId: next.id });
    expect([bound.status, bound.body.leftBehind]).toEqual([200, expect.stringMatching(/holds state the platform cannot move \(NotesDO\).*sign in or be invited again/)]);
    expect(await where(preview)).toMatchObject({ versionId: next.id, stores: 2 });
    // From a version that keeps nothing beside its store, nothing is said.
    const again = await post(`/tenants/${t}/scopes/${preview}/version`, { versionId: after.id });
    expect([again.status, again.body.verticalVersionId, again.body.leftBehind]).toEqual([200, after.id, undefined]);
  });

  it('where what its version holds cannot be read', async () => {
    const own = await push('atlas', '1.0.0');
    const next = await push('atlas', '1.1.0');
    const s = await installed(own.slug, own.id);
    expect((await promote(own.slug, next.id)).status).toBe(200);
    const again = await installed(own.slug, own.id);
    const read = vi.spyOn(host.admin, 'versionManifest').mockResolvedValue(null);
    try {
      const res = await post(`/tenants/${t}/scopes/${again}/adopt-serving`);
      expect([res.status, res.body.detail]).toEqual([409, expect.stringContaining('could not be read')]);
      expect(await where(again)).toEqual(stayed(own.id));
    } finally {
      read.mockRestore();
    }
    // The twin: the same install, once its version can be read, moves.
    expect((await post(`/tenants/${t}/scopes/${again}/adopt-serving`)).status).toBe(200);
    expect(await where(s)).toMatchObject({ versionId: next.id });
  });
});
