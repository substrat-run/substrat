import { useState } from 'react';
import { Button } from '@substrat-run/ui/wa';
import { CopyButton } from '../components/ui';
import { teamApi } from '../lib/api';
import { ApiError as TeamApiError } from '../lib/api.generated';

/**
 * #4806: the address to give the provider of one of the team's connections for its webhook. Fetched when a
 * person asks to see it and dropped when they hide it: it is in no list, and only the platform can make one.
 */
export function ConnectionWebhookAddress({ teamId, connectionId }: { teamId: string; connectionId: string }) {
  const [shown, setShown] = useState<{ address: string | null } | { failed: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const show = async () => {
    setBusy(true);
    setShown(
      await teamApi(teamId)
        .connectionWebhookAddress({ connectionId })
        .catch((e: unknown) => ({ failed: e instanceof TeamApiError ? e.message : String(e) })),
    );
    setBusy(false);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4, fontSize: 12, color: 'var(--text-secondary)' }}>
      <div>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => (shown ? setShown(null) : void show())}>
          {shown ? 'Hide webhook address' : 'Webhook address'}
        </Button>
      </div>
      {shown && 'failed' in shown && <div style={{ color: 'var(--status-danger-fg)' }}>{shown.failed}</div>}
      {shown && 'address' in shown && shown.address === null && <div>This connection takes no webhook.</div>}
      {shown && 'address' in shown && shown.address !== null && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <code style={{ overflowWrap: 'anywhere', color: 'var(--text-primary)' }}>{shown.address}</code>
            <CopyButton text={shown.address} label="Copy webhook address" />
          </div>
          <div style={{ color: 'var(--text-tertiary)' }}>Paste it into the provider's webhook settings, and nowhere else.</div>
        </>
      )}
    </div>
  );
}
