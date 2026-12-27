import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import {
  createCfObservabilityReader,
  memoryCubeStore,
  createControlPlaneApi,
  firstBuilderAuth,
  mintPushToken,
  pushActorFor,
  pushTokenBuilderAuth,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
  type ObservabilityReader,
  stableDeploymentRefFor,
  type PublicReadRow,
} from '../src/index.js';

/** D-86: a tenant's public reads per app and host, read from the egress worker's meter. */

describe('cf observability publicReads (D-86)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is absent unless the egress dataset is named', () => {
    expect(createCfObservabilityReader({ accountId: 'a', apiToken: 't' }).publicReads).toBeUndefined();
    expect(createCfObservabilityReader({ accountId: 'a', apiToken: 't', egressDataset: 'eg' }).publicReads).toBeTypeOf('function');
  });

  it('pins the tenant and the public-read verdicts, and weighs bytes by the sample interval', async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init: { body?: string }) => {
        asked.push(init.body ?? '');
        return new Response(
          JSON.stringify({ data: [{ app: 'meridian', host: 'example.org', reads: '12', bytes: '4096.4', capped: '1', overBudget: '3' }] }),
          { status: 200 },
        );
      }),
    );
    const reader = createCfObservabilityReader({ accountId: 'a', apiToken: 't', egressDataset: 'eg' });
    const rows = await reader.publicReads!({ tenantId: '01TENANT', hours: 6 });
    const sql = asked[0]!;
    expect(sql).toContain('FROM eg');
    expect(sql).toContain(`blob3 = '01TENANT'`);
    expect(sql).toContain(`(blob2 = 'public-read' OR blob2 = 'capped' OR blob2 = 'budget')`);
    expect(sql).toContain("sum(double1 * if((blob2 = 'public-read' OR blob2 = 'capped'), _sample_interval, 0)) AS bytes");
    expect(sql).toContain(`INTERVAL '6' HOUR`);
    // Ranked as the combined view ranks, before the limit: a budget-only pair (no reads) is never cut
    // in favour of one with fewer refusals, and equal pairs keep one order.
    expect(sql).toMatch(/ORDER BY reads DESC, overBudget DESC, app ASC, host ASC\s+LIMIT 200/);
    expect(rows).toEqual<PublicReadRow[]>([{ app: 'meridian', host: 'example.org', reads: 12, bytes: 4096, capped: 1, overBudget: 3 }]);
  });
});

describe("the egress dataset's byte points are not requests (#4315)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the dataset through one allow-list of verdicts, and 'connection-bytes' is not on it", async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: { body?: string }) => {
      asked.push(init.body ?? '');
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }));
    const reader = createCfObservabilityReader({ accountId: 'a', apiToken: 't', egressDataset: 'eg' });
    await reader.publicReads!({ tenantId: '01TENANT', hours: 6 });
    expect(asked.length).toBeGreaterThan(0);
    for (const sql of asked) {
      expect(sql).not.toContain('connection');
      expect(sql).toContain(`(blob2 = 'public-read' OR blob2 = 'capped' OR blob2 = 'budget')`);
    }
  });

  it('is the only code that queries the egress dataset', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../src/cf-observability.ts', import.meta.url), 'utf8');
    // Every use of the dataset's name is a call of the one reader, which allow-lists its verdicts.
    const uses = source.split('\n').filter((l) => l.includes('opts.egressDataset!'));
    expect(uses.length).toBeGreaterThan(0);
    expect(uses.every((l) => l.includes('queryPublicReads('))).toBe(true);
  });
});

