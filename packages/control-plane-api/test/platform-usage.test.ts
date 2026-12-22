import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, scopeId, tenantId, wfpScriptFeeOf, type CloudflareUsageDay } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { createControlPlaneApi, DEV_ACTOR_HEADER, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { foldStaffPlatformCosts } from '../src/platform-usage.js';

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
    workers: [{ script: 'substrat-router', cpuTimeUs: 1_000_000_000 }],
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
    // The catalog's count is the basis, and the plan includes 1,000 scripts: 1,002 leave two to pay for.
    // Cloudflare's own list is the reconciliation's (`dispatch_scripts`), not a second charge.
    scripts: [{ script: 'substrat-router' }, { script: 'stray-app' }],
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
      residualCostUsd: '0.52',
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
    expect(body.residual).toEqual({
      costUsd: '0.52',
      unmapped: '0',
      platform: '0.02',
      unknown: '0.5',
      days: [{ day: READ, costUsd: '0.52', unmapped: '0', platform: '0.02', unknown: '0.5' }],
    });
    // Scripts in the dispatch namespace have a list price and no tenant price: shown, charged to no one.
    // Two scripts for a month of DAYS_IN_MONTH days is two scripts-days at $0.02 a month each.
    // 1,002 scripts leave two to pay for, charged once on the day whatever the grouping.
    expect(body.unbilled.byDimension).toEqual([{ dimension: 'wfp_catalog_script_days', costUsd: wfpScriptFeeOf(1_002, READ) }]);
    expect(body.unbilled.tenants).toEqual([{ tenantId: null, costUsd: body.unbilled.costUsd }]);
    // The catalog's count, Cloudflare's beside it, and the day's fee on what is over the plan.
    expect(body.scripts).toEqual({ included: 1_000, days: [{ day: READ, catalog: 1_002, cloudflare: 1_010, feeUsd: wfpScriptFeeOf(1_002, READ) }] });
    expect(body.totals.priceUsd).toBe('10');
    // The chart's cuts by dimension and by app each add up to the day's cost and price (attributed + residual); only billed lines carry a price.
    const [day] = body.series.days;
    const total = (rows: { costUsd: string; priceUsd: string }[], k: 'costUsd' | 'priceUsd') => rows.reduce((n, r) => n + Number(r[k]), 0);
    for (const rows of [day.byDimension, day.byVertical]) {
      expect(total(rows, 'costUsd')).toBeCloseTo(11.02, 6);
      expect(total(rows, 'priceUsd')).toBeCloseTo(10, 6);
    }
    expect(body.series.unbilled).toEqual([{ day: READ, dimension: 'wfp_catalog_script_days', tenantId: null, costUsd: wfpScriptFeeOf(1_002, READ) }]);
    expect(body.days.map((d: { day: string; read: boolean }) => [d.day, d.read])).toEqual([[READ, true], [UNREAD, false]]);
    expect(body.rates.find((r: { dimension: string }) => r.dimension === 'rows-written')).toEqual({ dimension: 'rows-written', usd: '1.00', per: 1_000_000, unit: 'rows written' });
  });
});

describe("the catalog's script count on a day no analytics were read for", () => {
  it('is shown and priced, while the day stays unread', () => {
    const out = foldStaffPlatformCosts({
      since: READ,
      until: READ,
      readAt: `${UNREAD}T06:00:00.000Z`,
      reads: [],
      costs: { totals: [{ day: READ, tenantId: null, attribution: 'unmapped', vertical: null, kind: 'live', dimension: 'wfp_catalog_script_days', quantity: '1002' }], scopes: [] },
      requests: { rows: [], truncated: false },
      storage: { rows: [], truncated: false },
      schedule: [],
    });
    expect(out.state).toBe('not-read');
    expect(out.scripts?.days).toEqual([{ day: READ, catalog: 1_002, cloudflare: null, feeUsd: wfpScriptFeeOf(1_002, READ) }]);
    expect(out.unbilled?.costUsd).toBe(wfpScriptFeeOf(1_002, READ));
  });

  it("shares a fee of a few micro-dollars with no holder's share below zero", () => {
    // One script over the plan on a 31-day month: each share rounded on its own would leave the last below zero.
    const day = '2026-12-20';
    const holders = [['996', A], ['1', B], ['1', C], ['1', tenantId.parse(ulid())], ['1', tenantId.parse(ulid())], ['1', tenantId.parse(ulid())]] as const;
    const out = foldStaffPlatformCosts({
      since: day,
      until: day,
      readAt: '2026-12-21T06:00:00.000Z',
      reads: [],
      costs: { totals: holders.map(([quantity, tenant]) => ({ day, tenantId: tenant, attribution: 'scope' as const, vertical: null, kind: 'live' as const, dimension: 'wfp_catalog_script_days' as const, quantity })), scopes: [] },
      requests: { rows: [], truncated: false },
      storage: { rows: [], truncated: false },
      schedule: [],
    });
    expect(out.unbilled!.costUsd).toBe(wfpScriptFeeOf(1_001, day));
    expect(out.unbilled!.tenants.filter((t) => t.costUsd.startsWith('-'))).toEqual([]);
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
