import { useEffect, useState } from 'react';
import { Button, Dialog } from '@substrat-run/ui/wa';
import { teamApi } from '../lib/api';
import { ApiError as TeamApiError } from '../lib/api.generated';

/**
 * D-99: which apps may use one of the team's connections, under the connection on the team's Integrations page.
 *
 * The list is the connection holder's to extend: only the person who connected it is offered an add, and the
 * answer says so (`canShare`) without naming who that is. Anyone else who manages integrations sees the list and
 * may take an app off it, as the control plane allows. A removal ends that app's use at once, so it asks first.
 */
type ShareView = Awaited<ReturnType<ReturnType<typeof teamApi>['connectionShares']>>;

const fail = (e: unknown): string => (e instanceof TeamApiError ? e.message : String(e));

export function ConnectionShares({ teamId, connection }: { teamId: string; connection: { id: string; label: string } }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<ShareView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<{ scopeId: string; name: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setView(null);
    setErr(null);
    teamApi(teamId)
      .connectionShares({ connectionId: connection.id })
      .then((v) => live && setView(v))
      .catch((e) => live && setErr(fail(e)));
    return () => {
      live = false;
    };
  }, [open, teamId, connection.id]);

  const change = async (act: () => Promise<ShareView>) => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      setView(await act());
      setRemoving(null);
    } catch (e) {
      setErr(fail(e));
    }
    setBusy(false);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4 }}>
      <div>
        <Button variant="ghost" size="sm" onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide shared apps' : 'Shared apps'}
        </Button>
      </div>
      {open && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
          {err && <div style={{ color: 'var(--status-danger-fg)' }}>{err}</div>}
          {!view && !err && <div style={{ color: 'var(--text-tertiary)' }}>Loading…</div>}
          {view && (
            <>
              {view.shares.length === 0 ? (
                <div>No other app uses this connection.</div>
              ) : (
                view.shares.map((s) => (
                  <div key={s.scopeId} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ color: 'var(--text-primary)' }}>{s.name}</span>
                    <span style={{ color: 'var(--text-tertiary)' }}>shared {s.sharedAt.slice(0, 10)}</span>
                    <Button variant="ghost" size="sm" onClick={() => setRemoving({ scopeId: s.scopeId, name: s.name })}>
                      Remove
                    </Button>
                  </div>
                ))
              )}
              {view.canShare &&
                (view.candidates.length === 0 ? (
                  <div style={{ color: 'var(--text-tertiary)' }}>No other active app of this kind to share it with.</div>
                ) : (
                  view.candidates.map((a) => (
                    <div key={a.scopeId}>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() => change(() => teamApi(teamId).shareConnection({ connectionId: connection.id, scopeId: a.scopeId }))}
                      >
                        {`Share with ${a.name}`}
                      </Button>
                    </div>
                  ))
                ))}
            </>
          )}
        </div>
      )}
      {removing && (
        <Dialog
          open
          title={`Stop sharing with ${removing.name}`}
          confirmLabel={busy ? 'Removing…' : 'Remove'}
          danger
          busy={busy}
          onCancel={() => {
            setRemoving(null);
            setErr(null);
          }}
          onConfirm={() => change(() => teamApi(teamId).unshareConnection({ connectionId: connection.id, scopeId: removing.scopeId }))}
        >
          <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
            {err && <div style={{ color: 'var(--status-danger-fg)', marginBottom: 8 }}>{err}</div>}
            {removing.name} loses {connection.label} at once, and nothing more reaches it through this connection. What it has
            already landed stays.
          </div>
        </Dialog>
      )}
    </div>
  );
}
