import { useEffect, useState } from 'react';
import { Button, Dialog } from '@substrat-run/ui/wa';
import { teamApi } from '../lib/api';

/** Which repository the linked app builds from, as the setup card read it. */
export type LinkedProject = Awaited<ReturnType<ReturnType<typeof teamApi>['githubProject']>>;

const mono = { fontFamily: 'var(--font-mono)' } as const;

/**
 * The app of a connected repository, and that repository's own project when they are not the same
 * (#2953): an app that had a project before the repository was connected still builds from the one
 * Substrat hosts. Only the team owner moves it, and only after reading what moves and what does not.
 */
export function HostedProject({ teamId, repo, slug, branch, project, onMoved }: {
  teamId: string;
  repo: string;
  /** Which of the repository's apps, when this team deploys more than one from it. */
  slug?: string;
  /** The branch the card is set to, which the app builds from afterwards. */
  branch: string;
  project: LinkedProject;
  onMoved: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // A refusal was about the branch and project shown then.
  useEffect(() => setError(undefined), [branch, project.projectId]);

  const { vertical, projectId, directory, canRepoint } = project;
  const move = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const answer = await teamApi(teamId).repointGithubProject({ repo, ...(slug ? { slug } : {}), branch, projectId: projectId! });
      if (answer.outcome === 'repointed' || answer.outcome === 'unchanged') onMoved();
      else setError(`Nothing was changed: ${(answer.reason ?? 'no reason was given').replace(/\.$/, '')}.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start', padding: '12px 14px', background: 'var(--surface-inset)', border: '1px solid var(--border-subtle)', borderRadius: 8 }}>
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.55, overflowWrap: 'anywhere' }}>
        When Substrat builds <span style={mono}>{vertical}</span> itself, it builds from a repository Substrat hosts, not from{' '}
        <span style={mono}>{repo}</span>. Your workflow still deploys from GitHub.
        {directory === null && ' To change that, update the deployment first.'}
        {!canRepoint && ' Only the team owner can change this.'}
      </div>
      {canRepoint && directory !== null && projectId && (
        <Button variant="secondary" size="sm" onClick={() => setAsking(true)}>Build from GitHub instead</Button>
      )}
      {error && <div role="alert" style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{error}</div>}

      <Dialog
        open={asking}
        title="Build from GitHub instead?"
        confirmLabel="Build from GitHub"
        busy={busy}
        onCancel={() => setAsking(false)}
        onConfirm={() => void move()}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55, overflowWrap: 'anywhere' }}>
          <div>
            Substrat will build <span style={mono}>{vertical}</span> from <span style={mono}>{branch}</span> in{' '}
            <span style={mono}>{repo}</span>{directory !== '.' && <>, directory <span style={mono}>{directory}</span></>}.
            What is live now keeps running.
          </div>
          <div>
            Code that is only in the hosted repository is not copied to GitHub. To keep a copy, run{' '}
            <span style={mono}>substrat clone {vertical}</span> first.
          </div>
          <div>Studio chats keep their conversations. Their changes become branches on GitHub, merged by pull request.</div>
          <div>You cannot switch back here.</div>
        </div>
      </Dialog>
    </div>
  );
}
