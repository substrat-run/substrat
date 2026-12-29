import { useCallback, useEffect, useState } from 'react';
import type { StaffPlatformCosts, Tenant, TenantId } from '@substrat-run/contracts';
import { Badge, Card, Segmented, Stat, Table } from '../components';
import type { TableColumn } from '../components';
import type { Api } from '../lib/api';
import { ApiError } from '../lib/api';
import { DIMENSION_LABEL, notBilledOf, r2CoverageOf, tenantDaysOf } from '../lib/cost-series';
import { notBilledCost, type NotBilled } from '../lib/not-billed';

/**
 * Platform cost (#3316), staff only: what each tenant's usage costs the platform at Cloudflare's
 * list price, the markup the schedule adds and the price a tenant would see, side by side, per
 * tenant and per day. The residual is the part of the account's usage no tenant is charged for:
 * objects no scope owns (`unmapped`), the platform's own scripts (`platform`), scripts the
 * directory has no vertical for (`unknown`).
 *
 * Each tenant's cost is split by how it was attributed (`costAttribution`). Two attributions name a
 * tenant without billing it (`object`: the platform's own object for the tenant, such as its
 * directory; `installation`: an installation's objects that hold no scope): they count in the cost
 * column and the "Not billed" figure, and in no price or markup.
 *
 * Every figure is the plane's decimal string; this view formats, it never computes a price.
 */

type Tenantly = StaffPlatformCosts['tenants'][number];
type Period = '7' | '30' | '90';
const PERIODS: { value: Period; label: string }[] = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
];

/** Display only: the plane did the arithmetic in decimal strings. */
const usd = (s: string | null) =>
  s === null
    ? '—'
    : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(s));
const share = (part: string, whole: string) => (Number(whole) > 0 ? `${Math.round((Number(part) / Number(whole)) * 100)}%` : '—');
const mono = { fontFamily: 'var(--font-mono)' } as const;
const muted = { color: 'var(--text-tertiary)' } as const;
/** How each attribution reached its tenant, in a staff reader's words. */
const ATTRIBUTION_LABEL: Record<string, string> = {
  scope: 'scope',
  script: 'app script',
  line: 'log line',
  copy: 'preview copy',
  container: 'container',
  object: 'platform object',
  installation: 'installation',
};
const ATTRIBUTION_KEY =
  'scope: the scope\'s own object · app script: CPU and requests of the app\'s script, to its owner · log line: a line naming its scope · preview copy: a preview script one tenant\'s copies hold · container: the tenant the container was started for · platform object: the platform\'s object named for the tenant (its directory), not billed · installation: objects holding no scope in a script only this tenant\'s scopes run in (sweeper, broker, config, identity), not billed';
const attributedBy = (r: { byAttribution?: { attribution: string; costUsd: string }[] }) =>
  r.byAttribution ? r.byAttribution.map((a) => `${ATTRIBUTION_LABEL[a.attribution] ?? a.attribution} ${usd(a.costUsd)}`).join(' · ') : '—';

/** A text-like button: reset only what draws a box, so the browser's focus ring still shows. */
const plain = { background: 'none', border: 0, padding: 0, margin: 0, font: 'inherit', color: 'inherit', cursor: 'pointer' } as const;

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
type Shown = 'all' | 'not-billable';
const SHOWN: { value: Shown; label: string }[] = [
  { value: 'all', label: 'All tenants' },
  { value: 'not-billable', label: 'Not-billable teams' },
];

