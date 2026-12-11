import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { HostnameBinding, Scope, Tenant, TenantId } from '@substrat-run/contracts';
import type { PlatformRetention } from '@substrat-run/control-plane-api/browser';
import { Checkbox, Dialog, Input } from '../components';
import type { Api } from '../lib/api';
import { scopeHandle } from '../lib/fleet';
import { backupStep, deleteStep, eraseStep, restoreStep } from '../lib/scope-run';
import {
  childrenOf,
  hostnamesByScope,
  refusal,
  restorableUntil,
  runOrder,
  sayDay,
  sayUntil,
  type BulkScopeAction,
} from '../lib/scope-list';
import type { ScopeRuns } from '../lib/use-scope-run';

/** What both scope views hand every dialog: the plane, the directory, and the platform's retention. */
export interface ScopeActionContext {
  api: Api;
  /** Every scope in the directory, for the ones under those being acted on. */
  scopes: Scope[];
  tenants: Map<TenantId, Tenant>;
  hostnames: HostnameBinding[];
  retention: PlatformRetention | null;
  runs: ScopeRuns;
}

const text = { margin: 0, fontSize: 13, lineHeight: '19px', color: 'var(--text-secondary)' } as const;
const note = { margin: 0, fontSize: 12.5, lineHeight: '18px', color: 'var(--text-tertiary)' } as const;
const warn = { margin: 0, fontSize: 12.5, lineHeight: '18px', color: 'var(--status-warning-fg)' } as const;
export const dialogText = { text, note, warn };

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** The scopes an act is about, one line each, with what is particular to that one. */
function ScopeLines({ lines }: { lines: { key: string; name: string; also?: ReactNode }[] }) {
  return (
    <ul
      style={{
        listStyle: 'none',
        margin: 0,
        padding: '4px 10px',
        maxHeight: 200,
        overflowY: 'auto',
        border: '1px solid var(--border-subtle)',
        borderRadius: 6,
        fontSize: 12.5,
        lineHeight: '20px',
      }}
    >
      {lines.map((l) => (
        <li key={l.key} style={{ overflowWrap: 'anywhere' }}>
          <span style={{ fontFamily: 'var(--font-mono)' }}>{l.name}</span>
          {l.also && <span style={{ color: 'var(--text-tertiary)' }}> · {l.also}</span>}
        </li>
      ))}
    </ul>
  );
}

const VERB: Record<BulkScopeAction, { title: string; confirm: string; doing: string; done: string }> = {
  backup: { title: 'Back up', confirm: 'Back up', doing: 'Backing up', done: 'Backup' },
  delete: { title: 'Delete', confirm: 'Delete', doing: 'Deleting', done: 'Delete' },
  restore: { title: 'Restore', confirm: 'Restore', doing: 'Restoring', done: 'Restore' },
};

export interface AskedScopeAction {
  action: BulkScopeAction;
  scopes: Scope[];
}

/**
 * The one dialog in front of Back up, Delete and Restore, for one scope or many: how many, which, and
 * what happens. Selected scopes the act does not apply to are named with the reason and left alone.
 */
