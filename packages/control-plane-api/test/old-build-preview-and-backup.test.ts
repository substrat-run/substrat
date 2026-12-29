import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeBackup, type ScopeDumpTable, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { createControlPlaneApi, createR2BackupStore, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, VerticalClient } from '../src/index.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';
import { fakeBucket } from './fake-r2-bucket.js';

/**
 * An app on a build older than this platform, met by the platform's real `VerticalClient`: a preview
 * (a fork of its data into the version under test) and the backup an archived app's reap takes, then
 * restored. The old build answers dumps as its release wrote them, in plain JSON: a bytes cell is
 * `{}`, a build from before `objects` writes none, one before pages (`export-page`) has no such route.
 */
const index = { type: 'index' as const, name: 'notes_body', ddl: 'CREATE INDEX notes_body ON notes (body)' };
const refusing = { type: 'trigger' as const, name: 'notes_keep', ddl: "CREATE TRIGGER notes_keep BEFORE DELETE ON notes BEGIN SELECT RAISE(ABORT, 'kept'); END" };
const note = (extra: object) => [{ name: 'notes', ddl: 'CREATE TABLE notes(body TEXT)', columns: ['body'], rows: [['one'], [null], ['t\u00e4xt']], ...extra }] as ScopeDumpTable[];
/** [what, the dump the old build writes, whether that build serves pages]. */
const builds: [string, ScopeDumpTable[], boolean, boolean?][] = [
  ['as the release before this one writes it (objects, pages)', note({ objects: [index] }), true],
  ['from before dumps carried `objects`, and before pages', note({}), false],
  ['with a trigger that only refuses', note({ objects: [index, refusing] }), true],
  ['with a view its own migrations made', note({ objects: [index] }), true, true],
];

