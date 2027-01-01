import { useCallback, useMemo, useState, type CSSProperties } from 'react';
import { Button, Dialog, IconButton, Input, RequestError, RequestView, Select, Skeleton, SkeletonRegion, requestOk, useRequest, type RequestState } from '@substrat-run/ui/wa';
import { teamApi, type AppRow, type DnsRecord, type DomainRow } from '../lib/api';
import { ApiError } from '../lib/api.generated';
import { DEV_MOCK } from '../lib/mock';
import { act, refreshLive, reads, requestOf, useLive } from '../lib/live';
import { Ic } from '../lib/icons';
import { Page } from '../components/layout';
import { card, CopyButton, MonoTag, PageTitle, Pill, type PillKind } from '../components/ui';
import { relativeTime, shortDate } from '../lib/format';

const COLS = '2.2fr 1.4fr 1.6fr 1fr 40px';
const ROW_ICON = { width: 24, flexShrink: 0, '--wa-form-control-height': '24px', '--wa-form-control-padding-inline': '0', color: 'var(--text-tertiary)' } as CSSProperties;

// The plane owns the set (#2401): a status this page does not know is shown as the plane named it.
// A Map, not an object literal: a status named like an Object.prototype key must not find one.
const STATUS = new Map<string, { kind: PillKind; label: string; pulse?: boolean }>([
  ['active', { kind: 'success', label: 'Active' }],
  ['verifying', { kind: 'warning', label: 'Verifying', pulse: true }],
  ['pending', { kind: 'warning', label: 'Pending verification', pulse: true }],
  ['failed', { kind: 'danger', label: 'Verification failed' }],
]);

/**
 * Domains — account level (screens 1o, 1p). Custom hostnames across the team's apps.
 * `canManage` only decides which controls are drawn (add, remove, and re-polling a domain rather
 * than reading the list again); the route is what refuses.
 */
