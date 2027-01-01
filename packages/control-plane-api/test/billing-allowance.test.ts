import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, scopeId, tenantId, type CloudflareUsageDay } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { allowanceWindow, foldTeamAllowance, overageLines, type AllowanceInputs } from '../src/billing-allowance.js';
import { createControlPlaneApi, DEV_ACTOR_HEADER, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth } from '../src/index.js';

/**
 * A team's month against its free allowance (D-88): the month's closed days of platform usage plus
 * its model calls so far, both at the platform's price, against 5 USD.
 */

describe('allowanceWindow', () => {
  it.each([
    // On the first of the month no day has closed, and the ledger is read up to now.
    ['2026-12', '2026-12-01T10:00:00.000Z', { lastClosedDay: null, current: true, modelsUntil: '2026-12-01T10:00:00.000Z' }],
    ['2026-12', '2026-12-09T10:00:00.000Z', { lastClosedDay: '2026-12-08', current: true, modelsUntil: '2026-12-09T10:00:00.000Z' }],
    // A closed month: every day, and the ledger to the next month's start.
    ['2026-11', '2026-12-09T10:00:00.000Z', { lastClosedDay: '2026-11-30', current: false, modelsUntil: '2026-12-01T00:00:00.000Z' }],
    ['2026-11', '2027-01-15T10:00:00.000Z', { lastClosedDay: '2026-11-30', current: false, modelsUntil: '2026-12-01T00:00:00.000Z' }],
  ])('%s as of %s', (month, now, expected) => {
    expect(allowanceWindow(month, new Date(now))).toMatchObject({ month, firstDay: `${month}-01`, modelsSince: `${month}-01T00:00:00.000Z`, ...expected });
  });

  it.each([
    ['2027-01', '2026-12-09T10:00:00.000Z', '2027-01 has not begun'],
    ['2026-09', '2026-12-09T10:00:00.000Z', '2026-09 is older than the platform keeps whole'],
    ['2026-10', '2027-01-15T10:00:00.000Z', '2026-10 is older than the platform keeps whole'],
  ])('refuses %s as of %s', (month, now, reason) => {
    expect(allowanceWindow(month, new Date(now))).toBe(reason);
  });
});

describe('foldTeamAllowance', () => {
  const closed = allowanceWindow('2026-12', new Date('2027-01-09T10:00:00.000Z'));
  const current = allowanceWindow('2027-01', new Date('2027-01-01T10:00:00.000Z'));
  if (typeof closed === 'string' || typeof current === 'string') throw new Error('fixture windows');
  const prices = { rowsWritten: '3', rowsRead: '0', storage: '0.25', requests: '0', cpu: '0', doRequests: '0', duration: '0', containerMemory: '0', containerCpu: '0', containerDisk: '0', containerEgress: '0' };
  const models = (billedUsd: string) => ({ calls: 2, unpriced: 1, inputTokens: 0, outputTokens: 0, listUsd: billedUsd, billedUsd, zeroRatedCalls: 1, zeroRatedUsd: '0.5' });
  /** December, every closed day read, $3.25 of it on the 31st. */
  const december = (readDays: number): AllowanceInputs['platform'] => ({
    since: '2026-12-01', until: '2026-12-31', readAt: '2027-01-09T10:00:00.000Z', state: 'complete', readDays, totalDays: 31, lastReadAt: null,
    wouldCostUsd: '3.25', liveWouldCostUsd: '3', previewWouldCostUsd: '0.25', chargedUsd: '0', quantities: prices, apps: [],
    days: [
      { day: '2026-12-30', read: false, wouldCostUsd: null, liveWouldCostUsd: null, previewWouldCostUsd: null, quantities: null, wouldCostByDimension: null, byApp: [] },
      { day: '2026-12-31', read: true, wouldCostUsd: '3.25', liveWouldCostUsd: '3', previewWouldCostUsd: '0.25', quantities: prices, wouldCostByDimension: prices, byApp: [] },
    ],
    truncated: false,
  });

  it('adds platform usage and model calls and states what is over the allowance', () => {
    const folded = foldTeamAllowance({ window: closed, readAt: 'now', platform: december(31), models: models('2.1') });
    expect(folded).toMatchObject({
      month: '2026-12', allowanceUsd: '5', usedUsd: '5.35', remainingUsd: '0', overUsd: '0.35', lowerBound: false,
      platform: { usedUsd: '3.25', liveUsd: '3', previewUsd: '0.25', closedDays: 31, readDays: 31, through: '2026-12-31', byDimension: { rowsWritten: '3', storage: '0.25' } },
      models: { usedUsd: '2.1', calls: 2, unpriced: 1, zeroRatedCalls: 1, until: '2027-01-01T00:00:00.000Z' },
    });
  });

  it.each([
    ['a closed day the rollup has not read', closed, december(30)],
    ['the current month, whose today is never read', current, null],
  ] as const)('is a lower bound with %s', (_, window, platform) => {
    const folded = foldTeamAllowance({ window, readAt: 'now', platform, models: models('1') });
    expect(folded).toMatchObject({ lowerBound: true, remainingUsd: platform ? '0.75' : '4', overUsd: '0' });
  });

  it("counts the team's managed tenants in its month, and gives a managed tenant no allowance of its own (D-80)", () => {
    const tenant = { id: 'm', slug: 'tenant-m', name: 'M', usedUsd: '1.5', lowerBound: false };
    const team = foldTeamAllowance({ window: closed, readAt: 'now', platform: december(31), models: models('0'), managed: { tenants: [tenant], truncated: false } });
    expect(team).toMatchObject({ usedUsd: '4.75', remainingUsd: '0.25', lowerBound: false, managed: { usedUsd: '1.5', tenants: [tenant], truncated: false } });
    expect(team.billedThrough).toBeUndefined();
    const truncated = foldTeamAllowance({ window: closed, readAt: 'now', platform: december(31), models: models('0'), managed: { tenants: [], truncated: true } });
    expect(truncated.lowerBound).toBe(true);
    const own = foldTeamAllowance({ window: closed, readAt: 'now', platform: december(31), models: models('0'), billedThrough: 'team' });
    expect(own).toMatchObject({ usedUsd: '3.25', allowanceUsd: null, remainingUsd: null, overUsd: null, billedThrough: 'team' });
  });
});

