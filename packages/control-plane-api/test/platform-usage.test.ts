import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, scopeId, tenantId, wfpScriptFeeOf, type CloudflareUsageDay } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { createControlPlaneApi, DEV_ACTOR_HEADER, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { foldStaffPlatformCosts, foldTenantPlatformUsage } from '../src/platform-usage.js';

/**
 * Platform usage, priced (#3316): the tenant's reading (price only) and staff's (cost, markup,
 * price, residual), over fixtures planted through the same paths production takes: a usage day
 * loaded and attributed by the directory, object ids recorded, request and storage rows.
 *
 * List prices: rows written $1/M, requests $0.30/M, storage $0.20/GB-month, router CPU $0.02/M ms.
 * The seeded schedule: 100% over cost, previews at cost.
 */

const secret = 'platform-usage-secret';
const staff = platformActorId.parse(ulid());
const service = platformActorId.parse(ulid());
const A = tenantId.parse(ulid());
const B = tenantId.parse(ulid());
const C = tenantId.parse(ulid());
const LIVE = scopeId.parse(ulid());
const PREVIEW = scopeId.parse(ulid());
const OTHER = scopeId.parse(ulid());

const dayOf = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
/** The read day, and the closed day after it, which the rollup has not read. */
const READ = dayOf(2);
const UNREAD = dayOf(1);
const [y, m] = READ.split('-').map(Number) as [number, number];
const DAYS_IN_MONTH = new Date(Date.UTC(y, m, 0)).getUTCDate();
const hex = (c: string) => c.repeat(64);

let dir: string;
let host: SqliteScopeHost;
let app: ReturnType<typeof createControlPlaneApi>;
const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
const asTenant: Record<string, string> = {};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-platform-usage-'));
  host = new SqliteScopeHost({ dir });
  app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, service) });
  for (const [id, slug] of [[A, 'acme'], [B, 'tenant-b'], [C, 'tenant-c']] as const) await host.admin.createTenant(staff, { id, slug, name: slug });
  asTenant[SERVICE_TOKEN_HEADER] = await mintTenantToken(secret, { tenantId: A });
  // A storage sample is kept only for a scope the directory holds.
  await host.provisionScope(staff, { tenantId: A, scopeId: LIVE, vertical: null });
  await host.admin.activateScope(staff, A, LIVE);

  const usage: CloudflareUsageDay = {
    day: READ,
    workers: [
      { script: 'substrat-router', cpuTimeUs: 1_000_000_000 },
      // The other environment: a platform worker by its -test suffix, and an app the other namespace lists.
      { script: 'substrat-router-test', cpuTimeUs: 500_000_000 },
      { script: 'other-app', cpuTimeUs: 1_000_000_000 },
      // Fits no rule: stays unknown.
      { script: 'stray-app', cpuTimeUs: 250_000_000 },
    ],
    doInvocations: [],
    doObjects: [
      { namespaceId: 'ns', objectId: hex('a'), rowsRead: 0, rowsWritten: 2_000_000, storageWriteUnits: 9, duration: 0 },
      { namespaceId: 'ns', objectId: hex('b'), rowsRead: 0, rowsWritten: 3_000_000, storageWriteUnits: 0, duration: 0 },
      { namespaceId: 'ns', objectId: hex('c'), rowsRead: 0, rowsWritten: 1_000_000, storageWriteUnits: 0, duration: 0 },
      { namespaceId: 'ns', objectId: hex('d'), rowsRead: 0, rowsWritten: 500_000, storageWriteUnits: 0, duration: 0 },
      // C's own directory object, in the platform's script: attributed to C for staff, billed to nobody.
      { namespaceId: 'ns-dir', objectId: hex('e'), name: `tenant:${C}`, rowsRead: 0, rowsWritten: 4_000_000, storageWriteUnits: 0, duration: 0 },
    ],
    namespaces: [{ id: 'ns-dir', script: 'substrat-control-plane', class: 'TenantDirectoryDO' }],
    // Cloudflare's count is the basis, and the plan includes 1,000 scripts: 1,010 leave ten to pay for.
    // The catalog's is only compared with it.
    scripts: [{ script: 'substrat-router' }, { script: 'stray-app' }],
    otherEnvironmentScripts: [{ script: 'other-app' }, { script: 'stray-app' }],
    catalogScripts: Array.from({ length: 1_002 }, (_, i) => ({ script: `stray-app-${i}` })),
    dispatchScripts: 1_010,
  };
  expect((await app.request('/meters/cloudflare-costs/days', { method: 'POST', headers: asStaff, body: JSON.stringify(usage) })).status).toBe(201);
  const at = `${READ}T06:00:00.000Z`;
  const target = { script: 'acme-crm', versionId: null, previewTag: null, attemptedAt: at };
  await host.admin.recordScopeObject!(staff, { ...target, tenantId: A, scopeId: LIVE, vertical: 'acme/crm', kind: 'live', objectId: hex('a') });
  await host.admin.recordScopeObject!(staff, { ...target, tenantId: A, scopeId: PREVIEW, vertical: 'acme/crm', kind: 'preview', previewTag: 'pr-7', objectId: hex('b') });
  await host.admin.recordScopeObject!(staff, { ...target, tenantId: B, scopeId: OTHER, vertical: 'tenant-b/todo', kind: 'live', objectId: hex('c') });
  await host.admin.recordRequestDay!(staff, {
    day: READ,
    attemptedAt: at,
    counts: [{ tenantId: A, vertical: 'acme/crm', scopeId: LIVE, requests: 1_000_000, class2xx: 1_000_000, class3xx: 0, class4xx: 0, class5xx: 0, rateLimited: 0, sampled: true }],
  });
  // One GB-month's worth on one day of the month: $0.20.
  await host.admin.recordScopeStorage!(staff, [{ tenantId: A, scopeId: LIVE, bytes: DAYS_IN_MONTH * 1_000_000_000, readAt: at }]);
});

afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

const window = `days=2&until=${UNREAD}`;

describe('/tenants/:tenantId/platform-usage (#3316)', () => {
  it("prices the team's apps per day, live and preview apart, and carries no cost or markup", async () => {
    const res = await app.request(`/tenants/${A}/platform-usage?${window}`, { headers: asTenant });
    expect(res.status, await res.clone().text()).toBe(200);
    const text = await res.text();
    // Price only: nothing named a cost, a markup or a list rate reaches the tenant.
    expect(text).not.toMatch(/"(costUsd|markupUsd|priceUsd|previewCostUsd|rates|residual)"/);
    const body = JSON.parse(text);
    expect(body).toMatchObject({
      state: 'partial',
      readDays: 1,
      totalDays: 2,
      // live: rows written 2 + requests 0.3 + storage 0.2 = 2.5 at cost, 5 at 100%; preview 3 at cost.
      wouldCostUsd: '8',
      liveWouldCostUsd: '5',
      previewWouldCostUsd: '3',
      chargedUsd: '0',
      quantities: { rowsWritten: '5000000', requests: '1000000', storage: String(DAYS_IN_MONTH * 1_000_000_000), cpu: '0' },
    });
    expect(body.apps.map((a: { vertical: string; kind: string; wouldCostUsd: string }) => [a.vertical, a.kind, a.wouldCostUsd])).toEqual([
      ['acme/crm', 'live', '5'],
      ['acme/crm', 'preview', '3'],
    ]);
    expect(body.days).toEqual([
      expect.objectContaining({ day: READ, read: true, wouldCostUsd: '8', previewWouldCostUsd: '3' }),
      { day: UNREAD, read: false, wouldCostUsd: null, liveWouldCostUsd: null, previewWouldCostUsd: null, quantities: null, wouldCostByDimension: null, byApp: [] },
    ]);
    // Which usage made the day cost what it did: the day's price per dimension, and each app's.
    expect(body.days[0].wouldCostByDimension).toMatchObject({ rowsWritten: '7', requests: '0.6', storage: '0.4', cpu: '0' });
    expect(body.days[0].byApp.map((a: { kind: string; wouldCostByDimension: Record<string, string> }) => [a.kind, a.wouldCostByDimension.rowsWritten, a.wouldCostByDimension.requests])).toEqual([
      ['live', '4', '0.6'],
      ['preview', '3', '0'],
    ]);
  });

  it('tells a window the rollup has not read from one the team used nothing in', async () => {
    const notRead = await (await app.request(`/tenants/${A}/platform-usage?days=1&until=${UNREAD}`, { headers: asTenant })).json();
    expect(notRead).toMatchObject({ state: 'not-read', readDays: 0, wouldCostUsd: '0' });
    // C's directory object is attributed to C, but is no usage C is billed for.
    const res = await app.request(`/tenants/${C}/platform-usage?${window}`, { headers: asStaff });
    expect(await res.json()).toMatchObject({ state: 'empty', readDays: 1, wouldCostUsd: '0', apps: [] });
  });

  it("refuses another tenant's usage, the staff reading, and a day that has not ended", async () => {
    expect((await app.request(`/tenants/${B}/platform-usage`, { headers: asTenant })).status).toBe(403);
    expect((await app.request(`/meters/platform-costs`, { headers: asTenant })).status).toBe(403);
    expect((await app.request(`/tenants/${A}/platform-usage?until=${dayOf(0)}`, { headers: asTenant })).status).toBe(400);
  });
});

