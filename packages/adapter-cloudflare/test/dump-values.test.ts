import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { platformActorId, roleDefinition, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { DUMP_VALUES_READS, DUMP_VALUES_ROWS, DUMP_VALUES_SCHEMA } from '@substrat-run/contract-tests';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { createControlPlaneApi, createR2BackupStore, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, VerticalClient } from '@substrat-run/control-plane-api';
import { transferScope } from '../../control-plane-api/dist/vertical-client.js';
import { mountPlatformSurface } from '@substrat-run/vertical-host';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * Every kind of value SQLite stores, through each way a scope leaves its deployment and comes back:
 * what runs between is the platform's client, the deployment's own `/internal` routes, the backup store
 * and the scope objects. A move to another script (a class change, an adopt, a preview's push and its
 * rollback) is one `transferScope`. The copies made inside one host are `dumpValuesContractSuite`'s.
 */
const SECRET = 'dump-values-platform-secret';
type TestStub = { testSql(query: string, ...bindings: unknown[]): Promise<Record<string, unknown>[]> };

describe('every value a scope stores crosses to the platform and back', () => {
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  const owner = roleDefinition.parse({ key: 'owner', permissions: ['values:own'], source: 'vertical' });
  const spaces = { v1: env.PC_V1_SCOPE, v2: env.PC_V2_SCOPE };
  type Space = keyof typeof spaces;
  let hosts: Record<Space, CloudflareScopeHost>;
  let clients: Record<Space, VerticalClient>;
  let api: ReturnType<typeof createControlPlaneApi>;
  const paths: string[] = [];
  /** The pages a deployment serves (its own size unless set), and what runs after one that is not the last. */
  let pageBytes: number | undefined;
  let afterPage: ((next: string) => Promise<void>) | undefined;

  const sql = (space: Space, id: ScopeId, query: string) =>
    (spaces[space].get(spaces[space].idFromName(id)) as unknown as TestStub).testSql(query);
  const read = (space: Space, id: ScopeId) => Promise.all(DUMP_VALUES_READS.map((q) => sql(space, id, q)));

  const clientOver = (whole: CloudflareScopeHost) => {
    const host = Object.assign(Object.create(whole) as CloudflareScopeHost, {
      exportScopePageLocal: async (...[id, at, opts]: Parameters<CloudflareScopeHost['exportScopePageLocal']>) => {
        const page = await whole.exportScopePageLocal(id, at, { ...opts, ...(pageBytes === undefined ? {} : { maxBytes: pageBytes }) });
        if (page.next !== null) await afterPage?.(page.next);
        return page;
      },
    });
    const app = new Hono<{ Bindings: object }>();
    mountPlatformSurface(app, { platformSecret: () => SECRET, hostFor: () => host, roles: [owner], ownerRoleKey: owner.key });
    return new VerticalClient({
      platformSecret: SECRET,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input, init);
        paths.push(new URL(req.url).pathname);
        return app.fetch(req, {});
      }) as typeof fetch,
    });
  };

  beforeAll(async () => {
    await warmControlPlane(env.PC_CONTROL_PLANE);
    const hostOf = (scope: DurableObjectNamespace) =>
      new CloudflareScopeHost({ scope, controlPlane: env.PC_CONTROL_PLANE, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
    hosts = { v1: hostOf(spaces.v1), v2: hostOf(spaces.v2) };
    clients = { v1: clientOver(hosts.v1), v2: clientOver(hosts.v2) };
    await hosts.v1.admin.createTenant(staff, { id: t, slug: `values-${ulid().toLowerCase()}`, name: 'Values' });
    const held = new Map<string, { body: string; customMetadata?: Record<string, string> }>();
    const bucket = {
      put: async (key: string, body: string, o?: { customMetadata?: Record<string, string> }) => void held.set(key, { body, ...o }),
      get: async (key: string) => (held.has(key) ? { text: async () => held.get(key)!.body } : null),
      delete: async (keys: string | string[]) => [keys].flat().forEach((key) => held.delete(key)),
      list: async ({ prefix }: { prefix: string }) => ({
        objects: [...held.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, o]) => ({ key, size: o.body.length, customMetadata: o.customMetadata })),
        truncated: false,
      }),
    };
    api = createControlPlaneApi({ host: hosts.v1, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { values: clients.v1 }, scopeBackups: createR2BackupStore(bucket as never) });
  });

  const seeded = async (): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await hosts.v1.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'values' });
    await hosts.v1.admin.activateScope(staff, t, s);
    for (const statement of [...DUMP_VALUES_SCHEMA, ...DUMP_VALUES_ROWS]) await sql('v1', s, statement);
    return s;
  };
  const emptied = async (s: ScopeId) => {
    for (const table of ['val_items', 'val_keyed']) await sql('v1', s, `DELETE FROM ${table}`);
  };
  const post = async (path: string, body: unknown = {}) => {
    const res = await api.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    return res.json() as Promise<Record<string, unknown>>;
  };

  it.each<[string, (s: ScopeId) => Promise<void>]>([
    ['a full export, restored', async (s) => {
      const dump = await (await api.request(`/tenants/${t}/scopes/${s}/export?full=true`, { headers })).json();
      await emptied(s);
      await post(`/tenants/${t}/scopes/${s}/restore`, dump);
    }],
    ['a stored backup, restored', async (s) => {
      const { capturedAt } = (await post(`/tenants/${t}/scopes/${s}/backups`)) as { capturedAt: string };
      await emptied(s);
      await post(`/tenants/${t}/scopes/${s}/backups/${capturedAt}/restore`);
    }],
  ])('%s, leaves each as it was', async (_way, there) => {
    const s = await seeded();
    const before = await read('v1', s);
    await there(s);
    expect(await read('v1', s)).toEqual(before);
  });

  it('a snapshot of the scope holds each as it was', async () => {
    const s = await seeded();
    const answer = JSON.stringify(await post(`/tenants/${t}/scopes/${s}/snapshots`));
    const copy = /"(?:id|scopeId|snapshotScopeId)":"([^"]+)"/.exec(answer)![1] as ScopeId;
    expect(await read('v1', copy)).toEqual(await read('v1', s));
  });

  it.each([
    ['whole', undefined],
    ['in pages, with the writes made meanwhile', 256],
  ])('a move to another script and back, %s, leaves each as it was', async (_how, size) => {
    const s = await seeded();
    paths.length = 0;
    pageBytes = size;
    const move = async (from: Space, to: Space) => {
      const { dump } = await transferScope(clients[from], clients[to], { from: s });
      await clients[to].restoreScope(t, s, dump, { sourceScopeId: s });
    };
    let pages = 0;
    // Bytes changed once their page is read: only a batch of changes carries them.
    afterPage = async () => {
      if (++pages === 2) await sql('v1', s, `UPDATE val_items SET free = x'ff00ff', body = x'', n = 9007199254740995, r = -9e999 WHERE id = 1`);
      if (pages === 2) await sql('v1', s, `UPDATE val_keyed SET v = x'0a' WHERE k = x'' OR k = 9007199254740993`);
    };
    try {
      await move('v1', 'v2');
      const moved = await read('v2', s);
      expect(moved).toEqual(await read('v1', s));
      if (size !== undefined) {
        expect(moved[0]![0]).toMatchObject({ free: `blob:3:X'FF00FF'`, body: `blob:0:X''`, n: 'integer:16:9007199254740995' });
        expect(moved[1]).toContainEqual({ k: 'integer:16:9007199254740993', v: `blob:1:X'0A'` });
        expect(moved[1]!.at(-2)).toMatchObject({ v: `blob:1:X'0A'` });
        expect(paths).toEqual(expect.arrayContaining(['/internal/stage', '/internal/export-changes', '/internal/stage-changes']));
      }
      afterPage = undefined;
      await emptied(s);
      await move('v2', 'v1');
      expect(await read('v1', s)).toEqual(moved);
    } finally {
      pageBytes = afterPage = undefined;
    }
  });

  it.each([
    ['before the copy', false],
    ['once its table is read', true],
  ])('a row whose key is past 2^53, written %s, refuses a copy by the table\'s name and leaves the scope as it was', async (_when, later) => {
    const s = await seeded();
    const row = `INSERT INTO val_items (id, t) VALUES (9007199254740993, 'far')`;
    if (!later) await sql('v1', s, row);
    pageBytes = 256;
    // Only the batch of changes carries a row written after its table's last page.
    let written = false;
    afterPage = later
      ? async (next) => {
          if (!written && next.includes('val_keyed')) written = (await sql('v1', s, row), true);
        }
      : undefined;
    try {
      const before = later ? undefined : await read('v1', s);
      await expect(transferScope(clients.v1, clients.v2, { from: s })).rejects.toMatchObject({
        status: 409,
        message: 'table "val_items" has a row whose key (its INTEGER PRIMARY KEY) is past 2^53, which a copy cannot carry, so nothing was copied',
      });
      if (before) expect(await read('v1', s)).toEqual(before);
      expect(written).toBe(later);
      // Its capture went with it.
      expect(await sql('v1', s, `SELECT count(*) AS n FROM sqlite_master WHERE name = '_substrat_capture'`)).toEqual([{ n: 0 }]);
    } finally {
      pageBytes = afterPage = undefined;
    }
  });
});