describe('overageLines (D-80)', () => {
  const month = (own: string, tenants: [string, string][]) =>
    ({
      usedUsd: [own, ...tenants.map(([, used]) => used)].reduce((a, b) => (Number(a) + Number(b)).toFixed(6)),
      platform: { usedUsd: own },
      models: { usedUsd: '0' },
      managed: { tenants: tenants.map(([id, usedUsd]) => ({ id, slug: id, name: id.toUpperCase(), usedUsd })) },
    }) as Parameters<typeof overageLines>[0];

  it('shares the used cents by largest remainder, so the lines less the allowance are the charge', () => {
    // 600 cents used; the floors leave one over, which goes to the first of the two half-cent remainders.
    expect(overageLines(month('0.335', [['a', '2.335'], ['b', '3.33']]), '1.00', 'May')).toEqual([
      { key: 'own', description: "This team's own usage, May", amountMinor: 34 },
      { key: 'managed:b', description: 'Managed tenant B (b), May', amountMinor: 333 },
      { key: 'managed:a', description: 'Managed tenant A (a), May', amountMinor: 233 },
      { key: 'allowance', description: 'Free allowance, May', amountMinor: -500 },
    ]);
  });

  it('names the largest shares up to the cap and puts the rest on one line', () => {
    expect(overageLines(month('0', [['a', '1'], ['b', '2'], ['c', '3']]), '1.00', 'May', 2)).toEqual([
      { key: 'managed:c', description: 'Managed tenant C (c), May', amountMinor: 300 },
      { key: 'managed:b', description: 'Managed tenant B (b), May', amountMinor: 200 },
      { key: 'managed:others', description: '1 more managed tenant, May', amountMinor: 100 },
      { key: 'allowance', description: 'Free allowance, May', amountMinor: -500 },
    ]);
  });

  it('itemises nothing for a team whose managed tenants used less than a cent', () => {
    expect(overageLines(month('6', [['a', '0.004']]), '1.00', 'May')).toBeNull();
  });
});

