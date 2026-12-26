import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { carriedAwayDump, metaValueIn, ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type PromoteSafetyCopy, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import {
  createR2BackupStore,
  deploymentRefFor,
  DEV_ACTOR_HEADER,
  stableDeploymentRefFor,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { fakeBucket } from './fake-r2-bucket.js';
import { heldManifest } from './held-manifest.js';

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

  const clientFor = (ref: string) =>
    ({
      exportScope: async (sc: string) => read(ref, sc),
      exportScopeStamped: async (sc: string) => ({ tables: read(ref, sc), loadStamp: null, revision: null }),
      snapshotScope: async ({ sourceScopeId, newScopeId }: { sourceScopeId: string; newScopeId: string }) => {
        const tables = read(ref, sourceScopeId);
        of(objects, ref).set(newScopeId, structuredClone(tables));
        return { tables: tables.length };
      },
      restoreScope: async (_t: string, sc: string, tables: ScopeDumpTable[]) => {
        served(ref, sc).set(sc, tables);
        return { tables: tables.length };
      },
      readTombstoneTable: async (sc: string) => {
        const meta = read(ref, sc).find((t) => t.name === '_substrat_meta');
        return { table: '_substrat_meta', columns: meta?.columns ?? ['key', 'value'], rows: meta?.rows ?? [] };
      },
      wipeCarriedCopy: async () => 'unfenced',
      loadMarker: async () => 'unfenced',
      keptCopy: async () => null,
      deleteScope: async () => undefined,
    }) as unknown as VerticalClient;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-sealed-source-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async () => undefined,
      fetchVerticalModules: async () => [{ name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' }],
      resolveVerticalRef: async (ref) => clientFor(ref),
      resolveVerticalVersion: async (slug, versionId) => clientFor(deploymentRefFor(slug, versionId)),
      scopeBackups: backups,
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
    const promote = (versionId: string, acknowledge?: object) =>
      app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
        method: 'POST', headers: auth, body: JSON.stringify({ versionId, ...(acknowledge ? { acknowledge } : {}) }),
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
      expect(await detailOf(res)).toContain('carried to another script');
      const after = await host.admin.getScopeRecord(staff, w.t, s);
      expect(after?.servingRef ?? null).toBeNull();
      expect(after?.verticalVersionId).toBe(w.v1.id);
      expect(of(objects, w.stable).has(s)).toBe(false);
      expect(of(facets, ref).get(s)).toEqual(notes(`${s} rows`));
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

  describe('a backup or a snapshot', () => {
    it('refuses to store a backup of a sealed copy', async () => {
      const w = await world();
      const { s } = await w.install('sealed');
      const res = await post(w, s, 'backups', {});
      expect(res.status, await res.clone().text()).toBe(412);
      expect(await detailOf(res)).toContain('carried to another script');
      expect(await backups.list({ tenantId: w.t, scopeId: s })).toEqual([]);
    });

    it('refuses a snapshot of a sealed copy, and keeps no fork', async () => {
      const w = await world();
      const { s } = await w.install('sealed');
      const v2 = await w.push('0.2.0', 'g2');
      const res = await post(w, s, 'version', { versionId: v2.id, snapshot: true });
      expect(res.status, await res.clone().text()).toBe(412);
      expect(await detailOf(res)).toContain('carried to another script');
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

    // K-79: the repair of a sealed install is a promote of the version that serves both classes
    // again. Its copy cannot be taken from the sealed copy, and refusing it would block the repair.
    it('a promote skips the safety copy of a sealed install, says so, and still copies the rest', async () => {
      const w = await world();
      const sealed = await w.install('sealed');
      const pinned = await w.install('sealed', { jurisdiction: 'eu' });
      const plain = await w.install('plain');
      const v2 = await w.push('0.2.0', 'g2');
      const res = await w.promote(v2.id, await w.acked(v2.id));
      expect(res.status, await res.clone().text()).toBe(200);
      const body = (await res.json()) as {
        safetyCopies?: PromoteSafetyCopy[];
        safetyCopiesSkipped?: { scopeId: string; reason: string }[];
      };
      expect(body.safetyCopiesSkipped?.map((x) => x.scopeId).sort()).toEqual([sealed.s, pinned.s].sort());
      for (const skipped of body.safetyCopiesSkipped ?? []) expect(skipped.reason).toContain('carried to another script');
      expect(body.safetyCopies?.map((x) => x.scopeId)).toEqual([plain.s]);
      expect(await backups.list({ tenantId: w.t, scopeId: sealed.s })).toEqual([]);
      expect(await w.forksOf(pinned.s)).toEqual([]);
      for (const { s } of [sealed, pinned, plain]) {
        expect(await host.admin.getScopeRecord(staff, w.t, s)).toMatchObject({ verticalVersionId: v2.id });
      }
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
  });
});
