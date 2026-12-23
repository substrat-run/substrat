import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { platformActorId, roleDefinition, scopeId, tenantId, type ScopeBackup, type ScopeId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { createControlPlaneApi, createR2BackupStore, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, VerticalClient } from '@substrat-run/control-plane-api';
import { mountPlatformSurface } from '@substrat-run/vertical-host';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * The platform's backup of an install that never stops taking writes, and the restore of it (K-79's
 * copy before a promote is this backup). Everything between the two routes is what production runs:
 * the client, the deployment's own `/internal` routes, the scope objects and full-size pages. The app
 * writes after EVERY read the copy makes. Each write stamps `first` and `last` alike, the two tables
 * a copy reads first and last, so a copy of more than one moment comes back with them apart.
 */
const SECRET = 'busy-backup-platform-secret';
const MIB = 1024 * 1024;
type TestStub = { testSql(query: string, ...bindings: unknown[]): Promise<Record<string, unknown>[]> };

describe('a backup of an install that is written to throughout', () => {
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  const owner = roleDefinition.parse({ key: 'owner', permissions: ['busy:own'], source: 'vertical' });
  let host: CloudflareScopeHost;
  beforeAll(async () => {
    await warmControlPlane(env.PC_CONTROL_PLANE);
    host = new CloudflareScopeHost({
      scope: env.PC_V1_SCOPE, controlPlane: env.PC_CONTROL_PLANE, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    });
    await host.admin.createTenant(staff, { id: t, slug: `busy-${ulid().toLowerCase()}`, name: 'Busy' });
  });

  const world = async (schema: string[], write: (n: number) => [string, ...unknown[]][]) => {
    const s: ScopeId = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'busy' });
    await host.admin.activateScope(staff, t, s);
    const stub = env.PC_V1_SCOPE.get(env.PC_V1_SCOPE.idFromName(s)) as unknown as TestStub;
    const sql = (query: string, ...bindings: unknown[]) => stub.testSql(query, ...bindings);
    for (const table of ['a_first', 'z_last']) {
      await sql(`CREATE TABLE ${table} (n INTEGER)`);
      await sql(`INSERT INTO ${table} VALUES (0)`);
    }
    // Several pages' worth, so the copy has pages to be written between.
    await sql('CREATE TABLE m_bulk (body TEXT)');
    for (let i = 0; i < 10; i++) await sql('INSERT INTO m_bulk VALUES (?)', 'x'.repeat(MIB));
    for (const statement of schema) await sql(statement);

    let n = 0;
    let busy = true;
    let begun = 0;
    const app = new Hono<{ Bindings: object }>();
    mountPlatformSurface(app, { platformSecret: () => SECRET, hostFor: () => host, roles: [owner], ownerRoleKey: owner.key });
    const client = new VerticalClient({
      platformSecret: SECRET,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input, init);
        const path = new URL(req.url).pathname;
        const res = await app.fetch(req, {});
        if (busy && (path === '/internal/export-page' || path === '/internal/export-changes')) {
          if (path === '/internal/export-page' && !new URL(req.url).searchParams.has('cursor')) begun++;
          n++;
          for (const [query, ...bindings] of write(n)) await sql(query, ...bindings);
          await sql('UPDATE a_first SET n = ?', n);
          await sql('UPDATE z_last SET n = ?', n);
        }
        return res;
      }) as typeof fetch,
    });
    const held = new Map<string, { body: string; customMetadata?: Record<string, string> }>();
    const bucket = {
      put: async (key: string, body: string, o?: { customMetadata?: Record<string, string> }) => {
        held.set(key, { body, ...(o?.customMetadata ? { customMetadata: o.customMetadata } : {}) });
      },
      get: async (key: string) => (held.has(key) ? { text: async () => held.get(key)!.body } : null),
      delete: async (keys: string | string[]) => {
        for (const key of [keys].flat()) held.delete(key);
      },
      list: async () => ({ objects: [], truncated: false }),
    };
    const api = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { busy: client }, scopeBackups: createR2BackupStore(bucket),
    });
    const backupAndRestore = async () => {
      const taken = await api.request(`/tenants/${t}/scopes/${s}/backups`, { method: 'POST', headers });
      expect(taken.status, await taken.clone().text()).toBe(201);
      busy = false;
      const { capturedAt } = (await taken.json()) as ScopeBackup;
      // What a release that went wrong leaves behind: nothing of the data.
      await sql('DELETE FROM a_first');
      await sql('DELETE FROM m_bulk');
      const restored = await api.request(`/tenants/${t}/scopes/${s}/backups/${capturedAt}/restore`, { method: 'POST', headers });
      expect(restored.status, await restored.clone().text()).toBe(200);
      const [first, last, bulk] = [await sql('SELECT n FROM a_first'), await sql('SELECT n FROM z_last'), await sql('SELECT COUNT(*) AS n FROM m_bulk')];
      expect(first).toEqual(last);
      expect(bulk).toEqual([{ n: 10 }]);
      return first[0]!.n as number;
    };
    const captureLeft = () => sql(`SELECT name FROM sqlite_master WHERE name GLOB '_substrat_capture*'`);
    /** How often a copy began: 1 when nothing tore it. */
    const begins = () => begun;
    return { sql, backupAndRestore, captureLeft, begins, writes: () => n };
  };

  it('is taken in one attempt though a table has a unique index on an expression, a replaced row included', async () => {
    const w = await world(
      [
        'CREATE TABLE seats (person TEXT, room TEXT, ended TEXT, n INTEGER)',
        `CREATE UNIQUE INDEX seats_live ON seats (person, COALESCE(room, '')) WHERE ended IS NULL`,
        `INSERT INTO seats VALUES ('ada', NULL, NULL, 0), ('bo', 'r1', NULL, 0), ('ada', NULL, 'then', 0)`,
      ],
      (n) => [[`INSERT OR REPLACE INTO seats VALUES ('ada', NULL, NULL, ?)`, n]],
    );
    const moment = await w.backupAndRestore();
    expect(w.begins()).toBe(1);
    // The row each write replaced is gone from the copy too, and the index came back with the table.
    expect(await w.sql('SELECT person, room, ended, n FROM seats ORDER BY person, ended')).toEqual([
      { person: 'ada', room: null, ended: null, n: moment },
      { person: 'ada', room: null, ended: 'then', n: 0 },
      { person: 'bo', room: 'r1', ended: null, n: 0 },
    ]);
    await expect(() => w.sql(`INSERT INTO seats VALUES ('bo', 'r1', NULL, 9)`)).rejects.toThrow(/UNIQUE/);
    expect(await w.captureLeft()).toEqual([]);
  });

  // Several MiB a read and ten reads before the cut, so more than the 2 s a workerd test is kept under.
  it('is taken in one attempt though more changes between two reads than one read carries', async () => {
    const w = await world(
      ['CREATE TABLE hot (id INTEGER PRIMARY KEY, n INTEGER, body TEXT)', ...[1, 2, 3, 4, 5, 6].map((id) => `INSERT INTO hot VALUES (${id}, 0, '')`)],
      (n) => [['UPDATE hot SET n = ?, body = ?', n, 'y'.repeat(MIB)]],
    );
    const moment = await w.backupAndRestore();
    expect(w.begins()).toBe(1);
    expect(await w.sql('SELECT DISTINCT n FROM hot')).toEqual([{ n: moment }]);
    // The app went on past the copy's moment, and the copy did not follow it.
    expect(w.writes()).toBeGreaterThan(moment);
    expect(await w.captureLeft()).toEqual([]);
  }, 60_000);
});
