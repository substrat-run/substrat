import { useEffect, useState } from 'react';
import { Button, Textarea } from '@substrat-run/ui/wa';
import { teamApi, type AppRow } from '../lib/api';
import { DEV_MOCK } from '../lib/mock';
import { card, Eyebrow, HonestyBanner } from '../components/ui';

type View = Awaited<ReturnType<ReturnType<typeof teamApi>['appEgressPolicy']>>;

const MOCK: View = { vertical: 'todo', policy: null, unreadable: false, declared: ['api.example.com'], inEffect: 'none', mayManage: true };

/** One host per line. Nothing is corrected: a spelling the platform does not take is refused, and shown as it was refused. */
const hostsOf = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);

/**
 * The team's own list of the outside hosts one app may call (D-91), in the app's Settings. It narrows what
 * the app's version declares and never widens it. Where the platform does not hold calls to it
 * (`inEffect`), for all the team's installations or for some, the card says that before anything else.
 */
export function EgressPolicyCard({ teamId, app }: { teamId: string; app: AppRow }) {
  const [view, setView] = useState<View | null>(null);
  const [deny, setDeny] = useState('');
  const [allow, setAllow] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const show = (v: View) => {
    setView(v);
    setDeny((v.policy?.deny ?? []).join('\n'));
    setAllow((v.policy?.allow ?? []).join('\n'));
  };
  useEffect(() => {
    let live = true;
    setView(null);
    setError(null);
    if (DEV_MOCK) { show(MOCK); return; }
    teamApi(teamId).appEgressPolicy({ scopeId: app.app_scope_id })
      .then((v) => { if (live) show(v); })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [teamId, app.app_scope_id]);
  const empty = hostsOf(deny).length + hostsOf(allow).length === 0;
  const save = async () => {
    const lists = { deny: hostsOf(deny), allow: hostsOf(allow) };
    const policy = empty ? null
      : { ...(lists.deny.length ? { deny: lists.deny } : {}), ...(lists.allow.length ? { allow: lists.allow } : {}) };
    setBusy(true);
    setError(null);
    try {
      const saved = DEV_MOCK ? { ...view!, policy, unreadable: false } : await teamApi(teamId).setAppEgressPolicy({ scopeId: app.app_scope_id, policy });
      setView(saved);
      // What was typed while the save was on its way is not in it, and stays to be saved.
      setDeny((now) => (now === deny ? (saved.policy?.deny ?? []).join('\n') : now));
      setAllow((now) => (now === allow ? (saved.policy?.allow ?? []).join('\n') : now));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };
  const muted = { fontSize: 13, color: 'var(--text-secondary)' } as const;
  const mono = { fontFamily: 'var(--font-mono)', fontSize: 12.5 } as const;
  const same = view !== null && !view.unreadable
    && hostsOf(deny).join() === (view.policy?.deny ?? []).join() && hostsOf(allow).join() === (view.policy?.allow ?? []).join();
  return <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
    <Eyebrow>Outside hosts</Eyebrow>
    {view?.inEffect === 'some' && <HonestyBanner>
      In effect for some of this app’s installations in your team, and not for the others. Where it is, the saved list and every change to it hold from the app’s next call. The others can still call every host their version declares.
    </HonestyBanner>}
    {view && view.inEffect !== 'some' && view.inEffect !== 'all' && <HonestyBanner>
      Not in effect yet. You can save a list here, but the platform does not hold apps to it today: this app can still call every host its version declares. Once it does, the saved list and every change to it hold from the app’s next call.
    </HonestyBanner>}
    <div style={muted}>
      Your team’s own list of the outside hosts this app may call. It can only take away from what the app declares, never add to it. It is kept for every installation and preview of the app in this team, and stays if the app is removed.
      {view?.inEffect === 'all' && ' A change holds from the app’s next call.'}
    </div>
    {view && <div style={muted}>
      {view.declared === null ? 'The version your team runs does not declare which hosts it calls.'
        : view.declared.length === 0 ? 'The version your team runs declares no outside host.'
          : <>The version your team runs declares: <span style={mono}>{view.declared.join(', ')}</span></>}
    </div>}
    {view?.unreadable && <div role="note" style={{ fontSize: 13, color: 'var(--status-warning-fg)' }}>
      {error ? 'The saved list could not be read, and it is not confirmed that this one replaced it. What you typed is kept. Reload the page to see what is saved.'
        : view.mayManage ? 'The saved list cannot be read. Saving one here replaces it. Clearing it leaves the app with every host its version declares.'
          : 'The saved list cannot be read. An owner or admin of the team can replace it.'}
    </div>}
    {view?.mayManage && <>
      <Textarea label="Never call" hint="One host per line, such as api.example.com, or *.example.com for every host under it." mono rows={3} spellCheck={false} value={deny} onChange={(e) => setDeny(e.target.value)} />
      <Textarea label="Call only these" hint="One host per line. Leave it empty to allow what the app declares." mono rows={3} spellCheck={false} value={allow} onChange={(e) => setAllow(e.target.value)} />
      <div style={{ display: 'flex', gap: 8 }}>
        <Button size="sm" disabled={busy || same || (view.unreadable && empty)} onClick={() => void save()}>{busy ? 'Saving…' : 'Save list'}</Button>
        {view.unreadable && <Button size="sm" variant="secondary" disabled={busy || !empty} onClick={() => void save()}>Clear the saved list</Button>}
      </div>
    </>}
    {view && !view.mayManage && <div style={muted}>
      {view.policy?.deny && <div>Never call: <span style={mono}>{view.policy.deny.join(', ')}</span></div>}
      {view.policy?.allow && <div>Call only: <span style={mono}>{view.policy.allow.join(', ')}</span></div>}
      {!view.policy && !view.unreadable && <div>No list is saved.</div>}
      <div style={{ marginTop: 6 }}>Only an owner or admin of the team can change it.</div>
    </div>}
    {error && <div role="alert" style={{ fontSize: 13, color: 'var(--status-danger-fg)' }}>{error}</div>}
  </div>;
}