describe("publicReads adds a container's reads from its pass box's egress lines (D-86)", () => {
  afterEach(() => vi.unstubAllGlobals());

  type Point = { time: string; tenant: string; host: string; verdict: string; count: number; bytes: number };
  /** The Analytics Engine SQL answers `meter`; the telemetry query answers `lines` inside its timeframe. */
  const stub = (lines: Point[], meter?: (sql: string) => Array<Record<string, unknown>>) => {
    const telemetry: Array<Record<string, any>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { body?: string }) => {
        if (!String(url).includes('/telemetry/query')) {
          if (meter) return Response.json({ data: meter(init.body ?? '') });
          return Response.json({ data: [{ app: 'meridian', host: 'example.org', reads: 12, bytes: 4096, capped: 1, overBudget: 3 }] });
        }
        const body = JSON.parse(init.body ?? '{}');
        telemetry.push(body);
        const inside = lines.filter((l) => Date.parse(l.time) >= body.timeframe.from && Date.parse(l.time) < body.timeframe.to);
        const point = (l: Point, value: number) => ({
          value,
          groups: [
            { key: 'tenant', value: l.tenant },
            { key: 'host', value: l.host },
            { key: 'verdict', value: l.verdict },
          ],
        });
        // Answered in the opposite order they were asked in: they are matched by alias.
        return Response.json({
          success: true,
          result: {
            calculations: [
              { alias: 'sum', series: inside.map((l) => ({ time: l.time, data: [point(l, l.bytes)] })) },
              { alias: 'requests', series: inside.map((l) => ({ time: l.time, data: [point(l, l.count)] })) },
            ],
          },
        });
      }),
    );
    return telemetry;
  };
  const apps = [{ app: 'meridian', service: 'meridian' }];

  it("sums the tenant's public-read, capped and budget lines into the meter's rows, and counts no other tenant or verdict", async () => {
    const at = new Date(Date.now() - 30 * 60_000).toISOString();
    const telemetry = stub([
      { time: at, tenant: 'T1', host: 'example.org', verdict: 'public-read', count: 3, bytes: 300 },
      { time: at, tenant: 'T1', host: 'example.org', verdict: 'capped', count: 1, bytes: 50 },
      { time: at, tenant: 'T1', host: 'feeds.example', verdict: 'refused', count: 5, bytes: 0 },
      { time: at, tenant: 'T1', host: 'feeds.example', verdict: 'unbudgeted', count: 4, bytes: 0 },
      // A read the (tenant, app)'s daily budget refused (owner decision 2026-12-09): over the budget, not a read.
      { time: at, tenant: 'T1', host: 'example.org', verdict: 'budget', count: 2, bytes: 0 },
      { time: at, tenant: 'T2', host: 'example.org', verdict: 'public-read', count: 9, bytes: 900 },
    ]);
    const reader = createCfObservabilityReader({ accountId: 'a', apiToken: 't', egressDataset: 'eg' });
    const rows = await reader.publicReads!({ tenantId: 'T1', hours: 6, apps });
    expect(rows).toEqual<PublicReadRow[]>([{ app: 'meridian', host: 'example.org', reads: 16, bytes: 4446, capped: 2, overBudget: 5 }]);
    const asked = telemetry[0]!.parameters;
    expect(asked.filters).toContainEqual({ key: 'substrat', operation: 'eq', type: 'string', value: 'egress' });
    // The count and the bytes are asked apart: a sum drops the lines that carry no bytes from its whole query.
    const calculations = telemetry.map((b) => b.parameters.calculations);
    expect(calculations).toContainEqual([{ operator: 'count', alias: 'requests' }]);
    expect(calculations).toContainEqual([{ operator: 'sum', alias: 'sum', key: 'bytes', keyType: 'number' }]);
    expect(calculations.every((c: unknown[]) => c.length === 1)).toBe(true);
    expect(asked.groupBys.map((g: { value: string }) => g.value)).toEqual(['tenant', 'host', 'verdict']);
    // Without the apps named, the meter alone: no line is read.
    stub([]);
    expect(await reader.publicReads!({ tenantId: 'T1', hours: 6 })).toHaveLength(1);
  });

  it('keeps a container read outside an absolute window out, counting each edge grain over its exact bounds', async () => {
    const at = (t: string) => `2026-12-06T${t}Z`;
    const telemetry = stub([
      { time: at('10:00:10'), tenant: 'T1', host: 'files.example', verdict: 'public-read', count: 5, bytes: 50 },
      { time: at('10:00:40'), tenant: 'T1', host: 'files.example', verdict: 'public-read', count: 1, bytes: 10 },
      { time: at('10:15:00'), tenant: 'T1', host: 'files.example', verdict: 'public-read', count: 2, bytes: 20 },
      { time: at('10:30:45'), tenant: 'T1', host: 'files.example', verdict: 'public-read', count: 7, bytes: 70 },
    ]);
    const reader = createCfObservabilityReader({ accountId: 'a', apiToken: 't', egressDataset: 'eg', cubeStore: memoryCubeStore() });
    const rows = await reader.publicReads!({ tenantId: 'T1', hours: 1, since: at('10:00:30'), until: at('10:30:30'), apps });
    expect(rows.find((r) => r.host === 'files.example')).toMatchObject({ reads: 3, bytes: 30 });
    const frames = telemetry.map((b) => [b.timeframe.from, b.timeframe.to]);
    expect(frames).toContainEqual([Date.parse(at('10:00:30')), Date.parse(at('10:01:00'))]);
    expect(frames).toContainEqual([Date.parse(at('10:30:00')), Date.parse(at('10:30:30'))]);
  });

  it("keeps a pair's worker counts when only its container reads rank it, past the worker's own top 200", async () => {
    const at = new Date(Date.now() - 30 * 60_000).toISOString();
    const sqls: string[] = [];
    const telemetry = stub([{ time: at, tenant: 'T1', host: 'low.example', verdict: 'public-read', count: 5000, bytes: 1000 }], (sql) => {
      sqls.push(sql);
      if (sql.includes('ORDER BY reads DESC')) {
        return Array.from({ length: 200 }, (_, i) => ({ app: 'meridian', host: `h${i}.example`, reads: 1000 - i, bytes: 0, capped: 0, overBudget: 0 }));
      }
      return sql.includes(`blob1 = 'low.example'`)
        ? [
            { app: 'meridian', host: 'low.example', reads: 4, bytes: 400, capped: 1, overBudget: 2 },
            { app: 'other', host: 'low.example', reads: 9, bytes: 9, capped: 0, overBudget: 0 },
          ]
        : [];
    });
    const reader = createCfObservabilityReader({ accountId: 'a', apiToken: 't', egressDataset: 'eg' });
    const rows = await reader.publicReads!({ tenantId: 'T1', hours: 6, apps });
    expect(rows).toHaveLength(200);
    expect(rows[0]).toEqual({ app: 'meridian', host: 'low.example', reads: 5004, bytes: 1400, capped: 1, overBudget: 2 });
    expect(rows.some((r) => r.app === 'other')).toBe(false);
    // One window for all of it: every meter read names the same instants, none asks `now()`, and the
    // container's lines are read up to the same end.
    const ends = sqls.map((q) => /timestamp < toDateTime\((\d+)\)/.exec(q)?.[1]);
    expect(sqls).toHaveLength(2);
    expect(sqls.some((q) => q.includes('now()'))).toBe(false);
    expect(new Set(ends).size).toBe(1);
    expect(Math.ceil(Math.max(...telemetry.map((b) => b.timeframe.to)) / 1000)).toBe(Number(ends[0]));
  });

  it('counts a closed window once, through the cube store, and reads it from there after', async () => {
    const since = '2026-12-06T10:00:00Z';
    const telemetry = stub([{ time: '2026-12-06T10:30:00Z', tenant: 'T1', host: 'files.example', verdict: 'public-read', count: 2, bytes: 20 }]);
    const reader = createCfObservabilityReader({ accountId: 'a', apiToken: 't', egressDataset: 'eg', cubeStore: memoryCubeStore() });
    const read = () => reader.publicReads!({ tenantId: 'T1', hours: 2, since, until: '2026-12-06T12:00:00Z', apps });
    expect((await read()).find((r) => r.host === 'files.example')).toMatchObject({ reads: 2, bytes: 20 });
    const counted = telemetry.length;
    expect(counted).toBeGreaterThan(0);
    expect((await read()).find((r) => r.host === 'files.example')).toMatchObject({ reads: 2, bytes: 20 });
    expect(telemetry).toHaveLength(counted);
  });
});

