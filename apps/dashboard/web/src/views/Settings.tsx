import { TeamDeleteReleases, useTeamDeleteForecast } from '../components/KeptAddressForecast';
import { useState } from 'react';
import { Button, Dialog, Input, Tabs } from '@substrat-run/ui/wa';
import { Page } from '../components/layout';
import { card } from '../components/ui';
import { isApiError, teamApi, type AppRow } from '../lib/api';
import { DEV_MOCK } from '../lib/mock';
import { APP_SHA, APP_VERSION } from '../lib/version';
import { Entitlements } from './Entitlements';
import { SupportAccess } from './SupportAccess';

/** Account settings: session identity, stored team details, entitlements, support access, and organization deletion. */
export function Settings({ org, teamId, slug, name, email, isTeamAdmin, apps = [] }: { org: string; teamId: string; slug: string; name?: string | null; email?: string | null; isTeamAdmin: boolean; apps?: readonly AppRow[] }) {
  const [tab, setTab] = useState('organization');
  return (
    <Page maxWidth={720}>
      <div style={{ fontSize: 22, fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--text-primary)' }}>Settings</div>
      <Tabs
        tabs={[
          { value: 'profile', label: 'Profile' },
          { value: 'organization', label: 'Organization' },
          { value: 'entitlements', label: 'Entitlements' },
          { value: 'support', label: 'Support access' },
          { value: 'about', label: 'About' },
          { value: 'danger', label: 'Danger zone' },
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'organization' && (
        <>
          <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div>
              <div style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-secondary)' }}>Organization name</div>
              <div style={{ fontSize: 14, color: 'var(--text-primary)', paddingTop: 6 }}>{org}</div>
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)', paddingTop: 4 }}>Shown in the sidebar and invites.</div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-secondary)' }}>Organization slug</div>
              <div style={{ width: 320, maxWidth: '100%', minHeight: 32, border: '1px solid var(--border-default)', borderRadius: 6, fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>
                <span style={{ display: 'block', padding: '7px 10px', color: 'var(--text-primary)', overflowWrap: 'anywhere' }}>{slug}</span>
              </div>
            </div>
          </div>
          <DeleteOrgCard org={org} teamId={teamId} />
        </>
      )}

      {tab === 'profile' && (
        <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div><div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>Your name</div><div style={{ paddingTop: 6, color: 'var(--text-primary)' }}>{name || 'Not provided'}</div></div>
          <div><div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>Email</div><div style={{ paddingTop: 6, color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>{email || 'Not provided'}</div></div>
        </div>
      )}

      {tab === 'entitlements' && (
        <>
          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>The apps and published modules this team may install and run, as the platform granted them.</div>
          <Entitlements teamId={teamId} canRead={isTeamAdmin} />
        </>
      )}

      {tab === 'support' && <SupportAccess teamId={teamId} apps={apps} canManage={isTeamAdmin} />}

      {tab === 'about' && <AboutCard />}

      {tab === 'danger' && <DeleteOrgCard org={org} teamId={teamId} />}
    </Page>
  );
}

/**
 * The running build stamp — version + commit substituted in at build time (lib/version.ts).
 * Lives here rather than the sidebar footer so the shell stays chrome and "which build am I
 * on?" has a stable home under Settings.
 */
function AboutCard() {
  return (
    <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>Running build</div>
      <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr', fontSize: 13, rowGap: 8 }}>
        <span style={{ color: 'var(--text-tertiary)' }}>Version</span>
        <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>v{APP_VERSION}</span>
        <span style={{ color: 'var(--text-tertiary)' }}>Commit</span>
        <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>{APP_SHA}</span>
      </div>
      <div style={{ fontSize: 11, color: 'var(--text-tertiary)', paddingTop: 8, borderTop: '1px solid var(--border-subtle)' }}>
        The dashboard build currently served to your browser.
      </div>
    </div>
  );
}

/**
 * The real delete-organization flow: owner-only server-side, confirmed by retyping
 * the organization name (also re-verified server-side — this dialog is never the
 * only gate). Deprovisions every app, revokes the roster, tombstones the tenant,
 * and severs every member's link; on success the app reloads into another team or
 * onboarding.
 */
function DeleteOrgCard({ org, teamId }: { org: string; teamId: string }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const forecast = useTeamDeleteForecast(teamId, open);
  const doDelete = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!DEV_MOCK) await teamApi(teamId).deleteTeam({ confirm });
      // The team is gone — a full navigation to root re-boots the portal (onboarding
      // or the next team).
      location.href = '/';
    } catch (e) {
      setError(isApiError(e) ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div style={{ ...card, border: '1px solid var(--status-danger-fg)', padding: 20, display: 'flex', alignItems: 'center', gap: 16 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--status-danger-fg)' }}>Delete this organization</div>
        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
          Takes every app offline, removes all members, and cannot be undone. Owner only.
        </div>
      </div>
      <Button variant="danger" onClick={() => { setConfirm(''); setError(null); setOpen(true); }}>Delete organization</Button>
      <Dialog
        open={open}
        title={`Delete ${org}?`}
        danger
        confirmLabel={busy ? 'Deleting…' : 'Delete organization'}
        confirmDisabled={busy || forecast.state === 'loading' || confirm.trim().toLowerCase() !== org.trim().toLowerCase()}
        onConfirm={doDelete}
        onCancel={() => setOpen(false)}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ background: 'var(--status-danger-bg)', borderRadius: 6, padding: '12px 14px', fontSize: 12.5, color: 'var(--status-danger-fg)', lineHeight: 1.6 }}>
            You cannot undo this. When you confirm:
            <div>→ every app goes offline and its addresses stop working</div>
            <TeamDeleteReleases forecast={forecast} />
            <div>→ every member loses access, and open invitations are withdrawn</div>
            <div>→ nobody can publish to this organization any more</div>
            <div style={{ marginTop: 8 }}>
              What stays for now: the apps’ data and their backups, which nobody in the organization can reach. Substrat deletes the data later, with no fixed date yet, and the backups within 30 days after that. To have the data deleted now, delete each app first. This month’s usage past the free allowance may still be charged.
            </div>
          </div>
          <Input label={`Type "${org}" to confirm`} value={confirm} onChange={(e) => setConfirm(e.target.value)} mono style={{ width: '100%' }} />
          {error && <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{error}</div>}
        </div>
      </Dialog>
    </div>
  );
}
