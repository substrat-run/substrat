import { useEffect, useMemo, useState } from 'react';
import { Button, Select, Textarea } from '@substrat-run/ui/wa';
import { CopyButton, card } from '../components/ui';
import { isApiError, teamApi, type AppRow } from '../lib/api';
import { DEV_MOCK } from '../lib/mock';
import { LASTS, REACHES, grantState, grantWindow, supportTracePath, type GrantState } from '../lib/support-grants';

/**
 * D-92 Q3: the team's support grants. An app's developer reads none of the team's traces by
 * default; an owner or admin lets one app's developer read them for a while, for a reason, and the
 * developer opens the link this page hands out. The grant ends on its own, and every read under it
 * is in the team's audit log. Ending it sooner is one click.
 *
 * The trace a developer reads names apps, operations, outcomes and times — never a record's
 * content — and only the granted app's hops are in it.
 */

type Grant = Awaited<ReturnType<ReturnType<typeof teamApi>['listSupportGrants']>>['entries'][number];
type Listed = { teamId: string; grants: Grant[]; error: 'forbidden' | 'unavailable' | null };

const STATE_LABEL: Record<GrantState, string> = { live: 'Open', revoked: 'Ended', expired: 'Expired' };
const STATE_COLOR: Record<GrantState, string> = { live: 'var(--status-success-fg)', revoked: 'var(--text-tertiary)', expired: 'var(--text-tertiary)' };

const when = (iso: string) => iso.replace('T', ' ').slice(0, 16) + ' UTC';
const problem = (e: unknown) => (isApiError(e) ? e.message : e instanceof Error ? e.message : String(e));