export function ScopeActionDialog({ asked, onClose, ...at }: ScopeActionContext & { asked: AskedScopeAction | null; onClose: () => void }) {
  const [accepted, setAccepted] = useState(false);
  useEffect(() => setAccepted(false), [asked]);
  if (!asked) return <Dialog open={false} title="" />;

  const { action, scopes } = asked;
  const { api, tenants, retention, runs } = at;
  const bound = hostnamesByScope(at.hostnames);
  const targets = runOrder(action, scopes.filter((s) => refusal(action, s) === null));
  const left = scopes.filter((s) => refusal(action, s) !== null);
  const chosen = new Set(targets.map((s) => s.id));
  // Archiving a scope takes the ones under it along, chosen or not, so they are listed too.
  const along =
    action === 'delete'
      ? targets.flatMap((s) => childrenOf(at.scopes, s)).filter((s) => refusal('delete', s) === null && !chosen.has(s.id))
      : [];
  const under = action === 'restore' ? targets.flatMap((s) => childrenOf(at.scopes, s)).filter((s) => s.status === 'archived' && !chosen.has(s.id)) : [];
  const going = [...targets, ...along];
  const serving = action === 'delete' ? going.filter((s) => s.status === 'active' && bound.has(s.id)) : [];
  const verb = VERB[action];
  const one = targets.length === 1;

  const also = (s: Scope): string | undefined => {
    const names = bound.get(s.id) ?? [];
    if (action === 'backup') return undefined;
    if (action === 'restore') {
      const parent = at.scopes.find((p) => p.id === s.parentScopeId);
      if (parent && !chosen.has(parent.id) && (parent.status === 'archived' || parent.status === 'reaped')) {
        return `will be refused while ${scopeHandle(parent, tenants)}, which it belongs to, is deleted`;
      }
      return names.length > 0 ? `answers again on ${names.join(', ')}` : undefined;
    }
    return [names.length > 0 ? `${names.join(', ')} stops answering` : null, `can be restored ${sayUntil(restorableUntil(s, retention))}`]
      .filter(Boolean)
      .join(' · ');
  };

  const start = () => {
    const step = action === 'backup' ? backupStep(api) : action === 'delete' ? deleteStep(api, retention) : restoreStep(api);
    onClose();
    runs.start(verb, targets, step);
  };

  return (
    <Dialog
      open
      title={`${verb.title} ${one ? scopeHandle(targets[0]!, tenants) : many(targets.length, 'scope')}?`}
      confirmLabel={one ? verb.confirm : `${verb.confirm} ${targets.length}`}
      danger={action === 'delete'}
      width={560}
      confirmDisabled={targets.length === 0 || (runs.run?.running ?? false) || (serving.length > 0 && !accepted)}
      onConfirm={start}
      onCancel={onClose}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {action === 'backup' && (
          <>
            <p style={text}>
              Copies {one ? "the scope's" : "each scope's"} data into the platform's backup store while the app keeps running. A large app can
              take many minutes.
            </p>
            <p style={note}>
              Not included: attachment files, and databases the app keeps per tenant.{' '}
              {retention?.scopeBackupDays ? `A backup is kept for ${many(retention.scopeBackupDays, 'day')}.` : retention ? 'A backup is kept until somebody removes it.' : ''}
            </p>
          </>
        )}
        {action === 'delete' && (
          <>
            <p style={text}>
              {one ? 'It stops' : 'They stop'} answering at once and {one ? 'leaves' : 'leave'} the list of active scopes. <strong>Nothing is erased
              yet:</strong> {one ? 'it' : 'each one'} can be restored, data and addresses included, for as long as its line below says.
            </p>
            {going.some((s) => restorableUntil(s, retention).kind === 'until') && (
              <p style={text}>After that the platform erases {one ? 'it' : 'them'} without taking a backup. Back up first if the data matters.</p>
            )}
          </>
        )}
        {action === 'restore' && (
          <p style={text}>
            {one ? 'It becomes' : 'They become'} active again with the data {one ? 'it' : 'they'} had when deleted, also if {one ? 'it was' : 'one was'}{' '}
            suspended before that. No backup is involved.
          </p>
        )}

        <ScopeLines
          lines={[
            ...targets.map((s) => ({ key: s.id, name: scopeHandle(s, tenants), also: also(s) })),
            ...along.map((s) => ({ key: s.id, name: scopeHandle(s, tenants), also: `goes with the scope it belongs to · ${also(s)}` })),
          ]}
        />

        {under.length > 0 && (
          <p style={note}>
            {many(under.length, 'deleted scope')} under {one ? 'it stays' : 'these stay'} deleted: {under.map((s) => scopeHandle(s, tenants)).join(', ')}. Select{' '}
            {under.length === 1 ? 'it' : 'them'} too to restore {under.length === 1 ? 'it' : 'them'}.
          </p>
        )}
        {left.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <p style={note}>Left alone, {many(left.length, 'selected scope')}:</p>
            <ScopeLines lines={left.map((s) => ({ key: s.id, name: scopeHandle(s, tenants), also: refusal(action, s) }))} />
          </div>
        )}
        {serving.length > 0 && (
          <Checkbox
            checked={accepted}
            onChange={setAccepted}
            label={
              serving.length === 1
                ? `${scopeHandle(serving[0]!, tenants)} is in use. Take it offline.`
                : `${serving.length} of these are in use. Take them offline.`
            }
          />
        )}
        {!one && targets.length > 0 && <p style={note}>One at a time. If one fails, the rest still run, and nothing is tried again by itself.</p>}
        {runs.run?.running && <p style={warn}>Another action is running. Wait for it to finish.</p>}
      </div>
    </Dialog>
  );
}

