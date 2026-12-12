import { useEffect, useState } from 'react';
import { teamApi, type AppFailuresView } from '../lib/api';
import { exactTime, type ObsQuery } from '../lib/observability-query';
import { card } from '../components/ui';
import { isPlainClick, obsPath, teamPath } from '../lib/router';

/**
 * #4374: mail held back by the platform's spent daily quota. It is not a failure yet: it goes out
 * when the quota comes back, and fails only if it is still waiting 48 hours after the app asked.
 */
export function quotaWaitingLine(n: number): string {
  return `Waiting for tomorrow's quota: ${n} ${n === 1 ? 'mail' : 'mails'}. The platform's daily mail quota is spent; ` +
    'they go out when it comes back, and fail only if they are still waiting 48 hours after this app asked.';
}

/** Show retained failure records and link to their log intervals without stale log filters. */
export function AppFailures({ teamId, scopeId, window, nonce, onNav }: {
  teamId: string;
  scopeId: string;
  window: { since: string; until: string };
  nonce: number;
  onNav: (q: ObsQuery) => void;
}) {
  const [read, setRead] = useState<AppFailuresView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setRead(null);
    setError(null);
    teamApi(teamId).getAppFailures({ scopeId, ...window }).then((r) => live && setRead(r))
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => { live = false; };
  }, [teamId, scopeId, window.since, window.until, nonce]);
  const missing = read?.unavailableSources ?? [];
  const incomplete = read?.incompleteSources ?? [];
  return <div style={{ ...card, padding: 16, display: 'grid', gap: 16 }}>
    <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 13 }}>
      {exactTime(window.since)} – {exactTime(window.until)}.
      {' '}The Failing badge counts errors recorded in the last 24 hours, even when later runs succeed.
    </p>
    {error && <p role="alert">Could not read failures: {error}</p>}
    {!read && !error && <p>Reading failures…</p>}
    {missing.length > 0 && <p role="alert">Could not read {missing.join(', ')}. The failure list is incomplete.</p>}
    {incomplete.length > 0 && <p role="status">Only the newest records are shown for {incomplete.join(', ')}.</p>}
    {(read?.quotaWaiting ?? 0) > 0 && <p role="status">{quotaWaitingLine(read!.quotaWaiting!)}</p>}
    {read?.entries.length === 0 && missing.length === 0 && incomplete.length === 0 && <p>No failures recorded in this interval.</p>}
    {read?.entries.map((f) => {
      const at = Date.parse(f.at);
      const logs: ObsQuery = {
        app: scopeId, view: 'logs', tpl: undefined, level: undefined,
        search: undefined, invocationId: undefined,
        from: new Date(at - 300_000).toISOString(),
        to: new Date(Math.min(Date.now(), at + 300_000)).toISOString(),
      };
      return <article key={`${f.kind}:${f.id}`} style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 12 }}>
        <h2 style={{ fontSize: 15, margin: '0 0 8px', overflowWrap: 'anywhere' }}>{f.operation}</h2>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          {f.kind === 'sweep' ? 'Failed background run' : 'Operation failure'}
          {f.stage ? ` · ${f.stage}` : ''} · {exactTime(f.at)}
        </div>
        {f.code && <p style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{f.code}</p>}
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 13, color: 'var(--status-danger-fg)' }}>{f.message ?? 'No error message was recorded.'}</pre>
        <a href={teamPath(obsPath(logs))} onClick={(e) => {
          if (isPlainClick(e)) { e.preventDefault(); onNav(logs); }
        }}>Logs around this failure</a>
      </article>;
    })}
  </div>;
}
