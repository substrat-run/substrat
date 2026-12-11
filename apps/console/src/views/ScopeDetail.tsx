import { useEffect, useState } from 'react';
import type { HostnameBinding, Scope, Tenant, TenantId } from '@substrat-run/contracts';
import type { PlatformRetention } from '@substrat-run/control-plane-api/browser';
import { Badge, Button, Card, KeyValue } from '../components';
import {
  canReprovision,
  effectiveStatus,
  pauseAction,
  reprovisionedDetail,
  scopeHandle,
  statusLabel,
  statusTone,
} from '../lib/fleet';
import { boundHostnames, portalUrl } from '../lib/portal';
import {
  d1DatabaseUrl,
  dispatchScriptUrl,
  doNamespaceUrl,
  durableObjectsUrl,
  r2BucketUrl,
  scopeDoName,
  storesForScope,
  type DoNamespace,
  type PlatformRuntime,
  type TenantStores,
} from '../lib/cf-links';
import { walkAll, type Api } from '../lib/api';
import { refusal, restorableUntil, sayDay, sayUntil, type BulkScopeAction } from '../lib/scope-list';
import type { ScopeRuns } from '../lib/use-scope-run';
import { CapabilitiesCard } from '../patterns/CapabilitiesCard';
import { DenialLog } from '../patterns/DenialLog';
import { PeersCard } from '../patterns/PeersCard';
import { EdgesCard } from '../patterns/EdgesCard';
import { SchedulesCard } from '../patterns/SchedulesCard';
import { BackupsCard } from '../patterns/BackupsCard';
import { EraseScopeDialog, ScopeActionDialog, type AskedScopeAction } from '../patterns/ScopeActionDialog';
import { BrokerDeadLettersCard } from '../patterns/BrokerDeadLettersCard';

export interface ScopeDetailProps {
  api: Api;
  scope: Scope;
  /** The whole directory: the scopes under this one, and those a backup of it can go into. */
  scopes: Scope[];
  tenants: Map<TenantId, Tenant>;
  hostnames: HostnameBinding[];
  /** Where this platform runs — turns the refs below into dashboard links. Null = none. */
  runtime: PlatformRuntime | null;
  retention: PlatformRetention | null;
  runs: ScopeRuns;
  onBack: () => void;
  onChanged: () => void;
  onToast: (title: string, detail?: string, status?: 'success' | 'danger') => void;
}

/** A ref with a dashboard link when we can build one, and the bare ref when we cannot —
 *  the ONE rendering rule for every Cloudflare identifier on this page. Clipped to its
 *  column (a deterministic bucket name runs long) with the full value on hover: the ref
 *  is here to be FOLLOWED, and the link already carries it in full. */
function RefLink({ href, children }: { href: string | null; children: string }) {
  const mono = {
    fontFamily: 'var(--font-mono)',
    fontSize: 12,
    display: 'block',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  } as const;
  if (!href)
    return (
      <span title={children} style={mono}>
        {children}
      </span>
    );
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      title={children}
      style={{ ...mono, color: 'var(--brand-700)' }}
    >
      {children} ↗
    </a>
  );
}

/**
 * The routed scope detail — one scope's identity, lifecycle levers, and health, on
 * its own page (the Tenant → TenantDetail precedent). Back up, Delete and Restore are the
 * list's own, through the same dialog. Deleting for good is offered here alone, on a scope
 * that is already deleted, and is armed by typing its name.
 */