/**
 * Delete one archived scope for good. Its own dialog, for one scope at a time, armed by its name: the
 * only thing on these pages that cannot be taken back.
 */
export function EraseScopeDialog({ scope, onClose, ...at }: ScopeActionContext & { scope: Scope | null; onClose: () => void }) {
  const [typed, setTyped] = useState('');
  useEffect(() => setTyped(''), [scope]);
  if (!scope) return <Dialog open={false} title="" />;

  const { api, tenants, retention, runs } = at;
  const bound = hostnamesByScope(at.hostnames);
  const children = childrenOf(at.scopes, scope).filter((s) => s.status !== 'reaped');
  const stillThere = children.filter((s) => s.status !== 'archived');
  const names = [...children, scope].flatMap((s) => bound.get(s.id) ?? []);

  return (
    <Dialog
      open
      danger
      title={`Delete ${scopeHandle(scope, tenants)} for good?`}
      confirmLabel="Delete for good"
      width={560}
      confirmDisabled={typed.trim() !== scope.name || (runs.run?.running ?? false)}
      onConfirm={() => {
        onClose();
        runs.start({ doing: 'Deleting for good', done: 'Delete for good' }, [scope], eraseStep(api, names));
      }}
      onCancel={onClose}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p style={text}>
          Erases the scope's data now. It <strong>cannot be restored</strong> afterwards, and its short name, <code>{scope.slug}</code>, is not given out
          again.
        </p>
        <p style={text}>
          A last backup is taken first, and the scope is left as it is if that fails.{' '}
          {retention?.scopeBackupDays ? `The backup is kept for ${many(retention.scopeBackupDays, 'day')}. ` : ''}Its contents can be put into another
          scope of the same app and tenant, but not back into this one. Attachment files are not in it.
        </p>
        {scope.jurisdiction !== 'global' && (
          <p style={warn}>
            This scope is pinned to {scope.jurisdiction.toUpperCase()}, so no backup can be taken, and the platform will refuse to erase it here.
          </p>
        )}
        {names.length > 0 && (
          <>
            <p style={warn}>Released first, also if the erasing is then refused:</p>
            <ScopeLines lines={names.map((n) => ({ key: n, name: n }))} />
          </>
        )}
        {children.length > 0 && (
          <>
            <p style={stillThere.length > 0 ? warn : text}>
              {stillThere.length > 0 ? 'The platform will refuse while a scope under it is not deleted:' : 'Erased with it, each backed up first:'}
            </p>
            <ScopeLines lines={children.map((s) => ({ key: s.id, name: scopeHandle(s, tenants), also: s.status }))} />
          </>
        )}
        {scope.archivedAt && <p style={note}>Deleted on {sayDay(scope.archivedAt)}.</p>}
        <Input label={`Type the scope's name, ${scope.name}, to go on`} value={typed} onChange={(e) => setTyped(e.target.value)} />
        {runs.run?.running && <p style={warn}>Another action is running. Wait for it to finish.</p>}
      </div>
    </Dialog>
  );
}
