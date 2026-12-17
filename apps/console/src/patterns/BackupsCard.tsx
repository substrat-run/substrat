import { useCallback, useEffect, useState } from 'react';
import type { Scope } from '@substrat-run/contracts';
import { Button, Card, RequestError, Table, useRequest } from '../components';
import { ApiError } from '../lib/api';
import { scopeHandle } from '../lib/fleet';
import { backupExpiry, backupRefusal, backupRetention, childrenOf, sayMoment, scopeExpiry } from '../lib/scope-list';
import { formatBytes } from '../lib/storage';
import { BackupDialog, type BackupContext } from './ScopeActionDialog';

export function BackupsCard({ scope, ...at }: BackupContext & { scope: Scope }) {
  const { api, runs, retention, scopes, tenants } = at;
  const { state, reload } = useRequest(() => api.listScopeBackups(scope.tenantId, scope.id), [api, scope.tenantId, scope.id, scope.status]);
  const [asked, setAsked] = useState<Scope[] | null>(null);
  const [refreshFailure, setRefreshFailure] = useState<{ error: unknown } | null>(null);
  useEffect(() => setRefreshFailure(null), [api, scope.tenantId, scope.id, scope.status]);
  const refresh = useCallback(async () => {
    const result = await reload();
    if (result) setRefreshFailure(result.state === 'error' ? result : null);
  }, [reload]);
  const ranHere = runs.run && !runs.run.running && runs.run.items.some(i => i.scope.id === scope.id) ? runs.run.id : null;
  useEffect(() => {
    if (ranHere !== null) void refresh();
  }, [ranHere, refresh]);

  const none = state.state === 'error' && state.error instanceof ApiError && state.error.status === 501;
  const blocked = backupRefusal(scope);
  const children = childrenOf(scopes, scope);
  const expiry = scopeExpiry(scope, retention);
  return (
    <Card
      title="Backups"
      description={none ? 'This control plane has no backup store.' : backupRetention(retention)}
      actions={!none && !blocked && (
        <Button variant="secondary" disabled={!!runs.run?.running} onClick={() => setAsked([scope])}>Back up</Button>
      )}
    >
      {expiry && <p>{expiry}</p>}
      {children.length > 0 && (
        <details>
          <summary>Child scopes ({children.length}) · backed up separately</summary>
          <ul>{children.map(s => <li key={s.id}>{[scopeHandle(s, tenants), s.status, scopeExpiry(s, retention)].filter(Boolean).join(' · ')}</li>)}</ul>
        </details>
      )}
      {blocked && scope.status !== 'reaped' && !none && <p>Backup unavailable · {blocked}.</p>}
      {state.state === 'error' && !none && <RequestError what="the backups" error={state.error} onRetry={() => void refresh()} />}
      {state.state === 'ok' && refreshFailure && (
        <RequestError what="the latest backup history" error={refreshFailure.error} onRetry={() => void refresh()} />
      )}
      {state.state === 'ok' && (!refreshFailure || state.value.length > 0) && (
        <Table
          label="Backups"
          rows={state.value}
          rowKey={b => b.capturedAt}
          paged
          emptyText="No backup of this scope yet."
          columns={[
            { header: 'Captured', render: b => <span title={b.capturedAt}>{sayMoment(b.capturedAt)}</span> },
            { header: 'Size', align: 'right', render: b => formatBytes(b.size) },
            { header: 'Tables', align: 'right', render: b => b.tables || 'Unconfirmed' },
            { header: 'Eligible for removal', render: b => backupExpiry(b, retention) },
          ]}
        />
      )}
      <BackupDialog {...at} asked={asked} onClose={() => setAsked(null)} />
    </Card>
  );
}
