import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, Input, Select } from '@substrat-run/ui/wa';
import { showPeerDisclosure } from '../lib/peer-disclosure';
import { changePeerAccess, validPeerReason } from '../lib/peer-switch';
import { teamApi, type AppPeersView, type DeclaredCallRow, type PeerCallerRow } from '../lib/api';
import { Pill, card, type PillKind } from '../components/ui';
import { relativeTime } from '../lib/format';

/**
 * What one app reaches into the tenant's other apps, and what reaches it (#1706) — the
 * install disclosure, on the app's own page.
 *
 * Two lists, because a tenant's one question has two halves and only the second is a lever:
 * what this app DECLARES it calls (its manifest's `substrat.calls`, which is a claim), and
 * who may call INTO this app (the switch in this scope, which is a fact and is pullable).
 *
 * Hidden entirely when the app declares no calls and nothing may call in — the common case
 * by far, and a panel on every app saying "nothing" would outnumber the feature. It is NOT
 * hidden when only one half is empty: "nothing calls in here" is worth saying on an app
 * that calls out, and vice versa.
 */

const CALL_STATE: Record<DeclaredCallRow['state'], { kind: PillKind; label: string }> = {
  ambiguous: { kind: 'warning', label: 'Multiple instances' },
  'bound-unavailable': { kind: 'warning', label: 'Bound instance unavailable' },
  'not-declared': { kind: 'neutral', label: 'No longer declared' },
  allowed: { kind: 'success', label: 'Grants active' },
  // Not a fault, and deliberately neutral rather than warning: declaring a call on an app
  // the tenant does not run is the ordinary state of a freshly installed vertical.
  'not-installed': { kind: 'neutral', label: 'Not installed here' },
  'switched-off': { kind: 'danger', label: 'Switched off' },
  'no-grant': { kind: 'warning', label: 'Refused at the door' },
  unreadable: { kind: 'warning', label: 'Could not read' },
};

const CALLER_STATE: Record<string, { kind: PillKind; label: string }> = {
  on: { kind: 'success', label: 'Grants active' },
  off: { kind: 'danger', label: 'Switched off' },
  ungranted: { kind: 'neutral', label: 'Holds nothing here' },
};
const callerStateOf = (calls: string): { kind: PillKind; label: string } =>
  CALLER_STATE[calls] ?? { kind: 'warning', label: calls };

function callLine(row: DeclaredCallRow): string {
  switch (row.state) {
    case 'not-installed':
      return `You do not run ${row.vertical}. Nothing is wrong — this app simply has nowhere to call.`;
    case 'ambiguous':
      return `You run ${row.count} active instances of ${row.vertical}. Calls are refused until you choose one.`;
    case 'bound-unavailable':
      return `The chosen instance of ${row.vertical} is unavailable. Rebind or clear the choice; calls are refused meanwhile.`;
    case 'not-declared':
      return `This version does not declare calls to ${row.vertical}. The saved target choice can be cleared.`;
    case 'allowed':
      return `Grants are active at ${row.vertical}. Its manifest separately decides which operations this app may invoke.`;
    case 'switched-off':
      return row.switchedOff
        ? `Cut off at ${row.vertical} by ${row.switchedOff.actor} ${relativeTime(row.switchedOff.at)} — “${row.switchedOff.reason}”`
        : `Cut off at ${row.vertical}. Let it back in from that app's page.`;
    case 'no-grant':
      return `${row.vertical} grants this app nothing, so its calls are refused. Either its version does not declare this app as a peer, or its install predates the version that does: the platform reconciles that on its regular pass after a promote, and \`substrat scope provision\` on its scope does it now.`;
    case 'unreadable':
      return `Could not read where this stands at ${row.vertical}: ${row.message}`;
  }
}

