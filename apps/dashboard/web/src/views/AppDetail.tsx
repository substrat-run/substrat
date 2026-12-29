import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppearance } from '@substrat-run/ui/use-appearance';
import { deleteUnfinished } from '../lib/fleet-rows';
import { Button, Checkbox, Dialog, Dropdown, IconButton, Input, Select, Switch, Table, Tabs, Textarea, type TableColumn } from '@substrat-run/ui/wa';
import { ApiError as TeamApiError } from '../lib/api.generated';
import { api, teamApi, isApiError, type FieldCoverageView, type AppRow, type AppDeployments, type AppEvent, type AppAuthChoice, type AppAuthView, type OutsideClientsView, type AppHostnameRow, type AppHostnamesView, type AppEnvironmentRow, type DeclaredSurface, type AppModelView, type AppPermissionsView, type AppScope, type AssetEntry, type DeployAssets, type Deployment, type DeploymentVersion, type DumpTable, type DumpStore, type MigrationBookmark, type PermissionRegistry, type PermissionRegistryEntry, type ScopeTable, type ScopeTablePage, type ScopeQueryResult, type AppEnvView, type SnapshotRow, type VerticalPreview, type OwnerSeatView, type OwnerClaimLinkView, type EmittedLifecycle, type AppMembersView, type MemberInviteView, type AuditedAnswerView } from '../lib/api';
import { downloadAppExport } from '../lib/export-download';
import { connectorNote, delegationNote, diffRegistries, grantShapeHolderNotes, hasRegistryChange, issuerScopeNote, offerNote, RESERVED_KEY_MARK, reservationNote, roleHolderNote, scopeTypeNote } from '../lib/registry-diff';
import { timelineTargets, type TimelineTarget } from '../lib/history';
import { readOwnerSeat, visitTarget } from '../lib/owner-seat';
import { identitySummary, signInSetupFromViews } from '../lib/sign-in-setup';
import { verticalMeta, APP_TABS, MOCK_SIGN_IN_ENV, MOCK_SCOPE_TABLES, MOCK_SCOPE_TABLE_PAGES, MOCK_APP_ENV, MOCK_APP_SCOPES } from '../lib/demo';
import { MOCK_TIMELINE_TARGETS } from '../lib/mock-timeline';
import { DEV_MOCK, MOCK_APP_ENVIRONMENTS, MOCK_APP_HOSTNAMES, MOCK_APP_MODEL, MOCK_APP_PERMISSIONS, MOCK_DEPLOYMENTS, MOCK_SNAPSHOTS } from '../lib/mock';
import { act, answered, reads, useLive } from '../lib/live';
import { updatePlacement, withWalked, type Walked } from '../lib/release-ledger';
import { renderModelHtml } from '@substrat-run/model-view';
import { isPrereleaseVersion, oidcCallbackUrl } from '@substrat-run/contracts';
import { relativeTime, shortDate, shortId, untilTime } from '../lib/format';
import { Ic } from '../lib/icons';
import { Page } from '../components/layout';
import { card, CopyButton, Eyebrow, HonestyBanner, MonoTag, OriginTag, Pill, RowActions } from '../components/ui';
import { AppIntegrations } from './Integrations';
import { teamPath, navigate, obsPath } from '../lib/router';
import { DnsRecords } from './Domains';
import { ReleaseComparisonCard, ReleasesCard, SchemaHistoryCard, useLedger, type ComparisonTarget } from './ReleaseCards';
import { ReleaseNoticeCard } from './ReleaseNoticeCard';
import type { AppMoveReview } from '../lib/api';
import { AppPeers } from './AppPeers';
import { AppEdges } from './AppEdges';
import { AppSchedulesCard } from './AppSchedulesCard';
import { AppDeadLetters } from './AppDeadLetters';
import { AppDeliveryQueue } from './AppDeliveryQueue';
import { TenantLogs } from './ObservabilityPanels';
import { AppHeader } from './AppHeader';
import { PRODUCTION_ENVIRONMENT, environmentLabel, shownEnvironment, type ShownEnvironment } from '../lib/app-objects';
import { OwnerPanels } from './Verticals';
import { EntityTimeline } from './EventHistory';
import { RequestSlideOver } from './RequestSlideOver';
import { TraceSlideOver } from './TraceSlideOver';
import { closeRecordInUrl, closeRequestInUrl, closeTraceInUrl, useRecordInUrl, useRequestInUrl, useTraceInUrl } from '../lib/request-url';
import { RecordPanel } from './RecordPanel';
import { useTenantMetrics } from '../lib/use-tenant-metrics';
import { useAppSchedules, type SchedulesState } from '../lib/use-app-schedules';
import { brokenAppLines, sendWithExportBreakAck, type BrokenApp } from '../lib/bind-ack';
import { AppTraffic } from './AppTraffic';
import { FieldReads } from './FieldReads';
import { ModelSettingPicker } from './ModelSettingPicker';
import { EnvImport, type EnvEntry } from './EnvImport';

/**
 * App detail (screens 1i, 1j, 1k, 1l). The header and the Overview tab render REAL
 * fields from the app row; screens the platform does not back yet run on demo data
 * behind the design's honesty framing. The tab bar is four nouns (#1447) — Overview,
 * Deployments, Data, Settings — and everything else is a SECTION of one of them, so a
 * new feature lands beside its readers instead of adding a tab.
 */

/** Old tab URLs → their new home, so bookmarks and in-flight links keep working. */
// A Map, not an object literal: the tab is the URL path, so `constructor` must not find Object's.
const TAB_ALIASES = new Map([
  ['snapshots', 'data/previews'],
  ['previews', 'data/previews'],
  ['model', 'data/schema'],
  ['permissions', 'settings/permissions'],
  ['env', 'settings/environment'],
  ['domains', 'settings/domains'],
  ['integrations', 'settings/integrations'],
]);

/** A tab path with an old URL's alias resolved: `main` or `main/sub`. */
export const resolveTab = (tab: string): string => TAB_ALIASES.get(tab) ?? tab;

/** One visitable public URL — a surface the app fronts (K-26), or the lone default. */
type SurfaceUrl = { surface: string | null; label: string | null; hostname: string };

/**
 * One visitable URL per surface the app fronts (K-26): a vertical can serve several
 * surfaces, each with its own canonical hostname. Prefers the full binding set — each
 * surface's canonical active hostname — and falls back to the app row's single default
 * hostname while that's loading / when the endpoint isn't backed. The default surface
 * sorts first (it's the primary "Visit" target); the rest follow the vertical's declared
 * surface order.
 */
/**
 * The version this app's scope runs, or `null` when it names none. A scope on a serving script runs
 * what the script runs, and its bound version is only a pointer, which stays ahead when prod moves
 * back. `runningVersionId` is that; a server older than the field sends only the pointer.
 */
function runningPinOf(dep: AppDeployments): string | null {
  return dep.runningVersionId !== undefined ? dep.runningVersionId : dep.boundVersionId;
}

function deriveSurfaceUrls(hostnames: AppHostnamesView | null, fallbackHostname: string | null): SurfaceUrl[] {
  const active = (hostnames?.bindings ?? []).filter((b) => b.status === 'active');
  if (hostnames && active.length > 0) {
    const bySurface = new Map<string, AppHostnameRow[]>();
    for (const b of active) bySurface.set(b.surface, [...(bySurface.get(b.surface) ?? []), b]);
    const labelOf = (name: string) => hostnames.surfaces.find((s) => s.name === name)?.label ?? null;
    const defaultSurface = hostnames.bindings.find((b) => b.hostname === hostnames.defaultHostname)?.surface;
    const order = (name: string) => {
      if (name === defaultSurface) return -1;
      const i = hostnames.surfaces.findIndex((s) => s.name === name);
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    return [...bySurface.entries()]
      .sort(([a], [b]) => order(a) - order(b))
      .map(([name, list]) => ({
        surface: name as string | null,
        label: labelOf(name),
        hostname: (list.find((b) => b.canonical) ?? list[0]!).hostname,
      }));
  }
  return fallbackHostname ? [{ surface: null, label: null, hostname: fallbackHostname }] : [];
}

/**
 * The header's "Visit" control: a plain button for a single-surface app, a dropdown of
 * every surface's public URL when the vertical fronts more than one.
 *
 * Visiting the app's own surface goes through a claim link while its owner seat needs one
 * (#3723, `visitTarget`): an older app never reserves the seat for the installer, so after its
 * first-sign-in window a plain sign-in meets a 401 and nothing says why. The tab is opened at the
 * click, which a popup blocker allows, and pointed at the link or the app once that is decided.
 */
function VisitControl({ surfaces, teamId, scopeId, canClaim }: { surfaces: SurfaceUrl[]; teamId: string; scopeId: string; canClaim: boolean }) {
  const visit = (s: SurfaceUrl) => {
    const appUrl = `https://${s.hostname}`;
    // A claim link opens on the app surface's canonical hostname, so only that surface goes through one.
    const appSurface = s.surface === null || s.surface === 'app';
    const tab = appSurface && canClaim && !DEV_MOCK ? window.open('', '_blank') : null;
    if (!tab) {
      window.open(appUrl, '_blank');
      return;
    }
    tab.opener = null;
    void visitTarget(appUrl, {
      canClaim,
      readSeat: () => teamApi(teamId).appOwnerSeat({ scopeId }),
      mint: () => teamApi(teamId).appOwnerClaim({ scopeId }),
    }).then((url) => {
      tab.location.href = url;
    });
  };
  if (surfaces.length === 0) return null;
  if (surfaces.length === 1) {
    const only = surfaces[0]!;
    return <Button size="sm" onClick={() => visit(only)}>Visit ↗</Button>;
  }
  return (
    <Dropdown
      trigger={<Button size="sm" slot="trigger">Visit ▾</Button>}
      placement="bottom-end"
      items={surfaces.map((s) => ({
        value: s.hostname,
        label: (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 200 }}>
            <span style={{ fontSize: 13, color: 'var(--text-primary)' }}>{s.label ?? s.surface}</span>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: 'var(--text-tertiary)', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{s.hostname}</span>
          </div>
        ),
        details: <Ic name="external" size={12} />,
      }))}
      onSelect={(hostname) => {
        const s = surfaces.find((x) => x.hostname === hostname);
        if (s) visit(s);
      }}
    />
  );
}

export function AppDetail({
  teamId,
  app,
  tab,
  onTab,
  environment = null,
  onEnvironment,
  onDeleted,
  authServers = [],
  teamApps = [],
  canRestore,
  canManageApp,
  ownedVertical,
  promoting = false,
  onPromote,
}: {
  /** The team the tab is on — hostname calls name it in their URL (#2170). */
  teamId: string;
  app: AppRow;
  tab: string;
  onTab: (t: string) => void;
  /**
   * The environment the page's address names (D-83, #3648), or null for production, which is
   * every link written before environments had a place here.
   */
  environment?: string | null;
  /** Show another environment: production is `prod`, and its address names none. */
  onEnvironment?: (name: string) => void;
  onDeleted: (opts?: { exportOffered: boolean }) => Promise<'export-first' | undefined> | void;
  /** The team's active Auth Server apps — offered as issuers on the Settings Identity card. */
  authServers?: AppRow[];
  /** #2192: the team's app scope ids — where a related request in another app may be opened. */
  teamApps?: readonly string[];
  /** #2573: whether to draw Import — a team owner's or admin's act. A hint; the server refuses. */
  canRestore: boolean;
  /** Whether to draw version changes and Back out; the server checks dashboard:provision-app. */
  canManageApp: boolean;
  /**
   * The vertical this install runs, when this team pushes it (#3530): its owner sees the
   * app's versions and promotes them from the Deployments tab. Absent for an install of
   * somebody else's listed app, whose page carries nothing of the publisher's.
   */
  ownedVertical?: Deployment;
  promoting?: boolean;
  /** Promote a version of this app to prod — the checkpointed promote the app page has always made. */
  onPromote?: (versionId: string) => Promise<void>;
}) {
  const meta = verticalMeta(app.vertical_slug);
  const steps = useLive(app.status === 'provisioning' ? reads.getAppInstallSteps({ scopeId: app.app_scope_id }) : undefined);
  const attention = steps.data?.find((step) => step.status === 'failed')?.last_error;
  const deleting = deleteUnfinished(app);
  const statusKind = app.status === 'provisioning' ? 'info' : app.status === 'failed' ? 'danger' : 'success';
  const statusLabel = app.status === 'provisioning' ? 'Provisioning' : deleting ? 'Deletion not finished' : app.status === 'failed' ? 'Failed' : 'Active';
  const [main, sub] = resolveTab(tab).split('/');

  // The app's surface hostnames (K-26): the header's Visit control and the Overview
  // Production card both list a URL per surface, so the fetch lives here — one source,
  // shared down. Null while loading / when the endpoint isn't backed → the derivation
  // falls back to the app row's single default hostname.
  const [hostnames, setHostnames] = useState<AppHostnamesView | null>(null);
  useEffect(() => {
    if (DEV_MOCK) {
      setHostnames(MOCK_APP_HOSTNAMES);
      return;
    }
    let live = true;
    setHostnames(null);
    teamApi(teamId)
      .listAppHostnames({ scopeId: app.app_scope_id })
      .then((v) => live && setHostnames(v))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id]);
  const surfaceUrls = deriveSurfaceUrls(hostnames, app.hostname);

  // D-83 (#3648): the app's environments, for the switcher and for the views that take one.
  // `undefined` while reading, `null` when the read failed.
  const [environments, setEnvironments] = useState<AppEnvironmentRow[] | null | undefined>(undefined);
  useEffect(() => {
    if (DEV_MOCK) {
      setEnvironments(MOCK_APP_ENVIRONMENTS(app.app_scope_id, app.hostname));
      return;
    }
    let live = true;
    setEnvironments(undefined);
    teamApi(teamId)
      .listAppEnvironments({ scopeId: app.app_scope_id })
      .then((v) => live && setEnvironments(v))
      .catch(() => live && setEnvironments(null));
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id, app.hostname]);
  const shown = shownEnvironment(environment, environments);
  const showProduction = () => onEnvironment?.(PRODUCTION_ENVIRONMENT);
  // #3530: the page's row is the one copy of an environment's settings. Each successful write is
  // applied to it key by key, to whatever the rows hold when it lands, so a write the tab started
  // before it was closed and opened again is kept, and a later one never drops it.
  const onEnvironmentSetting = (name: string, key: string, value: string | null, secret?: boolean) =>
    setEnvironments((rows) => rows?.map((e) => (e.name === name ? { ...e, ...withSetting(e, key, value, secret) } : e)) ?? rows);
  // #1916: a request opened from a record's timeline (Data tab) is part of the address, as
  // on the Observability pages — linkable, kept on reload, closed by Back.
  const openRequest = useRequestInUrl();
  // #1921: a record opened by its address — the ⌘K overlay's pasted id, or a shared link.
  const openRecord = useRecordInUrl();
  // #3628: a trace followed from that request stacks over it.
  const openTrace = useTraceInUrl();

  return (
    <Page style={{ gap: 16 }}>
      {openRecord && (
        <RecordPanel
          teamId={teamId}
          key={`${openRecord.entityType}:${openRecord.entityId}`}
          scopeId={openRecord.scopeId ?? app.app_scope_id}
          entityType={openRecord.entityType}
          entityId={openRecord.entityId}
          onClose={closeRecordInUrl}
        />
      )}
      {openRequest && (
        <RequestSlideOver
          key={openRequest.invocationId}
          teamId={teamId}
          scopeId={openRequest.scopeId ?? app.app_scope_id}
          invocationId={openRequest.invocationId}
          atMs={openRequest.atMs}
          onClose={closeRequestInUrl}
          teamApps={teamApps}
        />
      )}
      {openTrace && (
        <TraceSlideOver key={openTrace.traceId} teamId={teamId} traceId={openTrace.traceId} atMs={openTrace.atMs} onClose={closeTraceInUrl} teamApps={teamApps} />
      )}
      <AppHeader
        teamId={teamId}
        app={app}
        statusKind={statusKind}
        statusLabel={statusLabel}
        actions={shown.kind === 'production' && !deleting ? <VisitControl surfaces={surfaceUrls} teamId={teamId} scopeId={app.app_scope_id} canClaim={canRestore} /> : undefined}
        environments={environments}
        shownEnvironment={shown.kind === 'production' ? PRODUCTION_ENVIRONMENT : shown.name}
        onEnvironment={(name) => onEnvironment?.(name)}
      />

      {attention && <div role="alert">Installation needs attention. {attention}</div>}
      {deleting && <div role="alert">The app is offline and its deletion did not finish. Press Delete in Settings to finish it.</div>}
      {app.status === 'failed' && !deleting && (
        <div role="alert">Installation needs attention. Check the provision step in Activity before retrying.</div>
      )}

      <Tabs
        tabs={APP_TABS.map((t) => ({ value: t.value, label: t.label, ...(t.count !== undefined ? { count: t.count } : {}) }))}
        value={main}
        onChange={onTab}
      />

      {shown.kind !== 'production' && <EnvironmentTab shown={shown} main={main ?? 'overview'} sub={sub} teamId={teamId} app={app} onTab={onTab} canRestore={canRestore} onProduction={showProduction} onSetting={onEnvironmentSetting} />}
      {shown.kind === 'production' && main === 'overview' && <Overview teamId={teamId} app={app} meta={meta} statusKind={statusKind} statusLabel={statusLabel} surfaceUrls={surfaceUrls} canClaimOwnerSeat={canRestore} />}
      {shown.kind === 'production' && main === 'data' && (
        <Data
          teamId={teamId}
          app={app}
          section={sub === 'logs' ? 'tables' : (sub ?? 'tables')}
          onSection={(s) => onTab(s === 'tables' ? 'data' : `data/${s}`)}
          canRestore={canRestore}
        />
      )}
      {shown.kind === 'production' && main === 'deployments' && <Deployments teamId={teamId} app={app} canManageApp={canManageApp} ownedVertical={ownedVertical} promoting={promoting} onPromote={onPromote} />}
      {shown.kind === 'production' && main === 'settings' && (
        <Settings
          teamId={teamId}
          app={app}
          section={sub ?? 'general'}
          onSection={(s) => onTab(s === 'general' ? 'settings' : `settings/${s}`)}
          onDeleted={onDeleted}
          authServers={authServers}
          canManageApp={canManageApp}
        />
      )}
    </Page>
  );
}

/**
 * A named environment's page (D-83, #3648). The four tabs stay four, and each says what it shows
 * of the environment: Overview is its record, Deployments the version it runs, Data its tables and
 * its broker's dead letter, read through its own scope. What is production's install alone (its
 * settings, its exports, its previews, its traffic) is not shown under the environment's name:
 * the section says so and offers production.
 */
function EnvironmentTab({
  shown, main, sub, teamId, app, onTab, canRestore, onProduction, onSetting,
}: {
  shown: Exclude<ShownEnvironment<AppEnvironmentRow>, { kind: 'production' }>;
  main: string;
  sub: string | undefined;
  teamId: string;
  app: AppRow;
  onTab: (t: string) => void;
  canRestore: boolean;
  onProduction: () => void;
  onSetting: (name: string, key: string, value: string | null, secret?: boolean) => void;
}) {
  if (shown.kind === 'loading') return <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Reading {app.name}’s environments…</div>;
  if (shown.kind === 'missing') {
    return (
      <div data-environment-missing={shown.name} style={{ ...card, padding: 20, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, color: 'var(--text-primary)', flex: 1, minWidth: 240 }}>
          {app.name} has no environment named <MonoTag>{shown.name}</MonoTag> that this team can see, so nothing is shown under that name.
        </span>
        <Button size="sm" variant="secondary" onClick={onProduction}>Show production</Button>
      </div>
    );
  }
  const env = shown.env;
  if (main === 'overview') return <EnvironmentOverview app={app} env={env} />;
  if (main === 'deployments') return <EnvironmentVersion env={env} />;
  if (main === 'data') {
    return (
      <Data
        teamId={teamId}
        app={app}
        section={sub ?? 'tables'}
        onSection={(s) => onTab(s === 'tables' ? 'data' : `data/${s}`)}
        canRestore={canRestore}
        environment={{ name: env.name, scopeId: env.scopeId, onProduction }}
      />
    );
  }
  if (main === 'settings' && (sub === undefined || sub === 'environment')) {
    return <EnvironmentSettings key={env.name} teamId={teamId} app={app} env={env} onProduction={onProduction} onSetting={(key, value, secret) => onSetting(env.name, key, value, secret)} />;
  }
  if (main === 'settings' && sub === 'integrations') return <EnvironmentConnections key={env.name} teamId={teamId} app={app} env={env} />;
  if (main === 'settings' && sub === 'members') return <AppMembers key={env.scopeId} teamId={teamId} app={app} scopeId={env.scopeId} />;
  return <NotThisEnvironment name={env.name} what="Settings" onProduction={onProduction} />;
}

type EnvironmentConnectionsView = Awaited<ReturnType<ReturnType<typeof teamApi>['listAppEnvironmentConnections']>>;

/**
 * A named environment's own connections (#3530 step 6), read-only. Only connections its own scope holds
 * are listed: the team's are production's, which an environment never reaches, so they are not shown
 * here as if they were. Whether it reaches its own at all is its outside-effects choice, made with
 * `substrat environment effects`; a connection of its own is made from inside the environment's app.
 */
