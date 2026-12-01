import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { IconButton } from '@substrat-run/ui/wa';
import { api, isApiError, type TraceView } from '../lib/api';
import { shortId } from '../lib/format';
import { openRequestInUrl } from '../lib/request-url';
import { msLabel } from '../lib/request-detail';
import { DEV_MOCK } from '../lib/mock';
import { mockTrace } from '../lib/mock-trace';
import { hopLabel, offsetLabel, sourceLine, traceLayout, type TraceRow } from '../lib/trace';
import { useEscapeLayer } from '../lib/escape-stack';

/**
 * #3628: one trace, followed through every hop it has — opened from a request ("Follow its
 * trace"), over whichever Logs page is showing. The router's request, each app's operation, a call
 * from one app into another, the calls each made, the events they emitted and the broker's
 * deliveries, in order, with the app, outcome and duration of each. No payload is on it.
 *
 * Nothing missing is drawn as nothing: each store the trace is read from says whether it was read,
 * and a hop owed but not arrived (an event the lake has not received, a message the broker has not
 * finished) is listed with how many arrived.
 */

const mono: CSSProperties = { fontFamily: 'var(--font-mono)' };
const caps: CSSProperties = { fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-tertiary)' };

type State = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; view: TraceView };

const errorText = (e: unknown) => (isApiError(e) ? `${e.status}: ${e.message}` : e instanceof Error ? e.message : String(e));

export function TraceSlideOver({
  teamId,
  traceId,
  atMs,
  onClose,
  teamApps = [],
}: {
  teamId: string;
  traceId: string;
  /** The request's time, which the trace is read around. */
  atMs: number;
  onClose: () => void;
  /** The team's app scopes: a hop in one of them opens as a request. */
  teamApps?: readonly string[];
}) {
  const [s, setS] = useState<State>({ state: 'loading' });
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    setS({ state: 'loading' });
    if (DEV_MOCK) {
      setS({ state: 'ready', view: mockTrace(traceId, atMs) });
      return;
    }
    api
      .trace(teamId, traceId, atMs)
      .then((view) => live && setS({ state: 'ready', view }))
      .catch((e) => live && setS({ state: 'error', message: errorText(e) }));
    return () => {
      live = false;
    };
  }, [teamId, traceId, atMs]);
  useEffect(() => {
    panel.current?.focus();
  }, []);
  useEscapeLayer(onClose);

  const view = s.state === 'ready' ? s.view : null;
  const layout = view ? traceLayout(view) : null;

  return (
    <>
      <div aria-hidden onClick={onClose} style={{ position: 'fixed', inset: '56px 0 0 0', background: 'color-mix(in srgb, var(--gray-950) 25%, transparent)', zIndex: 42 }} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={`Trace ${traceId}`}
        tabIndex={-1}
        style={{
          position: 'fixed',
          top: 56,
          right: 0,
          bottom: 0,
          width: 'min(880px, 100vw)',
          background: 'var(--surface-card)',
          borderLeft: '1px solid var(--border-default)',
          boxShadow: 'var(--shadow-popover)',
          zIndex: 43,
          overflowY: 'auto',
          outline: 'none',
        }}
      >
        <div style={{ position: 'sticky', top: 0, zIndex: 1, display: 'flex', alignItems: 'center', gap: 8, padding: '10px 20px', background: 'var(--surface-card)', borderBottom: '1px solid var(--border-default)' }}>
          <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)', flex: 1, minWidth: 0 }}>
            Trace · <span style={mono} title={traceId}>{traceId.slice(0, 16)}…</span> · {new Date(atMs).toISOString().replace('T', ' ').slice(0, 19)}
          </span>
          <IconButton label="Close" size="sm" onClick={onClose}>
            ✕
          </IconButton>
        </div>

        <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 20 }}>
          {s.state === 'loading' && <Quiet>Following the trace…</Quiet>}
          {s.state === 'error' && <Quiet tone="danger">The trace could not be read ({s.message}).</Quiet>}
          {view && layout && (
            <>
              <div>
                <div style={{ fontSize: 17, fontWeight: 600 }}>
                  {view.hops.length} hop{view.hops.length === 1 ? '' : 's'}
                  {layout.apps.length > 0 ? ` across ${layout.apps.length} app${layout.apps.length === 1 ? '' : 's'}` : ''}
                  {layout.spanMs > 1 ? <span style={{ ...mono, fontSize: 13, color: 'var(--text-secondary)', fontWeight: 400 }}> · {msLabel(layout.spanMs)}</span> : null}
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 6 }}>
                  {layout.apps.join(' → ') || 'No app recorded a hop under this trace in the window read.'}
                </div>
              </div>

              <Sources view={view} />

              {view.awaiting.length > 0 && (
                <Section title="Not received yet">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {view.awaiting.map((a, i) => (
                      <div key={i} style={{ padding: '8px 12px', borderRadius: 8, border: '1px dashed var(--border-default)', fontSize: 12.5 }}>
                        <span style={{ fontWeight: 600 }}>{a.kind === 'event' ? 'Events' : a.kind === 'delivery' ? 'Broker delivery' : 'The app’s line'}</span>
                        {a.app ? <span style={{ color: 'var(--text-tertiary)' }}> · {a.app}</span> : null}
                        {a.expected !== null ? <span style={{ ...mono, color: 'var(--text-secondary)' }}> · {a.received} of {a.expected}</span> : null}
                        <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>{a.reason}</div>
                      </div>
                    ))}
                  </div>
                </Section>
              )}

              <Section title="Hops" hint="in order, timed from the first">
                {layout.rows.length === 0 ? (
                  <Quiet>No hop of this trace was found between {view.since.slice(11, 19)} and {view.until.slice(11, 19)} UTC.</Quiet>
                ) : (
                  <div role="list" style={{ border: '1px solid var(--border-subtle)', borderRadius: 8, overflow: 'hidden' }}>
                    {layout.rows.map((row, i) => (
                      <HopRow key={i} row={row} teamApps={teamApps} />
                    ))}
                  </div>
                )}
                {view.incomplete && <Quiet>More was recorded under this trace than one read takes; the list is its first part.</Quiet>}
              </Section>
            </>
          )}
        </div>
      </div>
    </>
  );
}

