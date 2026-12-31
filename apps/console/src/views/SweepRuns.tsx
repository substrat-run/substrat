import { useEffect, useRef, useState } from 'react';
import type { SweepRunEntry, SweepRunKind, SweepRunOutcome, Tenant, TenantId } from '@substrat-run/contracts';
import { Badge, Button, Card, Input, Select, Table, Tag, UNSET_BUTTON } from '../components';
import type { Api } from '../lib/api';

const PAGE = 20;

/** Debounce a text filter so an exact-match server param isn't refetched per keystroke. */
function useDebounced(value: string, ms = 400): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

export interface SweepRunsProps {
  api: Api;
  tenants: Map<TenantId, Tenant>;
}

const OUTCOME_BADGE: Record<string, 'success' | 'danger' | 'warning'> = {
  ok: 'success',
  failed: 'danger',
  skipped: 'warning',
  unsupported: 'warning',
  partial: 'warning',
};

const DETAIL_COLOR: Partial<Record<SweepRunEntry['outcome'], string>> = {
  failed: 'var(--status-danger-fg)',
  partial: 'var(--status-warning-fg)',
};

/** Expanded receipt detail; a neutral limitation on a successful poll is not a failure. */
export function SweepRunDetail({ entry }: { entry: SweepRunEntry }) {
  if (!entry.error) return null;
  const mixedFailure = entry.outcome === 'failed' && entry.error.startsWith('Unsupported bindings: ')
    ? entry.error.indexOf('\n') : -1;
  const style = { fontFamily: 'var(--font-mono)', whiteSpace: 'pre-wrap' as const, wordBreak: 'break-word' as const };
  return mixedFailure >= 0 ? (
    <>
      <div style={{ ...style, color: 'var(--text-tertiary)' }}>{entry.error.slice(0, mixedFailure)}</div>
      <div style={{ ...style, color: 'var(--status-danger-fg)' }}>{entry.error.slice(mixedFailure + 1)}</div>
    </>
  ) : (
    <div style={{ ...style, color: DETAIL_COLOR[entry.outcome] ?? 'var(--text-tertiary)' }}>
      {entry.error}
    </div>
  );
}

/**
 * Operations → Sweeps (#1232): the fleet-wide sweep record — every connection
 * polled, every schedule run or held, every freshness verdict, newest
 * first. The staff twin of the dashboard's per-app strips: where a tenant sees
 * "their connection", staff see the whole fleet's units on one page, which is
 * how "the Tuesday cron never ran anywhere" reads as one glance rather than a
 * per-tenant tour.
 */