export function Domains({ teamId, canManage }: { teamId: string; canManage: boolean }) {
  // The first page is a live read (#4454): a domain being verified turns active without a reload. The pages
  // "Load more" has walked are kept here and appended after it; a refresh of the first page leaves them.
  // Non-null `more.cursor` ⇒ older domains exist beyond the loaded page window.
  const first = useLive(reads.listDomains({}));
  const kept = requestOf(useLive(reads.listKeptDomains({ limit: 200 })));
  const keptLimit = requestOf(useLive(reads.getKeptAddressLimit({})));
  const [more, setMore] = useState<{ rows: DomainRow[]; cursor: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [removedInPreview, setRemoved] = useState<readonly string[]>([]);
  const [add, setAdd] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const cursor = more ? more.cursor : first.status === 'ready' ? first.data.nextCursor : null;
  const domains = useMemo<RequestState<DomainRow[]>>(() => {
    const read = requestOf(first);
    if (read.state !== 'ok') return read;
    const rows = [...read.value.entries, ...(more?.rows ?? [])];
    return requestOk(rows.filter((r, i) => rows.findIndex((o) => o.hostname === r.hostname) === i && !removedInPreview.includes(r.hostname)));
  }, [first, more, removedInPreview]);

  // The Add-domain picker wants every app — one max-size page covers it. A second read, not gated by the
  // list and with an error of its own (#3244).
  const appsReq = useRequest<AppRow[]>(
    async () => (DEV_MOCK ? [] : (await teamApi(teamId).listApps({ limit: 200 })).entries),
    [teamId],
  );
  /** Back to the first page, asked for again: what a verify, a remove or an add changed is in it. */
  const load = async () => {
    setMore(null);
    refreshLive();
  };

  const loadMore = useCallback(async () => {
    if (DEV_MOCK || loadingMore || !cursor) return;
    setLoadingMore(true);
    try {
      const page = await teamApi(teamId).listDomains({ cursor });
      setMore((m) => ({ rows: [...(m?.rows ?? []), ...page.entries], cursor: page.nextCursor }));
    } finally {
      setLoadingMore(false);
    }
  }, [cursor, loadingMore, teamId]);

  const onVerify = useCallback(
    async (hostname: string) => {
      if (DEV_MOCK) return;
      setBusy(hostname);
      setFailed(null);
      try {
        if (canManage) await act(() => teamApi(teamId).verifyDomain({ hostname }));
        else refreshLive();
        setMore(null);
      } catch (e) {
        setFailed(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(null);
      }
    },
    [teamId, canManage],
  );

  const onRemove = useCallback(
    async (hostname: string) => {
      if (DEV_MOCK) {
        setRemoved((r) => [...r, hostname]);
        return;
      }
      setBusy(hostname);
      setFailed(null);
      try {
        await act(() => teamApi(teamId).removeDomain({ hostname }));
        setMore(null);
      } catch (e) {
        setFailed(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(null);
      }
    },
    [teamId],
  );

  return (
    <Page>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16 }}>
        <PageTitle
          title="Domains"
          subtitle={
            <>
              Every app is already live on its <span style={{ fontFamily: 'var(--font-mono)' }}>*.substrat.run</span>{' '}
              hostname — custom domains bind on top.
            </>
          }
        />
        <div style={{ flex: 1 }} />
        {canManage && (
          <Button
            icon={<Ic name="plus" />}
            onClick={() => {
              setAdd(true);
              // A picker whose apps read failed earlier reads them again when it is opened.
              if (appsReq.state.state === 'error') void appsReq.reload();
            }}
          >
            Add domain
          </Button>
        )}
      </div>

      {failed && (
        <div role="alert" style={{ background: 'var(--status-danger-bg)', borderRadius: 6, padding: '10px 14px', fontSize: 12.5, color: 'var(--status-danger-fg)', lineHeight: 1.6 }}>
          {failed}
        </div>
      )}

      <div style={{ ...card, overflow: 'hidden' }}>
        <div className="m-hide"
          style={{
            display: 'grid', gridTemplateColumns: COLS, alignItems: 'center', height: 36, padding: '0 16px',
            fontSize: 11, fontWeight: 500, letterSpacing: '0.06em', textTransform: 'uppercase',
            color: 'var(--text-tertiary)', borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <span>Hostname</span>
          <span>App</span>
          <span>Status</span>
          <span>Added</span>
          <span />
        </div>
        <RequestView
          state={domains}
          what="this team's domains"
          onRetry={() => void load()}
          skeleton={<DomainsSkeleton />}
          empty={
            <div style={{ padding: '18px 16px', fontSize: 13, color: 'var(--text-tertiary)' }}>
              No custom domains yet.{canManage && ' Add one to serve an app on your own hostname.'}
            </div>
          }
        >
          {(rows) =>
            rows.map((d, i) => (
              <DomainRowView
                key={d.hostname}
                d={d}
                last={i === rows.length - 1}
                busy={busy === d.hostname}
                canManage={canManage}
                onVerify={() => onVerify(d.hostname)}
                onRemove={() => onRemove(d.hostname)}
              />
            ))
          }
        </RequestView>
        {cursor !== null && domains.state === 'ok' && (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '10px 16px', borderTop: '1px solid var(--border-subtle)' }}>
            <Button variant="secondary" onClick={() => void loadMore()} disabled={loadingMore}>
              {loadingMore ? 'Loading…' : 'Load more'}
            </Button>
          </div>
        )}
      </div>
      {kept.state === 'error' && <RequestError what="the addresses kept for your team" error={kept.error} onRetry={() => void load()} style={{ padding: 0 }} />}
      {kept.state === 'ok' && kept.value.entries.length > 0 && (
        <div style={{ ...card, overflow: 'hidden' }}>
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-subtle)' }}>
            <div style={{ fontSize: 13, fontWeight: 500 }}>Kept for you</div>
            <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
              Addresses of your archived apps. Only your team can use them again.
              {keptLimit.state === 'ok' && (
                <>
                  {' '}Your team keeps {keptLimit.value.kept} of at most {keptLimit.value.limit}
                  {keptLimit.value.kept >= keptLimit.value.limit ? '; the next app you archive releases the one kept longest.' : '.'}
                </>
              )}
            </div>
          </div>
          {kept.value.entries.map((k) => (
            <div key={k.hostname} className="m-row" style={{ display: 'grid', gridTemplateColumns: '2.2fr 1.4fr 1.6fr', alignItems: 'center', minHeight: 36, padding: '0 16px', fontSize: 13 }}>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>{k.hostname}</span>
              <span>{k.app}</span>
              <span style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>
                {k.archivedAt ? `Archived ${shortDate(k.archivedAt)}` : 'Archived'}
              </span>
            </div>
          ))}
        </div>
      )}

      <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
        Default hostnames (<span style={{ fontFamily: 'var(--font-mono)' }}>acme-hr.substrat.run</span>, …) are managed
        automatically and not listed here.
      </div>

      <AddDomainDialog teamId={teamId} open={add} apps={appsReq.state} onRetryApps={() => void appsReq.reload()} onClose={() => setAdd(false)} onAdded={load} />
    </Page>
  );
}

