import { useEffect, useState } from 'react';
import { Button, Dialog } from '@substrat-run/ui/wa';
import { teamApi, type AppRow } from '../lib/api';
import { card, Eyebrow } from '../components/ui';
import { relativeTime, shortId, untilTime } from '../lib/format';
import { DEV_MOCK } from '../lib/mock';
import { MOCK_BROKER_DEAD_LETTERS, type BrokerDeadLetterRow } from '../lib/mock-dead-letters';

type State =
  | { kind: 'loading' }
  | { kind: 'refused' }
  | { kind: 'failed'; message: string }
  | { kind: 'ready'; available: boolean; entries: BrokerDeadLetterRow[] };

/** An event row whose payload a subject's erasure took out (#3484): its content is gone for good. */
function erasedEvent(entry: BrokerDeadLetterRow): boolean {
  if (entry.kind !== 'event' || entry.body === undefined) return false;
  try {
    const row = JSON.parse(entry.body) as { payload?: unknown; subject_id?: unknown };
    return row.payload === null && typeof row.subject_id === 'string';
  } catch {
    return false;
  }
}

/** When the broker drops it: "kept until Dec 12", "expires in 2h", "expired 1h ago". */
function keptLabel(expiresAt: string): string {
  const until = untilTime(expiresAt);
  return until.startsWith('until') ? `kept ${until}` : until.startsWith('expired') ? until : `expires ${until}`;
}

/** The body as a person reads it: the row's JSON, with an event's payload (itself JSON text) opened up. */
export function readable(body: string): string {
  try {
    const row = JSON.parse(body) as Record<string, unknown>;
    if (typeof row.payload === 'string') {
      try {
        row.payload = JSON.parse(row.payload);
      } catch {
        // Not JSON: shown as the text it is.
      }
    }
    return JSON.stringify(row, null, 2);
  } catch {
    return body;
  }
}

/**
 * Data › Dead letter (K-74, #3474): the messages this app's delivery broker gave up on, with their
 * content, so the team's owner or admin can see what did not arrive and why, then resend it once the
 * receiver is fixed, or discard it. Each is kept 14 days. Resend and discard are recorded in Audit
 * under the signed-in member's name. The platform's operators see the same entries in the console
 * without the content; an erased person's content is not shown to anyone.
 *
 * Owner and admin only: the dashboard scope refuses anyone else before the platform is asked, and
 * `canManage` only decides what to draw.
 */
