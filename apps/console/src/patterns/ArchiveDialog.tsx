import type { HostnameBinding, Scope } from '@substrat-run/contracts';
import type { PlatformRetention, RetirePlan } from '@substrat-run/control-plane-api/browser';
import { Dialog } from '../components';
import type { ArchiveAsk } from '../lib/retire';
import { KeptReleases } from './KeptReleases';
import { archiveWindowNote, ownExpiryNote } from '../lib/scope-list';

/**
 * Archive confirmation. Archive is reversible (Restore replays migrations on next access), but a serving
 * scope stops resolving the moment it archives, so what goes dark is named first. It is read from the plan
 * the archive is then held to (#5537), which covers the child scopes archived with this one, and nothing
 * can be confirmed before that plan is read.
 */
export function ArchiveDialog({ ask, scope, handle, hostnames, retention, onConfirm, onCancel }: {
  ask: ArchiveAsk | null;
  scope: Scope;
  handle: string;
  hostnames: HostnameBinding[];
  retention: PlatformRetention | null;
  onConfirm: (plan: RetirePlan) => void;
  onCancel: () => void;
}) {
  const plan = ask?.plan ?? null;
  // A member archived already is dark already.
  const archiving = new Set(plan?.family.filter((m) => m.status !== 'archived').map((m) => m.scopeId));
  const dark = plan?.hostnames.filter((h) => archiving.has(h.scopeId)) ?? [];
  const children = [...archiving].filter((id) => id !== scope.id).length;
  const canonical = new Set(hostnames.filter((b) => b.canonical).map((b) => b.hostname.toLowerCase()));
  return (
    <Dialog
      open={ask !== null}
      title={`Archive ${handle}?`}
      confirmLabel={dark.length > 0 ? 'Take offline & archive' : 'Archive'}
      width={520}
      onConfirm={plan ? () => onConfirm(plan) : undefined}
      onCancel={onCancel}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {(ask?.changes.length ?? 0) > 0 && (
          <div role="alert" style={{ fontSize: 12.5, color: 'var(--status-warning-fg)', lineHeight: '18px' }}>
            <strong>Nothing was archived: this changed after you confirmed.</strong> Review it and confirm again.
            <ul style={{ margin: '4px 0 0', overflowWrap: 'anywhere' }}>
              {ask!.changes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </div>
        )}
        <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)', lineHeight: '19px' }}>
          Archiving suspends the scope (§4.4). It is <strong>reversible</strong> — Restore brings it back
          and replays migrations on next access — but the app goes offline until then. No copy is taken now:
          the data stays in the scope.{' '}
          {archiveWindowNote(retention?.archivedScopeDays)} {ownExpiryNote(scope)}
        </p>
        {children > 0 && (
          <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            {children} child scope{children === 1 ? ' is' : 's are'} archived with it.
          </span>
        )}
        {!plan ? (
          <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>Reading what this takes offline…</span>
        ) : dark.length > 0 ? (
          <div
            style={{
              border: '1px solid var(--status-warning-border, var(--border-subtle))',
              borderRadius: 6,
              padding: '8px 10px',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <span style={{ fontSize: 12.5, color: 'var(--status-warning-fg)', lineHeight: '18px' }}>
              <strong>
                {dark.length} hostname{dark.length === 1 ? ' goes' : 's go'} dark
              </strong>{' '}
              the moment this archives — the router stops resolving:
            </span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, fontFamily: 'var(--font-mono)', fontSize: 12 }}>
              {dark.map((h) => (
                <span key={h.hostname}>
                  {h.hostname}
                  {canonical.has(h.hostname) ? ' · canonical' : ''}
                </span>
              ))}
            </div>
          </div>
        ) : (
          <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
            No hostnames bound — no live traffic is affected.
          </span>
        )}
        <KeptReleases releases={ask?.releases} />
      </div>
    </Dialog>
  );
}
