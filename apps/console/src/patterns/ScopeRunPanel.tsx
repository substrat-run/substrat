import { useEffect, useState } from 'react';
import type { Tenant, TenantId } from '@substrat-run/contracts';
import { Badge, Button, Card } from '../components';
import { scopeHandle, type BadgeTone } from '../lib/fleet';
import type { RunItem, RunState } from '../lib/scope-run';
import type { ScopeRuns } from '../lib/use-scope-run';

const TONE: Record<RunState, BadgeTone> = { waiting: 'neutral', running: 'info', done: 'success', failed: 'danger', skipped: 'neutral' };
const WORD: Record<RunState, string> = { waiting: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed', skipped: 'Not started' };

/** `4 min 10 s`, for a row under way: the proof that a backup of many minutes has not stopped. */
function elapsed(since: number, now: number): string {
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/**
 * A run over scopes, docked so it is on screen in every view: each scope's result stays until the
 * operator closes the panel.
 */
export function ScopeRunPanel({ runs, tenants }: { runs: ScopeRuns; tenants: Map<TenantId, Tenant> }) {
  const { run } = runs;
  const running = run?.running ?? false;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  if (!run) return null;

  // In the order they run, and once it has ended what failed comes first: a long list must not bury it.
  const listed = running ? run.items : [...run.items].sort((a, b) => Number(b.state === 'failed') - Number(a.state === 'failed'));
  const count = (state: RunState) => run.items.filter((i) => i.state === state).length;
  const ended = run.items.length - count('waiting') - count('running');
  const tally = [
    `${count('done')} of ${run.items.length} done`,
    count('failed') > 0 ? `${count('failed')} failed` : null,
    count('skipped') > 0 ? `${count('skipped')} not started` : null,
  ].filter(Boolean);

  const row = (item: RunItem) => (
    <li key={item.scope.id} style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '8px 0', borderTop: '1px solid var(--border-subtle)' }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>
          {scopeHandle(item.scope, tenants)}
        </span>
        <Badge status={TONE[item.state]} pulse={item.state === 'running'}>
          {WORD[item.state]}
        </Badge>
      </span>
      {item.detail && (
        <span style={{ fontSize: 12.5, lineHeight: '18px', color: item.state === 'failed' ? 'var(--status-danger-fg)' : 'var(--text-secondary)', overflowWrap: 'anywhere' }}>
          {item.detail}
          {item.state === 'running' && item.startedAt !== undefined && ` ${elapsed(item.startedAt, now)}.`}
        </span>
      )}
    </li>
  );

  return (
    <section aria-label="Scope actions" style={{ position: 'fixed', right: 24, bottom: 24, zIndex: 40, width: 420, maxWidth: 'calc(100vw - 48px)' }}>
      <Card
        title={running ? `${run.verb.doing} ${Math.min(ended + 1, run.items.length)} of ${run.items.length}` : `${run.verb.done}: ${tally.join(', ')}`}
        style={{ boxShadow: 'var(--shadow-popover)' }}
        actions={
          running ? (
            run.items.length > 1 && (
              <Button variant="secondary" size="sm" onClick={runs.stop} disabled={run.stopping}>
                {run.stopping ? 'Stopping…' : 'Stop after this one'}
              </Button>
            )
          ) : (
            <Button variant="secondary" size="sm" onClick={runs.close}>
              Close
            </Button>
          )
        }
      >
        <div role="status" aria-live="polite" style={{ fontSize: 12.5, lineHeight: '18px', color: 'var(--text-tertiary)', marginBottom: 8 }}>
          {running
            ? 'One at a time. You can use the rest of the console, but keep this tab open: closing it stops the ones that are waiting and may cut off the one under way.'
            : count('failed') > 0
              ? 'Nothing is tried again by itself. The failed ones are unchanged unless their line says otherwise.'
              : 'Finished.'}
        </div>
        <ol style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: '42vh', overflowY: 'auto' }}>{listed.map(row)}</ol>
      </Card>
    </section>
  );
}
