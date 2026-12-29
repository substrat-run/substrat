import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { StaffPlatformCosts, TenantId } from '@substrat-run/contracts';
import { costChartModel, notBilledOf, r2CoverageOf, tenantDaysOf, TOP_N } from '../src/lib/cost-series';
import { Chart } from '../src/views/CostChart';

/** The cost chart's cuts (#3316): each one adds up to the same days, top-N folds the rest, and "billed" leaves the unbilled out. */
const cost = (costUsd: string, priceUsd: string | null, markupUsd: string | null = null) => ({ costUsd, priceUsd, markupUsd, previewCostUsd: '0' });
const tenant = (id: string, c: string, p: string | null, m: string | null = '0') => ({ tenantId: id as TenantId, ...cost(c, p, m), topVerticals: [], days: [{ day: '2026-12-01', ...cost(c, p, m) }, { day: '2026-12-02', ...cost('0', '0', '0') }] });

const reading = {
  days: [{ day: '2026-12-01', read: true, readAt: null, error: null }, { day: '2026-12-02', read: false, readAt: null, error: null }],
  // a: 2 of its 3 is billed at 100 %, and 1 is the platform's own object. b: all billed.
  tenants: [tenant('a', '3', '4', '2'), tenant('b', '1', '2', '1')],
  residual: { costUsd: '0.5', unmapped: '0.1', platform: '0.3', unknown: '0.1', days: [{ day: '2026-12-01', costUsd: '0.5', unmapped: '0.1', platform: '0.3', unknown: '0.1' }] },
  series: {
    days: [{
      day: '2026-12-01',
      byDimension: [{ dimension: 'rows-written', costUsd: '3', priceUsd: '4' }, { dimension: 'requests', costUsd: '1.5', priceUsd: '2' }],
      byVertical: [{ vertical: 'acme/crm', costUsd: '4', priceUsd: '6' }, { vertical: null, costUsd: '0.5', priceUsd: '0' }],
    }],
    unbilled: [{ day: '2026-12-01', dimension: 'wfp_script_days', tenantId: 'a', costUsd: '0.25' }],
  },
} as unknown as StaffPlatformCosts;
const name = (id: string) => `name-${id}`;
const day1 = (m: ReturnType<typeof costChartModel>) => m.dayTotals[0];

