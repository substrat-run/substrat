import { useEffect, useState } from 'react';
import { Button, Dialog } from '@substrat-run/ui/wa';
import { teamApi, type AppRow } from '../lib/api';
import { card, Eyebrow } from '../components/ui';
import { relativeTime, shortId, untilTime } from '../lib/format';
import { DEV_MOCK } from '../lib/mock';
import { MOCK_BROKER_QUEUE, type BrokerQueueRead, type QueuedDeliveryRow } from '../lib/mock-delivery-queue';
import { readable } from './AppDeadLetters';

type State =
  | { kind: 'loading' }
  | { kind: 'refused' }
  | { kind: 'failed'; message: string }
  | { kind: 'ready'; queue: BrokerQueueRead };

/** When something next happens, after a verb: "in 3m", "on Dec 5", or "shortly" once its time has passed. */
function when(iso: string): string {
  const t = untilTime(iso);
  return t.startsWith('expired') ? 'shortly' : t.startsWith('until ') ? `on ${t.slice('until '.length)}` : t;
}

/** Why one delivery waits, as a person reads it. An unknown word (a newer plane) is shown as it is. */
function waitLabel(d: QueuedDeliveryRow): string {
  switch (d.wait) {
    case 'due':
      return 'Being sent now';
    case 'scheduled':
      return d.nextAt ? `Queued, first try ${when(d.nextAt)}` : 'Queued';
    case 'retry':
      return d.nextAt ? `Failed, tried again ${when(d.nextAt)}` : 'Failed, tried again shortly';
    case 'ordering':
      return 'Waiting behind an earlier message with the same ordering key';
    case 'paused':
      return d.nextAt ? `Receiver paused, tried again ${when(d.nextAt)}` : 'Receiver paused';
    case 'slowed':
      return d.nextAt ? `Receiver asked to slow down, sent ${when(d.nextAt)}` : 'Receiver asked to slow down';
    case 'expired':
      return 'Past the time to live its sender gave it: it goes to dead letter, not to the receiver';
    default:
      return d.wait;
  }
}