/** Domain rows while the list is read: the loaded row's height, in its columns (#3244). */
function DomainsSkeleton() {
  return (
    <SkeletonRegion label="Loading domains…">
      {[0, 1, 2].map((i) => (
        <div className="m-row" key={i} style={{ display: 'grid', gridTemplateColumns: COLS, alignItems: 'center', height: 40, padding: '0 16px', borderBottom: i === 2 ? 'none' : '1px solid var(--border-subtle)' }}>
          <Skeleton w="60%" h={12} />
          <Skeleton w="50%" h={12} />
          <Skeleton w={72} h={20} r={999} />
          <Skeleton w={60} h={11} />
          <span />
        </div>
      ))}
    </SkeletonRegion>
  );
}

function DomainRowView({
  d, last, busy, canManage, onVerify, onRemove,
}: {
  d: DomainRow;
  last: boolean;
  busy: boolean;
  canManage: boolean;
  onVerify: () => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const s = STATUS.get(d.status) ?? { kind: 'neutral', label: d.status };
  const hasRecords = d.validationRecords.length > 0 && d.status !== 'active';
  return (
    <div style={{ borderBottom: last ? 'none' : '1px solid var(--border-subtle)' }}>
      <div className="m-row" style={{ display: 'grid', gridTemplateColumns: COLS, alignItems: 'center', height: 40, padding: '0 16px', fontSize: 13 }}>
        {d.status === 'active' ? (
          <a
            href={`https://${d.hostname}`}
            target="_blank"
            rel="noreferrer"
            style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, display: 'inline-flex', alignItems: 'center', gap: 5 }}
          >
            {d.hostname}
            <Ic name="external" size={11} />
          </a>
        ) : (
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, color: 'var(--text-primary)' }}>{d.hostname}</span>
        )}
        <span style={{ fontSize: 13 }}>{d.app}</span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Pill kind={s.kind} pulse={s.pulse}>
            {s.label}
          </Pill>
          {d.status === 'active' && d.primary && <MonoTag color="var(--text-tertiary)">primary</MonoTag>}
          {/* Any status but active may still change, a new one included. "Check again" re-polls issuance, which only
              someone who may manage apps may do; "Refresh" reads the list again. */}
          {d.status !== 'active' && (
            <span
              onClick={busy ? undefined : onVerify}
              style={{ fontSize: 12, color: 'var(--text-brand)', cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.5 : 1 }}
            >
              {busy ? 'Checking…' : canManage ? 'Check again' : 'Refresh'}
            </span>
          )}
        </span>
        <span data-label="Added" style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>{relativeTime(d.createdAt)}</span>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 4 }}>
          {hasRecords && (
            <IconButton label="Show DNS records" size="sm" onClick={() => setOpen((o) => !o)} style={{ ...ROW_ICON, transform: open ? 'rotate(180deg)' : 'none' }}>
              <Ic name="chevronDown" size={16} />
            </IconButton>
          )}
          {canManage && (
            <IconButton label="Remove domain" size="sm" disabled={busy} onClick={onRemove} style={ROW_ICON}>
              <Ic name="trash" size={15} />
            </IconButton>
          )}
        </div>
      </div>

      {d.status === 'failed' && d.statusNote && (
        <div style={{ margin: '0 16px 12px', background: 'var(--status-danger-bg)', borderRadius: 6, padding: '10px 14px', fontSize: 12.5, color: 'var(--status-danger-fg)', lineHeight: 1.6 }}>
          {d.statusNote}
        </div>
      )}

      {open && hasRecords && (
        <div style={{ margin: '0 16px 14px' }}>
          <DnsRecords records={d.validationRecords} />
        </div>
      )}
    </div>
  );
}

