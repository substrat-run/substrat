import { useEffect, useState } from 'react';
import { Button } from '@substrat-run/ui/wa';
import { isApiError, teamApi } from '../lib/api';
import { MonoTag, card } from './ui';

type Approval = Awaited<ReturnType<ReturnType<typeof teamApi>['listStudioApprovals']>>[number];

/**
 * Plugins somebody built in the studio for one of the team's apps that need an entitlement the team
 * does not have (D-94). Only the team's owner may add it, so only an owner is shown this. Allowing
 * one installs nothing: the person who built it confirms that in the studio. Nothing waiting, or a
 * failed read, draws nothing.
 */
export function StudioApprovals({ teamId }: { teamId: string }) {
  const [waiting, setWaiting] = useState<{ teamId: string; plugins: Approval[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ teamId: string; text: string } | null>(null);

  const read = async (current: () => boolean = () => true) => {
    const plugins = await teamApi(teamId).listStudioApprovals().catch(() => []);
    if (current()) setWaiting({ teamId, plugins });
  };
  useEffect(() => {
    let current = true;
    void read(() => current);
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `read` is this team's
  }, [teamId]);

  const approve = async (plugin: Approval) => {
    setBusy(plugin.slug);
    setNote(null);
    try {
      await teamApi(teamId).approveStudioPlugin({ vertical: plugin.slug, entitlements: plugin.entitlements });
      setNote({ teamId, text: `${plugin.name} is allowed. The person who built it can install it in the studio now.` });
    } catch (error) {
      setNote({ teamId, text: isApiError(error) ? error.message : 'That did not go through. Try again.' });
    }
    await read();
    setBusy(null);
  };

  const plugins = waiting?.teamId === teamId ? waiting.plugins : [];
  const said = note?.teamId === teamId ? note.text : null;
  if (plugins.length === 0 && !said) return null;
  return (
    <section aria-label="Plugins waiting for your approval" style={{ ...card, padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
      {plugins.length > 0 && (
        <div>
          <h3 style={{ margin: 0, fontSize: 15 }}>Waiting for your approval</h3>
          <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)', marginTop: 4 }}>
            Built in the studio for one of your apps. Each needs an entitlement this team does not have. Allowing it adds the entitlement and installs nothing.
          </div>
        </div>
      )}
      {plugins.map((plugin) => (
        <div key={plugin.slug} style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 500, color: 'var(--text-primary)' }}>{plugin.name}</span>
          <MonoTag>{plugin.slug}</MonoTag>
          <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', display: 'inline-flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            adds {plugin.entitlements.map((key) => <MonoTag key={key}>{key}</MonoTag>)}
          </span>
          <div style={{ flex: 1 }} />
          <Button variant="secondary" disabled={busy !== null} onClick={() => void approve(plugin)}>
            {busy === plugin.slug ? 'Allowing…' : `Allow ${plugin.name}`}
          </Button>
        </div>
      ))}
      {said && <div role="status" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{said}</div>}
    </section>
  );
}