/** A receiver's state, as a person reads it. */
function receiverState(r: BrokerQueueRead['receivers'][number]): { text: string; tone: string } {
  if (r.state === 'paused') {
    return {
      text: `Paused after ${r.failures} failures in a row${r.blockedUntil ? `; one message is tried ${when(r.blockedUntil)}` : ''}`,
      tone: 'var(--status-warning-fg)',
    };
  }
  if (r.state === 'slowed') return { text: `Asked to slow down${r.blockedUntil ? `, sending again ${when(r.blockedUntil)}` : ''}`, tone: 'var(--text-secondary)' };
  return { text: r.pending === 0 ? 'Up to date' : 'Delivering', tone: 'var(--text-tertiary)' };
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A delivery waiting on its own backoff or first try, which "Send now" makes due; anything else waits on something it cannot skip. */
const sendable = (d: QueuedDeliveryRow) => d.wait === 'retry' || d.wait === 'scheduled';

type Move = { verb: 'resume'; receiver: string } | { verb: 'send-now'; delivery: QueuedDeliveryRow };

/**
 * Data › Delivery's queue (K-74, #3877): what this app's delivery broker still owes each receiver,
 * each receiver's pause, and the oldest waiting messages with why each waits and their content, so
 * the team's owner or admin sees something stuck before it reaches dead letter. Two moves, each
 * confirmed and recorded in Audit: a paused receiver resumed now (its next send is still the one
 * probe), and a message waiting on its retry sent now (never ahead of its ordering key).
 *
 * Owner and admin only, as the dead letter: a waiting message shows its content. The dashboard scope
 * refuses anyone else before the platform is asked; `canManage` only decides what to draw.
 */
export function AppDeliveryQueue({
  teamId,
  app,
  canManage,
  scopeId,
  environment,
}: {
  teamId: string;
  app: AppRow;
  canManage: boolean;
  /** D-83: a named environment's scope, whose read reaches that environment's own broker. Absent: production's. */
  scopeId?: string;
  /** The named environment's name, for the copy; absent for production. */
  environment?: string;
}) {
  const scope = scopeId ?? app.app_scope_id;
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [open, setOpen] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [pending, setPending] = useState<Move | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = async (): Promise<State> => {
    if (DEV_MOCK) return { kind: 'ready', queue: MOCK_BROKER_QUEUE };
    try {
      return { kind: 'ready', queue: await teamApi(teamId).readAppBrokerQueue({ scopeId: scope }) };
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 403) return { kind: 'refused' };
      return { kind: 'failed', message: e instanceof Error ? e.message : String(e) };
    }
  };

  const refresh = async () => {
    setReading(true);
    try {
      setState(await load());
    } finally {
      setReading(false);
    }
  };

  const act = async () => {
    if (!pending || busy) return;
    setBusy(true);
    try {
      let moved: number;
      if (DEV_MOCK) {
        moved = 1;
        setState((s) => (s.kind === 'ready' ? { ...s, queue: movedInMock(s.queue, pending) } : s));
      } else {
        ({ moved } =
          pending.verb === 'resume'
            ? await teamApi(teamId).resumeAppBrokerReceiver({ scopeId: scope, receiver: pending.receiver })
            : await teamApi(teamId).sendAppBrokerMessageNow({ scopeId: scope, messageId: pending.delivery.messageId, receiver: pending.delivery.receiver }));
        setState(await load());
      }
      setNote(
        pending.verb === 'resume'
          ? moved === 0
            ? `Nothing moved: ‘${pending.receiver}’ was no longer paused when this was asked.`
            : `Resumed ‘${pending.receiver}’: one message is sent to it within a few seconds. Recorded in Audit under your name.`
          : moved === 0
            ? 'Nothing moved: the message was no longer waiting for a retry (sent, in dead letter or behind another since this page was read).'
            : `${pending.delivery.type} is sent to ${pending.delivery.receiver} within a few seconds. Recorded in Audit under your name.`,
      );
      setPending(null);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!canManage) return;
    let live = true;
    setState({ kind: 'loading' });
    void load().then((s) => live && setState(s));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teamId, scope, canManage]);

  const queue = state.kind === 'ready' ? state.queue : null;
  const muted = { fontSize: 12.5, color: 'var(--text-tertiary)' } as const;
  return (
    <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Eyebrow>Delivery queue</Eyebrow>
        <span style={{ ...muted, flex: 1, minWidth: 0 }}>
          Messages from {app.name}
          {environment ? <> in <span style={{ fontFamily: 'var(--font-mono)' }}>{environment}</span>, from its own broker,</> : null} that
          are still being delivered, per receiver. A receiver that fails several times in a row is paused, then tried with one message.
        </span>
        {canManage && queue?.available && (
          <Button variant="ghost" size="sm" onClick={() => void refresh()} disabled={reading}>
            {reading ? 'Reading…' : 'Refresh'}
          </Button>
        )}
      </div>
      {!canManage || state.kind === 'refused' ? (
        <div style={muted}>Waiting messages show their content, so they need an owner or admin of the team.</div>
      ) : state.kind === 'loading' ? (
        <div style={muted}>Loading…</div>
      ) : state.kind === 'failed' ? (
        <div style={{ fontSize: 12.5, color: 'var(--status-warning-fg)' }}>
          The queue could not be read, so this is not a statement that nothing is waiting. {state.message}
        </div>
      ) : !queue!.available ? (
        <div style={muted}>
          {app.name} does not deliver through the platform’s broker yet, so it has no queue here. Its deliveries are under Observability › Flow.
        </div>
      ) : (
        <>
          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            {queue!.totals.depth === 0
              ? 'Nothing is waiting: every message was delivered or is in dead letter below.'
              : `${count(queue!.totals.depth, 'message', 'messages')} waiting · oldest from ${relativeTime(queue!.totals.oldestAt!)}`}
            {queue!.totals.pausedReceivers > 0 ? ` · ${count(queue!.totals.pausedReceivers, 'receiver', 'receivers')} paused` : ''}
            {queue!.totals.deadLetters > 0 ? ` · ${queue!.totals.deadLetters} in dead letter` : ''}
            {queue!.held > 0 ? ` · ${queue!.held} held until the broker has a receiver` : ''}
          </div>
          {queue!.receivers.length > 0 && (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--text-tertiary)' }}>
                  <th style={{ fontWeight: 500, padding: '4px 8px 4px 0' }}>Receiver</th>
                  <th style={{ fontWeight: 500, padding: '4px 8px', textAlign: 'right' }}>Waiting</th>
                  <th style={{ fontWeight: 500, padding: '4px 8px', textAlign: 'right' }}>Retrying</th>
                  <th style={{ fontWeight: 500, padding: '4px 8px', textAlign: 'right' }}>Dead letter</th>
                  <th style={{ fontWeight: 500, padding: '4px 8px' }}>Oldest</th>
                  <th style={{ fontWeight: 500, padding: '4px 0 4px 8px' }}>State</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {queue!.receivers.map((r) => {
                  const s = receiverState(r);
                  return (
                    <tr key={r.receiver} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                      <td style={{ padding: '6px 8px 6px 0', fontFamily: 'var(--font-mono)' }}>{r.receiver}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right' }}>{r.pending}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right' }}>{r.retrying}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right' }}>{r.dead}</td>
                      <td style={{ padding: '6px 8px', color: 'var(--text-tertiary)' }}>{r.oldestAt ? relativeTime(r.oldestAt) : '—'}</td>
                      <td style={{ padding: '6px 0 6px 8px', color: s.tone }}>{s.text}</td>
                      <td style={{ padding: '6px 0 6px 8px', textAlign: 'right' }}>
                        {r.state === 'paused' && (
                          <Button variant="secondary" size="sm" onClick={() => setPending({ verb: 'resume', receiver: r.receiver })}>
                            Resume now
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {queue!.deliveries.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={muted}>
                {queue!.deliveries.length < queue!.receivers.reduce((n, r) => n + r.pending, 0)
                  ? `The oldest ${queue!.deliveries.length} waiting:`
                  : 'Waiting:'}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', border: '1px solid var(--border-subtle)', borderRadius: 6 }}>
                {queue!.deliveries.map((d, i) => {
                  const id = `${d.messageId}|${d.receiver}`;
                  return (
                    <div key={id} style={{ borderTop: i === 0 ? 'none' : '1px solid var(--border-subtle)', padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, flex: 1, minWidth: 0 }}>
                          {d.type} → {d.receiver}
                        </span>
                        <Button variant="ghost" size="sm" onClick={() => setOpen((o) => (o === id ? null : id))}>
                          {open === id ? 'Hide message' : 'Show message'}
                        </Button>
                        {sendable(d) && (
                          <Button variant="secondary" size="sm" onClick={() => setPending({ verb: 'send-now', delivery: d })}>
                            Send now
                          </Button>
                        )}
                      </div>
                      <div style={{ fontSize: 12, color: d.wait === 'paused' || d.wait === 'expired' ? 'var(--status-warning-fg)' : 'var(--text-tertiary)' }}>
                        {waitLabel(d)}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                        {d.kind === 'event' ? 'Event' : 'Platform request'} · {d.attempts === 0 ? 'not tried yet' : d.attempts === 1 ? '1 attempt' : `${d.attempts} attempts`}
                        {d.lastStatus !== null ? ` · last answer ${d.lastStatus}` : ''} · waiting since {relativeTime(d.receivedAt)}
                        {d.repeatSafe ? '' : ' · its sender says a second delivery is not harmless'}
                      </div>
                      {d.lastError && <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{d.lastError}</div>}
                      {open === id && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                            Message <span style={{ fontFamily: 'var(--font-mono)' }} title={d.messageId}>{shortId(d.messageId)}</span> · committed {relativeTime(d.committedAt)}
                            {d.traceId ? <> · trace <span style={{ fontFamily: 'var(--font-mono)' }} title={d.traceId}>{d.traceId.slice(0, 12)}…</span></> : null}
                            {d.key ? <> · ordering key <span style={{ fontFamily: 'var(--font-mono)' }}>{d.key}</span></> : null}
                            {d.ttlEndsAt ? <> · worth delivering {untilTime(d.ttlEndsAt)}</> : null}
                          </div>
                          {d.body !== undefined && (
                            <pre style={{ margin: 0, padding: 10, background: 'var(--surface-sunken, var(--bg-subtle))', borderRadius: 6, fontSize: 12, fontFamily: 'var(--font-mono)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 320, overflow: 'auto' }}>
                              {readable(d.body)}
                            </pre>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
      {note && <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6 }}>{note}</div>}
      <Dialog
        open={pending !== null}
        title={pending ? (pending.verb === 'resume' ? `Resume ‘${pending.receiver}’ now?` : `Send ${pending.delivery.type} now?`) : ''}
        confirmLabel={busy ? 'Working…' : pending?.verb === 'resume' ? 'Resume now' : 'Send now'}
        confirmDisabled={busy}
        onCancel={() => setPending(null)}
        onConfirm={act}
      >
        <div style={{ fontSize: 12.5, lineHeight: 1.6, color: 'var(--text-secondary)' }}>
          {pending?.verb === 'resume'
            ? `The pause ends now and one message is sent to ‘${pending.receiver}’ to test it. If that fails, it is paused again, for twice as long. Do this once whatever refused it is fixed.`
            : pending
              ? `The message is sent to ‘${pending.delivery.receiver}’ now instead of ${pending.delivery.wait === 'retry' ? 'at its next retry; its attempts so far still count' : 'at its first try'}. A message ahead of it with the same ordering key still goes first.`
              : ''}{' '}
          This is recorded in Audit under your name.
        </div>
      </Dialog>
    </div>
  );
}

/** The dev preview's answer to a move: the queue as the broker would read it a moment later. */
function movedInMock(queue: BrokerQueueRead, move: Move): BrokerQueueRead {
  if (move.verb === 'resume') {
    return {
      ...queue,
      totals: { ...queue.totals, pausedReceivers: Math.max(0, queue.totals.pausedReceivers - 1) },
      receivers: queue.receivers.map((r) => (r.receiver === move.receiver ? { ...r, state: 'open', blockedUntil: null } : r)),
      deliveries: queue.deliveries.map((d) => (d.receiver === move.receiver && d.wait === 'paused' ? { ...d, wait: 'due', nextAt: null } : d)),
    };
  }
  const { messageId, receiver } = move.delivery;
  return {
    ...queue,
    deliveries: queue.deliveries.map((d) => (d.messageId === messageId && d.receiver === receiver ? { ...d, wait: 'due', nextAt: null } : d)),
  };
}
