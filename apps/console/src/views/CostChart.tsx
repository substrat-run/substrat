import { useCallback, useEffect, useMemo, useState } from 'react';
import type { StaffPlatformCosts, Tenant, TenantId } from '@substrat-run/contracts';
import { Card, Segmented } from '../components';
import type { Api } from '../lib/api';
import { ApiError } from '../lib/api';
import { colorOf, costChartModel, fmtUsd, hasSeries } from '../lib/cost-series';
import type { Breakdown, ChartSeries, CostChartModel, Metric } from '../lib/cost-series';

/**
 * Cost and billing per day (#3316), staff only, above the tables of the same reading. One stacked
 * bar per UTC day, cut by tenant, Cloudflare cost class, or app, or three bars (cost, billed and not
 * billed) that compare. The eight largest series are kept and the rest folded into "other"; a tenant's
 * segment or legend entry opens it, as the table's name does.
 *
 * It reads `GET /meters/platform-costs` itself, for its own period, and draws with plain SVG like
 * the connector chart beside it: no chart library. The plane did the arithmetic; this view only adds
 * decimal strings for the folded rest and the day's total.
 */

type Period = '7' | '30' | '90';
const PERIODS: { value: Period; label: string }[] = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
];
const BREAKDOWNS: { value: Breakdown; label: string }[] = [
  { value: 'tenant', label: 'Tenant' },
  { value: 'class', label: 'Cost class' },
  { value: 'app', label: 'App' },
  { value: 'margin', label: 'Cost vs billed' },
];
const METRICS: { value: Metric; label: string }[] = [
  { value: 'cost', label: 'Cost' },
  { value: 'billed', label: 'Billed' },
];
/** The cuts by class and app carry no markup, so what is not billed is known per tenant only. */
const TENANT_METRICS: typeof METRICS = [...METRICS, { value: 'unbilled', label: 'Not billed' }];
/** What each figure is, under the chart: the three do not compare without it. */
const FIGURES =
  "Billed: live usage at cost plus markup; previews are priced at cost (no markup). Not billed: cost in no tenant's price, which is the platform's own objects and scripts, what no tenant could be named for, and the script fee. Cost less Not billed is the cost Billed was priced from.";

const H = 120;
const muted = { color: 'var(--text-tertiary)' } as const;
const plain = { background: 'none', border: 0, padding: 0, margin: 0, font: 'inherit', color: 'inherit', cursor: 'pointer', textAlign: 'left' } as const;

export function CostChart({ api, tenants, onOpenTenant }: { api: Api; tenants: Map<TenantId, Tenant>; onOpenTenant: (id: TenantId) => void }) {
  const [period, setPeriod] = useState<Period>('30');
  const [breakdown, setBreakdown] = useState<Breakdown>('tenant');
  const [metric, setMetric] = useState<Metric>('cost');
  const [reading, setReading] = useState<StaffPlatformCosts | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A slower answer for the period before must not replace the one now selected.
  const load = useCallback(() => {
    let current = true;
    setReading(null);
    setError(null);
    api
      .readPlatformCosts({ days: Number(period) })
      .then((r) => { if (current) setReading(r); })
      .catch((e: Error) => { if (current) setError(e instanceof ApiError && e.status === 501 ? 'This control plane keeps no Cloudflare cost rollup.' : e.message); });
    return () => { current = false; };
  }, [api, period]);
  useEffect(load, [load]);

  const nameOf = useCallback((id: string) => tenants.get(id as TenantId)?.name ?? id, [tenants]);
  // An older plane has no per-day cuts by class or app: say so rather than draw an empty chart.
  const cut = reading && !hasSeries(reading) && (breakdown === 'class' || breakdown === 'app') ? 'This control plane does not yet report cost per class or app per day.' : null;
  // "Not billed" is a tenant cut; another cut reads as cost.
  const shown: Metric = metric === 'unbilled' && breakdown !== 'tenant' ? 'cost' : metric;
  const model = useMemo(() => (reading && !cut ? costChartModel(reading, breakdown, shown, nameOf) : null), [reading, cut, breakdown, shown, nameOf]);

  return (
    <Card
      title="Cost and billing per day"
      description="What the platform pays Cloudflare (list price) and what tenants are charged, per closed UTC day. The tables below hold the same figures."
      actions={
        <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap' }}>
          <Segmented label="Breakdown" options={BREAKDOWNS} value={breakdown} onChange={setBreakdown} />
          {breakdown !== 'margin' && <Segmented label="Measure" options={breakdown === 'tenant' ? TENANT_METRICS : METRICS} value={shown} onChange={setMetric} />}
          <Segmented label="Period" options={PERIODS} value={period} onChange={setPeriod} />
        </span>
      }
    >
      {error ? (
        <div role="alert" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{error}</div>
      ) : !reading ? (
        <div role="status" style={{ fontSize: 13, ...muted }}>Reading…</div>
      ) : cut ? (
        <div role="status" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{cut}</div>
      ) : reading.state === 'not-read' ? (
        <div role="status" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>The cost rollup has read no day in this period, so there is nothing to draw. Nothing here means zero usage.</div>
      ) : model && model.series.length === 0 ? (
        <div role="status" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>The days read hold no {shown === 'cost' ? '' : shown === 'billed' ? 'billed ' : 'unbilled '}usage in this cut.</div>
      ) : model ? (
        <>
          <Chart model={model} stacked={breakdown !== 'margin'} label={`${BREAKDOWNS.find((b) => b.value === breakdown)!.label}, ${breakdown === 'margin' ? 'cost, billed and not billed' : shown === 'unbilled' ? 'not billed' : shown}`} onOpenTenant={onOpenTenant} />
          <p style={{ margin: '10px 0 0', fontSize: 12, ...muted }}>{FIGURES}</p>
        </>
      ) : null}
    </Card>
  );
}