export function SweepRuns({ api, tenants }: SweepRunsProps) {
  const [entries, setEntries] = useState<SweepRunEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string>();
  const [error, setError] = useState<string>();

  const [tenantFilter, setTenantFilter] = useState('all');
  const [kindFilter, setKindFilter] = useState<'all' | SweepRunKind>('all');
  const [outcomeFilter, setOutcomeFilter] = useState<'all' | SweepRunOutcome>('all');
  const [unitInput, setUnitInput] = useState('');
  // Server-side narrowing is EXACT match (the unit key) — debounced so typing
  // doesn't refetch per keystroke. Free-text stays client-side.
  const unit = useDebounced(unitInput.trim());
  const [q, setQ] = useState('');

  const serverFilter = {
    tenantId: tenantFilter === 'all' ? undefined : (tenantFilter as TenantId),
    kind: kindFilter === 'all' ? undefined : kindFilter,
    outcome: outcomeFilter === 'all' ? undefined : outcomeFilter,
    unit: unit || undefined,
  };

  // A filter change makes any in-flight older-page fetch stale — its rows belong
  // to the previous filter and must not be appended to the new result set.
  const filterGeneration = useRef(0);

  useEffect(() => {
    filterGeneration.current += 1;
    let live = true;
    void (async () => {
      try {
        const page = await api.listSweepRuns({ limit: PAGE, ...serverFilter });
        if (!live) return;
        setEntries(page.entries);
        setCursor(page.nextCursor);
        setError(undefined);
      } catch (e) {
        if (!live) return;
        setEntries([]);
        setCursor(null);
        setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, tenantFilter, kindFilter, outcomeFilter, unit]);

  async function loadOlder() {
    if (!cursor) return;
    const generation = filterGeneration.current;
    const page = await api.listSweepRuns({ limit: PAGE, cursor, ...serverFilter });
    if (generation !== filterGeneration.current) return;
    setEntries((prev) => [...prev, ...page.entries]);
    setCursor(page.nextCursor);
  }

  const visible = entries.filter((e) => {
    if (!q) return true;
    const hay = `${e.unit}${e.operation ?? ''}${e.eventType ?? ''}${e.vertical ?? ''}${e.error ?? ''}`.toLowerCase();
    return hay.includes(q.toLowerCase());
  });


  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h1 style={{ margin: 0, fontSize: 22, lineHeight: '29px', fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--text-primary)' }}>
          Sweeps
        </h1>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-tertiary)', maxWidth: 640 }}>
          The fleet's sweep record (#1232), newest first: connections polled, schedules run, freshness verdicts. A schedule that is not due leaves no row.
          A <em>skipped</em> schedule is one switched off or held on its scope, or the pulse a scope
          sends about every ten minutes to show the sweeper reached it (no reason is given). A{' '}
          <em>skipped</em> connector is one that is bound but has no sweeper polling it; a{' '}
          <em>skipped</em> freshness row means the event has never landed.
        </p>
      </div>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <Input placeholder="Filter by unit, operation, event type, or error…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 300 }} />
        <Select
          options={[
            { value: 'all', label: 'All kinds' },
            { value: 'connector', label: 'Connectors' },
            { value: 'schedule', label: 'Schedules' },
            { value: 'freshness', label: 'Freshness' },
            // #1705: one cross-vertical edge per row — delivered, or paused / unresolved with why.
            { value: 'vertical-events', label: 'Cross-app events' },
            // #1840: one row per pass — the platform-intent drain's fleet-wide totals.
            { value: 'platform-request', label: 'Platform requests' },
            // #1054: one row per reconciled UTC day of model usage; its findings are Issues rows.
            { value: 'model-reconcile', label: 'Model reconciliation' },
            // #3324: a connection's sweep noted before its work; one with no connector row after it died with its pass.
            { value: 'connector-attempt', label: 'Connector attempts' },
            { value: 'connector-limit', label: 'Daily limits reached' },
          ]}
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value as typeof kindFilter)}
          style={{ width: 140 }}
        />
        <Select
          options={[
            { value: 'all', label: 'All outcomes' },
            { value: 'ok', label: 'ok' },
            { value: 'failed', label: 'failed' },
            { value: 'partial', label: 'partial' },
            { value: 'skipped', label: 'skipped' },
            { value: 'unsupported', label: 'unsupported' },
            { value: 'started', label: 'started' },
          ]}
          value={outcomeFilter}
          onChange={(e) => setOutcomeFilter(e.target.value as typeof outcomeFilter)}
          style={{ width: 140 }}
        />
        <Select
          options={[
            { value: 'all', label: 'All tenants' },
            ...[...tenants.values()].map((t) => ({ value: t.id, label: t.slug })),
          ]}
          value={tenantFilter}
          onChange={(e) => setTenantFilter(e.target.value)}
          style={{ width: 160 }}
        />
        <Input placeholder="Unit (exact — scopeId:op or connection id)" mono value={unitInput} onChange={(e) => setUnitInput(e.target.value)} style={{ width: 280 }} />
      </div>

      {error && (
        <Card>
          <span style={{ fontSize: 13, color: 'var(--status-danger-fg)' }}>{error}</span>
        </Card>
      )}

      <Card
        padding={0}
        footer="Rows are pruned after the retention horizon (14 days — high-frequency telemetry). Row click shows the detail. Cursor-paginated."
      >
        <Table
          label="Sweep runs"
          rows={visible}
          rowKey={(e) => e.id}
          expanded={expanded}
          onRowClick={(e) => setExpanded(expanded === e.id ? undefined : e.id)}
          detail={(e) => (
            <div id={`sweep-detail-${e.id}`} style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5 }}>
              <SweepRunDetail entry={e} />
              <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
                <span>unit {e.unit}</span>
                {e.scopeId && <span>scope {e.scopeId}</span>}
                {e.version && <span>version {e.version}</span>}
                {e.observedAt && <span>evidence {e.observedAt.slice(0, 19).replace('T', ' ')}</span>}
                {e.elapsedMs !== null && <span>{e.elapsedMs}ms</span>}
                {e.platformRequests && (
                  <span>
                    drained {e.platformRequests.drained} · done {e.platformRequests.done} · failed {e.platformRequests.failed} · pending{' '}
                    {e.platformRequests.pending} · {e.platformRequests.scopes} scopes
                    {e.platformRequests.missing ? ` · ${e.platformRequests.missing.length + (e.platformRequests.missingUnnamed ?? 0)} not drained` : ''}
                  </span>
                )}
              </div>
            </div>
          )}
          emptyText={entries.length === 0 && !error ? 'No sweep rows yet — the record fills as the platform cron passes.' : 'No entries match.'}
          columns={[
            { header: 'Time', mono: true, muted: true, render: (e) => e.at.slice(0, 19).replace('T', ' ') },
            { header: 'Kind', render: (e) => <Tag mono>{e.kind}</Tag> },
            {
              header: 'Unit',
              mono: true,
              render: (e) => (
                // The keyboard path into the detail row — the row's click is pointer-only.
                <button
                  type="button"
                  aria-expanded={expanded === e.id}
                  aria-controls={expanded === e.id ? `sweep-detail-${e.id}` : undefined}
                  onClick={() => setExpanded(expanded === e.id ? undefined : e.id)}
                  // Not `all: unset` — that would also erase the focus ring this exists for.
                  style={{ ...UNSET_BUTTON, maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                  {e.kind === 'schedule' ? (e.operation ?? e.unit) : e.kind === 'freshness' ? (e.eventType ?? e.unit) : e.unit}
                </button>
              ),
            },
            { header: 'Outcome', render: (e) => <Badge status={OUTCOME_BADGE[e.outcome] ?? 'warning'}>{e.outcome}</Badge> },
            {
              header: 'Tenant',
              mono: true,
              muted: true,
              render: (e) => (e.tenantId ? (tenants.get(e.tenantId)?.slug ?? e.tenantId.slice(0, 8)) : <span style={{ color: 'var(--text-placeholder)' }}>—</span>),
            },
            { header: 'Vertical', render: (e) => (e.vertical ? <Tag mono>{e.vertical}</Tag> : <span style={{ color: 'var(--text-placeholder)' }}>—</span>) },
          ]}
        />
        {cursor && (
          <div style={{ padding: 12, display: 'flex', justifyContent: 'center' }}>
            <Button variant="ghost" size="sm" onClick={() => void loadOlder()}>
              Load older entries
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}