describe('an app on an older build: preview and the backup of an archived app', () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const { bucket } = fakeBucket();
  const store = createR2BackupStore(bucket);
  /** What each scope holds in the old build, and what was staged into it (a preview's copy). */
  const data = new Map<string, ScopeDumpTable[]>();
  const staged = new Map<string, ScopeDumpTable[]>();
  const views = new Map<string, string[]>();
  let pages = true;
  const t = tenantId.parse(ulid());
  let versionId: string;

  const oldBuild = new VerticalClient({
    platformSecret: 'secret',
    fetch: (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, any>) : {};
      const sc = u.searchParams.get('scopeId') ?? (body.scopeId as string);
      const asJson = (v: unknown) => Response.json(JSON.parse(JSON.stringify(v)));
      switch (u.pathname) {
        case '/internal/export': return asJson(data.get(sc) ?? []);
        case '/internal/export-page': return pages ? asJson({ tables: data.get(sc) ?? [], next: null, loadStamp: null, revision: 'r1' }) : new Response('no route', { status: 404 });
        case '/internal/stage': staged.set(`${sc}/${body.stageId}`, body.tables); return Response.json({ staged: true });
        case '/internal/restore-staged': data.set(sc, staged.get(`${sc}/${body.stageId}`) ?? []); return Response.json({ tables: 1, moduleObjects: { carried: [], skipped: [] } });
        case '/internal/restore':
          for (const tb of body.tables as ScopeDumpTable[]) for (const r of tb.rows as unknown[]) if (!Array.isArray(r)) return Response.json({ error: 'rows must be arrays' }, { status: 400 });
          data.set(sc, body.tables);
          return Response.json({ tables: body.tables.length, moduleObjects: { carried: [], skipped: [] } });
        case '/internal/query': {
          // sqlite_master as the old build holds it: the tables, the dump's own objects, and a view it made itself.
          const dump = data.get(sc) ?? [];
          const master = [
            ...dump.map((tb) => ({ type: 'table', name: tb.name, tbl_name: tb.name, sql: tb.ddl })),
            ...dump.flatMap((tb) => (tb.objects ?? []).map((o) => ({ type: o.type, name: o.name, tbl_name: tb.name, sql: o.ddl }))),
            ...(views.get(sc) ?? []).map((v) => ({ type: 'view', name: 'notes_recent', tbl_name: 'notes_recent', sql: v })),
          ];
          const rows = master.map((m, i) => [i + 1, m.type, m.name, m.tbl_name, m.sql]).filter((r) => (r[0] as number) > Number(/rowid > (\d+)/.exec(String(body.sql))?.[1] ?? 0));
          return Response.json({ columns: ['r', 'type', 'name', 'tbl_name', 'sql'], rows, truncated: false });
        }
        case '/internal/delete': data.delete(sc); return Response.json({ deleted: true });
        default: return new Response('no such route in an old build', { status: 404 });
      }
    }) as unknown as typeof fetch,
  });
  const vertical = Object.assign(oldBuild, {
    listMembers: async () => ({ roles: [], members: [], invites: [] }),
    deleteScope: async ({ scopeId: s }: { scopeId: string }) => void data.delete(s),
    ...NO_SERVICE_ACCOUNTS,
  }) as unknown as VerticalClient;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-old-build-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { desk: vertical },
      scopeBackups: store,
      platformBaseDomains: ['global.substrat.run'],
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
    await host.admin.registerVertical(staff, { slug: 'desk', name: 'desk', source: 'cli', ownerTenant: t });
    versionId = ulid();
    await host.admin.publishVersion(staff, { id: versionId, verticalSlug: 'desk', version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null });
    await host.admin.admitVersion(staff, versionId);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const install = async (dump: ScopeDumpTable[], servesPages: boolean, bound = false, view = false): Promise<ScopeId> => {
    pages = servesPages;
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'desk' });
    await host.admin.activateScope(staff, t, s);
    await host.admin.bindScopeVersion(staff, t, s, versionId);
    if (bound) await host.admin.bindHostname(staff, { hostname: `desk-${s.toLowerCase()}.global.substrat.run`, tenantId: t, scopeId: s, surface: 'app', region: null, canonical: true });
    data.set(s, structuredClone(dump));
    if (view) views.set(s, ['CREATE VIEW notes_recent AS SELECT body, count(*) AS n FROM notes GROUP BY body']);
    return s;
  };

  it.each(builds)('a preview of an app %s forks its data into the version under test', async (_what, dump, servesPages, view) => {
    const prod = await install(dump, servesPages, true, view);
    const res = await app.request('/verticals/desk/previews', { method: 'POST', headers: auth, body: JSON.stringify({ tag: `pr-${prod.slice(-6).toLowerCase()}`, versionId, sourceScopeId: prod }) });
    expect(res.status, await res.clone().text()).toBe(201);
    const preview = (await host.admin.listScopes(staff, { tenantId: t, vertical: 'desk' })).find((s) => s.forkedFrom === prod && s.kind === 'preview')!;
    expect(preview).toBeDefined();
    expect(data.get(preview.id)![0]).toMatchObject({ name: 'notes', rows: dump[0]!.rows });
  });

  it.each(builds)('an archived app %s is backed up by a reap and the copy reads and restores', async (_what, dump, servesPages, view) => {
    const s = await install(dump, servesPages, false, view);
    await host.admin.archiveScope(staff, t, s);
    const made = await app.request(`/tenants/${t}/scopes/${s}/backups`, { method: 'POST', headers: auth });
    expect(made.status, await made.clone().text()).toBe(201);
    const copy = (await made.json()) as ScopeBackup;
    expect((await (await store.get(copy))!.entry(0)).tables[0]!.rows).toEqual(dump[0]!.rows);
    const reaped = await app.request(`/tenants/${t}/scopes/${s}/reap`, { method: 'POST', headers: auth, body: JSON.stringify({}) });
    expect(reaped.status, await reaped.clone().text()).toBe(200);
    const listed = await store.list({ tenantId: t, scopeId: s });
    expect(listed.length).toBeGreaterThan(0);
    // The data is gone from the app; the newest copy puts it back.
    data.delete(s);
    const restored = await app.request(`/tenants/${t}/scopes/${s}/backups/${listed[0]!.capturedAt}/restore`, { method: 'POST', headers: auth });
    expect(restored.status, await restored.clone().text()).toBe(200);
    expect(data.get(s)![0]).toMatchObject({ name: 'notes', rows: dump[0]!.rows });
  });
});
