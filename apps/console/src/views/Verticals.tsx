import { useMemo, useState } from 'react';
import type { Tenant, TenantId, Vertical, VerticalSource } from '@substrat-run/contracts';
import { Badge, Button, Card, Dialog, Input, RequestError, Select, Skeleton, SkeletonRegion, Table, Tabs, Tag, useRequest, valueOr } from '../components';
import type { TableColumn } from '../components';
import { walkAll } from '../lib/api';
import { SUBTABS } from '../lib/nav';
import type { Api } from '../lib/api';
import { MigrationProgressCard } from '../patterns/MigrationProgressCard';
import { VerticalDetail } from './VerticalDetail';

const NONE: Vertical[] = [];

/**
 * The vertical + version registry (orchestration.md §5.7) — where the two human
 * checkpoints live. This surface is the LIST: the registry of verticals, the publish
 * queue and provisioner requests as badges, and the one producer action a console can
 * own (Register). Opening a row routes to the full detail (`VerticalDetail`), where
 * admission, promotion, listing, retiring bound scopes, and deletion happen.
 */

export interface VerticalsProps {
  api: Api;
  tenants: Map<TenantId, Tenant>;
  /** The slug whose detail is open (App owns the URL); undefined = the list. */
  openSlug?: string;
  /** The tab to open on, from the search palette. */
  initialTab?: string;
  onOpen: (slug: string) => void;
  onBack: () => void;
  /** Jump to Operations → Failures pre-narrowed to one vertical (#559). */
  onOpenFailures: (slug: string) => void;
  onToast: (title: string, detail?: string, status?: 'success' | 'danger') => void;
}

