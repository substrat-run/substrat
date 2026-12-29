import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, principalId, scopeId, substratError, tenantId, type PrincipalId, type PromoteSafetyCopy, type ScopeDumpTable, type ScopeId, type TenantId } from '@substrat-run/contracts';
import {
  ControlPlaneError,
  createR2BackupStore,
  deploymentRefFor,
  DEV_ACTOR_HEADER,
  firstBuilderAuth,
  mintPushToken,
  mintTenantToken,
  pushActorFor,
  pushTokenBuilderAuth,
  SERVICE_TOKEN_HEADER,
  stableDeploymentRefFor,
  tenantTokenAuth,
  UNSAFE_devPlatformActorAuth,
  type BuilderIdentity,
  VerticalClient,
} from '../src/index.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { fakeBucket } from './fake-r2-bucket.js';
import { heldManifest } from './held-manifest.js';

/**
 * K-79: a release that changes the database is served only after the data it migrates is copied, and
 * a copy that fails refuses it with nothing changed. `events` is the order things reached the
 * deployment: a copy's read of an install, and the serving upload that puts new code in front of it.
 */
describe('an app on an older build, met by this platform: copy before a promote, the promote, and a restore', () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const SECRET = 'copy-push-secret';
  const TENANT_SECRET = 'copy-tenant-secret';
  /** A builder sign-in as a reader hands it over, written into the request by the test. */
  const BUILDER_HEADER = 'x-test-builder';
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const { bucket, objects } = fakeBucket();
  let reads = 0;
  const backups = createR2BackupStore({ ...bucket, get: (key: string) => { reads += 1; return bucket.get(key); } });
  const scripts = new Map<string, Map<string, ScopeDumpTable[]>>();
  const at = (ref: string) => {
    if (!scripts.has(ref)) scripts.set(ref, new Map());
    return scripts.get(ref)!;
  };
  const events: string[] = [];
  /** What a read of an install throws, and the scripts that answer nobody. */
  const failing = new Map<string, Error>();
  const gone = new Set<string>();
  /** The installs whose script serves a copy marked as carried away. */
  const carriedAway = new Set<string>();
  /** Set to make the next serving upload fail, as an unreachable dispatch API does. */
  let uploadFails = false;

  /**
   * A build older than this platform, as the platform's real `VerticalClient` meets it: it answers
   * `/internal/export` with the dump as its release wrote it (plain JSON rows; a bytes cell is `{}`),
   * and loads what it is sent by the schema of that release (an array row only).
   */
  const views = new Map<string, string[]>();
  const clientFor = (ref: string) => {
    const read = (sc: string) => {
      events.push(`copy ${sc}`);
      return at(ref).get(sc) ?? [];
    };
    const real = new VerticalClient({
      platformSecret: 'secret',
      fetch: (async (url: string, init?: RequestInit) => {
        const u = new URL(url);
        if (u.pathname === '/internal/export') return Response.json(JSON.parse(JSON.stringify(read(u.searchParams.get('scopeId')!))));
        if (u.pathname === '/internal/query') {
          const body = JSON.parse(String(init!.body)) as { scopeId: string; sql: string };
          const sc = body.scopeId;
          // sqlite_master as the old build holds it: the tables, the dump's own objects, and a view it made itself.
          const dump = at(ref).get(sc) ?? [];
          const master = [
            ...dump.map((tb) => ({ type: 'table', name: tb.name, tbl_name: tb.name, sql: tb.ddl })),
            ...dump.flatMap((tb) => (tb.objects ?? []).map((o) => ({ type: o.type, name: o.name, tbl_name: tb.name, sql: o.ddl }))),
            ...(views.get(sc) ?? []).map((v) => ({ type: 'view', name: 'notes_recent', tbl_name: 'notes_recent', sql: v })),
          ];
          const rows = master.map((m, i) => [i + 1, m.type, m.name, m.tbl_name, m.sql]).filter((r) => (r[0] as number) > Number(/rowid > (\d+)/.exec(String(body.sql))?.[1] ?? 0));
          return Response.json({ columns: ['r', 'type', 'name', 'tbl_name', 'sql'], rows, truncated: false });
        }
        if (u.pathname === '/internal/restore') {
          const body = JSON.parse(String(init!.body)) as { scopeId: string; tables: ScopeDumpTable[] };
          for (const t of body.tables) for (const r of t.rows as unknown[]) if (!Array.isArray(r)) return Response.json({ error: 'rows must be arrays' }, { status: 400 });
          at(ref).set(body.scopeId, body.tables);
          return Response.json({ tables: body.tables.length, moduleObjects: { carried: [], skipped: [] } });
        }
        return new Response('no such route in an old build', { status: 404 });
      }) as unknown as typeof fetch,
    });
    return Object.assign(real, {
      wipeCarriedCopy: async () => 'unfenced',
      loadMarker: async () => 'unfenced',
      keptCopy: async () => null,
      readTombstoneTable: async () => ({ table: '_substrat_meta', columns: ['key', 'value'], rows: [] }),
    }) as unknown as VerticalClient;
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-copy-before-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, platformActorId.parse(ulid())),
      authenticateBuilder: firstBuilderAuth(pushTokenBuilderAuth(SECRET), (req) => {
        const raw = req.headers.get(BUILDER_HEADER);
        return raw ? (JSON.parse(raw) as BuilderIdentity) : null;
      }),
      deployVertical: async (ref) => {
        if (uploadFails) throw new Error('the dispatch API did not answer');
        events.push(`serve ${ref}`);
        at(ref);
      },
      fetchVerticalModules: async () => [{ name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' }],
      resolveVerticalRef: async (ref) => (gone.has(ref) ? undefined : clientFor(ref)),
      resolveVerticalVersion: async (slug, versionId) => clientFor(deploymentRefFor(slug, versionId)),
      scopeBackups: backups,
    });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    events.length = 0;
    failing.clear();
    gone.clear();
    carriedAway.clear();
    uploadFails = false;
  });

  const table = (note: string): ScopeDumpTable[] => [{ name: 'notes', ddl: 'CREATE TABLE notes(body TEXT)', columns: ['body'], rows: [[note]] }];

  /** A team with a private app served on prod at migration digest `g1`. */
  const world = async () => {
    const pin = `copy-${ulid().slice(-8).toLowerCase()}`;
    const t = tenantId.parse(ulid());
    const home = t;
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
    const promote = (versionId: string, acknowledge?: object, headers: Record<string, string> = auth) =>
      app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ versionId, ...(acknowledge ? { acknowledge } : {}) }),
      });
    /** The migration acknowledgement a person gives, with the review it answers. */
    const acked = async (versionId: string) => {
      const base = (await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId;
      const res = await app.request(`/verticals/${encodeURIComponent(slug)}/versions/${versionId}/migrations?base=${base}`, { headers: auth });
      return { migrationChange: true, review: ((await res.json()) as { review: object }).review };
    };
    expect((await promote(v1.id)).status).toBe(200);
    const install = async (opts: { jurisdiction?: 'eu'; note?: string; team?: TenantId } = {}): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      const t = opts.team ?? home;
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, ...(opts.jurisdiction ? { jurisdiction: opts.jurisdiction } : {}) });
      await host.admin.activateScope(staff, t, s);
      await host.admin.bindScopeVersion(staff, t, s, v1.id);
      at(stable).set(s, table(opts.note ?? 'before'));
      return s;
    };
    /** Another team, with an install of this app on the script it serves from. */
    const elsewhere = async () => {
      const team = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: team, slug: `other-${team.toLowerCase()}`, name: 'other' });
      return { team, s: await install({ team, note: 'theirs' }) };
    };
    const prod = async () => (await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')!;
    return { t, slug, stable, v1, push, promote, acked, install, elsewhere, prod };
  };
  type World = Awaited<ReturnType<typeof world>>;
  const backupsOf = (t: TenantId, s: ScopeId) => backups.list({ tenantId: t, scopeId: s });
  const recordOf = async (w: World, versionId: string) =>
    (await host.admin.auditLog(staff, {})).filter((e) => e.action === 'promoteVersion' && JSON.stringify(e.after).includes(versionId));


  const index = { type: 'index' as const, name: 'notes_body', ddl: 'CREATE INDEX notes_body ON notes (body)' };
  const refusing = { type: 'trigger' as const, name: 'notes_keep', ddl: "CREATE TRIGGER notes_keep BEFORE DELETE ON notes BEGIN SELECT RAISE(ABORT, 'kept'); END" };
  const note = (extra: object) => [{ name: 'notes', ddl: 'CREATE TABLE notes(body TEXT)', columns: ['body'], rows: [['one'], [null], ['t\u00e4xt']], ...extra }];
  // What each release wrote: the one before this (indexes and triggers beside the table), and one from before `objects`.
  const dumps: [string, ScopeDumpTable[]][] = [
    ['as the release before this one writes it', note({ objects: [index] }) as ScopeDumpTable[]],
    ['from before dumps carried `objects` (0.176.0)', note({}) as ScopeDumpTable[]],
    ['with a trigger that only refuses', note({ objects: [index, refusing] }) as ScopeDumpTable[]],
    ['with a view its own migrations made', note({ objects: [index] }) as ScopeDumpTable[], true],
  ] as [string, ScopeDumpTable[], boolean?][];

  it.each(dumps)('no bytes, %s: the copy before a migrating promote, the promote and a restore of the copy all pass', async (_what, dump, view) => {
    const w = await world();
    const s = await w.install();
    at(w.stable).set(s, structuredClone(dump));
    if (view) views.set(s, ['CREATE VIEW notes_recent AS SELECT body, count(*) AS n FROM notes GROUP BY body']);
    const v2 = await w.push('0.2.0', 'g2');
    const res = await w.promote(v2.id, await w.acked(v2.id));
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await w.prod()).versionId).toBe(v2.id);
    const [copy, ...more] = await backupsOf(w.t, s);
    expect(more).toEqual([]);
    expect((await (await backups.get(copy!))!.entry(0)).tables[0]!.rows).toEqual(dump[0]!.rows);
    // The data is lost on the app; the stored copy puts it back.
    at(w.stable).set(s, []);
    const restored = await app.request(`/tenants/${w.t}/scopes/${s}/backups/${copy!.capturedAt}/restore`, { method: 'POST', headers: auth });
    expect(restored.status, await restored.clone().text()).toBe(200);
    expect(at(w.stable).get(s)![0]).toMatchObject({ name: 'notes', rows: dump[0]!.rows });
  });

  it('bytes read by an older build arrive as {}: the copy is refused by name, nothing changes, and withoutCopy goes on', async () => {
    const w = await world();
    const s = await w.install();
    at(w.stable).set(s, [{ name: 'files', ddl: 'CREATE TABLE files(body)', columns: ['body'], rows: [['a'], [{}]] }] as ScopeDumpTable[]);
    const v2 = await w.push('0.2.0', 'g2');
    const ack = await w.acked(v2.id);
    const refused = await w.promote(v2.id, ack);
    expect(refused.status).toBe(412);
    expect(await refused.text()).toContain('holds bytes, and the version of the app that runs was built before a copy could carry them');
    expect((await w.prod()).versionId).toBe(w.v1.id);
    expect(await backupsOf(w.t, s)).toEqual([]);
    expect((await w.promote(v2.id, { ...ack, withoutCopy: true })).status).toBe(200);
  });
});