export function AppDeadLetters({
  teamId,
  app,
  canManage,
  scopeId,
  environment,
}: {
  teamId: string;
  app: AppRow;
  canManage: boolean;
  /**
   * D-83 (#3648): a named environment's scope, whose read reaches that environment's own broker.
   * Absent is production's install, as every page before environments.
   */
  scopeId?: string;
  /** The named environment's name, for the copy; absent for production. */
  environment?: string;
}) {
  const scope = scopeId ?? app.app_scope_id;
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [open, setOpen] = useState<string | null>(null);
  const [pending, setPending] = useState<{ entry: BrokerDeadLetterRow; verb: 'resend' | 'discard' } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = async (): Promise<State> => {
    if (DEV_MOCK) return { kind: 'ready', available: true, entries: MOCK_BROKER_DEAD_LETTERS };
    try {
      const page = await teamApi(teamId).listAppBrokerDeadLetters({ scopeId: scope });
      return { kind: 'ready', available: page.available, entries: page.entries };
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 403) return { kind: 'refused' };
      return { kind: 'failed', message: e instanceof Error ? e.message : String(e) };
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

  const act = async () => {
    if (!pending || busy) return;
    const { entry, verb } = pending;
    setBusy(true);
    try {
      let moved: number;
      if (DEV_MOCK) {
        moved = 1;
        setState((s) => (s.kind === 'ready' ? { ...s, entries: s.entries.filter((e) => e.messageId !== entry.messageId) } : s));
      } else {
        const input = { scopeId: scope, messageId: entry.messageId, receiver: entry.receiver };
        ({ moved } = verb === 'resend'
          ? await teamApi(teamId).resendAppBrokerDeadLetter(input)
          : await teamApi(teamId).discardAppBrokerDeadLetter(input));
        setState(await load());
      }
      setNote(
        moved === 0
          ? 'Nothing moved: it was no longer in dead letter (resent, discarded or expired since this page was read).'
          : verb === 'resend'
            ? `Resent ${entry.type} to ${entry.receiver}. It is delivered again within a few seconds. Recorded in Audit under your name.`
            : `Discarded ${entry.type} for ${entry.receiver}. Recorded in Audit under your name.`,
      );
      setPending(null);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const entries = state.kind === 'ready' ? state.entries : [];
  return (
    <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Eyebrow>{environment && state.kind === 'ready' && state.available ? `Dead letter · ${entries.length} shown` : 'Dead letter'}</Eyebrow>
        <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          Messages from {app.name}{environment ? <> in <span style={{ fontFamily: 'var(--font-mono)' }}>{environment}</span>, from its own broker,</> : null} that could not be delivered after every retry. Each is kept 14 days, to resend once the receiver is fixed or to discard.
        </span>
      </div>
      {!canManage || state.kind === 'refused' ? (
        <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Undelivered messages show their content, so they need an owner or admin of the team.</div>
      ) : state.kind === 'loading' ? (
        <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Loading…</div>
      ) : state.kind === 'failed' ? (
        <div style={{ fontSize: 12.5, color: 'var(--status-warning-fg)' }}>
          The dead letter could not be read, so this is not a statement that every message arrived. {state.message}
        </div>
      ) : !state.available ? (
        <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          {app.name} does not deliver through the platform’s broker yet, so nothing of it can be in dead letter here. Deliveries that gave up are under Observability › Flow.
        </div>
      ) : entries.length === 0 ? (
        <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Every message {app.name} sent was delivered, or is still being retried.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', border: '1px solid var(--border-subtle)', borderRadius: 6 }}>
          {entries.map((e, i) => {
            const id = `${e.messageId}|${e.receiver}`;
            const erased = erasedEvent(e);
            return (
              <div key={id} style={{ borderTop: i === 0 ? 'none' : '1px solid var(--border-subtle)', padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, flex: 1, minWidth: 0 }}>
                    {e.type} → {e.receiver}
                  </span>
                  <Button variant="ghost" size="sm" onClick={() => setOpen((o) => (o === id ? null : id))}>
                    {open === id ? 'Hide message' : 'Show message'}
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => setPending({ entry: e, verb: 'resend' })}>Resend</Button>
                  <Button variant="ghost" size="sm" onClick={() => setPending({ entry: e, verb: 'discard' })}>Discard</Button>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                  {e.kind === 'event' ? 'Event' : 'Platform request'} · {e.attempts === 1 ? '1 attempt' : `${e.attempts} attempts`}
                  {e.lastStatus !== null ? ` · last answer ${e.lastStatus}` : ''}
                  {e.resends > 0 ? ` · resent ${e.resends}×` : ''} · gave up {relativeTime(e.deadAt)} · {keptLabel(e.expiresAt)}
                </div>
                {e.lastError && (
                  <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>
                    {e.lastError}
                  </div>
                )}
                {open === id && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                      Message <span style={{ fontFamily: 'var(--font-mono)' }} title={e.messageId}>{shortId(e.messageId)}</span> · committed {relativeTime(e.committedAt)}
                      {e.traceId ? <> · trace <span style={{ fontFamily: 'var(--font-mono)' }} title={e.traceId}>{e.traceId.slice(0, 12)}…</span></> : null}
                      {e.key ? <> · ordering key <span style={{ fontFamily: 'var(--font-mono)' }}>{e.key}</span> (later messages with this key wait behind it)</> : null}
                    </div>
                    {erased && (
                      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                        The content was erased with the person’s data. A resend delivers the message without it.
                      </div>
                    )}
                    {e.body !== undefined && (
                      <pre style={{ margin: 0, padding: 10, background: 'var(--surface-sunken, var(--bg-subtle))', borderRadius: 6, fontSize: 12, fontFamily: 'var(--font-mono)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 320, overflow: 'auto' }}>
                        {readable(e.body)}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {note && <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6 }}>{note}</div>}
      <Dialog
        open={pending !== null}
        title={pending ? `${pending.verb === 'resend' ? 'Resend' : 'Discard'} ${pending.entry.type}?` : ''}
        danger={pending?.verb === 'discard'}
        confirmLabel={busy ? 'Working…' : pending?.verb === 'resend' ? 'Resend' : 'Discard'}
        confirmDisabled={busy}
        onCancel={() => setPending(null)}
        onConfirm={act}
      >
        <div style={{ fontSize: 12.5, lineHeight: 1.6, color: 'var(--text-secondary)' }}>
          {pending?.verb === 'resend'
            ? `The receiver ‘${pending.entry.receiver}’ gets the message again, with its retries afresh. Do this once whatever refused it is fixed.`
            : `The message is not delivered to the receiver ‘${pending?.entry.receiver}’. Later messages with its ordering key move on.`}{' '}
          This is recorded in Audit under your name.
        </div>
      </Dialog>
    </div>
  );
}
