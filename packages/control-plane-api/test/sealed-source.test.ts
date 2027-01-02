import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { BIND_EXPORT_BREAK_REFUSAL, carriedAwayDump, metaValueIn, ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type PromoteSafetyCopy, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import {
  ControlPlaneError,
  createR2BackupStore,
  deploymentRefFor,
  DEV_ACTOR_HEADER,
  stableDeploymentRefFor,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { CopyNotCarried } from '../src/vertical-client.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { fakeBucket } from './fake-r2-bucket.js';
import { heldManifest } from './held-manifest.js';
import { storeMarks } from './helpers/store-marks.js';

const marked = storeMarks();

/**
 * A scope moved into its facet leaves its object copy sealed: wiped, holding only the `carried_away`
 * mark. A script that serves the scope class alone answers from that copy. Every door that takes the
 * scope's data as a source, or writes it, refuses such a copy rather than treat it as the scope.
 *
 * Each script here holds two copies per scope, the object's and the facet's, and answers from the
 * facet only while it serves both classes (`twoClass`), as the scope's own object sends a call on to
 * its facet then and serves it itself otherwise.
 */
describe('a copy marked as carried away is refused as a source', () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const { bucket } = fakeBucket();
  const backups = createR2BackupStore(bucket);

  const objects = new Map<string, Map<string, ScopeDumpTable[]>>();
  const facets = new Map<string, Map<string, ScopeDumpTable[]>>();
  const twoClass = new Set<string>();
  const of = (all: Map<string, Map<string, ScopeDumpTable[]>>, ref: string) => {
    if (!all.has(ref)) all.set(ref, new Map());
    return all.get(ref)!;
  };
  /** The copy a call to `sc` reaches in script `ref`. */
  const served = (ref: string, sc: string) => (twoClass.has(ref) && of(facets, ref).has(sc) ? of(facets, ref) : of(objects, ref));
  const read = (ref: string, sc: string) => served(ref, sc).get(sc) ?? [];
  /** What the next reads of a scope's mark answer instead of the mark: a status each, in turn. */
  const markFails = new Map<string, number[]>();
  /** A scope whose export answers a status instead of its copy. */
  const exportFails = new Map<string, number>();
  /** Scopes holding a value one end of a copy was built too early to carry: the app they run, or the one they go to. */
  const uncarried = new Map<string, 'source' | 'dest'>();
  const carryGate = (sc: string, end: 'source' | 'dest') => {
    if (uncarried.get(sc) === end) throw new CopyNotCarried('push the app again', `the ${end} cannot carry it`);
  };
  const exportGate = (sc: string) => {
    carryGate(sc, 'source');
    const status = exportFails.get(sc);
    if (status === 409) throw new ControlPlaneError(409, `${BIND_EXPORT_BREAK_REFUSAL} (the export refused)`);
    if (status !== undefined) throw new ControlPlaneError(status, `the export answered ${status}`);
  };
  /** Scopes whose copy is read in pages, so a move stages it at its destination. */
  const paged = new Set<string>();
  /** The stages a destination holds, by script, scope and stage id; and how many pages were staged. */
  const stages = new Map<string, ScopeDumpTable[][]>();
  let pagesStaged = 0;

  /** Run once, as the next restore lands on a script. */
  let landing: (() => Promise<void>) | undefined;

  const clientFor = (ref: string) =>
    marked(ref, ({
      exportScope: async (sc: string) => (exportGate(sc), read(ref, sc)),
      exportScopeStamped: async (sc: string) => (exportGate(sc), { tables: read(ref, sc), loadStamp: null, revision: null }),
      snapshotScope: async ({ sourceScopeId, newScopeId }: { sourceScopeId: string; newScopeId: string }) => {
        const tables = read(ref, sourceScopeId);
        of(objects, ref).set(newScopeId, structuredClone(tables));
        return { tables: tables.length };
      },
      restoreScope: async (_t: string, sc: string, tables: ScopeDumpTable[]) => {
        carryGate(sc, 'dest');
        const run = landing;
        landing = undefined;
        await run?.();
        served(ref, sc).set(sc, tables);
        return { tables: tables.length };
      },
      readTombstoneTable: async (sc: string) => {
        const fail = markFails.get(sc)?.shift();
        if (fail !== undefined) throw new ControlPlaneError(fail, `the mark could not be read (${fail})`);
        const meta = read(ref, sc).find((t) => t.name === '_substrat_meta');
        return { table: '_substrat_meta', columns: meta?.columns ?? ['key', 'value'], rows: meta?.rows ?? [] };
      },
      // Two pages for a scope in `paged`: everything it holds, then nothing; any other reads as whole.
      exportScopePage: async (sc: string, cursor: string | null) => {
        exportGate(sc);
        if (!paged.has(sc)) return 'predates';
        return cursor === null
          ? { tables: read(ref, sc), next: 'p1', loadStamp: 'l', revision: 'r' }
          : { tables: [], next: null, loadStamp: 'l', revision: 'r' };
      },
      stageScopePage: async (into: string, stageId: string, _seq: number, tables: ScopeDumpTable[]) => {
        pagesStaged++;
        const key = `${ref}|${into}|${stageId}`;
        stages.set(key, [...(stages.get(key) ?? []), tables]);
        return { staged: true };
      },
      discardStagedScope: async (into: string, stageId: string) => {
        stages.delete(`${ref}|${into}|${stageId}`);
      },
      wipeCarriedCopy: async () => 'unfenced',
      listScopeTables: async () => [],
      loadMarker: async () => 'unfenced',
      keptCopy: async () => null,
      deleteScope: async () => undefined,
    }) as unknown as VerticalClient);

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-sealed-source-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      provisionRetryDelaysMs: [1, 1],
      deployVertical: async () => undefined,
      fetchVerticalModules: async () => [{ name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' }],
      resolveVerticalRef: async (ref) => clientFor(ref),
      resolveVerticalVersion: async (slug, versionId) => clientFor(deploymentRefFor(slug, versionId)),
      scopeBackups: backups,
      // A staff request is a person's sign-in only when it says so; any other is the service token.
      humanStaffActor: async (req) => (req.headers.get('x-test-staff-person') === '1' ? platformActorId.parse(req.headers.get(DEV_ACTOR_HEADER)) : null),
    });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const notes = (note: string): ScopeDumpTable[] => [{ name: 'notes', ddl: 'CREATE TABLE notes(body TEXT)', columns: ['body'], rows: [[note]] }];
  const sealedMark = (): ScopeDumpTable[] => carriedAwayDump({ to: 'scope-class:supervised', at: new Date().toISOString() });
  const isSealed = (tables: ScopeDumpTable[] | undefined) =>
    !!tables?.some((t) => t.name === '_substrat_meta' && metaValueIn(t.rows, t.columns, 'carried_away') !== null);

  /** A team with a private app served on prod, and its installs in three states. */
  const world = async () => {
    const pin = `sealed-${ulid().slice(-8).toLowerCase()}`;
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: pin, name: pin });
    const push = async (version: string, migration: string) => {
      const manifest = {
        version,
        entry: 'worker.js',
        compatibilityDate: '2025-01-01',
        doClasses: ['ScopeDO'],
        bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
        digests: { manifest: `m-${version}`, permission: 'p', migration },
        registry: { permissions: [], roles: [], entityGrants: [] },
      };
      const fd = new FormData();
      fd.set('manifest', JSON.stringify(await heldManifest(manifest)));
      fd.set('tenant', pin);
      fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
      const res = await app.request(`/verticals/notes-${pin}/deploy`, { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd });
      expect(res.status).toBeLessThan(300);
      return (await res.json()) as { id: string; verticalSlug: string };
    };
    const v1 = await push('0.1.0', 'g1');
    const slug = v1.verticalSlug;
    const stable = stableDeploymentRefFor(slug);
    const promote = (versionId: string, acknowledge?: object, opts: { asToken?: boolean } = {}) =>
      app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
        method: 'POST',
        headers: opts.asToken ? auth : { ...auth, 'x-test-staff-person': '1' },
        body: JSON.stringify({ versionId, ...(acknowledge ? { acknowledge } : {}) }),
      });
    const acked = async (versionId: string) => {
      const base = (await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId;
      const res = await app.request(`/verticals/${encodeURIComponent(slug)}/versions/${versionId}/migrations?base=${base}`, { headers: auth });
      return { migrationChange: true, review: ((await res.json()) as { review: object }).review };
    };
    expect((await promote(v1.id)).status).toBe(200);
    /**
     * An install on `ref` (the serving script unless `legacy`, then v1's own script, unpinned).
     * `sealed`: moved into its facet, so its object copy holds only the mark and its rows are in
     * the facet; `plain`: never moved, its rows in the object.
     */
    const install = async (state: 'sealed' | 'plain', opts: { legacy?: boolean; jurisdiction?: 'eu' } = {}) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, ...(opts.jurisdiction ? { jurisdiction: opts.jurisdiction } : {}) });
      await host.admin.activateScope(staff, t, s);
      await host.admin.bindScopeVersion(staff, t, s, v1.id);
      let ref = stable;
      if (opts.legacy) {
        await host.admin.setScopeServingRef(staff, t, s, null);
        ref = deploymentRefFor(slug, v1.id);
      }
      if (state === 'sealed') {
        of(objects, ref).set(s, sealedMark());
        of(facets, ref).set(s, notes(`${s} rows`));
      } else {
        of(objects, ref).set(s, notes(`${s} rows`));
      }
      return { s, ref };
    };
    const forksOf = async (s: ScopeId) => (await host.admin.listScopes(staff, { tenantId: t })).filter((x) => x.forkedFrom === s);
    return { t, slug, stable, v1, push, promote, acked, install, forksOf };
  };
  type World = Awaited<ReturnType<typeof world>>;
  const post = (w: World, s: ScopeId, path: string, body: unknown) =>
    app.request(`/tenants/${w.t}/scopes/${s}/${path}`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
  const detailOf = async (res: Response) => ((await res.json()) as { detail?: string }).detail ?? '';

  describe('a move onto another script (adopt-serving, adopt-major, rebind, an environment’s first serve)', () => {
    it('refuses a sealed source before anything is routed, and leaves its rows where they are', async () => {
      const w = await world();
      const { s, ref } = await w.install('sealed', { legacy: true });
      const res = await post(w, s, 'adopt-serving', {});
      expect(res.status, await res.clone().text()).toBe(412);
      const detail = await detailOf(res);
      expect(detail).toContain("moved into the scope's facet");
      expect(detail).not.toContain('another script');
      const after = await host.admin.getScopeRecord(staff, w.t, s);
      expect(after?.servingRef ?? null).toBeNull();
      expect(after?.verticalVersionId).toBe(w.v1.id);
      expect(of(objects, w.stable).has(s)).toBe(false);
      expect(of(facets, ref).get(s)).toEqual(notes(`${s} rows`));
    });

    it('discards the stage a refused move made at its destination', async () => {
      const w = await world();
      const { s } = await w.install('sealed', { legacy: true });
      paged.add(s);
      const staged = pagesStaged;
      const res = await post(w, s, 'adopt-serving', {});
      expect(res.status, await res.clone().text()).toBe(412);
      expect(pagesStaged).toBeGreaterThan(staged);
      expect([...stages.keys()].filter((k) => k.includes(s))).toEqual([]);
    });

    it('discards the stage a refused carry made at its destination', async () => {
      const w = await world();
      const { s } = await w.install('sealed', { legacy: true });
      const v2 = await w.push('0.2.0', 'g2');
      paged.add(s);
      const staged = pagesStaged;
      const res = await post(w, s, 'version', { versionId: v2.id });
      expect(res.status, await res.clone().text()).toBe(412);
      expect(await detailOf(res)).toContain('already carried to another script');
      expect(pagesStaged).toBeGreaterThan(staged);
      expect([...stages.keys()].filter((k) => k.includes(s))).toEqual([]);
    });

    // The promote's adoption of an unpinned install runs after the serve, so a refusal there is
    // named and the rest moves on: it must not answer 502 over a version that is already served.
    it('a promote still finishes when an unpinned install it adopts holds a sealed copy, and names it', async () => {
      const w = await world();
      const sealed = await w.install('sealed', { legacy: true });
      const plain = await w.install('plain', { legacy: true });
      const v2 = await w.push('0.2.0', 'g2');
      const res = await w.promote(v2.id, { ...(await w.acked(v2.id)), copySkipped: [sealed.s] });
      expect(res.status, await res.clone().text()).toBe(200);
      const body = (await res.json()) as { installsNotMoved?: { scopeId: string; reason: string }[] };
      expect(body.installsNotMoved?.map((x) => x.scopeId)).toEqual([sealed.s]);
      expect(body.installsNotMoved?.[0]?.reason).toContain("moved into the scope's facet");
      expect(body.installsNotMoved?.[0]?.reason).toContain('its data is not lost');
      expect(body.installsNotMoved?.[0]?.reason).toContain('shows that emptied copy');
      const rows = await host.admin.listOpsFailures(staff, { tenantId: w.t, operation: 'promote.serve' });
      expect(rows.filter((r) => r.stage === 'adopt-skipped').map((r) => r.scopeId)).toEqual([sealed.s]);
      expect((await host.admin.listChannels(staff, w.slug)).find((c) => c.channel === 'prod')?.versionId).toBe(v2.id);
      expect((await host.admin.getScopeRecord(staff, w.t, sealed.s))?.servingRef ?? null).toBeNull();
      expect(of(facets, sealed.ref).get(sealed.s)).toEqual(notes(`${sealed.s} rows`));
      expect(await host.admin.getScopeRecord(staff, w.t, plain.s)).toMatchObject({ servingRef: w.stable });
    });

    it.each(['source', 'dest'] as const)('a promote names an unpinned install its %s was built too early to carry, and moves the rest', async (end) => {
      const w = await world();
      const stuck = await w.install('plain', { legacy: true });
      const plain = await w.install('plain', { legacy: true });
      // The same migrations, so no safety copy is asked first.
      const v2 = await w.push('0.2.0', 'g1');
      uncarried.set(stuck.s, end);
      const res = await w.promote(v2.id);
      expect(res.status, await res.clone().text()).toBe(200);
      const reason = `the ${end} cannot carry it. Nothing was changed, and its data is whole where it runs`;
      expect(((await res.json()) as { installsNotMoved?: unknown }).installsNotMoved).toEqual([{ scopeId: stuck.s, intact: true, reason }]);
      const rows = await host.admin.listOpsFailures(staff, { tenantId: w.t, operation: 'promote.serve' });
      expect(rows.map((r) => [r.stage, r.scopeId, r.message])).toEqual([['adopt-skipped', stuck.s, `scope ${stuck.s} was not moved: ${reason}`]]);
      const left = await host.admin.getScopeRecord(staff, w.t, stuck.s);
      expect([left?.servingRef ?? null, left?.verticalVersionId]).toEqual([null, w.v1.id]);
      expect(of(objects, stuck.ref).get(stuck.s)).toEqual(notes(`${stuck.s} rows`));
      expect(await host.admin.getScopeRecord(staff, w.t, plain.s)).toMatchObject({ servingRef: w.stable });
    });

    // Promote B lands while promote A copies an install. A must not answer "promote again to retry": that would roll B back.
    it('a promote overtaken by a later one names its installs, and does not ask to be run again', async () => {
      const w = await world();
      const legacy = await w.install('plain', { legacy: true });
      const pinned = await w.install('plain');
      const a = await w.push('0.2.0', 'g1');
      const b = await w.push('0.3.0', 'g1');
      let later: Response | undefined;
      landing = async () => void (later = await w.promote(b.id));
      const res = await w.promote(a.id);
      expect(later?.status, await later?.clone().text()).toBe(200);
      // B leaves the one A is moving where it is, and says when to promote B again.
      expect(await later!.json()).toMatchObject({
        installsNotMoved: [{ scopeId: legacy.s, intact: true, reason: expect.stringMatching(/already being moved.*promote this version again in a few minutes, at the latest after \d\d:\d\d UTC/) }],
      });
      expect(res.status, await res.clone().text()).toBe(200);
      const body = (await res.json()) as { installsNotMoved?: { scopeId: string; reason: string; overtaken?: boolean }[] };
      expect(body.installsNotMoved?.map((x) => [x.scopeId, x.overtaken])).toEqual([[legacy.s, true], [pinned.s, true]]);
      expect(body.installsNotMoved?.[0]?.reason).toContain('do not promote this version to retry');
      // Everything stands as B left it.
      expect(await host.admin.verticalServing(staff, w.slug)).toMatchObject({ ref: w.stable, versionId: b.id });
      expect((await host.admin.listChannels(staff, w.slug)).find((c) => c.channel === 'prod')?.versionId).toBe(b.id);
      expect(await host.admin.getScopeRecord(staff, w.t, pinned.s)).toMatchObject({ servingRef: w.stable, verticalVersionId: b.id });
      expect(await host.admin.getScopeRecord(staff, w.t, legacy.s)).toMatchObject({ verticalVersionId: w.v1.id });
      // A's move has ended, so B's takes it along at once.
      expect(await (await w.promote(b.id)).json()).not.toHaveProperty('installsNotMoved');
      expect(await host.admin.getScopeRecord(staff, w.t, legacy.s)).toMatchObject({ servingRef: w.stable, verticalVersionId: b.id });
    });

    it('a promote overtaken before the later one reached an install does not bind it back to its own version', async () => {
      const w = await world();
      await w.install('plain', { legacy: true });
      const pinned = await w.install('plain');
      const a = await w.push('0.2.0', 'g1');
      const b = await w.push('0.3.0', 'g1');
      // B is served and has moved no install yet.
      landing = async () => {
        const { ref, doClasses, migrationTag } = (await host.admin.verticalServing(staff, w.slug))!;
        await host.admin.setVerticalServing(staff, w.slug, { ref, doClasses, migrationTag, versionId: b.id });
      };
      const res = await w.promote(a.id);
      expect(res.status, await res.clone().text()).toBe(200);
      const body = (await res.json()) as { installsNotMoved?: { scopeId: string }[] };
      expect(body.installsNotMoved?.map((x) => x.scopeId)).toContain(pinned.s);
      expect((await host.admin.getScopeRecord(staff, w.t, pinned.s))?.verticalVersionId).toBe(w.v1.id);
    });

    // Only the marked-copy refusal, a copy one end cannot carry and a lost race are skipped: any other failure of an install's move still ends the
    // promote as before, and names nothing as not moved.
    it.each([412, 500])('a promote still fails when an unpinned install\'s move fails with %i for another reason', async (status) => {
      const w = await world();
      const broken = await w.install('plain', { legacy: true });
      // The same migrations, so no safety copy is asked first: the move is where it fails.
      const v2 = await w.push('0.2.0', 'g1');
      exportFails.set(broken.s, status);
      const res = await w.promote(v2.id);
      exportFails.delete(broken.s);
      expect(res.status, await res.clone().text()).toBe(502);
      expect(await res.text()).not.toContain('installsNotMoved');
      expect((await host.admin.listOpsFailures(staff, { tenantId: w.t, operation: 'promote.serve' })).filter((r) => r.stage === 'adopt-skipped')).toEqual([]);
    });

    // The answer that stops after the serve (an install an export break holds back) still names the
    // install left behind for its marked copy, beside it.
    it('a promote refused after the serve for an export break still names the install with a marked copy', async () => {
      const w = await world();
      const sealed = await w.install('sealed', { legacy: true });
      const held = await w.install('plain', { legacy: true });
      const v2 = await w.push('0.2.0', 'g1');
      exportFails.set(held.s, 409);
      const res = await w.promote(v2.id);
      exportFails.delete(held.s);
      expect(res.status, await res.clone().text()).toBe(409);
      const body = (await res.json()) as { installsNotMoved?: { scopeId: string; reason: string }[] };
      expect(body.installsNotMoved?.map((x) => x.scopeId)).toEqual([sealed.s]);
    });

    it('twin: moves a scope its script serves from the facet, and one never moved', async () => {
      const w = await world();
      const facet = await w.install('sealed', { legacy: true });
      twoClass.add(facet.ref);
      const plain = await w.install('plain', { legacy: true });
      for (const { s } of [facet, plain]) {
        const res = await post(w, s, 'adopt-serving', {});
        expect(res.status, await res.clone().text()).toBe(200);
        expect(await host.admin.getScopeRecord(staff, w.t, s)).toMatchObject({ servingRef: w.stable });
        expect(of(objects, w.stable).get(s)).toEqual(notes(`${s} rows`));
      }
    });
  });

  describe('a move onto a script that keeps the scope in a facet', () => {
    it('is refused while that script runs a version without the supervisor class, and nothing is loaded there or routed', async () => {
      const w = await world();
      const { s, ref } = await w.install('plain', { legacy: true });
      of(objects, w.stable).set(s, sealedMark());
      const res = await post(w, s, 'adopt-serving', {});
      expect(res.status, await res.clone().text()).toBe(409);
      expect(await detailOf(res)).toMatch(/Serve a version with the supervisor class \(SupervisedScopeDO\)/);
      const after = await host.admin.getScopeRecord(staff, w.t, s);
      expect(after?.servingRef ?? null).toBeNull();
      expect(after?.verticalVersionId).toBe(w.v1.id);
      expect(isSealed(of(objects, w.stable).get(s))).toBe(true);
      expect(of(objects, ref).get(s)).toEqual(notes(`${s} rows`));
    });

    it('is refused where the script cannot say, and nothing is loaded there', async () => {
      const w = await world();
      const { s } = await w.install('plain', { legacy: true });
      markFails.set(s, [403]);
      const res = await post(w, s, 'adopt-serving', {});
      expect(res.status, await res.clone().text()).toBe(409);
      expect(await detailOf(res)).toContain('could not say whether a facet holds scope');
      expect(of(objects, w.stable).has(s)).toBe(false);
    });

    it('loads the facet where that script serves both classes', async () => {
      const w = await world();
      const { s } = await w.install('plain', { legacy: true });
      of(objects, w.stable).set(s, sealedMark());
      of(facets, w.stable).set(s, []);
      twoClass.add(w.stable);
      const res = await post(w, s, 'adopt-serving', {});
      expect(res.status, await res.clone().text()).toBe(200);
      expect(of(facets, w.stable).get(s)).toEqual(notes(`${s} rows`));
      expect(isSealed(of(objects, w.stable).get(s))).toBe(true);
    });
  });

  describe('a backup or a snapshot', () => {
    it('refuses to store a backup of a sealed copy', async () => {
      const w = await world();
      const { s } = await w.install('sealed');
      const res = await post(w, s, 'backups', {});
      expect(res.status, await res.clone().text()).toBe(412);
      expect(await detailOf(res)).toContain("moved into the scope's facet");
      expect(await backups.list({ tenantId: w.t, scopeId: s })).toEqual([]);
      // A carry's mark (#1722) names the script the data went to.
      const carried = await w.install('plain');
      of(objects, w.stable).set(carried.s, carriedAwayDump({ to: 'some-script', at: new Date().toISOString() }));
      const refused = await post(w, carried.s, 'backups', {});
      expect(refused.status).toBe(412);
      expect(await detailOf(refused)).toContain('carried to another script');
    });

    it('a reap that asks for a backup of a sealed copy says the scope was not reaped, and the way past', async () => {
      const w = await world();
      const { s } = await w.install('sealed');
      await host.admin.archiveScope(staff, w.t, s);
      const res = await post(w, s, 'reap', { backup: true });
      expect(res.status, await res.clone().text()).toBe(412);
      const detail = await detailOf(res);
      expect(detail).toContain('it was NOT reaped');
      expect(detail).toContain('backup=false');
      expect(await host.admin.getScopeRecord(staff, w.t, s)).toMatchObject({ status: 'archived' });
    });

    it('refuses a snapshot of a sealed copy, and keeps no fork', async () => {
      const w = await world();
      const { s } = await w.install('sealed');
      const v2 = await w.push('0.2.0', 'g2');
      const res = await post(w, s, 'version', { versionId: v2.id, snapshot: true });
      expect(res.status, await res.clone().text()).toBe(412);
      expect(await detailOf(res)).toContain("moved into the scope's facet");
      expect(await w.forksOf(s)).toEqual([]);
      expect(await host.admin.getScopeRecord(staff, w.t, s)).toMatchObject({ verticalVersionId: w.v1.id });
    });

    it('twin: backs up and snapshots a scope served from its facet, and one never moved', async () => {
      const w = await world();
      const facet = await w.install('sealed');
      twoClass.add(w.stable);
      const plain = await w.install('plain');
      const v2 = await w.push('0.2.0', 'g2');
      for (const { s } of [facet, plain]) {
        const backed = await post(w, s, 'backups', {});
        expect(backed.status, await backed.clone().text()).toBe(201);
        const [backup] = await backups.list({ tenantId: w.t, scopeId: s });
        expect((await (await backups.get(backup!))!.entry(0)).tables).toEqual(notes(`${s} rows`));
        const bound = await post(w, s, 'version', { versionId: v2.id, snapshot: true });
        expect(bound.status, await bound.clone().text()).toBe(200);
        const [fork] = await w.forksOf(s);
        expect(of(objects, w.stable).get(fork!.id)).toEqual(notes(`${s} rows`));
      }
      twoClass.delete(w.stable);
    });

    // K-79 (amended): a sealed install's copy cannot be taken from the sealed copy. The promote is
    // refused, naming every such install, until a person acknowledges them by name.
    it('a promote that would skip a safety copy is refused with every such install named, and nothing changed', async () => {
      const w = await world();
      const sealed = await w.install('sealed');
      const pinned = await w.install('sealed', { jurisdiction: 'eu' });
      const plain = await w.install('plain');
      const v2 = await w.push('0.2.0', 'g2');
      const res = await w.promote(v2.id, await w.acked(v2.id));
      expect(res.status, await res.clone().text()).toBe(412);
      const body = (await res.json()) as { reason?: string; copySkipped?: { scopeId: string; reason: string }[] };
      expect(body.reason).toBe('pre_promote_copy_skipped');
      expect(body.copySkipped?.map((x) => x.scopeId).sort()).toEqual([sealed.s, pinned.s].sort());
      for (const skipped of body.copySkipped ?? []) expect(skipped.reason).toContain("moved into the scope's facet");
      expect((await host.admin.listChannels(staff, w.slug)).find((c) => c.channel === 'prod')?.versionId).toBe(w.v1.id);
      for (const { s } of [sealed, pinned, plain]) {
        expect(await host.admin.getScopeRecord(staff, w.t, s)).toMatchObject({ verticalVersionId: w.v1.id });
      }
      expect(await backups.list({ tenantId: w.t, scopeId: plain.s })).toEqual([]);
    });

    it('the acknowledgement covers the installs it names and no more; `withoutCopy` stands in for none', async () => {
      const w = await world();
      const sealed = await w.install('sealed');
      const pinned = await w.install('sealed', { jurisdiction: 'eu' });
      const v2 = await w.push('0.2.0', 'g2');
      const ack = await w.acked(v2.id);
      for (const partial of [{ ...ack, copySkipped: [sealed.s] }, { ...ack, withoutCopy: true }]) {
        const res = await w.promote(v2.id, partial);
        expect(res.status, await res.clone().text()).toBe(412);
        expect(((await res.json()) as { copySkipped?: { scopeId: string }[] }).copySkipped?.map((x) => x.scopeId).sort()).toEqual([sealed.s, pinned.s].sort());
      }
      expect(await host.admin.getScopeRecord(staff, w.t, sealed.s)).toMatchObject({ verticalVersionId: w.v1.id });
    });

    // The way out stays open: the promote is how a sealed install is served from its data again.
    it('an acknowledged promote serves the sealed installs, copies the rest, and records the installs it named', async () => {
      const w = await world();
      const sealed = await w.install('sealed');
      const pinned = await w.install('sealed', { jurisdiction: 'eu' });
      const plain = await w.install('plain');
      const v2 = await w.push('0.2.0', 'g2');
      const ack = { ...(await w.acked(v2.id)), copySkipped: [sealed.s, pinned.s] };
      // A service token is not a person: the same acknowledgement from it is refused, with nothing changed.
      const fromToken = await w.promote(v2.id, ack, { asToken: true });
      expect(fromToken.status, await fromToken.clone().text()).toBe(403);
      expect(await host.admin.getScopeRecord(staff, w.t, sealed.s)).toMatchObject({ verticalVersionId: w.v1.id });
      const res = await w.promote(v2.id, ack);
      expect(res.status, await res.clone().text()).toBe(200);
      const body = (await res.json()) as { safetyCopies?: PromoteSafetyCopy[]; safetyCopiesSkipped?: { scopeId: string }[] };
      expect(body.safetyCopiesSkipped?.map((x) => x.scopeId).sort()).toEqual([sealed.s, pinned.s].sort());
      expect(body.safetyCopies?.map((x) => x.scopeId)).toEqual([plain.s]);
      expect(await backups.list({ tenantId: w.t, scopeId: sealed.s })).toEqual([]);
      expect(await w.forksOf(pinned.s)).toEqual([]);
      for (const { s } of [sealed, pinned, plain]) {
        expect(await host.admin.getScopeRecord(staff, w.t, s)).toMatchObject({ verticalVersionId: v2.id });
      }
      const audit = (await host.admin.auditLog(staff, {})).filter((e) => e.action === 'promoteVersion' && JSON.stringify(e.after).includes(v2.id));
      expect(audit.map((e) => (e.after as { acknowledged?: { copySkipped?: string[] } }).acknowledged?.copySkipped)).toEqual([ack.copySkipped]);
    });

    // A mark the read before the copies did not see (it answered 404) is still found by the copy, and
    // an install no person acknowledged is refused there, not skipped.
    it('an install the copy finds marked, that the acknowledgement does not name, refuses the promote', async () => {
      const w = await world();
      const sealed = await w.install('sealed');
      const v2 = await w.push('0.2.0', 'g2');
      markFails.set(sealed.s, [404]);
      const res = await w.promote(v2.id, await w.acked(v2.id));
      markFails.delete(sealed.s);
      expect(res.status, await res.clone().text()).toBe(412);
      expect(await res.json()).toMatchObject({ reason: 'pre_promote_copy_skipped', copySkipped: [{ scopeId: sealed.s }] });
      expect(await host.admin.getScopeRecord(staff, w.t, sealed.s)).toMatchObject({ verticalVersionId: w.v1.id });
    });

    it('a promote whose read of the mark fails refuses as a failed copy, and skips nothing', async () => {
      const w = await world();
      const pinned = await w.install('plain', { jurisdiction: 'eu' });
      markFails.set(pinned.s, [500, 500, 500]);
      const v2 = await w.push('0.2.0', 'g2');
      const res = await w.promote(v2.id, await w.acked(v2.id));
      expect(res.status, await res.clone().text()).toBe(412);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toMatchObject({ reason: 'pre_promote_copy_failed', scopeId: pinned.s });
      expect(body).not.toHaveProperty('safetyCopiesSkipped');
      expect(await host.admin.getScopeRecord(staff, w.t, pinned.s)).toMatchObject({ verticalVersionId: w.v1.id });
      expect(await w.forksOf(pinned.s)).toEqual([]);
      markFails.delete(pinned.s);
    });

    // The way out of that refusal: a person releasing without copies names the install, since the
    // release may be what repairs it. The audit row names only the installs in fact skipped.
    it('with `withoutCopy`, an install whose mark cannot be read is listed as skipped, and goes through when named', async () => {
      const w = await world();
      const pinned = await w.install('plain', { jurisdiction: 'eu' });
      const v2 = await w.push('0.2.0', 'g2');
      const ack = { ...(await w.acked(v2.id)), withoutCopy: true };
      markFails.set(pinned.s, [500, 500, 500]);
      const refused = await w.promote(v2.id, ack);
      expect(refused.status, await refused.clone().text()).toBe(412);
      expect(await refused.json()).toMatchObject({
        reason: 'pre_promote_copy_skipped',
        copySkipped: [{ scopeId: pinned.s, reason: 'whether its data is there could not be checked' }],
      });
      expect(await host.admin.getScopeRecord(staff, w.t, pinned.s)).toMatchObject({ verticalVersionId: w.v1.id });
      markFails.set(pinned.s, [500, 500, 500]);
      const other = scopeId.parse(ulid());
      const res = await w.promote(v2.id, { ...ack, copySkipped: [pinned.s, other] });
      markFails.delete(pinned.s);
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await host.admin.getScopeRecord(staff, w.t, pinned.s)).toMatchObject({ verticalVersionId: v2.id });
      const audit = (await host.admin.auditLog(staff, {})).filter((e) => e.action === 'promoteVersion' && JSON.stringify(e.after).includes(v2.id));
      expect(audit.map((e) => (e.after as { acknowledged?: { copySkipped?: string[] } }).acknowledged?.copySkipped)).toEqual([[pinned.s]]);
    });

    it('a transient failure of that read is asked again, and the copy is taken', async () => {
      const w = await world();
      const pinned = await w.install('plain', { jurisdiction: 'eu' });
      markFails.set(pinned.s, [503]);
      const v2 = await w.push('0.2.0', 'g2');
      const res = await w.promote(v2.id, await w.acked(v2.id));
      expect(res.status, await res.clone().text()).toBe(200);
      expect(((await res.json()) as { safetyCopies?: PromoteSafetyCopy[] }).safetyCopies?.map((x) => x.scopeId)).toEqual([pinned.s]);
    });
  });

  describe('a deployment that cannot read the mark (404, 501) holds none', () => {
    it.each([404, 501])('a snapshot and a restore go ahead when the read answers %i', async (status) => {
      const w = await world();
      const { s } = await w.install('plain');
      const v2 = await w.push('0.2.0', 'g2');
      markFails.set(s, [status]);
      const bound = await post(w, s, 'version', { versionId: v2.id, snapshot: true });
      expect(bound.status, await bound.clone().text()).toBe(200);
      expect(await w.forksOf(s)).toHaveLength(1);
      markFails.set(s, [status]);
      const restored = await post(w, s, 'restore', await host.admin.exportScope(staff, w.t, s));
      expect(restored.status, await restored.clone().text()).toBe(200);
      markFails.delete(s);
    });
  });

  describe('a restore', () => {
    it('refuses to load a dump into a sealed copy, and writes nothing', async () => {
      const w = await world();
      const { s, ref } = await w.install('sealed');
      const res = await post(w, s, 'restore', await host.admin.exportScope(staff, w.t, s));
      expect(res.status, await res.clone().text()).toBe(409);
      expect(await detailOf(res)).toContain('serves both scope classes');
      expect(isSealed(of(objects, ref).get(s))).toBe(true);
      expect(of(facets, ref).get(s)).toEqual(notes(`${s} rows`));
    });

    it('refuses to load a held backup into a sealed copy', async () => {
      const w = await world();
      const plain = await w.install('plain');
      const { s, ref } = await w.install('sealed');
      expect((await post(w, plain.s, 'backups', {})).status).toBe(201);
      const [backup] = await backups.list({ tenantId: w.t, scopeId: plain.s });
      const res = await post(w, s, `backups/${backup!.capturedAt}/restore`, { sourceScopeId: plain.s });
      expect(res.status, await res.clone().text()).toBe(409);
      expect(isSealed(of(objects, ref).get(s))).toBe(true);
    });

    it('twin: restores a scope served from its facet into the facet, and one never moved', async () => {
      const w = await world();
      const facet = await w.install('sealed');
      twoClass.add(w.stable);
      const plain = await w.install('plain');
      for (const { s } of [facet, plain]) {
        const res = await post(w, s, 'restore', await host.admin.exportScope(staff, w.t, s));
        expect(res.status, await res.clone().text()).toBe(200);
        expect(isSealed(served(w.stable, s).get(s))).toBe(false);
      }
      expect(isSealed(of(objects, w.stable).get(facet.s))).toBe(true);
      twoClass.delete(w.stable);
    });
  });

  describe('an export for a person', () => {
    it('refuses to hand over a sealed copy as the scope’s data; a facet scope and one never moved export', async () => {
      const w = await world();
      const sealed = await w.install('sealed');
      const exported = await app.request(`/tenants/${w.t}/scopes/${sealed.s}/export?full=true`, { headers: auth });
      expect(exported.status, await exported.clone().text()).toBe(409);
      twoClass.add(w.stable);
      const plain = await w.install('plain');
      for (const { s } of [sealed, plain]) {
        const res = await app.request(`/tenants/${w.t}/scopes/${s}/export?full=true`, { headers: auth });
        expect(res.status, await res.clone().text()).toBe(200);
        expect(((await res.json()) as { tables: ScopeDumpTable[] }).tables).toContainEqual(notes(`${s} rows`)[0]);
      }
      twoClass.delete(w.stable);
    });

    it('refuses a tenant export holding a sealed scope', async () => {
      const w = await world();
      await w.install('plain');
      const sealed = await w.install('sealed');
      const res = await app.request(`/tenants/${w.t}/export?full=true`, { headers: auth });
      expect(res.status, await res.clone().text()).toBe(409);
      expect(await detailOf(res)).toContain(sealed.s);
    });
  });
});