function EnvironmentConnections({ teamId, app, env }: { teamId: string; app: AppRow; env: AppEnvironmentRow }) {
  const [view, setView] = useState<EnvironmentConnectionsView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (DEV_MOCK) {
      setView({ environment: env.name, effects: env.effects ?? 'none', connections: [] });
      return;
    }
    let live = true;
    teamApi(teamId)
      .listAppEnvironmentConnections({ scopeId: app.app_scope_id, name: env.name })
      .then((v) => live && setView(v))
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id, env.name, env.effects]);

  if (err) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--status-danger-fg)' }}>Couldn’t read {environmentLabel(env.name)}’s connections — {err}</div>;
  if (!view) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>Reading {environmentLabel(env.name)}’s connections…</div>;
  const reaches = view.effects === 'own-connections';
  return (
    <div data-environment-connections={env.name} style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <Eyebrow>Connections of its own</Eyebrow>
      <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
        {environmentLabel(env.name)} never reaches the team’s connections, which are production’s. {reaches
          ? 'It reaches the connections below, and only these.'
          : view.effects === 'recorded-connections'
            ? 'It is answered from recordings, so nothing below is sent to.'
            : <>It reaches none of the connections below until it is given them with <MonoTag>{`substrat environment effects ${env.name} own-connections`}</MonoTag>.</>}
      </div>
      {view.connections.length === 0 ? (
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{environmentLabel(env.name)} holds no connection of its own.</div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: '160px 1fr', fontSize: 13 }}>
          {view.connections.map((c, i) => (
            <KV key={c.id} label={c.providerName} last={i === view.connections.length - 1}>
              <span>{c.label}</span>
              <Pill kind={c.status === 'active' ? 'success' : 'warning'}>{c.status}</Pill>
              {c.lastError ? <span style={{ color: 'var(--status-danger-fg)' }}>{c.lastError}</span> : null}
            </KV>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * A named environment's own settings (#3530): a declared setting given a value here is delivered to the
 * environment over the one production carries onto it, at once and on every serve. Production's values
 * are read beside it, so what the environment runs with is plain. A secret is shown as held or not, never
 * its value, and production's is never carried; a model setting is production's alone. The plane judges
 * the key against the version the environment serves, and its refusal is shown as it said it.
 */
export function EnvironmentSettings({ teamId, app, env, onProduction, onSetting }: {
  teamId: string;
  app: AppRow;
  /** The page's row: `env.settings` is the one copy of the environment's own values, never a local snapshot. */
  env: AppEnvironmentRow;
  onProduction: () => void;
  /** One successful write (`null` = follows production again), for the page to apply to its row. A secret's value is not handed on. */
  onSetting: (key: string, value: string | null, secret?: boolean) => void;
}) {
  const [view, setView] = useState<AppEnvView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const own = env.settings;
  // Only what the user typed and has not saved: every other input shows the page's row, so a write
  // that lands from an earlier mount moves it too, and Save never offers an old value back (#4215 review).
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const dropDraft = (key: string, unlessEditedFrom?: string) =>
    setDrafts((d) => {
      if (!(key in d) || (unlessEditedFrom !== undefined && d[key] !== unlessEditedFrom)) return d;
      const { [key]: _was, ...others } = d;
      return others;
    });
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (DEV_MOCK) {
      setView(MOCK_APP_ENV);
      return;
    }
    let live = true;
    teamApi(teamId)
      .getAppEnv({ scopeId: app.app_scope_id })
      .then((v) => live && setView(v))
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id]);

  if (err) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--status-danger-fg)' }}>Couldn’t load the declared settings — {err}</div>;
  if (!view) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>Loading settings…</div>;

  const settable = view.spec.filter((s) => s.kind !== 'model');
  const productions = view.spec.filter((s) => s.kind === 'model');
  const declared = new Set(view.spec.map((s) => s.key));
  const undeclared = [...Object.keys(own), ...env.secrets].filter((k) => !declared.has(k));
  // Production's stored value, else what the app declares as the setting's default: the values read holds
  // stored rows only, so a setting production never set still runs with its default.
  const productionValue = (key: string): { value: string; isDefault: boolean } | null => {
    const stored = view.values.find((v) => v.key === key && !v.isSecret)?.value;
    if (stored !== undefined && stored !== null) return { value: stored, isDefault: false };
    const fallback = settable.find((s) => s.key === key)?.default;
    return fallback !== undefined && fallback !== null && fallback !== '' ? { value: fallback, isDefault: true } : null;
  };

  const write = async (key: string, value: string | null) => {
    setBusy(key);
    setNote(null);
    try {
      if (value === null) {
        const r = DEV_MOCK ? { removedFromApp: true, fromProduction: false, note: undefined } : await teamApi(teamId).deleteAppEnvironmentSetting({ scopeId: app.app_scope_id, name: env.name, key });
        onSetting(key, null);
        dropDraft(key);
        // The plane stops delivering it and removes it from the running app; its note says when the app did not confirm that.
        setNote(r.note ? `Removed ${environmentLabel(env.name)}’s own ${key}: ${r.note}.`
          : r.fromProduction ? `Removed ${environmentLabel(env.name)}’s own ${key}; the running app now has production’s value.`
          : r.removedFromApp ? `Removed ${environmentLabel(env.name)}’s own ${key} here and from the running app.`
          : `Removed ${environmentLabel(env.name)}’s own ${key} here, but the running app did not confirm it no longer holds it. Set a new value to replace it there.`);
      } else {
        const r = DEV_MOCK
          ? { key, changed: true, delivered: true, secret: !!view.spec.find((s) => s.key === key)?.secret }
          : await teamApi(teamId).setAppEnvironmentSetting({ scopeId: app.app_scope_id, name: env.name, key, value });
        if (r.secret) onSetting(key, '', true);
        else onSetting(key, value);
        // The row now holds what was saved; a draft typed over it while the save was in flight stays.
        dropDraft(key, value);
        setNote(r.delivered ? `Saved ${key} and applied it to ${environmentLabel(env.name)}.` : (('note' in r ? r.note : undefined) ?? `Saved ${key}; it applies on the environment’s next serve.`));
      }
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const row = (key: string, opts: { label?: string; description?: string; placeholder?: string; declared: boolean; secret: boolean }) => {
    const sealed = env.secrets.includes(key);
    const held = sealed || key in own;
    const secret = opts.secret || sealed;
    // Saved before the app declared the key secret: never sealed, so it is not delivered until it is set again.
    const stale = opts.secret && key in own;
    const prod = productionValue(key);
    const input = drafts[key] ?? (secret ? '' : own[key]) ?? '';
    return (
      <div key={key} data-environment-setting={key} style={{ padding: '14px 16px', borderBottom: '1px solid var(--border-subtle)' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
          <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-primary)' }}>{opts.label ?? key}</span>
          <MonoTag color="var(--text-tertiary)">{key}</MonoTag>
          <Pill kind={held ? 'info' : 'neutral'}>{held ? (sealed ? 'own secret' : 'own value') : secret ? 'not set' : 'follows production'}</Pill>
          {secret && <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>secret</span>}
          {stale && <span style={{ fontSize: 11, color: 'var(--status-warning-fg)' }}>now a secret: set it again</span>}
          {!opts.declared && <span style={{ fontSize: 11, color: 'var(--status-warning-fg)' }}>no longer declared</span>}
        </div>
        {opts.description && <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginBottom: 8, lineHeight: 1.5 }}>{opts.description}</div>}
        <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginBottom: 8 }}>
          {secret
            ? 'Production’s secret is never carried here. A value saved here is stored encrypted and never shown again.'
            : <>Production: {prod !== null ? <><MonoTag>{prod.value}</MonoTag>{prod.isDefault && <span> (default)</span>}</> : <span>no value</span>}</>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {opts.declared && (
            <Input
              mono
              type={secret ? 'password' : 'text'}
              value={input}
              onChange={(e) => setDrafts((m) => ({ ...m, [key]: e.target.value }))}
              ariaLabel={opts.label ?? key}
              placeholder={secret ? (sealed ? 'Replace the secret' : (opts.placeholder ?? '')) : (prod?.value ?? opts.placeholder ?? '')}
              style={{ maxWidth: 460, flex: 1 }}
            />
          )}
          {opts.declared && (
            <Button size="sm" disabled={busy !== null || input === '' || (!secret && input === own[key])} onClick={() => write(key, input)}>
              {busy === key ? 'Saving…' : 'Save'}
            </Button>
          )}
          {held && (
            <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => write(key, null)}>{secret ? 'Remove' : 'Follow production'}</Button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div data-environment-settings={env.name} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <HonestyBanner>
        A value saved here is {environmentLabel(env.name)}’s own: it is delivered to the environment at once and again on every
        serve, over the value production carries onto it. Production is unchanged by anything done here.
      </HonestyBanner>
      {settable.length === 0 && undeclared.length === 0 ? (
        <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>{app.name} declares no setting an environment can hold.</div>
      ) : (
        <div style={{ ...card, overflow: 'hidden' }}>
          {settable.map((s) => row(s.key, {
            ...(s.label !== undefined ? { label: s.label } : {}),
            description: s.description,
            ...(s.placeholder !== undefined ? { placeholder: s.placeholder } : {}),
            declared: true,
            secret: s.secret,
          }))}
          {undeclared.map((k) => row(k, { declared: false, secret: false }))}
        </div>
      )}
      {productions.length > 0 && (
        <div style={{ ...card, padding: 16, fontSize: 12.5, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span style={{ flex: 1, minWidth: 240 }}>
            {productions.map((s) => s.key).join(', ')} {productions.length === 1 ? 'is a model setting, which stays' : 'are model settings, which stay'} production’s: an environment does not hold one of its own.
          </span>
          <Button size="sm" variant="secondary" onClick={onProduction}>Show production</Button>
        </div>
      )}
      {note && <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{note}</span>}
    </div>
  );
}

/** What a named environment is: its address, the version it runs, where it runs and what it may cause. */
function EnvironmentOverview({ app, env }: { app: AppRow; env: AppEnvironmentRow & { scopeId: string } }) {
  return (
    <div data-environment-overview={env.name} style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <Eyebrow>Environment</Eyebrow>
      <div style={{ display: 'grid', gridTemplateColumns: '160px 1fr', fontSize: 13 }}>
        <KV label="Name"><MonoTag>{env.name}</MonoTag></KV>
        <KV label="Address">
          {env.url ? <a href={env.url} target="_blank" rel="noreferrer" style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-link)' }}>{env.hostname}</a> : <span style={{ color: 'var(--text-tertiary)' }}>No hostname</span>}
        </KV>
        <KV label="Version">{env.versionId ? <MonoTag>{env.versionId}</MonoTag> : <span style={{ color: 'var(--text-tertiary)' }}>Not read</span>}</KV>
        <KV label="Runs on">{env.ownScript ? 'A script of its own, which runs another version than production without copying its data' : 'Its preview’s version script'}</KV>
        <KV label="Outside effects">
          {env.effects === 'own-connections'
            ? 'Through connections of its own. It never reaches production’s, and sends to a broker of its own.'
            : env.effects === 'recorded-connections'
              ? 'Through connections of its own, answered from recordings. Nothing is sent to a provider, and it never reaches production’s.'
              : 'None: it sends no mail, calls no connection and runs no schedule.'}
        </KV>
        <KV label="Scope"><MonoTag>{env.scopeId}</MonoTag></KV>
        <KV label="Created" last>{env.createdAt ? shortDate(env.createdAt) : '—'}</KV>
      </div>
      <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
        Production is unchanged by anything done here. {app.name}’s installs, their hostnames and their settings are production’s.
      </div>
    </div>
  );
}

/** The version a named environment serves. A promote moves production's; an environment's is served from the command line. */
function EnvironmentVersion({ env }: { env: AppEnvironmentRow }) {
  return (
    <div data-environment-version={env.name} style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <Eyebrow>Version served</Eyebrow>
      <div style={{ fontSize: 13, color: 'var(--text-primary)' }}>
        {env.versionId ? <>{environmentLabel(env.name)} runs <MonoTag>{env.versionId}</MonoTag>.</> : <>The version {environmentLabel(env.name)} runs could not be read.</>}
      </div>
      <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
        A promote here moves production only. Serve another version to this environment with <MonoTag>{`substrat environment serve ${env.name}`}</MonoTag>.
      </div>
    </div>
  );
}

/** A section that reads production's install and is not narrowed to an environment says so, rather than showing production's data under the environment's name. */
/** An environment's own settings with one key set, plain or secret and never both, or taken away when `value` is null. */
function withSetting(env: Pick<AppEnvironmentRow, 'settings' | 'secrets'>, key: string, value: string | null, secret = false): Pick<AppEnvironmentRow, 'settings' | 'secrets'> {
  const { [key]: _gone, ...settings } = env.settings;
  const secrets = env.secrets.filter((k) => k !== key);
  if (value === null) return { settings, secrets };
  return secret ? { settings, secrets: [...secrets, key] } : { settings: { ...settings, [key]: value }, secrets };
}

function NotThisEnvironment({ name, what, onProduction }: { name: string; what: string; onProduction: () => void }) {
  return (
    <div data-not-narrowed={name} style={{ ...card, padding: 20, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <span style={{ fontSize: 13, color: 'var(--text-secondary)', flex: 1, minWidth: 240 }}>
        {what} shows production’s install and is not narrowed to <MonoTag>{name}</MonoTag> yet.
      </span>
      <Button size="sm" variant="secondary" onClick={onProduction}>Show production</Button>
    </div>
  );
}

function KV({ label, children, last }: { label: string; children: React.ReactNode; last?: boolean }) {
  const cell = { padding: '8px 0', borderBottom: last ? 'none' : '1px solid var(--border-subtle)' } as const;
  return (
    <>
      <span style={{ ...cell, color: 'var(--text-tertiary)' }}>{label}</span>
      <span style={{ ...cell, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8 }}>{children}</span>
    </>
  );
}

/**
 * The OWNER SEAT (#925) of one scope: whether anyone has signed in to claim the instance,
 * and the claim link that binds its owner once the first-sign-in window has closed. Read
 * live from the app's own identity directory — the fact that used to be invisible, a
 * provisioned instance with an empty seat and nothing saying so. Keyed by scope: the
 * production app and its test environment are two seats, so this renders on both, and a
 * link minted for one scope must never survive navigation to another (every async result
 * is checked against the scope it was asked for). `seat === null` ⇒ the platform cannot
 * answer (embedded mode, an app deployment that keeps no seat) — shown as nothing, never
 * as a fabricated "claimed".
 *
 * The seat itself is read by Overview and handed down (#1447): the status band's fourth
 * tile is the same fact, and two reads would be two answers — a tile that could
 * confidently contradict the card under it. `onClaimed` is how this card asks for the
 * re-read a freshly minted link makes necessary.
 */
function OwnerSeatCard({ teamId, scopeId, seat, onClaimed, canClaim }: { teamId: string; scopeId: string; seat: OwnerSeatView | null | undefined; onClaimed: (forScope: string) => void; canClaim: boolean }) {
  const mono = { fontFamily: 'var(--font-mono)', fontSize: 12.5 } as const;
  const [claim, setClaim] = useState<OwnerClaimLinkView | null>(null);
  const [claimErr, setClaimErr] = useState<string | null>(null);
  const [minting, setMinting] = useState(false);
  // The scope this instance is currently showing — a late answer for a previous one is dropped.
  const shown = useRef(scopeId);
  useEffect(() => {
    shown.current = scopeId;
    setClaim(null);
    setClaimErr(null);
    setMinting(false);
  }, [scopeId]);

  const mintClaimLink = async () => {
    if (DEV_MOCK || minting || !canClaim) return;
    const forScope = scopeId;
    setMinting(true);
    setClaimErr(null);
    try {
      const link = await teamApi(teamId).appOwnerClaim({ scopeId: forScope });
      if (shown.current !== forScope) return;
      setClaim(link);
      // The seat now carries a live link; ask its owner to re-read so the card says so.
      onClaimed(forScope);
    } catch (e) {
      if (shown.current === forScope) setClaimErr(isApiError(e) ? e.message : String(e));
    } finally {
      if (shown.current === forScope) setMinting(false);
    }
  };

  if (seat === null) return null;
  return (
    <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <Eyebrow>Owner seat</Eyebrow>
      {seat === undefined ? (
        <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Checking who owns this instance…</div>
      ) : seat.peopleFrom ? (
        // K-63: this app takes its people from another app of the team, so it has no seat of its
        // own and its door refuses a claim link. Ahead of `state`, which its directory may still
        // read as `unclaimed`.
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, flexWrap: 'wrap' }}>
          <Pill kind="neutral">from {seat.peopleFrom}</Pill>
          <span style={{ color: 'var(--text-secondary)' }}>
            This app takes its people from <span style={mono}>{seat.peopleFrom}</span>, so it has no owner seat of its own to claim.
            Who can use it is managed in <span style={mono}>{seat.peopleFrom}</span>.
          </span>
          {seat.peopleChoice && (
            // K-63: no binding records which install of the master this app asks about people, so the
            // platform may refuse its calls to it. Only the team chooses the master; the peers panel below is where.
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', width: '100%' }}>
              <Pill kind="warning">{seat.peopleChoice === 'unbound' ? 'not bound yet' : 'choice needed'}</Pill>
              <span style={{ color: 'var(--text-secondary)' }}>{peopleChoiceText(seat.peopleChoice, seat.peopleFrom)}</span>
            </div>
          )}
        </div>
      ) : seat.state === 'claimed' ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}>
          <Pill kind="success">claimed</Pill>
          <span style={{ color: 'var(--text-secondary)' }}>Someone has signed in as this instance's owner.</span>
        </div>
      ) : seat.state !== 'unclaimed' ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}>
          <Pill kind="neutral">unknown</Pill>
          <span style={{ color: 'var(--text-secondary)' }}>This app's owner-seat status is unavailable here.</span>
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, flexWrap: 'wrap' }}>
            <Pill kind={seat.firstSignIn?.open ? 'warning' : 'info'} pulse={seat.firstSignIn?.open}>unclaimed</Pill>
            <span style={{ color: 'var(--text-secondary)' }}>
              {seat.firstSignIn?.open
                ? `Nobody has signed in yet. Until ${seat.firstSignIn.until ? untilTime(seat.firstSignIn.until) : 'the window closes'}, the first person to sign in at its address becomes the owner.`
                : 'Nobody has signed in yet, and the first-sign-in window has closed — a plain sign-in no longer claims it.'}
              {' '}{canClaim ? 'An owner or admin can mint a claim link.' : 'Ask a team owner or admin for a claim link.'}
            </span>
          </div>
          {claim ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <a href={claim.claimUrl} target="_blank" rel="noreferrer" style={{ ...mono, wordBreak: 'break-all', color: 'var(--accent)' }}>{claim.claimUrl}</a>
                <CopyButton text={claim.claimUrl} label="Copy claim link" />
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                Valid {untilTime(claim.expiresAt)}; shown once and stored nowhere — mint again if it is lost, which also retires this one.
              </div>
            </div>
          ) : canClaim ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <Button size="sm" onClick={mintClaimLink} disabled={minting}>{minting ? 'Minting…' : seat.claimLink ? 'Mint a new claim link' : 'Get claim link'}</Button>
              {seat.claimLink && (
                <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>A claim link is already out, valid {untilTime(seat.claimLink.expiresAt)}; minting again retires it.</span>
              )}
            </div>
          ) : null}
          {claimErr && <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{claimErr}</div>}
        </>
      )}
    </div>
  );
}

/**
 * The owner-seat card for a scope that has nobody else reading its seat — the test
 * environment, whose page carries no status band. It owns the read that Overview owns
 * for the production scope, and drops a late answer the same way: one that arrives for
 * an environment the reader has left, or for a version it has stopped running, is not
 * shown under the next one's name.
 * `versionId` is the version the environment runs: a seat its code does not keep is
 * remembered against it rather than asked for (and 501'd) on every render (#1345).
 */
/** K-63: what the team must do so this app's calls to its people master are admitted (`seat.peopleChoice`). */
function peopleChoiceText(choice: string, master: string): string {
  switch (choice) {
    case 'ambiguous':
      return `Your team has several installs of ${master}. Choose which one this app takes its people from on the Peers panel below.`;
    case 'not-installed':
      return `Your team has no install of ${master}. Install it, then choose it on the Peers panel below.`;
    case 'bound-unavailable':
      return `The install of ${master} this app took its people from is gone. Choose another on the Peers panel below.`;
    default:
      // `unbound`, and a value a newer control plane adds (#2401).
      return `Nothing records which install of ${master} this app takes its people from yet. Choose it on the Peers panel below.`;
  }
}

function ScopeOwnerSeat({ teamId, scopeId, versionId, active, canClaim }: { teamId: string; scopeId: string; versionId: string | null; active: boolean; canClaim: boolean }) {
  const [seat, setSeat] = useState<OwnerSeatView | null | undefined>(undefined);
  // A generation rather than the scope alone: the read is keyed by VERSION too, so an
  // environment rebound to a new version re-runs this effect without the scope ever
  // changing, and a scope guard would let the old version's slow answer land on the new
  // one. Every call takes the next number and only the newest may write.
  const gen = useRef(0);
  const read = (forScope: string) => {
    const mine = ++gen.current;
    const newest = () => gen.current === mine;
    readOwnerSeat(forScope, versionId, (scopeId) => teamApi(teamId).appOwnerSeat({ scopeId }))
      .then((s) => newest() && setSeat(s))
      .catch(() => newest() && setSeat(null));
  };
  useEffect(() => {
    // Retire any read still in flight before this run decides anything: the branches
    // below that answer without reading (dev preview, an inactive environment) set the
    // state themselves, and an older answer landing after them would undo it.
    gen.current++;
    setSeat(undefined);
    if (DEV_MOCK) {
      setSeat({ state: 'claimed', owner: null, firstSignIn: null, claimLink: null });
      return;
    }
    if (!active) {
      setSeat(null);
      return;
    }
    read(scopeId);
  }, [teamId, scopeId, versionId, active]);

  return <OwnerSeatCard teamId={teamId} scopeId={scopeId} seat={seat} onClaimed={read} canClaim={canClaim} />;
}

