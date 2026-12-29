import { compareNamed } from '../lib/name-order';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button, Input, RequestView, Segmented, Select, Skeleton as Sk, SkeletonRegion, Table, requestOk, skeletonPulse, type RequestState } from '@substrat-run/ui/wa';
import type { AppRow, Deployment, InstallStep } from '../lib/api';
import { uninstalledVerticals } from '../lib/app-objects';
import { verticalMeta } from '../lib/demo';
import { relativeTime } from '../lib/format';
import { Ic } from '../lib/icons';
import { deleteUnfinished } from '../lib/fleet-rows';
import { AppCard, type AppCardData } from '../components/AppCard';
import { FleetHealth } from './FleetHealth';
import { Page } from '../components/layout';
import { MonoTag, PageTitle, Pill, card } from '../components/ui';
import { isPlainClick, teamPath } from '../lib/router';

/** A normal install completes in seconds; past this, a `provisioning` row is STUCK (#424). */
const STALL_AFTER_MS = 2 * 60 * 1000;

/** AppRow → the shape AppCard/list rows render. Version is unknown from the row today. */
export function toCard(a: AppRow): AppCardData & { scopeId: string } {
  const m = verticalMeta(a.vertical_slug);
  return {
    scopeId: a.app_scope_id,
    name: a.name,
    verticalLabel: m.label,
    version: '',
    status: a.status,
    ...(deleteUnfinished(a) ? { deleting: true } : {}),
    host: deleteUnfinished(a) ? null : a.hostname,
    updated: relativeTime(a.created_at),
    accent: m.accent,
    stalled: a.status === 'provisioning' && Date.now() - Date.parse(a.created_at) > STALL_AFTER_MS,
  };
}

/** `health` is the redesign's fleet table (#1767) and the default; `grid` keeps the cards. */
type Mode = 'health' | 'grid';

/** No pushed apps: the list with nothing of the team's own to add. */
const NO_VERTICALS = requestOk<Deployment[]>([]);

/**
 * Apps (screens 1d, 1e, 1f; D-83 step 1, #3530) — the one list of the team's apps. It used to
 * be two pages, Apps for installs and Verticals for the software the team pushes; an app is
 * one object now, so both are here: every install (the fleet table or the cards), then the
 * team's own apps that have no install here yet, then the ways an app comes from code.
 *
 * Loading → the skeleton (never the empty state: flashing "Create your first app" at
 * someone who HAS apps reads as data loss); nothing installed and nothing pushed → the
 * onboarding state; otherwise the grid or list, filtered by search + status.
 */
