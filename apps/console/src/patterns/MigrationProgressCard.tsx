import { useEffect, useState } from 'react';
import type { MigrationProgress, Tenant, TenantId } from '@substrat-run/contracts';
import { Badge, Card } from '../components';
import type { Api } from '../lib/api';

/**
 * The §5.3 ops view (#49): "release N: X/Y migrated, P pending, F failed", computed
 * directory-side against the deployment's migration frontier. The reconciliation sweep keeps the
 * numbers honest, so "0 failed" is a measurement and not a sign that nobody woke the stragglers.
 */
export function MigrationProgressCard({ api, tenants }: { api: Api; tenants: Map<TenantId, Tenant> }) {
  const [read, setRead] = useState<{ progress?: MigrationProgress; error?: string }>({});
  useEffect(() => {
    let current = true;
    api.migrationProgress().then(
      (progress) => current && setRead({ progress }),
      (e: Error) => current && setRead({ error: e.message }),
    );
    return () => {
      current = false;
    };
  }, [api, tenants]); // The directory replaces the tenant map on refresh and focus.

  const { progress } = read;
  if (!progress) return <Card title="Migrations" description={read.error ? `Could not read it: ${read.error}` : 'Reading…'} />;

  const flagged = progress.stragglers.filter((s) => s.flagged);
  return (
    <Card
      title="Migrations"
      description={progress.summary}
      actions={
        progress.complete ? (
          <Badge status="success">Skew window closed</Badge>
        ) : (
          <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 6 }}>
            {progress.failed > 0 && <Badge status="danger">{progress.failed} failed</Badge>}
            {progress.pending > 0 && <Badge status="warning">{progress.pending} pending</Badge>}
            {flagged.length > 0 && <Badge status="danger">{flagged.length} past threshold</Badge>}
          </span>
        )
      }
    >
      {progress.complete ? (
        <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          Every live scope is at the deployed frontier — the expand–contract gate is open: a destructive
          follow-up release may ship (kernel-design §5.3).
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {progress.stragglers.map((s) => (
            <div key={s.scopeId} style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 12.5 }}>
              <Badge status={s.state === 'failed' ? 'danger' : 'warning'}>{s.state}</Badge>
              <code style={{ fontSize: 12 }}>
                {tenants.get(s.tenantId)?.slug ?? '?'}/{s.slug}
              </code>
              <span style={{ color: 'var(--text-tertiary)' }}>
                schema {s.schemaVersion}/{progress.release}
                {s.failure &&
                  ` · ${s.failure.version} · ${s.failure.attempts} attempt${s.failure.attempts === 1 ? '' : 's'}${s.flagged ? ' · FLAGGED' : ''}`}
              </span>
            </div>
          ))}
          <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-tertiary)' }}>
            Pending scopes migrate on next wake or sweep pass; failed scopes fail closed and are retried with
            backoff — recovery is per-scope PITR plus a patched forward release.
          </p>
        </div>
      )}
    </Card>
  );
}