/** The records a tenant must publish for a custom domain to validate — copy-ready rows. */
export function DnsRecords({ records }: { records: DnsRecord[] }) {
  return (
    <div style={{ background: 'var(--surface-inset)', border: '1px solid var(--border-subtle)', borderRadius: 8, padding: '12px 14px', display: 'grid', gridTemplateColumns: '64px 1fr 1.4fr 24px', alignItems: 'center', gap: '8px 10px', fontSize: 12.5 }}>
      <span style={{ color: 'var(--text-tertiary)' }}>Type</span>
      <span style={{ color: 'var(--text-tertiary)' }}>Name</span>
      <span style={{ color: 'var(--text-tertiary)' }}>Value</span>
      <span />
      {records.map((r) => (
        <RecordRow key={`${r.type}:${r.name}`} r={r} />
      ))}
    </div>
  );
}

/** The DNS record type to create for each kind the plane names; one this page does not know is shown as the plane named it. */
const RECORD_TYPE = new Map([
  ['hostname', 'CNAME'],
  ['txt', 'TXT'],
]);

function RecordRow({ r }: { r: DnsRecord }) {
  const type = RECORD_TYPE.get(r.type) ?? r.type;
  return (
    <>
      <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>{type}</span>
      <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)', wordBreak: 'break-all' }}>{r.name}</span>
      <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)', wordBreak: 'break-all' }}>{r.value}</span>
      <CopyButton text={r.value} />
    </>
  );
}

function AddDomainDialog({
  teamId, open, apps, onRetryApps, onClose, onAdded,
}: {
  teamId: string;
  open: boolean;
  /** A request (#3244): "No apps yet" only once the apps have been read. */
  apps: RequestState<AppRow[]>;
  onRetryApps: () => void;
  onClose: () => void;
  onAdded: () => Promise<void> | void;
}) {
  const [hostname, setHostname] = useState('');
  const [appScopeId, setAppScopeId] = useState('');
  const [records, setRecords] = useState<DnsRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const appOptions = apps.state === 'ok' ? apps.value.map((a) => ({ value: a.app_scope_id, label: a.name })) : [];
  const noApps = apps.state === 'loading' ? 'Reading apps…' : apps.state === 'error' ? 'Could not read the apps' : 'No apps yet';
  const chosen = appScopeId || appOptions[0]?.value || '';

  const reset = () => {
    setHostname('');
    setAppScopeId('');
    setRecords(null);
    setError(null);
  };

  const submit = async () => {
    setError(null);
    if (!hostname.trim() || !chosen) {
      setError('Pick an app and enter a domain.');
      return;
    }
    setSaving(true);
    try {
      const row = await teamApi(teamId).addDomain({ hostname: hostname.trim().toLowerCase(), appScopeId: chosen });
      if (row.status === 'failed') {
        // The bind recorded the row but issuance failed right away (e.g. Cloudflare
        // rejected the create) — show the reason here, not just a "failed" pill later.
        setError(row.statusNote ?? 'The domain was recorded but certificate issuance could not start.');
        await onAdded();
        return;
      }
      setRecords(row.validationRecords ?? []);
      await onAdded();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not add the domain.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      title="Add a domain"
      confirmLabel={records ? 'Done' : saving ? 'Adding…' : 'Add domain'}
      cancelLabel={records ? undefined : 'Close'}
      confirmDisabled={saving}
      onCancel={() => {
        reset();
        onClose();
      }}
      onConfirm={records ? () => { reset(); onClose(); } : submit}
      width={520}
    >
      {records ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            Publish these records with your DNS provider. The domain goes live once they validate — use{' '}
            <b>Check again</b> to re-poll.
          </div>
          {records.length > 0 ? <DnsRecords records={records} /> : <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Recorded — issuance will start shortly.</div>}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {apps.state === 'error' && <RequestError what="this team's apps" error={apps.error} onRetry={onRetryApps} style={{ padding: 0 }} />}
          <Select
            label="App"
            options={appOptions.length ? appOptions : [{ value: '', label: noApps, disabled: true }]}
            value={chosen}
            onChange={(e) => setAppScopeId(e.target.value)}
          />
          <Input
            label="Domain"
            placeholder="legal.acme.com"
            mono
            value={hostname}
            onChange={(e) => setHostname(e.target.value)}
          />
          {error && <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{error}</div>}
          <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
            After adding, we’ll show the DNS records to publish. Certificate issuance is automatic once they validate.
          </div>
        </div>
      )}
    </Dialog>
  );
}
