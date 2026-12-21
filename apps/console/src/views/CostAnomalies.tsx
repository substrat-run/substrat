import { useCallback, useEffect, useState } from 'react';
import type { CostAnomalies as CostAnomaliesReading } from '@substrat-run/contracts';
import { Badge, Card, Segmented, Table } from '../components';
import type { TableColumn } from '../components';
import type { Api } from '../lib/api';
import { ApiError } from '../lib/api';

/**
 * Cost anomalies (#3316), staff only: the rows each Durable Object class read and wrote per closed UTC
 * day, against the day before, and which thresholds the day crossed. The invoice shows the month; this
 * shows the day a class changes, so a scan that starts on a Tuesday is on this panel on Wednesday.
 *
 * Every figure is the plane's; this view formats and filters, it never decides what is an anomaly.
 */

type Row = CostAnomaliesReading['rows'][number];
type Jump = CostAnomaliesReading['jumps'][number];
type Scripts = CostAnomaliesReading['scripts'][number];
type Period = '8' | '15' | '31';
const PERIODS: { value: Period; label: string }[] = [
  { value: '8', label: '7 days' },
  { value: '15', label: '14 days' },
  { value: '31', label: '30 days' },
];
type Scope = 'flagged' | 'all';
const SCOPES: { value: Scope; label: string }[] = [
  { value: 'flagged', label: 'Flagged' },
  { value: 'all', label: 'All' },
];

const mono = { fontFamily: 'var(--font-mono)' } as const;
const muted = { color: 'var(--text-tertiary)' } as const;
const FLAG_LABEL: Record<Row['flags'][number], string> = { ratio: 'over ratio', absolute: 'over ceiling', new: 'new' };
const DIMENSION_LABEL: Record<Row['dimension'], string> = { do_rows_read: 'Rows read', do_rows_written: 'Rows written' };

/** Display only: 2 450 000 000 reads as "2.45 G". */
export function compactCount(n: number): string {
  const [limit, suffix] = n >= 1e9 ? [1e9, 'G'] : n >= 1e6 ? [1e6, 'M'] : n >= 1e3 ? [1e3, 'k'] : [1, ''];
  const v = n / limit;
  return `${v >= 100 || limit === 1 ? Math.round(v) : v.toFixed(2).replace(/\.?0+$/, '')}${suffix ? ` ${suffix}` : ''}`;
}
const usd = (s: string | null) => (s === null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(s)));
const ratioOf = (r: number | null) => (r === null ? '—' : r >= 100 ? `${Math.round(r)}×` : `${r.toFixed(1)}×`);

