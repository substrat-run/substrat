import { useEffect, useRef, useState } from 'react';
import type {
  ConnectionCredentialHosts,
  ConnectionHealthEntry,
  ConnectionHealthPage,
  ConnectionHealthState,
  Tenant,
  TenantId,
  UnboundConnectorVersion,
} from '@substrat-run/contracts';
import { Badge, Button, Card, Input, Select, Stat, Table, Tag } from '../components';
import type { Api } from '../lib/api';
import { runExclusive } from '../lib/exclusive';
import { ConnectorCallsChart } from './ConnectorCallsChart';

const PAGE = 50;

export interface ConnectionsHealthProps {
  api: Api;
  tenants: Map<TenantId, Tenant>;
}

const HEALTH_BADGE: Record<ConnectionHealthState, 'success' | 'danger' | 'warning' | 'neutral'> = {
  healthy: 'success',
  erroring: 'danger',
  stale: 'warning',
  // Neutral, never green: a stored credential with no outcome has told us nothing (§3.8).
  'never-used': 'neutral',
};
const HEALTH_LABEL: Record<ConnectionHealthState, string> = {
  healthy: 'healthy',
  erroring: 'erroring',
  stale: 'stale',
  'never-used': 'never used',
};

/** Debounce the search box so a server-side filter isn't refetched per keystroke. */
function useDebounced(value: string, ms = 400): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

const stamp = (at: string) => at.slice(0, 16).replace('T', ' ');