describe('costChartModel (#3316)', () => {
  it("keeps the other environment's cost in the chart, so the tenant cut still adds up to the day", () => {
    const moved = {
      ...reading,
      residual: { ...reading.residual, unknown: '0.1', test: '0.4', days: [{ day: '2026-12-01', costUsd: '0.5', unmapped: '0', platform: '0', unknown: '0.1', test: '0.4' }] },
    } as unknown as StaffPlatformCosts;
    const m = costChartModel(moved, 'tenant', 'cost', name);
    expect(m.series.find((s) => s.label === 'Test environment')?.values[0]).toBe('0.4');
    expect(m.series.find((s) => s.label === 'Unattributed')?.values[0]).toBe('0.1');
  });

  it('cuts the same day four ways that add up: cost counts the residual and the script fee, billed neither', () => {
    // 3 + 1 attributed, 0.5 residual, 0.25 script fee.
    for (const b of ['tenant', 'class', 'app'] as const) expect(day1(costChartModel(reading, b, 'cost', name))).toBe('4.75');
    expect(costChartModel(reading, 'tenant', 'cost', name).series.map((s) => [s.label, s.tenantId])).toEqual([['name-a', 'a'], ['name-b', 'b'], ['Platform', undefined], ['Unattributed', undefined]]);
    expect(costChartModel(reading, 'class', 'cost', name).series.map((s) => s.label)).toEqual(['DO rows written', 'Requests', 'Script fee']);
    expect(day1(costChartModel(reading, 'tenant', 'billed', name))).toBe('6');
    expect(costChartModel(reading, 'class', 'billed', name).series.map((s) => s.label)).toEqual(['DO rows written', 'Requests']);
  });

  it("labels R2 by operation class and storage, and files the platform's buckets under Platform, a tenant's under it (#3316)", () => {
    const r2 = {
      ...reading,
      series: {
        ...reading.series!,
        unbilled: [
          { day: '2026-12-01', dimension: 'r2_storage_bytes', tenantId: null, costUsd: '0.5' },
          { day: '2026-12-01', dimension: 'r2_class_a_ops', tenantId: 'b', costUsd: '0.2' },
          { day: '2026-12-01', dimension: 'r2_class_b_ops', tenantId: null, costUsd: '0.1' },
        ],
      },
    } as unknown as StaffPlatformCosts;
    expect(costChartModel(r2, 'class', 'cost', name).series.map((s) => [s.label, s.total])).toEqual([
      ['DO rows written', '3'], ['Requests', '1.5'], ['R2 storage', '0.5'], ['R2 class A operations', '0.2'], ['R2 class B operations', '0.1'],
    ]);
    // Platform 0.3 of residual and 0.6 of R2; b's 1 and its R2 0.2.
    expect(costChartModel(r2, 'tenant', 'cost', name).series.map((s) => [s.label, s.total])).toEqual([
      ['name-a', '3'], ['name-b', '1.2'], ['Platform', '0.9'], ['Unattributed', '0.2'],
    ]);
  });

  it('sums R2 over the days it was read and names the days it was not, never as $0 (#3316)', () => {
    const days = [
      { day: '2026-12-01', read: true, costUsd: '0.5' },
      { day: '2026-12-02', read: false, costUsd: null },
      { day: '2026-12-03', read: true, costUsd: '0.25' },
    ];
    expect(r2CoverageOf({ ...reading, r2: { days } } as unknown as StaffPlatformCosts)).toEqual({ costUsd: '0.75', readDays: 2, totalDays: 3, notRead: ['2026-12-02'] });
    const none = { ...reading, r2: { days: days.map((d) => ({ ...d, read: false, costUsd: null })) } } as unknown as StaffPlatformCosts;
    expect(r2CoverageOf(none)).toEqual({ costUsd: null, readDays: 0, totalDays: 3, notRead: days.map((d) => d.day) });
    // A plane from before R2 says nothing of it.
    expect(r2CoverageOf(reading)).toBeNull();
  });

  it("sets cost, billed and not billed side by side: cost less not billed is what the price was made from", () => {
    const margin = costChartModel(reading, 'margin', 'cost', name).series.map((s) => [s.label, s.values[0]]);
    // Not billed: a's own object 1, the residual 0.5, the script fee 0.25. 4.75 - 1.75 = 3 = 6 billed - 3 markup.
    expect(margin).toEqual([['Cost', '4.75'], ['Billed', '6'], ['Not billed', '1.75']]);
    const perTenant = costChartModel(reading, 'tenant', 'unbilled', name);
    // b is wholly billed, so it is not in the cut; the platform's scripts are apart from the unattributed.
    expect(perTenant.series.map((s) => [s.label, s.values[0]])).toEqual([['name-a', '1.25'], ['Platform', '0.3'], ['Unattributed', '0.2']]);
    expect(day1(perTenant)).toBe('1.75');
  });

  it('counts a preview priced at cost as billed, and a cost with no price as not billed', () => {
    expect(notBilledOf({ costUsd: '3', priceUsd: '3', markupUsd: '0' })).toBe('0');
    expect(notBilledOf({ costUsd: '3', priceUsd: null, markupUsd: null })).toBe('3');
  });

  it("lists a tenant's script fee per day beside what is not billed, on a day without usage too", () => {
    const unbilled = [...reading.series!.unbilled, { ...reading.series!.unbilled[0]!, day: '2026-12-03', costUsd: '0.5' }];
    const days = tenantDaysOf({ ...reading, series: { ...reading.series!, unbilled } }, reading.tenants[0]!);
    expect(days.map((d) => [d.day, d.scriptsUsd])).toEqual([['2026-12-01', '0.25'], ['2026-12-02', '0'], ['2026-12-03', '0.5']]);
    expect([notBilledOf(days[0]!), notBilledOf(days[2]!)]).toEqual(['1', '0']);
    expect(tenantDaysOf({ ...reading, series: undefined }, reading.tenants[0]!).every((d) => d.scriptsUsd === null)).toBe(true);
  });

  it('keeps the largest few and folds the rest into one other, which opens nothing', () => {
    const many = { ...reading, tenants: Array.from({ length: TOP_N + 3 }, (_, i) => tenant(`t${i}`, String(i + 1), String(i + 1))) } as unknown as StaffPlatformCosts;
    const m = costChartModel(many, 'tenant', 'cost', name);
    expect(m.series).toHaveLength(TOP_N + 1);
    const other = m.series.at(-1)!;
    expect(other).toMatchObject({ other: true, label: expect.stringMatching(/^Other \(\d+\)$/) });
    expect(other.tenantId).toBeUndefined();
    expect(day1(m)).toBe('66.75'); // 1+…+11, the residual's 0.5 and the script fee's 0.25: folding loses nothing
  });
});

describe('Chart', () => {
  it('draws one rect per series and day with a value, a legend that opens tenants, and an accessible summary', () => {
    const model = costChartModel(reading, 'tenant', 'cost', name);
    const html = renderToString(createElement(Chart, { model, stacked: true, label: 'Tenant, cost', onOpenTenant: () => {} }));
    expect((html.match(/<rect/g) ?? []).length).toBe(4 + 1); // four series on day 1, a tick for the unread day
    expect(html).toContain('aria-label="Open name-a"');
    expect(html).not.toContain('Open Unattributed');
    expect(html).toMatch(/aria-label="Cost per day, Tenant, cost: name-a \$3\.25/);
  });
});