export function Apps({
  teamId,
  apps,
  loading,
  onCreate,
  onOpen,
  onRetry,
  onResume,
  loadSteps,
  hasMore,
  loadingMore,
  onLoadMore,
  verticals = NO_VERTICALS,
  onRetryVerticals,
  onOpenVertical,
  fromCode,
  approvals,
}: {
  teamId: string;
  apps: AppRow[];
  loading?: boolean;
  onCreate: () => void;
  onOpen: (scopeId: string) => void;
  onRetry: (scopeId: string) => void;
  onResume?: (scopeId: string) => void;
  /** Loader for one app's install step record (#424) — threaded to the cards. */
  loadSteps?: (scopeId: string) => Promise<InstallStep[]>;
  /** Older apps exist beyond the loaded page window (a non-null nextCursor). */
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  /** The apps this team pushes — a request (#3244): "nothing of yours" waits for an answer. */
  verticals?: RequestState<Deployment[]>;
  onRetryVerticals?: () => void;
  /** Open one of the team's own apps across its installs (`/verticals/<slug>`). */
  onOpenVertical?: (slug: string) => void;
  /** The add-from-code section (repo import, CLI push), drawn at the foot of the list. */
  fromCode?: ReactNode;
  /** Plugins built in the studio that wait for the team's owner (D-94), drawn above the list. */
  approvals?: ReactNode;
}) {
  const [mode, setMode] = useState<Mode>('health');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('All statuses');

  const cards = useMemo(() => apps.map(toCard).sort(compareNamed), [apps]);
  const filtered = useMemo(
    () =>
      cards.filter((c) => {
        if (q && !c.name.toLowerCase().includes(q.toLowerCase())) return false;
        if (status !== 'All statuses' && c.status !== status.toLowerCase()) return false;
        return true;
      }),
    [cards, q, status],
  );

  // The table claims one row per app, in name order across the WHOLE fleet, and the
  // list arrives a page (20) at a time, newest first. So while it is shown the pages are
  // walked to exhaustion, the way App.tsx walks them for the team views; the grid keeps
  // its "Load more". Keyed on the row count, not on `loadingMore`: a page that lands
  // re-runs this, and a page that fails changes no count, so it stops rather than retries
  // in a loop — leaving the button below as the way to try again.
  const walking = (mode === 'health' || q !== '' || status !== 'All statuses') && !!hasMore && !!onLoadMore;
  useEffect(() => {
    if (walking && !loadingMore) onLoadMore!();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above
  }, [walking, apps.length]);

  // The team's own apps with no install here. Only answerable over the whole install list.
  const ownSection = !hasMore && (
    <OwnApps verticals={verticals} installs={apps} onRetry={onRetryVerticals ?? (() => {})} onOpen={onOpenVertical ?? (() => {})} />
  );

  if (loading) return <AppsSkeleton />;
  if (apps.length === 0) {
    // Nothing installed is the first run only if nothing is pushed either; until the pushed
    // list answers it is not known, so the skeleton stays rather than flashing onboarding.
    if (verticals.state === 'loading') return <AppsSkeleton />;
    if (verticals.state === 'ok' && verticals.value.length === 0) {
      return (
        <>
          <Onboarding onCreate={onCreate} />
          {fromCode && <Page>{fromCode}</Page>}
        </>
      );
    }
    return (
      <Page style={{ gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 16 }}>
          <PageTitle title="Apps" subtitle="Nothing is installed in this team yet. Your own apps are below — create an app from one to give it data and a hostname." />
          <div style={{ flex: 1 }} />
          <span className="apps-create"><Button icon={<Ic name="plus" />} onClick={onCreate}><span className="apps-create-label">Create App</span></Button></span>
        </div>
        {approvals}
        {ownSection}
        {fromCode}
      </Page>
    );
  }

  return (
    <Page style={{ gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 16 }}>
        <PageTitle title="Apps" subtitle={mode === 'health' ? 'Fleet health · one row per app, ordered by name. Open a row for its traffic, versions and releases, data and settings.' : 'The tools your team runs and builds — each app is its own isolated scope.'} />
        <div style={{ flex: 1 }} />
        <span className="apps-create"><Button icon={<Ic name="plus" />} onClick={onCreate}><span className="apps-create-label">Create App</span></Button></span>
      </div>

      {approvals}

      <div className="apps-toolbar" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <Input placeholder="Search apps…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 260 }} />
        <Select options={['All statuses', 'Active', 'Provisioning', 'Failed']} value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 150 }} />
        <div style={{ flex: 1 }} />
        <Segmented
          label="View"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'health', title: 'Health table', label: <Ic name="list" size={14} /> },
            { value: 'grid', title: 'Grid view', label: <Ic name="grid" size={14} /> },
          ]}
        />
      </div>

      {filtered.length === 0 && !hasMore ? (
        <div style={{ ...card, padding: 24, textAlign: 'center' }}>
          <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>No apps match these filters</div>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 6 }}>Try a different search or status.</div>
          <Button variant="secondary" onClick={() => { setQ(''); setStatus('All statuses'); }} style={{ marginTop: 16 }}>Clear filters</Button>
        </div>
      ) : mode === 'grid' ? (
        <div className="apps-grid" style={{ display: 'grid', gap: 16 }}>
          {filtered.map((c) => (
            <AppCard
              key={c.scopeId}
              app={c}
              onOpen={() => onOpen(c.scopeId)}
              onRetry={() => onRetry(c.scopeId)}
              onResume={() => onResume?.(c.scopeId)}
              loadSteps={loadSteps ? () => loadSteps(c.scopeId) : undefined}
            />
          ))}
        </div>
      ) : (
        // The search box and status filter narrow the table as they narrow the cards.
        <>
          <FleetHealth apps={apps.filter((a) => filtered.some((c) => c.scopeId === a.app_scope_id))} onOpen={onOpen} onRetry={onRetry} />
          {walking && (
            <span role="status" style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
              Loading the rest of the fleet — {apps.length} apps so far, ordered among themselves.
            </span>
          )}
        </>
      )}

      {hasMore && onLoadMore && (
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <Button variant="secondary" onClick={onLoadMore} disabled={loadingMore}>
            {loadingMore ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}

      {ownSection}
      {fromCode}
    </Page>
  );
}

