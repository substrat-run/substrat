import { useRef, useState } from 'react';
import type { EntityRef, Scope } from '@substrat-run/contracts';
import { Badge, Button, Card, Dialog, Input, Table } from '../components';
import type { Api } from '../lib/api';
import {
  entityOfInput,
  holdersOf,
  holdersSql,
  confirmLines,
  lapsed,
  revokeRequestOf,
  takeBack,
  takeBackSays,
  HOLDERS_LIMIT,
  type Holder,
} from '../lib/entity-grants';

const mono = { fontFamily: 'var(--font-mono)', fontSize: 12.5 } as const;
const stamp = (iso: string) => iso.replace('T', ' ').replace(/\.\d+Z$/, 'Z');

type Shown =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; entity: EntityRef; holders: Holder[]; truncated: boolean; readAt: string };

/**
 * #4586: one entity's per-entity grants on this scope: who holds which permission on it, and a revoke
 * for each (`HostAdmin.revokeEntityGrant`, #5052), behind a confirmation. Staff name the entity; the
 * holders are its tuples read through the scope's read-only SQL route, which the control plane
 * audits as a delegated read. The revoke is the audited route, and its result is shown as the admin
 * log recorded it: the outcome row, not the HTTP answer alone.
 *
 * Only a person's grant can be taken back here (the route takes a principal); an organisation's or a
 * connection's is listed and left alone.
 */
export function EntityGrantsCard({
  api,
  scope,
  onToast,
}: {
  api: Api;
  scope: Scope;
  onToast: (title: string, detail?: string, status?: 'success' | 'danger') => void;
}) {
  const [entityType, setEntityType] = useState('');
  const [entityId, setEntityId] = useState('');
  const [shown, setShown] = useState<Shown>({ kind: 'idle' });
  const [confirming, setConfirming] = useState<Holder | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; line: string } | null>(null);
  // A ref guards a double click, which a `useState` flag cannot.
  const revoking = useRef(false);

  const named = entityOfInput(entityType, entityId);

  async function load(entity: EntityRef): Promise<boolean> {
    setShown({ kind: 'loading' });
    try {
      const read = await api.queryScope(scope.tenantId, scope.id, { sql: holdersSql(entity) });
      setShown({ kind: 'ready', entity, holders: holdersOf(read), truncated: read.truncated || read.rows.length >= HOLDERS_LIMIT, readAt: new Date().toISOString() });
      return true;
    } catch (e) {
      setShown({ kind: 'error', message: e instanceof Error ? e.message : 'The grants could not be read.' });
      return false;
    }
  }

  async function confirmRevoke() {
    if (!confirming || shown.kind !== 'ready' || revoking.current) return;
    const request = revokeRequestOf(confirming, shown.entity);
    if (!request) return;
    revoking.current = true;
    setBusy(true);
    const name = `${request.permission} · ${request.principalId} · ${request.entity.entityType}:${request.entity.entityId}`;
    try {
      // The result as recorded: the admin log's outcome row, read after the call, whatever the call answered.
      const done = await takeBack(api, scope, request);
      setConfirming(null);
      await load(shown.entity);
      const says = takeBackSays(done);
      setResult({ ok: says.ok, line: says.line });
      if (done.failure !== null) {
        const message = done.failure instanceof Error ? done.failure.message : String(done.failure);
        onToast(says.unknown ? 'Not confirmed — the grant may or may not be taken back' : 'Refused', says.unknown ? `${name} · ${message}` : message, 'danger');
      } else {
        onToast(done.answer?.changed ? 'Grant taken back' : 'Nothing to take back', name, done.answer?.changed ? 'success' : undefined);
      }
    } finally {
      revoking.current = false;
      setBusy(false);
    }
  }

  const now = new Date().toISOString();
  const lines = confirming && shown.kind === 'ready' ? confirmLines(confirming, shown.entity, scope.slug) : null;

  return (
    <Card
      title="Access on one record"
      description="Name an entity of this scope to see who holds which permission on it, and take one grant back. Only the one grant goes: roles and the same key on other records stay."
      footer="The list is read through the scope's read-only SQL route, which the admin log records as a read with its statement; each revoke is recorded in the admin log as an intent and an outcome."
    >
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <Input label="Entity type" mono placeholder="list" value={entityType} onChange={(e) => setEntityType(e.target.value)} />
        <Input label="Entity id" mono placeholder="01J…" value={entityId} onChange={(e) => setEntityId(e.target.value)} />
        <Button disabled={!('entity' in named) || shown.kind === 'loading'} onClick={() => 'entity' in named && void load(named.entity)}>
          Show who holds access
        </Button>
      </div>
      {(entityType.trim() !== '' || entityId.trim() !== '') && 'reason' in named && (
        <p style={{ margin: '8px 0 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>{named.reason}</p>
      )}
      {shown.kind === 'loading' && <p style={{ margin: '12px 0 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>Loading…</p>}
      {shown.kind === 'error' && (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 12 }}>
          <Badge status="danger">Unavailable</Badge>
          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-tertiary)' }}>{shown.message}</p>
        </div>
      )}
      {shown.kind === 'ready' && (
        <div style={{ marginTop: 12 }}>
          <Table<Holder>
            rows={shown.holders}
            emptyText={`Nobody holds a grant on ${shown.entity.entityType}:${shown.entity.entityId} in ${scope.slug}.`}
            columns={[
              { header: 'Holder', render: (h) => <span style={mono}>{h.subject}</span> },
              { header: 'Permission', render: (h) => h.permission, mono: true },
              {
                header: 'Expires',
                render: (h) => (h.expiresAt === null ? 'never' : lapsed(h, now) ? <Badge status="neutral">{`expired ${stamp(h.expiresAt)}`}</Badge> : stamp(h.expiresAt)),
                muted: true,
              },
              {
                header: '',
                render: (h) =>
                  revokeRequestOf(h, shown.entity) ? (
                    <Button size="sm" variant="secondary" onClick={() => setConfirming(h)}>
                      Take back
                    </Button>
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>not a person</span>
                  ),
              },
            ]}
          />
          <p style={{ margin: '8px 0 0', fontSize: 12.5, color: 'var(--text-tertiary)' }} aria-live="polite">
            Read {stamp(shown.readAt)}.{shown.truncated ? ` Cut at ${HOLDERS_LIMIT} rows.` : ''}
          </p>
        </div>
      )}
      {result && (
        <p style={{ margin: '12px 0 0', fontSize: 13, color: result.ok ? 'var(--text-secondary)' : 'var(--status-danger-fg)' }} role="status">
          {result.line}
        </p>
      )}
      <Dialog
        open={confirming !== null}
        title={lines?.title ?? ''}
        description={lines?.description ?? ''}
        danger
        confirmLabel="Take back"
        width={480}
        busy={busy}
        onConfirm={confirmRevoke}
        onCancel={() => setConfirming(null)}
      />
    </Card>
  );
}
