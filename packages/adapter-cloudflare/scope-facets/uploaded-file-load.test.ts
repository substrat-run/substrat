/**
 * A file uploaded to POST /scopes/:id/restore, of every age, through the control plane's real route and the app's real
 * platform routes: one that names none of the app's indexes, triggers and views loads and says what was not put back,
 * a held backup or a copy that cannot name them is still refused.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { Hono } from 'hono';
import { expect, it, describe } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId, SUPERVISOR_SIGNED_PLATFORM_VAR, type ScopeId } from '@substrat-run/contracts';
import { importWireSigningKey, recordWireVerifiedCaller, signWireEnvelope } from '@substrat-run/contracts/wire-signing';
import { ulid } from '@substrat-run/kernel';
import { mountPlatformSurface } from '@substrat-run/vertical-host';
import { CloudflareScopeHost } from '../src/host.js';
import { createControlPlaneApi, createR2BackupStore, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, VerticalClient } from '@substrat-run/control-plane-api';
import { fakeBucket } from '../../control-plane-api/test/fake-r2-bucket.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import { SIGNED_RELAY_AUDIENCE, type SignedRelayEnv } from './fixture/worker.js';

const e = env as unknown as SignedRelayEnv & { SCOPE: DurableObjectNamespace; OBJECT_SCOPE: DurableObjectNamespace };
const SECRET = 'secret';
const owner = principalId.parse(ulid());
const hostOf = (scope: DurableObjectNamespace, supervisedScope?: DurableObjectNamespace) => {
  const h = new CloudflareScopeHost({ scope, permissions, ...(supervisedScope ? { supervisedScope } : {}) });
  for (const m of MODULES) h.registerModule(m);
  return h;
};
/** The control plane's own client, through the app's real platform routes; `signedAs` signs each call as the control plane does. */
const clientOf = (host: CloudflareScopeHost, t: string, signedOn: boolean) => {
  const app = new Hono<{ Bindings: Record<string, string> }>();
  mountPlatformSurface(app, { platformSecret: () => SECRET, hostFor: () => host as never, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY } as never);
  return new VerticalClient({
    platformSecret: SECRET,
    fetch: (async (url: string, init: RequestInit = {}) => {
      const u = new URL(url);
      const method = (init.method ?? 'GET') as 'GET' | 'POST';
      const body = (init.body as string | undefined) ?? '';
      const target = u.pathname + u.search;
      const parsed = body ? (JSON.parse(body) as Record<string, string>) : {};
      const s = u.searchParams.get('scopeId') ?? parsed.scopeId ?? parsed.newScopeId!;
      const headers = new Headers(init.headers);
      if (signedOn) {
        const issued = await signWireEnvelope(await importWireSigningKey(e.SIGNED_PLATFORM_PRIVATE), {
          iss: 'platform', kind: 'call', aud: SIGNED_RELAY_AUDIENCE, tenantId: t, scopeId: s, actor: 'platform' as const, method, target, body,
        });
        const { WIRE_ENVELOPE_HEADER, WIRE_SIGNATURE_HEADER } = await import('@substrat-run/contracts/wire-signing');
        headers.set(WIRE_ENVELOPE_HEADER, issued.header);
        headers.set(WIRE_SIGNATURE_HEADER, issued.signature);
      }
      const req = new Request(url, { method, headers, ...(body ? { body } : {}) });
      if (signedOn) recordWireVerifiedCaller(req, { iss: 'platform', actor: 'platform' } as never);
      return app.fetch(req, { PLATFORM_SECRET: SECRET, ...(signedOn ? { [SUPERVISOR_SIGNED_PLATFORM_VAR]: 'on' } : {}) });
    }) as unknown as typeof fetch,
  });
};


type T = { name: string; ddl: string; columns: string[]; rows: unknown; objects?: { type: string }[]; objectKinds?: string[] };
const spine = (n: string) => n.startsWith('_substrat_');
const staff = platformActorId.parse(ulid());
const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
const TABLES = ['CREATE TABLE zz_notes (id TEXT PRIMARY KEY, body TEXT)', 'CREATE TABLE zz_tasks (id TEXT PRIMARY KEY, code TEXT, n INTEGER)', "INSERT INTO zz_notes VALUES ('n1', 'hello')", "INSERT INTO zz_tasks VALUES ('t1','c1',1),('t2','c2',0)"];
const INDEXES = ['CREATE INDEX zz_n ON zz_tasks (n)', 'CREATE UNIQUE INDEX zz_code ON zz_tasks (code)'];
const VIEW = ['CREATE VIEW zz_open AS SELECT id FROM zz_tasks WHERE n > 0'];
const strip = (x: unknown): unknown => Array.isArray(x) ? x.map(strip) : x && typeof x === 'object'
  ? Object.fromEntries(Object.entries(x).filter(([k]) => k !== 'objects' && k !== 'objectKinds').map(([k, v]) => [k, strip(v)])) : x;

