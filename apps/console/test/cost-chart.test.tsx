import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { StaffPlatformCosts, TenantId } from '@substrat-run/contracts';
import { costChartModel, TOP_N } from '../src/lib/cost-series';
import { Chart } from '../src/views/CostChart';

/** The cost chart's cuts (#3316): each one adds up to the same days, top-N folds the rest, and "billed" leaves the unbilled out. */
const cost = (costUsd: string, priceUsd: string | null) => ({ costUsd, priceUsd, markupUsd: null, previewCostUsd: '0' });
const tenant = (id: string, c: string, p: string | null) => ({ tenantId: id as TenantId, ...cost(c, p), topVerticals: [], days: [{ day: '2026-12-01', ...cost(c, p) }, { day: '2026-12-02', ...cost('0', '0') }] });

const reading = {
  days: [{ day: '2026-12-01', read: true, readAt: null, error: null }, { day: '2026-12-02', read: false, readAt: null, error: null }],
  tenants: [tenant('a', '3', '4'), tenant('b', '1', '2')],
  residual: { costUsd: '0.5', unmapped: '0.5', platform: '0', unknown: '0', days: [{ day: '2026-12-01', costUsd: '0.5', unmapped: '0.5', platform: '0', unknown: '0' }] },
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
  it('cuts the same day four ways that add up: cost counts the residual and the script fee, billed neither', () => {
    // 3 + 1 attributed, 0.5 residual, 0.25 script fee.
    for (const b of ['tenant', 'class', 'app'] as const) expect(day1(costChartModel(reading, b, 'cost', name))).toBe('4.75');
    expect(costChartModel(reading, 'tenant', 'cost', name).series.map((s) => [s.label, s.tenantId])).toEqual([['name-a', 'a'], ['name-b', 'b'], ['Unattributed', undefined]]);
    expect(costChartModel(reading, 'class', 'cost', name).series.map((s) => s.label)).toEqual(['DO rows written', 'Requests', 'Script fee']);
    expect(day1(costChartModel(reading, 'tenant', 'billed', name))).toBe('6');
    expect(costChartModel(reading, 'class', 'billed', name).series.map((s) => s.label)).toEqual(['DO rows written', 'Requests']);
    const [c, b] = costChartModel(reading, 'margin', 'cost', name).series;
    expect([c!.label, c!.values[0], b!.label, b!.values[0]]).toEqual(['Cost', '4.75', 'Billed', '6']);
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
    expect((html.match(/<rect/g) ?? []).length).toBe(3 + 1); // three series on day 1, a tick for the unread day
    expect(html).toContain('aria-label="Open name-a"');
    expect(html).not.toContain('Open Unattributed');
    expect(html).toMatch(/aria-label="Cost per day, Tenant, cost: name-a \$3\.25/);
  });
});