describe('GET /tenants/:tenantId/billing/allowance', () => {
  const secret = 'billing-allowance-secret';
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse(ulid());
  const A = tenantId.parse(ulid());
  const B = tenantId.parse(ulid());
  /** Provisioned by A (D-80): its month is A's to pay. */
  const M = tenantId.parse(ulid());
  /** Provisioned by M: two levels below A, and still A's to pay. */
  const N = tenantId.parse(ulid());
  const LIVE = scopeId.parse(ulid());
  /** A closed day two days back: the cost rollup reads it, and it is in the month the read asks for. */
  const READ = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
  const MONTH = READ.slice(0, 7);

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const asTenant: Record<string, string> = {};

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-billing-allowance-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, service) });
    for (const [id, slug] of [[A, 'acme'], [B, 'tenant-b']] as const) await host.admin.createTenant(staff, { id, slug, name: slug });
    await host.admin.createTenant(staff, { id: M, slug: 'tenant-m', name: 'Tenant M', provisionedByTenant: A });
    await host.admin.createTenant(staff, { id: N, slug: 'tenant-n', name: 'Tenant N', provisionedByTenant: M });
    asTenant[SERVICE_TOKEN_HEADER] = await mintTenantToken(secret, { tenantId: A });
    // 3M rows written on A's live scope: $3 at list, $6 at the default 100 % markup.
    const usage: CloudflareUsageDay = {
      day: READ,
      workers: [],
      doInvocations: [],
      doObjects: [{ namespaceId: 'ns', objectId: 'a'.repeat(64), rowsRead: 0, rowsWritten: 3_000_000, storageWriteUnits: 0, duration: 0 }],
      namespaces: [],
    };
    const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
    expect((await app.request('/meters/cloudflare-costs/days', { method: 'POST', headers: asStaff, body: JSON.stringify(usage) })).status).toBe(201);
    const at = `${READ}T06:00:00.000Z`;
    await host.admin.recordScopeObject!(staff, { script: 'acme-crm', versionId: null, previewTag: null, attemptedAt: at, tenantId: A, scopeId: LIVE, vertical: 'acme/crm', kind: 'live', objectId: 'a'.repeat(64) });
    // One model call at $1 list each for A, M and N: $1.30 at the model-calls markup.
    for (const tenant of [A, M, N]) {
      await host.admin.recordModelUsage({ requestId: ulid(), line: {
        attribution: { tenant, scope: LIVE, vertical: 'acme/crm', version: '1', operation: 'ask' },
        model: 'provider:model', provider: 'provider', modelId: 'model', reported: true,
        inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, cacheWriteTokens: 0, listUsd: '1', at, elapsedMs: 10,
      } });
    }
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("answers the team's month at the platform's price, its managed tenant's included, over its allowance", async () => {
    const res = await app.request(`/tenants/${A}/billing/allowance?month=${MONTH}`, { headers: asTenant });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({
      month: MONTH, allowanceUsd: '5', usedUsd: '9.9', remainingUsd: '0', overUsd: '4.9',
      // Yesterday has closed and the rollup has not read it, so the month is not whole.
      lowerBound: true,
      platform: { usedUsd: '6', liveUsd: '6', previewUsd: '0', readDays: 1, through: READ, byDimension: { rowsWritten: '6' } },
      models: { usedUsd: '1.3', calls: 1 },
      // D-80: every tenant below A, amounts only, counted in A's month.
      managed: {
        usedUsd: '2.6',
        tenants: [
          { id: M, slug: 'tenant-m', name: 'Tenant M', usedUsd: '1.3', lowerBound: true },
          { id: N, slug: 'tenant-n', name: 'Tenant N', usedUsd: '1.3', lowerBound: true },
        ],
        truncated: false,
      },
    });
    // A managed tenant's own month names the root that pays for it, however deep, and has no allowance.
    for (const managed of [M, N]) {
      const own = await app.request(`/tenants/${managed}/billing/allowance?month=${MONTH}`, { headers: { [DEV_ACTOR_HEADER]: staff } });
      expect(await own.json()).toMatchObject({ usedUsd: '1.3', allowanceUsd: null, overUsd: null, billedThrough: A });
    }
  });

  it.each([
    ['another tenant', () => app.request(`/tenants/${B}/billing/allowance`, { headers: asTenant }), 403],
    ['a month that has not begun', () => app.request(`/tenants/${A}/billing/allowance?month=2999-01`, { headers: asTenant }), 400],
    ['a malformed month', () => app.request(`/tenants/${A}/billing/allowance?month=2026-13`, { headers: asTenant }), 400],
  ] as const)('refuses %s', async (_, request, status) => {
    const res = await request();
    expect(res.status).toBe(status);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
  });

  it('answers 501 as a problem document from a host that keeps no cost rollup', async () => {
    const admin = new Proxy(host.admin, {
      get: (target, key) => (key === 'listCostRollupDays' ? undefined : Reflect.get(target, key).bind?.(target) ?? Reflect.get(target, key)),
    });
    const bare = createControlPlaneApi({ host: Object.create(host, { admin: { value: admin } }), authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, service) });
    const res = await bare.request(`/tenants/${A}/billing/allowance?month=${MONTH}`, { headers: asTenant });
    expect(res.status, await res.clone().text()).toBe(501);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
  });
});
