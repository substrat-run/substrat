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
}

const mono = { fontFamily: 'var(--font-mono)' } as const;

/**
 * The team owner's setting for building on push (D-66), on the card a repository is connected
 * with: Substrat builds each commit pushed to the branch, beside the workflow setup committed.
 *
 * While the environment starts no builds from pushes, the box cannot be ticked and says so, so
 * nobody is left believing a push builds. A consent given earlier can still be withdrawn.
 */
export function PushBuildsSetting({ teamId, repo, branch, state, onChange }: {
  teamId: string;
  repo: string;
  /** The branch the card is set to; turning the setting on consents to this one. */
  branch: string;
  state: PushBuildsState;
  onChange: (consent: PushBuildsState['consent']) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const { consent, available, canChange } = state;
  const on = consent?.branch === branch;
  const elsewhere = consent && !on ? consent.branch : null;

  const set = async (next: boolean) => {
    setBusy(true);
    setError(undefined);
    try {
      onChange((await teamApi(teamId).setGithubPushBuilds({ repo, on: next, ...(next ? { branch } : {}) })).pushBuilds);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  let explain: ReactNode;
  if (!available) {
    explain = consent
      ? <>Saved, but Substrat does not start builds from pushes here yet. Until it does, only your workflow deploys.</>
      : <>Not available yet: Substrat does not start builds from pushes here. Your workflow deploys each push as before.</>;
  } else if (on) {
    explain = <>Each push to <span style={mono}>{branch}</span> becomes a version you promote yourself. The workflow still runs and deploys too: remove it if Substrat should build alone.</>;
  } else {
    explain = <>Off: only your workflow deploys. On: Substrat also builds each pushed commit itself, as a version you promote yourself.</>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <Checkbox
        label={`Build pushes to ${branch} on Substrat`}
        checked={on}
        disabled={busy || !canChange || (!available && !on)}
        onChange={(next) => void set(next)}
        style={{ fontSize: 12.5 }}
      />
      <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
        {explain}
        {!canChange && ' Only the team owner can change this.'}
      </div>
      {elsewhere && (
        <div style={{ fontSize: 11, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span>
            Turned on for <span style={mono}>{elsewhere}</span>, not <span style={mono}>{branch}</span>.
          </span>
          {canChange && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void set(false)}>Turn off</Button>}
        </div>
      )}
      {error && <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{error}</div>}
    </div>
  );
}
