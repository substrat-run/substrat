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
  // Newest day first: what changed this morning is what a person opens the panel for.
  const rows = [...shown].sort((a, b) => b.day.localeCompare(a.day) || b.quantity - a.quantity);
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

  return (
    <Card
      title="Cost anomalies (Durable Objects)"
      description={
        reading && t
          ? `Rows read and written per class and day, against the day before. Flagged at ${t.ratio}× the day before (from ${compactCount(t.minRowsRead)} read or ${compactCount(t.minRowsWritten)} written) or over ${compactCount(t.absRowsRead)} read or ${compactCount(t.absRowsWritten)} written in a day. ${reading.since} – ${reading.until}.`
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
          <Table
            label="Durable Object rows read and written per class and day"
            columns={columns}
            rows={rows}
            rowKey={(r) => `${r.day}|${r.objectClass ?? ''}|${r.dimension}`}
            paged
            emptyText={scope === 'flagged' ? 'No class crossed a threshold on the read days.' : 'No Durable Object rows on the read days.'}
          />
        </div>
      )}
    </Card>
  );
}