export function SupportAccess({ teamId, apps, canManage, now = () => Date.now() }: {
  teamId: string;
  /** The team's installed apps: a grant names the app (its vertical), not one installation. */
  apps: readonly AppRow[];
  /** A hint from the caller's role for what to draw; the plane is the gate. */
  canManage: boolean;
  now?: () => number;
}) {
  const verticals = useMemo(() => {
    const seen = new Map<string, string>();
    for (const a of apps) if (!seen.has(a.vertical_slug)) seen.set(a.vertical_slug, a.name);
    return [...seen].map(([value, name]) => ({ value, label: name === value ? value : `${name} (${value})` }));
  }, [apps]);
  const [listed, setListed] = useState<Listed | null>(null);
  const [reload, setReload] = useState(0);
  const [vertical, setVertical] = useState('');
  const [reach, setReach] = useState('24h');
  const [lasts, setLasts] = useState('24h');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!canManage) return;
    let current = true;
    if (DEV_MOCK) {
      setListed((l) => ({ teamId, grants: l?.teamId === teamId ? l.grants : [], error: null }));
      return;
    }
    void teamApi(teamId).listSupportGrants({}).then(
      ({ entries }) => { if (current) setListed({ teamId, grants: entries, error: null }); },
      (e: unknown) => { if (current) setListed({ teamId, grants: [], error: isApiError(e) && e.status === 403 ? 'forbidden' : 'unavailable' }); },
    );
    return () => { current = false; };
  }, [teamId, canManage, reload]);

  const shown = listed?.teamId === teamId ? listed : null;
  if (!canManage || shown?.error === 'forbidden') {
    return <div role="status" style={{ ...card, padding: 20 }}>Ask a team owner or admin to give an app's developer access to the team's traces.</div>;
  }

  const picked = vertical || verticals[0]?.value || '';
  const give = async () => {
    setBusy(true);
    setError(null);
    try {
      const input = { vertical: picked, reason: reason.trim(), ...grantWindow(now(), reach, lasts) };
      if (DEV_MOCK) {
        const at = new Date(now()).toISOString();
        const grant: Grant = { id: `01MOCKGRANT${Date.now()}`, tenantId: teamId, granteeTenantId: '01MOCKDEVELOPER', grantedBy: 'you', grantedAt: at, revokedAt: null, revokedBy: null, ...input };
        setListed((l) => ({ teamId, grants: [grant, ...(l?.grants ?? [])], error: null }));
      } else {
        await teamApi(teamId).giveSupportGrant(input);
        setReload((n) => n + 1);
      }
      setReason('');
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (grantId: string) => {
    setError(null);
    try {
      if (DEV_MOCK) {
        const at = new Date(now()).toISOString();
        setListed((l) => l && { ...l, grants: l.grants.map((g) => (g.id === grantId ? { ...g, revokedAt: at, revokedBy: 'you' } : g)) });
      } else {
        await teamApi(teamId).revokeSupportGrant({ grantId });
        setReload((n) => n + 1);
      }
    } catch (e) {
      setError(problem(e));
    }
  };

  return (
    <>
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
        An app's developer reads none of this team's traces unless you let them. A grant lets the developer of one app read
        how requests went through that app — apps, operations, outcomes and times, never what a record holds — until it ends
        on its own. Every read is in the audit log.
      </div>

      <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>Give access</div>
        {verticals.length === 0 ? (
          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>The team has no apps installed.</div>
        ) : (
          <>
            <Select label="App" options={verticals} value={picked} onChange={(e) => setVertical(e.target.value)} />
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              <Select label="Requests it may read" options={REACHES.map(({ value, label }) => ({ value, label }))} value={reach} onChange={(e) => setReach(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
              <Select label="Access lasts" options={LASTS.map(({ value, label }) => ({ value, label }))} value={lasts} onChange={(e) => setLasts(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
            </div>
            <Textarea label="Reason" hint="Recorded with the grant, and shown to whoever reads the audit log." rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
            <div>
              <Button disabled={busy || !reason.trim() || !picked} onClick={() => void give()}>{busy ? 'Giving…' : 'Give access'}</Button>
            </div>
          </>
        )}
        {error && <div role="alert" style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{error}</div>}
      </div>

      {!shown ? (
        <div role="status" style={{ ...card, padding: 20 }}>Loading support grants…</div>
      ) : shown.error === 'unavailable' ? (
        <div role="status" style={{ ...card, padding: 20 }}>Support grants are unavailable. Try again later.</div>
      ) : shown.grants.length === 0 ? (
        <div role="status" style={{ ...card, padding: 20 }}>No app's developer has been given access.</div>
      ) : (
        <div style={{ ...card, overflow: 'hidden' }}>
          {shown.grants.map((g, i) => (
            <GrantRow key={g.id} grant={g} teamId={teamId} state={grantState(g, now())} last={i === shown.grants.length - 1} onRevoke={() => void revoke(g.id)} />
          ))}
        </div>
      )}
    </>
  );
}

function GrantRow({ grant, teamId, state, last, onRevoke }: { grant: Grant; teamId: string; state: GrantState; last: boolean; onRevoke: () => void }) {
  const link = `${window.location.origin}${supportTracePath(teamId, grant.id)}`;
  return (
    <div data-grant={grant.id} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '12px 16px', borderBottom: last ? 'none' : '1px solid var(--border-subtle)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13, color: 'var(--text-primary)', flex: 1, minWidth: 0 }}>{grant.vertical}</span>
        <span style={{ fontSize: 12, fontWeight: 600, color: STATE_COLOR[state] }}>{STATE_LABEL[state]}</span>
        {state === 'live' && <Button variant="secondary" size="sm" onClick={onRevoke}>End now</Button>}
      </div>
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
        Requests from {when(grant.readsFrom)} · {state === 'revoked' && grant.revokedAt ? `ended ${when(grant.revokedAt)}` : `${state === 'live' ? 'until' : 'expired'} ${when(grant.expiresAt)}`}
      </div>
      <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>{grant.reason}</div>
      {state === 'live' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-tertiary)' }}>
          <span>Send the developer this link:</span>
          <span style={{ fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere', color: 'var(--text-secondary)' }}>{link}</span>
          <CopyButton text={link} label="Copy the link" />
        </div>
      )}
    </div>
  );
}