export function Verticals({ api, tenants, openSlug, initialTab, onOpen, onBack, onOpenFailures, onToast }: VerticalsProps) {
  // The registry is small: walked to the end, like Tenants, Domains and App do, so search,
  // paging and the deep-link resolve all see every row. Held as a request (#3244): read as
  // a bare `[]`, a deep link drew the whole list saying "No verticals registered yet." until
  // the walk landed, and only then turned into the detail it was a link to. `reload` after a
  // mutation keeps the rows shown, so a flag flip re-resolves the detail without a flash.
  const registry = useRequest(() => walkAll((p) => api.listVerticals(p)), [api]);
  const verticals = valueOr(registry.state, NONE);
  // The re-read after a mutation (here or in the detail). Through `reload`, so it shares the
  // first read's order: two mutations in a row start two reads, and the older one landing last
  // must not bring back flags the newer one already moved. A failed refresh keeps the rows and
  // says so — the vertical just registered would otherwise stay missing with no word why.
  async function refresh() {
    const settled = await registry.reload();
    if (settled?.state === 'error') onToast('Failed to refresh apps', (settled.error as Error).message, 'danger');
  }
  const [q, setQ] = useState('');
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return verticals;
    return verticals.filter((v) => `${v.slug} ${v.name} ${v.source}`.toLowerCase().includes(needle));
  }, [verticals, q]);

  // The opened vertical, resolved from the walked registry.
  const resolved = useMemo(
    () => (openSlug ? verticals.find((v) => v.slug === openSlug) : undefined),
    [openSlug, verticals],
  );

  const [tab, setTab] = useState(initialTab ?? 'apps');
  const [showRegister, setShowRegister] = useState(false);
  const [reg, setReg] = useState<{ slug: string; name: string; source: VerticalSource }>({
    slug: '',
    name: '',
    source: 'builtin',
  });

  async function run(fn: () => Promise<unknown>, title: string, detail?: string) {
    try {
      await fn();
      void refresh();
      onToast(title, detail);
    } catch (e) {
      onToast('Refused', (e as Error).message, 'danger');
    }
  }

  const verticalColumns: TableColumn<Vertical>[] = [
    { header: 'Slug', render: (v) => <Tag mono>{v.slug}</Tag> },
    { header: 'Name', render: (v) => v.name },
    { header: 'Source', render: (v) => <Tag mono>{v.source}</Tag> },
    {
      // The publish queue lives here: a pending request is a builder waiting on staff, so
      // it must be visible from the list, not only after opening the row.
      header: 'Marketplace',
      render: (v) =>
        v.listed ? (
          <Badge status="success">listed</Badge>
        ) : v.publishRequestedAt ? (
          <Badge status="warning">publish requested {v.publishRequestedAt.slice(0, 10)}</Badge>
        ) : (
          <span style={{ color: 'var(--text-placeholder)', fontSize: 12.5 }}>private</span>
        ),
    },
    {
      header: 'Installs',
      render: (v) =>
        v.installsBlocked ? (
          <Badge status="danger">blocked</Badge>
        ) : (
          <span style={{ color: 'var(--text-placeholder)', fontSize: 12.5 }}>open</span>
        ),
    },
    {
      // The tenant-provisioner GRANT (#412/#444): platform authority a push can never
      // confer, so holding it must be visible from the list, like the publish queue. A
      // manifest-declared `provisions` without the grant is a pending REQUEST (#455) —
      // the same review shape as a publish request.
      header: 'Capability',
      render: (v) =>
        v.tenantProvisioner ? (
          <Badge status="warning">tenant provisioner</Badge>
        ) : v.provisions?.length ? (
          <Badge status="info">provisioner requested</Badge>
        ) : (
          <span style={{ color: 'var(--text-placeholder)', fontSize: 12.5 }}>—</span>
        ),
    },
    { header: 'Created', render: (v) => v.createdAt.slice(0, 10), mono: true, muted: true, width: 110 },
  ];

  // A deep link waits for the registry rather than flashing the list it is not a link to.
  if (openSlug && registry.state.state !== 'ok') {
    return registry.state.state === 'loading' ? (
      <SkeletonRegion label="Loading app…">
        <Card padding={16}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Skeleton w={180} h={16} />
            <Skeleton w={260} h={12} />
            <Skeleton w="100%" h={120} r={8} style={{ marginTop: 12 }} />
          </div>
        </Card>
      </SkeletonRegion>
    ) : (
      <Card>
        <RequestError what="the app registry" error={registry.state.error} onRetry={() => void registry.reload()} />
      </Card>
    );
  }

  // A resolved open slug routes to the full detail; App owns the URL, this owns the data.
  if (openSlug && resolved) {
    return (
      // Keyed by slug: another vertical is another page, with its own loading state and reads.
      <VerticalDetail
        key={resolved.slug}
        api={api}
        vertical={resolved}
        onBack={onBack}
        onChanged={() => void refresh()}
        onOpenFailures={onOpenFailures}
        onToast={onToast}
      />
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start' }}>
        <div style={{ flex: 1 }}>
          <h1 style={{ margin: 0, fontSize: 22, lineHeight: '29px', fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--text-primary)' }}>
            Apps
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-tertiary)' }}>
            The version registry. A push lands a version <em>pending</em>; admission and channel
            promotion are the two human checkpoints, and binding a scope needs an admitted version.
          </p>
        </div>
        <Button icon={<span>+</span>} onClick={() => setShowRegister(true)}>
          Register app
        </Button>
      </div>

      <Tabs
        value={tab}
        onChange={setTab}
        tabs={SUBTABS.verticals!}
      />

      {tab === 'migrations' && <MigrationProgressCard api={api} tenants={tenants} />}

      {tab === 'apps' && (
        <>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <Input
              ariaLabel="Search apps"
              placeholder="Search slug, name, or source…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              style={{ width: 320 }}
            />
            {q !== '' && (
              <Button variant="ghost" size="sm" onClick={() => setQ('')}>
                Clear filters
              </Button>
            )}
          </div>

          <Card padding={0}>
            {registry.state.state === 'error' ? (
              <RequestError what="the app registry" error={registry.state.error} onRetry={() => void registry.reload()} />
            ) : (
              <Table
                columns={verticalColumns}
                rows={filtered}
                paged
                resetKey={q}
                onRowClick={(v) => onOpen(v.slug)}
                emptyText={
                  registry.state.state === 'loading'
                    ? 'Loading apps…'
                    : verticals.length === 0
                      ? 'No apps registered yet.'
                      : 'No apps match this filter.'
                }
              />
            )}
          </Card>
        </>
      )}

      {/* Register a vertical — the only producer action on this surface; publishing a
          version needs digests from a build and stays with CI/CLI. */}
      <Dialog
        open={showRegister}
        title="Register an app"
        description="A slug a scope can be pinned to, and a display name."
        confirmLabel="Register"
        onConfirm={() =>
          void run(() => api.registerVertical(reg), 'Vertical registered', reg.slug).then(() => {
            setShowRegister(false);
            setReg({ slug: '', name: '', source: 'builtin' });
          })
        }
        onCancel={() => setShowRegister(false)}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Input label="Slug" mono placeholder="fsm" value={reg.slug} onChange={(e) => setReg({ ...reg, slug: e.target.value })} />
          <Input label="Name" placeholder="Field Service" value={reg.name} onChange={(e) => setReg({ ...reg, name: e.target.value })} />
          <Select
            label="Source"
            value={reg.source}
            onChange={(e) => setReg({ ...reg, source: e.target.value as VerticalSource })}
            options={[
              { value: 'builtin', label: 'builtin — one we ship' },
              { value: 'git', label: 'git — a customer repo' },
              { value: 'cli', label: 'cli — pushed from the CLI' },
            ]}
          />
        </div>
      </Dialog>
    </div>
  );
}
