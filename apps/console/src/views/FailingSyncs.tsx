import type { FailingSync, FailingSyncReport, Tenant, TenantId } from '@substrat-run/contracts';
import { Button, Card, Tag } from '../components';

export interface FailingSyncsProps {
  report: FailingSyncReport | undefined;
  /** The read's own failure: an unread list must not look like an empty one. */
  error: string | undefined;
  tenants: Map<TenantId, Tenant>;
  /** The whole list, on Sweeps; elsewhere one line and a way there. */
  full: boolean;
  onOpen: () => void;
}

const stamp = (at: string) => at.slice(0, 16).replace('T', ' ');

function what(s: FailingSync): string {
  return s.kind === 'connector' ? `${s.provider ?? 'connection'} sweep` : (s.operation ?? s.unit);
}

/**
 * Connector sweeps and schedules with no success for over a day while attempted. On every page while
 * there is one; gone by itself after the next success.
 */
export function FailingSyncs({ report, error, tenants, full, onOpen }: FailingSyncsProps) {
  if (error) {
    return (
      <Card style={{ marginBottom: 16 }}>
        <span style={{ fontSize: 13, color: 'var(--status-warning-fg)' }}>Could not check for failing syncs: {error}</span>
      </Card>
    );
  }
  if (!report || (report.entries.length === 0 && !report.truncated)) return null;
  const n = report.entries.length;
  const headline = `${report.truncated ? 'At least ' : ''}${n} ${n === 1 ? 'sync has' : 'syncs have'} had no success for over a day`;
  return (
    <Card style={{ marginBottom: 16, borderColor: 'var(--status-danger-fg)' }}>
      <div role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 13.5, color: 'var(--status-danger-fg)' }}>{headline}</strong>
          {!full && (
            <Button variant="ghost" size="sm" onClick={onOpen}>
              Show
            </Button>
          )}
        </div>
        {full &&
          report.entries.map((s) => (
            <div key={`${s.kind}:${s.unit}`} style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 12.5 }}>
              <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <strong>{tenants.get(s.tenantId)?.name ?? s.tenantId}</strong>
                {s.vertical && <Tag mono>{s.vertical}</Tag>}
                <span style={{ fontFamily: 'var(--font-mono)' }}>{what(s)}</span>
              </span>
              <span style={{ color: 'var(--text-tertiary)' }}>
                Failing since {stamp(s.since)} UTC · {s.attempts} {s.attempts === 1 ? 'attempt' : 'attempts'} ·{' '}
                {s.lastSuccessAt ? `last success ${stamp(s.lastSuccessAt)} UTC` : 'no success on record'} ·{' '}
                <span style={{ fontFamily: 'var(--font-mono)' }}>{s.unit}</span>
              </span>
              {s.reason && <span style={{ color: 'var(--status-danger-fg)', wordBreak: 'break-word' }}>{s.reason}</span>}
            </div>
          ))}
      </div>
    </Card>
  );
}
