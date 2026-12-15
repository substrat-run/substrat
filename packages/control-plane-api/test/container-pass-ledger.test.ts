import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { CONTAINER_PASS_LEDGER_LIMIT_MAX, JOB_PASS_ENDED, platformActorId, scopeId, tenantId, type ContainerPassLedger } from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  mintTenantToken,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
} from '../src/index.js';
import type { LakeQueryEngine } from '../src/lake-gateway.js';

/**
 * D-85: the container pass ledger — a tenant's `job.pass-ended` rows read back from the lake and
 * priced at list price with the markup in force (owner decision 2026-12-08). The lake is a real
 * SQLite table built from the stream schema the lake is provisioned with, as `lake-gateway.test.ts`
 * builds it, so a column the read names and the lake does not have fails here.
 */

const SCHEMA = JSON.parse(
  readFileSync(new URL('../../../scripts/lake/outbox-stream-schema.generated.json', import.meta.url), 'utf8'),
) as { fields: { name: string; type: string }[] };
const SQL_TYPE: Record<string, string> = { string: 'TEXT', int64: 'INTEGER', timestamp: 'TEXT', json: 'TEXT' };

const A = tenantId.parse(ulid());
const B = tenantId.parse(ulid());
const live = scopeId.parse(ulid());
const fork = scopeId.parse(ulid());
const other = scopeId.parse(ulid());
const ids = Array.from({ length: 6 }, () => ulid()).sort();

/** A standard-2 pass of one hour: $0.129024 at list price (`containerPassCostOf`). */
function passEnded(i: number, over: Record<string, unknown> = {}, payload: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ids[i],
    type: JOB_PASS_ENDED,
    schema_version: 1,
    occurred_at: '2026-12-08T11:00:00.000Z',
    tenant_id: A,
    scope_id: live,
    actor: JSON.stringify({ system: 'kernel' }),
    entity_type: 'job-pass',
    entity_id: `pass-${i}`,
    pii_class: 'none',
    payload: {
      passId: `pass-${i}`, runId: 'run-1', module: 'media', job: 'encode', instance: 'ep-1', definitionVersion: 1,
      app: 'media', version: 'v-1', runtime: 'node24-ffmpeg', instanceType: 'standard-2',
      startedAt: '2026-12-08T10:00:00.000Z', endedAt: '2026-12-08T11:00:00.000Z', durationMs: 3_600_000,
      outcome: 'committed', egress: [{ host: 'a.example', requests: 2, bytes: 300 }, { host: 'b.example', requests: 1, bytes: 50 }],
      ...payload,
    },
    ...over,
  };
}

