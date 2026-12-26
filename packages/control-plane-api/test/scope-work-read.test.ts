import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import {
  createCfObservabilityReader,
  createControlPlaneApi,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
  type ObservabilityReader,
  type ScopeWorkDay,
} from '../src/index.js';

/**
 * K-69 (#3540): what a fixed cadence costs each tenant — the scope-work dataset's rows per day,
 * origin and trigger (the Analytics Engine read), and the staff-only route over it.
 */

describe('cf observability scopeWorkDays (K-69)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is absent unless the dataset is named, and reads the published ordinals for the window and tenant', async () => {
    expect(createCfObservabilityReader({ accountId: 'a', apiToken: 't' }).scopeWorkDays).toBeUndefined();
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init: { body?: string }) => {
        asked.push(init.body ?? '');
        return new Response(
          JSON.stringify({
            data: [
              { day: '2026-12-01 00:00:00', tenant: 'T1', vertical: 'todo', kind: 'live', origin: 'purge', trigger: '', rows_written: '40', rows_read: '90', statements: '12' },
              { day: '2026-12-01 00:00:00', tenant: 'T1', vertical: 'todo', kind: 'live', origin: 'schedule', trigger: 'due', rows_written: '5', rows_read: '7', statements: '2' },
              { day: '2026-12-01 00:00:00', tenant: '', vertical: 'todo', kind: 'live', origin: 'wake', trigger: '', rows_written: '3', rows_read: '0', statements: '3' },
            ],
          }),
          { status: 200 },
        );
      }),
    );
    const reader = createCfObservabilityReader({ accountId: 'a', apiToken: 't', scopeWorkDataset: 'sw_ds' });
    const rows = await reader.scopeWorkDays!({ since: '2026-12-01', until: '2026-12-02', tenantId: 'T1', limit: 11 });
    const sql = asked[0]!;
    expect(sql).toContain('FROM sw_ds');
    expect(sql).toContain(`timestamp >= toDateTime(${Date.parse('2026-12-01T00:00:00Z') / 1000})`);
    expect(sql).toContain(`timestamp < toDateTime(${Date.parse('2026-12-03T00:00:00Z') / 1000})`);
    expect(sql).toContain("index1 = 'T1'");
    // The control plane's own objects write here too, and are not a tenant's work.
    expect(sql).toContain("blob5 != 'platform'");
    expect(sql).toMatch(/blob6 AS origin, blob8 AS trigger/);
    expect(sql).toContain('sum(_sample_interval * double1) AS rows_written');
    expect(sql).toContain('LIMIT 11');
    expect(rows).toEqual([
      { day: '2026-12-01', tenantId: 'T1', vertical: 'todo', kind: 'live', origin: 'purge', trigger: null, fixedCadence: true, rowsWritten: 40, rowsRead: 90, statements: 12 },
      { day: '2026-12-01', tenantId: 'T1', vertical: 'todo', kind: 'live', origin: 'schedule', trigger: 'due', fixedCadence: false, rowsWritten: 5, rowsRead: 7, statements: 2 },
      { day: '2026-12-01', tenantId: null, vertical: 'todo', kind: 'live', origin: 'wake', trigger: null, fixedCadence: false, rowsWritten: 3, rowsRead: 0, statements: 3 },
    ]);
  });
});

describe('GET /meters/scope-work (K-69) — staff only', () => {
  const TENANT_SECRET = 'test-tenant-token-secret';
  const staff = platformActorId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const acme = tenantId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  let asTenant: Record<string, string>;
  let dir: string;
  let host: SqliteScopeHost;
  const asked: Array<Parameters<NonNullable<ObservabilityReader['scopeWorkDays']>>[0]> = [];
  const day = (origin: string, trigger: string | null, fixedCadence: boolean, rowsWritten: number, tenant: string | null = acme): ScopeWorkDay => ({
    day: '2026-12-01', tenantId: tenant, vertical: 'todo', kind: 'live', origin, trigger, fixedCadence, rowsWritten, rowsRead: rowsWritten * 2, statements: 1,
  });
  const answer = [
    day('operation', null, false, 100),
    day('sweep', 'cadence', true, 10),
    day('purge', 'due', false, 4),
    day('schedule', null, true, 6),
    day('wake', null, false, 1, null),
  ];
  const reader = {
    serviceMetrics: async () => [],
    recentLogs: async () => ({ events: [], incomplete: false }),
    scopeWorkDays: async (input: (typeof asked)[number]) => {
      asked.push(input);
      return answer.slice(0, input.limit);
    },
  } as unknown as ObservabilityReader;
  const apiWith = (observability?: ObservabilityReader) =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      tenantTokenSecret: TENANT_SECRET,
      ...(observability ? { observability } : {}),
    });
  let app: ReturnType<typeof apiWith>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-scope-work-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(7)) });
    app = apiWith(reader);
    await host.admin.createTenant(staff, { id: acme, slug: 'acme', name: 'Acme' });
    const minted = await app.request('/tenant-tokens', {
      method: 'POST',
      headers: { ...asStaff, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: acme }),
    });
    expect(minted.status).toBe(201);
    asTenant = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token };
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('staff read each tenant’s rows with the fixed cadence’s share apart', async () => {
    const res = await app.request(`/meters/scope-work?since=2026-12-01&until=2026-12-01&tenantId=${acme}`, { headers: asStaff });
    expect(res.status).toBe(200);
    expect(asked.at(-1)).toEqual({ since: '2026-12-01', until: '2026-12-01', tenantId: acme, limit: 1_001 });
    const body = (await res.json()) as { estimated: boolean; rows: ScopeWorkDay[]; truncated: boolean; tenants: unknown[] };
    expect(body).toMatchObject({ estimated: true, truncated: false });
    expect(body.rows).toHaveLength(5);
    expect(body.tenants).toEqual([
      { tenantId: acme, rowsWritten: 120, rowsRead: 240, fixedCadence: { rowsWritten: 16, rowsRead: 32 } },
      { tenantId: null, rowsWritten: 1, rowsRead: 2, fixedCadence: { rowsWritten: 0, rowsRead: 0 } },
    ]);
  });

  it('says when the window holds more than the page', async () => {
    const body = (await (await app.request('/meters/scope-work?since=2026-12-01&until=2026-12-01&limit=2', { headers: asStaff })).json()) as {
      rows: unknown[];
      truncated: boolean;
    };
    expect(body).toMatchObject({ truncated: true });
    expect(body.rows).toHaveLength(2);
  });

  it('refuses a tenant token and no credential, a window past 31 days, and 501s with no dataset', async () => {
    expect((await app.request(`/meters/scope-work?tenantId=${acme}`, { headers: asTenant })).status).toBe(403);
    expect((await app.request('/meters/scope-work')).status).toBe(401);
    expect((await app.request('/meters/scope-work?since=2026-10-01&until=2026-12-01', { headers: asStaff })).status).toBe(400);
    expect((await apiWith().request('/meters/scope-work', { headers: asStaff })).status).toBe(501);
  });
});