describe('/meters/platform-costs (#3316)', () => {
  it('sets cost, markup and price side by side per tenant and day, with the residual apart', async () => {
    const res = await app.request(`/meters/platform-costs?${window}`, { headers: asStaff });
    expect(res.status, await res.clone().text()).toBe(200);
    const body = await res.json();
    // The platform's object for C costs 4 at list price: attributed, and in no price or markup.
    expect(body.totals).toEqual({
      costUsd: '10.5',
      markupUsd: '3.5',
      priceUsd: '10',
      previewCostUsd: '3',
      residualCostUsd: '0.555',
      byAttribution: [{ attribution: 'scope', costUsd: '6.5' }, { attribution: 'object', costUsd: '4' }],
      unbilledCostUsd: '4',
    });
    expect(body.tenants).toEqual([
      {
        tenantId: A,
        costUsd: '5.5',
        markupUsd: '2.5',
        priceUsd: '8',
        previewCostUsd: '3',
        byAttribution: [{ attribution: 'scope', costUsd: '5.5' }],
        unbilledCostUsd: '0',
        topVerticals: [{ vertical: 'acme/crm', costUsd: '5.5', markupUsd: '2.5', priceUsd: '8', previewCostUsd: '3' }],
        days: [{ day: READ, costUsd: '5.5', markupUsd: '2.5', priceUsd: '8', previewCostUsd: '3' }],
      },
      expect.objectContaining({ tenantId: C, costUsd: '4', markupUsd: '0', priceUsd: '0', unbilledCostUsd: '4', byAttribution: [{ attribution: 'object', costUsd: '4' }] }),
      expect.objectContaining({ tenantId: B, costUsd: '1', markupUsd: '1', priceUsd: '2', previewCostUsd: '0' }),
    ]);
    // An object no scope owns, and the router's own CPU: a cost with no tenant and no price.
    // The other environment's scripts are their own bucket by the naming rules; a name both namespaces list stays unknown.
    expect(body.residual).toMatchObject({
      costUsd: '0.555',
      unmapped: '0',
      platform: '0.02',
      unknown: '0.505',
      test: '0.03',
      days: [{ day: READ, costUsd: '0.555', unmapped: '0', platform: '0.02', unknown: '0.505', test: '0.03' }],
    });
    // The cut by script adds up to unknown + test and names no more than the rollup kept.
    const cut = body.residual.scripts as { script: string; attribution: string; costUsd: string }[];
    expect(cut.map((c) => [c.script, c.attribution, c.costUsd])).toEqual([
      ['(unnamed)', 'unknown', '0.5'],
      ['other-app', 'test', '0.02'],
      ['substrat-router-test', 'test', '0.01'],
      ['stray-app', 'unknown', '0.005'],
    ]);
    // Scripts in the dispatch namespace have a list price and no tenant price: shown, charged to no one.
    // 1,010 scripts leave ten to pay for, charged once on the day whatever the grouping.
    expect(body.unbilled.byDimension).toEqual([{ dimension: 'wfp_script_days', costUsd: wfpScriptFeeOf(1_010, READ) }]);
    expect(body.unbilled.tenants).toEqual([{ tenantId: null, costUsd: body.unbilled.costUsd }]);
    // Cloudflare's count, the catalog's beside it, and the day's fee on what is over the plan.
    expect(body.scripts).toEqual({ included: 1_000, days: [{ day: READ, catalog: 1_002, cloudflare: 1_010, feeUsd: wfpScriptFeeOf(1_010, READ) }] });
    expect(body.totals.priceUsd).toBe('10');
    // The chart's cuts by dimension and by app each add up to the day's cost and price (attributed + residual); only billed lines carry a price.
    const [day] = body.series.days;
    const total = (rows: { costUsd: string; priceUsd: string }[], k: 'costUsd' | 'priceUsd') => rows.reduce((n, r) => n + Number(r[k]), 0);
    for (const rows of [day.byDimension, day.byVertical]) {
      expect(total(rows, 'costUsd')).toBeCloseTo(11.055, 6);
      expect(total(rows, 'priceUsd')).toBeCloseTo(10, 6);
    }
    expect(body.series.unbilled).toEqual([{ day: READ, dimension: 'wfp_script_days', tenantId: null, costUsd: wfpScriptFeeOf(1_010, READ) }]);
    expect(body.days.map((d: { day: string; read: boolean }) => [d.day, d.read])).toEqual([[READ, true], [UNREAD, false]]);
    expect(body.rates.find((r: { dimension: string }) => r.dimension === 'rows-written')).toEqual({ dimension: 'rows-written', usd: '1.00', per: 1_000_000, unit: 'rows written' });
  });
});