export function ScopeDetail({ api, scope, scopes, tenants, hostnames, runtime, retention, runs, onBack, onChanged, onToast }: ScopeDetailProps) {
  const [asked, setAsked] = useState<AskedScopeAction | null>(null);
  const [erasing, setErasing] = useState<Scope | null>(null);
  // Role-projection health (#321): fetched lazily on select so the fleet list stays
  // one directory read while this detail still reveals the silent "active but zero
  // roles" condition. Null = not-yet/unavailable (degrades to nothing shown).
  const [health, setHealth] = useState<{
    roleProjectionEmpty: boolean;
    roleCount: number | null;
    /** Declared-but-never-minted per-tenant stores (#825) — empty on a healthy scope. */
    missingStores: { binding: string; kind: 'relational' | 'blob' }[];
  } | null>(null);
  // The script this scope's DO actually lives in. `servingRef` when it has adopted the
  // stable serving script (#286); otherwise the BOUND version's own script — the same
  // ladder introspection walks, because a scope's storage is in the deployment it was
  // provisioned on, never in whatever prod points at now.
  const [boundRef, setBoundRef] = useState<string | null>(null);
  // The tenant's per-tenant stores (#301/#473), narrowed below to this scope's vertical.
  const [stores, setStores] = useState<TenantStores | null>(null);
  // The DO namespaces defined in that script, scope-class first. Null = not resolved (no
  // lookup configured, the read failed, or no script yet) — the link falls back to the list.
  const [doNamespaces, setDoNamespaces] = useState<DoNamespace[] | null>(null);

  const eff = effectiveStatus(scope, tenants.get(scope.tenantId));
  const pause = pauseAction(eff);
  // The hostnames this scope resolves. A serving scope always has at least one.
  const bound = boundHostnames(scope, hostnames);

  // Probe the scope's role projection. Only an ACTIVE scope can exhibit the silent-deny
  // condition; skip the call otherwise.
  useEffect(() => {
    setHealth(null);
    if (eff !== 'active') return;
    let cancelled = false;
    api
      .scopeHealth(scope.tenantId, scope.id)
      .then((h) => {
        if (!cancelled)
          setHealth({
            roleProjectionEmpty: h.roleProjectionEmpty,
            roleCount: h.roleCount,
            missingStores: h.missingStores ?? [],
          });
      })
      .catch(() => {
        if (!cancelled) setHealth(null);
      });
    return () => {
      cancelled = true;
    };
  }, [api, scope, eff]);

  // The Cloudflare coordinates: the serving script (looked up only when the scope has not
  // adopted one) and the tenant's stores. Both are best-effort — this card is navigation
  // aid, so a failed read costs a link and never an error banner.
  useEffect(() => {
    let cancelled = false;
    setBoundRef(scope.servingRef ?? null);
    if (!scope.servingRef && scope.vertical && scope.verticalVersionId) {
      const vertical = scope.vertical;
      const versionId = scope.verticalVersionId;
      void walkAll((p) => api.listVersions(vertical, p))
        .then((versions) => {
          const ref = versions.find((v) => v.id === versionId)?.deploymentRef ?? null;
          if (!cancelled) setBoundRef(ref);
        })
        .catch(() => {});
    }
    setStores(null);
    api
      .tenantStores(scope.tenantId)
      .then((s) => {
        if (!cancelled) setStores(s);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api, scope]);

  // Resolve the namespace only once the script is known — it is what the lookup keys on.
  useEffect(() => {
    setDoNamespaces(null);
    if (!boundRef) return;
    let cancelled = false;
    api
      .doNamespaces(boundRef)
      .then((ns) => {
        if (!cancelled) setDoNamespaces(ns);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api, boundRef]);

  const at = { api, scopes, tenants, hostnames, retention, runs };
  const busy = runs.run?.running ?? false;
  const ask = (action: BulkScopeAction) => setAsked({ action, scopes: [scope] });

  const scopeStores = storesForScope(stores, scope.vertical);
  // The scope class comes first from the API, so the head is the namespace holding this
  // scope's data. Nothing resolved ⇒ null ⇒ the DO link falls back to the list.
  const scopeNamespace = doNamespaces?.[0] ?? null;

  async function run<T>(fn: () => Promise<T>, title: string, detail?: string | ((result: T) => string)) {
    try {
      const result = await fn();
      onChanged();
      onToast(title, typeof detail === 'function' ? detail(result) : detail);
    } catch (e) {
      onToast('Refused', (e as Error).message, 'danger');
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <Card
        title={scope.name}
        description={`Scope detail — ${scopeHandle(scope, tenants)}`}
        actions={
          <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            {portalUrl(scope, hostnames) && (
              <a
                href={portalUrl(scope, hostnames)!}
                target="_blank"
                rel="noreferrer"
                style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--brand-700)', textDecoration: 'none', marginRight: 4 }}
              >
                Open portal ↗
              </a>
            )}
            {pause === 'unsuspend' && (
              <Button onClick={() => run(() => api.unsuspendScope(scope.tenantId, scope.id), 'Scope unsuspended', scope.slug)}>
                Unsuspend
              </Button>
            )}
            {pause === 'suspend' && (
              <Button variant="secondary" onClick={() => run(() => api.suspendScope(scope.tenantId, scope.id), 'Scope suspended', `${scope.slug} fails closed`)}>
                Suspend
              </Button>
            )}
            {/* Re-run provisioning. It changes no status: it re-delivers everything a
                provision delivers, including the vertical's own `onProvision` hook.
                Offered wherever a scope has a vertical and still has storage to repair;
                an archived or reaped one has nothing to provision INTO. */}
            {canReprovision(scope, eff) && (
              <Button
                variant="secondary"
                onClick={() =>
                  run(
                    () => api.reprovisionScope(scope.tenantId, scope.id),
                    'Provisioning re-run',
                    (answer) => reprovisionedDetail(scope.slug, answer),
                  )
                }
              >
                Re-run provisioning
              </Button>
            )}
            {refusal('backup', scope) === null && (
              <Button variant="secondary" disabled={busy} onClick={() => ask('backup')}>
                Back up now
              </Button>
            )}
            {refusal('restore', scope) === null && (
              <Button disabled={busy} onClick={() => ask('restore')}>
                Restore
              </Button>
            )}
            {refusal('delete', scope) === null && (
              <Button variant="danger" disabled={busy} onClick={() => ask('delete')}>
                Delete
              </Button>
            )}
            {refusal('erase', scope) === null && (
              <Button variant="danger" disabled={busy} onClick={() => setErasing(scope)}>
                Delete for good
              </Button>
            )}
            <Button variant="secondary" onClick={onBack}>
              All scopes
            </Button>
          </span>
        }
      >
        <KeyValue
          columns={4}
          items={[
            { label: 'Scope ID', value: scope.id, mono: true },
            { label: 'Tenant', value: tenants.get(scope.tenantId)?.name ?? '—' },
            { label: 'App', value: scope.vertical ?? '—', mono: true },
            {
              label: 'Hostnames',
              value:
                bound.length === 0 ? (
                  '— none bound'
                ) : (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <Badge status="info">Serving · {bound.length}</Badge>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
                      {bound[0]!.hostname}
                      {bound.length > 1 ? ` +${bound.length - 1}` : ''}
                    </span>
                  </span>
                ),
            },
            { label: 'Status', value: <Badge status={statusTone(eff)}>{statusLabel(eff)}</Badge> },
            { label: 'Kind', value: scope.kind, mono: true },
            { label: 'Storage shape', value: `Shape ${scope.storageShape}` },
            // Fixed at provisioning (K-7) — displayed, never editable.
            {
              label: 'Jurisdiction',
              value:
                scope.jurisdiction === 'global'
                  ? 'Global — unconstrained'
                  : `${scope.jurisdiction.toUpperCase()} — fixed at provisioning`,
            },
            { label: 'Schema', value: scope.schemaVersion, mono: true },
            ...(scope.migrationFailure
              ? [
                  {
                    label: 'Migration failed',
                    value: scope.migrationFailure.version,
                    mono: true,
                  },
                  {
                    label: 'Attempts',
                    value: String(scope.migrationFailure.attempts),
                    mono: true,
                  },
                ]
              : []),
            { label: 'Created', value: scope.createdAt.slice(0, 10), mono: true },
            // Only meaningful once archived; drives the auto-reap age (§4.4).
            ...(scope.archivedAt
              ? [{ label: 'Archived', value: scope.archivedAt.slice(0, 10), mono: true }]
              : []),
          ]}
        />
        {health?.roleProjectionEmpty && (
          <div style={{ margin: '12px 0 0', display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <Badge status="danger">Empty role projection</Badge>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-tertiary)', lineHeight: '18px' }}>
              This active scope serves traffic from a Durable Object whose <code>_substrat_roles</code>{' '}
              projection is empty — identity resolves but <strong>every permission check denies</strong>, so
              the app renders a no-access page (#321). Usually a scope stranded on a fresh serving script:
              re-project its roles, or run <code>substrat scope adopt-serving</code> if it never adopted.
            </p>
          </div>
        )}
        {health?.missingStores.length ? (
          <div style={{ margin: '12px 0 0', display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <Badge status="danger">Store never minted</Badge>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-tertiary)', lineHeight: '18px' }}>
              This app declares{' '}
              {health.missingStores.map((s, i) => (
                <span key={s.binding}>
                  {i > 0 ? ', ' : ''}
                  <code>{s.binding}</code> ({s.kind})
                </span>
              ))}{' '}
              as a per-tenant store, and this tenant has none. Per-tenant stores are minted in the
              tenant-creation lifecycle, so a tenant that <strong>predates the declaration</strong> never
              gets one and the app throws at first use (#825). Re-provision the scope to mint and
              bind them: <code>substrat scope provision {scope.id}</code>.
            </p>
          </div>
        ) : null}
        {scope.status === 'archived' && (
          <p style={{ margin: '12px 0 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
            Deleted{scope.archivedAt ? ` on ${sayDay(scope.archivedAt)}` : ''}. Nothing is erased yet: it can be restored{' '}
            {sayUntil(restorableUntil(scope, retention))}.
          </p>
        )}
        {eff === 'reaped' && (
          <p style={{ margin: '12px 0 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
            Deleted for good — this scope's storage is erased (§4.4) and it cannot be restored. The row stays for the
            audit trail and to keep its short name from being used again. The contents of a backup listed below can be put
            into another scope of the same app and tenant.
          </p>
        )}
        {scope.migrationFailure && (
          <p style={{ margin: '12px 0 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
            This scope failed closed and is serving nothing — the schema count above is
            what landed before <code>{scope.migrationFailure.version}</code> rolled back.
            Recovery is per-scope PITR plus a patched forward migration (kernel-design §5.3).
            Last attempt {scope.migrationFailure.lastAttemptAt.slice(0, 19).replace('T', ' ')}:{' '}
            {scope.migrationFailure.error}
          </p>
        )}
        {eff === 'suspended-via-tenant' && (
          <p style={{ margin: '12px 0 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
            Suspended by a tenant-wide cascade — unsuspend the tenant to release it; per-scope unsuspend is not offered.
          </p>
        )}
        {eff === 'provisioning' && (
          <p style={{ margin: '12px 0 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
            Still provisioning — it should settle into <code>active</code> on its own. If it
            has stalled (a failed migration or a dispatch gap can strand a scope here), Delete abandons
            it. Restore replays from the start.
          </p>
        )}
        {eff === 'archiving' && (
          <p style={{ margin: '12px 0 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
            Transient state — actions available when it settles.
          </p>
        )}
      </Card>

      <BackupsCard {...at} scope={scope} />

      {/* Where this scope physically lives. Every value here is a ref the console already
          knew; what it adds is the door — the script page carries the bindings and logs,
          the store links land on the exact database or bucket. Rendered whenever there is
          a ref to show, with or without links: on a control plane with no runtime
          configured (self-host) the same identifiers are still worth having in one place. */}
      {(boundRef || scopeStores.tenantStores.length > 0 || scopeStores.blobStores.length > 0) && (
        <Card
          title="Cloudflare"
          description={
            runtime
              ? `Account ${runtime.accountId} · dispatch namespace ${runtime.dispatchNamespace}`
              : 'No platform runtime configured — identifiers only, no dashboard links.'
          }
        >
          <KeyValue
            columns={2}
            items={[
              {
                label: 'Serving script',
                value: boundRef ? (
                  <RefLink href={dispatchScriptUrl(runtime, boundRef)}>{boundRef}</RefLink>
                ) : (
                  '— no script resolved'
                ),
              },
              {
                // There is no per-object page in the dashboard — a Durable Object is
                // addressed by a namespace (class × script) and found by NAME inside it.
                // So the value is the name, which is the scope id verbatim
                // (`SCOPE.idFromName(scopeId)`), and the link is the closest page that
                // exists: the namespace holding it, or the list when it cannot be resolved.
                label: scopeNamespace ? `Durable Object · ${scopeNamespace.className}` : 'Durable Object name',
                value: (
                  <RefLink
                    href={doNamespaceUrl(runtime, scopeNamespace?.id) ?? durableObjectsUrl(runtime)}
                  >
                    {scopeDoName(scope.id)}
                  </RefLink>
                ),
              },
              ...scopeStores.tenantStores.map((s) => ({
                label: `D1 · ${s.binding}`,
                value: <RefLink href={d1DatabaseUrl(runtime, s.ref)}>{s.ref}</RefLink>,
              })),
              ...scopeStores.blobStores.map((s) => ({
                label: `R2 · ${s.binding}`,
                value: <RefLink href={r2BucketUrl(runtime, s.ref)}>{s.ref}</RefLink>,
              })),
            ]}
          />
          <p style={{ margin: '12px 0 0', fontSize: 12.5, color: 'var(--text-tertiary)', lineHeight: '18px' }}>
            The scope's own tables live in that Durable Object, not in D1 — the databases
            above are the tenant-wide stores this scope's app declared (#301/#473), shared
            by every scope of this tenant running it. Neither is browsable from the dashboard:
            the scope's rows are reachable only through the admin-query surface (§5.4).
          </p>
        </Card>
      )}

      {/* The scope's own refusal log (K-35, #867). Placed here rather than in a fleet-wide
          view because a denial is scope-local by construction — it is written in the
          database of the scope whose operation was rolled back. Renders nothing when the
          log cannot be read (a scope with no reachable deployment has no log to show). */}
      <DenialLog api={api} scope={scope} />

      {/* The scope's link-share and claim-link directory (#1686): staff-only read, records
          only — never a secret, never a hash — and the revoke for a leaked link. */}
      <CapabilitiesCard api={api} scope={scope} onToast={onToast} />

      {/* The #1666 kill switch (#1675): one module's scheduled work, on or off, on
          THIS scope — pulled today by a curl on staff routes the console now fronts. */}
      <SchedulesCard api={api} scope={scope} onToast={onToast} />
      {/* #3474: the app's delivery-broker dead letter, metadata only — the plane strips content for staff. */}
      <BrokerDeadLettersCard api={api} scope={scope} onToast={onToast} />
      <PeersCard api={api} scope={scope} onToast={onToast} />
      {/* #1705 PR 3: cross-vertical edges into and out of this scope, with the replay lever. */}
      <EdgesCard api={api} scope={scope} onToast={onToast} />

      <ScopeActionDialog {...at} asked={asked} onClose={() => setAsked(null)} />
      <EraseScopeDialog {...at} scope={erasing} onClose={() => setErasing(null)} />
    </div>
  );
}
