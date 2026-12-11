import { useEffect, useState } from 'react';
import type { Scope, ScopeBackup } from '@substrat-run/contracts';
import { Button, Card, Checkbox, Dialog, Input, RequestError, Select, Table, useRequest } from '../components';
import { ApiError } from '../lib/api';
import { scopeHandle } from '../lib/fleet';
import { refusal, sayMoment } from '../lib/scope-list';
import { loadStep } from '../lib/scope-run';
import { formatBytes } from '../lib/storage';
import { dialogText as say, type ScopeActionContext } from './ScopeActionDialog';

/** One scope's stored backups, newest first, and the door to put one's contents back. */
export function BackupsCard({ scope, ...at }: ScopeActionContext & { scope: Scope }) {
  const { api, runs, retention } = at;
  const backups = useRequest(() => api.listScopeBackups(scope.tenantId, scope.id), [api, scope.tenantId, scope.id]);
  const [restoring, setRestoring] = useState<ScopeBackup | null>(null);

  // A finished run may have added one: a backup, or the one taken before contents are replaced or a scope erased.
  const ranHere = runs.run && !runs.run.running && runs.run.items.some((i) => i.scope.id === scope.id) ? runs.run.id : null;
  const { reload } = backups;
  useEffect(() => {
    if (ranHere !== null) void reload();
  }, [ranHere, reload]);

  const { state } = backups;
  const none = state.state === 'error' && state.error instanceof ApiError && state.error.status === 501;
  const blocked = refusal('backup', scope);
  const kept = retention?.scopeBackupDays ? ` Each is kept for ${retention.scopeBackupDays} days.` : '';

  return (
    <>
      <Card
        title="Backups"
        description={
          none
            ? 'This control plane has no backup store.'
            : `Copies of the scope's data. Attachment files, and databases the app keeps per tenant, are not in them.${kept}`
        }
        padding={0}
      >
        {blocked && scope.status !== 'reaped' && !none && <p style={{ ...say.note, padding: '12px 16px' }}>No backup can be taken: {blocked}.</p>}
        {state.state === 'error' && !none && <RequestError what="the backups" error={state.error} onRetry={() => void reload()} />}
        {state.state === 'ok' && (
          <Table
            label="Backups"
            rows={state.value}
            rowKey={(b) => b.capturedAt}
            paged
            emptyText="No backup of this scope yet."
            columns={[
              { header: 'Taken', render: (b) => <span title={b.capturedAt}>{sayMoment(b.capturedAt)}</span> },
              { header: 'Size', align: 'right', render: (b) => formatBytes(b.size) },
              { header: 'Tables', align: 'right', key: 'tables' },
              {
                header: '',
                align: 'right',
                render: (b) => (
                  <Button variant="secondary" size="sm" disabled={b.tables === 0 || (runs.run?.running ?? false)} onClick={() => setRestoring(b)}>
                    Restore contents…
                  </Button>
                ),
              },
            ]}
          />
        )}
      </Card>
      <RestoreContentsDialog {...at} from={scope} backup={restoring} onClose={() => setRestoring(null)} />
    </>
  );
}

/**
 * Put a backup's contents into a scope, REPLACING what is there. "Restore" alone means taking a deleted
 * scope back as it was, so this is always "Restore contents". The server takes the scope the backup is
 * of, or another of the same tenant and app.
 */
function RestoreContentsDialog({
  from,
  backup,
  onClose,
  ...at
}: ScopeActionContext & { from: Scope; backup: ScopeBackup | null; onClose: () => void }) {
  const { api, scopes, tenants, runs } = at;
  const into = scopes.filter(
    (s) => s.tenantId === from.tenantId && (s.vertical ?? null) === (from.vertical ?? null) && refusal('load', s) === null,
  );
  into.sort((a, b) => (a.id === from.id ? -1 : b.id === from.id ? 1 : a.slug.localeCompare(b.slug)));
  const [target, setTarget] = useState('');
  const [first, setFirst] = useState(true);
  const [typed, setTyped] = useState('');
  useEffect(() => {
    setTarget(into[0]?.id ?? '');
    setFirst(true);
    setTyped('');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- starts over for another backup, not for a refreshed directory
  }, [backup]);
  if (!backup) return <Dialog open={false} title="" />;

  const scope = into.find((s) => s.id === target);
  const canCopy = scope ? refusal('backup', scope) === null : false;
  const backupFirst = first && canCopy;

  return (
    <Dialog
      open
      danger
      title={`Restore the contents of the backup of ${sayMoment(backup.capturedAt)}?`}
      confirmLabel="Replace the contents"
      width={560}
      confirmDisabled={!scope || typed.trim() !== scope.name || (runs.run?.running ?? false)}
      onConfirm={() => {
        if (!scope) return;
        onClose();
        runs.start({ doing: 'Restoring contents', done: 'Restore contents' }, [scope], loadStep(api, { scopeId: from.id, capturedAt: backup.capturedAt }, { backupFirst }));
      }}
      onCancel={onClose}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {into.length === 0 ? (
          <p style={say.text}>
            There is no scope to put it into: it has to be one of the same tenant running the same app, and this one's own storage is erased.
          </p>
        ) : (
          <>
            <Select
              label="Into"
              value={target}
              onChange={(e) => {
                setTarget(e.target.value);
                setTyped('');
              }}
              options={into.map((s) => ({
                value: s.id,
                label: `${s.name} (${scopeHandle(s, tenants)})${s.id === from.id ? ', the scope it is a backup of' : ''}`,
              }))}
            />
            <p style={say.text}>
              <strong>Replaces everything in that scope</strong> with what the backup holds, {formatBytes(backup.size)} in {backup.tables} tables. What was
              written there since is gone. Roles are judged again, and a person erased since stays erased. Attachment files are not brought back.
            </p>
            {scope?.status === 'archived' && <p style={say.note}>That scope is deleted. It stays deleted until it is restored itself.</p>}
            <Checkbox
              checked={backupFirst}
              disabled={!canCopy}
              onChange={setFirst}
              label="Back up what is there now first"
              description={canCopy ? 'If that fails, nothing is replaced.' : `Not possible: ${scope ? refusal('backup', scope) : 'no scope chosen'}.`}
            />
            {scope && <Input label={`Type the scope's name, ${scope.name}, to go on`} value={typed} onChange={(e) => setTyped(e.target.value)} />}
          </>
        )}
      </div>
    </Dialog>
  );
}