describe("the script fee and R2, on Cloudflare's figures", () => {
  const day = '2026-12-22';
  type Totals = Parameters<typeof foldStaffPlatformCosts>[0]['costs']['totals'];
  const row = (dimension: Totals[number]['dimension'], quantity: number, tenant: string | null = null): Totals[number] =>
    ({ day, tenantId: tenant as Totals[number]['tenantId'], attribution: tenant ? 'scope' : 'platform', vertical: null, kind: 'live', dimension, quantity: String(quantity) });
  const inputs = (totals: Totals, read = true): Parameters<typeof foldStaffPlatformCosts>[0] => ({
    since: day,
    until: day,
    readAt: '2026-12-23T06:00:00.000Z',
    reads: read ? [{ day, attemptedAt: '2026-12-23T03:00:00.000Z', readAt: '2026-12-23T03:00:00.000Z', rows: totals.length, error: null, failingSince: null, failingCount: null }] : [],
    costs: { totals, scopes: [] },
    requests: { rows: [], truncated: false },
    storage: { rows: [], truncated: false },
    schedule: [{ id: 'default', tenantId: null, dimension: null, kind: null, effectiveFrom: '2026-01-01', percent: 100, reason: 'the default', setAt: '2026-01-01T00:00:00.000Z', setBy: 'staff' }],
  });

  it('prices a stored day that also holds a far higher catalog count on Cloudflare\'s, shared over the holders its list named', () => {
    const out = foldStaffPlatformCosts(inputs([row('wfp_catalog_script_days', 7_651, A), row('dispatch_scripts', 1_285), row('wfp_script_days', 985, A), row('wfp_script_days', 300, B)]));
    // 285 over the plan at $0.02 a month of 31 days.
    expect(out.scripts?.days).toEqual([{ day, catalog: 7_651, cloudflare: 1_285, feeUsd: '0.183871' }]);
    expect(out.unbilled?.costUsd).toBe('0.183871');
    expect(out.unbilled?.byDimension).toEqual([{ dimension: 'wfp_script_days', costUsd: '0.183871' }]);
    expect(out.unbilled?.tenants.map((t) => t.tenantId)).toEqual([A, B]);
    expect(out.series?.unbilled).toHaveLength(2);
  });

  it("never prices the catalog's count: a day without Cloudflare's shows it and has no fee", () => {
    for (const read of [true, false]) {
      const out = foldStaffPlatformCosts(inputs([row('wfp_catalog_script_days', 7_651, A)], read));
      expect(out.scripts?.days).toEqual([{ day, catalog: 7_651, cloudflare: null, feeUsd: null }]);
      expect(out.unbilled).toEqual({ costUsd: '0', byDimension: [], tenants: [] });
    }
  });

  it('lists a read day that has neither count, so the missing one shows', () => {
    expect(foldStaffPlatformCosts(inputs([])).scripts?.days).toEqual([{ day, catalog: null, cloudflare: null, feeUsd: null }]);
    expect(foldStaffPlatformCosts(inputs([], false)).scripts?.days).toEqual([]);
  });

  it("shares a fee of a few micro-dollars with no holder's share below zero", () => {
    // One script over the plan on a 31-day month: each share rounded on its own would leave the last below zero.
    const out = foldStaffPlatformCosts(inputs([row('dispatch_scripts', 1_001), row('wfp_script_days', 996, A), ...Array.from({ length: 5 }, () => row('wfp_script_days', 1, tenantId.parse(ulid())))]));
    expect(out.unbilled!.costUsd).toBe(wfpScriptFeeOf(1_001, day));
    expect(out.unbilled!.tenants.filter((t) => t.costUsd.startsWith('-'))).toEqual([]);
  });

  it('costs R2 per bucket owner as cost no tenant is charged: a file bucket its tenant, the rest the platform (#3316)', () => {
    // 31 GB for a day of December is 1 GB-month at $0.015; 2 M class A at $4.50 and 10 M class B at $0.36 per million.
    const out = foldStaffPlatformCosts(inputs([row('r2_read', 1), row('r2_storage_bytes', 31_000_000_000, A), row('r2_class_a_ops', 2_000_000), row('r2_class_b_ops', 10_000_000, A)]));
    expect(out.unbilled?.byDimension).toEqual([
      { dimension: 'r2_class_a_ops', costUsd: '9' },
      { dimension: 'r2_class_b_ops', costUsd: '3.6' },
      { dimension: 'r2_storage_bytes', costUsd: '0.015' },
    ]);
    expect(out.unbilled?.tenants).toEqual([{ tenantId: null, costUsd: '9' }, { tenantId: A, costUsd: '3.615' }]);
    expect(out.series?.unbilled).toContainEqual({ day, dimension: 'r2_storage_bytes', tenantId: A, costUsd: '0.015' });
  });

  it('prices R2 only on a day its read is marked, and says the other read days were not read rather than $0 (#3316)', () => {
    const earlier = '2026-12-21';
    const ledger = (d: string) => ({ day: d, attemptedAt: '2026-12-23T03:00:00.000Z', readAt: '2026-12-23T03:00:00.000Z', rows: 1, error: null, failingSince: null, failingCount: null });
    const out = foldStaffPlatformCosts({
      ...inputs([row('r2_read', 1), row('r2_storage_bytes', 31_000_000_000, A), row('do_rows_written', 1, A)]),
      since: earlier,
      reads: [ledger(earlier), ledger(day)],
    });
    expect(out.r2).toEqual({ days: [{ day: earlier, read: false, costUsd: null }, { day, read: true, costUsd: '0.015' }] });
    expect(out.unbilled?.costUsd).toBe('0.015');
  });

  it("is in no price: a tenant's reading and the staff prices are byte-identical with and without script and R2 rows", () => {
    const usage = [row('do_rows_written', 2_000_000, A), row('worker_cpu_us', 7_000_000_001, B)];
    const scripts = [row('wfp_catalog_script_days', 7_651, A), row('dispatch_scripts', 1_285), row('wfp_script_days', 1_285, A), row('r2_storage_bytes', 9e9, A), row('r2_class_a_ops', 5, B)];
    const [without, withRows] = [inputs(usage), inputs([...usage, ...scripts])];
    for (const t of [A, B]) expect(JSON.stringify(foldTenantPlatformUsage(withRows, t))).toBe(JSON.stringify(foldTenantPlatformUsage(without, t)));
    const [x, y] = [foldStaffPlatformCosts(withRows), foldStaffPlatformCosts(without)];
    expect(JSON.stringify([x.totals, x.tenants, x.series!.days])).toBe(JSON.stringify([y.totals, y.tenants, y.series!.days]));
    expect(x.totals.priceUsd).toBe('4.28');
  });
});