/**
 * The team's own apps that are not installed in this team: pushed, with versions and a
 * promotion history, and no data here. Each opens the app across its installs, which is the
 * page the Verticals list opened. A team's own app that IS installed here is its install's
 * row above, and its versions are on that install's Deployments tab.
 */
export function OwnApps({
  verticals,
  installs,
  onRetry,
  onOpen,
}: {
  verticals: RequestState<Deployment[]>;
  installs: readonly AppRow[];
  onRetry: () => void;
  onOpen: (slug: string) => void;
}) {
  return (
    <RequestView
      state={verticals}
      what="this team's own apps"
      onRetry={onRetry}
      errorStyle={{ ...card }}
      skeleton={<SkeletonRegion label="Loading your apps…"><Sk w="100%" h={88} r={12} /></SkeletonRegion>}
      empty={
        <div style={{ padding: '8px 0', color: 'var(--text-tertiary)', fontSize: 13 }}>
          Nothing pushed yet — import a repository or push from your terminal below.
        </div>
      }
    >
      {(all) => {
        const rows = uninstalledVerticals(installs, all);
        if (rows.length === 0) return null;
        return (
          <div style={{ display: 'grid', gap: 8 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>Not installed here</h3>
            <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Apps your team pushes that have no install in this team: their versions, promotion and installs elsewhere.</div>
            <div style={{ ...card, overflow: 'hidden' }}>
              <Table
                label="Your apps not installed here"
                rows={rows}
                rowKey={(d) => d.slug}
                columns={[
                  {
                    header: 'App',
                    render: (d) => (
                      <a
                        href={teamPath(`/verticals/${encodeURIComponent(d.slug)}`)}
                        onClick={(e) => {
                          if (!isPlainClick(e)) return;
                          e.preventDefault();
                          onOpen(d.slug);
                        }}
                        style={{ fontWeight: 500, color: 'var(--text-primary)' }}
                      >
                        {d.name}
                      </a>
                    ),
                  },
                  { header: 'Slug', render: (d) => <MonoTag>{d.displaySlug}</MonoTag> },
                  { header: 'Visibility', render: (d) => <Pill kind={d.listed ? 'success' : 'neutral'}>{d.listed ? 'Published' : 'Private'}</Pill> },
                  {
                    header: 'Production',
                    render: (d) => {
                      const prod = d.channels.find((c) => c.channel === 'prod');
                      return prod ? (
                        <MonoTag>{d.versions.find((v) => v.id === prod.versionId)?.version ?? prod.versionId}</MonoTag>
                      ) : (
                        <span style={{ color: 'var(--text-tertiary)', fontSize: 12.5 }}>not in production</span>
                      );
                    },
                  },
                  {
                    header: 'Last push',
                    render: (d) => <span style={{ color: 'var(--text-tertiary)', fontSize: 12.5 }}>{d.versions[0] ? relativeTime(d.versions[0].createdAt) : '—'}</span>,
                  },
                ]}
              />
            </div>
          </div>
        );
      }}
    </RequestView>
  );
}

/**
 * The loading Overview — same geometry as the loaded page (title row, toolbar,
 * 3-column card grid) so nothing jumps when data lands. Cards pulse with a small
 * stagger; borders stay static so the layout reads as settled, not busy.
 */
function AppsSkeleton() {
  return (
    <Page>
      <SkeletonRegion label="Loading apps…" pulse={false} style={{ display: 'contents' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <Sk w={92} h={22} />
            <Sk w={330} h={12} />
          </div>
          <div style={{ flex: 1 }} />
          <Sk w={112} h={32} r={8} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Sk w={260} h={32} r={8} />
          <Sk w={150} h={32} r={8} />
          <div style={{ flex: 1 }} />
          <Sk w={62} h={30} />
        </div>
        <div className="apps-grid" style={{ display: 'grid', gap: 16 }}>
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} style={{ background: 'var(--surface-card)', border: '1px solid var(--border-default)', borderRadius: 12, padding: 16, boxShadow: 'var(--shadow-sm)' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, ...skeletonPulse(i * 120) }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Sk w={8} h={8} r={4} />
                  <Sk w="55%" h={14} />
                </div>
                <Sk w="40%" h={11} style={{ marginLeft: 16 }} />
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10, minHeight: 22 }}>
                  <Sk w={64} h={20} r={999} />
                  <Sk w="45%" h={11} />
                </div>
                <div style={{ borderTop: '1px solid var(--border-subtle)', marginTop: 10, paddingTop: 8 }}>
                  <Sk w={96} h={10} />
                </div>
              </div>
            </div>
          ))}
        </div>
      </SkeletonRegion>
    </Page>
  );
}

