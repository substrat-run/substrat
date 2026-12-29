import { useEffect, useState } from 'react';
import { upstreamReferenceOf, type OpsFailureEntry, type Tenant, type TenantId } from '@substrat-run/contracts';
import { Badge, Button, Card, Input, Select, Table, Tag } from '../components';
import { ActorCell } from '../patterns/ActorCell';
import type { Api } from '../lib/api';
import { failureLink, failurePage } from '../lib/failure-row';

/**
 * The handle a Cloudflare support ticket wants for a row: Cloudflare's own when the row names it
 * (#2540: a withheld failure keeps it at the start of staff's row), else the row's reference.
 */
export function supportReference(e: Pick<OpsFailureEntry, 'message' | 'reference'>): string | null {
  return upstreamReferenceOf(e.message) ?? e.reference;
}

/** What the copy button calls that reference: a Cloudflare support handle only when it is one. */
export function supportReferenceLabel(e: Pick<OpsFailureEntry, 'message'>): string {
  return upstreamReferenceOf(e.message) ? 'Copy reference for CF support' : 'Copy reference';
}

/** Debounce a text filter so an exact-match server param isn't refetched per keystroke. */
function useDebounced(value: string, ms = 400): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

type StrandedCopies = Awaited<ReturnType<Api['listStrandedCopies']>>;

/**
 * #5537: the copies reaps could not wipe, because the script holding them predates the delete call. They
 * stay named in the copy ledger (state `stranded`) after the scope is gone, so staff can see what is left
 * and where. Shows nothing while there are none; one page, oldest first.
 */
