import { useState } from 'react';
import { Button, Input } from '@substrat-run/ui/wa';
import { Page } from '../components/layout';
import { card } from '../components/ui';
import { api } from '../lib/api';
import { readInstant } from '../lib/support-grants';
import { TraceSlideOver } from './TraceSlideOver';

/**
 * D-92 Q3: the developer's side of a support grant. Another team gave one of this team's apps a
 * read of its traces and sent the link this page is opened from; it names that team and the grant.
 * The developer types the trace and when it happened, and the trace opens with only their app's
 * hops in it.
 *
 * Every read is written to the granting team's audit log, and the plane refuses a read once the
 * grant has ended, for a request older than it reaches back, or by a team that no longer publishes
 * the app — the page says what the plane said.
 */
export function SupportTrace({ teamId, grantorTeamId, grantId, traceId: initialTrace = '', at: initialAt = '', canRead }: {
  /** This team: the one that publishes the app the grant was given to. */
  teamId: string;
  /**
   * A hint from the caller's role for what to draw: owners and admins read under a grant, members
   * do not (the owner's decision, 2026-12-17). The plane is the gate.
   */
  canRead: boolean;
  grantorTeamId: string;
  grantId: string;
  traceId?: string;
  at?: string;
}) {
  const [traceId, setTraceId] = useState(initialTrace);
  const [at, setAt] = useState(initialAt);
  const [open, setOpen] = useState<{ traceId: string; atMs: number } | null>(null);
  const [vertical, setVertical] = useState<string | null>(null);
  const atMs = readInstant(at);
  const trace = traceId.trim().toLowerCase();
  const timeError = at.trim() && atMs === null ? 'Not a time: write it as 2026-12-17 09:30 (UTC) or with its zone.' : undefined;

  return (
    <Page maxWidth={720}>
      <div style={{ fontSize: 22, fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--text-primary)' }}>Support trace</div>
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
        Another team gave your app's developer a read of its traces for a while. You see how one request went through your
        app — operations, outcomes and times, never what a record holds — and each read is recorded in that team's audit log.
      </div>
      {!canRead ? (
        <div role="status" style={{ ...card, padding: 20 }}>Ask a team owner or admin to read this trace: only they read under a support grant.</div>
      ) : (
        <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', fontSize: 12.5, rowGap: 6 }}>
            <span style={{ color: 'var(--text-tertiary)' }}>Granting team</span>
            <span style={{ fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' }}>{grantorTeamId}</span>
            <span style={{ color: 'var(--text-tertiary)' }}>Grant</span>
            <span style={{ fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' }}>{grantId}</span>
          </div>
          <Input label="Trace id" mono placeholder="4bf92f3577b34da6a3ce929d0e0e4736" value={traceId} onChange={(e) => setTraceId(e.target.value)} />
          <Input label="When the request was made" hint="UTC unless you add a zone." error={timeError} placeholder="2026-12-17 09:30" value={at} onChange={(e) => setAt(e.target.value)} />
          <div>
            <Button disabled={!trace || atMs === null} onClick={() => atMs !== null && setOpen({ traceId: trace, atMs })}>Read the trace</Button>
          </div>
        </div>
      )}
      {open && (
        <TraceSlideOver
          key={`${open.traceId}@${open.atMs}`}
          teamId={teamId}
          traceId={open.traceId}
          atMs={open.atMs}
          onClose={() => setOpen(null)}
          load={() =>
            api.supportTrace(teamId, grantorTeamId, grantId, open.traceId, open.atMs).then((r) => {
              setVertical(r.grant.vertical);
              return r.trace;
            })
          }
          note={`Read under a support grant: only ${vertical ?? 'your app'}'s hops are shown, and this read is in the granting team's audit log.`}
        />
      )}
    </Page>
  );
}