describe('a file of every age through the real restore route', () => {
  const world = async (sql: string[], opts: { oldExport?: boolean; signed?: boolean } = {}) => {
    const t = tenantId.parse(ulid());
    const NS = opts.signed ? e.SIGNED_MOVE_OBJECT_SCOPE : e.OBJECT_SCOPE;
    const app = opts.signed ? hostOf(NS, e.SIGNED_MOVE_SCOPE) : hostOf(NS);
    const client = clientOf(app, t, opts.signed === true);
    if (opts.oldExport) {
      // An app on a build from before exports carried objects: its answers have none.
      const c = client as unknown as { getInternalResponse: (...a: unknown[]) => Promise<Response> };
      const options = (client as unknown as { options: { fetch: typeof fetch } }).options;
      const real = options.fetch;
      options.fetch = (async (u: string, init?: RequestInit) => {
        const res = await real(u, init);
        if (!String(u).includes('/internal/export') || !res.ok) return res;
        return new Response(JSON.stringify(strip(await res.json())), { status: res.status, headers: res.headers });
      }) as never; void c;
    }
    const cp = new CloudflareScopeHost({ scope: (e as unknown as Record<string, DurableObjectNamespace>).DIRECTORY_SCOPE!, controlPlane: (e as unknown as Record<string, DurableObjectNamespace>).FACET_DIRECTORY! } as never);
    const slug = `upload-${ulid().toLowerCase()}`;
    const { bucket, objects: held } = fakeBucket();
    const api = createControlPlaneApi({ host: cp, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { [slug]: client }, scopeBackups: createR2BackupStore(bucket as never) } as never);
    await cp.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
    const scope = async (stmts: string[], forkedFrom?: string) => {
      const s = scopeId.parse(ulid());
      await cp.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, ...(forkedFrom ? { forkedFrom } : {}) } as never);
      await cp.admin.activateScope(staff, t, s);
      await app.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
      await runInDurableObject(NS.get(NS.idFromName(s)), async (_i, state) => { for (const q of stmts) state.storage.sql.exec(q); });
      return s;
    };
    const s = await scope(sql);
    const q = async (stmt: string, at = s) => (await client.queryScope(at, { sql: stmt } as never)).rows;
    const objects = async (at = s) => (await q("SELECT name FROM sqlite_master WHERE type IN ('index','view','trigger') AND name GLOB 'zz_*' ORDER BY name", at)).map((r) => r[0]);
    const exported = async (full = true) => {
      const r = await api.request(`/tenants/${t}/scopes/${s}/export${full ? '?full=true' : ''}`, { headers: auth });
      const j = await r.json(); if (r.status !== 200) throw new Error('export: ' + JSON.stringify(j));
      return j as { tables: T[] } & Record<string, unknown>;
    };
    const post = async (path: string, body: unknown) => {
      const res = await api.request(`/tenants/${t}/scopes/${path}`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
      return { status: res.status, body: (await res.json()) as Record<string, { lacking: string[]; reason?: string }> };
    };
    const restore = (file: unknown, at = s) => post(`${at}/restore`, file);
    return { s, scope, q, objects, exported, restore, post, held, client, app, t };
  };
  /** A file from before exports carried objects: neither `objects` nor `objectKinds` on any table. */
  const old = async (d: { tables: T[] }) => strip(d) as { tables: T[] };
  const zz = (r: { body: Record<string, { lacking: string[] }> }) => (r.body.schemaRecord?.lacking ?? []).filter((n) => / zz_/.test(n)).sort();

  for (const signed of [false, true]) {
    it(`an old file, the app with no index (signed ${signed}): loads, nothing lost`, async () => {
      const w = await world(TABLES, { signed });
      const file = await old(await w.exported());
      expect(file.tables.some((x) => 'objects' in x || 'objectKinds' in x)).toBe(false);
      const r = await w.restore(file);
      expect(r, JSON.stringify(r)).toMatchObject({ status: 200 });
      expect(await w.q('SELECT count(*) FROM zz_tasks')).toEqual([[2]]);
      expect(zz(r)).toEqual([]);
    });
    it(`the same with indexes and a view (signed ${signed}): loads, names what was not put back`, async () => {
      const w = await world([...TABLES, ...INDEXES, ...VIEW], { signed });
      expect(await w.objects()).toEqual(['zz_code', 'zz_n', 'zz_open']);
      const r = await w.restore(await old(await w.exported()));
      expect(r, JSON.stringify(r)).toMatchObject({ status: 200 });
      expect(zz(r).join()).toBe("index zz_n,unique index zz_code,view zz_open");
      expect(await w.objects()).toEqual([]);
    });
  }
  for (const oldExport of [false, true]) {
    it(`today's export of a healthy app, full into the same and a new scope, masked into a copy (older app: ${oldExport}): no reason, all there`, async () => {
      const w = await world([...TABLES, ...INDEXES, ...VIEW], { oldExport });
      const files = [await w.exported(true), await w.exported(false)];
      expect(JSON.stringify(files[1]!.tables.map(({ rows: _, ...x }) => x))).not.toContain('CREATE UNIQUE INDEX');
      expect(files[1]!.tables.some((x) => 'objects' in x || 'objectKinds' in x)).toBe(false);
      const full = await w.restore(files[0]);
      expect(full, JSON.stringify(full)).toMatchObject({ status: 200 });
      expect(full.body.schemaRecord?.reason).toBeUndefined();
      expect(await w.objects()).toEqual(['zz_code', 'zz_n', 'zz_open']);
      // A masked file does not go back over the app itself.
      expect(await w.restore(files[1])).toMatchObject({ status: 422 });
      const copy = await w.scope([...TABLES, ...INDEXES, ...VIEW], w.s);
      const masked = await w.restore(files[1], copy);
      expect(masked, JSON.stringify(masked)).toMatchObject({ status: 200 });
      expect(zz(masked).join()).toBe('index zz_n,unique index zz_code,view zz_open');
      const n = await w.scope([]);
      const r = await w.restore(files[0], n);
      expect(r, JSON.stringify(r)).toMatchObject({ status: 200 });
      expect(r.body.schemaRecord?.reason).toBeUndefined();
      expect(await w.objects(n)).toEqual(['zz_code', 'zz_n', 'zz_open']);
    });
  }
  it('a full file with objects and no kinds, and a view: loads and names the view alone', async () => {
    const w = await world([...TABLES, ...INDEXES, ...VIEW]);
    const d = await w.exported();
    const r = await w.restore({ ...d, tables: d.tables.map(({ objectKinds: _, objects, ...x }) => ({ ...x, ...(objects ? { objects: objects.filter((o) => o.type !== 'view') } : {}) })) });
    expect(r, JSON.stringify(r)).toMatchObject({ status: 200 });
    expect(zz(r)).toEqual(['view zz_open']);
    expect(await w.objects()).toEqual(['zz_code', 'zz_n']);
  });
  it('a mixed file, and one naming a trigger that writes, are refused with nothing changed', async () => {
    const w = await world([...TABLES, ...INDEXES]);
    const d = await w.exported();
    const mixed = await w.restore({ ...d, tables: d.tables.map(({ objects, objectKinds, ...x }) => (x.name === 'zz_tasks' || spine(x.name) ? x : { ...x, objects, objectKinds })) });
    expect([412, 422]).toContain(mixed.status); expect(JSON.stringify(mixed.body)).toContain('zz_tasks');
    expect(await w.objects()).toEqual(['zz_code', 'zz_n']);
    const w2 = await world([...TABLES, 'CREATE TRIGGER zz_w AFTER INSERT ON zz_notes BEGIN INSERT INTO zz_tasks VALUES (new.id, new.id, 1); END']);
    const r = await w2.restore(await w2.exported());
    expect([412, 422]).toContain(r.status); expect(JSON.stringify(r.body)).toContain("cannot put back"); expect(JSON.stringify(r.body)).toContain('zz_w');
    expect(await w2.objects()).toEqual(['zz_w']);
  });
  it('a held backup that cannot name the indexes still asks staff; the same content uploaded does not', async () => {
    const w = await world([...TABLES, ...INDEXES]);
    const file = await old(await w.exported());
    const taken = await w.post(`${w.s}/backups`, {});
    expect(taken.status, JSON.stringify(taken)).toBeLessThan(300);
    const at = (taken.body as unknown as { capturedAt: string }).capturedAt;
    for (const o of w.held.values()) o.body = JSON.stringify(strip(JSON.parse(o.body as string)));
    const refused = await w.post(`${w.s}/backups/${at}/restore`, {});
    expect([412, 422], JSON.stringify(refused)).toContain(refused.status);
    expect(JSON.stringify(refused.body)).toContain('does not say which indexes');
    expect(await w.objects()).toEqual(['zz_code', 'zz_n']);
    const accepted = await w.post(`${w.s}/backups/${at}/restore`, { acceptSchemaLoss: { reason: 'checked by hand' } });
    expect(accepted.status, JSON.stringify(accepted)).toBe(200);
    expect(accepted.body.schemaRecord?.reason).toBe('checked by hand');
    expect((await w.restore(file)).status).toBe(200);
  });
  it('a copy, a move and a preview of an app that cannot name its indexes are still refused, with the source whole', async () => {
    const w = await world([...TABLES, ...INDEXES]);
    const bare = strip(await w.client.exportScope(w.s)) as never;
    const other = clientOf(hostOf(e.OBJECT_SCOPE), w.t, false);
    for (const opts of [{ sourceScopeId: w.s, exact: true, loadStamp: ulid() }, { sourceScopeId: w.s, exact: true, markCopy: { kind: 'preview', forkedFrom: w.s } }, { sourceScopeId: w.s }]) {
      const to = scopeId.parse(ulid());
      await expect(async () => other.restoreScope(w.t, to, bare, opts as never)).rejects.toThrow(/does not say which indexes, triggers and views/);
    }
    expect(await w.objects()).toEqual(['zz_code', 'zz_n']);
    expect(await w.q('SELECT count(*) FROM zz_tasks')).toEqual([[2]]);
  });
});