function Sources({ view }: { view: TraceView }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      {(['logs', 'lake', 'broker'] as const).map((key) => {
        const line = sourceLine(key, view.sources[key]);
        const color = line.tone === 'ok' ? 'var(--status-success-fg)' : line.tone === 'danger' ? 'var(--status-danger-fg)' : 'var(--text-tertiary)';
        return (
          <span key={key} title={view.sources[key].detail ?? undefined} style={{ fontSize: 12, padding: '3px 10px', borderRadius: 999, border: '1px solid var(--border-subtle)', background: 'var(--surface-inset)' }}>
            <span style={{ fontWeight: 600 }}>{line.name}</span> <span style={{ color }}>{line.tone === 'ok' ? '✓ ' : ''}{line.text}</span>
          </span>
        );
      })}
    </div>
  );
}

const TONE: Record<string, string> = { ok: 'success', warn: 'warning', error: 'danger' };

function HopRow({ row, teamApps }: { row: TraceRow; teamApps: readonly string[] }) {
  const { hop } = row;
  const tone = TONE[hop.result] ?? 'warning';
  // A call's own hop opens as its request, in the app it ran in, when that app is the team's.
  const opens = (hop.kind === 'operation' || hop.kind === 'peer' || hop.kind === 'consumer') && hop.invocationId && hop.scopeId && teamApps.includes(hop.scopeId);
  const name = hop.name ?? hopLabel(hop.kind);
  return (
    <div role="listitem" style={{ display: 'grid', gridTemplateColumns: '64px minmax(0, 1.25fr) minmax(0, 1fr) 132px', gap: 10, alignItems: 'center', padding: '7px 12px', borderTop: '1px solid var(--border-subtle)', fontSize: 12.5 }}>
      <span style={{ ...mono, color: 'var(--text-tertiary)', fontSize: 11.5 }}>{offsetLabel(row.offsetMs)}</span>
      <div style={{ minWidth: 0, paddingLeft: row.depth * 12 }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'baseline', minWidth: 0 }}>
          <span style={{ ...caps, fontSize: 10, whiteSpace: 'nowrap' }}>{hopLabel(hop.kind)}</span>
          {hop.app && <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>{hop.app}</span>}
        </div>
        <div style={{ ...mono, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={name}>
          {opens ? (
            <a
              href="#"
              onClick={(e) => {
                e.preventDefault();
                openRequestInUrl(hop.invocationId!, Date.parse(hop.at) + (hop.durationMs ?? 0), hop.scopeId!);
              }}
              style={{ color: 'var(--text-link)' }}
            >
              {name}
            </a>
          ) : (
            name
          )}
          {hop.invocationId && (hop.kind === 'operation' || hop.kind === 'peer') ? <span style={{ color: 'var(--text-tertiary)' }}> · {shortId(hop.invocationId)}</span> : null}
        </div>
        {row.causedBy && <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>because of {row.causedBy}</div>}
      </div>
      <div style={{ position: 'relative', height: 10, background: 'var(--surface-inset)', borderRadius: 3 }} aria-hidden>
        <div style={{ position: 'absolute', top: 0, bottom: 0, left: `${row.leftPct}%`, width: `${row.widthPct}%`, minWidth: 3, borderRadius: 3, background: `var(--status-${tone}-fg)`, opacity: hop.kind === 'event' || hop.kind === 'handoff' ? 0.55 : 0.85 }} />
      </div>
      <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
        <span style={{ ...mono, display: 'inline-block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', verticalAlign: 'bottom', fontSize: 11.5, padding: '1px 6px', borderRadius: 999, background: `var(--status-${tone}-bg)`, color: `var(--status-${tone}-fg)` }} title={hop.outcome ?? undefined}>
          {hop.outcome ?? hop.result}
        </span>
        {hop.durationMs !== null && <div style={{ ...mono, fontSize: 11, color: 'var(--text-tertiary)' }}>{msLabel(hop.durationMs)}</div>}
      </div>
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
        <span style={caps}>{title}</span>
        {hint && <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{hint}</span>}
      </div>
      {children}
    </section>
  );
}

function Quiet({ children, tone }: { children: ReactNode; tone?: 'danger' }) {
  return <div style={{ fontSize: 12.5, color: tone === 'danger' ? 'var(--status-danger-fg)' : 'var(--text-tertiary)' }}>{children}</div>;
}