describe('GET /tenants/:tenantId/public-reads (D-86)', () => {
  const TENANT_SECRET = 'test-tenant-token-secret';
  const PUSH_SECRET = 'test-push-token-secret';
  const staff = platformActorId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const acme = tenantId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  let asTenant: Record<string, string>;
  let asBuilder: Record<string, string>;
  let dir: string;
  let host: SqliteScopeHost;
  const asked: Array<{ tenantId: string; hours: number; apps?: ReadonlyArray<{ app: string; service: string }> }> = [];
  const row: PublicReadRow = { app: 'meridian', host: 'example.org', reads: 2, bytes: 10, capped: 0, overBudget: 0 };
  const reader = {
    serviceMetrics: async () => [],
    recentLogs: async () => ({ events: [], incomplete: false }),
    publicReads: async (input: { tenantId: string; hours: number }) => {
      asked.push(input);
      return [row];
    },
  } as unknown as ObservabilityReader;

  const apiWith = (observability?: ObservabilityReader) =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      authenticateBuilder: firstBuilderAuth(pushTokenBuilderAuth(PUSH_SECRET)),
      tenantTokenSecret: TENANT_SECRET,
      pushTokenSecret: PUSH_SECRET,
      ...(observability ? { observability } : {}),
    });
  let app: ReturnType<typeof apiWith>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-public-reads-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(7)) });
    app = apiWith(reader);
    await host.admin.createTenant(staff, { id: acme, slug: 'acme', name: 'Acme' });
    await host.provisionScope(staff, { tenantId: acme, scopeId: scopeId.parse(ulid()), vertical: 'feeds' });
    const minted = await app.request('/tenant-tokens', {
      method: 'POST',
      headers: { ...asStaff, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: acme }),
    });
    expect(minted.status).toBe(201);
    asTenant = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token };
    const push = await mintPushToken(PUSH_SECRET, { actor: await pushActorFor(acme), tenantId: acme, tenantSlug: 'acme' });
    asBuilder = { [SERVICE_TOKEN_HEADER]: push };
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a tenant token reads its own tenant, with the path tenant handed to the reader', async () => {
    const res = await app.request(`/tenants/${acme}/public-reads?hours=6`, { headers: asTenant });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ hours: 6, rows: [row] });
    expect(asked.at(-1)).toMatchObject({ tenantId: acme, hours: 6, apps: [{ app: 'feeds', service: stableDeploymentRefFor('feeds') }] });
  });

  it('refuses another tenant, a builder token and a window past a week', async () => {
    const other = tenantId.parse(ulid());
    expect((await app.request(`/tenants/${other}/public-reads`, { headers: asTenant })).status).toBe(403);
    expect((await app.request(`/tenants/${acme}/public-reads`, { headers: asBuilder })).status).toBe(403);
    expect((await app.request(`/tenants/${acme}/public-reads?hours=169`, { headers: asTenant })).status).toBe(400);
  });

  it('501s when no egress dataset is configured, rather than an empty table', async () => {
    expect((await apiWith().request(`/tenants/${acme}/public-reads`, { headers: asTenant })).status).toBe(501);
  });
});