export function PlatformCosts({
  api,
  tenants,
  onOpenTenant,
  notBilled,
}: {
  api: Api;
  tenants: Map<TenantId, Tenant>;
  onOpenTenant: (id: TenantId) => void;
  /**
   * Tenants staff marked not billable, or whose payer is (D-88 amendment, proposed): badged, filterable and
   * summed. Undefined while the fleet's grants are unread or failed to read: the sum then reads as unavailable
   * and the filter is withheld, never as zero teams.
   */
  notBilled?: ReadonlyMap<TenantId, NotBilled>;
}) {
  const [period, setPeriod] = useState<Period>('30');
  const [shown, setShown] = useState<Shown>('all');
  const [reading, setReading] = useState<StaffPlatformCosts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | undefined>();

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

  // #3316: R2 over the days its R2 was read; the others are unknown, never $0.
  const r2 = reading ? r2CoverageOf(reading) : null;
  const nameOf = (id: string) => tenants.get(id as TenantId)?.name ?? id;
  // Cost Cloudflare charges the account that no tenant is billed on, per tenant (the scripts a tenant's
  // versions and previews leave in the dispatch namespace, and its own R2 file buckets): list price, no
  // markup, charged to no one.
  const unbilledOf = new Map((reading?.unbilled?.tenants ?? []).map((t) => [t.tenantId, t.costUsd]));
  const priced = <T extends { costUsd: string; markupUsd: string | null; priceUsd: string | null; previewCostUsd: string }>(): TableColumn<T>[] => [
    { header: 'Cost', align: 'right', render: (r) => <span style={mono}>{usd(r.costUsd)}</span> },
    { header: 'Markup', align: 'right', render: (r) => <span style={{ ...mono, ...muted }}>{usd(r.markupUsd)}</span> },
    { header: 'Price', align: 'right', render: (r) => <span style={{ ...mono, fontWeight: 600 }}>{usd(r.priceUsd)}</span> },
    { header: 'Preview share', align: 'right', render: (r) => share(r.previewCostUsd, r.costUsd) },
  ];
  const tenantColumns: TableColumn<Tenantly>[] = [
    {
      header: 'Tenant',
      render: (r) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          {/* The keyboard's way to the per-day costs: a row click is a pointer's only. */}
          <button
            type="button"
            aria-expanded={open === r.tenantId}
            aria-label={`${open === r.tenantId ? 'Hide' : 'Show'} daily costs for ${nameOf(r.tenantId)}`}
            onClick={(e) => { e.stopPropagation(); setOpen(open === r.tenantId ? undefined : r.tenantId); }}
            style={{ ...plain, width: 16, color: 'var(--text-tertiary)' }}
          >
            {open === r.tenantId ? '▾' : '▸'}
          </button>
          <button type="button" onClick={(e) => { e.stopPropagation(); onOpenTenant(r.tenantId); }} style={{ ...plain, fontWeight: 500 }}>
            {nameOf(r.tenantId)}
          </button>
          {notBilled?.has(r.tenantId as TenantId) && (
            <Badge status="warning">Not billed</Badge>
          )}
        </span>
      ),
    },
    ...priced<Tenantly>(),
    { header: 'Not billed', align: 'right', render: (r) => <span style={{ ...mono, ...muted }}>{usd(r.unbilledCostUsd ?? null)}</span> },
    {
      header: 'Attributed by',
      render: (r) => <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{attributedBy(r)}</span>,
    },
    { header: 'Scripts and R2 (list)', align: 'right', render: (r) => <span style={{ ...mono, ...muted }}>{usd(unbilledOf.get(r.tenantId) ?? '0')}</span> },
    {
      header: 'Top verticals',
      render: (r) => (
        <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
          {r.topVerticals.map((v) => `${v.vertical ?? 'no app'} ${usd(v.costUsd)}`).join(' · ')}
        </span>
      ),
    },
  ];
  const dayColumns: TableColumn<ReturnType<typeof tenantDaysOf>[number]>[] = [
    ...priced<ReturnType<typeof tenantDaysOf>[number]>(),
    { header: 'Not billed', align: 'right', render: (r) => <span style={{ ...mono, ...muted }}>{usd(notBilledOf(r))}</span> },
    { header: 'Scripts and R2 (list)', align: 'right', render: (r) => <span style={{ ...mono, ...muted }}>{usd(r.scriptsUsd)}</span> },
  ];
  const residualColumns: TableColumn<StaffPlatformCosts['residual']['days'][number]>[] = [
    { header: 'Day', key: 'day', mono: true },
    { header: 'Unmapped', align: 'right', render: (r) => <span style={mono}>{usd(r.unmapped)}</span> },
    { header: 'Platform', align: 'right', render: (r) => <span style={mono}>{usd(r.platform)}</span> },
    { header: 'Unknown', align: 'right', render: (r) => <span style={mono}>{usd(r.unknown)}</span> },
    { header: 'Test environment', align: 'right', render: (r) => <span style={mono}>{usd(r.test ?? '0')}</span> },
    { header: 'Total', align: 'right', render: (r) => <span style={{ ...mono, fontWeight: 600 }}>{usd(r.costUsd)}</span> },
  ];

  const coverage = reading
    ? `${reading.since} – ${reading.until} · ${reading.readDays} of ${reading.totalDays} days read${reading.lastReadAt ? `, last ${new Date(reading.lastReadAt).toLocaleString()}` : ''}${reading.truncated ? ' · request or storage rows capped: a lower bound' : ''}`
    : 'Reading…';
  const scriptColumns: TableColumn<NonNullable<StaffPlatformCosts['scripts']>['days'][number]>[] = [
    { header: 'Day', key: 'day', mono: true },
    { header: 'Cloudflare', align: 'right', render: (r) => <span style={mono}>{r.cloudflare === null ? 'not read' : r.cloudflare.toLocaleString()}</span> },
    { header: 'Over plan', align: 'right', render: (r) => <span style={mono}>{r.cloudflare === null ? '—' : Math.max(0, r.cloudflare - (reading?.scripts?.included ?? 0)).toLocaleString()}</span> },
    { header: 'Fee that day', align: 'right', render: (r) => <span style={{ ...mono, fontWeight: 600 }}>{usd(r.feeUsd)}</span> },
    { header: 'Our catalog', align: 'right', render: (r) => <span style={{ ...mono, ...muted }}>{r.catalog === null ? 'not counted' : r.catalog.toLocaleString()}</span> },
    {
      header: 'Catalog − Cloudflare',
      align: 'right',
      render: (r) => <span style={{ ...mono, ...muted }}>{r.cloudflare === null || r.catalog === null ? '—' : (r.catalog - r.cloudflare).toLocaleString()}</span>,
    },
  ];
  const failing = reading?.days.filter((d) => !d.read && d.error) ?? [];
  // Shown on an unread period too: the catalog's count needs no analytics (it has no fee).
  const scriptCount = reading?.scripts && (
    <div>
      <div style={{ fontSize: 13, fontWeight: 600, margin: '4px 0 8px' }}>
        Script count{' '}
        <span style={{ fontWeight: 400, ...muted }}>
          the fee is on Cloudflare's count when the day was read: the first {reading.scripts.included.toLocaleString()} are in the plan, each one beyond costs $0.02 a month. Our catalog is only compared with it, and still counts scripts deleted straight at Cloudflare
        </span>
      </div>
      {reading.scripts.days.some((d) => d.cloudflare === null) && (
        <div role="status" style={{ fontSize: 13, marginBottom: 8, color: 'var(--text-secondary)' }}>
          <Badge status="warning">No Cloudflare count</Badge>{' '}
          Some days have no count from Cloudflare, so their script fee is unknown and in no figure here. Reading it takes a token with Workers Scripts Read and a dispatch namespace.
        </div>
      )}
      <Table label="Script count per day" columns={scriptColumns} rows={[...reading.scripts.days].reverse()} paged emptyText="No day has a script count yet." />
    </div>
  );

  return (
    <Card
      title="Platform cost (Cloudflare)"
      description={`Attributed cost at list price, the markup in force each day, and the price a tenant sees. ${coverage}`}
      actions={<Segmented label="Period" options={PERIODS} value={period} onChange={setPeriod} />}
    >
      {error ? (
        <div role="alert" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{error}</div>
      ) : !reading ? null : reading.state === 'not-read' ? (
        <div role="status" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
          <strong>The cost rollup has read no day in this period.</strong> The scheduled pass reads each closed day after 03:00 UTC (and catches up three days per pass); a backfilled day appears once it is loaded. Nothing here means zero usage.
          {failing.length > 0 && <> Last failure: <span style={mono}>{failing[failing.length - 1]!.error}</span></>}
          {scriptCount}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
            <Stat label="Attributed cost" value={usd(reading.totals.costUsd)} meta="list price, before allowances" />
            <Stat label="Markup" value={usd(reading.totals.markupUsd)} meta="price − billed cost, per the schedule" />
            <Stat label="Price" value={usd(reading.totals.priceUsd)} meta="what tenants would be charged; previews at cost, no markup" />
            <Stat label="Preview share" value={share(reading.totals.previewCostUsd, reading.totals.costUsd)} meta={`${usd(reading.totals.previewCostUsd)} of cost`} />
            <Stat label="Not billed" value={usd(reading.totals.unbilledCostUsd ?? null)} meta="attributed, in no tenant's price" />
            <Stat label="Unattributed" value={usd(reading.totals.residualCostUsd)} meta="cost no tenant is charged for" />
            <Stat
              label="Not-billable teams"
              value={notBilled ? usd(notBilledCost(reading.tenants, (r) => r.costUsd, notBilled)) : '—'}
              meta={
                notBilled
                  ? `attributed cost of the ${plural(new Set([...notBilled.values()].map((n) => n.payer)).size, 'team')} staff marked not billable, and the tenants they pay for`
                  : 'unavailable until the fleet directory is read'
              }
            />
            {reading.unbilled && (
              <Stat
                label="Scripts and R2"
                value={usd(reading.unbilled.costUsd)}
                meta={`${reading.unbilled.byDimension.map((d) => `${DIMENSION_LABEL[d.dimension] ?? d.dimension} ${usd(d.costUsd)}`).join(' · ') || 'nothing'}; list price before the free tier, charged to no tenant`}
              />
            )}
            {r2 && (
              <Stat
                label="R2"
                value={r2.costUsd === null ? 'not read' : usd(r2.costUsd)}
                meta={
                  r2.notRead.length === 0
                    ? `read on all ${r2.totalDays} days; in the figure beside it`
                    : `read on ${r2.readDays} of ${r2.totalDays} days, the figure for those only; not read: ${r2.notRead.length > 3 ? `${r2.notRead.slice(0, 3).join(', ')} and ${r2.notRead.length - 3} more` : r2.notRead.join(', ')}`
                }
              />
            )}
          </div>
          {reading.totals.byAttribution && (
            <div style={{ fontSize: 13 }}>
              <span style={{ fontWeight: 600 }}>Attributed by</span> <span style={muted}>{attributedBy(reading.totals)}</span>
              <div style={{ fontSize: 12, marginTop: 4, ...muted }}>{ATTRIBUTION_KEY}</div>
            </div>
          )}
          {reading.state === 'empty' && (
            <div role="status" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              The read days hold no usage at all: no tenant and no residual.
            </div>
          )}
          {failing.length > 0 && (
            <div style={{ fontSize: 13 }}>
              <Badge status="warning">{failing.length} {failing.length === 1 ? 'day' : 'days'} failing</Badge>{' '}
              <span style={muted}>{failing.map((d) => d.day).join(', ')}</span>
            </div>
          )}
          {notBilled && (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Segmented label="Tenants shown" options={SHOWN} value={shown} onChange={setShown} />
            </div>
          )}
          <Table
            label="Platform cost per tenant"
            columns={tenantColumns}
            rows={shown === 'all' || !notBilled ? reading.tenants : reading.tenants.filter((r) => notBilled.has(r.tenantId as TenantId))}
            rowKey={(r) => r.tenantId}
            expanded={open}
            onRowClick={(r) => setOpen(open === r.tenantId ? undefined : r.tenantId)}
            detail={(r) => (
              <Table label={`Per day for ${nameOf(r.tenantId)}`} columns={[{ header: 'Day', key: 'day', mono: true }, ...dayColumns]} rows={tenantDaysOf(reading, r).reverse()} paged />
            )}
            emptyText="No tenant has attributed usage on the read days."
          />
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, margin: '4px 0 8px' }}>
              Unattributed residual · {usd(reading.residual.costUsd)}{' '}
              <span style={{ fontWeight: 400, ...muted }}>
                unmapped {usd(reading.residual.unmapped)} · platform {usd(reading.residual.platform)} · unknown {usd(reading.residual.unknown)}
                {reading.residual.test === undefined ? '' : ` · test environment ${usd(reading.residual.test)}`}
              </span>
            </div>
            {reading.residual.scripts !== undefined && reading.residual.scripts.length > 0 ? (
              <div style={{ fontSize: 12, margin: '0 0 8px', ...muted }}>
                By script: {reading.residual.scripts.slice(0, 10).map((s) => `${s.script} (${s.attribution}) ${usd(s.costUsd)}`).join(' · ')}
              </div>
            ) : null}
            <Table label="Unattributed residual per day" columns={residualColumns} rows={[...reading.residual.days].reverse()} paged emptyText="Everything read is attributed to a tenant." />
          </div>
          {scriptCount}
          <p style={{ margin: 0, fontSize: 12, ...muted }}>
            List rates: {reading.rates.map((r) => `${r.dimension} $${r.usd} per ${r.per.toLocaleString()} ${r.unit}`).join(' · ')}. Storage write units are not priced: SQLite-backed objects bill rows written.
          </p>
        </div>
      )}
    </Card>
  );
}
