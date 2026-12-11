import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { HostnameBinding, Scope, ScopeId, StaleScope, StaleScopeFindingKind, Tenant, TenantId } from '@substrat-run/contracts';
import type { PlatformRetention } from '@substrat-run/control-plane-api/browser';
import { Badge, Button, Card, Checkbox, Input, Select, SelectBox, Table, Tag, useRequest } from '../components';
import type { TableColumn, TableSort } from '../components';
import { ApiError } from '../lib/api';
import type { Api } from '../lib/api';
import { effectiveStatus, scopeHandle, statusLabel, statusTone } from '../lib/fleet';
import {
  NO_FILTERS,
  STALE_LABEL,
  daysFound,
  filterScopes,
  hostnamesByScope,
  readFilters,
  readLastUse,
  readSort,
  refusal,
  restorableUntil,
  sayDay,
  shapeOf,
  writeFilters,
  type BulkScopeAction,
  type ScopeFilters,
  type ScopeShape,
  type StatusFilter,
} from '../lib/scope-list';
import type { ScopeRuns } from '../lib/use-scope-run';
import { ScopeActionDialog, type AskedScopeAction } from '../patterns/ScopeActionDialog';

export interface ScopesProps {
  api: Api;
  scopes: Scope[];
  tenants: Map<TenantId, Tenant>;
  /** The whole fleet's hostname bindings, joined per row so a live install never reads like a dead one. */
  hostnames: HostnameBinding[];
  retention: PlatformRetention | null;
  runs: ScopeRuns;
  /** Open a scope's routed detail view (App owns the URL and which scope is open). */
  onOpen: (id: ScopeId) => void;
}

