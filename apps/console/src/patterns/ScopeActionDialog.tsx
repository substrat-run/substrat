import type { Scope, Tenant, TenantId } from '@substrat-run/contracts';
import type { PlatformRetention } from '@substrat-run/control-plane-api/browser';
import { Dialog } from '../components';
import type { Api } from '../lib/api';
import { scopeHandle } from '../lib/fleet';
import { backupStep } from '../lib/scope-run';
import { backupRefusal, backupRetention, childrenOf, scopeExpiry } from '../lib/scope-list';
import type { ScopeRuns } from '../lib/use-scope-run';

export interface BackupContext {
  api: Api;
  scopes: Scope[];
  tenants: Map<TenantId, Tenant>;
  retention: PlatformRetention | null;
  runs: ScopeRuns;
}

export function BackupDialog({ asked, onClose, api, tenants, scopes, retention, runs }: BackupContext & {
  asked: Scope[] | null;
  onClose: () => void;
}) {
  if (!asked) return <Dialog open={false} title="" />;
  const selected = new Set(asked.map(s => s.id));
  const targets = scopes.filter(s => selected.has(s.id) && !backupRefusal(s));
  const current = new Map(scopes.map(s => [s.id, s]));
  const children = targets.flatMap(s => childrenOf(scopes, s)).filter(s => !selected.has(s.id));
  return (
    <Dialog
      open
      title={targets.length === 1 ? `Back up ${scopeHandle(targets[0]!, tenants)}?` : 'Back up selected scopes'}
      confirmLabel={`Back up ${targets.length}`}
      width={560}
      confirmDisabled={!targets.length || !!runs.run?.running}
      onConfirm={() => {
        onClose();
        runs.start({ doing: 'Backing up', done: 'Backup' }, targets, backupStep(api));
      }}
      onCancel={onClose}
    >
      <p>Each included scope is copied separately. If a backup is already running, this follows that capture. Check the capture time in the result.</p>
      <p>Attachment files and separate per-tenant databases are excluded. {backupRetention(retention)}</p>
      <ul style={{ maxHeight: 240, overflowY: 'auto', overflowWrap: 'anywhere' }}>
        {asked.map(s => {
          const scope = current.get(s.id);
          const reason = scope ? backupRefusal(scope) : 'no longer listed';
          return <li key={s.id}>{scopeHandle(scope ?? s, tenants)} · {reason ? `Skipped · ${reason}` : 'Included'}</li>;
        })}
      </ul>
      {children.length > 0 && (
        <>
          <p>These child scopes are separate. Select them explicitly to include them.</p>
          <ul style={{ maxHeight: 140, overflowY: 'auto' }}>
            {children.map(s => <li key={s.id}>{[scopeHandle(s, tenants), scopeExpiry(s, retention)].filter(Boolean).join(' · ')}</li>)}
          </ul>
        </>
      )}
    </Dialog>
  );
}