/** The empty Overview / onboarding (screen 1d). */
export function Onboarding({ onCreate }: { onCreate: () => void }) {
  const steps = [
    { n: 1, label: 'Create an app', here: true },
    { n: 2, label: 'Invite your team', href: teamPath('/team') },
    { n: 3, label: 'Connect a domain', href: teamPath('/domains') },
  ];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 28, minHeight: 'calc(100vh - 56px)', padding: 24 }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, textAlign: 'center' }}>
        <span style={{ width: 48, height: 48, borderRadius: 12, background: 'var(--surface-brand-subtle)', color: 'var(--brand-600)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
          <Ic name="sparkles" size={22} />
        </span>
        <div style={{ fontSize: 18, fontWeight: 600, color: 'var(--text-primary)' }}>Create your first app</div>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)', maxWidth: 380, lineHeight: 1.5 }}>
          Apps are the tools your team uses — pick one from the catalog to get started.
        </div>
        <Button icon={<Ic name="plus" />} onClick={onCreate}>Create App</Button>
      </div>
      <div style={{ width: 420, maxWidth: '100%', ...card, padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 11, fontWeight: 500, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>Getting started</div>
        {steps.map((s) => (
          <div key={s.n} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, color: s.here ? 'var(--text-primary)' : 'var(--text-secondary)', fontWeight: s.here ? 500 : 400 }}>
            <span style={{ width: 20, height: 20, borderRadius: '50%', background: s.here ? 'var(--brand-600)' : 'transparent', border: s.here ? 'none' : '1px solid var(--border-strong)', color: s.here ? '#fff' : 'var(--text-tertiary)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 600, boxSizing: 'border-box' }}>{s.n}</span>
            {s.href ? <a href={s.href} style={{ color: 'var(--text-link)', textDecoration: 'underline' }}>{s.label}</a> : s.label}
            {s.here && <><span style={{ flex: 1 }} /><span style={{ fontSize: 12, color: 'var(--text-brand)', fontWeight: 500 }}>You are here</span></>}
          </div>
        ))}
      </div>
    </div>
  );
}