function Overview({ teamId, app, meta, statusKind, statusLabel, surfaceUrls, canClaimOwnerSeat }: { teamId: string; app: AppRow; meta: { label: string; accent: string }; statusKind: 'success' | 'info' | 'danger'; statusLabel: string; surfaceUrls: SurfaceUrl[]; canClaimOwnerSeat: boolean }) {
  const mono = { fontFamily: 'var(--font-mono)', fontSize: 12.5 } as const;
  const metrics24 = useTenantMetrics(teamId, app.app_scope_id);
  const schedules = useAppSchedules(teamId, app.app_scope_id);
  // The app's REAL audit trail (created / active / failed+reason / deleted), one page
  // newest-first; `eventsCursor` walks older activity. Dev-preview shows a sample.
  const [events, setEvents] = useState<AppEvent[] | null>(null);
  const [eventsCursor, setEventsCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // The app's REAL running version (the version its scope is bound to — what the router
  // serves), not a hardcoded label. The Deployments tab's own read. `undefined` while
  // asking, `null` when the read failed: the two render differently ('…' against '—'). An app
  // still being set up runs nothing yet, and is asked about the moment it does.
  const deployments = useLive(app.status === 'provisioning' ? undefined : reads.getAppDeployments({ scopeId: app.app_scope_id }));
  const dep = deployments.status === 'loading' || deployments.status === 'idle' ? undefined : (deployments.data ?? null);
  // The owner seat, read ONCE here for both the status band's tile and the card below —
  // see OwnerSeatCard. `undefined` = still asking, `null` = the platform cannot answer.
  const [seat, setSeat] = useState<OwnerSeatView | null | undefined>(undefined);
  // The scope the seat state belongs to: Overview is not remounted per app, so a late
  // answer for the app we navigated away from has to be dropped rather than rendered
  // under the new app's name.
  const seatScope = useRef(app.app_scope_id);
  const seatRead = useRef(0);
  // Its own generation, beside `seatScope`: the seat
  // effect re-runs on the running VERSION as well as the scope, so a scope guard alone
  // lets a slow answer for the version this app just moved off overwrite the new one's.
  const readSeat = (forScope: string) => {
    const mine = ++seatRead.current;
    const newest = () => seatRead.current === mine && seatScope.current === forScope;
    readOwnerSeat(forScope, runningId ?? null, (scopeId) => teamApi(teamId).appOwnerSeat({ scopeId }))
      .then((s) => newest() && setSeat(s))
      .catch(() => newest() && setSeat(null));
  };
  useEffect(() => {
    if (DEV_MOCK) {
      setEvents(mockEventsFor(app));
      setSeat({ state: 'claimed', owner: app.created_by, firstSignIn: null, claimLink: null });
      return;
    }
    let live = true;
    seatScope.current = app.app_scope_id;
    setSeat(undefined);
    // An active app's seat is read by the effect below, once its running version is known.
    if (app.status !== 'active') setSeat(null);
    teamApi(teamId)
      .listAppEvents({ scopeId: app.app_scope_id })
      .then((p) => {
        if (!live) return;
        setEvents(p.entries);
        setEventsCursor(p.nextCursor);
      })
      .catch(() => live && setEvents([]));
    return () => {
      live = false;
    };
    // `status` too: a provisioning app has no seat to read, and the read has to happen
    // once it becomes active rather than only on the next navigation.
  }, [teamId, app.app_scope_id, app.status]);


  const loadOlderEvents = async () => {
    if (DEV_MOCK || loadingOlder || !eventsCursor) return;
    setLoadingOlder(true);
    try {
      const p = await teamApi(teamId).listAppEvents({ scopeId: app.app_scope_id, cursor: eventsCursor });
      setEvents((prev) => [...(prev ?? []), ...p.entries.filter((e) => !prev?.some((x) => x.id === e.id))]);
      setEventsCursor(p.nextCursor);
    } finally {
      setLoadingOlder(false);
    }
  };
  // The version the app actually runs (`runningPinOf`), falling back to the prod channel only
  // when the scope names none. '…' while loading; '—' when nothing is deployed.
  const prodVersionId = dep?.channels.find((c) => c.channel === 'prod')?.versionId;
  // The EFFECTIVE running id: what runs, else the prod head — the same fallback the label
  // uses, and the one `updateAvailable` must compare against. Comparing prod with the
  // raw pin made an unpinned scope read "running v3" and "update available" at once.
  const runningId = dep ? (runningPinOf(dep) ?? prodVersionId) : undefined;
  const runningVersion = dep ? dep.versions.find((v) => v.id === runningId) : undefined;
  const versionLabel = runningVersion ? `v${runningVersion.version}` : dep === undefined ? '…' : '—';
  const updateAvailable = !!dep && !!prodVersionId && prodVersionId !== runningId;
  // The seat read, once the deployments read has settled for THIS scope: a vertical that
  // keeps no seat answers 501, and that answer is remembered per running version so a
  // re-render does not ask again (#1345). A failed deployments read leaves the id null,
  // which asks without the memo.
  const seatVersion = dep !== undefined ? (runningId ?? null) : undefined;
  useEffect(() => {
    if (DEV_MOCK || app.status !== 'active' || seatVersion === undefined) return;
    readSeat(app.app_scope_id);
    // readSeat is recreated per render; the scope, status and version are what it reads.
  }, [app.app_scope_id, app.status, seatVersion]);
  // One visitable URL per surface (K-26), derived once by the parent and shared with the
  // header's Visit control — see deriveSurfaceUrls.
  const multiSurface = surfaceUrls.length > 1;
  // The vertical's provision result (#426): the non-secret first-run facts it reported
  // when the instance was created (a minted client id, migrations applied). Absent for
  // verticals that return only the bare ack.
  const provisionResult: Record<string, string> | null = (() => {
    if (!app.provision_result) return null;
    try {
      const parsed = JSON.parse(app.provision_result) as Record<string, string>;
      return Object.keys(parsed).length > 0 ? parsed : null;
    } catch {
      return null;
    }
  })();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* The design's order (#1767): traffic, surfaces, schedules — full width, top to
          bottom. The four-tile band that opened the tab is gone because each tile now has
          a home: the verdict in the header, errors on the traffic card, the version and
          its update beside Version below, and the seat on its own card. */}
      {/* What arrived at the app, by status class, with the shared overlays (#1767) —
          full width because it is a time axis, and the Overview's sparkline it replaced
          answered the same question in less space and with no way in. */}
      <AppTraffic teamId={teamId} scopeId={app.app_scope_id} surfaces={surfaceUrls} metrics24={metrics24} />
      <AppSchedulesCard key={`schedules:${app.app_scope_id}`} scopeId={app.app_scope_id} schedules={schedules} />
      <SchedulesAbsent scopeId={app.app_scope_id} schedules={schedules} />
      <div className="t-stack" style={{ display: 'grid', gridTemplateColumns: '1fr 320px', gap: 16, alignItems: 'start' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ ...card, padding: 20 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr', fontSize: 13 }}>
            <KV label="App"><span>{meta.label}</span><MonoTag color="var(--layer-vertical)">app</MonoTag></KV>
            <KV label="Version">
              <span style={mono}>{versionLabel}</span>
              {updateAvailable && (
                <a href={teamPath(`/apps/${app.app_scope_id}/deployments`)} onClick={(e) => { e.preventDefault(); navigate(`/apps/${app.app_scope_id}/deployments`); }} style={{ display: 'inline-flex' }}>
                  <Pill kind="info">update available →</Pill>
                </a>
              )}
            </KV>
            <KV label="Status"><Pill kind={statusKind}>{statusLabel}</Pill></KV>
            <KV label="Created"><span>{shortDate(app.created_at)}</span></KV>
            <KV label="Created by"><span style={mono}>{app.created_by}</span></KV>
            <KV label="Scope id" last>
              <span style={mono} title={app.app_scope_id}>{shortId(app.app_scope_id)}</span>
              <CopyButton text={app.app_scope_id} label="Copy scope id" />
            </KV>
          </div>
        </div>
        <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Eyebrow>Production</Eyebrow>
          {app.hostname ? (
            <>
              {surfaceUrls.map((s) => (
                <div key={s.hostname} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 8, height: 32, padding: '0 10px', background: 'var(--surface-inset)', border: '1px solid var(--border-subtle)', borderRadius: 6, ...mono, color: 'var(--text-primary)', overflow: 'hidden' }}>
                    {multiSurface && s.surface && <MonoTag color="var(--text-tertiary)">{s.surface}</MonoTag>}
                    <span style={{ overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{s.hostname}</span>
                    {multiSurface && s.label && <span style={{ fontSize: 12, fontFamily: 'var(--font-sans)', color: 'var(--text-tertiary)' }}>{s.label}</span>}
                  </span>
                  <IconBox label={`Copy ${s.surface ?? 'hostname'} URL`}><CopyButton text={s.hostname} size={14} /></IconBox>
                  <Button variant="secondary" onClick={() => window.open(`https://${s.hostname}`, '_blank')}>Visit ↗</Button>
                </div>
              ))}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 8, height: 32, padding: '0 10px', background: 'var(--surface-inset)', border: '1px solid var(--border-subtle)', borderRadius: 6, ...mono, color: 'var(--text-primary)', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{`https://${app.hostname}/openapi.json`}</span>
                <IconBox label="Copy OpenAPI URL"><CopyButton text={`https://${app.hostname}/openapi.json`} size={14} /></IconBox>
                <Button variant="secondary" onClick={() => window.open(`https://${app.hostname}/api/docs`, '_blank')}>API docs ↗</Button>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                Running <span style={{ fontFamily: 'var(--font-mono)' }}>{versionLabel}</span>
                {updateAvailable && <> · <a href={`/apps/${app.app_scope_id}/deployments`} onClick={(e) => { e.preventDefault(); navigate(`/apps/${app.app_scope_id}/deployments`); }} style={{ color: 'var(--text-brand)' }}>update available →</a></>}
                {' · '}the API reference rides the app&rsquo;s own session — sign in to the app first.
              </div>
            </>
          ) : (
            <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>A hostname is assigned once provisioning completes.</div>
          )}
        </div>
        <OwnerSeatCard key={app.app_scope_id} teamId={teamId} scopeId={app.app_scope_id} seat={seat} onClaimed={readSeat} canClaim={canClaimOwnerSeat} />
        <AppPeers key={`peers:${app.app_scope_id}`} teamId={teamId} scopeId={app.app_scope_id} />
        <AppEdges key={`edges:${app.app_scope_id}`} teamId={teamId} scopeId={app.app_scope_id} />
        {provisionResult && (
          <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Eyebrow>Provision result</Eyebrow>
            <div style={{ display: 'grid', gridTemplateColumns: '160px 1fr', fontSize: 13 }}>
              {Object.entries(provisionResult).map(([key, value], i, all) => (
                <KV key={key} label={key} last={i === all.length - 1}>
                  <span style={mono} title={value}>{value}</span>
                  <CopyButton text={value} label={`Copy ${key}`} />
                </KV>
              ))}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
              Reported by the app when its instance was created — identifiers only, never credentials.
            </div>
          </div>
        )}
      </div>
      <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column' }}>
        {/* The Audit tab left the app page for the left menu (#1447) — the log is the
            team's, not this app's. This is the app's entrance into it, already narrowed
            to this scope, so the glance stays here and the walk is one click away. */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 12 }}>
          <Eyebrow>Activity</Eyebrow>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            {/* Observability's entrance used to sit here too. It now rides the traffic
                card above, beside the traffic that prompts the question — one entrance
                per thing, where the reader already is. */}
            <a
              href={teamPath(`/audit?app=${app.app_scope_id}`)}
              onClick={(e) => { e.preventDefault(); navigate(`/audit?app=${app.app_scope_id}`); }}
              style={{ color: 'var(--text-brand)', fontSize: 12.5 }}
            >
              Full audit log →
            </a>
          </div>
        </div>
        {events === null ? (
          <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Loading activity…</div>
        ) : events.length === 0 ? (
          <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>No activity recorded yet.</div>
        ) : (
          <>
            <Timeline items={events.map(toTimelineItem)} />
            {eventsCursor !== null && (
              <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 12 }}>
                <Button variant="secondary" onClick={() => void loadOlderEvents()} disabled={loadingOlder}>
                  {loadingOlder ? 'Loading…' : 'Load older activity'}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
      </div>
    </div>
  );
}

/**
 * What the Schedules card says when it has no rows to draw: the card hides itself then,
 * and the Health tile that used to say "No schedules" or "—" is gone, so this one line
 * keeps that answer on the page. Nothing while the read is in flight.
 */
export function SchedulesAbsent({ scopeId, schedules }: { scopeId: string; schedules: SchedulesState }) {
  const none = schedules.state === 'ok' && !(schedules.view.schedules?.length || schedules.view.freshness?.length);
  if (!none && schedules.state !== 'error') return null;
  // With no version running there is nothing that could have declared a schedule yet.
  const noVersion = none && schedules.state === 'ok' && schedules.view.running.versionId === null;
  const to = obsPath({ app: scopeId, view: 'schedules' });
  return (
    <div style={{ ...card, display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px' }}>
      <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>Schedules and freshness</span>
      <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
        {noVersion
          ? 'no version is running yet — nothing has declared any'
          : none
            ? 'none declared by the running version — health cannot be judged from schedules'
            : 'could not be read — not measured, not zero'}
      </span>
      <span style={{ flex: 1 }} />
      {!none && (
        <a href={teamPath(to)} onClick={(e) => { e.preventDefault(); navigate(to); }} style={{ fontSize: 12.5, color: 'var(--text-brand)' }}>
          Open schedules →
        </a>
      )}
    </div>
  );
}

type TimelineDot = 'success' | 'info' | 'neutral' | 'danger';

/** An app-event → a timeline row. `failed` carries the reason (the whole point of the audit trail). */
function toTimelineItem(e: AppEvent): { dot: TimelineDot; body: React.ReactNode; time: string } {
  const time = relativeTime(e.created_at);
  switch (e.kind) {
    case 'active':
      return { dot: 'success', body: <>App active{e.detail ? <> · <span style={{ fontFamily: 'var(--font-mono)' }}>{e.detail}</span></> : null}</>, time };
    case 'failed':
      return { dot: 'danger', body: <>Provisioning failed{e.detail ? <> — {e.detail}</> : null}</>, time };
    case 'deleted':
      return { dot: 'neutral', body: <>Deleted</>, time };
    case 'updated':
      return { dot: 'success', body: <>Updated{e.detail ? <> · <span style={{ fontFamily: 'var(--font-mono)' }}>{e.detail}</span></> : null}</>, time };
    case 'snapshotted':
      return { dot: 'info', body: <>Test copy taken{e.detail ? <> · {e.detail}</> : null}</>, time };
    case 'snapshot-deleted':
      return { dot: 'neutral', body: <>Test copy deleted{e.detail ? <> · <span style={{ fontFamily: 'var(--font-mono)' }}>{e.detail}</span></> : null}</>, time };
    case 'data-exported':
      return { dot: 'info', body: <>Data exported{e.detail ? <> · {e.detail}</> : null}</>, time };
    case 'data-restored':
      return { dot: 'danger', body: <>Data replaced by import{e.detail ? <> · {e.detail}</> : null}</>, time };
    case 'created':
    default:
      return { dot: 'info', body: <>Provisioning started{e.detail ? <> · <span style={{ fontFamily: 'var(--font-mono)' }}>{e.detail}</span></> : null}</>, time };
  }
}

/** Dev-preview sample so the panel isn't empty without a backend. */
function mockEventsFor(app: AppRow): AppEvent[] {
  const base = { app_scope_id: app.app_scope_id, actor: app.created_by };
  const events: AppEvent[] = [{ ...base, id: 'e1', kind: 'created', detail: app.vertical_slug, created_at: app.created_at }];
  if (app.status === 'active') events.unshift({ ...base, id: 'e2', kind: 'active', detail: app.hostname, created_at: app.created_at });
  if (app.status === 'failed') events.unshift({ ...base, id: 'e2', kind: 'failed', detail: 'no deployment is bound for this app', created_at: app.created_at });
  return events;
}

function Timeline({ items }: { items: Array<{ dot: TimelineDot; body: React.ReactNode; time: string }> }) {
  const dotColor = { success: 'var(--status-success-dot)', info: 'var(--status-info-dot)', neutral: 'var(--status-neutral-dot)', danger: 'var(--status-danger-dot)' };
  return (
    <>
      {items.map((it, i) => (
        <div key={i} style={{ display: 'flex', gap: 10 }}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            <span style={{ width: 7, height: 7, borderRadius: '50%', background: dotColor[it.dot], marginTop: 5 }} />
            {i < items.length - 1 && <span style={{ width: 1, flex: 1, background: 'var(--border-default)' }} />}
          </div>
          <div style={{ paddingBottom: i < items.length - 1 ? 14 : 0 }}>
            <div style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>{it.body}</div>
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{it.time}</div>
          </div>
        </div>
      ))}
    </>
  );
}

/** Versions read while looking for the newest admitted push, before the look is given up. */
const ADMITTED_SEARCH_CAP = 200;

/**
 * One install's Deployments tab. Two readers, decided by whether the team pushes the app
 * (D-83 step 1, #3530):
 *
 * - **The owner** sees the app's versions and promotes them here — the table, the go-live
 *   history, previews, issues and failures that were the Verticals page — beside what this
 *   install runs and the Update that moves it.
 * - **A team that installed somebody else's listed app** sees its own install: what it runs,
 *   the update its publisher has put in production, its backout and its schema history.
 *   Nothing of the publisher's: no version list, no admission, no channel, and no "a newer
 *   version is waiting for prod" — which is a fact about the publisher's pushes.
 */
/** An admitted RELEASE: what a promote to production may be offered. A prerelease never is. */
const isAdmittedRelease = (v: DeploymentVersion): boolean => v.admission === 'admitted' && !isPrereleaseVersion(v.version);

export function Deployments({
  teamId,
  app,
  canManageApp,
  ownedVertical,
  promoting: promotingApp = false,
  onPromote,
}: {
  teamId: string;
  app: AppRow;
  canManageApp: boolean;
  ownedVertical?: Deployment;
  promoting?: boolean;
  onPromote?: (versionId: string) => Promise<void>;
}) {
  const scopeId = app.app_scope_id;
  const newest = useLive(reads.getAppDeployments({ scopeId }));
  // The versions loaded below the first page, which is the part that is kept current.
  const [walked, setWalked] = useState<Walked | null>(null);
  const dep = useMemo(() => (newest.data ? withWalked(newest.data, walked) : null), [newest.data, walked]);
  const [updating, setUpdating] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // The look for the newest admitted push (below) ran out — a failed read or the page cap.
  const [searchGaveUp, setSearchGaveUp] = useState(false);
  // Which version's static-asset panel is open (#340) — one at a time, fetched on open
  // rather than with the versions list: an asset manifest is per version and most rows
  // are never expanded.
  const [openAssets, setOpenAssets] = useState<string | null>(null);
  // The version a Releases row pointed at, outlined in the table below it.
  const [picked, setPicked] = useState<string | null>(null);
  // Fork-before-promote (default ON): snapshot the app's data before a migration-
  // crossing update, so a bad upgrade has a rollback point. A code-only update
  // snapshots nothing — the platform compares migration digests, not the checkbox.
  const [snapFirst, setSnapFirst] = useState(true);
  // #286: pre-migration rewind points, offered as a time-boxed backout. Fresh =
  // within the 24h window the platform will actually honor without force.
  const [bookmarks, setBookmarks] = useState<MigrationBookmark[]>([]);
  const [rewinds, setRewinds] = useState(0);
  // New versions are a reason to look again.
  useEffect(() => setSearchGaveUp(false), [newest.data]);
  // K-65 (#3539 part 3): what this app is told — an update applied within its major, a newer major.
  // No notice read (an older plane) → simply no notice.
  const notice = useLive(reads.getAppReleaseNotice({ scopeId })).data ?? null;
  const [moving, setMoving] = useState(false);
  // A read of the move's review in flight: one at a time, and cancelling drops its answer.
  const [readingReview, setReadingReview] = useState(false);
  const reading = useRef(0);
  const readSeq = useRef(0);
  // D-84 (#3614): the install review of the newer major, shown again before the move (plugin-listing.md §6).
  const [moveAsk, setMoveAsk] = useState<{ major: number; review: AppMoveReview | null; note?: string } | null>(null);
  // Held past the promote itself, until this tab's own list says what prod is now.
  const [promotingHere, setPromotingHere] = useState(false);
  const promoting = promotingApp || promotingHere;
  // The app itself answers this one, so it is asked when what the app runs has changed and not on a
  // clock, which would keep its scope awake.
  const runs = newest.data ? `${newest.data.boundVersionId} ${newest.data.runningVersionId}` : null;
  useEffect(() => {
    if (DEV_MOCK || runs === null) return;
    let live = true;
    teamApi(teamId)
      .listAppBookmarks({ scopeId })
      .then((b) => live && setBookmarks(b))
      .catch(() => undefined); // no bookmarks surface (embedded/dev) → simply no backout offer
    return () => {
      live = false;
    };
  }, [teamId, scopeId, runs, rewinds]);

  const ledger = useLedger(dep);

  // Append the next (older) page of versions below the loaded ones.
  const loadOlderVersions = async () => {
    if (DEV_MOCK || loadingOlder || !dep?.nextCursor) return;
    setLoadingOlder(true);
    try {
      const p = await teamApi(teamId).getAppDeployments({ scopeId, cursor: dep.nextCursor });
      setWalked({ versions: [...dep.versions, ...p.versions.filter((v) => !dep.versions.some((x) => x.id === v.id))], nextCursor: p.nextCursor });
    } finally {
      setLoadingOlder(false);
    }
  };

  // "Is an admitted release waiting for prod?" is a question about the NEWEST admitted release,
  // and the first page can hold only pending, rejected or prerelease pushes. Keep walking older pages
  // until one is found, the history ends, or the cap is hit — the answer must come from
  // complete data, or the card must say it does not have it (#1782 review).
  // Only the owner asks it: an install of somebody else's app is shown nothing of their pushes.
  const lookingForAdmitted = !DEV_MOCK && !!dep && dep.owned && !!dep.nextCursor && !dep.versions.some(isAdmittedRelease) && !searchGaveUp;
  useEffect(() => {
    if (!lookingForAdmitted || loadingOlder || !dep) return;
    if (dep.versions.length >= ADMITTED_SEARCH_CAP) {
      setSearchGaveUp(true);
      return;
    }
    loadOlderVersions().catch(() => setSearchGaveUp(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookingForAdmitted, loadingOlder, dep]);

  if (newest.status === 'refused' || newest.status === 'failed')
    return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--status-danger-fg)' }}>Couldn’t load deployments — {newest.error.message}</div>;
  if (!dep) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>Loading deployments…</div>;

  const channelsOf = (versionId: string) => dep.channels.filter((c) => c.versionId === versionId).map((c) => c.channel);
  const prod = dep.channels.find((c) => c.channel === 'prod');
  const prodVersion = prod ? dep.versions.find((v) => v.id === prod.versionId) : undefined;
  // What the app ACTUALLY runs (`runningPinOf`), NOT the vertical's prod channel — they
  // diverge when prod moved after install. Fall back to the prod version only when the scope
  // names none (static binding).
  const runningPin = runningPinOf(dep);
  const pinned = runningPin ? dep.versions.find((v) => v.id === runningPin) : undefined;
  const running = pinned ?? (runningPin == null ? prodVersion : undefined);
  // "Pinned" is the scope's own pointer naming what runs; a scope whose serving script runs
  // another version than its pointer follows prod.
  const bound = !!pinned && dep.boundVersionId === pinned.id;
  // An update is offered when prod points somewhere other than where this scope is pinned.
  // Against the EFFECTIVE running version, not the raw pin: an unpinned scope runs the
  // prod head, and comparing prod with `null` offered it an update to what it runs.
  // K-65 (#3539 part 3): on an earlier major, prod names the newer major, which this app reaches only
  // by moving (the notice below); an Update to it would be refused, since its script runs its own major.
  const onEarlierMajor = !!notice?.newerMajor;
  const updateAvailable = !onEarlierMajor && !!prod && prod.versionId !== (runningPin ?? prod.versionId);
  // Owned + private ⇒ prod promotion is self-serve (Verticals page); listed hands prod
  // back to staff, and someone else's vertical was never this team's to promote.
  const selfServe = !!dep.owned && !dep.listed;
  // The app's own team, whatever its listing: it sees the versions. Anyone else sees its install.
  const owner = !!dep.owned;
  const canPromote = selfServe && canManageApp && !!onPromote;
  const promote = async (versionId: string) => {
    setPromotingHere(true);
    try {
      await onPromote?.(versionId);
      await answered(reads.getAppDeployments({ scopeId }));
    } finally {
      setPromotingHere(false);
    }
  };
  // The stuck state this tab must not leave unexplained: the newest admitted release
  // isn't what prod points at, so no update can be offered until someone promotes it.
  // A release only: production moves to releases alone, so a newer prerelease (a PR
  // preview's `0.23.1-pr-1048.2`) is never the version this card offers.
  const newestAdmitted = dep.versions.find(isAdmittedRelease);
  // Newest-first pages: the first admitted release found IS the newest. Not found and more
  // history unread is "not known", never "there is none".
  const admittedKnown = !!newestAdmitted || !dep.nextCursor;
  // Newer than prod, not merely other: prod may name a prerelease newer than every release,
  // and offering the release under it would be a downgrade. A prod not loaded is older still.
  const prodAt = prod ? dep.versions.findIndex((v) => v.id === prod.versionId) : -1;
  const awaitingPromotion =
    owner && !updateAvailable && !!newestAdmitted && (prodAt < 0 || dep.versions.indexOf(newestAdmitted) < prodAt);
  // Prod was promoted but its in-place serve failed (#321): the channel points at a version
  // the scopes are NOT running. Surface it — this is exactly the silent state the field
  // report spent a migration-journal diff to uncover.
  const serveStalled = !!prod && prod.servingVersionId != null && prod.servingVersionId !== prod.versionId;
  const promotedVersion = serveStalled ? dep.versions.find((v) => v.id === prod!.versionId) : undefined;
  const servingVersion = serveStalled ? dep.versions.find((v) => v.id === prod!.servingVersionId) : undefined;
  const COLS = '1fr 1fr 1.3fr 1.1fr 0.8fr';
  // What the comparison holds the running version against: the prod head an Update moves
  // to, else a newer admitted push still waiting for prod. Neither ⇒ the app is current.
  const updateIn = updatePlacement(updateAvailable, !!prodVersion);
  const target: ComparisonTarget | null =
    updateIn === 'card' && prodVersion ? { version: prodVersion, state: 'update' } : awaitingPromotion && newestAdmitted ? { version: newestAdmitted, state: 'unpromoted' } : null;
  // Why the card has no target to name, when the reason is that the tab does not KNOW —
  // and must not fall back to "latest" for it.
  const unknown: string | null =
    updateIn === 'bar'
      ? 'An update is available, but prod’s version is older than the releases loaded here, so it cannot be compared. Use “Update to latest” above.'
      : owner && target === null && !updateAvailable && !admittedKnown
        ? searchGaveUp
          ? 'Could not check whether a newer version is waiting for prod.'
          : 'Checking for a newer version…'
        : null;
  const pickVersion = (versionId: string) => {
    setPicked(versionId);
    document.getElementById(`version-${versionId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  // #1756: the plane refused because the version drops an event another app here imports.
  // Its own sentence, and one explicit yes, before the same request goes again acknowledged.
  const confirmExportBreak = (refusal: string, apps: readonly BrokenApp[]) =>
    window.confirm(
      `${refusal}.\n\n` +
        (apps.length > 0 ? `${brokenAppLines(apps).join('\n')}\n\n` : '') +
        'Those apps stop receiving the event until they move to a version that no longer imports it. Continue anyway?',
    );

  const doUpdate = async () => {
    setUpdating(true);
    setNote(null);
    try {
      const r = await sendWithExportBreakAck(
        (ackExportBreak) => act(() => teamApi(teamId).updateInstalledApp({ scopeId: app.app_scope_id, snapshot: snapFirst, ...(ackExportBreak ? { acknowledge: { exportBreak: true } } : {}) })),
        confirmExportBreak,
      );
      if (r === 'cancelled') {
        setNote('Not updated.');
        return;
      }
      setNote(r.updated ? `Updated ${r.previousVersion ?? '—'} → ${r.version ?? ''}` : 'Already on the latest version.');
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setUpdating(false);
    }
  };

  // Pin THIS scope to a specific version (#509 (c)) — the manual per-scope rollout: a
  // canary, or catching one app up ahead of the rest. `update` always chases prod; this
  // binds an exact version. A schema-crossing bind forks the data first (the rollback point).
  const doBind = async (v: DeploymentVersion) => {
    const snap = !!v.schemaChange;
    const ok = window.confirm(
      `Bind this app to ${v.version}?\n\n` +
        (snap
          ? 'This version changes the schema — a snapshot is taken first so the bind has a rollback point. '
          : '') +
        'The router will serve it for this app immediately.',
    );
    if (!ok) return;
    setUpdating(true);
    setNote(null);
    try {
      const r = await sendWithExportBreakAck(
        (ackExportBreak) => act(() => teamApi(teamId).bindInstalledApp({ scopeId: app.app_scope_id, versionId: v.id, snapshot: snap, ...(ackExportBreak ? { acknowledge: { exportBreak: true } } : {}) })),
        confirmExportBreak,
      );
      if (r === 'cancelled') {
        setNote('Not bound.');
        return;
      }
      setNote(`Bound this app to ${v.version}.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setUpdating(false);
    }
  };

  // K-65 (#3539 part 3): the team's move to the newer major. Its data is copied onto the new major's
  // script, a snapshot of it is kept on the old one, and only then does the app run the new major.
  const askMoveMajor = async (major: number) => {
    if (reading.current !== 0) return;
    setNote(null);
    const mine = ++readSeq.current;
    reading.current = mine;
    setReadingReview(true);
    // A review that cannot be read is no reason to hide the move; the dialog says so.
    const review = await teamApi(teamId).getAppMoveReview({ scopeId: app.app_scope_id }).then((r) => r.review, () => null);
    if (reading.current !== mine) return; // cancelled or superseded: an old answer opens nothing
    reading.current = 0;
    setReadingReview(false);
    // The pair shown is the pair confirmed: if a newer major came out meanwhile, the review is of that one.
    const shown = review?.major ?? major;
    setMoveAsk({ major: shown, review, ...(shown !== major ? { note: `A newer major (${shown}) was published since you asked: its review is shown, not major ${major}'s.` } : {}) });
  };
  const closeMoveAsk = () => { reading.current = 0; setReadingReview(false); setMoveAsk(null); };
  const doMoveMajor = async (major: number, review: AppMoveReview) => {
    closeMoveAsk();
    setMoving(true);
    setNote(null);
    try {
      const r = await sendWithExportBreakAck(
        (ackExportBreak) => act(() => teamApi(teamId).moveInstalledAppMajor({ scopeId: app.app_scope_id, major, review: { versionId: review.versionId, digest: review.digest }, ...(ackExportBreak ? { acknowledge: { exportBreak: true } } : {}) })),
        confirmExportBreak,
      );
      if (r === 'cancelled') {
        setNote('Not moved.');
        return;
      }
      setNote(r.alreadyOnMajor ? `Already on major ${r.major}.` : `Moved to major ${r.major}${r.version ? ` (${r.version})` : ''}. A snapshot of the data before the move is kept.`);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setNote(message);
      // A release published since the review was read: read it again and show it, never move on the old one.
      const fresh = await teamApi(teamId).getAppMoveReview({ scopeId: app.app_scope_id }).then((x) => x.review, () => null);
      if (fresh && fresh.digest !== review.digest) setMoveAsk({ major: fresh.major ?? major, review: fresh, note: 'A newer version was published since you last read this review. It is shown again below; nothing was moved.' });
    } finally {
      setMoving(false);
    }
  };

  const doRewind = async (bookmark: MigrationBookmark) => {
    // The honest contract, spelled out at the moment of choice (#286): PITR rewinds
    // the WHOLE database, so everything written since the bookmark is discarded.
    const ok = window.confirm(
      `Rewind this app's data to before its last migration (${relativeTime(bookmark.takenAt)})?\n\n` +
        `EVERY change made since then will be discarded — schema and data. ` +
        `This is a first-hours backout for a bad update; for anything older, restore a snapshot instead.`,
    );
    if (!ok) return;
    setUpdating(true);
    setNote(null);
    try {
      await act(() => teamApi(teamId).rewindApp({ scopeId, bookmark: bookmark.bookmark }));
      setNote('Rewinding — the app restarts on its pre-migration data in a few seconds.');
      setBookmarks([]);
      setRewinds((n) => n + 1);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setUpdating(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ ...card, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Eyebrow>Running</Eyebrow>
        {running ? (
          <>
            <MonoTag>{running.version}</MonoTag>
            {/* Where the running code came from — the repo's deploy workflow vs a CLI push. */}
            <OriginTag origin={running.origin} />
            <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
              {bound ? <>this app is pinned to it</> : <>via the <b>prod</b> channel</>} of <MonoTag>{dep.displaySlug}</MonoTag>
            </span>
          </>
        ) : (
          <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Not serving a registry version yet — a pushed version must be admitted and promoted.</span>
        )}
        <div style={{ flex: 1 }} />
        {/* The Update action lives in the comparison's header. Only when prod's version is
            beyond the loaded page — so the comparison has nothing to name — does it stay here. */}
        {updateIn === 'bar' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Checkbox label="Snapshot data first" checked={snapFirst} onChange={setSnapFirst} style={{ fontSize: 12, color: 'var(--text-secondary)' }} />
            {canManageApp && <Button onClick={doUpdate} disabled={updating}>{updating ? 'Updating…' : 'Update to latest'}</Button>}
          </div>
        )}
      </div>
      <ReleaseNoticeCard notice={notice} canMove={canManageApp} moving={moving || readingReview} onMove={(major) => void askMoveMajor(major)} />
      <MoveReviewDialog ask={moveAsk} onCancel={closeMoveAsk} onConfirm={(major, review) => void doMoveMajor(major, review)} />
      {/* Directly under "Running": the last question before pressing Update, with the
          button that answers it in its own header. */}
      <ReleaseComparisonCard
        teamId={teamId}
        app={app}
        dep={dep}
        running={running}
        target={target}
        unknown={unknown}
        ledger={ledger}
        actions={
          target?.state === 'update' ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Checkbox label="Snapshot data first" checked={snapFirst} onChange={setSnapFirst} style={{ fontSize: 12, color: 'var(--text-secondary)' }} />
              {canManageApp && <Button size="sm" onClick={doUpdate} disabled={updating}>{updating ? 'Updating…' : 'Update this app'}</Button>}
            </div>
          ) : target?.state === 'unpromoted' ? (
            // Promoting is a fleet move with its own permission and migration review: the same
            // checkpointed promote the app's versions table makes, so there is one, not two.
            canPromote && newestAdmitted ? (
              <Button size="sm" variant="secondary" disabled={promoting} onClick={() => void promote(newestAdmitted.id)}>Promote to prod</Button>
            ) : selfServe ? (
              <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>a member of the team promotes it to prod</span>
            ) : (
              <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>the Substrat team promotes it to prod</span>
            )
          ) : null
        }
      />
      {serveStalled && (
        <div style={{ ...card, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', borderColor: 'var(--status-danger-fg)' }}>
          <Pill kind="warning">serve failed</Pill>
          <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            <b>prod</b> was promoted to <MonoTag>{promotedVersion?.version ?? prod!.versionId}</MonoTag> but its in-place
            serve failed — your app still runs <MonoTag>{servingVersion?.version ?? prod!.servingVersionId}</MonoTag>.
            {selfServe ? (
              <> Re-promote it from <a href={teamPath(verticalPath(dep.slug))} onClick={(e) => { e.preventDefault(); navigate(verticalPath(dep.slug)); }} style={{ color: 'var(--text-brand)' }}>the app’s versions →</a> to retry the serve.</>
            ) : (
              <> The Substrat team can re-promote it to retry.</>
            )}
          </span>
        </div>
      )}
      {note && <div style={{ ...card, padding: '10px 16px', fontSize: 12.5, color: 'var(--text-secondary)' }}>{note}</div>}
      {(() => {
        // The time-boxed backout offer (#286): shown only while the newest
        // pre-migration bookmark is inside the 24h window the platform honors.
        const fresh = bookmarks.find((b) => Date.now() - Date.parse(b.takenAt) < 24 * 60 * 60 * 1000);
        if (!fresh) return null;
        return (
          <div style={{ ...card, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <Pill kind="warning">migrated {relativeTime(fresh.takenAt)}</Pill>
            <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              A migration ran {relativeTime(fresh.takenAt)} ({fresh.pending.length} step{fresh.pending.length === 1 ? '' : 's'}).
              If the update went wrong you can rewind to just before it — every change since is discarded.
            </span>
            <div style={{ flex: 1 }} />
            {canManageApp && <Button onClick={() => doRewind(fresh)} disabled={updating}>Back out</Button>}
          </div>
        );
      })()}
      <HonestyBanner>
        {selfServe ? (
          <>Read live from the registry. “Running” is the version the router serves for this app. To ship a newer one, promote it to <b>prod</b> in the versions below, then update here.</>
        ) : owner ? (
          <>Read live from the registry. “Running” is the version the router serves for this app. The Substrat team promotes versions of a listed app to prod; updating here moves this app to the current prod version.</>
        ) : (
          <>“Running” is the version the router serves for this app. Its publisher decides which version is in production; updating here moves this app to it.</>
        )}
      </HonestyBanner>
      {owner ? (
        <div className="t-stack" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)', gap: 16, alignItems: 'start' }}>
          <ReleasesCard ledger={ledger} onPick={pickVersion} />
          <SchemaHistoryCard teamId={teamId} app={app} />
        </div>
      ) : (
        // An install's own history is its schema's; the release list is the publisher's.
        <SchemaHistoryCard teamId={teamId} app={app} />
      )}
      {!owner ? null : dep.versions.length === 0 ? (
        <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>No versions pushed to the registry yet.</div>
      ) : (
        <div style={{ ...card, overflow: 'hidden' }}>
          <div className="m-hide" style={{ display: 'grid', gridTemplateColumns: COLS, alignItems: 'center', height: 36, padding: '0 16px', fontSize: 11, fontWeight: 500, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-tertiary)', borderBottom: '1px solid var(--border-subtle)' }}>
            <span>Version</span><span>Admission</span><span>Channels</span><span>Pushed</span><span style={{ textAlign: 'right' }}>{canPromote ? 'Promote · Bind' : 'Bind'}</span>
          </div>
          {dep.versions.map((v, i) => {
            const chans = channelsOf(v.id);
            return (
              <div key={v.id} id={`version-${v.id}`} style={{ borderBottom: i === dep.versions.length - 1 ? 'none' : '1px solid var(--border-subtle)', background: v.id === runningPin ? 'var(--surface-brand-subtle)' : 'transparent', boxShadow: v.id === picked ? 'inset 3px 0 0 var(--border-brand)' : undefined }}>
              <div className="m-row" style={{ display: 'grid', gridTemplateColumns: COLS, alignItems: 'center', minHeight: 40, padding: '8px 16px', fontSize: 13 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>{v.version}</span>
                  {v.id === runningPin && <Pill kind="success">running</Pill>}
                  {v.schemaChange && <Pill kind="warning">schema change</Pill>}
                  {/* #3374 (c): staff set a retirement date for this version (K-58 step 7); nothing is done at the date yet. */}
                  {v.retiresAt && <span title="This version holds back the retirement of the platform's shared credentials. Push the app again on a current release before then."><Pill kind="danger">retires {shortDate(v.retiresAt)}</Pill></span>}
                  <OriginTag origin={v.origin} />
                </span>
                <span><Pill kind={v.admission === 'admitted' ? 'success' : v.admission === 'rejected' ? 'danger' : 'warning'}>{v.admission}</Pill></span>
                <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {chans.length === 0 ? <span style={{ color: 'var(--text-tertiary)' }}>—</span> : chans.map((ch) => <Pill key={ch} kind={ch === 'prod' ? 'success' : 'neutral'}>{ch}</Pill>)}
                </span>
                <span data-label="Pushed" style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>{v.createdAt ? relativeTime(v.createdAt) : '—'}</span>
                {/* Pin THIS scope to an exact version (#509 (c)) — a canary/rollback distinct from
                    "Update to latest". Only an admitted version that isn't already running. */}
                <span style={{ textAlign: 'right', display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
                  {/* The static files this version ships (#340) — read from its retained manifest. */}
                  <Button variant="ghost" size="sm" onClick={() => setOpenAssets(openAssets === v.id ? null : v.id)}>
                    {openAssets === v.id ? 'Hide assets' : 'Assets'}
                  </Button>
                  {/* Promote moves the APP's prod — every install following it — through the same
                      checkpointed promote as the app's own page; Bind moves this install alone. */}
                  {/* A prerelease is a preview or test build: production is never offered one. */}
                  {canPromote && isAdmittedRelease(v) && !chans.includes('prod') ? (
                    <Button variant="ghost" size="sm" disabled={promoting} onClick={() => void promote(v.id)}>→ prod</Button>
                  ) : null}
                  {canManageApp && v.admission === 'admitted' && v.id !== runningPin ? (
                    <Button variant="ghost" size="sm" disabled={updating} onClick={() => void doBind(v)}>Bind</Button>
                  ) : null}
                </span>
              </div>
              {openAssets === v.id && <VersionAssets teamId={teamId} scopeId={app.app_scope_id} versionId={v.id} />}
              </div>
            );
          })}
          {dep.nextCursor !== null && (
            <div style={{ display: 'flex', justifyContent: 'center', padding: '10px 16px', borderTop: '1px solid var(--border-subtle)' }}>
              <Button variant="secondary" onClick={() => void loadOlderVersions()} disabled={loadingOlder}>
                {loadingOlder ? 'Loading…' : 'Load older versions'}
              </Button>
            </div>
          )}
        </div>
      )}
      {owner && ownedVertical && (
        <>
          <OwnerPanels teamId={teamId} d={ownedVertical} busy={promoting} onPromote={(versionId) => void promote(versionId)} />
          <a
            href={teamPath(verticalPath(dep.slug))}
            onClick={(e) => {
              e.preventDefault();
              navigate(verticalPath(dep.slug));
            }}
            style={{ fontSize: 12.5, color: 'var(--text-link)', width: 'fit-content' }}
          >
            Every install of this app, and removing it →
          </a>
        </>
      )}
    </div>
  );
}

/** The app across its installs — the address every link to a vertical has always named. */
const verticalPath = (slug: string) => `/verticals/${encodeURIComponent(slug)}`;

/** Bytes as a short human size — asset lists are read for scale, not for exact counts. */
function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The static files ONE version ships (#340) — served from the edge, versioned with the
 * code. Read from the version's retained deploy manifest, which is the same fact a promote
 * re-attaches the files from, so this panel cannot drift from what is actually served.
 *
 * A version that shipped no static files (or predates them) renders the empty state rather
 * than an error: "no manifest retained" and "no assets" are the same non-event to a reader.
 */
function VersionAssets({ teamId, scopeId, versionId }: { teamId: string; scopeId: string; versionId: string }) {
  const [assets, setAssets] = useState<DeployAssets | null | undefined>(undefined);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api
      .appVersionAssets(teamId, scopeId, versionId)
      .then((a) => live && setAssets(a))
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [teamId, scopeId, versionId]);

  const pad = { padding: '10px 16px 14px', fontSize: 12.5 };
  if (err) return <div style={{ ...pad, color: 'var(--status-danger-fg)' }}>Couldn’t load assets — {err}</div>;
  if (assets === undefined) return <div style={{ ...pad, color: 'var(--text-tertiary)' }}>Loading assets…</div>;
  if (!assets || assets.files.length === 0) {
    return (
      <div style={{ ...pad, color: 'var(--text-tertiary)' }}>
        This version ships no static assets — its worker serves every response.
      </div>
    );
  }
  const total = assets.files.reduce((n, f) => n + f.size, 0);
  const routing = [
    assets.notFoundHandling ? `not-found: ${assets.notFoundHandling}` : null,
    assets.htmlHandling ? `html: ${assets.htmlHandling}` : null,
    assets.runWorkerFirst === undefined
      ? null
      : `worker first: ${Array.isArray(assets.runWorkerFirst) ? assets.runWorkerFirst.join(', ') : String(assets.runWorkerFirst)}`,
  ].filter(Boolean);

  return (
    <div style={pad}>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8, color: 'var(--text-tertiary)' }}>
        <span>
          {assets.files.length} file{assets.files.length === 1 ? '' : 's'} · {fileSize(total)}
        </span>
        {routing.map((r) => (
          <MonoTag key={r as string}>{r as string}</MonoTag>
        ))}
      </div>
      <Table
        columns={
          [
            { key: 'path', header: 'Path', render: (f: AssetEntry) => <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{f.path}</span> },
            { key: 'contentType', header: 'Type', render: (f: AssetEntry) => <span style={{ color: 'var(--text-tertiary)' }}>{f.contentType}</span> },
            { key: 'size', header: 'Size', render: (f: AssetEntry) => fileSize(f.size) },
            // The content address, which is also the runtime's dedup key — an unchanged
            // file keeps its hash across pushes, which is how a redeploy uploads nothing.
            { key: 'hash', header: 'Content hash', render: (f: AssetEntry) => <MonoTag>{f.hash.slice(0, 12)}</MonoTag> },
          ] as TableColumn<AssetEntry>[]
        }
        rows={assets.files}
      />
    </div>
  );
}

/** The role keys in one version's registry that hold a given permission key. */
function rolesHolding(reg: PermissionRegistry, key: string): string[] {
  return reg.roles.filter((r) => r.permissions.includes(key)).map((r) => r.key);
}

/**
 * Field coverage (#1321): which declared fields is any operation even capable of
 * returning, and which of those are erasable — a retention argument, not just
 * cleanup.
 *
 * The claim is about DECLARATIONS and the copy says so: "no operation declares
 * this field in its output" is exactly true from the two artifacts a push
 * carries, where observed field use belongs to the sampled field counts view
 * (#1331). Matching is by field name across the whole surface, so the list is
 * CONSERVATIVE — a field on it is named nowhere, while one absent from it may
 * still be unreachable. Under-reporting is the safe direction for a list whose
 * purpose is to justify deleting something.
 */
function FieldCoverage({ teamId, app }: { teamId: string; app: AppRow }) {
  const [view, setView] = useState<FieldCoverageView | null>(null);

  useEffect(() => {
    let live = true;
    setView(null);
    teamApi(teamId)
      .getAppFieldCoverage({ scopeId: app.app_scope_id })
      .then((v) => live && setView(v))
      // A worker predating the route: the card cannot say anything true, so it says nothing.
      .catch(() => live && setView(null));
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id]);

  if (!view) return null;

  // The load-bearing branch. Without the declared output surface EVERY field is
  // unnamed, and rendering the join anyway would report the app's whole schema as
  // dead — a confident, wrong finding. Unknown says unknown.
  if (!view.available) {
    return (
      <div style={{ ...card, padding: 14, display: 'grid', gap: 6 }}>
        <h3 style={{ margin: 0, fontSize: 15 }}>Field coverage</h3>
        <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          Not available for the version this app runs — it was pushed before the platform
          carried which fields each operation declares it returns. It appears after the next push.
        </p>
      </div>
    );
  }

  const withUnreturned = view.entities.filter((e) => e.neverReturned.length > 0);

  return (
    <div style={{ ...card, padding: 14, display: 'grid', gap: 10 }}>
      <div>
        <h3 style={{ margin: 0, fontSize: 15 }}>Field coverage</h3>
        <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          {view.returned} of {view.declared} declared fields are named by an operation&rsquo;s
          declared output, across {view.operations} operations. A field below is named by{' '}
          <em>none</em> of them — which is a fact about what this version declares, not about
          what anyone reads.
        </p>
      </div>
      {withUnreturned.length === 0 ? (
        <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
          Every declared field is returned by something.
        </p>
      ) : (
        <>
          {view.neverReturnedErasable > 0 && (
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--status-warning-fg)' }}>
              {view.neverReturnedErasable} of them {view.neverReturnedErasable === 1 ? 'is' : 'are'}{' '}
              erasable — personal data this version stores and never hands back.
            </p>
          )}
          <div style={{ display: 'grid', gap: 8 }}>
            {withUnreturned.map((e) => (
              <div key={e.entity} style={{ display: 'grid', gap: 4 }}>
                <div style={{ fontSize: 12.5 }}>
                  <span style={{ fontFamily: 'var(--font-mono)' }}>{e.entity}</span>{' '}
                  <span style={{ color: 'var(--text-tertiary)' }}>
                    {e.neverReturned.length} of {e.fields.length} never returned
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {e.neverReturned.map((f) => (
                    <span
                      key={f.field}
                      title={f.erasable ? 'declared erasable — personal data' : undefined}
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: 11.5,
                        padding: '2px 6px',
                        borderRadius: 4,
                        background: f.erasable ? 'var(--status-warning-bg)' : 'var(--surface-inset)',
                        color: f.erasable ? 'var(--status-warning-fg)' : 'var(--text-secondary)',
                      }}
                    >
                      {f.field}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * The Model tab (#1214). The emitted entity model — the ER diagram, entity cards, and
 * declared lifecycles (#844) — of the version this app RUNS, rendered by the same
 * `@substrat-run/model-view` core `substrat model view` uses, so the tenant sees exactly
 * the page the builder approved at the design gate. The rendered page is self-contained
 * (inline CSS + SVG, no script, nothing external), so it goes into a sandboxed iframe via
 * `srcdoc` — no network, no script execution, styled by its own light/dark palette.
 */
function Model({ teamId, app, scopeId }: { teamId: string; app: AppRow; scopeId?: string }) {
  // D-83: under a named environment, the version THAT scope runs.
  const scope = scopeId ?? app.app_scope_id;
  const [view, setView] = useState<AppModelView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (DEV_MOCK) {
      setView(MOCK_APP_MODEL);
      return;
    }
    let live = true;
    setView(null);
    setErr(null);
    api
      .appModel(teamId, scope)
      .then((v) => live && setView(v))
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [teamId, scope]);

  const { dark } = useAppearance();
  const running = view?.running;
  const html = useMemo(() => {
    if (!running?.model) return null;
    const coordinate = `${app.vertical_slug}@${running.version ?? running.versionId ?? 'unknown'}`;
    // Pinned to the page's theme: the frame's own media query would answer for the system.
    return renderModelHtml(running.model, { source: coordinate, title: coordinate, theme: dark ? 'dark' : 'light' });
  }, [running, app.vertical_slug, dark]);

  if (err) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--status-danger-fg)' }}>Couldn’t load the model — {err}</div>;
  if (!view) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>Loading model…</div>;

  const entityCount = running?.model ? Object.keys(running.model.entities).length : 0;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ ...card, padding: 20, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Eyebrow>Entity model</Eyebrow>
        {running?.version ? <MonoTag>{running.version}</MonoTag> : <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>no running version</span>}
        <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          {running?.model ? `${entityCount} declared ${entityCount === 1 ? 'entity' : 'entities'} — the model the version this app runs was built from` : 'the model the version this app runs was built from'}
        </span>
        {view.update && <><div style={{ flex: 1 }} /><span style={{ fontSize: 12, color: 'var(--status-info-fg)' }}>Update available → <MonoTag>{view.update.version}</MonoTag></span></>}
      </div>
      {html ? (
        <iframe
          title="Entity model"
          sandbox=""
          srcDoc={html}
          style={{ ...card, width: '100%', minHeight: 640, border: '1px solid var(--border-default)', borderRadius: 10, background: 'var(--surface-card)' }}
        />
      ) : (
        <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>
          This version recorded no entity model. Models ship with a push: an app with a checked-in <code>model.json</code> (emitted by <code>pnpm lint:model</code>) carries it automatically from the next <code>substrat push</code> onwards.
        </div>
      )}
    </div>
  );
}

/**
 * The Permissions SECTION of Settings (#336, D-39; moved off its own tab by #1447). It
 * lives under Settings because it only reads today — the one action it could carry, the
 * permission-diff approval, is taken on Deployments when you press Update — and Settings
 * is where a read-today, configure-tomorrow surface goes (the same reason Plan and
 * entitlements will land there).
 *
 * The declared permission surface — keys, roles, and
 * entity-grant shapes — of the version this app RUNS, read live from the manifest registry;
 * plus, when an update is available, the version-to-version diff the permission-diff human
 * checkpoint exists to surface. It only DISPLAYS: approving a widened role stays a human
 * decision (the update itself is confirmed on the Deployments tab).
 */
export function AppPermissions({ teamId, app }: { teamId: string; app: AppRow }) {
  const [view, setView] = useState<AppPermissionsView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (DEV_MOCK) {
      setView(MOCK_APP_PERMISSIONS);
      return;
    }
    let live = true;
    setView(null);
    setErr(null);
    api
      .appPermissions(teamId, app.app_scope_id)
      .then((v) => live && setView(v))
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id]);

  if (err) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--status-danger-fg)' }}>Couldn’t load permissions — {err}</div>;
  if (!view) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>Loading permissions…</div>;

  const reg = view.running.registry;
  const update = view.update;
  const diff = update?.registry && reg ? diffRegistries(reg, update.registry) : null;
  const diffChanged = !!diff && hasRegistryChange(diff);

  // Group the keys by declaring engine (declaredBy) — the console's §1 grouping, so a reader
  // sees "what does workorder let this app do" without re-deriving ownership from prefixes.
  const groups = new Map<string, PermissionRegistryEntry[]>();
  for (const p of reg?.permissions ?? []) {
    const label = p.declaredBy.join(', ') || '—';
    groups.set(label, [...(groups.get(label) ?? []), p]);
  }
  const COLS = '1.5fr 1.9fr 1fr';
  const mono = { fontFamily: 'var(--font-mono)', fontSize: 12 } as const;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ ...card, padding: 20, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Eyebrow>Declared permissions</Eyebrow>
        {view.running.version ? <MonoTag>{view.running.version}</MonoTag> : <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>no running version</span>}
        <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>the surface this app runs</span>
        <div style={{ flex: 1 }} />
        {update && <span style={{ fontSize: 12, color: 'var(--status-info-fg)' }}>Update available → <MonoTag>{update.version}</MonoTag></span>}
      </div>

      {update && (
        diffChanged ? (
          <div style={{ ...card, padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Eyebrow>If you update</Eyebrow>
              <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
                <MonoTag>{view.running.version}</MonoTag> → <MonoTag>{update.version}</MonoTag> — review before updating on the <a href={teamPath(`/apps/${app.app_scope_id}/deployments`)} onClick={(e) => { e.preventDefault(); navigate(`/apps/${app.app_scope_id}/deployments`); }} style={{ color: 'var(--text-brand)' }}>Deployments tab</a>
              </span>
            </div>
            {diff!.addedKeys.length > 0 && (
              <DiffRow label="New permissions" kind="info">
                {diff!.addedKeys.map((k) => (
                  <span key={k} style={{ display: 'inline-flex', gap: 6, alignItems: 'baseline' }}>
                    <MonoTag>{k}</MonoTag>
                    {diff!.reservedAddedKeys.includes(k) && <span style={{ color: 'var(--text-secondary)' }}>{RESERVED_KEY_MARK}</span>}
                  </span>
                ))}
              </DiffRow>
            )}
            {diff!.removedKeys.length > 0 && <DiffRow label="Removed" kind="danger">{diff!.removedKeys.map((k) => <MonoTag key={k}>{k}</MonoTag>)}</DiffRow>}
            {diff!.changedKeys.length > 0 && <DiffRow label="Description changed" kind="warning">{diff!.changedKeys.map((k) => <MonoTag key={k}>{k}</MonoTag>)}</DiffRow>}
            {diff!.reservationChanges.map((c) => (
              <div key={c.key} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Pill kind="warning">reservation changed</Pill>
                <MonoTag>{c.key}</MonoTag>
                <span style={{ color: 'var(--text-secondary)' }}>{reservationNote(c)}</span>
              </div>
            ))}
            {diff!.roleChanges.map((rc) => {
              const held = roleHolderNote(rc);
              return (
                <div key={rc.key} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Pill kind={rc.isGone ? 'neutral' : rc.added.length > 0 || rc.holder ? 'warning' : rc.isNew ? 'info' : 'neutral'}>
                    {rc.isNew ? 'new role' : rc.isGone ? 'role removed' : rc.added.length > 0 ? 'role widened' : rc.holder ? 'role holder changed' : 'role narrowed'}
                  </Pill>
                  <MonoTag>{rc.key}</MonoTag>
                  <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {rc.added.map((p) => <span key={p} style={{ ...mono, color: 'var(--status-info-fg)' }}>+{p}</span>)}
                    {rc.removed.map((p) => <span key={p} style={{ ...mono, color: 'var(--status-danger-fg)' }}>−{p}</span>)}
                  </span>
                  {held && <span style={{ flexBasis: '100%', color: 'var(--text-secondary)' }}>{held}</span>}
                </div>
              );
            })}
            {diff!.grantChanges.map((gc) => (
              <div key={gc.entityType} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Pill kind={gc.isGone ? 'neutral' : gc.added.length > 0 || gc.isNew ? 'warning' : 'neutral'}>
                  {gc.isNew ? 'new grant shape' : gc.isGone ? 'grant shape removed' : gc.added.length > 0 ? 'grant shape widened' : 'grant shape narrowed'}
                </Pill>
                <MonoTag>{gc.entityType}</MonoTag>
                <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {gc.added.map((p) => <span key={p} style={{ ...mono, color: 'var(--status-info-fg)' }}>+{p}</span>)}
                  {gc.removed.map((p) => <span key={p} style={{ ...mono, color: 'var(--status-danger-fg)' }}>−{p}</span>)}
                </span>
                {grantShapeHolderNotes(gc).map((n) => (
                  <span key={n} style={{ flexBasis: '100%', color: 'var(--text-secondary)' }}>{n}</span>
                ))}
              </div>
            ))}
            {diff!.delegationChanges.map((dc) => (
              <div key={dc.actor} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Pill kind="warning">acting for a person</Pill>
                <MonoTag>{dc.actor}</MonoTag>
                <span style={{ color: 'var(--text-secondary)' }}>{delegationNote(dc)}</span>
              </div>
            ))}
            {diff!.offerChanges.map((oc) => (
              <div key={oc.contract} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Pill kind="warning">offered to a bound app</Pill>
                <MonoTag>{oc.contract}</MonoTag>
                <span style={{ color: 'var(--text-secondary)' }}>{offerNote(oc)}</span>
              </div>
            ))}
            {/* #2993 part 4: the declared scope types, one row per type that moved. */}
            {diff!.scopeTypeChanges.map((tc) => (
              <div key={tc.name} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Pill kind={tc.isGone || tc.removedModules.length > 0 ? 'danger' : 'warning'}>
                  {tc.isNew ? 'new scope type' : tc.isGone ? 'scope type removed' : 'scope type changed'}
                </Pill>
                <MonoTag>{tc.name}</MonoTag>
                <span style={{ color: 'var(--text-secondary)' }}>{scopeTypeNote(tc)}</span>
              </div>
            ))}
            {diff!.connectorChanges.map((cc) => (
              <div key={cc.provider} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Pill kind="warning">connector</Pill>
                <MonoTag>{cc.provider}</MonoTag>
                <span style={{ color: 'var(--text-secondary)' }}>{connectorNote(cc)}</span>
              </div>
            ))}
            {diff!.issuerScopeChanges.map((ic) => (
              <div key={ic.scope} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Pill kind={ic.change === 'removed' ? 'danger' : 'warning'}>issuer scope</Pill>
                <MonoTag>{ic.scope}</MonoTag>
                <span style={{ color: 'var(--text-secondary)' }}>{issuerScopeNote(ic)}</span>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ ...card, padding: '12px 16px', fontSize: 12.5, color: 'var(--text-secondary)' }}>
            Update to <MonoTag>{update.version}</MonoTag> available — {update.registry ? 'no change to the declared permission surface.' : 'its permission surface couldn’t be read (pushed before manifests were retained).'}
          </div>
        )
      )}

      {!reg ? (
        <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>
          This version declares no permission surface{view.running.version ? '' : ' — no version is running yet'}. Apps pushed before D-39, or those that declare no keys, ship no registry here.
        </div>
      ) : (
        <>
          {[...groups.entries()].map(([engine, perms]) => (
            <div key={engine} style={{ ...card, overflow: 'hidden' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, height: 40, padding: '0 16px', borderBottom: '1px solid var(--border-subtle)' }}>
                <Eyebrow>{engine}</Eyebrow>
                <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{perms.length} permission{perms.length === 1 ? '' : 's'}</span>
              </div>
              <div className="m-hide" style={{ display: 'grid', gridTemplateColumns: COLS, alignItems: 'center', height: 32, padding: '0 16px', fontSize: 11, fontWeight: 500, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-tertiary)', borderBottom: '1px solid var(--border-subtle)' }}>
                <span>Key</span><span>Description</span><span>Roles</span>
              </div>
              {perms.map((p, i) => {
                const holders = rolesHolding(reg, p.key);
                return (
                  <div className="m-row" key={p.key} style={{ display: 'grid', gridTemplateColumns: COLS, alignItems: 'center', minHeight: 40, padding: '8px 16px', fontSize: 13, borderBottom: i === perms.length - 1 ? 'none' : '1px solid var(--border-subtle)' }}>
                    <span style={mono}>{p.key}</span>
                    <span style={{ color: 'var(--text-secondary)', fontSize: 12.5 }}>{p.description}</span>
                    <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {holders.length === 0 ? <span style={{ color: 'var(--text-tertiary)' }}>grant only</span> : holders.map((r) => <Pill key={r} kind="neutral">{r}</Pill>)}
                    </span>
                  </div>
                );
              })}
            </div>
          ))}

          <div style={{ ...card, overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, height: 40, padding: '0 16px', borderBottom: '1px solid var(--border-subtle)' }}>
              <Eyebrow>Roles</Eyebrow>
              <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>who holds what</span>
            </div>
            {reg.roles.length === 0 ? (
              <div style={{ padding: '14px 16px', fontSize: 12.5, color: 'var(--text-tertiary)' }}>This app declares no role templates.</div>
            ) : (
              reg.roles.map((r, i) => (
                <div key={r.key} style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '10px 16px', borderBottom: i === reg.roles.length - 1 ? 'none' : '1px solid var(--border-subtle)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 140 }}>
                    <MonoTag>{r.key}</MonoTag>
                    {r.source !== 'vertical' && <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{r.source}</span>}
                  </div>
                  <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap', flex: 1 }}>
                    {r.permissions.map((p) => <span key={p} style={{ ...mono, color: 'var(--text-secondary)' }}>{p}</span>)}
                  </span>
                </div>
              ))
            )}
          </div>

          {reg.entityGrants.length > 0 && (
            <div style={{ ...card, overflow: 'hidden' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, height: 40, padding: '0 16px', borderBottom: '1px solid var(--border-subtle)' }}>
                <Eyebrow>Entity grant shapes</Eyebrow>
                <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>per-entity, minted at runtime</span>
              </div>
              {reg.entityGrants.map((g, i) => (
                <div key={g.entityType} style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '10px 16px', borderBottom: i === reg.entityGrants.length - 1 ? 'none' : '1px solid var(--border-subtle)' }}>
                  <div style={{ minWidth: 140 }}><MonoTag>{g.entityType}</MonoTag></div>
                  <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap', flex: 1 }}>
                    {g.permissions.map((p) => <span key={p} style={{ ...mono, color: 'var(--text-secondary)' }}>{p}</span>)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      <HonestyBanner>
        The <b>declared</b> permission surface the app ships, read live from its running version. Approving a widened role happens when you update on the <a href={teamPath(`/apps/${app.app_scope_id}/deployments`)} onClick={(e) => { e.preventDefault(); navigate(`/apps/${app.app_scope_id}/deployments`); }} style={{ color: 'inherit' }}>Deployments tab</a>, not here.
      </HonestyBanner>
    </div>
  );
}

/** One labelled row of the update diff — a coloured pill and its affected keys. */
function DiffRow({ label, kind, children }: { label: string; kind: 'info' | 'danger' | 'warning'; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <Pill kind={kind}>{label}</Pill>
      <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{children}</span>
    </div>
  );
}

/** "expires in 5d" / "expires today" — the countdown a TTL'd copy shows. */
function expiresIn(expiresAt: string | null): string {
  if (!expiresAt) return 'kept until deleted';
  const days = Math.ceil((Date.parse(expiresAt) - Date.now()) / 86_400_000);
  if (days <= 0) return 'expiring now';
  if (days === 1) return 'expires in 1 day';
  return `expires in ${days} days`;
}

const TTL_CHOICES = [
  { value: '1', label: '1 day' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '0', label: 'Keep until deleted' },
] as const;

const TEST_ENVIRONMENT_CREATION_COPY = 'An environment created here starts empty.';

/**
 * Test environment: a persistent preview at your own domain. Previews created here
 * start empty at the production version, or the first admitted version if none is
 * in production. Existing previews may contain copied data. Subsequent updates require an
 * explicit preview push or scope bind; production promotion does not advance previews.
 * The displayed version is the directory binding, not verified running code: an older
 * environment may still carry a production serving pin pending separate repair.
 *
 * Owner-only: the deployment-previews routes are narrowed to a vertical THIS team owns, so
 * for an installed-only app (or a host with no shared control plane) the panel renders
 * nothing and the snapshot Previews stand alone.
 */
/** Dev-preview sample: one persistent test env + a pending custom domain. */
const MOCK_TEST_ENV: VerticalPreview[] = [
  {
    scopeId: '01J2Q8Z3V9K4W7X2M5N6P7ENV1',
    tag: 'test',
    versionId: '01J2Q8Z3V9K4W7X2M5N6P7V300',
    forkedFrom: null,
    expiresAt: null,
    hostname: 'helpdesk-acme--test.global.substrat.run',
    url: 'https://helpdesk-acme--test.global.substrat.run',
  },
];
const MOCK_TEST_ENV_HOSTS: AppHostnamesView = {
  defaultHostname: 'helpdesk-acme--test.global.substrat.run',
  surfaces: [{ name: 'app', label: 'App' }],
  bindings: [
    {
      hostname: 'crm-test.ahero.se',
      surface: 'app',
      status: 'verifying',
      statusNote: null,
      canonical: true,
      createdAt: '2026-08-05T10:00:00Z',
      validationRecords: [{ type: 'hostname', name: 'crm-test.ahero.se', value: 'cname.substrat.run', status: 'pending' }],
    },
  ],
};

function TestEnvironment({ teamId, app, canClaimOwnerSeat }: { teamId: string; app: AppRow; canClaimOwnerSeat: boolean }) {
  const [dep, setDep] = useState<AppDeployments | null>(null);
  const [envs, setEnvs] = useState<VerticalPreview[] | null>(null);
  const [hostView, setHostView] = useState<AppHostnamesView | null>(null);
  const [unavailable, setUnavailable] = useState(false); // 501 → no shared control plane
  const [nonce, setNonce] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [domain, setDomain] = useState('');
  const [checking, setChecking] = useState<string | null>(null);
  const [openRecords, setOpenRecords] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // The single environment this panel manages: the pinned preview tagged `test`, else the
  // first pinned one. Ephemeral (expiring) previews belong to the snapshot Previews below.
  const env = useMemo(
    () =>
      (envs ?? [])
        .filter((p) => p.expiresAt === null && p.tag)
        .sort((a, b) => (a.tag === 'test' ? -1 : b.tag === 'test' ? 1 : 0))[0] ?? null,
    [envs],
  );

  useEffect(() => {
    if (DEV_MOCK) {
      setDep(MOCK_DEPLOYMENTS[0] ?? null);
      setEnvs(MOCK_TEST_ENV);
      return;
    }
    let live = true;
    api
      .appDeployments(teamId, app.app_scope_id)
      .then((d) => live && setDep(d))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id]);

  const slug = dep?.slug ?? null;
  useEffect(() => {
    if (DEV_MOCK || !slug) return;
    let live = true;
    teamApi(teamId)
      .listPreviews({ slug })
      .then((p) => {
        if (!live) return;
        setEnvs(p);
        setUnavailable(false);
      })
      .catch((e) => {
        if (!live) return;
        // 501 = no shared control plane (embedded / self-host): the surface isn't available.
        if (e instanceof TeamApiError && e.status === 501) setUnavailable(true);
        else setNote(e instanceof Error ? e.message : String(e));
        setEnvs([]);
      });
    return () => {
      live = false;
    };
  }, [teamId, slug, nonce]);

  // The env's custom-domain bindings — status + the DNS records still to publish.
  useEffect(() => {
    if (DEV_MOCK) {
      setHostView(env ? MOCK_TEST_ENV_HOSTS : null);
      return;
    }
    if (!env) {
      setHostView(null);
      return;
    }
    let live = true;
    teamApi(teamId)
      .listAppHostnames({ scopeId: env.scopeId })
      .then((v) => live && setHostView(v))
      .catch(() => live && setHostView(null));
    return () => {
      live = false;
    };
  }, [teamId, env?.scopeId, nonce]);

  // Not this team's vertical, or no shared plane → nothing to manage; leave the snapshot
  // Previews to render alone. Still loading the deployment is the same: render nothing yet.
  if (unavailable || (dep && dep.owned === false) || !dep) return null;

  const prodVersionId = dep.channels?.find((c) => c.channel === 'prod')?.versionId ?? null;
  const seedVersion = prodVersionId ?? dep.versions.find((v) => v.admission === 'admitted')?.id ?? null;
  const boundVer = env ? dep.versions.find((v) => v.id === env.versionId)?.version ?? null : null;
  const customDomains = (hostView?.bindings ?? []).filter((h) => h.hostname !== hostView?.defaultHostname);
  const statusKind = (s: string) => (s === 'active' ? 'success' : s === 'failed' ? 'danger' : 'info');

  const create = async () => {
    if (!seedVersion) return;
    setBusy(true);
    setNote(null);
    try {
      // Clean-room + no expiry: starts at the chosen version and keeps its binding
      // until an explicit preview push or scope bind.
      await teamApi(teamId).createPreview({ slug: dep.slug, tag: 'test', versionId: seedVersion, empty: true, ttlHours: null });
      setNote('Test environment created at the chosen version. Push or bind explicitly to update it. Attach a custom domain below.');
      setNonce((n) => n + 1);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const attach = async () => {
    if (!env?.tag || !domain.trim()) return;
    setBusy(true);
    setNote(null);
    try {
      const bound = await teamApi(teamId).bindPreviewDomain({
        slug: dep.slug,
        tag: env.tag,
        domain: domain.trim().toLowerCase(),
        surface: 'app',
        canonical: true,
      });
      setNote(
        bound.status === 'active'
          ? `${bound.hostname} is live.`
          : bound.status === 'failed'
            ? `${bound.hostname} was recorded, but issuance failed — ${bound.statusNote ?? 'unknown error'}`
            : `${bound.hostname} recorded — publish the DNS records below, then it goes live once validation completes.`,
      );
      setDomain('');
      setNonce((n) => n + 1);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const checkAgain = async (hostname: string) => {
    setChecking(hostname);
    setNote(null);
    try {
      await teamApi(teamId).verifyDomain({ hostname });
      setNonce((n) => n + 1);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(null);
    }
  };

  const removeDomain = async (hostname: string) => {
    if (!env) return;
    setBusy(true);
    try {
      await teamApi(teamId).removeAppHostname({ scopeId: env.scopeId, hostname });
      setNonce((n) => n + 1);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const destroy = async () => {
    if (!env?.tag) return;
    setBusy(true);
    setConfirmDelete(false);
    try {
      await teamApi(teamId).deletePreview({ slug: dep.slug, tag: env.tag });
      setNote('Test environment deleted.');
      setNonce((n) => n + 1);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <Eyebrow>Test environment</Eyebrow>
          {env && <Pill kind="success">explicit updates</Pill>}
          <div style={{ flex: 1 }} />
          {env && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmDelete(true)} style={{ color: 'var(--status-danger-fg)' }}>
              Delete
            </Button>
          )}
        </div>
        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
          {TEST_ENVIRONMENT_CREATION_COPY} Its initial version is the <strong>production version</strong>, or the first admitted version if none is in production.
          Existing test environments may contain copied data. You can attach your own domain.
          Update it explicitly with a preview push or scope bind; production deploys do not advance its binding.
        </div>

        {!env ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <Button disabled={busy || !seedVersion || DEV_MOCK} onClick={create}>
              {busy ? 'Creating…' : 'Create test environment'}
            </Button>
            {!seedVersion && (
              <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                No production or admitted version is available.{' '}
                {dep.listed
                  ? 'Push a version if needed, then ask the Substrat team to review it for admission.'
                  : 'Push a new version of this private app; private versions are admitted automatically.'}
              </span>
            )}
            {DEV_MOCK && <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>Available against a live control plane.</span>}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 13 }}>
              {env.url ? (
                <a href={env.url} target="_blank" rel="noreferrer" style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  {env.hostname}
                  <Ic name="external" size={11} />
                </a>
              ) : (
                <span style={{ color: 'var(--text-tertiary)' }}>provisioning…</span>
              )}
              {env.url && <CopyButton text={env.url} size={12} />}
              {boundVer && (
                <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                  Bound version <MonoTag>{boundVer}</MonoTag>
                </span>
              )}
            </div>
            <HonestyBanner>
              {TEST_ENVIRONMENT_CREATION_COPY} For a short window after it comes up, the first person to sign in at its address claims ownership (first-run setup), exactly like a fresh install; after that, a team owner or admin can mint a claim link below.
              An older environment may still serve production code through an existing serving pin; its bound version alone does not verify the running code.
            </HonestyBanner>
            <ScopeOwnerSeat key={env.scopeId} teamId={teamId} scopeId={env.scopeId} versionId={env.versionId ?? null} active={!!env.url} canClaim={canClaimOwnerSeat} />

            {customDomains.length > 0 && (
              <div style={{ ...card, overflow: 'hidden' }}>
                {customDomains.map((h) => {
                  const hasRecords = h.validationRecords.length > 0 && h.status !== 'active';
                  const chk = checking === h.hostname;
                  return (
                    <div key={h.hostname} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', fontSize: 13, flexWrap: 'wrap' }}>
                        {h.status === 'active' ? (
                          <a href={`https://${h.hostname}`} target="_blank" rel="noreferrer" style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            {h.hostname}
                            <Ic name="external" size={11} />
                          </a>
                        ) : (
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, color: 'var(--text-secondary)' }}>{h.hostname}</span>
                        )}
                        <Pill kind={statusKind(h.status)}>{h.status.charAt(0).toUpperCase() + h.status.slice(1)}</Pill>
                        {h.status !== 'active' && (
                          <span
                            onClick={chk ? undefined : () => void checkAgain(h.hostname)}
                            style={{ fontSize: 12, color: 'var(--text-brand)', cursor: chk ? 'default' : 'pointer', opacity: chk ? 0.5 : 1 }}
                          >
                            {chk ? 'Checking…' : 'Check again'}
                          </span>
                        )}
                        <div style={{ flex: 1 }} />
                        {hasRecords && (
                          <IconButton
                            size="sm"
                            label={`Show DNS records for ${h.hostname}`}
                            onClick={() => setOpenRecords((o) => (o === h.hostname ? null : h.hostname))}
                            style={{ color: 'var(--text-tertiary)', transform: openRecords === h.hostname ? 'rotate(180deg)' : 'none' }}
                          >
                            <Ic name="chevronDown" size={16} />
                          </IconButton>
                        )}
                        <IconButton size="sm" label={`Remove ${h.hostname}`} onClick={() => void removeDomain(h.hostname)} style={{ color: 'var(--text-tertiary)' }}>
                          <Ic name="trash" size={14} />
                        </IconButton>
                      </div>
                      {h.status === 'failed' && h.statusNote && (
                        <div style={{ margin: '0 14px 12px', background: 'var(--status-danger-bg)', borderRadius: 6, padding: '10px 14px', fontSize: 12.5, color: 'var(--status-danger-fg)', lineHeight: 1.6 }}>
                          {h.statusNote}
                        </div>
                      )}
                      {openRecords === h.hostname && hasRecords && (
                        <div style={{ margin: '0 14px 14px' }}>
                          <DnsRecords records={h.validationRecords} />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="crm-test.ahero.se" style={{ minWidth: 220 }} />
              <Button size="sm" disabled={busy || !domain.trim()} onClick={attach}>
                Add domain
              </Button>
              <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>Lands pending — publish the DNS records it returns, then it goes live.</span>
            </div>
          </div>
        )}
        {note && <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{note}</div>}
      </div>

      <Dialog
        open={confirmDelete}
        title="Delete test environment?"
        danger
        confirmLabel={busy ? 'Deleting…' : 'Delete environment'}
        confirmDisabled={busy}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={destroy}
      >
        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
          Removes the environment and all of its data, and releases its domain. Production is untouched.
        </div>
      </Dialog>
    </>
  );
}

/**
 * The Previews tab (preview-and-snapshots.md §3): create a preview — a full copy of
 * the app's data to try things on — watch its expiry, delete it. A preview is
 * unmistakably NOT the live app — it never receives traffic, integrations are off,
 * and it expires unless kept; the banner says so in words. ("Snapshot" stays the
 * backend word for the data artifact; the user-facing instance is a preview.)
 */
function Previews({ teamId, app, canClaimOwnerSeat }: { teamId: string; app: AppRow; canClaimOwnerSeat: boolean }) {
  const [snaps, setSnaps] = useState<SnapshotRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [creating, setCreating] = useState(false);
  const [ttl, setTtl] = useState('7');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (DEV_MOCK) {
      setSnaps(MOCK_SNAPSHOTS.filter((s) => s.forkedFrom === app.app_scope_id));
      return;
    }
    let live = true;
    teamApi(teamId)
      .listAppSnapshots({ scopeId: app.app_scope_id })
      .then((s) => live && setSnaps(s))
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id, nonce]);

  const doCreate = async () => {
    setCreating(true);
    setNote(null);
    try {
      if (DEV_MOCK) {
        setNote('Preview created (mock).');
      } else {
        const days = Number(ttl);
        await teamApi(teamId).createAppSnapshot({ scopeId: app.app_scope_id, ...(days > 0 ? { ttlDays: days } : {}) });
        setNote('Preview created.');
        setNonce((n) => n + 1);
      }
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  // A snapshot can be this app's own recovery copy (a pinned archive, the copy taken before a
  // restore), so a delete is asked for first and names what goes.
  const [confirmSnap, setConfirmSnap] = useState<{ id: string; kind: string; expiresAt: string | null | undefined } | null>(null);

  const doDelete = async (id: string) => {
    setBusyId(id);
    setNote(null);
    try {
      if (!DEV_MOCK) {
        await teamApi(teamId).deleteAppSnapshot({ scopeId: app.app_scope_id, snapshotId: id });
        setNonce((n) => n + 1);
      }
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const COLS = '1.2fr 2fr 1fr 1.2fr 1fr';
  // The persistent test environment renders first (owner-only, self-hiding);
  // the ephemeral data-fork Previews follow, even while they load or fail to load.
  const snapshotSection = err ? (
    <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--status-danger-fg)' }}>Couldn’t load previews — {err}</div>
  ) : !snaps ? (
    <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>Loading previews…</div>
  ) : (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ ...card, padding: 20, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Eyebrow>Previews</Eyebrow>
        <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          A preview is a full copy of this app’s data at a moment in time — try things on it without touching the live app.
        </span>
        <div style={{ flex: 1 }} />
        <Select size="sm" value={ttl} onChange={(e) => setTtl(e.target.value)} options={TTL_CHOICES.map((t) => ({ value: t.value, label: t.label }))} style={{ width: 170 }} />
        <Button onClick={doCreate} disabled={creating}>{creating ? 'Creating…' : 'Create preview'}</Button>
      </div>
      {note && <div style={{ ...card, padding: '10px 16px', fontSize: 12.5, color: 'var(--text-secondary)' }}>{note}</div>}
      <HonestyBanner>A preview is not the live app: it receives no traffic, integrations are off, and it is deleted automatically when it expires. Previews contain real data — the same access rules apply.</HonestyBanner>
      <Dialog
        open={confirmSnap !== null}
        title={confirmSnap ? `Delete ${confirmSnap.kind} ${shortId(confirmSnap.id)}?` : ''}
        danger
        confirmLabel="Delete"
        onCancel={() => setConfirmSnap(null)}
        onConfirm={() => {
          const id = confirmSnap?.id;
          setConfirmSnap(null);
          if (id) void doDelete(id);
        }}
      >
        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
          Deletes this copy of the app’s data and its URL. It cannot be undone, and it is not backed up.{' '}
          {confirmSnap?.expiresAt ? `Otherwise it ${expiresIn(confirmSnap.expiresAt)} and is deleted then.` : 'It has no expiry, so it is kept until someone deletes it.'}
        </div>
      </Dialog>
      {snaps.length === 0 ? (
        <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>No previews yet.</div>
      ) : (
        <div style={{ ...card, overflow: 'hidden' }}>
          <div className="m-hide" style={{ display: 'grid', gridTemplateColumns: COLS, alignItems: 'center', height: 36, padding: '0 16px', fontSize: 11, fontWeight: 500, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-tertiary)', borderBottom: '1px solid var(--border-subtle)' }}>
            <span>Preview</span><span>URL</span><span>Taken</span><span>Retention</span><span />
          </div>
          {snaps.map((s, i) => (
            <div className="m-row" key={s.id} style={{ display: 'grid', gridTemplateColumns: COLS, alignItems: 'center', minHeight: 44, padding: '8px 16px', fontSize: 13, borderBottom: i === snaps.length - 1 ? 'none' : '1px solid var(--border-subtle)' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <MonoTag>{shortId(s.id)}</MonoTag>
                <Pill kind="neutral">{s.kind}</Pill>
              </span>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {s.url ? (
                  <a href={`https://${s.url}`} target="_blank" rel="noreferrer" style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text-brand)', textDecoration: 'none' }}>
                    {s.url} ↗
                  </a>
                ) : (
                  <span style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>—</span>
                )}
                {/* A per-PR preview's own sign-in callback (#1704). A team auth server gets the
                    preview its own client automatically; an external issuer needs this registered. */}
                {s.kind === 'preview' && s.url && (
                  <span
                    title="Sign-in callback. A team auth server registers it for the preview automatically; an external issuer needs it registered, and the preview gets no copy of the app's own client."
                    style={{ display: 'block', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis' }}
                  >
                    sign-in callback {oidcCallbackUrl(s.url)}
                  </span>
                )}
              </span>
              <span data-label="Taken" style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>{s.forkedAt ? relativeTime(s.forkedAt) : '—'}</span>
              <span data-label="Retention" style={{ fontSize: 12 }}>
                <Pill kind={s.expiresAt ? 'warning' : 'neutral'}>{expiresIn(s.expiresAt)}</Pill>
              </span>
              <span style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Button variant="ghost" onClick={() => setConfirmSnap({ id: s.id, kind: s.kind, expiresAt: s.expiresAt })} disabled={busyId === s.id}>
                  {busyId === s.id ? 'Deleting…' : 'Delete'}
                </Button>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <TestEnvironment teamId={teamId} app={app} canClaimOwnerSeat={canClaimOwnerSeat} />
      {snapshotSection}
    </div>
  );
}

/** The rows of a dump's tables. One holding bytes writes them under `tagged`, and a file may hold anything. */
const dumpRowCount = (tables: readonly { rows: unknown[][] | { tagged: unknown[][] } }[]): number =>
  tables.reduce((n, t) => n + ((Array.isArray(t.rows) ? t.rows : t.rows?.tagged)?.length ?? 0), 0);

/**
 * Export & import (preview-and-snapshots.md §8 — the dashboard half of the CLI's
 * `scope pull`/`scope restore`). Export downloads the app's data as a `.dump.json`
 * the CLI accepts; Import replaces the app's data with an uploaded dump — behind a
 * danger dialog, and always after the platform forks a safety preview (visible in
 * the Previews tab). Import is a team owner's or admin's (#2573): a restore replaces
 * the app's permission state with the file's too.
 */
function ExportImport({ teamId, app, canRestore }: { teamId: string; app: AppRow; canRestore: boolean }) {
  const [exporting, setExporting] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [pending, setPending] = useState<{ name: string; tables: DumpTable[]; stores: DumpStore[]; rows: number; masked: boolean } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const doExport = async () => {
    setExporting(true);
    setNote(null);
    try {
      if (DEV_MOCK) {
        setNote('Export is not available in the preview.');
        return;
      }
      const dump = await downloadAppExport(teamId, app.app_scope_id);
      const rows = dumpRowCount(dump.tables);
      setNote(
        dump.masked
          ? `Exported ${dump.tables.length} tables (${rows} rows). Recognized personal data is pseudonymized — plausible fake values, not real ones — and free text reads [masked]. It is not anonymized: a rare combination can still re-identify, so treat the file as personal data. Full-fidelity export is a CLI/staff affordance.`
          : `Exported ${dump.tables.length} tables (${rows} rows), full fidelity — treat the file as production data.`,
      );
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  };

  const onFile = async (file: File | undefined) => {
    setNote(null);
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as { tables?: DumpTable[]; stores?: DumpStore[]; masked?: unknown };
      if (!Array.isArray(parsed.tables) || parsed.tables.length === 0) {
        throw new Error(`${file.name} is not a scope dump (no tables) — expected a .dump.json export`);
      }
      const rows = dumpRowCount(parsed.tables);
      setPending({ name: file.name, tables: parsed.tables, stores: parsed.stores ?? [], rows, masked: parsed.masked === true });
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const doRestore = async () => {
    if (!pending) return;
    setRestoring(true);
    setNote(null);
    try {
      if (DEV_MOCK) {
        setNote('Import is not available in the preview.');
      } else {
        const r = await teamApi(teamId).restoreInstalledApp({ scopeId: app.app_scope_id, tables: pending.tables, stores: pending.stores });
        // What the app had that the file does not carry, as the load recorded it: named, so nobody reads the import as whole.
        const missing = r.notPutBack?.length ? ` The file does not carry these, and they were not put back: ${r.notPutBack.join(', ')}.` : '';
        // A masked file's names and free text are made up and it carries nobody's access: said, so nobody reads it as the app put back.
        const masked = pending.masked
          ? ' This was a masked file: names and free text are made up, and nobody’s access to the app came back with it. It is for a copy to look at, not for putting an app back.'
          : '';
        setNote(`Imported ${r.tables} tables — the app now serves the uploaded data.${missing}${masked} The previous data lives on as preview ${shortId(r.safetyCopyId)} in the Previews tab.`);
      }
      setPending(null);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Eyebrow>Export &amp; import</Eyebrow>
        <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          Download this app’s data, or replace it with a dump — an export from here, <span style={{ fontFamily: 'var(--font-mono)' }}>substrat scope pull</span>, or a local dev world (<span style={{ fontFamily: 'var(--font-mono)' }}>.dump.json</span>; for <span style={{ fontFamily: 'var(--font-mono)' }}>.sqlite</span> files use <span style={{ fontFamily: 'var(--font-mono)' }}>substrat scope restore</span>).
        </span>
        <div style={{ flex: 1 }} />
        <Button onClick={doExport} disabled={exporting}>{exporting ? 'Exporting…' : 'Export data'}</Button>
        {canRestore && (
          <>
            <Button variant="secondary" onClick={() => fileRef.current?.click()} disabled={restoring}>Import data…</Button>
            <input ref={fileRef} type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={(e) => onFile(e.target.files?.[0])} />
          </>
        )}
      </div>
      {!canRestore && <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Replacing an app’s data needs an owner or admin of the team.</div>}
      {note && <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6 }}>{note}</div>}
      <Dialog
        open={pending !== null}
        title={`Replace ${app.name}’s data?`}
        danger
        confirmLabel={restoring ? 'Importing…' : 'Replace data'}
        confirmDisabled={restoring}
        onCancel={() => setPending(null)}
        onConfirm={doRestore}
      >
        <div style={{ background: 'var(--status-danger-bg)', borderRadius: 6, padding: '12px 14px', fontSize: 12.5, color: 'var(--status-danger-fg)', lineHeight: 1.6 }}>
          Importing <span style={{ fontFamily: 'var(--font-mono)' }}>{pending?.name}</span> ({pending?.tables.length} tables, {pending?.rows} rows):
          <div>→ ALL current data in {app.name} is replaced by the file’s</div>
          <div>→ a preview of today’s data is created first (kept 7 days)</div>
          <div>→ a pseudonymized export restores fake names, emails and phones over real ones</div>
          {pending?.masked && <div>→ this file is masked: everyone loses access to the app, the owner too</div>}
        </div>
      </Dialog>
    </div>
  );
}

/**
 * Personal data (D-74, GDPR Art. 15): everything this app holds about one person, downloaded to
 * answer their access request. The package is the person's rows and events, with everyone else in
 * them masked by the platform; the page is the same package as one HTML file for the person.
 *
 * Each request is recorded in Audit › Activity under the signed-in member's name, with its
 * reference and the identity confirmation, and never its content. Owner and admin only: the
 * dashboard scope refuses anyone else, and this only decides what to draw.
 */
function PersonalData({ teamId, app, canRequest }: { teamId: string; app: AppRow; canRequest: boolean }) {
  const [subjectId, setSubjectId] = useState('');
  const [reference, setReference] = useState('');
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // The collected package, kept until the next request: every request writes a permanent audit row,
  // so a download the browser dropped is fetched again from here, never by asking again.
  const [result, setResult] = useState<{ stem: string; json: string; html: string } | null>(null);
  const ready = subjectId.trim() !== '' && reference.trim() !== '' && !/[\r\n]/.test(reference) && verified;

  const save = (name: string, body: string, type: string) => {
    const url = URL.createObjectURL(new Blob([body], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    // Some browsers start the download after `click()` returns; revoking now can cancel it.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const request = async () => {
    setBusy(true);
    setNote(null);
    setResult(null);
    try {
      if (DEV_MOCK) {
        setNote('Personal data requests are not available in the preview.');
        return;
      }
      const r = await teamApi(teamId).subjectAccess({
        scopeId: app.app_scope_id,
        subjectId: subjectId.trim(),
        reference: reference.trim(),
        requesterVerified: true,
      });
      const collected = {
        stem: `personal-data__${subjectId.trim()}__${r.receipt.generatedAt.slice(0, 10)}`,
        json: JSON.stringify(r.package, null, 2),
        html: r.html,
      };
      setResult(collected);
      // One download started for the member; the page, and the package again, are buttons below.
      save(`${collected.stem}.json`, collected.json, 'application/json');
      const receipt = r.receipt as { events?: number; records?: { rows: number }[]; unreachedEntities?: unknown[]; hookEntities?: unknown[] };
      const rows = (receipt.records ?? []).reduce((n, x) => n + x.rows, 0);
      const unreached = (receipt.unreachedEntities?.length ?? 0) + (receipt.hookEntities?.length ?? 0);
      setNote(
        `Collected ${receipt.events ?? 0} events and ${rows} records about this person. The JSON package is downloading; ` +
          'download the HTML page for them below, and either file again if one did not arrive. ' +
          (unreached > 0 ? `${unreached} kinds of record this app keeps could not be searched by person; the package names them. ` : '') +
          'Review it before you send it: the platform masks other people it can recognize, and the rest is yours to check. The request is recorded in Audit under your name.',
      );
      setSubjectId('');
      setReference('');
      setVerified(false);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Eyebrow>Personal data</Eyebrow>
        <span style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>
          Download everything {app.name} holds about one person, to answer their request for a copy of their data.
        </span>
      </div>
      {!canRequest ? (
        <div style={{ fontSize: 12.5, color: 'var(--text-tertiary)' }}>Answering a personal data request needs an owner or admin of the team.</div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <Input label="Person’s id in this app" mono value={subjectId} onChange={(e) => setSubjectId(e.target.value)} style={{ width: 300 }} />
            <Input label="Request reference" placeholder="e.g. a ticket number or the date it arrived" value={reference} onChange={(e) => setReference(e.target.value)} style={{ width: 300 }} />
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
            The reference is kept in the audit log for good. Do not type the person’s name or email into it.
          </div>
          <Checkbox label="I have checked that the person asking is who they say they are" checked={verified} onChange={setVerified} style={{ fontSize: 12.5 }} />
          <div>
            <Button onClick={request} disabled={!ready || busy}>{busy ? 'Collecting…' : 'Download personal data'}</Button>
          </div>
        </>
      )}
      {note && <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6 }}>{note}</div>}
      {result && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button variant="secondary" onClick={() => save(`${result.stem}.json`, result.json, 'application/json')}>Download package (JSON)</Button>
          <Button variant="secondary" onClick={() => save(`${result.stem}.html`, result.html, 'text/html')}>Download page (HTML)</Button>
        </div>
      )}
    </div>
  );
}

const DATA_PAGE = 50;

/**
 * The Data tab — a read-only browser of the app's OWN database (kernel-design §5.4's
 * admin-query RPC). Left: the tables of this scope's DB (the vertical's own, plus the
 * `_substrat_*` spine grouped apart). Right: a paged view of the selected table.
 * Read-only by design — raw writes would bypass the event log and forge invariants.
 */
/**
 * `scopeId` reads that one scope and no other: a named environment's (#3648), whose page must
 * not offer production's scopes under its name. Without it, the app's scopes, from its own.
 */
function DataBrowser({ teamId, app, scopeId: only }: { teamId: string; app: AppRow; scopeId?: string }) {
  const [scopes, setScopes] = useState<AppScope[] | null>(null);
  const [activeScope, setActiveScope] = useState<string>(only ?? app.app_scope_id);
  const [tables, setTables] = useState<ScopeTable[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [page, setPage] = useState<ScopeTablePage | null>(null);
  const [offset, setOffset] = useState(0);
  const [pageErr, setPageErr] = useState<string | null>(null);
  // The model's table→(entity, id column) mapping (#1235, #1398): a record's
  // history is keyed by entity TYPE, and the table alone names neither that nor
  // which of its columns identifies a row. Absent (no model.json, or a version
  // pushed before #1214) ⇒ no history affordance rather than a guess.
  //
  // Read for the ACTIVE scope, not the app's default one: a version is bound per
  // scope, so a multi-scope vertical can have the site you are browsing pinned a
  // version behind the app — and a mapping from the wrong version names the wrong
  // entity for a table, which reads as a record with no history rather than as a
  // mistake.
  const [tableEntity, setTableEntity] = useState<Record<string, TimelineTarget>>({});
  // The record whose history is open, and the scope it was opened IN (#1235). The
  // scope is part of the selection rather than read from `activeScope` at render:
  // a row belongs to the database it was read from, and switching the scope
  // switcher underneath an open timeline would otherwise re-ask the new scope for
  // an id it has never held — answering "no events recorded", confidently and
  // wrongly, about a record that has a history one scope over.
  const [history, setHistory] = useState<{ scopeId: string; entityType: string; entityId: string; stateField?: string; lifecycle?: EmittedLifecycle } | null>(null);

  useEffect(() => {
    if (DEV_MOCK) {
      setTableEntity(MOCK_TIMELINE_TARGETS);
      return;
    }
    let live = true;
    setTableEntity({});
    api
      .appModel(teamId, activeScope)
      .then((v) => {
        const entities = v.running?.model?.entities;
        if (!live || !entities) return;
        setTableEntity(timelineTargets(entities, v.running?.model?.lifecycles));
      })
      // No model is a fine state — the key column simply stays plain text.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [teamId, activeScope]);

  // The scopes this app spans (M4). A multi-scope vertical (Manyfold: one site per scope) has
  // several; the switcher below picks which one's database to browse. On 404/empty — or a
  // single-scope app — this falls back to just the app scope, so no switcher shows and nothing
  // changes for the common case.
  const fallbackScopes: AppScope[] = [{ scopeId: only ?? app.app_scope_id, name: app.name, status: 'active', isDefault: true }];
  useEffect(() => {
    setActiveScope(only ?? app.app_scope_id);
    if (only) {
      setScopes(fallbackScopes);
      return;
    }
    if (DEV_MOCK) {
      setScopes(MOCK_APP_SCOPES);
      return;
    }
    let live = true;
    teamApi(teamId)
      .appScopes({ scopeId: app.app_scope_id })
      .then((ss) => live && setScopes(ss.length ? ss : fallbackScopes))
      .catch(() => live && setScopes(fallbackScopes));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teamId, app.app_scope_id, app.name, only]);

  // The table list for the ACTIVE scope. Auto-select the first non-system table (the vertical's
  // own data is what you usually want), falling back to the first table of any kind.
  useEffect(() => {
    if (DEV_MOCK) {
      setTables(MOCK_SCOPE_TABLES);
      setSelected(MOCK_SCOPE_TABLES.find((t) => !t.system)?.name ?? MOCK_SCOPE_TABLES[0]?.name ?? null);
      return;
    }
    let live = true;
    setTables(null);
    setErr(null);
    setSelected(null);
    // The open record belonged to the scope we just left, and its table selection
    // is gone with it.
    setHistory(null);
    api
      .appTables(teamId, activeScope)
      .then((ts) => {
        if (!live) return;
        setTables(ts);
        setSelected(ts.find((t) => !t.system)?.name ?? ts[0]?.name ?? null);
      })
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [teamId, activeScope]);

  // A page of the selected table. Refetch on table change (offset reset) or paging.
  useEffect(() => {
    if (!selected) return;
    setPageErr(null);
    if (DEV_MOCK) {
      const mock = MOCK_SCOPE_TABLE_PAGES[selected];
      const rowCount = tables?.find((t) => t.name === selected)?.rowCount ?? mock?.rows.length ?? 0;
      setPage(
        mock
          ? { table: selected, columns: mock.columns, rows: mock.rows, rowCount, limit: DATA_PAGE, offset: 0 }
          : { table: selected, columns: [], rows: [], rowCount, limit: DATA_PAGE, offset: 0 },
      );
      return;
    }
    let live = true;
    setPage(null);
    api
      .appTableRows(teamId, activeScope, selected, { limit: DATA_PAGE, offset })
      .then((p) => live && setPage(p))
      .catch((e) => live && setPageErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [teamId, activeScope, selected, offset, tables]);

  const pickTable = (name: string) => {
    setSelected(name);
    setOffset(0);
  };

  if (err) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--status-danger-fg)' }}>Couldn’t load the database — {err}</div>;
  if (!tables) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>Loading database…</div>;

  const list = scopes ?? fallbackScopes;
  const multi = list.length > 1;
  const activeName = list.find((s) => s.scopeId === activeScope)?.name ?? 'this scope';

  const switcher = multi ? (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>Scope</span>
      <Select
        size="sm"
        value={activeScope}
        onChange={(e) => {
          setActiveScope(e.target.value);
          setOffset(0);
        }}
        options={list.map((s) => ({ value: s.scopeId, label: s.isDefault ? `${s.name} (app)` : s.name }))}
        style={{ maxWidth: 260 }}
      />
    </div>
  ) : null;

  const banner = (
    <HonestyBanner>
      Read-only. {multi ? <>Browsing the <strong>{activeName}</strong> scope — this app spans {list.length} scopes. </> : null}
      This is the app’s live database — one Durable Object per scope, personal data included, as stored. Every read is audited. Rows can’t be edited here: writes go
      through the app’s operations so the event log and invariants stay intact.
    </HonestyBanner>
  );

  if (tables.length === 0)
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {banner}
        {switcher}
        <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>This scope’s database has no tables yet.</div>
      </div>
    );

  const own = tables.filter((t) => !t.system);
  const system = tables.filter((t) => t.system);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {banner}
      {switcher}
      <div className="m-stack" style={{ display: 'grid', gridTemplateColumns: '240px 1fr', gap: 16, alignItems: 'start' }}>
        <div style={{ ...card, overflow: 'hidden' }}>
          <TableGroup label="Tables" tables={own} selected={selected} onPick={pickTable} />
          {system.length > 0 && <TableGroup label="System" tables={system} selected={selected} onPick={pickTable} />}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
          <SqlConsole teamId={teamId} scopeId={activeScope} />
          <div style={{ ...card, overflow: 'hidden' }}>
            {!selected ? (
              <div style={{ padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>Select a table.</div>
            ) : pageErr ? (
              <div style={{ padding: 20, fontSize: 13, color: 'var(--status-danger-fg)' }}>Couldn’t load {selected} — {pageErr}</div>
            ) : !page ? (
              <div style={{ padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>Loading {selected}…</div>
            ) : (
              <TablePage
                page={page}
                onPrev={() => setOffset((o) => Math.max(0, o - DATA_PAGE))}
                onNext={() => setOffset((o) => o + DATA_PAGE)}
                target={tableEntity[page.table]}
                onOpenHistory={(entityType, entityId) =>
                  setHistory({ scopeId: activeScope, entityType, entityId, stateField: tableEntity[page.table]?.stateField, lifecycle: tableEntity[page.table]?.lifecycle })
                }
              />
            )}
          </div>
        </div>
      </div>
      {history && (
        <EntityTimeline
          teamId={teamId}
          scopeId={history.scopeId}
          entityType={history.entityType}
          entityId={history.entityId}
          stateField={history.stateField}
          lifecycle={history.lifecycle}
          onClose={() => setHistory(null)}
        />
      )}
    </div>
  );
}

/**
 * The SQL console (#219) — one read-only statement against the app's live database.
 * Collapsed by default: the table browser answers most questions; the console is for
 * the join or filter it can't. Read-only is ENFORCED below the seam (the platform
 * rejects any write shape and rolls back regardless), so the worst a query can do here
 * is come back truncated or refused with the gate's message.
 */
function SqlConsole({ teamId, scopeId }: { teamId: string; scopeId: string }) {
  const [open, setOpen] = useState(false);
  const [sql, setSql] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ScopeQueryResult | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const run = () => {
    if (!sql.trim() || running) return;
    if (DEV_MOCK) {
      setErr(null);
      setResult({ columns: ['note'], rows: [['The mock preview has no live database — run against a real app.']], truncated: false });
      return;
    }
    setRunning(true);
    setErr(null);
    api
      .appQuery(teamId, scopeId, sql)
      .then((r) => setResult(r))
      .catch((e) => {
        setResult(null);
        setErr(e instanceof Error ? e.message : String(e));
      })
      .finally(() => setRunning(false));
  };

  if (!open) {
    return (
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        &gt;_ SQL console — run a read-only SELECT…
      </Button>
    );
  }

  return (
    <div style={{ ...card, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderBottom: '1px solid var(--border-subtle)' }}>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, color: 'var(--text-primary)' }}>SQL console</span>
        <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>read-only · one SELECT · audited</span>
        <div style={{ flex: 1 }} />
        <Button variant="secondary" size="sm" onClick={() => setOpen(false)}>Hide</Button>
      </div>
      <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <Textarea
          mono
          value={sql}
          onChange={(e) => setSql(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              run();
            }
          }}
          placeholder="SELECT … FROM … WHERE …"
          rows={3}
          spellCheck={false}
        />
        <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>Reads this app’s data as stored, including personal data. Every query is recorded in the access log.</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Button variant="secondary" size="sm" onClick={run} disabled={!sql.trim() || running}>
            {running ? 'Running…' : 'Run'}
          </Button>
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>⌘⏎ to run</span>
          {result?.truncated && (
            <span style={{ fontSize: 11.5, color: 'var(--status-warning-fg, var(--text-secondary))' }}>Showing the first {result.rows.length} rows — narrow the query for the rest.</span>
          )}
        </div>
        {err && <div style={{ fontSize: 12.5, color: 'var(--status-danger-fg)', fontFamily: 'var(--font-mono)' }}>{err}</div>}
      </div>
      {result && !err && (
        result.columns.length === 0 || result.rows.length === 0 ? (
          <div style={{ padding: '0 14px 14px', fontSize: 13, color: 'var(--text-tertiary)' }}>No rows.</div>
        ) : (
          <div style={{ borderTop: '1px solid var(--border-subtle)' }}>
            <Table
              label="Query result"
              columns={result.columns.map((col, ci): TableColumn<unknown[]> => ({ header: col, mono: true, render: (row) => <DataCell cell={row[ci]} /> }))}
              rows={result.rows}
            />
          </div>
        )
      )}
    </div>
  );
}

/** One stored value in a table of rows: a `null` says so, and a long value clips with its whole text on hover. */
function DataCell({ cell, children }: { cell: unknown; children?: React.ReactNode }) {
  const text = cell == null ? 'null' : String(cell);
  return (
    <span title={text} style={{ display: 'block', color: cell == null ? 'var(--text-tertiary)' : 'var(--text-primary)', whiteSpace: 'nowrap', maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis' }}>
      {children ?? text}
    </span>
  );
}

function TableGroup({ label, tables, selected, onPick }: { label: string; tables: ScopeTable[]; selected: string | null; onPick: (name: string) => void }) {
  return (
    <div>
      <div style={{ padding: '10px 14px 6px', fontSize: 10.5, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>{label}</div>
      {tables.map((t) => (
        <button
          key={t.name}
          type="button"
          onClick={() => onPick(t.name)}
          style={{
            display: 'flex', alignItems: 'center', gap: 8, width: '100%', border: 0, cursor: 'pointer', textAlign: 'left',
            padding: '7px 14px', fontSize: 12.5,
            background: selected === t.name ? 'var(--surface-brand-subtle)' : 'transparent',
            color: selected === t.name ? 'var(--text-brand)' : 'var(--text-secondary)',
          }}
        >
          <span style={{ flex: 1, fontFamily: 'var(--font-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name}</span>
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{t.rowCount}</span>
        </button>
      ))}
    </div>
  );
}

function TablePage({
  page,
  onPrev,
  onNext,
  target,
  onOpenHistory,
}: {
  page: ScopeTablePage;
  onPrev: () => void;
  onNext: () => void;
  /** The model entity this table holds and the column identifying a row — see `timelineTargets`. */
  target?: TimelineTarget;
  onOpenHistory?: (entityType: string, entityId: string) => void;
}) {
  const from = page.rowCount === 0 ? 0 : page.offset + 1;
  const to = page.offset + page.rows.length;
  const hasPrev = page.offset > 0;
  const hasNext = to < page.rowCount;
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderBottom: '1px solid var(--border-subtle)' }}>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, color: 'var(--text-primary)' }}>{page.table}</span>
        <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>{from}–{to} of {page.rowCount}</span>
        <div style={{ flex: 1 }} />
        <Button variant="secondary" size="sm" onClick={onPrev} disabled={!hasPrev}>← Prev</Button>
        <Button variant="secondary" size="sm" onClick={onNext} disabled={!hasNext}>Next →</Button>
      </div>
      {page.columns.length === 0 ? (
        <div style={{ padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>This table is empty.</div>
      ) : (
        <Table
          label={page.table}
          emptyText="This table is empty."
          columns={page.columns.map((col, j): TableColumn<unknown[]> => ({
            header: col,
            mono: true,
            render: (row) => {
              const cell = row[j];
              // The record's declared key column is the way into its story (#1235,
              // #1398), and only when the model says which entity this table holds —
              // guessing either would render "nothing ever happened" for a wrong
              // guess. Which column that is comes from `primaryKey`, not from the
              // name `id`: an entity keyed on anything else has a history too.
              const opens =
                onOpenHistory !== undefined &&
                target !== undefined &&
                page.columns[j] === target.idColumn &&
                cell != null;
              return (
                <DataCell cell={cell}>
                  {opens ? (
                    <button
                      type="button"
                      onClick={() => onOpenHistory!(target!.entityType, String(cell))}
                      title="show this record's history"
                      style={{ background: 'none', border: 0, padding: 0, font: 'inherit', color: 'var(--text-brand)', cursor: 'pointer', textDecoration: 'underline' }}
                    >
                      {String(cell)}
                    </button>
                  ) : undefined}
                </DataCell>
              );
            },
          }))}
          rows={page.rows}
        />
      )}
    </div>
  );
}

/**
 * The Environment section (under Settings) — a REAL settings form driven by the vertical's declared env-spec
 * (placeholder + description per key) plus this app's stored values. Secret values are
 * write-only: never sent back, shown as "set" and left blank to keep. Values are stored
 * on the account; saving also attempts live delivery to the running app.
 */
export function EnvVars({ teamId, app }: { teamId: string; app: AppRow }) {
  const [view, setView] = useState<AppEnvView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [importOpen, setImportOpen] = useState(false);

  useEffect(() => {
    if (DEV_MOCK) {
      setView(MOCK_APP_ENV);
      return;
    }
    let live = true;
    setView(null);
    setErr(null);
    teamApi(teamId)
      .getAppEnv({ scopeId: app.app_scope_id })
      .then((v) => live && setView(v))
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id, nonce]);

  // Seed the inputs when a fresh view loads: non-secrets prefill their current value (or
  // the spec default); secrets start blank (write-only — the value is never returned).
  useEffect(() => {
    if (!view) return;
    const byKey = new Map(view.values.map((v) => [v.key, v]));
    const next: Record<string, string> = {};
    for (const s of view.spec) next[s.key] = s.secret ? '' : byKey.get(s.key)?.value ?? s.default ?? '';
    for (const v of view.values) if (!view.spec.some((s) => s.key === v.key)) next[v.key] = v.isSecret ? '' : v.value ?? '';
    setInputs(next);
  }, [view]);

  if (err) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--status-danger-fg)' }}>Couldn’t load configuration — {err}</div>;
  if (!view) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>Loading configuration…</div>;

  const specKeys = new Set(view.spec.map((s) => s.key));
  const valueByKey = new Map(view.values.map((v) => [v.key, v]));
  const custom = view.values.filter((v) => !specKeys.has(v.key));
  const groups = new Map<string, typeof view.spec>();
  for (const s of view.spec) {
    const g = s.group ?? 'General';
    (groups.get(g) ?? groups.set(g, []).get(g)!).push(s);
  }

  const set = (key: string, val: string) => setInputs((m) => ({ ...m, [key]: val }));

  const saveEntries = async (entries: EnvEntry[]) => {
    const r = DEV_MOCK ? { saved: entries.length, delivered: true } : await teamApi(teamId).setAppEnv({ scopeId: app.app_scope_id, entries });
    setNote(r.delivered
      ? `Saved and applied to the running app (${r.saved} value${r.saved === 1 ? '' : 's'}).`
      : ('note' in r ? r.note : undefined) ?? `Saved ${r.saved} value${r.saved === 1 ? '' : 's'}.`);
    setNonce((n) => n + 1);
  };

  const save = async () => {
    const entries: Array<{ key: string; value: string; secret: boolean }> = [];
    for (const s of view.spec) {
      const val = inputs[s.key] ?? '';
      if (val !== '') entries.push({ key: s.key, value: val, secret: s.secret });
    }
    for (const v of custom) {
      const val = inputs[v.key] ?? '';
      if (val !== '') entries.push({ key: v.key, value: val, secret: v.isSecret });
    }
    if (entries.length === 0) {
      setNote('Nothing to save — enter a value (blank leaves a secret unchanged).');
      return;
    }
    setSaving(true);
    setNote(null);
    try {
      await saveEntries(entries);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (key: string) => {
    if (DEV_MOCK) return;
    setNote(null);
    try {
      const r = await teamApi(teamId).deleteAppEnv({ scopeId: app.app_scope_id, key });
      // Said either way: removed from the running app too, or removed here while the app still holds it.
      setNote(r.removedFromApp ? `Removed ${key} here and from the running app.`
        : (r.note ?? `Removed ${key} here, but the running app did not confirm it no longer holds it. Save a new value to replace it there.`));
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
    setNonce((n) => n + 1);
  };

  const field = (
    key: string,
    opts: { label?: string; description?: string; placeholder?: string; required?: boolean; secret: boolean; hasValue: boolean; kind?: string },
  ) => (
    <div key={key} style={{ padding: '14px 16px', borderBottom: '1px solid var(--border-subtle)' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
        <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-primary)' }}>{opts.label ?? key}</span>
        <MonoTag color="var(--text-tertiary)">{key}</MonoTag>
        {opts.required && <span style={{ fontSize: 11, color: 'var(--status-danger-fg)' }}>required</span>}
        {opts.secret && <Pill kind={opts.hasValue ? 'success' : 'neutral'}>{opts.hasValue ? 'secret · set' : 'secret'}</Pill>}
        <div style={{ flex: 1 }} />
        {opts.hasValue && (
          <IconButton size="sm" label="Remove" onClick={() => remove(key)} style={{ color: 'var(--text-tertiary)' }}><Ic name="trash" size={14} /></IconButton>
        )}
      </div>
      {opts.description && <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginBottom: 8, lineHeight: 1.5 }}>{opts.description}</div>}
      {opts.kind === 'model' ? <ModelSettingPicker value={inputs[key] ?? ''} catalog={view.modelCatalog} onChange={(value) => set(key, value)} /> : <Input
        type={opts.secret ? 'password' : 'text'}
        mono={!opts.secret}
        value={inputs[key] ?? ''}
        onChange={(e) => set(key, e.target.value)}
        placeholder={opts.secret && opts.hasValue ? '•••••••• (set — leave blank to keep)' : opts.placeholder ?? ''}
        style={{ maxWidth: 460 }}
      />}
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <HonestyBanner>
        Configuration is stored on your account and delivered to the running app immediately — a hosted app
        reads its per-scope config at runtime. Secret values are write-only — masked, never shown again; leave a
        secret blank to keep it. If a save can't reach the app, it says so rather than pretending it applied.
      </HonestyBanner>

      <div><Button variant="secondary" onClick={() => setImportOpen(true)}>Add from .env</Button></div>
      {importOpen && <EnvImport spec={view.spec} values={view.values} onSave={saveEntries} onClose={() => setImportOpen(false)} />}

      {view.spec.length === 0 && custom.length === 0 ? (
        <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>
          This app declares no configuration.
        </div>
      ) : (
        <>
          {[...groups.entries()].map(([group, specs]) => (
            <div key={group} style={{ ...card, overflow: 'hidden' }}>
              <div style={{ padding: '10px 16px', fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-tertiary)', borderBottom: '1px solid var(--border-subtle)' }}>{group}</div>
              {specs.map((s) =>
                field(s.key, {
                  ...(s.label !== undefined ? { label: s.label } : {}),
                  description: s.description,
                  ...(s.placeholder !== undefined ? { placeholder: s.placeholder } : {}),
                  required: s.required,
                  secret: s.secret,
                  ...(s.kind ? { kind: s.kind } : {}),
                  hasValue: valueByKey.get(s.key)?.hasValue ?? false,
                }),
              )}
            </div>
          ))}
          {custom.length > 0 && (
            <div style={{ ...card, overflow: 'hidden' }}>
              <div style={{ padding: '10px 16px', fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-tertiary)', borderBottom: '1px solid var(--border-subtle)' }}>Other</div>
              {custom.map((v) => field(v.key, { secret: v.isSecret, hasValue: v.hasValue }))}
            </div>
          )}
        </>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        {note && <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{note}</span>}
        <div style={{ flex: 1 }} />
        <Button onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save configuration'}</Button>
      </div>
    </div>
  );
}

/**
 * Domains (K-26 multi-surface): one scope can front several apps — the hostname
 * decides which surface the vertical serves, so this tab is where a second surface
 * (or a custom domain) gets its URL. A platform hostname is minted from the app's
 * own label and is live immediately (it rides the wildcard cert); a custom domain
 * lands `pending` and walks the DNS-validation lifecycle. The default hostname can't
 * be removed here — deleting the app retires it.
 */
/** Sentinel option: reveal a free-text field for a surface the vertical didn't declare. */
const OTHER_SURFACE = '__other__';

export function AppDomains({ teamId, app, authServers, canManageApp }: { teamId: string; app: AppRow; authServers: AppRow[]; canManageApp: boolean }) {
  const [view, setView] = useState<AppHostnamesView | null>(null);
  // The issuer the app signs in at when it is NOT one of the team's Auth Servers (#2904): the
  // platform registers a team Auth Server's callbacks itself, and cannot reach anyone else's.
  const [externalIssuer, setExternalIssuer] = useState<string | null>(null);
  useEffect(() => {
    if (DEV_MOCK) return;
    let live = true;
    teamApi(teamId)
      .getAppAuth({ scopeId: app.app_scope_id })
      .then((v) => {
        const issuer = v.auth?.issuer;
        const team = authServers.some((a) => a.hostname && `https://${a.hostname}` === issuer);
        if (live) setExternalIssuer(issuer && !team ? issuer : null);
      })
      .catch(() => live && setExternalIssuer(null));
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id, authServers]);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [surface, setSurface] = useState('');
  const [otherSurface, setOtherSurface] = useState(false);
  const [domain, setDomain] = useState('');
  const [adding, setAdding] = useState(false);
  const [toRemove, setToRemove] = useState<AppHostnameRow | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [openRecords, setOpenRecords] = useState<string | null>(null);

  useEffect(() => {
    if (DEV_MOCK) {
      setView(MOCK_APP_HOSTNAMES);
      return;
    }
    let live = true;
    setView(null);
    setErr(null);
    teamApi(teamId)
      .listAppHostnames({ scopeId: app.app_scope_id })
      .then((v) => live && setView(v))
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id, nonce]);

  if (err) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--status-danger-fg)' }}>Couldn’t load hostnames — {err}</div>;
  if (!view) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>Loading hostnames…</div>;

  const surfaceLabel = (name: string) => view.surfaces.find((s) => s.name === name)?.label;
  const statusKind = (s: string) => (s === 'active' ? 'success' : s === 'failed' ? 'danger' : 'info');
  // The picker's menu: the vertical's DECLARED surfaces when it names them (package.json
  // `substrat.surfaces`), else the surfaces already bound ∪ the conventional `app`, so a
  // vertical that declares none still gets a usable menu instead of a blank text box.
  const surfaceChoices: DeclaredSurface[] = view.surfaces.length > 0
    ? view.surfaces
    : [...new Set(['app', ...view.bindings.map((b) => b.surface)])].map((name) => ({ name, label: name }));

  const add = async () => {
    const chosen = surface.trim();
    if (!chosen) {
      setNote('Name the surface the hostname should serve — e.g. app, or a second surface your app renders.');
      return;
    }
    setAdding(true);
    setNote(null);
    try {
      const bound = await teamApi(teamId).addAppHostname({
        scopeId: app.app_scope_id,
        surface: chosen,
        ...(domain.trim() ? { domain: domain.trim() } : {}),
      });
      setNote(
        bound.status === 'active'
          ? `${bound.hostname} is live.`
          : bound.status === 'failed'
            ? `${bound.hostname} was recorded, but issuance failed — ${bound.statusNote ?? 'unknown error'}`
            : `${bound.hostname} recorded — publish the DNS records below, then it goes live once validation and the certificate complete.`,
      );
      setSurface('');
      setDomain('');
      setNonce((n) => n + 1);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setAdding(false);
    }
  };

  const remove = async () => {
    if (!toRemove) return;
    try {
      if (!DEV_MOCK) await teamApi(teamId).removeAppHostname({ scopeId: app.app_scope_id, hostname: toRemove.hostname });
      setNote(`${toRemove.hostname} unbound.`);
      setNonce((n) => n + 1);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setToRemove(null);
    }
  };

  // Re-poll a custom domain's issuance — a `failed` create is retried, a `verifying`
  // row re-checks DNS + cert state (same seam as the account-level Domains page).
  // Someone who may not manage apps reads the list again instead; the route refuses them the re-poll.
  const checkAgain = async (hostname: string) => {
    if (DEV_MOCK) return;
    setChecking(hostname);
    try {
      if (canManageApp) await teamApi(teamId).verifyDomain({ hostname });
      setNonce((n) => n + 1);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(null);
    }
  };

  const COLS = '2.4fr 1fr 1.4fr 1fr 40px';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {externalIssuer && (
        <div style={{ ...card, padding: '12px 16px', fontSize: 13, color: 'var(--text-secondary)' }}>
          This app signs in at an external issuer ({externalIssuer}). For each hostname you add, register its sign-in
          callback <span style={{ fontFamily: 'var(--font-mono)' }}>https://&lt;hostname&gt;/api/auth/callback</span> there.
        </div>
      )}
      <div style={{ ...card, overflow: 'hidden' }}>
        <div className="m-hide" style={{ display: 'grid', gridTemplateColumns: COLS, alignItems: 'center', height: 36, padding: '0 16px', fontSize: 11, fontWeight: 500, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-tertiary)', borderBottom: '1px solid var(--border-subtle)' }}>
          <span>Hostname</span><span>Surface</span><span>Status</span><span>Added</span><span />
        </div>
        {view.bindings.length === 0 && (
          <div style={{ padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>No hostnames bound yet.</div>
        )}
        {view.bindings.map((h) => {
          const isDefault = view.defaultHostname !== null && h.hostname === view.defaultHostname;
          const hasRecords = h.validationRecords.length > 0 && h.status !== 'active';
          const busy = checking === h.hostname;
          return (
            <div key={h.hostname} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
              <div className="m-row" style={{ display: 'grid', gridTemplateColumns: COLS, alignItems: 'center', height: 44, padding: '0 16px', fontSize: 13 }}>
                {h.status === 'active' ? (
                  <a href={`https://${h.hostname}`} target="_blank" rel="noreferrer" style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    {h.hostname}<Ic name="external" size={11} />
                  </a>
                ) : (
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, color: 'var(--text-secondary)' }}>{h.hostname}</span>
                )}
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <MonoTag color="var(--text-secondary)">{h.surface}</MonoTag>
                  {surfaceLabel(h.surface) && <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{surfaceLabel(h.surface)}</span>}
                </span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Pill kind={statusKind(h.status)}>{h.status.charAt(0).toUpperCase() + h.status.slice(1)}</Pill>
                  {h.canonical && <MonoTag color="var(--text-tertiary)">canonical</MonoTag>}
                  {isDefault && <MonoTag color="var(--text-tertiary)">default</MonoTag>}
                  {h.status !== 'active' && (
                    <span
                      onClick={busy ? undefined : () => void checkAgain(h.hostname)}
                      style={{ fontSize: 12, color: 'var(--text-brand)', cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.5 : 1 }}
                    >
                      {busy ? 'Checking…' : canManageApp ? 'Check again' : 'Refresh'}
                    </span>
                  )}
                </span>
                <span data-label="Added" style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>{h.createdAt ? shortDate(h.createdAt) : '—'}</span>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 4 }}>
                  {hasRecords && (
                    <IconButton
                      size="sm"
                      label={`Show DNS records for ${h.hostname}`}
                      onClick={() => setOpenRecords((o) => (o === h.hostname ? null : h.hostname))}
                      style={{ color: 'var(--text-tertiary)', transform: openRecords === h.hostname ? 'rotate(180deg)' : 'none' }}
                    >
                      <Ic name="chevronDown" size={16} />
                    </IconButton>
                  )}
                  {isDefault ? null : (
                    <IconButton size="sm" label={`Remove ${h.hostname}`} onClick={() => setToRemove(h)} style={{ color: 'var(--text-tertiary)' }}>
                      <Ic name="trash" size={14} />
                    </IconButton>
                  )}
                </div>
              </div>
              {h.status === 'failed' && h.statusNote && (
                <div style={{ margin: '0 16px 12px', background: 'var(--status-danger-bg)', borderRadius: 6, padding: '10px 14px', fontSize: 12.5, color: 'var(--status-danger-fg)', lineHeight: 1.6 }}>
                  {h.statusNote}
                </div>
              )}
              {openRecords === h.hostname && hasRecords && (
                <div style={{ margin: '0 16px 14px' }}>
                  <DnsRecords records={h.validationRecords} />
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Eyebrow>Add hostname</Eyebrow>
        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
          Pick the surface the hostname should serve. Leave the domain blank to mint a platform
          hostname (live immediately — <span style={{ fontFamily: 'var(--font-mono)' }}>{view.defaultHostname ? `${view.defaultHostname.split('.')[0]}-<surface>.${view.defaultHostname.split('.').slice(1).join('.')}` : '<app>-<surface>.global.substrat.run'}</span>),
          or enter your own domain to start DNS validation.
        </div>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
          {/* Always a picker: the vertical's DECLARED surfaces when it names them, else
              the surfaces already bound ∪ the conventional `app`, so a vertical that never
              declared surfaces still gets a menu instead of a blank box. "Other…" keeps the
              free-text escape hatch — declaration is UX, not contract (worker.ts §hostnames). */}
          <Select
            label="Surface"
            value={otherSurface ? OTHER_SURFACE : surface}
            onChange={(e) => {
              if (e.target.value === OTHER_SURFACE) {
                setOtherSurface(true);
                setSurface('');
              } else {
                setOtherSurface(false);
                setSurface(e.target.value);
              }
            }}
            options={[
              { value: '', label: 'Choose a surface…' },
              ...surfaceChoices.map((s) => ({ value: s.name, label: s.label === s.name ? s.name : `${s.label} (${s.name})` })),
              { value: OTHER_SURFACE, label: 'Other…' },
            ]}
            style={{ width: 260 }}
          />
          {otherSurface && (
            <Input label="Surface name" placeholder="e.g. eka" mono value={surface} onChange={(e) => setSurface(e.target.value)} style={{ width: 200 }} />
          )}
          <Input label="Custom domain (optional)" placeholder="eka.example.com" mono value={domain} onChange={(e) => setDomain(e.target.value)} style={{ width: 260 }} />
          <Button onClick={add} disabled={adding}>{adding ? 'Binding…' : 'Add hostname'}</Button>
        </div>
        {note && <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{note}</span>}
      </div>

      <Dialog
        open={toRemove !== null}
        title={`Remove ${toRemove?.hostname ?? ''}?`}
        danger
        confirmLabel="Remove hostname"
        onCancel={() => setToRemove(null)}
        onConfirm={remove}
      >
        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
          Requests to <span style={{ fontFamily: 'var(--font-mono)' }}>{toRemove?.hostname}</span> stop
          resolving the moment you confirm.
          {toRemove?.canonical && (
            <>
              {' '}This is the <span style={{ fontFamily: 'var(--font-mono)' }}>canonical</span> hostname for
              surface <span style={{ fontFamily: 'var(--font-mono)' }}>{toRemove.surface}</span> — removing it
              leaves that surface without a canonical name until you bind another (binding a new canonical
              demotes any existing one automatically).
            </>
          )}
        </div>
      </Dialog>
    </div>
  );
}

const DATA_SECTIONS = [
  { value: 'tables', label: 'Tables' },
  { value: 'schema', label: 'Schema' },
  { value: 'previews', label: 'Previews' },
  { value: 'export', label: 'Export & import' },
  { value: 'personal-data', label: 'Personal data' },
  // #3877: the broker's queue and its dead letter; the value stays, so a link to it still lands.
  { value: 'dead-letter', label: 'Delivery' },
];

/**
 * The Data tab — everything that is this scope's data, sectioned the way Settings is.
 *
 * Schema is here rather than on a tab of its own because the entity card belongs next
 * to the table it describes: a reader who opens a table to see its rows is the same
 * reader who asks what its columns mean (Supabase's Database → Schema Visualizer sits
 * exactly there). Previews is here because a preview IS a copy of this scope's data
 * with a URL, which makes it a data fact, not a fifth noun.
 */
export function Data({ teamId, app, section, onSection, canRestore, environment }: { teamId: string; app: AppRow; section: string; onSection: (s: string) => void; canRestore: boolean; environment?: { name: string; scopeId: string; onProduction: () => void } }) {
  // D-83 (#3648): under a named environment, the tables and the dead letter read through its
  // scope; the other sections are about production's install and say so instead.
  if (environment) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <Tabs tabs={[...DATA_SECTIONS, { value: 'logs', label: 'Logs' }]} value={section} onChange={onSection} />
        {section === 'tables' && <DataBrowser key={environment.scopeId} teamId={teamId} app={app} scopeId={environment.scopeId} />}
        {section === 'dead-letter' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <AppDeliveryQueue key={`q/${teamId}/${environment.scopeId}`} teamId={teamId} app={app} scopeId={environment.scopeId} environment={environment.name} canManage={canRestore} />
            <AppDeadLetters key={`${teamId}/${environment.scopeId}`} teamId={teamId} app={app} scopeId={environment.scopeId} environment={environment.name} canManage={canRestore} />
          </div>
        )}
        {section === 'logs' && <TenantLogs key={environment.scopeId} teamId={teamId} scopeId={environment.scopeId} hours={24} nonce={0} />}
        {section === 'schema' && <Model key={environment.scopeId} teamId={teamId} app={app} scopeId={environment.scopeId} />}
        {section !== 'tables' && section !== 'dead-letter' && section !== 'logs' && section !== 'schema' && <NotThisEnvironment name={environment.name} what="This section" onProduction={environment.onProduction} />}
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Tabs tabs={DATA_SECTIONS} value={section} onChange={onSection} />
      {section === 'tables' && <DataBrowser teamId={teamId} app={app} />}
      {section === 'schema' && (
        <div style={{ display: 'grid', gap: 16 }}>
          <FieldCoverage teamId={teamId} app={app} />
          <FieldReads teamId={teamId} scopeId={app.app_scope_id} />
          <Model teamId={teamId} app={app} />
        </div>
      )}
      {section === 'previews' && <Previews teamId={teamId} app={app} canClaimOwnerSeat={canRestore} />}
      {section === 'export' && <ExportImport teamId={teamId} app={app} canRestore={canRestore} />}
      {/* Owner and admin hold both restore and subject access, so the same hint draws both. */}
      {/* Keyed, so a package collected for one app never stays downloadable under another's heading. */}
      {section === 'personal-data' && <PersonalData key={`${teamId}/${app.app_scope_id}`} teamId={teamId} app={app} canRequest={canRestore} />}
      {/* #3474: the broker's undelivered messages, with content — the same owner/admin hint as above. */}
      {/* #3877: what the broker still owes, above what it gave up on. */}
      {section === 'dead-letter' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <AppDeliveryQueue key={`q/${teamId}/${app.app_scope_id}`} teamId={teamId} app={app} canManage={canRestore} />
          <AppDeadLetters key={`${teamId}/${app.app_scope_id}`} teamId={teamId} app={app} canManage={canRestore} />
        </div>
      )}
    </div>
  );
}

const SETTINGS_SECTIONS = [
  { value: 'general', label: 'General' },
  { value: 'environment', label: 'Environment' },
  { value: 'domains', label: 'Domains' },
  { value: 'integrations', label: 'Integrations' },
  { value: 'members', label: 'Members' },
  { value: 'permissions', label: 'Permissions' },
  { value: 'tracing', label: 'Tracing' },
];

/**
 * The Settings tab — configuration, not daily-driver surfaces: General (name +
 * identity + danger zone), Environment (the env-spec form), Domains, Integrations,
 * Permissions. Each section keeps its own URL (settings/environment …) so deep links
 * survive.
 */
function Settings({ teamId, app, section, onSection, onDeleted, authServers, canManageApp }: { teamId: string; app: AppRow; section: string; onSection: (s: string) => void; onDeleted: (opts?: { exportOffered: boolean }) => Promise<'export-first' | undefined> | void; authServers: AppRow[]; canManageApp: boolean }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Tabs tabs={SETTINGS_SECTIONS} value={section} onChange={onSection} />
      {section === 'general' && <GeneralSettings teamId={teamId} app={app} onDeleted={onDeleted} authServers={authServers} />}
      {section === 'environment' && <EnvVars teamId={teamId} app={app} />}
      {section === 'domains' && <AppDomains teamId={teamId} app={app} authServers={authServers} canManageApp={canManageApp} />}
      {section === 'integrations' && <AppIntegrations teamId={teamId} app={app} />}
      {section === 'members' && <AppMembers teamId={teamId} app={app} />}
      {section === 'permissions' && <><EmailSenderPermission key={`${teamId}/${app.app_scope_id}`} teamId={teamId} app={app} /><AppPermissions teamId={teamId} app={app} /></>}
      {section === 'tracing' && <AppTracing key={`${teamId}/${app.app_scope_id}`} teamId={teamId} app={app} />}
    </div>
  );
}

export function EmailSenderPermission({ teamId, app }: { teamId: string; app: AppRow }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    setEnabled(null);
    setError(null);
    if (DEV_MOCK) { setEnabled(false); return; }
    teamApi(teamId).appEmailSender({ scopeId: app.app_scope_id })
      .then((v) => { if (live) setEnabled(v.emailSender); })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [teamId, app.app_scope_id]);
  const toggle = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = DEV_MOCK ? { emailSender: !enabled } : await teamApi(teamId).setAppEmailSender({ scopeId: app.app_scope_id, granted: !enabled });
      setEnabled(next.emailSender);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };
  return <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
    <Eyebrow>Platform permissions</Eyebrow>
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <div style={{ flex: 1 }}>
        <div>Send email</div>
        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 6 }}>Allow transactional emails through Substrat. Applies to every installation of this app. Managed by the team that owns it.</div>
      </div>
      <Switch
        label={<><span className="wa-visually-hidden">Send email: </span>{busy ? 'Saving…' : enabled === null ? 'Unavailable' : enabled ? 'Enabled' : 'Disabled'}</>}
        checked={enabled ?? false}
        disabled={enabled === null || busy}
        onChange={toggle}
      />
    </div>
    {error && <div role="alert" style={{ fontSize: 13, color: 'var(--status-danger-fg)' }}>{error}</div>}
  </div>;
}

/** The rates the Tracing section offers: off, a sample, everything. */
const TRACE_RATES = [0, 0.01, 0.05, 0.1, 0.25, 1];
const traceRateLabel = (rate: number) => (rate === 0 ? 'Off' : rate === 1 ? 'Every request (100%)' : `${Math.round(rate * 1000) / 10}% of requests`);

/**
 * Tracing (Settings tab, #3358): how many requests the app's Workers traces record, for production
 * and for previews. A setting of the app, not of one installation: one deployment serves every team
 * that installed it. The platform's default is a floor, and a change reaches a script at its next
 * upload — a promote for production, a push for previews — so the card says both. Logs are not
 * this dial: they are always kept in full.
 */
export function AppTracing({ teamId, app }: { teamId: string; app: AppRow }) {
  type Reading = { asked: { serving: number; previews: number }; defaults: { serving: number; previews: number }; effective: { serving: number; previews: number } };
  const [reading, setReading] = useState<Reading | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    setReading(null);
    setError(null);
    if (DEV_MOCK) { setReading({ asked: { serving: 0, previews: 1 }, defaults: { serving: 0, previews: 0 }, effective: { serving: 0, previews: 1 } }); return; }
    teamApi(teamId).appTraceSampling({ scopeId: app.app_scope_id })
      .then((v) => { if (live) setReading(v); })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [teamId, app.app_scope_id]);
  const save = async (next: { serving: number; previews: number }) => {
    setBusy(true);
    setError(null);
    try {
      setReading(DEV_MOCK ? { ...reading!, asked: next, effective: { serving: Math.max(next.serving, reading!.defaults.serving), previews: Math.max(next.previews, reading!.defaults.previews) } }
        : await teamApi(teamId).setAppTraceSampling({ scopeId: app.app_scope_id, ...next }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };
  const row = (kind: 'serving' | 'previews', title: string, note: string) => {
    const asked = reading?.asked[kind] ?? 0;
    const floor = reading?.defaults[kind] ?? 0;
    const rates = [...new Set([...TRACE_RATES, asked])].sort((a, b) => a - b);
    return <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
      <div style={{ flex: 1 }}>
        <div>{title}</div>
        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 6 }}>{note}</div>
        {reading && floor > 0 && <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 6 }}>The platform traces {traceRateLabel(floor).toLowerCase()} here whatever you choose; a lower choice has no effect.</div>}
      </div>
      <Select
        size="sm"
        ariaLabel={`${title} trace rate`}
        options={rates.map((r) => ({ value: String(r), label: traceRateLabel(r) }))}
        value={String(asked)}
        disabled={reading === null || busy}
        onChange={(e) => reading && void save({ ...reading.asked, [kind]: Number(e.target.value) })}
        style={{ width: 200 }}
      />
    </div>;
  };
  const serving = reading?.effective.serving ?? 0;
  return <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
    <Eyebrow>Tracing</Eyebrow>
    <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
      A trace records each step of a request — every database statement and every outbound call — so you can see where time went and what the app reached. Logs are separate and always kept in full. This applies to every installation of this app, and takes effect at its next deploy: the next promote for production, the next push for previews.
    </div>
    {row('serving', 'Production', 'The deployment every installation is served from.')}
    {row('previews', 'Previews', 'Each pushed version’s own deployment, where previews run. Little traffic, so tracing every request costs little.')}
    {serving > 0 && <div role="note" style={{ fontSize: 12.5, color: 'var(--status-warning-fg)' }}>
      Traces are billed by volume, like logs. A request records about 20 spans, so tracing every production request comes to roughly 20–40 GB per million requests — an estimate, not a measurement. Sample a share of requests on a busy app.
    </div>}
    {error && <div role="alert" style={{ fontSize: 13, color: 'var(--status-danger-fg)' }}>{error}</div>}
  </div>;
}

/**
 * Members (Settings tab, #1150): who works in this installed app — invited, moved between its
 * roles, and removed, from where it was installed. The roster lives in the app's own
 * deployment and comes back through the platform. Every change is bounded THERE by what the
 * signed-in person holds in the app (you cannot give a role you do not have, nor take one
 * away), so a teammate who holds nothing in it sees the list and changes nothing; the app's
 * refusal is shown as it was given. Removal is destructive and typed to confirm; the owner of
 * record is moved by handing the owner seat over, not here.
 */
export function AppMembers({ teamId, app, scopeId }: { teamId: string; app: AppRow; scopeId?: string }) {
  // D-83: a named environment's members are read from its own scope; the route takes any scope of the team.
  const scope = scopeId ?? app.app_scope_id;
  const mono = { fontFamily: 'var(--font-mono)', fontSize: 12.5 } as const;
  const [view, setView] = useState<AppMembersView | null | undefined>(undefined);
  const [unsupported, setUnsupported] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // #2064: a change that went through but whose admin-log row could not be written. A success.
  const [auditWarning, setAuditWarning] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('');
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<MemberInviteView | null>(null);
  const [removing, setRemoving] = useState<{ principal: string; label: string } | null>(null);
  const [confirm, setConfirm] = useState('');

  const read = async () => {
    if (DEV_MOCK) {
      setView({ roles: ['admin', 'member'], members: [], invites: [] });
      return;
    }
    try {
      const v = await teamApi(teamId).appMembers({ scopeId: scope });
      setView(v);
      setErr(null);
      setRole((r) => (r && v.roles.includes(r) ? r : (v.roles[v.roles.length - 1] ?? '')));
    } catch (e) {
      if (isApiError(e) && e.status === 501) setUnsupported(e.message);
      else setErr(isApiError(e) ? e.message : String(e));
      setView(null);
    }
  };
  useEffect(() => {
    setView(undefined);
    setUnsupported(null);
    setErr(null);
    setLink(null);
    void read();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teamId, scope]);

  /**
   * Run one change, show the app's refusal as given, then re-read the roster. A change answered
   * with an `auditWarning` went through: it is shown as a warning, and nothing offers to repeat it.
   */
  const act = async (run: () => Promise<AuditedAnswerView | void>) => {
    setBusy(true);
    setErr(null);
    setAuditWarning(null);
    try {
      const answer = await run();
      if (answer?.auditWarning) setAuditWarning(answer.auditWarning);
      await read();
      return true;
    } catch (e) {
      setErr(isApiError(e) ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (view === undefined) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>Reading this app’s members…</div>;
  if (unsupported !== null) {
    return (
      <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
        This app doesn’t let its members be managed from here — it declares no member roles. Manage its members inside the app itself.
        <div style={{ marginTop: 6, fontSize: 12, color: 'var(--text-tertiary)' }}>{unsupported}</div>
      </div>
    );
  }
  if (view === null) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--status-danger-fg)' }}>Couldn’t load members — {err}</div>;

  const roleOptions = view.roles.map((r) => ({ value: r, label: r }));
  const who = (m: { email: string | null; principal: string }) => m.email ?? m.principal;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 820 }}>
      <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Eyebrow>Invite someone</Eyebrow>
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <Input label="Email (optional)" value={email} onChange={(e) => setEmail(e.target.value)} style={{ width: 260 }} />
          <Select label="Role" options={roleOptions} value={role} onChange={(e) => setRole(e.target.value)} style={{ width: 180 }} />
          <Button
            disabled={busy || !role}
            onClick={() => act(async () => {
              const invite = await teamApi(teamId).appInviteMember({ scopeId: scope, roleKey: role, ...(email.trim() ? { email: email.trim() } : {}) });
              setLink(invite);
              setEmail('');
              return invite;
            })}
          >
            {busy ? 'Working…' : 'Create invite link'}
          </Button>
        </div>
        {link && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ ...mono, wordBreak: 'break-all' }}>{link.acceptUrl}</span>
              <CopyButton text={link.acceptUrl} label="Copy invite link" />
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
              Send it to the person joining as <b>{link.roleKey}</b>. It works once, is shown once and is stored nowhere.
            </div>
          </div>
        )}
        <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
          You can give only a role whose access you hold in this app yourself.
        </div>
      </div>

      {err && <div style={{ ...card, padding: '10px 16px', fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{err}</div>}
      {auditWarning && (
        <div role="status" style={{ ...card, padding: '10px 16px', fontSize: 12.5, background: 'var(--status-warning-bg)', color: 'var(--status-warning-fg)', lineHeight: 1.6 }}>
          The change was made, but the platform could not record it in its audit log. Its staff will be told. There is nothing to redo.
          <div style={{ marginTop: 4, fontSize: 12, opacity: 0.85 }}>{auditWarning}</div>
        </div>
      )}

      <div style={{ ...card, padding: 0 }}>
        <div style={{ padding: '14px 20px' }}><Eyebrow>Members</Eyebrow></div>
        {view.members.length === 0 && (
          <div style={{ padding: '0 20px 16px', fontSize: 13, color: 'var(--text-tertiary)' }}>Nobody holds a role in this app yet.</div>
        )}
        {view.members.map((m) => (
          <div key={m.principal} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 20px', borderTop: '1px solid var(--border-subtle)', fontSize: 13, flexWrap: 'wrap' }}>
            <span style={{ flex: 1, minWidth: 200, ...(m.email ? {} : mono) }}>{who(m)}</span>
            {m.owner && <Pill kind="info">owner</Pill>}
            {m.logins === 0 && <Pill kind="neutral">not signed in yet</Pill>}
            {m.owner || m.roles.length !== 1 || !view.roles.includes(m.roles[0]!) ? (
              <span style={{ ...mono, color: 'var(--text-secondary)' }}>{m.roles.join(', ')}</span>
            ) : (
              <Select
                size="sm"
                options={roleOptions}
                value={m.roles[0]!}
                onChange={(e) => {
                  const to = e.target.value;
                  if (busy) return;
                  void act(() => teamApi(teamId).appChangeMemberRole({ scopeId: scope, principal: m.principal, from: m.roles[0]!, to }));
                }}
                style={{ width: 160 }}
              />
            )}
            {!m.owner && (
              <Button size="sm" variant="danger" disabled={busy} onClick={() => { setConfirm(''); setRemoving({ principal: m.principal, label: who(m) }); }}>
                Remove
              </Button>
            )}
          </div>
        ))}
      </div>

      {view.invites.length > 0 && (
        <div style={{ ...card, padding: 0 }}>
          <div style={{ padding: '14px 20px' }}><Eyebrow>Open invites</Eyebrow></div>
          {view.invites.map((i) => (
            <div key={i.principal} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 20px', borderTop: '1px solid var(--border-subtle)', fontSize: 13 }}>
              <span style={{ flex: 1 }}>{i.email ?? 'Link with no email'}</span>
              {i.link && i.link.state !== 'open' && (
                <span style={{ fontSize: 12, color: 'var(--text-danger, var(--text-secondary))' }} title="This invite's link no longer works. Withdraw it and invite again.">
                  {i.link.state === 'revoked' && i.link.reason === 'holdings-changed'
                    ? 'Link revoked: access changed since it was sent'
                    : `Link ${i.link.state}`}
                </span>
              )}
              <span style={{ ...mono, color: 'var(--text-secondary)' }} title={`invited as ${i.roleKey}`}>
                {i.roles.length > 0 ? i.roles.join(', ') : 'holds no role'}
              </span>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => act(() => teamApi(teamId).appRemoveMember({ scopeId: scope, principal: i.principal }))}>
                Withdraw
              </Button>
            </div>
          ))}
        </div>
      )}

      <Dialog
        open={removing !== null}
        title={removing ? `Remove ${removing.label}?` : ''}
        danger
        confirmLabel="Remove member"
        onCancel={() => setRemoving(null)}
        confirmDisabled={busy || !removing || confirm !== removing.label}
        onConfirm={async () => {
          const target = removing;
          if (!target) return;
          if (await act(() => teamApi(teamId).appRemoveMember({ scopeId: scope, principal: target.principal }))) setRemoving(null);
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ background: 'var(--status-danger-bg)', borderRadius: 6, padding: '12px 14px', fontSize: 12.5, color: 'var(--status-danger-fg)', lineHeight: 1.6 }}>
            They lose every role in this app the moment you confirm, and their sign-in stops reaching it. Invite them again to give access back.
          </div>
          <Input label="Type their name as shown to confirm" placeholder={removing?.label ?? ''} mono value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </div>
      </Dialog>
    </div>
  );
}

/**
 * D-84: whether the team's app list shows this app as a plugin of another (the fleet read's host link):
 * `null` while the read is pending or has failed, which the dialog treats as a plugin it cannot rule out.
 * `reload` asks again.
 */
function useIsPlugin(teamId: string, app: AppRow): { plugin: boolean | null; reload: () => void } {
  const [plugin, setPlugin] = useState<boolean | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (DEV_MOCK) { setPlugin(false); return; }
    let live = true;
    setPlugin(null);
    api.fleetHealth(teamId).then(
      (r) => live && setPlugin(r.rows.some((x) => x.scopeId === app.app_scope_id && x.hostScopeId !== null)),
      () => live && setPlugin(null),
    );
    return () => { live = false; };
  }, [teamId, app.app_scope_id, round]);
  return { plugin, reload: () => setRound((n) => n + 1) };
}

function GeneralSettings({ teamId, app, onDeleted, authServers }: { teamId: string; app: AppRow; onDeleted: (opts?: { exportOffered: boolean }) => Promise<'export-first' | undefined> | void; authServers: AppRow[] }) {
  const meta = verticalMeta(app.vertical_slug);
  const [name, setName] = useState(app.name);
  const [confirm, setConfirm] = useState('');
  const [open, setOpen] = useState(false);
  // D-84 (plugin-listing.md §7): a plugin's data goes with its scope, so the dialog offers the export first and
  // the delete carries that it was offered. The export taken, or the admin's own choice to go without it, is the offer.
  const detected = useIsPlugin(teamId, app);
  // The server's own refusal at the delete also makes it one, for a classification the page missed.
  const [refusedAsPlugin, setRefusedAsPlugin] = useState(false);
  // Not known yet, or not readable: the export is offered anyway, since an offer cannot hurt an ordinary app.
  const plugin = refusedAsPlugin || detected.plugin !== false;
  const [exported, setExported] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [withoutExport, setWithoutExport] = useState(false);
  const [exportErr, setExportErr] = useState<string | null>(null);
  const exportFirst = async () => {
    setExporting(true);
    setExportErr(null);
    try {
      if (DEV_MOCK) setExported('Export is not available in the preview.');
      else {
        const dump = await downloadAppExport(teamId, app.app_scope_id);
        setExported(`Exported ${dump.tables.length} tables${dump.masked ? ', with recognized personal data pseudonymized' : ', full fidelity'}.`);
      }
    } catch (e) {
      setExportErr(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  };
  const exportOffered = !plugin || exported !== null || withoutExport;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 720 }}>
      <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Input label="App name" value={name} onChange={(e) => setName(e.target.value)} style={{ width: 320 }} />
        <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr', fontSize: 13 }}>
          <span style={{ color: 'var(--text-tertiary)', padding: '8px 0' }}>Kind</span>
          <span style={{ padding: '8px 0', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8 }}>{meta.label} <MonoTag color="var(--layer-vertical)">app</MonoTag> <span style={{ color: 'var(--text-tertiary)' }}>— read-only</span></span>
        </div>
        <div><Button variant="secondary">Save</Button></div>
      </div>
      {app.vertical_slug !== 'auth-server' && <IdentityCard teamId={teamId} app={app} authServers={authServers} />}
      {app.vertical_slug !== 'auth-server' && <OutsideAppsCard teamId={teamId} app={app} />}
      <div style={{ ...card, border: '1px solid var(--status-danger-fg)', padding: 20, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--status-danger-fg)' }}>Danger zone</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5, flex: 1 }}>
            Deleting {app.name} takes {app.hostname ? <span style={{ fontFamily: 'var(--font-mono)' }}>{app.hostname}</span> : 'its hostname'} offline and deletes its data, test copies included. Its backups are deleted within 30 days. The audit history is retained.
          </div>
          <Button variant="danger" onClick={() => setOpen(true)}>Delete app</Button>
        </div>
      </div>
      <Dialog
        open={open}
        title={`Delete ${app.name}?`}
        danger
        confirmLabel="Delete app"
        onCancel={() => { setOpen(false); setConfirm(''); setExported(null); setWithoutExport(false); setExportErr(null); }}
        confirmDisabled={confirm !== app.name || !exportOffered}
        onConfirm={async () => {
          const refused = await onDeleted(plugin ? { exportOffered: true } : undefined);
          if (refused === 'export-first') setRefusedAsPlugin(true);
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ background: 'var(--status-danger-bg)', borderRadius: 6, padding: '12px 14px', fontSize: 12.5, color: 'var(--status-danger-fg)', lineHeight: 1.6 }}>
            You cannot undo this. The moment you confirm:
            <div>→ {app.hostname ? <span style={{ fontFamily: 'var(--font-mono)' }}>{app.hostname}</span> : 'the app hostname'} goes dark</div>
            <div>→ members lose access to this app</div>
            <div>→ its data is deleted, with every snapshot and test environment copied from it</div>
            <div style={{ marginTop: 8 }}>
              A backup is taken first, while the app is still running. If it cannot be taken, nothing changes and the app keeps running. Once it is offline nothing can be written to it, and a last backup is taken just before its data is deleted, so nothing written in between is lost.
            </div>
            <div style={{ marginTop: 8 }}>
              If the app is too large to copy while it runs, it goes offline at once and the copy is made after that. Nothing is deleted until the copy is whole: press Delete once more when it is. Until then the app still counts toward your storage. If the copy fails, nothing is deleted. The app stays offline with its data, and Substrat support can bring it back.
            </div>
            <div style={{ marginTop: 8 }}>
              What stays for up to 30 days: a last backup made now, and any earlier backups. Until they are deleted, Substrat support can restore the data into a new app. Uploaded files are not in a backup.
            </div>
          </div>
          {plugin && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              <div>{detected.plugin === true || refusedAsPlugin ? `${app.name} is a plugin. ` : 'Whether this app is a plugin could not be read; if it is, '}Its data is deleted with it, so export it first if you want to keep it.{detected.plugin === null && !refusedAsPlugin && <> <a href="#retry" onClick={(e) => { e.preventDefault(); detected.reload(); }}>Check again</a></>}</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <Button variant="secondary" size="sm" onClick={exportFirst} disabled={exporting}>{exporting ? 'Exporting…' : exported ? 'Export again' : 'Export data'}</Button>
                {exported && <span>{exported}</span>}
              </div>
              {exportErr && <div style={{ color: 'var(--status-danger-fg)' }}>{exportErr}</div>}
              {!exported && <Checkbox label="Delete without exporting its data" checked={withoutExport} onChange={setWithoutExport} style={{ fontSize: 12, color: 'var(--text-secondary)' }} />}
            </div>
          )}
          <Input label="Type the app name to confirm" placeholder={app.name} mono value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </div>
      </Dialog>
    </div>
  );
}

/**
 * The Identity card (Settings tab): the `substrat:auth` choice made at install,
 * readable and editable after the fact. The clientSecret is write-only — blank keeps
 * the stored one — and the save reports honestly whether the running app received the
 * change (`delivered`) or only the account's record did (its deployment may have no
 * live-config support).
 */
function IdentityCard({ teamId, app, authServers }: { teamId: string; app: AppRow; authServers: AppRow[] }) {
  const [view, setView] = useState<AppAuthView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  // 'builtin' | 'external' | an Auth Server app's scope id.
  const [identity, setIdentity] = useState('builtin');
  const [issuer, setIssuer] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [audience, setAudience] = useState('');
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // The declared settings and stored values, to judge whether the app can sign anyone in
  // without an issuer here (#3462). Null while loading or when it could not be read: the card
  // then says only what the Identity choice says.
  const [env, setEnv] = useState<AppEnvView | null>(null);

  useEffect(() => {
    if (DEV_MOCK) {
      setView({ auth: null, callbackUrl: app.hostname ? `https://${app.hostname}/api/auth/callback` : null });
      setEnv(MOCK_SIGN_IN_ENV);
      return;
    }
    let live = true;
    setView(null);
    setErr(null);
    teamApi(teamId)
      .getAppAuth({ scopeId: app.app_scope_id })
      .then((v) => live && setView(v))
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    teamApi(teamId)
      .getAppEnv({ scopeId: app.app_scope_id })
      .then((v) => live && setEnv(v))
      .catch(() => live && setEnv(null));
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id, nonce]);

  // Seed the form from a fresh view: a stored issuer that matches one of the team's
  // Auth Servers selects that server; any other issuer is an external one. Keyed by what the servers
  // are, not by the list: the shell builds a new one each render, which would clear what is being typed.
  const serverKey = authServers.map((a) => `${a.app_scope_id} ${a.hostname}`).join();
  useEffect(() => {
    if (!view) return;
    if (!view.auth) {
      setIdentity('builtin');
      return;
    }
    const server = authServers.find((a) => a.hostname && `https://${a.hostname}` === view.auth!.issuer);
    setIdentity(server ? server.app_scope_id : 'external');
    setIssuer(view.auth.issuer);
    setClientId(view.auth.clientId);
    setAudience(view.auth.audience ?? '');
    setClientSecret(''); // write-only — never echoed back
  }, [view, serverKey]);

  if (err) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--status-danger-fg)' }}>Couldn’t load the identity settings — {err}</div>;
  if (!view) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>Loading identity settings…</div>;

  const setup = env ? signInSetupFromViews(env, view.auth) : null;
  const summary = identitySummary(view.auth, setup);
  // An app whose vertical has no sign-in of its own has no "builtin" to fall back to, and one
  // whose settings did not load is not called builtin either.
  const builtinLabel =
    setup === null
      ? 'No issuer — the app’s own sign-in, if it has one'
      : setup.state === 'not-applicable'
        ? 'Builtin — the app handles sign-in itself'
        : 'None — this app has no sign-in of its own';
  const options = [
    { value: 'builtin', label: builtinLabel },
    { value: 'external', label: 'External OIDC issuer' },
    ...authServers.filter((a) => a.app_scope_id !== app.app_scope_id).map((a) => ({ value: a.app_scope_id, label: `Auth Server — ${a.name}` })),
  ];
  // Once an issuer is wired, "builtin" is display-only: there is no un-deliver verb yet,
  // so offering a save that silently couldn't reach the app would be dishonest.
  const revertingToBuiltin = view.auth !== null && identity === 'builtin';
  const externalIncomplete = identity === 'external' && (!issuer.trim() || !clientId.trim());

  const save = async () => {
    const choice: AppAuthChoice | null =
      identity === 'external'
        ? {
            source: 'external',
            issuer: issuer.trim(),
            clientId: clientId.trim(),
            ...(clientSecret ? { clientSecret } : {}),
            ...(audience.trim() ? { audience: audience.trim() } : {}),
          }
        : identity !== 'builtin'
          ? { source: 'auth-server', scopeId: identity }
          : null;
    if (!choice) return;
    setSaving(true);
    setNote(null);
    try {
      const r = await teamApi(teamId).setAppAuth({ scopeId: app.app_scope_id, choice });
      setNote(r.delivered ? 'Saved and applied to the running app.' : r.note ?? 'Saved.');
      setNonce((n) => n + 1);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>Identity</div>
      {summary !== 'unconfigured' && <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
        {summary === 'issuer' && view.auth ? (
          <>Users sign in via <span style={{ fontFamily: 'var(--font-mono)' }}>{view.auth.issuer}</span> (client <span style={{ fontFamily: 'var(--font-mono)' }}>{view.auth.clientId}</span>{view.auth.hasClientSecret ? ', secret set' : ''}).</>
        ) : summary === 'environment' ? (
          <>No issuer is wired here — users sign in at the issuer set under Environment.</>
        ) : summary === 'unknown' ? (
          <>No issuer is wired here. Whether this app can sign anyone in without one is not known yet: its Environment settings have not loaded.</>
        ) : (
          <>No issuer is wired — the app’s builtin sign-in is in use.</>
        )}
      </div>}
      {setup?.state === 'unconfigured' && (
        <div role="alert" style={{ background: 'var(--status-danger-bg)', color: 'var(--status-danger-fg)', borderRadius: 6, padding: '10px 12px', fontSize: 12.5, lineHeight: 1.5 }}>
          <div style={{ fontWeight: 600 }}>Sign-in not configured</div>
          <div>{setup.reason} {setup.remedy}</div>
        </div>
      )}
      <Select label="Issuer" options={options} value={identity} onChange={(e) => setIdentity(e.target.value)} style={{ maxWidth: 420 }} />
      {revertingToBuiltin && (
        <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
          Switching back to builtin isn’t supported yet — the wired issuer stays until you save a different one.
        </div>
      )}
      {identity === 'external' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Input
            label="Issuer URL"
            value={issuer}
            onChange={(e) => setIssuer(e.target.value)}
            placeholder="https://auth.example.com"
            {...(view.callbackUrl ? { hint: `Register the redirect URL ${view.callbackUrl} at your issuer.` } : {})}
          />
          <div style={{ display: 'flex', gap: 10 }}>
            <Input label="Client ID" mono value={clientId} onChange={(e) => setClientId(e.target.value)} style={{ flex: 1 }} />
            <Input
              label="Client secret"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder={view.auth?.hasClientSecret ? '•••••••• (set — leave blank to keep)' : ''}
              style={{ flex: 1 }}
            />
          </div>
          <Input label="Audience (optional)" value={audience} onChange={(e) => setAudience(e.target.value)} style={{ maxWidth: 420 }} />
        </div>
      )}
      {identity !== 'builtin' && identity !== 'external' && (
        <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
          The app is re-registered at this Auth Server when you save — users sign in there.
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        {note && <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{note}</span>}
        <div style={{ flex: 1 }} />
        <Button onClick={save} disabled={saving || revertingToBuiltin || identity === 'builtin' || externalIncomplete}>
          {saving ? 'Saving…' : 'Save identity'}
        </Button>
      </div>
    </div>
  );
}

/**
 * The Outside apps card (Settings tab, #4395): which apps built outside Substrat may call this app's
 * API as a signed-in person. Saved with the same right as the Identity card. One client id per line:
 * the app's CIMD address, or the id an administrator registered at the auth-server. Each person is
 * still asked before an app gets the API.
 */
export function OutsideAppsCard({ teamId, app }: { teamId: string; app: AppRow }) {
  const [view, setView] = useState<OutsideClientsView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (DEV_MOCK) {
      setView({ clientIds: [], updatedAt: null });
      return;
    }
    let live = true;
    setView(null);
    setErr(null);
    teamApi(teamId)
      .getAppOutsideClients({ scopeId: app.app_scope_id })
      .then((v) => live && setView(v))
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [teamId, app.app_scope_id]);

  useEffect(() => {
    if (view) setText(view.clientIds.join('\n'));
  }, [view]);

  if (err) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--status-danger-fg)' }}>Couldn’t load the outside apps — {err}</div>;
  if (!view) return <div style={{ ...card, padding: 20, fontSize: 13, color: 'var(--text-tertiary)' }}>Loading outside apps…</div>;

  const clientIds = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const removed = view.clientIds.filter((id) => !clientIds.includes(id));

  const save = async () => {
    setSaving(true);
    setNote(null);
    try {
      const r = await teamApi(teamId).setAppOutsideClients({ scopeId: app.app_scope_id, clientIds });
      setView({ clientIds: r.clientIds, updatedAt: r.updatedAt });
      setNote(r.delivered ? 'Saved and applied at the auth server.' : r.note ?? 'Saved.');
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ ...card, padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>Outside apps</div>
      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
        Apps built outside Substrat that may call this app’s API for a person who signs in. Each person is asked before an app gets access, and the app can do only what that person can. One client id per line: the app’s client metadata address (<span style={{ fontFamily: 'var(--font-mono)' }}>https://…/oauth-client.json</span>), or the id of a client registered at the auth server.
      </div>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5, color: 'var(--text-secondary)' }}>
        Client ids
        <textarea
          aria-label="Outside app client ids"
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={Math.max(3, clientIds.length + 1)}
          spellCheck={false}
          placeholder="https://portal.example/oauth-client.json"
          style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, padding: 8, borderRadius: 6, border: '1px solid var(--border-default)', background: 'var(--surface-card)', color: 'var(--text-primary)', resize: 'vertical' }}
        />
      </label>
      <div style={{ fontSize: 12, color: 'var(--text-tertiary)', lineHeight: 1.5 }}>
        Removing an app stops it getting new access. A token it already holds keeps working until it expires.
        {removed.length > 0 && <> {removed.length === 1 ? 'One app' : `${removed.length} apps`} will be removed when you save.</>}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        {note && <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{note}</span>}
        <div style={{ flex: 1 }} />
        <Button onClick={save} disabled={saving}>
          {saving ? 'Saving…' : 'Save outside apps'}
        </Button>
      </div>
    </div>
  );
}

function IconBox({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <span aria-label={label} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 32, height: 32, borderRadius: 6, border: '1px solid var(--border-default)', background: 'var(--surface-card)', color: 'var(--text-secondary)' }}>{children}</span>
  );
}


/**
 * D-84 (#3614, plugin-listing.md §6): the move to a newer major shows the install review again, over
 * the version it moves to. The app follows its publisher within a major, so this is the one place the
 * team is shown what a release asks for. It lists what that major asks (the roles and keys it holds,
 * what the install grants its admin, the hosts and connectors it declares, the apps it names); it
 * does not say what changed since the major the app runs, which the plane's review does not carry.
 */
function MoveReviewDialog({
  ask,
  onCancel,
  onConfirm,
}: {
  ask: { major: number; review: AppMoveReview | null; note?: string } | null;
  onCancel: () => void;
  onConfirm: (major: number, review: AppMoveReview) => void;
}) {
  const r = ask?.review ?? null;
  const row = { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap', fontSize: 12.5, lineHeight: 1.6 } as const;
  const mono = { fontFamily: 'var(--font-mono)' } as const;
  const list = (items: readonly string[]) => (items.length ? items.join(', ') : 'none');
  const lines = (title: string, items: readonly string[]) => (
    <div style={{ ...row, flexDirection: 'column', alignItems: 'flex-start', gap: 0 }}>
      <span>{title}: {items.length === 0 && 'none'}</span>
      {items.map((x) => <span key={x} style={{ ...mono, paddingLeft: 12, overflowWrap: 'anywhere' }}>{x}</span>)}
    </div>
  );
  return (
    <Dialog
      open={ask !== null}
      title={`Move to major ${ask?.major ?? ''}?`}
      confirmLabel="Move"
      // Without the review of the version it would bind, there is no move: the move names that version and its digest.
      confirmDisabled={r === null}
      onCancel={onCancel}
      onConfirm={() => ask && r && onConfirm(ask.major, r)}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5, lineHeight: 1.6 }}>
        {ask?.note && <div role="alert" style={{ color: 'var(--status-warning-fg)' }}>{ask.note}</div>}
        <div>
          Major {ask?.major} may change what this app does. Its data is copied onto major {ask?.major} and a snapshot of it as it is
          now is kept for 30 days; only once the copy has landed does the app start running the new major. There is no button to
          move back.
        </div>
        {r ? (
          <div data-testid="move-review" style={{ display: 'flex', flexDirection: 'column', gap: 4, borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
            <strong>What {r.version} asks of this team</strong>
            {r.unreadable.length > 0 && (
              <div role="alert" style={{ color: 'var(--status-danger-fg)' }}>
                Could not be read, so not shown here: {r.unreadable.join(', ')}. That is not the same as declaring nothing.
              </div>
            )}
            {r.permissionDefs.length > 0 && lines('Permissions declared', r.permissionDefs.map((d) => `${d.key} — ${d.description}${d.system ? ' (held by the system, never a person)' : ''}`))}
            {r.roles.map((role) => (
              <div key={role.key} style={row}>
                <span>Role {role.key}:</span> <span style={mono}>{list(role.permissions)}</span>
              </div>
            ))}
            {r.registry.map((part) => lines(`Permissions: ${part.name}`, part.rows))}
            <div style={row}>Granted to the installing admin: <span style={mono}>{list(r.ownerGrants)}</span></div>
            <div style={row}>Outbound hosts: <span style={mono}>{list(r.outbound)}</span></div>
            {lines('Connectors', r.connectors)}
            {r.publicReadMaxBytes !== null && <div style={row}>Public read, up to {r.publicReadMaxBytes} bytes</div>}
            {lines('Apps it names', r.apps)}
            {lines('Dependencies', r.dependencies)}
            {r.contracts.map((part) => lines(`Contracts: ${part.name}`, part.rows))}
            <div style={row}>
              {r.migrations === null ? 'Its migrations are not available to show here.' : `${r.migrations} migration${r.migrations === 1 ? '' : 's'} in its stored set`}
            </div>
            <div style={{ color: 'var(--text-tertiary)' }}>The move is made on this review (digest {r.digest.slice(0, 12)}…) and is refused if what it shows changes before you press Move.</div>
          </div>
        ) : (
          <div role="alert" style={{ color: 'var(--status-danger-fg)' }}>
            The review of that major could not be read, so the app is not moved now. Try again in a moment.
          </div>
        )}
      </div>
    </Dialog>
  );
}