/**
 * The provider's real answer to an egress cube read: a calculation over a key leaves out every
 * line that lacks the key, and the count rides along only on the lines the sum kept; and a bucket's
 * lines can arrive as several points. A stub that answers every calculation over every line, once
 * per bucket, hid both.
 */
describe("a container's reads read the provider's answer as it really comes (D-86)", () => {
  afterEach(() => vi.unstubAllGlobals());

  type Line = { time: string; host: string; verdict: string; bytes?: number };
  const stubProvider = (lines: Line[], pointsPerBucket = 1) => {
    const asked: Array<Record<string, any>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { body?: string }) => {
        if (!String(url).includes('/telemetry/query')) return Response.json({ data: [] });
        const body = JSON.parse(init.body ?? '{}');
        asked.push(body);
        const calcs: Array<{ operator: string; alias: string; key?: string }> = body.parameters.calculations;
        const summed = calcs.some((c) => c.key);
        const inside = lines.filter((l) => Date.parse(l.time) >= body.timeframe.from && Date.parse(l.time) < body.timeframe.to);
        // The provider keeps only the lines that carry the summed key, for every calculation of the query.
        const kept = summed ? inside.filter((l) => typeof l.bytes === 'number') : inside;
        const groupsOf = (l: Line) => [
          { key: 'tenant', value: 'T1' },
          { key: 'host', value: l.host },
          { key: 'verdict', value: l.verdict },
        ];
        const series = (value: (l: Line[]) => number) => {
          const byGroup = new Map<string, Line[]>();
          for (const l of kept) byGroup.set(`${l.host}|${l.verdict}`, [...(byGroup.get(`${l.host}|${l.verdict}`) ?? []), l]);
          const points: Array<{ time: string; data: unknown[] }> = [];
          for (const group of byGroup.values()) {
            // One bucket's lines split across `pointsPerBucket` points, each a point of its own at a later instant.
            const parts = Array.from({ length: pointsPerBucket }, (_, i) => group.filter((_l, n) => n % pointsPerBucket === i)).filter((p) => p.length > 0);
            parts.forEach((part, i) => {
              points.push({
                time: new Date(Date.parse(group[0]!.time) + i).toISOString(),
                data: [{ value: value(part), count: value(part), interval: 1, sampleInterval: 1, groups: groupsOf(part[0]!) }],
              });
            });
          }
          return points;
        };
        return Response.json({
          success: true,
          result: {
            calculations: [
              { alias: 'requests', series: series((p) => p.length) },
              ...(summed ? [{ alias: 'sum', series: series((p) => p.reduce((n, l) => n + (l.bytes ?? 0), 0)) }] : []),
            ],
          },
        });
      }),
    );
    return asked;
  };
  const apps = [{ app: 'meridian', service: 'meridian' }];
  const reader = () => createCfObservabilityReader({ accountId: 'a', apiToken: 't', egressDataset: 'eg' });
  const at = () => new Date(Date.now() - 30 * 60_000).toISOString();

  it("counts a bucket's bytes once when its reads arrive as several points", async () => {
    const time = at();
    stubProvider(Array.from({ length: 5 }, () => ({ time, host: 'files.example', verdict: 'public-read', bytes: 577 })), 2);
    const rows = await reader().publicReads!({ tenantId: 'T1', hours: 6, apps });
    expect(rows).toEqual<PublicReadRow[]>([{ app: 'meridian', host: 'files.example', reads: 5, bytes: 2885, capped: 0, overBudget: 0 }]);
  });

  it('counts the budget refusals, which carry no bytes, beside reads that do', async () => {
    const time = at();
    stubProvider([
      { time, host: 'files.example', verdict: 'public-read', bytes: 100 },
      { time, host: 'files.example', verdict: 'budget' },
      { time, host: 'files.example', verdict: 'budget' },
      { time, host: 'files.example', verdict: 'budget' },
    ]);
    const rows = await reader().publicReads!({ tenantId: 'T1', hours: 6, apps });
    expect(rows).toEqual<PublicReadRow[]>([{ app: 'meridian', host: 'files.example', reads: 1, bytes: 100, capped: 0, overBudget: 3 }]);
  });
});
