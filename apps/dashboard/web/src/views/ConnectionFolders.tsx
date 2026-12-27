import { useEffect, useState } from 'react';
import { Button } from '@substrat-run/ui/wa';
import { teamApi } from '../lib/api';
import { ApiError as TeamApiError } from '../lib/api.generated';

/**
 * #4315 (rfc §25): which of the team's apps one storage connection is bound into, and whether each may upload,
 * under the connection on the team's Integrations page. Read only when the person opens it, never with the page.
 *
 * It names the app and never the folder: a folder's name comes from what the app supplied, and managing the team's
 * integrations does not make a person someone the app lets read its records. One app's connection page shows it,
 * where uploads are chosen. A new key sets every folder back to read, which is what this list is for seeing.
 */
type FolderView = Awaited<ReturnType<ReturnType<typeof teamApi>['connectionFolders']>>;

const fail = (e: unknown): string => (e instanceof TeamApiError ? e.message : String(e));
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function ConnectionFolders({ teamId, provider, connection }: { teamId: string; provider: string; connection: { id: string } }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<FolderView | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setView(null);
    setErr(null);
    teamApi(teamId)
      .connectionFolders({ provider, connectionId: connection.id })
      .then((v) => live && setView(v))
      .catch((e) => live && setErr(fail(e)));
    return () => {
      live = false;
    };
  }, [open, teamId, provider, connection.id]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4 }}>
      <div>
        <Button variant="ghost" size="sm" onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide folders' : 'Folders'}
        </Button>
      </div>
      {open && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
          {err && <div style={{ color: 'var(--status-danger-fg)' }}>{err}</div>}
          {!view && !err && <div style={{ color: 'var(--text-tertiary)' }}>Loading…</div>}
          {view && !view.offered && <div>Apps do not upload to this storage here, so every folder is read only.</div>}
          {view && view.offered && (
            <>
              {view.folders.length === 0 ? (
                <div>No app of this team has a folder of this connection.</div>
              ) : (
                view.folders.map((f) => (
                  <div key={f.scopeId} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ color: 'var(--text-primary)' }}>{f.name}</span>
                    <span>{f.mode === 'read-write' ? 'may upload' : 'read only'}</span>
                    <span style={{ color: 'var(--text-tertiary)' }}>
                      {f.setAt ? `since ${f.setAt.slice(0, 10)}` : `connected ${f.boundAt.slice(0, 10)}`}
                    </span>
                  </div>
                ))
              )}
              {view.elsewhere > 0 && (
                <div style={{ color: 'var(--text-tertiary)' }}>
                  {plural(view.elsewhere, 'more folder is', 'more folders are')} in previews, forks or other spaces, not listed here.
                </div>
              )}
              {view.beyond > 0 && (
                <div style={{ color: 'var(--text-tertiary)' }}>
                  {plural(view.beyond, 'more folder', 'more folders')} past the first 200, not listed here.
                </div>
              )}
              <div style={{ color: 'var(--text-tertiary)' }}>
                A new key for this connection sets every folder back to read only. An app's own connection page shows its folder.
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
