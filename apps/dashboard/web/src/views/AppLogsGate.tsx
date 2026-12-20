import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@substrat-run/ui/wa';
import { api, isApiError } from '../lib/api';
import { DEV_MOCK } from '../lib/mock';
import { forgetApp, rememberApp } from '../lib/last-app';
import { card } from '../components/ui';

type Access = 'checking' | 'ok' | 'gone' | 'forbidden' | { error: string };

/**
 * The Logs page for an app the team's list does not hold — a link to a deleted app, one of
 * another team's, or a second scope of an app (which the list does not name but the log
 * read answers). One line's read asks the server which it is; the page then either opens or
 * says so. A listed app opens at once.
 */
export function AppLogsGate({
  teamId,
  team,
  scopeId,
  unlisted,
  picker,
  children,
}: {
  teamId: string;
  /** The team's name, for the sentence that says where the app was looked for. */
  team: string | undefined;
  scopeId: string;
  /** True only once every page of the team's apps is read and this one is not among them. */
  unlisted: boolean;
  /** The way to another app, drawn under a refusal. */
  picker: ReactNode;
  children: ReactNode;
}) {
  const [answer, setAnswer] = useState<{ for: string; access: Access }>({ for: '', access: 'checking' });
  const [attempt, setAttempt] = useState(0);
  const asked = `${teamId}:${scopeId}:${attempt}`;

  useEffect(() => {
    if (!unlisted) return;
    let live = true;
    const settle = (access: Access) => {
      if (!live) return;
      if (access === 'gone' || access === 'forbidden') forgetApp(teamId, scopeId);
      // An unlisted scope that reads is one the reader looked at: the menu's Logs returns to it.
      if (access === 'ok') rememberApp(teamId, scopeId);
      setAnswer({ for: asked, access });
    };
    if (DEV_MOCK) {
      settle('gone');
      return;
    }
    api.appTenantLogsRead(teamId, scopeId, { hours: 1, limit: 1 }).then(
      () => settle('ok'),
      (e) => {
        if (!isApiError(e)) return settle({ error: 'The check did not get an answer.' });
        if (e.status === 404) return settle('gone');
        if (e.status === 403) return settle('forbidden');
        // The scope resolved and logging is not set up here: the page's own panels say that.
        if (e.status === 501) return settle('ok');
        settle({ error: `${e.status}: ${e.message}` });
      },
    );
    return () => {
      live = false;
    };
  }, [unlisted, asked]);

  if (!unlisted) return <>{children}</>;
  const access = answer.for === asked ? answer.access : 'checking';
  if (access === 'ok') return <>{children}</>;
  if (access === 'checking') return <div role="status" style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>Looking for this app…</div>;
  return (
    <>
      <div role="alert" style={{ ...card, padding: 16, display: 'grid', gap: 8, justifyItems: 'start' }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>These logs can’t be shown</div>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
          {access === 'gone'
            ? `This app isn’t in ${team ?? 'this team'}. It has been deleted, or the link belongs to a team you’re not a member of.`
            : access === 'forbidden'
              ? 'You don’t have access to this app’s logs. A team owner can change that.'
              : `Whether this app can be read could not be checked (${access.error}).`}
        </div>
        {typeof access === 'object' && (
          <Button variant="secondary" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        )}
      </div>
      {picker}
    </>
  );
}