function StrandedStorage({ api, tenants }: { api: Api; tenants: Map<TenantId, Tenant> }) {
  const [list, setList] = useState<StrandedCopies>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    api.listStrandedCopies().then(
      (r) => live && (setList(r), setError(undefined)),
      (e: unknown) => live && setError((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, [api]);
  if (error) {
    return (
      <Card>
        <span style={{ fontSize: 13, color: 'var(--status-danger-fg)' }}>Stranded storage could not be read: {error}</span>
      </Card>
    );
  }
  if (!list || list.copies.length === 0) return null;
  return (
    <Card
      padding={0}
      footer={
        'Copies a reap could not wipe: the script holding each predates the delete call. Each is also a ' +
        'scope.reap · storage-stranded failure below. An entry stays listed here; deleting its script later does not clear it.' +
        (list.truncated ? ' More than this page holds; the oldest are shown.' : '')
      }
    >
      <Table
        label="Stranded storage"
        rows={list.copies}
        rowKey={(r) => `${r.tenantId}/${r.scopeId}/${r.scriptRef}/${r.moveId}`}
        columns={[
          { header: 'Tenant', render: (r) => <Tag mono>{tenants.get(r.tenantId)?.slug ?? r.tenantId}</Tag> },
          { header: 'Scope', mono: true, render: (r) => r.scopeId },
          { header: 'Script', mono: true, render: (r) => r.scriptRef },
        ]}
      />
    </Card>
  );
}

export interface OpsFailuresProps {
  api: Api;
  tenants: Map<TenantId, Tenant>;
  /** Pre-narrow to one vertical — the jump from a vertical's failures strip. */
  initialVertical?: string;
  /** Pre-narrow to one issue's exemplar rows — the jump from Operations → Issues (#1233). */
  initialFingerprint?: string;
  /**
   * Pre-fill the free-text filter — the jump from a Services tile (#1690 §2). Client-side
   * and page-scoped like `q` always is: a Services count and what this box then shows are
   * not claimed to agree exactly, only to point at the same rows.
   */
  initialQuery?: string;
  /** What the address names (`failureLink`): one row, shown open, or a reference, which pre-fills its filter. */
  link?: string;
  /** The view no longer shows what `link` named, so the address should not say it. */
  onLeaveLink?: () => void;
}

/**
 * Operations → Failures (#559): what the platform could NOT do — durable rows the
 * admin log deliberately does not hold (it audits successful mutations; a failure
 * changed nothing). Each row carries the upstream `reference = <id>` when one was
 * extracted, so the handle a CI log prints finally resolves to something on our
 * side — and copies out for a Cloudflare support ticket, which is the only place
 * a redacted storage fault's reference actually resolves.
 */
export function OpsFailures({ api, tenants, initialVertical, initialFingerprint, initialQuery, link, onLeaveLink }: OpsFailuresProps) {
  const [entries, setEntries] = useState<OpsFailureEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(failureLink(link).row);
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState<string>();

  const [tenantFilter, setTenantFilter] = useState('all');
  // The issue jump (#1233): an exact fingerprint filter with no typing surface —
  // it embeds U+001F, so it arrives by navigation and leaves by the clear chip.
  const [fingerprint, setFingerprint] = useState(initialFingerprint);
  const [verticalInput, setVerticalInput] = useState(initialVertical ?? '');
  const [referenceInput, setReferenceInput] = useState(failureLink(link).reference ?? '');
  const [row, setRow] = useState(failureLink(link).row);
  // Server-side narrowing is EXACT match (vertical slug, upstream reference) —
  // debounced so typing doesn't refetch per keystroke. Free-text stays client-side.
  const vertical = useDebounced(verticalInput.trim());
  const reference = useDebounced(referenceInput.trim());
  const [q, setQ] = useState(initialQuery ?? '');

  const serverFilter = {
    tenantId: tenantFilter === 'all' ? undefined : (tenantFilter as TenantId),
    vertical: vertical || undefined,
    reference: reference || undefined,
    fingerprint: fingerprint || undefined,
  };

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const page = await failurePage(api, serverFilter, row);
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
  }, [api, tenantFilter, vertical, reference, fingerprint, row]);

  async function loadOlder() {
    if (!cursor) return;
    const page = await failurePage(api, { ...serverFilter, cursor }, undefined);
    setEntries((prev) => [...prev, ...page.entries]);
    setCursor(page.nextCursor);
  }

  /** Every way out of what the address named: the one row, or its reference. */
  function leaveLink(nextReference: string) {
    setRow(undefined);
    setReferenceInput(nextReference);
    onLeaveLink?.();
  }

  function copyReference(ref: string) {
    void navigator.clipboard.writeText(ref).then(() => {
      setCopied(ref);
      setTimeout(() => setCopied(undefined), 1500);
    });
  }

  const visible = entries.filter((e) => {
    if (!q) return true;
    const hay = `${e.operation}${e.stage ?? ''}${e.message}${e.actor}${e.scopeId ?? ''}`.toLowerCase();
    return hay.includes(q.toLowerCase());
  });


  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h1 style={{ margin: 0, fontSize: 22, lineHeight: '29px', fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--text-primary)' }}>
          Failures
        </h1>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-tertiary)', maxWidth: 640 }}>
          Operational failures — what the platform could <em>not</em> do, newest first. Distinct from the
          admin log, which audits what succeeded. A <code>reference</code> is Cloudflare's redacted-fault
          handle: copy it into a CF support ticket; it resolves nowhere else.
        </p>
      </div>

      <div style={{ display: 'flex', gap: 10 }}>
        <Input placeholder="Filter by operation, message, or scope…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 280 }} />
        <Select
          options={[
            { value: 'all', label: 'All tenants' },
            ...[...tenants.values()].map((t) => ({ value: t.id, label: t.slug })),
          ]}
          value={tenantFilter}
          onChange={(e) => setTenantFilter(e.target.value)}
          style={{ width: 160 }}
        />
        <Input placeholder="Vertical (exact slug)" mono value={verticalInput} onChange={(e) => setVerticalInput(e.target.value)} style={{ width: 200 }} />
        <Input placeholder="reference = …" mono value={referenceInput} onChange={(e) => leaveLink(e.target.value)} style={{ width: 220 }} />
        {row && (
          <Button variant="ghost" size="sm" onClick={() => leaveLink(referenceInput)}>
            showing one failure · clear
          </Button>
        )}
        {fingerprint && (
          <Button variant="ghost" size="sm" onClick={() => setFingerprint(undefined)}>
            showing one issue's rows · clear
          </Button>
        )}
      </div>

      {error && (
        <Card>
          <span style={{ fontSize: 13, color: 'var(--status-danger-fg)' }}>{error}</span>
        </Card>
      )}

      <StrandedStorage api={api} tenants={tenants} />

      <Card
        padding={0}
        footer="Rows are pruned after the retention horizon (90 days). Row click shows the full message. Cursor-paginated."
      >
        <Table
          label="Ops failures"
          rows={visible}
          rowKey={(e) => e.id}
          expanded={expanded}
          onRowClick={(e) => setExpanded(expanded === e.id ? undefined : e.id)}
          detail={(e) => (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5 }}>
              <div style={{ fontFamily: 'var(--font-mono)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'var(--text-primary)' }}>
                {e.message}
              </div>
              <div style={{ display: 'flex', gap: 16, alignItems: 'center', color: 'var(--text-tertiary)' }}>
                <ActorCell actor={e.actor} />
                {e.scopeId && <span style={{ fontFamily: 'var(--font-mono)' }}>scope {e.scopeId}</span>}
                {/* #2540: a withheld failure's own reference is the platform's; Cloudflare's,
                    when there is one, is named at the start of staff's row. */}
                {supportReference(e) && (
                  <Button size="sm" variant="secondary" onClick={() => copyReference(supportReference(e)!)}>
                    {copied === supportReference(e) ? 'Copied' : supportReferenceLabel(e)}
                  </Button>
                )}
                {/* #2540: a tenant's row may say only what was answered; the failure's own
                    text is on a row with no tenant under the same reference. */}
                {e.tenantId && e.reference && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      // Every filter the staff row could miss: the tenant and the page text.
                      setTenantFilter('all');
                      setQ('');
                      leaveLink(e.reference!);
                    }}
                  >
                    All rows with this reference
                  </Button>
                )}
              </div>
            </div>
          )}
          emptyText={row && !error ? 'This failure is no longer kept, or another filter hides it.' : entries.length === 0 && !error ? 'No failures recorded — a quiet fleet.' : 'No entries match.'}
          columns={[
            { header: 'Time', mono: true, muted: true, render: (e) => e.at.slice(0, 19).replace('T', ' ') },
            {
              header: 'Operation',
              mono: true,
              render: (e) => (
                <>
                  {e.operation}
                  {e.stage && <span style={{ color: 'var(--text-tertiary)' }}> · {e.stage}</span>}
                </>
              ),
            },
            { header: 'Vertical', render: (e) => (e.vertical ? <Tag mono>{e.vertical}</Tag> : <span style={{ color: 'var(--text-placeholder)' }}>—</span>) },
            {
              header: 'Tenant',
              mono: true,
              muted: true,
              render: (e) =>
                e.tenantId ? (
                  (tenants.get(e.tenantId)?.slug ?? e.tenantId.slice(0, 8))
                ) : (
                  <span style={{ color: 'var(--text-placeholder)' }}>platform</span>
                ),
            },
            {
              header: 'Status',
              render: (e) => (e.status !== null ? <Badge status={e.status >= 500 ? 'danger' : 'warning'}>{e.status}</Badge> : <span style={{ color: 'var(--text-placeholder)' }}>—</span>),
            },
            {
              header: 'Reference',
              mono: true,
              render: (e) =>
                e.reference ? (
                  <button
                    title="Copy for a Cloudflare support ticket"
                    onClick={() => copyReference(e.reference!)}
                    style={{
                      background: 'none',
                      border: '1px solid var(--border-default)',
                      borderRadius: 4,
                      padding: '2px 6px',
                      fontFamily: 'var(--font-mono)',
                      fontSize: 11.5,
                      color: 'var(--text-secondary)',
                      cursor: 'pointer',
                    }}
                  >
                    {copied === e.reference ? 'copied' : e.reference}
                  </button>
                ) : (
                  <span style={{ color: 'var(--text-placeholder)' }}>—</span>
                ),
            },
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