const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: 'active', label: 'Active' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'archived', label: 'Archived' },
  { value: 'reaped', label: 'Reaped (erased)' },
  { value: 'all', label: 'All statuses' },
];
const SHAPE_LABEL: Record<ScopeShape, string> = { primary: 'Primary', preview: 'Preview', copy: 'Copy' };
const ACTIONS: { action: BulkScopeAction; label: string }[] = [
  { action: 'backup', label: 'Back up' },
  { action: 'delete', label: 'Delete' },
  { action: 'restore', label: 'Restore' },
];
const SORTED = ['Name', 'Tenant', 'App', 'Kind', 'Status', 'Last used', 'Stale'];
const quiet = { color: 'var(--text-tertiary)' } as const;
const clip = { maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const;
const none = <span style={{ color: 'var(--text-placeholder)' }}>—</span>;

/**
 * Every scope in the directory as one list: search, filters, and what can be done to the rows picked.
 * The filters live in the URL, so a link shows the same list. What a row's act does, and which rows it
 * applies to, is `scope-list.ts`'s and the dialog's to say.
 */
export function Scopes({ api, scopes, tenants, hostnames, retention, runs, onOpen }: ScopesProps) {
  const [filters, setFilters] = useState<ScopeFilters>(() => readFilters(window.location.search));
  const [sort, setSort] = useState<TableSort | null>(() => readSort(window.location.search, SORTED));
  const [selected, setSelected] = useState<Set<ScopeId>>(new Set());
  const [asked, setAsked] = useState<AskedScopeAction | null>(null);

  useEffect(() => {
    const search = writeFilters(window.location.search, filters, sort);
    window.history.replaceState(null, '', `${window.location.pathname}${search ? `?${search}` : ''}`);
  }, [filters, sort]);
  const narrow = useCallback((next: Partial<ScopeFilters>) => setFilters((prev) => ({ ...prev, ...next })), []);

  // Both reads only add to the list: a control plane without them shows no Stale filter or no column.
  const stale = useRequest(() => api.readStaleScopes({ limit: 5000 }), [api]);
  const reading = stale.state.state === 'ok' ? stale.state.value : null;
  const lastUse = useRequest(() => readLastUse(api), [api]);
  const usedOn = lastUse.state.state === 'ok' ? lastUse.state.value : null;

  const findings = useMemo(() => {
    const m = new Map<ScopeId, StaleScope[]>();
    for (const f of reading?.findings ?? []) m.set(f.scopeId, [...(m.get(f.scopeId) ?? []), f]);
    return m;
  }, [reading]);
  const bound = useMemo(() => hostnamesByScope(hostnames), [hostnames]);
  const { rows, hidden } = useMemo(() => filterScopes(scopes, filters, { tenants, findings }), [scopes, filters, tenants, findings]);

  // Only rows on screen count as picked: one a filter hides never rides along with an act.
  const picked = useMemo(() => rows.filter((s) => selected.has(s.id)), [rows, selected]);
  const pick = (ids: ScopeId[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) if (on) next.add(id);
        else next.delete(id);
      return next;
    });

  // A row that went through is let go of when the run ends. One that did not stays picked.
  const { run } = runs;
  useEffect(() => {
    if (!run || run.running) return;
    const through = run.items.filter((i) => i.state === 'done').map((i) => i.scope.id);
    setSelected((prev) => new Set([...prev].filter((id) => !through.includes(id))));
  }, [run]);

  const tenantOptions = useMemo(
    () => [...tenants.values()].sort((a, b) => a.name.localeCompare(b.name)).map((t) => ({ value: t.slug, label: `${t.name} (${t.slug})` })),
    [tenants],
  );
  const appOptions = useMemo(() => [...new Set(scopes.flatMap((s) => s.vertical ?? []))].sort(), [scopes]);
  const staleOptions = useMemo(() => {
    const counts = new Map<StaleScopeFindingKind, number>();
    for (const f of reading?.findings ?? []) counts.set(f.finding, (counts.get(f.finding) ?? 0) + 1);
    return (Object.keys(STALE_LABEL) as StaleScopeFindingKind[])
      .filter((k) => counts.has(k) || filters.stale === k)
      .map((k) => ({ value: k, label: `${STALE_LABEL[k]} (${counts.get(k) ?? 0})` }));
  }, [reading, filters.stale]);

  const columns: TableColumn<Scope>[] = [
    {
      header: '',
      width: 44,
      render: (s) => <SelectBox checked={selected.has(s.id)} onChange={(on) => pick([s.id], on)} ariaLabel={`Select ${scopeHandle(s, tenants)}`} />,
    },
    {
      header: 'Name',
      sort: (s) => s.name.toLowerCase(),
      render: (s) => (
        <span style={{ display: 'flex', flexDirection: 'column', padding: '4px 0' }}>
          <span style={clip} title={s.name}>
            {s.name}
          </span>
          <span style={{ ...quiet, ...clip, fontFamily: 'var(--font-mono)', fontSize: 12 }} title={scopeHandle(s, tenants)}>
            {scopeHandle(s, tenants)}
          </span>
        </span>
      ),
    },
    { header: 'Tenant', sort: (s) => tenants.get(s.tenantId)?.name.toLowerCase(), render: (s) => tenants.get(s.tenantId)?.name ?? s.tenantId },
    { header: 'App', sort: (s) => s.vertical, render: (s) => (s.vertical ? <Tag mono>{s.vertical}</Tag> : none) },
    { header: 'Kind', sort: (s) => shapeOf(s), render: (s) => madeFrom(s) },
    ...(filters.stale
      ? ([
          {
            header: 'Stale',
            sort: (s) => Math.max(...staleOf(s.id).map(daysFound)),
            render: (s) => (
              <span style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '4px 0', fontSize: 12.5, lineHeight: '17px', whiteSpace: 'normal', overflowWrap: 'anywhere', width: 240 }}>
                {staleOf(s.id).map((f) => (
                  <span key={f.finding}>
                    {filters.stale === 'any' && `${STALE_LABEL[f.finding]}: `}
                    {f.detail} <span style={quiet}>({daysFound(f)} d)</span>
                  </span>
                ))}
              </span>
            ),
          },
        ] satisfies TableColumn<Scope>[])
      : []),
    ...(usedOn
      ? ([{ header: 'Last used', sort: (s) => lastUsed(s.id), render: (s) => lastUsed(s.id) ?? none }] satisfies TableColumn<Scope>[])
      : []),
    {
      header: 'Status',
      align: 'right',
      sort: (s) => statusLabel(effectiveStatus(s, tenants.get(s.tenantId))),
      render: (s) => {
        const eff = effectiveStatus(s, tenants.get(s.tenantId));
        const names = bound.get(s.id)?.length ?? 0;
        const until = s.status === 'archived' ? restorableUntil(s, retention) : null;
        return (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {/* A cascade-suspended scope's own row still says `active`: the lever is the tenant. */}
            {eff === 'suspended-via-tenant' && <span style={{ ...quiet, fontSize: 11 }}>via tenant</span>}
            {until?.kind === 'until' && <span style={{ ...quiet, fontSize: 11 }}>kept until {sayDay(until.at)}</span>}
            {names > 0 && s.status === 'active' && <Badge status="info">Serving · {names}</Badge>}
            {s.migrationFailure && <Badge status="danger">Migration failed</Badge>}
            <Badge status={statusTone(eff)}>{statusLabel(eff)}</Badge>
          </span>
        );
      },
    },
  ];
  function staleOf(id: ScopeId): StaleScope[] {
    return (findings.get(id) ?? []).filter((f) => filters.stale === 'any' || f.finding === filters.stale);
  }
  // The stale report looks further back than the month the rollup read covers.
  function lastUsed(id: ScopeId): string | null {
    return usedOn?.get(id) ?? findings.get(id)?.find((f) => f.lastRequestDay)?.lastRequestDay ?? null;
  }

  function madeFrom(s: Scope): ReactNode {
    const source = s.forkedFrom && scopes.find((o) => o.id === s.forkedFrom);
    if (!source) return SHAPE_LABEL[shapeOf(s)];
    return (
      <span style={{ display: 'flex', flexDirection: 'column' }}>
        <span>{SHAPE_LABEL[shapeOf(s)]}</span>
        <span style={{ ...quiet, fontSize: 12 }}>of {source.slug}</span>
      </span>
    );
  }

  const narrowed = writeFilters('', filters, null) !== '';
  const busy = run?.running ?? false;
  const latest = reading?.latest;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <h1 style={{ margin: 0, fontSize: 22, lineHeight: '29px', fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--text-primary)' }}>Scopes</h1>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <Input
          type="search"
          ariaLabel="Search scopes"
          placeholder="Search name, tenant, app or id…"
          value={filters.q}
          onChange={(e) => narrow({ q: e.target.value })}
          style={{ width: 250 }}
        />
        <Select ariaLabel="Status" options={STATUS_OPTIONS} value={filters.status} onChange={(e) => narrow({ status: e.target.value as StatusFilter })} style={{ width: 170 }} />
        <Select
          ariaLabel="Tenant"
          options={[{ value: '', label: 'All tenants' }, ...tenantOptions]}
          value={filters.tenant}
          onChange={(e) => narrow({ tenant: e.target.value })}
          style={{ width: 170 }}
        />
        <Select
          ariaLabel="App"
          options={[{ value: '', label: 'All apps' }, ...appOptions]}
          value={filters.app}
          onChange={(e) => narrow({ app: e.target.value })}
          style={{ width: 150 }}
        />
        <Select
          ariaLabel="Kind"
          options={[{ value: '', label: 'All kinds' }, ...(Object.keys(SHAPE_LABEL) as ScopeShape[]).map((k) => ({ value: k, label: SHAPE_LABEL[k] }))]}
          value={filters.kind}
          onChange={(e) => narrow({ kind: e.target.value as ScopeShape | '' })}
          style={{ width: 130 }}
        />
        {/* A finding can be about an archived scope, so asking for one looks at every status. */}
        <Select
          // Drawn anew once the report is read: the shown label keeps the count it was first drawn with.
          key={reading ? 'read' : 'unread'}
          ariaLabel="Stale"
          options={[{ value: '', label: 'Stale or not' }, { value: 'any', label: `Any stale (${findings.size})` }, ...staleOptions]}
          value={filters.stale}
          disabled={!reading}
          onChange={(e) => narrow({ stale: e.target.value as ScopeFilters['stale'], status: e.target.value === '' ? 'active' : 'all' })}
          style={{ width: 170 }}
        />
      </div>

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', minHeight: 32 }}>
        <Checkbox
          label={picked.length > 0 ? `${picked.length} selected` : `Select all ${rows.length}`}
          checked={rows.length > 0 && picked.length === rows.length}
          indeterminate={picked.length > 0 && picked.length < rows.length}
          onChange={(on) => pick(rows.map((s) => s.id), on)}
          disabled={rows.length === 0}
        />
        {ACTIONS.map(({ action, label }) => {
          const n = picked.filter((s) => refusal(action, s) === null).length;
          return (
            <Button
              key={action}
              variant="secondary"
              size="sm"
              disabled={busy || n === 0}
              {...(picked.length === 0 ? { title: 'Select one or more scopes first' } : {})}
              onClick={() => setAsked({ action, scopes: picked })}
            >
              {n > 0 ? `${label} ${n}` : label}
            </Button>
          );
        })}
        <span style={{ ...quiet, marginLeft: 'auto', fontSize: 12.5 }}>
          {rows.length} shown
          {hidden.total > 0 && `, ${hidden.total} hidden by the filters: ${hidden.by.map((h) => `${h.count} ${h.label}`).join(', ')}`}
          {hidden.total > 0 && (
            <Button variant="link" size="sm" style={{ marginLeft: 8 }} onClick={() => setFilters({ ...NO_FILTERS, status: 'all' })}>
              Show all
            </Button>
          )}
          {narrowed && (
            <Button variant="link" size="sm" style={{ marginLeft: 8 }} onClick={() => setFilters(NO_FILTERS)}>
              Clear filters
            </Button>
          )}
        </span>
      </div>

      {filters.stale && (
        <p style={{ ...quiet, margin: 0, fontSize: 12.5, lineHeight: '18px' }}>
          {latest
            ? `From the daily report of ${latest.day}${latest.takenAt ? '' : `, which failed: ${latest.error ?? 'unknown error'}`}${reading?.truncated ? ', cut at 5000 findings' : ''}. ${
                latest.idleJudged ? '' : 'Idle was not judged: the request counts do not cover the whole window yet. '
              }Nothing here is removed automatically.`
            : 'No daily report has run yet.'}
        </p>
      )}
      {stale.state.state === 'error' && !(stale.state.error instanceof ApiError && stale.state.error.status === 501) && (
        <p style={{ ...quiet, margin: 0, fontSize: 12.5 }}>The stale report could not be read: {(stale.state.error as Error).message}</p>
      )}

      <Card padding={0}>
        <Table
          label="Scopes"
          rows={rows}
          rowKey={(s) => s.id}
          paged
          resetKey={JSON.stringify(filters)}
          sort={sort}
          onSort={setSort}
          onRowClick={(s) => onOpen(s.id)}
          emptyText={scopes.length === 0 ? 'No scopes yet.' : 'No scopes match these filters.'}
          columns={columns}
        />
      </Card>

      <ScopeActionDialog
        asked={asked}
        onClose={() => setAsked(null)}
        api={api}
        scopes={scopes}
        tenants={tenants}
        hostnames={hostnames}
        retention={retention}
        runs={runs}
      />
    </div>
  );
}