/** The bars, legend and tooltip for one model — exported for its test. */
export function Chart({ model, stacked, label, onOpenTenant }: { model: CostChartModel; stacked: boolean; label: string; onOpenTenant: (id: TenantId) => void }) {
  const [hover, setHover] = useState<number | null>(null);
  const n = model.days.length;
  const lanes = stacked ? 1 : model.series.length;
  const peak = Math.max(
    0,
    ...(stacked ? model.dayTotals : model.series.flatMap((s) => s.values)).map(Number),
  ) || 1;
  const open = (s: ChartSeries) => { if (s.tenantId) onOpenTenant(s.tenantId as TenantId); };

  return (
    <div style={{ display: 'grid', gap: 10, position: 'relative' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontFamily: 'var(--font-mono)', ...muted }}>
        <span>peak {fmtUsd(String(peak))} / day</span>
        <span>{model.days[0]!.day} – {model.days[n - 1]!.day}</span>
      </div>
      <svg
        viewBox={`0 0 ${n * 10} ${H}`}
        preserveAspectRatio="none"
        style={{ width: '100%', height: 160, display: 'block', background: 'var(--surface-inset)', borderRadius: 6 }}
        role="img"
        tabIndex={0}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setHover(Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * n))));
        }}
        onMouseLeave={() => setHover(null)}
        onFocus={() => setHover((h) => h ?? n - 1)}
        onBlur={() => setHover(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') { e.preventDefault(); setHover((h) => Math.max(0, (h ?? n) - 1)); }
          if (e.key === 'ArrowRight') { e.preventDefault(); setHover((h) => Math.min(n - 1, (h ?? -1) + 1)); }
          if (e.key === 'Escape') setHover(null);
        }}
        aria-label={`Cost per day, ${label}: ${model.series.map((s) => `${s.label} ${fmtUsd(s.total)}`).join(', ')}`}
      >
        {model.days.map((d, i) => {
          const x = i * 10;
          let y = H;
          return (
            <g key={d.day}>
              {!d.read && <rect x={x + 1} y={H - 2} width={8} height={2} fill="var(--text-tertiary)" opacity={0.5} />}
              {model.series.map((s, si) => {
                const v = Number(s.values[i]);
                const h = (v / peak) * (H - 4);
                if (!(h > 0)) return null;
                const w = 8 / lanes;
                const rx = stacked ? x + 1 : x + 1 + si * w;
                if (stacked) y -= h;
                const top = stacked ? y : H - h;
                return (
                  <rect
                    key={s.key}
                    x={rx}
                    y={top}
                    width={w}
                    height={h}
                    fill={colorOf(s, si)}
                    stroke="var(--surface-card)"
                    strokeWidth={0.4}
                    style={s.tenantId ? { cursor: 'pointer' } : undefined}
                    onClick={() => open(s)}
                  />
                );
              })}
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <div
          role="tooltip"
          style={{
            position: 'absolute', top: 18, [hover > n / 2 ? 'left' : 'right']: 8, zIndex: 2, pointerEvents: 'none',
            background: 'var(--surface-raised)', border: '1px solid var(--border-default)', borderRadius: 6, padding: '8px 10px',
            fontSize: 12, boxShadow: '0 4px 14px rgba(0,0,0,.18)', minWidth: 180,
          }}
        >
          <div style={{ fontFamily: 'var(--font-mono)', marginBottom: 4, fontWeight: 600 }}>
            {model.days[hover]!.day}{!model.days[hover]!.read && <span style={{ fontWeight: 400, ...muted }}> · not read</span>}
          </div>
          {model.series.map((s, si) => (
            <div key={s.key} style={{ display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'space-between' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span aria-hidden style={{ width: 8, height: 8, borderRadius: 2, background: colorOf(s, si), display: 'inline-block' }} />
                {s.label}
              </span>
              <span style={{ fontFamily: 'var(--font-mono)' }}>{fmtUsd(s.values[hover]!)}</span>
            </div>
          ))}
          {stacked && (
            <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid var(--border-subtle)', marginTop: 4, paddingTop: 4, fontWeight: 600 }}>
              <span>Total</span>
              <span style={{ fontFamily: 'var(--font-mono)' }}>{fmtUsd(model.dayTotals[hover]!)}</span>
            </div>
          )}
        </div>
      )}
      <ul style={{ display: 'flex', gap: '4px 14px', flexWrap: 'wrap', listStyle: 'none', margin: 0, padding: 0, fontSize: 12.5 }} aria-label="Legend">
        {model.series.map((s, si) => (
          <li key={s.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span aria-hidden style={{ width: 10, height: 10, borderRadius: 2, background: colorOf(s, si), display: 'inline-block' }} />
            {s.tenantId ? (
              <button type="button" onClick={() => open(s)} style={plain} aria-label={`Open ${s.label}`}>{s.label}</button>
            ) : (
              <span>{s.label}</span>
            )}
            <span style={{ fontFamily: 'var(--font-mono)', ...muted }}>{fmtUsd(s.total)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

