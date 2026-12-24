import { useState, type ReactNode } from 'react';
import { Button, Checkbox } from '@substrat-run/ui/wa';
import { teamApi } from '../lib/api';

/** What the setup card read about building on push for a repository this team linked. */
export interface PushBuildsState {
  /** The team owner's consent, for the branch it names; null when none was given. */
  consent: { branch: string } | null;
  /** Whether this environment starts builds from pushes at all. */
  available: boolean;
  /** Whether the person looking is the team owner, who alone changes it. */
  canChange: boolean;
  /**
   * The branch whose pushes can build: the one the app's project builds from, which the branch
   * picked on the card does not change. Null when no push here can build, or it could not be read.
   */
  from: { branch: string | null; reason: 'no-project' | 'elsewhere' | 'unread' | null };
}

const mono = { fontFamily: 'var(--font-mono)' } as const;

/**
 * The team owner's setting for building on push (D-66), on the card a repository is connected
 * with: Substrat builds each commit pushed to the project's branch, beside the workflow setup
 * committed. It takes consent only for a branch whose pushes would build.
 *
 * While the environment starts no builds from pushes, the box cannot be ticked and says so, so
 * nobody is left believing a push builds. A consent given earlier can still be withdrawn.
 */
export function PushBuildsSetting({ teamId, repo, slug, state, onChange }: {
  teamId: string;
  repo: string;
  /** Which of the repository's apps, when this team deploys more than one from it. */
  slug?: string;
  state: PushBuildsState;
  onChange: (consent: PushBuildsState['consent']) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const { consent, available, canChange, from } = state;
  // Unread, a consent may well still build: it is shown as given, and can be withdrawn.
  const branch = from.branch ?? (from.reason === 'unread' ? consent?.branch : undefined);
  const on = !!consent && consent.branch === branch;
  const stale = consent && !on ? consent.branch : null;

  const set = async (next: boolean) => {
    setBusy(true);
    setError(undefined);
    try {
      onChange((await teamApi(teamId).setGithubPushBuilds({ repo, ...(slug ? { slug } : {}), on: next, ...(next && from.branch ? { branch: from.branch } : {}) })).pushBuilds);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  let explain: ReactNode;
  if (!available) {
    explain = on
      ? <>Saved, but Substrat does not start builds from pushes here yet. Until it does, only your workflow deploys.</>
      : <>Not available yet: Substrat does not start builds from pushes here. Your workflow deploys each push as before.</>;
  } else if (from.reason === 'unread') {
    explain = <>Substrat could not read which branch it builds this app from. Open this card again to retry.</>;
  } else if (from.reason === 'no-project') {
    explain = <>Not possible yet: Substrat has no project for this app. Update the deployment to create it.</>;
  } else if (from.reason === 'elsewhere') {
    explain = <>Not possible: Substrat builds this app from another repository, so a push here would not start a build. Your workflow still deploys.</>;
  } else if (on) {
    explain = <>Each push to <span style={mono}>{branch}</span> becomes a version you promote yourself. The workflow still runs and deploys too: remove it if Substrat should build alone.</>;
  } else {
    explain = <>Off: only your workflow deploys. On: Substrat also builds each commit pushed to <span style={mono}>{branch}</span>, the branch it builds this app from, as a version you promote yourself.</>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <Checkbox
        label={branch ? `Build pushes to ${branch} on Substrat` : 'Build pushes on Substrat'}
        checked={on}
        disabled={busy || !canChange || (!on && (!available || !from.branch))}
        onChange={(next) => void set(next)}
        style={{ fontSize: 12.5 }}
      />
      <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
        {explain}
        {!canChange && ' Only the team owner can change this.'}
      </div>
      {stale && (
        <div style={{ fontSize: 11, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span>
            Turned on for <span style={mono}>{stale}</span>, which Substrat does not build this app from.
          </span>
          {canChange && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void set(false)}>Turn off</Button>}
        </div>
      )}
      {error && <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{error}</div>}
    </div>
  );
}