export function CostAnomalies({ api }: { api: Api }) {
  const [period, setPeriod] = useState<Period>('8');
  const [scope, setScope] = useState<Scope>('flagged');
  const [reading, setReading] = useState<CostAnomaliesReading | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    let current = true;
    setReading(null);
    setError(null);
    api
      .readCostAnomalies({ days: Number(period) })
      .then((r) => { if (current) setReading(r); })
      .catch((e: Error) => { if (current) setError(e instanceof ApiError && e.status === 501 ? 'This control plane keeps no Cloudflare cost rollup.' : e.message); });
    return () => { current = false; };
  }, [api, period]);
  useEffect(load, [load]);

  const flagged = reading?.rows.filter((r) => r.flags.length > 0) ?? [];
  const shown = scope === 'flagged' ? flagged : (reading?.rows ?? []);
  // Flagged first, then the newest day: what changed this morning is what a person opens the panel for.
  const rows = [...shown].sort((a, b) => Number(b.flags.length > 0) - Number(a.flags.length > 0) || b.day.localeCompare(a.day) || b.quantity - a.quantity);
  const unread = reading?.days.filter((d) => !d.read) ?? [];
  const t = reading?.thresholds;

  const columns: TableColumn<Row>[] = [
    { header: 'Day', key: 'day', mono: true },
    { header: 'Class', render: (r) => <span style={mono}>{r.objectClass ?? 'unknown class'}</span> },
    { header: 'Rows', render: (r) => DIMENSION_LABEL[r.dimension] },
    { header: 'Day', align: 'right', render: (r) => <span style={{ ...mono, fontWeight: 600 }}>{compactCount(r.quantity)}</span> },
    { header: 'Day before', align: 'right', render: (r) => <span style={{ ...mono, ...muted }}>{r.previous === null ? '—' : compactCount(r.previous)}</span> },
    { header: 'Change', align: 'right', render: (r) => <span style={mono}>{ratioOf(r.ratio)}</span> },
    {
      header: 'Flag',
      render: (r) =>
        r.flags.length === 0 ? null : (
          <span style={{ display: 'inline-flex', gap: 4 }}>
            {r.flags.map((f) => <Badge key={f} status="danger">{FLAG_LABEL[f]}</Badge>)}
          </span>
        ),
    },
  ];

  const jumpColumns: TableColumn<Jump>[] = [
    { header: 'Day', key: 'day', mono: true },
    { header: 'What', render: (r) => (r.subject === 'total' ? 'The day in total' : `${r.subject === 'class' ? 'Class' : 'Script'} ${r.name ?? 'unknown class'}`) },
    { header: 'Cost', align: 'right', render: (r) => <span style={{ ...mono, fontWeight: 600 }}>{usd(r.costUsd)}</span> },
    { header: 'Day before', align: 'right', render: (r) => <span style={{ ...mono, ...muted }}>{usd(r.previousUsd)}</span> },
    { header: 'Change', align: 'right', render: (r) => <span style={mono}>{ratioOf(r.ratio)}</span> },
    { header: 'Flag', render: (r) => <span style={{ display: 'inline-flex', gap: 4 }}>{r.flags.map((f) => <Badge key={f} status="danger">{f === 'ratio' ? 'over ratio' : 'over ceiling'}</Badge>)}</span> },
  ];
  const scriptColumns: TableColumn<Scripts>[] = [
    { header: 'Day', key: 'day', mono: true },
    { header: 'Scripts in the dispatch namespace', align: 'right', render: (r) => <span style={mono}>{r.count === null ? '—' : r.count.toLocaleString('en-US')}</span> },
    { header: 'Script fee that day', align: 'right', render: (r) => <span style={mono}>{usd(r.feeUsd)}</span> },
  ];

  return (
    <Card
      title="Cost anomalies (Durable Objects)"
      description={
        reading && t
          ? `Rows read and written per class and day, against the day before. Flagged at ${t.ratio}× the day before (from ${compactCount(t.minRowsRead)} rows read, ${compactCount(t.minRowsWritten)} written or ${usd(t.minUsd)}), or over ${compactCount(t.absRowsRead)} read or ${compactCount(t.absRowsWritten)} written in a day, or over ${usd(t.absUsd.class)} for a class, ${usd(t.absUsd.script)} for a script or ${usd(t.absUsd.total)} for the day. A jump is also mailed to the staff alert address, where one is set. ${reading.since} – ${reading.until}.`
          : 'Reading…'
      }
      actions={
        <span style={{ display: 'inline-flex', gap: 8 }}>
          <Segmented label="Show" options={SCOPES} value={scope} onChange={setScope} />
          <Segmented label="Period" options={PERIODS} value={period} onChange={setPeriod} />
        </span>
      }
    >
      {error ? (
        <div role="alert" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{error}</div>
      ) : !reading ? null : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 13 }}>
            {flagged.length > 0 ? (
              <Badge status="danger">{flagged.length} flagged</Badge>
            ) : (
              <Badge status="success">Nothing flagged</Badge>
            )}{' '}
            {unread.length > 0 && (
              <span style={muted}>
                {unread.length} {unread.length === 1 ? 'day' : 'days'} not read by the rollup ({unread.map((d) => d.day).join(', ')}): no figures, and no comparison with the day after.
              </span>
            )}
            {reading.truncated && <span style={muted}> · a day hit the row cap: its figures are a lower bound</span>}
          </div>
          <div style={{ fontSize: 13, fontWeight: 600 }}>Cost jumps · class, script and day, at list price</div>
          <Table
            label="Cost jumps per class, script and day"
            columns={jumpColumns}
            rows={reading.jumps}
            rowKey={(r) => `${r.day}|${r.subject}|${r.name ?? ''}`}
            paged
            emptyText="No class, script or day crossed a threshold in cost on the read days."
          />
          <div style={{ fontSize: 13, fontWeight: 600 }}>Rows read and written per class</div>
          <Table
            label="Durable Object rows read and written per class and day"
            columns={columns}
            rows={rows}
            rowKey={(r) => `${r.day}|${r.objectClass ?? ''}|${r.dimension}`}
            paged
            emptyText={scope === 'flagged' ? 'No class crossed a threshold on the read days.' : 'No Durable Object rows on the read days.'}
          />
          <div style={{ fontSize: 13, fontWeight: 600 }}>Workers for Platforms scripts</div>
          <Table label="Scripts in the dispatch namespace per day" columns={scriptColumns} rows={[...reading.scripts].reverse()} paged emptyText="No day in the window was read." />
          <p style={{ margin: 0, fontSize: 12, ...muted }}>
            The count is the namespace as it was when the rollup read the day, a few hours into the day after. The fee is each script beyond the 1,000 the plan includes, at $0.02 a month, over the month's days; the plan's own fee is not in it.
          </p>
        </div>
      )}
    </Card>
  );
}
