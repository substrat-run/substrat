import { useEffect, useState } from 'react';
import type { BrokerDeadLetter, Scope } from '@substrat-run/contracts';
import { Badge, Button, Card, Dialog, Table } from '../components';
import { ApiError, type Api } from '../lib/api';

/** `2026-11-28 21:12Z`: to the minute, which is all a dead letter's times need. */
const stamp = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)}Z`;

/** What the card can say: still loading, no broker for this app, refused, or the entries. */
type State =
  | { kind: 'loading' }
  | { kind: 'none' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; entries: BrokerDeadLetter[] };

/**
 * The app's delivery-broker dead letter (K-74, #3474), as the platform's operators see it: what
 * gave up, at which receiver, how often and when, and the receiver's status code. Never the
 * message or the receiver's error text — the plane strips both from a staff read, so there is
 * nothing here to hide. The tenant's admin sees the same entries with content on the dashboard's
 * Data tab. Resend and discard are the operator's levers once a receiver is fixed; each is an
 * admin-log row under the staff actor.
 */
export function BrokerDeadLettersCard({
  api,
  scope,
  onToast,
}: {
  api: Api;
  scope: Scope;
  onToast: (title: string, detail?: string, status?: 'success' | 'danger') => void;
}) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [dialog, setDialog] = useState<{ entry: BrokerDeadLetter; verb: 'resend' | 'discard' } | null>(null);
  const [busy, setBusy] = useState(false);

  async function load(): Promise<State> {
    try {
      const page = await api.brokerDeadLetters(scope.tenantId, scope.id);
      return { kind: 'ready', entries: page.entries };
    } catch (e) {
      // 404: the app runs no broker yet (K-74 rolls out per tenant), or the plane predates the route.
      if (e instanceof ApiError && e.status === 404) return { kind: 'none' };
      return { kind: 'error', message: e instanceof Error ? e.message : String(e) };
    }
  }

  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    void load().then((s) => {
      if (!cancelled) setState(s);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, scope.tenantId, scope.id]);

  async function confirm() {
    if (!dialog || busy) return;
    const { entry, verb } = dialog;
    setBusy(true);
    try {
      const { moved } = await api.moveBrokerDeadLetter(scope.tenantId, scope.id, verb, {
        messageId: entry.messageId,
        receiver: entry.receiver,
      });
      onToast(
        moved > 0 ? (verb === 'resend' ? 'Resent' : 'Discarded') : 'Nothing moved',
        moved > 0 ? `${entry.type} → ${entry.receiver}` : 'It was no longer in dead letter: resent, discarded or expired since this was read.',
      );
      setDialog(null);
      setState(await load());
    } catch (e) {
      onToast('Refused', e instanceof Error ? e.message : String(e), 'danger');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title="Dead letter"
      description="Messages this app's delivery broker gave up on (K-74), kept 14 days. Metadata only: the tenant's admin sees the content."
    >
      {state.kind === 'loading' && <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-tertiary)' }}>Loading…</p>}
      {state.kind === 'none' && (
        <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          This app runs no delivery broker yet, or carries no kernel scope, so nothing of it can be in dead letter.
        </p>
      )}
      {state.kind === 'error' && (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
          <Badge status="danger">Unavailable</Badge>
          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-tertiary)' }}>{state.message}</p>
        </div>
      )}
      {state.kind === 'ready' && (
        <Table<BrokerDeadLetter>
          rows={state.entries}
          rowKey={(e) => `${e.messageId}|${e.receiver}`}
          emptyText="Nothing in dead letter."
          columns={[
            { header: 'Type', key: 'type', mono: true },
            { header: 'Receiver', key: 'receiver', mono: true },
            { header: 'Message', render: (e) => <span title={e.messageId} style={{ fontFamily: 'var(--font-mono)' }}>{e.messageId.slice(-8)}</span> },
            { header: 'Attempts', render: (e) => `${e.attempts}${e.resends > 0 ? ` · resent ${e.resends}×` : ''}` },
            { header: 'Status', render: (e) => (e.lastStatus === null ? '—' : <Badge status="danger">{String(e.lastStatus)}</Badge>) },
            { header: 'Gave up', render: (e) => <span title={`kept until ${stamp(e.expiresAt)}`}>{stamp(e.deadAt)}</span>, mono: true, muted: true },
            {
              header: 'Action',
              align: 'right',
              render: (e) => (
                <span style={{ display: 'inline-flex', gap: 6 }}>
                  <Button size="sm" variant="secondary" onClick={() => setDialog({ entry: e, verb: 'resend' })}>
                    Resend
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setDialog({ entry: e, verb: 'discard' })}>
                    Discard
                  </Button>
                </span>
              ),
            },
          ]}
        />
      )}
      <Dialog
        open={dialog !== null}
        title={dialog ? `${dialog.verb === 'resend' ? 'Resend' : 'Discard'} ${dialog.entry.type} → ${dialog.entry.receiver}?` : ''}
        description={
          dialog?.verb === 'resend'
            ? 'It is due again at once, with its attempts afresh. Do this once the receiver is fixed. The admin log records it under your name.'
            : 'It is not delivered, and later messages with its ordering key move on. The admin log records it under your name.'
        }
        danger={dialog?.verb === 'discard'}
        confirmLabel={dialog?.verb === 'resend' ? 'Resend' : 'Discard'}
        width={480}
        busy={busy}
        onConfirm={confirm}
        onCancel={() => setDialog(null)}
      />
    </Card>
  );
}