describe('the scheduled wakes, carved out of the rows (K-69, #3316)', () => {
  type Read = NonNullable<NonNullable<Parameters<typeof createControlPlaneApi>[0]['observability']>['scopeWorkDays']>;
  const work = (vertical: string, kind: string, trigger: string | null, fixedCadence: boolean, rowsWritten: number) =>
    ({ day: READ, tenantId: A, vertical, kind, origin: 'schedule', trigger, fixedCadence, rowsWritten, rowsRead: 0, statements: 1 });
  const usageWith = async (read: Read) => {
    const withWork = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, service), observability: { scopeWorkDays: read } as never });
    const res = await withWork.request(`/tenants/${A}/platform-usage?${window}`, { headers: asTenant });
    expect(res.status, await res.clone().text()).toBe(200);
    return res.json();
  };

  it("moves each app's cadence rows to their own line at the rows' price, so the total stays the same", async () => {
    const asked: Parameters<Read>[0][] = [];
    const body = await usageWith(async (input) => {
      asked.push(input);
      // 0.5M of the live app's 2M rows; more than the preview's 3M, which carves the whole line; a due
      // alarm's rows, which are no fixed cadence and stay.
      return [work('acme/crm', 'live', 'cadence', true, 500_000.4), work('acme/crm', 'preview', null, true, 4_000_000), work('acme/crm', 'live', 'due', false, 900_000)];
    });
    expect(asked).toEqual([expect.objectContaining({ tenantId: A, scheduledOnly: true })]);
    expect(body).toMatchObject({
      scheduledWakesCounted: true,
      wouldCostUsd: '8',
      liveWouldCostUsd: '5',
      previewWouldCostUsd: '3',
      quantities: { rowsWritten: '1500000', scheduledWakes: '3500000' },
    });
    expect(body.days[0].wouldCostByDimension).toMatchObject({ rowsWritten: '3', scheduledWakes: '4', requests: '0.6', storage: '0.4' });
    expect(body.days[0].byApp.map((a: { kind: string; wouldCostUsd: string; wouldCostByDimension: Record<string, string> }) => [a.kind, a.wouldCostUsd, a.wouldCostByDimension.rowsWritten, a.wouldCostByDimension.scheduledWakes])).toEqual([
      ['live', '5', '3', '1'],
      ['preview', '3', '0', '3'],
    ]);
  });

  it('leaves every row in the rows lines when the cadence cannot be read', async () => {
    const body = await usageWith(async () => {
      throw new Error('analytics down');
    });
    expect(body).toMatchObject({ scheduledWakesCounted: false, wouldCostUsd: '8', quantities: { rowsWritten: '5000000' } });
    expect(body.quantities).not.toHaveProperty('scheduledWakes');
    expect(body.days[0].wouldCostByDimension).toMatchObject({ rowsWritten: '7' });
  });
});