export function AppPeers({ teamId, scopeId }: { teamId: string; scopeId: string }) {
  const [view, setView] = useState<AppPeersView | null>(null);
  const [failed, setFailed] = useState(false);
  const [dialog, setDialog] = useState<{ vertical: string; to: 'on' | 'off' } | null>(null);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  // #2089: a switch that went through but whose admin-log row could not be written. A success.
  const [auditWarning, setAuditWarning] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState<Record<string, string>>({});
  const switching = useRef(false);

  async function saveBinding(vertical: string, targetScopeId: string | null) {
    if (switching.current) return;
    switching.current = true;
    setBusy(true);
    setNotice(null);
    try {
      let outcome: { auditWarning?: string };
      try {
        outcome = await teamApi(teamId).setAppPeerBinding({ scopeId, vertical, targetScopeId });
      } catch (writeError) {
        // A failed transport may have applied the write. Read before anyone retries it.
        try {
          setView(await teamApi(teamId).appPeers({ scopeId }));
          setNotice(`Could not confirm the target choice (${String(writeError)}). Check the choice shown below before trying again.`);
        } catch (readError) {
          setView(null);
          setFailed(true);
          setNotice(`Could not confirm the target choice (${String(writeError)}), and its current state could not be read (${String(readError)}). Reload before trying again.`);
        }
        return;
      }
      try {
        setView(await teamApi(teamId).appPeers({ scopeId }));
        setSelection((prior) => ({ ...prior, [vertical]: targetScopeId ?? '' }));
        setNotice(outcome.auditWarning ?? 'Target choice updated.');
      } catch (readError) {
        setView(null);
        setFailed(true);
        setNotice(`Target choice changed, but its status could not be refreshed (${String(readError)}). Reload before trying again.`);
      }
    } finally {
      switching.current = false;
      setBusy(false);
    }
  }

  async function confirmSwitch() {
    if (!dialog || switching.current || !validPeerReason(reason)) return;
    switching.current = true;
    setBusy(true);
    setNotice(null);
    setAuditWarning(null);
    try {
      const outcome = await changePeerAccess(
        () => teamApi(teamId).switchAppPeer({ scopeId, vertical: dialog.vertical, to: dialog.to, reason: reason.trim() }),
        async () => {
          const fresh = await teamApi(teamId).appPeers({ scopeId });
          if (fresh.callersError !== null) throw new Error(fresh.callersError);
          return fresh;
        },
      );
      if (outcome.kind === 'write-failed') {
        setNotice(`Could not confirm the change: ${String(outcome.error)}`);
        return;
      }
      setDialog(null);
      setReason('');
      if (outcome.kind === 'unknown') {
        // #2010: the write failed without proving nothing moved, so the change may or may not
        // have taken effect. Show the position read just now rather than offer a retry.
        if (outcome.view === null) {
          setView(null);
          setFailed(true);
          setNotice(
            `Not confirmed — the change may or may not have taken effect (${String(outcome.error)}), and access could not be re-read: ${String(outcome.readError)}. Reload to read it before trying again.`,
          );
          return;
        }
        setView(outcome.view);
        setNotice(
          `Not confirmed — the change may or may not have taken effect (${String(outcome.error)}). The list below was read just now; check it before trying again.`,
        );
        return;
      }
      if (outcome.auditWarning) setAuditWarning(outcome.auditWarning);
      if (outcome.kind === 'unconfirmed') {
        // The write succeeded. Invalidate the old position instead of offering it again.
        setView(null);
        setFailed(true);
        setNotice(`Access changed, but its status could not be refreshed: ${String(outcome.error)}. Reload to read it again.`);
        return;
      }
      setView(outcome.view);
      setNotice('Access updated.');
    } finally {
      switching.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    setView(null);
    setFailed(false);
    teamApi(teamId)
      .appPeers({ scopeId })
      .then((v) => {
        if (!cancelled) setView(v);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [teamId, scopeId]);

  // #2089: the member changes' wording (AppDetail) — the change stands, nothing to redo.
  const warning = auditWarning && (
    <div role="status" style={{ padding: '10px 16px', marginBottom: 12, fontSize: 12.5, borderRadius: 8, background: 'var(--status-warning-bg)', color: 'var(--status-warning-fg)', lineHeight: 1.6 }}>
      The change was made, but the platform could not record it in its audit log. Its staff will be told. There is nothing to redo.
      <div style={{ marginTop: 4, fontSize: 12, opacity: 0.85 }}>{auditWarning}</div>
    </div>
  );
  if (failed) {
    return (
      <section style={card}>
        {warning}
        <p role="status">{notice ?? 'Could not read app-to-app access. Reload to try again.'}</p>
      </section>
    );
  }
  if (view === null) return null;
  const callers = view.callers ?? [];
  // The whole panel is hidden only when there is genuinely nothing to say in EITHER
  // direction and no read failed. A failed mirror read is something to say.
  if (!showPeerDisclosure(view) && !warning && !notice) return null;

  return (
    <section style={card}>
      {warning}
      {notice && <p role="status">{notice}</p>}
      <h2 style={{ margin: '0 0 4px', fontSize: 15 }}>App-to-app access</h2>
      <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--text-secondary)', lineHeight: '19px' }}>
        Apps of this team can call each other's operations without an API key — the platform
        names the calling app, and each side declares its half. Nothing outside this team can
        use it. Grants shown here do not promise admission to every operation; the target’s manifest decides that separately.
      </p>

      {view.declares === null && (
        <p role="status">This version predates outgoing call declarations. Its targets are not restricted by
          <code> substrat.calls</code>; each target still enforces its own peer grants and operations.
          Redeploy with the apps it depends on in <code>substrat.dependencies</code> to restrict outgoing targets.</p>
      )}
      {view.calls.length > 0 && (
        <>
          <h3 style={{ margin: '0 0 6px', fontSize: 13, color: 'var(--text-secondary)' }}>
            What this app calls
          </h3>
          <ul style={{ listStyle: 'none', margin: '0 0 16px', padding: 0, display: 'grid', gap: 8 }}>
            {view.calls.map((row) => (
              <li key={row.vertical} style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                <Pill kind={CALL_STATE[row.state].kind}>{CALL_STATE[row.state].label}</Pill>
                <code style={{ fontSize: 12.5 }}>{row.vertical}</code>
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: '18px' }}>
                  {callLine(row)}
                </span>
                {(() => {
                  const choice = view.bindingChoices.find((c) => c.vertical === row.vertical);
                  if (!choice) return null;
                  const selected = selection[row.vertical] ?? choice.boundScopeId ?? '';
                  const boundName = choice.candidates.find((c) => c.scopeId === choice.boundScopeId)?.name;
                  return <>
                    {choice.boundScopeId && <span style={{ fontSize: 12.5 }}>
                      Calls {row.vertical} → {choice.invalidated ? 'invalidated choice' : boundName ?? 'unavailable instance'}
                    </span>}
                    <Select ariaLabel={`Target instance for ${row.vertical}`} size="sm" value={selected} disabled={busy} style={{ width: 220 }}
                      onChange={(e) => setSelection((prior) => ({ ...prior, [row.vertical]: e.target.value }))}
                      options={[
                        { value: '', label: 'No explicit choice' },
                        ...(choice.boundScopeId && !choice.candidates.some((c) => c.scopeId === choice.boundScopeId)
                          ? [{ value: choice.boundScopeId, label: 'Unavailable bound instance' }]
                          : []),
                        ...choice.candidates.map((c) => ({ value: c.scopeId, label: c.name })),
                      ]} />
                    <Button size="sm" disabled={busy || (selected !== '' && !choice.candidates.some((c) => c.scopeId === selected)) ||
                      (selected === (choice.boundScopeId ?? '') && !choice.invalidated)}
                      onClick={() => void saveBinding(row.vertical, selected || null)}>{choice.invalidated ? 'Rebind target' : 'Save target'}</Button>
                    {choice.boundScopeId && <Button size="sm" variant="secondary" disabled={busy}
                      onClick={() => void saveBinding(row.vertical, null)}>Clear choice</Button>}
                  </>;
                })()}
              </li>
            ))}
          </ul>
        </>
      )}

      <h3 style={{ margin: '0 0 6px', fontSize: 13, color: 'var(--text-secondary)' }}>
        What may call into this app
      </h3>
      {view.callersError !== null ? (
        <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: '18px' }}>
          <Pill kind="warning">Could not read</Pill> {view.callersError}
        </p>
      ) : callers.length === 0 ? (
        <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
          No other app of this team has a way in here.
        </p>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
          {callers.map((row) => {
            const state = callerStateOf(row.calls);
            return <li key={row.vertical} style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
              <Pill kind={state.kind}>{state.label}</Pill>
              <code style={{ fontSize: 12.5 }}>{row.vertical}</code>
              {(row.calls === 'on' || row.calls === 'off') && (
                <Button size="sm" variant={row.calls === 'on' ? 'danger' : 'secondary'} disabled={busy}
                  onClick={() => {
                    setDialog({ vertical: row.vertical, to: row.calls === 'on' ? 'off' : 'on' });
                    setReason('');
                    setNotice(null);
                  }}>
                  {row.calls === 'on' ? `Cut off ${row.vertical}` : `Let ${row.vertical} back in`}
                </Button>
              )}
              {row.calls === 'off' && row.switchedOff && (
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: '18px' }}>
                  Cut off by {row.switchedOff.actor} {relativeTime(row.switchedOff.at)} — “{row.switchedOff.reason}”
                </span>
              )}
            </li>;
          })}
        </ul>
      )}
      <Dialog open={dialog !== null}
        title={dialog ? `${dialog.to === 'off' ? 'Cut off' : 'Let back in'} ${dialog.vertical}?` : ''}
        description={dialog?.to === 'off'
          ? 'Refuses future calls into this app and removes the peer’s permissions here. Existing writes remain. Only restoring access turns it back on.'
          : 'Restores the access removed by this switch. Permissions removed separately stay removed.'}
        danger={dialog?.to === 'off'} confirmLabel={dialog?.to === 'off' ? 'Cut off' : 'Let back in'}
        busy={busy} confirmDisabled={!validPeerReason(reason)} onConfirm={confirmSwitch}
        onCancel={() => { if (!switching.current) setDialog(null); }}>
        <Input label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        {notice && <p role="alert">{notice}</p>}
      </Dialog>
    </section>
  );
}
