import { useCallback, useEffect, useState } from 'react';
import { Button, Card, Stat } from '../components';
import type { Api, PlatformMailQuota } from '../lib/api';
import { ApiError } from '../lib/api';

/**
 * The platform's mail over the last 24 hours against its daily quota (#4374), staff only. The
 * control plane counts every mail it sends as the platform; an app's own mail waits once the day's
 * count reaches the app line, so sign-in mail keeps the rest, and staff are told once a day when the
 * count passes the alert line. Read on demand.
 */

/** What the card shows: still reading, no quota set, a refusal, or the reading. */
export type MailQuotaView =
  | { kind: 'loading' }
  | { kind: 'unset' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; reading: PlatformMailQuota };

const percent = (used: number, of: number) => (of > 0 ? `${Math.round((used / of) * 100)}%` : '—');

/** The card's one-line summary, for the card's description. */
export function mailQuotaSummary(view: MailQuotaView): string {
  switch (view.kind) {
    case 'loading':
      return 'Reading…';
    case 'unset':
      return 'No daily mail quota is set, so the platform counts no mail and holds none back.';
    case 'error':
      return 'The mail count could not be read.';
    case 'ready': {
      const { used, quota, appLine, alertAt } = view.reading;
      const state = used >= quota ? 'Quota reached: every mail waits for tomorrow.' : used >= appLine ? "App line reached: apps' mail waits for tomorrow; sign-in mail still goes." : used >= alertAt ? 'Past the alert line.' : 'Under the alert line.';
      return `${used} of ${quota} sent over the last 24 hours (${percent(used, quota)}). ${state}`;
    }
  }
}

export function MailQuotaBody({ view }: { view: MailQuotaView }) {
  if (view.kind === 'error') return <div role="alert" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{view.message}</div>;
  if (view.kind !== 'ready') return null;
  const { used, quota, appLine, alertAt } = view.reading;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
      <Stat label="Sent, 24 h" value={used} meta={`${percent(used, quota)} of the quota`} />
      <Stat label="Daily quota" value={quota} meta="every mail the platform sends" />
      <Stat label="App line" value={appLine} meta="apps' mail waits from here; sign-in mail does not" />
      <Stat label="Alert line" value={alertAt} meta="staff are told once a day past it" />
    </div>
  );
}

export function MailQuotaCard({ api }: { api: Api }) {
  const [view, setView] = useState<MailQuotaView>({ kind: 'loading' });
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    let current = true;
    setLoading(true);
    api
      .readMailQuota()
      .then((r) => { if (current) setView(r ? { kind: 'ready', reading: r } : { kind: 'unset' }); })
      .catch((e: Error) => {
        if (!current) return;
        const predates = e instanceof ApiError && (e.status === 404 || e.status === 501);
        setView({ kind: 'error', message: predates ? 'This control plane does not count the platform\'s mail.' : e.message });
      })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [api]);

  useEffect(() => load(), [load]);

  return (
    <Card
      title="Platform mail"
      description={mailQuotaSummary(view)}
      actions={
        <Button size="sm" loading={loading} onClick={() => load()}>
          Refresh
        </Button>
      }
    >
      <MailQuotaBody view={view} />
    </Card>
  );
}