/** "3d ago" beside an absolute stamp — the reader's first question is how long. */
function ago(at: string, now: string): string {
  const s = Math.max(0, (Date.parse(now) - Date.parse(at)) / 1000);
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129_600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86_400)}d ago`;
}

const mono = { fontFamily: 'var(--font-mono)' } as const;

/**
 * D-81 (#3640): where the connection's credential may be sent, read when its row is opened. The
 * connector's declaration, nothing secret: per field, the hosts (and methods and paths), and whether
 * this environment refuses a request elsewhere or only logs it.
 */
function CredentialHosts({ api, entry }: { api: Api; entry: ConnectionHealthEntry }) {
  const [hosts, setHosts] = useState<ConnectionCredentialHosts>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    api.connectionCredentialHosts(entry.tenantId, entry.id).then(
      (h) => live && setHosts(h),
      (e: unknown) => live && setError((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, [api, entry.tenantId, entry.id]);
  if (error) return <span style={{ color: 'var(--text-tertiary)' }}>Credential hosts could not be read: {error}</span>;
  if (!hosts) return <span style={{ color: 'var(--text-placeholder)' }}>Reading where the credential may be sent…</span>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', color: 'var(--text-tertiary)' }}>
        Credential sent only to
        {hosts.enforced ? <Badge status="success">enforced</Badge> : <Badge status="warning">observed, not refused</Badge>}
      </span>
      {hosts.fields.length === 0 && hosts.unbound.length === 0 && <span style={{ color: 'var(--text-tertiary)' }}>No secret field.</span>}
      {hosts.fields.map((f) => (
        <span key={f.field} style={mono}>
          {f.field} → {f.hosts.length > 0 ? f.hosts.join(', ') : 'nowhere (used where it is held)'}
          {f.methods ? ` · ${f.methods.join(', ')}` : ''}
          {f.paths ? ` · ${f.paths.join(', ')}` : ''}
        </span>
      ))}
      {hosts.unbound.map((key) => (
        <span key={key} style={{ ...mono, color: 'var(--status-warning-fg)' }}>
          {key} → no host declared: its version was pushed before the binding, and the value is not watched
        </span>
      ))}
    </div>
  );
}

/**
 * D-81 (#3640): running versions whose vertical-defined connectors bind a secret to no host. Read a
 * page of verticals at a time; nothing is refused for them, so this is who to ask to push again.
 */
function UnboundVersions({ api }: { api: Api }) {
  const [entries, setEntries] = useState<UnboundConnectorVersion[]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const inFlight = useRef(false);
  const read = async (from?: string) =>
    runExclusive(inFlight, async () => {
      setLoading(true);
      try {
        const page = await api.listUnboundConnectorVersions({ limit: 50, ...(from ? { cursor: from } : {}) });
        setEntries((prev) => (from ? [...prev, ...page.entries] : page.entries));
        setCursor(page.nextCursor);
        setError(undefined);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    });
  useEffect(() => {
    void read();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);
  if (cursor === undefined && !error) return null;
  return (
    <Card padding={0} footer="Vertical-defined connectors whose secret field names no host it may be sent to, in a version that runs (serving, an earlier major, or a channel). Pushed before a push refused one; a serve refuses them only where the control plane is set to.">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '12px 16px', fontSize: 12.5 }}>
        <span style={{ color: 'var(--text-tertiary)' }}>Credentials bound to no host</span>
        {error && <span style={{ color: 'var(--status-danger-fg)' }}>{error}</span>}
        {!error && entries.length === 0 && !cursor && <span style={{ color: 'var(--text-tertiary)' }}>None: every running connector version binds its secrets.</span>}
        {entries.map((e) => (
          <span key={`${e.vertical}@${e.versionId}`} style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Tag mono>{e.vertical}</Tag>
            <span style={{ ...mono, color: 'var(--text-tertiary)' }}>{e.versionId}</span>
            <span style={{ color: 'var(--text-tertiary)' }}>{e.runs.join(', ')}</span>
            {e.unreadable ? (
              <span style={{ color: 'var(--status-danger-fg)' }}>connectors unreadable: {e.unreadable}</span>
            ) : (
              e.connectors.map((c) => (
                <span key={c.provider} style={{ ...mono, color: 'var(--status-warning-fg)' }}>
                  {c.provider}: {c.fields.join(', ')}
                </span>
              ))
            )}
          </span>
        ))}
        {cursor && (
          <div>
            <Button variant="ghost" size="sm" loading={loading} onClick={() => void read(cursor)}>
              Read more apps
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

/**
 * Health → Connections (#1690): every tenant's connections on one page, each with the
 * health the platform derives from its last outcomes (`deriveConnectionHealth`), so
 * "which integrations are broken right now" is a glance rather than a tenant tour.
 * Read-only — repair is the tenant's reconnect, or §3.5.2's reconcile.
 */
export function ConnectionsHealth({ api, tenants }: ConnectionsHealthProps) {
  const [page, setPage] = useState<ConnectionHealthPage>();
  const [entries, setEntries] = useState<ConnectionHealthEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string>();
  const [error, setError] = useState<string>();

  const [statusFilter, setStatusFilter] = useState<'all' | ConnectionHealthState>('all');
  const [providerFilter, setProviderFilter] = useState('all');
  const [tenantFilter, setTenantFilter] = useState('all');
  const [qInput, setQInput] = useState('');
  // Server-side, before paging: a search over only the loaded pages would report
  // "no entries match" for a row that simply had not been fetched yet.
  const q = useDebounced(qInput.trim());
  const [loadingMore, setLoadingMore] = useState(false);
  const loadMoreInFlight = useRef(false);
  // The provider choices outlive a provider filter: once narrowed, the page only
  // names one provider, and the dropdown must still offer the others.
  const [providers, setProviders] = useState<string[]>([]);

  const serverFilter = {
    status: statusFilter === 'all' ? undefined : statusFilter,
    provider: providerFilter === 'all' ? undefined : providerFilter,
    tenantId: tenantFilter === 'all' ? undefined : (tenantFilter as TenantId),
    q: q || undefined,
  };

  const filterGeneration = useRef(0);

  useEffect(() => {
    filterGeneration.current += 1;
    let live = true;
    void (async () => {
      try {
        const p = await api.listConnectionHealth({ limit: PAGE, ...serverFilter });
        if (!live) return;
        setPage(p);
        setEntries(p.entries);
        setCursor(p.nextCursor);
        setError(undefined);
        if (providerFilter === 'all') setProviders(p.deadLetters.map((d) => d.provider));
      } catch (e) {
        if (!live) return;
        setPage(undefined);
        setEntries([]);
        setCursor(null);
        setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, statusFilter, providerFilter, tenantFilter, q]);

  async function loadMore() {
    if (!cursor) return;
    // One page request at a time: a second click on the same cursor would append the
    // same rows twice. A failure lands in the error card instead of going unhandled.
    await runExclusive(loadMoreInFlight, async () => {
      setLoadingMore(true);
      const generation = filterGeneration.current;
      try {
        const p = await api.listConnectionHealth({ limit: PAGE, cursor, ...serverFilter });
        if (generation !== filterGeneration.current) return;
        setEntries((prev) => [...prev, ...p.entries]);
        setCursor(p.nextCursor);
      } catch (e) {
        if (generation === filterGeneration.current) setError((e as Error).message);
      } finally {
        setLoadingMore(false);
      }
    });
  }

  const tenantLabel = (id: TenantId) => tenants.get(id)?.slug ?? id.slice(0, 8);


  const muted = <span style={{ color: 'var(--text-placeholder)' }}>—</span>;

  const summary = page?.summary;
  const staleDays = page?.staleAfterDays;
  // Health is derived at the read's time. A copy page's `asOf` is that time; a lake page's (K-68 3f, B3)
  // is when its rows were captured, so its ages are measured from now.
  const readAt = page ? (page.consistency === 'eventual' || page.asOf === null ? new Date().toISOString() : page.asOf) : undefined;
  const deadLetterDays = page && readAt
    ? Math.round((Date.parse(readAt) - Date.parse(page.deadLettersSince)) / 86_400_000)
    : undefined;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h1 style={{ margin: 0, fontSize: 22, lineHeight: '29px', fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--text-primary)' }}>
          Connections
        </h1>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-tertiary)', maxWidth: 680 }}>
          Every tenant's provider connections and how their last calls went. <em>Stale</em> means the last
          success is older than {staleDays ?? '…'} days, which a connection that only a monthly job uses will
          read as even when it is fine. <em>Never used</em> is a stored credential with no outcome yet, and
          is not the same as healthy. Credentials are never shown here; where each may be sent is, on the
          opened row.
        </p>
      </div>

      {summary && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
          <Stat label="Erroring" value={summary.erroring} meta={`of ${summary.total} connections`} />
          <Stat label="Stale" value={summary.stale} meta={`no success in ${staleDays} days`} />
          <Stat label="Never used" value={summary['never-used']} meta="stored, no outcome yet" />
          <Stat label="Healthy" value={summary.healthy} meta={`of ${summary.total} connections`} />
          <Stat
            label="Expiring"
            value={summary.expiring}
            meta={`grant ends within ${page.expiryWarningDays} days, where a connector reports it${
              summary.expired ? ` · ${summary.expired} already expired` : ''
            }`}
          />
        </div>
      )}

      {page && page.deadLetters.length > 0 && (
        <Card
          padding={0}
          footer={`Connector deliveries that failed terminally or gave up, from the ops-failure record, over the last ${deadLetterDays} days. A count marked + reached the read's bound and is a floor.`}
        >
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', padding: '12px 16px', fontSize: 12.5 }}>
            <span style={{ color: 'var(--text-tertiary)' }}>Dead letters</span>
            {page.deadLetters.map((d) => (
              <span key={d.provider} style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                <Tag mono>{d.provider}</Tag>
                <span style={{ fontFamily: 'var(--font-mono)', color: d.count > 0 ? 'var(--status-danger-fg)' : 'var(--text-tertiary)' }}>
                  {d.count}
                  {d.capped ? '+' : ''}
                </span>
              </span>
            ))}
          </div>
        </Card>
      )}

      <UnboundVersions api={api} />

      {/* #1691: the trend behind the last-line column below. Follows the provider filter;
          the tenant and status filters narrow connections, not calls, so it ignores them. */}
      <ConnectorCallsChart api={api} provider={providerFilter === 'all' ? undefined : providerFilter} />

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <Input placeholder="Search provider, app, account, or error…" value={qInput} onChange={(e) => setQInput(e.target.value)} style={{ width: 300 }} />
        <Select
          options={[
            { value: 'all', label: 'All statuses' },
            { value: 'erroring', label: 'Erroring now' },
            { value: 'stale', label: 'Stale' },
            { value: 'never-used', label: 'Never used' },
            { value: 'healthy', label: 'Healthy' },
          ]}
          ariaLabel="Health status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
          style={{ width: 150 }}
        />
        <Select
          options={[{ value: 'all', label: 'All providers' }, ...providers.map((p) => ({ value: p, label: p }))]}
          ariaLabel="Provider"
          value={providerFilter}
          onChange={(e) => setProviderFilter(e.target.value)}
          style={{ width: 150 }}
        />
        <Select
          options={[
            { value: 'all', label: 'All tenants' },
            ...[...tenants.values()].map((t) => ({ value: t.id, label: t.slug })),
          ]}
          ariaLabel="Tenant"
          value={tenantFilter}
          onChange={(e) => setTenantFilter(e.target.value)}
          style={{ width: 160 }}
        />
      </div>

      {error && (
        <Card>
          <span style={{ fontSize: 13, color: 'var(--status-danger-fg)' }}>{error}</span>
        </Card>
      )}

      <Card
        padding={0}
        footer={`Health comes from each connection's last recorded outcome, and a connection whose syncs have had no success for a day reads as erroring. Grant expiry reads "not reported" when the connector records none, which no shipped connector does yet. Row click shows the full error. Cursor-paginated.${page?.syncFailingTruncated ? ' There are more connections than are judged for failing syncs at once, so a row without that line may be failing too.' : ''}`}
      >
        <Table
          label="Connections"
          rows={entries}
          rowKey={(e) => e.id}
          expanded={expanded}
          onRowClick={(e) => setExpanded(expanded === e.id ? undefined : e.id)}
          detail={(e) => (
            <div id={`conn-detail-${e.id}`} style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5 }}>
              {e.lastError && (
                <div style={{ fontFamily: 'var(--font-mono)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'var(--status-danger-fg)' }}>
                  {e.lastError}
                </div>
              )}
              <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
                <span>connection {e.id}</span>
                <span>stored status {e.status}</span>
                <span>created {stamp(e.createdAt)}</span>
                {e.lastOkAt && <span>last success {stamp(e.lastOkAt)}</span>}
                {e.lastErrorAt && <span>last error {stamp(e.lastErrorAt)}</span>}
              </div>
              <CredentialHosts api={api} entry={e} />
            </div>
          )}
          emptyText={error ? 'Could not load connections.' : 'No connections match.'}
          columns={[
            {
              header: 'Provider',
              render: (e) => (
                // The keyboard path into the detail row — the row's click is pointer-only.
                <button
                  type="button"
                  aria-expanded={expanded === e.id}
                  aria-controls={expanded === e.id ? `conn-detail-${e.id}` : undefined}
                  onClick={() => setExpanded(expanded === e.id ? undefined : e.id)}
                  style={{ background: 'none', border: 0, padding: 0, font: 'inherit', color: 'inherit', cursor: 'pointer' }}
                >
                  <Tag mono>{e.provider}</Tag>
                </button>
              ),
            },
            { header: 'Tenant', mono: true, muted: true, render: (e) => tenantLabel(e.tenantId) },
            { header: 'Vertical', render: (e) => <Tag mono>{e.vertical}</Tag> },
            {
              header: 'Account',
              render: (e) => (
                <span style={{ display: 'block', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {/* The lake carries no label (K-68 3f, B3): the connection's id stands in. */}
                  {e.label ?? e.id}
                  {e.externalAccountRef && <span style={{ marginLeft: 6, fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)' }}>{e.externalAccountRef}</span>}
                </span>
              ),
            },
            {
              header: 'Status',
              render: (e) => (
                <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
                  <Badge status={HEALTH_BADGE[e.health]}>{HEALTH_LABEL[e.health]}</Badge>
                  {e.syncFailing && (
                    <span style={{ fontSize: 11.5, color: 'var(--status-danger-fg)' }} title={e.syncFailing.since}>
                      The newest syncs failed, since {stamp(e.syncFailing.since)}
                    </span>
                  )}
                </span>
              ),
            },
            {
              header: 'Last success',
              mono: true,
              muted: true,
              render: (e) => (e.lastOkAt && readAt ? <span title={e.lastOkAt}>{ago(e.lastOkAt, readAt)}</span> : muted),
            },
            {
              header: 'Last error',
              render: (e) =>
                e.lastErrorAt && readAt ? (
                  <span style={{ display: 'block', maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)', marginRight: 8 }} title={e.lastErrorAt}>
                      {ago(e.lastErrorAt, readAt)}
                    </span>
                    <span style={{ color: 'var(--status-danger-fg)' }}>{e.lastError}</span>
                  </span>
                ) : (
                  muted
                ),
            },
            {
              header: 'Grant expiry',
              render: (e) =>
                e.expiresAt ? (
                  <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                    <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)' }}>{stamp(e.expiresAt)}</span>
                    {e.expiryWarning && <Badge status={e.expiryWarning === 'expired' ? 'danger' : 'warning'}>{e.expiryWarning}</Badge>}
                  </span>
                ) : (
                  // Not a blank: an empty cell reads as "no problem", and here it means nobody told us.
                  <span style={{ color: 'var(--text-placeholder)' }}>not reported</span>
                ),
            },
          ]}
        />
        {cursor && (
          <div style={{ padding: 12, display: 'flex', justifyContent: 'center' }}>
            <Button variant="ghost" size="sm" loading={loadingMore} onClick={() => void loadMore()}>
              Load more
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}