describe('GET /tenants/:tenantId/container-passes (D-85)', () => {
  const TENANT_SECRET = 'test-tenant-token-secret';
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  const lakeDb = new Database(':memory:');
  const asked: string[] = [];
  const engine: LakeQueryEngine = {
    async query(sql) {
      asked.push(sql);
      return lakeDb.prepare(sql).all() as Record<string, unknown>[];
    },
  };
  let dir: string;
  let host: SqliteScopeHost;
  const apiWith = (on: boolean, lakeQuery: LakeQueryEngine | null = engine) =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, platformActorId.parse('01JZ00000000000000000000SV')),
      tenantTokenSecret: TENANT_SECRET,
      ...(lakeQuery ? { lakeQuery } : {}),
      ...(on ? { containerPassLedger: 'on' as const } : {}),
    });
  const window = 'since=2026-12-01&until=2026-12-08';

  beforeAll(async () => {
    lakeDb.exec(`ATTACH DATABASE ':memory:' AS kernel`);
    lakeDb.exec(`CREATE TABLE kernel.events (${SCHEMA.fields.map((f) => `${f.name} ${SQL_TYPE[f.type] ?? 'TEXT'}`).join(', ')})`);
    const insert = (row: Record<string, unknown>) => {
      const cols = SCHEMA.fields.map((f) => f.name);
      lakeDb.prepare(`INSERT INTO kernel.events (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(
        ...cols.map((c) => {
          const v = row[c] ?? null;
          return v !== null && typeof v === 'object' ? JSON.stringify(v) : v;
        }),
      );
    };
    insert(passEnded(0));
    insert(passEnded(0)); // the drain is at least once
    insert(passEnded(1, { scope_id: fork }, { passId: 'pass-1', instanceType: 'lite', durationMs: 60_000, outcome: 'lost', egress: [] }));
    insert(passEnded(2, { type: 'media.encoded', pii_class: 'personal' })); // not a pass record
    insert(passEnded(3, { tenant_id: B, scope_id: other }));
    insert(passEnded(4, { occurred_at: '2026-11-20T00:00:00.000Z' })); // outside the window

    dir = mkdtempSync(join(tmpdir(), 'cp-passes-'));
    host = new SqliteScopeHost({ dir });
    for (const [tenant, slug] of [[A, 'acme'], [B, 'tenant-b']] as const) await host.admin.createTenant(staff, { id: tenant, slug, name: slug });
    await host.provisionScope(staff, { tenantId: A, scopeId: live });
    await host.provisionScope(staff, { tenantId: A, scopeId: fork, forkedFrom: live, forkedAt: '2026-12-01T00:00:00.000Z' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
    lakeDb.close();
  });

  it('answers 501 while the setting is off, or with no lake, and asks the lake nothing', async () => {
    const before = asked.length;
    expect((await apiWith(false).request(`/tenants/${A}/container-passes?${window}`, { headers: asStaff })).status).toBe(501);
    expect((await apiWith(true, null).request(`/tenants/${A}/container-passes?${window}`, { headers: asStaff })).status).toBe(501);
    expect(asked.length).toBe(before);
  });

  it("serves staff the tenant's passes once each, priced by kind, with the cost beside the price", async () => {
    const res = await apiWith(true).request(`/tenants/${A}/container-passes?${window}`, { headers: asStaff });
    expect(res.status).toBe(200);
    const ledger = (await res.json()) as ContainerPassLedger;
    expect(ledger.passes).toEqual([
      // lite for a minute in a fork: a preview, at cost (0 %). 3.75 vCPU-s, 15 GiB-s, 120 GB-s.
      expect.objectContaining({ passId: 'pass-1', scopeId: fork, kind: 'preview', outcome: 'lost', egressBytes: 0, costUsd: '0.000121', priceUsd: '0.000121' }),
      // standard-2 for an hour, live: list price × 2 (the default 100 %).
      expect.objectContaining({ passId: 'pass-0', scopeId: live, kind: 'live', egressBytes: 350, costUsd: '0.129024', priceUsd: '0.258048' }),
    ]);
    expect(ledger).toMatchObject({ since: '2026-12-01', until: '2026-12-08', nextCursor: null, consistency: 'eventual' });
    expect(asked.at(-1)).toMatch(new RegExp(`^SELECT .* WHERE tenant_id = '${A}' AND type = 'job.pass-ended' AND pii_class = 'none'`));
  });

  it('pages by cursor, newest first', async () => {
    const first = (await (await apiWith(true).request(`/tenants/${A}/container-passes?${window}&limit=1`, { headers: asStaff })).json()) as ContainerPassLedger;
    expect(first.passes.map((p) => p.passId)).toEqual(['pass-1']);
    const next = await apiWith(true).request(`/tenants/${A}/container-passes?${window}&limit=1&cursor=${first.nextCursor}`, { headers: asStaff });
    expect(((await next.json()) as ContainerPassLedger).passes.map((p) => p.passId)).toEqual(['pass-0']);
  });

  it("gives a team's own credential the price and never the cost, and refuses it another tenant", async () => {
    const asTenant = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(TENANT_SECRET, { tenantId: A }) };
    const res = await apiWith(true).request(`/tenants/${A}/container-passes?${window}`, { headers: asTenant });
    expect(res.status).toBe(200);
    const passes = ((await res.json()) as ContainerPassLedger).passes;
    expect(passes.map((p) => p.priceUsd)).toEqual(['0.000121', '0.258048']);
    expect(passes.every((p) => !('costUsd' in p))).toBe(true);
    expect((await apiWith(true).request(`/tenants/${B}/container-passes?${window}`, { headers: asTenant })).status).toBe(403);
  });

  it('refuses a window over 31 days, or backwards, or a page past the cap, before the lake is asked', async () => {
    const before = asked.length;
    for (const q of ['since=2026-10-01&until=2026-12-08', 'since=2026-12-08&until=2026-12-01', 'since=2026-12-01', `${window}&limit=${CONTAINER_PASS_LEDGER_LIMIT_MAX + 1}`]) {
      expect((await apiWith(true).request(`/tenants/${A}/container-passes?${q}`, { headers: asStaff })).status, q).toBe(400);
    }
    expect(asked.length).toBe(before);
  });

  it("leaves a deleted preview's pass unpriced rather than pricing it live", async () => {
    // A preview's directory row goes with it (`deleteSnapshot`); its passes stay in the lake.
    const gone = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: A, scopeId: gone, forkedFrom: live, forkedAt: '2026-12-01T00:00:00.000Z' });
    await host.deleteSnapshot(staff, A, gone);
    const row = passEnded(5, { scope_id: gone }, { passId: 'pass-5' });
    const ledger = apiWith(true, { query: async () => [{ ...row, payload: JSON.stringify(row.payload) }] });
    const passes = ((await (await ledger.request(`/tenants/${A}/container-passes?${window}`, { headers: asStaff })).json()) as ContainerPassLedger).passes;
    expect(passes).toEqual([expect.objectContaining({ passId: 'pass-5', scopeId: gone, kind: null, priceUsd: null, costUsd: '0.129024' })]);
  });

  it("keeps a page's worst-case lake read inside R2 SQL's 4 MiB response, with room to spare", () => {
    // The read asks one row past the page. Each row at its largest: 101 egress rows of 255-character hosts
    // (the kernel's cut) with the largest counts, and every unbounded name at 256 characters. R2 SQL
    // answers the payload as a JSON string, so its quotes come back escaped.
    const x = (n: number) => 'x'.repeat(n);
    const big = Number.MAX_SAFE_INTEGER;
    const worst = passEnded(0, { id: ulid(), tenant_id: A, scope_id: live }, {
      passId: ulid(), runId: ulid(), module: x(256), job: x(256), instance: x(256), app: x(256), version: x(256), runtime: x(256),
      definitionVersion: big, durationMs: big, instanceType: 'standard-4',
      egress: Array.from({ length: 101 }, () => ({ host: x(255), requests: big, bytes: big })),
    });
    const row = JSON.stringify({ id: worst.id, tenant_id: worst.tenant_id, scope_id: worst.scope_id, occurred_at: worst.occurred_at, payload: JSON.stringify(worst.payload) });
    expect((CONTAINER_PASS_LEDGER_LIMIT_MAX + 1) * new TextEncoder().encode(row).length).toBeLessThan(2.5 * 1024 * 1024);
  });

  it('answers 500 with nothing in it when the engine crosses tenants', async () => {
    const leaking = apiWith(true, { query: async () => [{ ...passEnded(3, { tenant_id: B }), payload: JSON.stringify(passEnded(3).payload) }] });
    const res = await leaking.request(`/tenants/${A}/container-passes?${window}`, { headers: asStaff });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('pass-3');
  });
});
