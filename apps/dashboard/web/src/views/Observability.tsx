import { readObsQuery, queryWindow, type ObsQuery } from '../lib/observability-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, RequestView, Select, Skeleton, SkeletonRegion, valueOr, type RequestState } from '@substrat-run/ui/wa';
import { api, type AppMetricsView, type AppRow, type OverlayMarker } from '../lib/api';
import { DEV_MOCK, MOCK_APP_METRICS } from '../lib/mock';
import { navigate } from '../lib/router';
import type { LogMode } from '../lib/log-stream';
import { Page } from '../components/layout';
import { card } from '../components/ui';
import { AppFilter, PageHead } from '../components/ObsControls';
import { LogQueryBar } from '../components/LogQueryBar';
import { Flow } from './Flow';
import { ProcessMap } from './ProcessMap';
import { RequestSlideOver } from './RequestSlideOver';
import { TraceSlideOver } from './TraceSlideOver';
import { closeRecordInUrl, closeRequestInUrl, closeTraceInUrl, openRequestInUrl, recordInUrl, requestInUrl, traceInUrl } from '../lib/request-url';
import { RecordPanel } from './RecordPanel';
import { Tabs } from '@substrat-run/ui/wa';
import { Pulse } from './Pulse';
import { AppFailures } from './AppFailures';
import { EventExplorer, TenantLogs } from './ObservabilityPanels';
import { RequestsMode } from './RequestsMode';
import { LinesCounts } from './LinesCounts';
import { PatternsMode } from './PatternsMode';
import { AppLogsGate } from './AppLogsGate';
import { LogStream } from '../components/LogStream';
import { sectionOf, type ObsSection } from '../lib/obs-sections';
import { Findings } from './Findings';
import { tabOf } from '../lib/findings';
import { mockFindingsClient, type FindingsClient } from '../lib/mock-findings';
import { teamApi } from '../lib/api';

/**
 * The team Observability page — its three menu children (#1767), each with its own layout.
 * What they share is the URL-owned query (app, range or window, filters) and the one
 * Refresh nonce; each draws its own header over it. Pulse is every app on one clock,
 * Processes one app's wiring, Logs one app's lines and events.
 */

/** The Logs range select — the plane's presets, capped at 72h. */
const RANGE_OPTIONS = [
  { value: '1', label: 'Last hour' },
  { value: '3', label: 'Last 3 hours' },
  { value: '24', label: 'Last 24 hours' },
  { value: '72', label: 'Last 3 days' },
];

/**
 * How wide "what was happening when this fired" is — five minutes either side of the
 * instant. A whole request's life fits inside that with room to spare, and the log read's
 * limit of 100 lines still means something over it; a wider window turns the cursor back
 * into the range control it exists to be different from.
 */
const CURSOR_PAD_MS = 5 * 60_000;

/**
 * How often Live re-reads (#2762). Nothing streams yet, so Live is the Refresh button on a
 * timer: the range slides forward with each tick and the open mode re-asks its reads.
 */
export const LIVE_INTERVAL_MS = 15_000;

/** The window a cursor covers, as the two ISO instants every seam below it speaks in. */
function windowAround(at: string, padMs = CURSOR_PAD_MS): { from: string; to: string } {
  const t = Date.parse(at);
  return { from: new Date(t - padMs).toISOString(), to: new Date(t + padMs).toISOString() };
}

/** Render the URL-selected observability view and preserve its app, time interval, and filters. */
export function Observability({
  apps: appsReq,
  onRetryApps,
  query,
  scopeId,
  view,
  focusEventType,
  cursor,
  onNav: navigateQuery,
  teamId,
  canManageFindings = true,
  appsComplete = false,
  teamName,
}: {
  /** A request, not an array (#3244): the picker's "no apps yet" waits for an answer. */
  apps: RequestState<AppRow[]>;
  onRetryApps?: () => void;
  query: string;
  /** The app the page is narrowed to, or null for all of them. */
  scopeId: string | null;
  view: string | null;
  focusEventType: string | null;
  /** The instant the page is looking at, as a window — or null for the whole range. */
  cursor: { from: string; to: string } | null;
  onNav: (q: ObsQuery) => void;
  /** The team the tab is on — the Findings inbox is the team's, addressed by its id. */
  teamId: string;
  /** A hint from the caller's role for drawing the Findings actions; the plane is the gate. */
  canManageFindings?: boolean;
  /** True once every page of `apps` is read, so an app it lacks is one the team does not list. */
  appsComplete?: boolean;
  teamName?: string;
}) {
  const apps = useMemo(() => valueOr(appsReq, NO_APPS), [appsReq]);
  const q = readObsQuery(query);
  const hours = Number(q.hours ?? 24);
  // A version captions one app's window, so it travels with both and is dropped when either changes.
  const keepsVersion = (next: ObsQuery) =>
    next.app === q.app && !('from' in next && next.from !== q.from) && !('to' in next && next.to !== q.to);
  const onNav = (next: ObsQuery) =>
    navigateQuery({
      version: keepsVersion(next) ? q.version : undefined,
      from: q.from, to: q.to, hours: q.hours, type: q.type, level: q.level, search: q.search, invocationId: q.invocationId, groupBy: q.groupBy, field: q.field,
      // #1746: the Requests mode's facet filters travel like the other modes' filters, so a
      // tab switch and back finds them where they were.
      op: q.op, pk: q.pk, code: q.code, lvl: q.lvl, status: q.status, surface: q.surface, tpl: q.tpl, live: q.live,
      ...next,
    });
  const [timeError, setTimeError] = useState('');
  const applyWindow = (w: { from: string; to: string }) => {
    try { queryWindow({ ...q, ...w }); setTimeError(''); navigateQuery({ ...q, ...w, version: undefined }); }
    catch (e) { setTimeError((e as Error).message); }
  };
  /** A range preset, or null for "back to the range the window was cut from". */
  const preset = (h: number | null) => {
    setTimeError('');
    navigateQuery({ ...q, ...(h === null ? {} : { hours: String(h) }), from: undefined, to: undefined, version: undefined });
  };
  // One nonce for the whole page: Refresh re-asks every question on it.
  const [nonce, setNonce] = useState(0);
  // Live (#2762) only means something on a range that ends now; a brushed window is fixed.
  const live = q.live === '1' && !cursor && sectionOf(view) === 'logs';
  useEffect(() => {
    if (!live) return;
    const tick = setInterval(() => {
      // A hidden tab asks nothing; the next tick after it is shown again catches up.
      if (typeof document === 'undefined' || document.visibilityState === 'visible') setNonce((n) => n + 1);
    }, LIVE_INTERVAL_MS);
    return () => clearInterval(tick);
  }, [live]);
  const resolved = useMemo(() => {
    try { return { window: queryWindow(q), error: '' }; }
    catch (e) { return { window: queryWindow({}), error: (e as Error).message }; }
  }, [q.hours, q.from, q.to, nonce]);
  const window = resolved.window;
  // Relative presets retain the hours-only cache and work with older readers.
  // Explicit selections always send exact bounds, including partial edge buckets.
  const requestWindow = q.from && q.to ? window : undefined;
  const panelWindow = { from: window.since, to: window.until };

  // #2762: the mode tabs' counts are only what the modes the reader has opened already
  // answered — nothing is asked for them. An answer is for one app, window, filter set and
  // refresh, so a count read under another is dropped rather than shown against this page.
  const countsFor = JSON.stringify([scopeId, q, panelWindow, nonce]);
  const [answered, setAnswered] = useState<{ for: string; counts: Partial<Record<LogMode, number>> }>({ for: '', counts: {} });
  const counts = answered.for === countsFor ? answered.counts : {};
  const reportCount = useCallback(
    (mode: LogMode, n: number | null) =>
      setAnswered((a) => {
        const fresh = a.for === countsFor;
        if (fresh && a.counts[mode] === (n ?? undefined)) return a;
        const counts = { ...(fresh ? a.counts : {}) };
        if (n === null) delete counts[mode];
        else counts[mode] = n;
        return { for: countsFor, counts };
      }),
    [countsFor],
  );
  const onRequestsCount = useCallback((n: number | null) => reportCount('requests', n), [reportCount]);
  const onPatternsCount = useCallback((n: number | null) => reportCount('patterns', n), [reportCount]);

  // The Findings client is per team and stable across renders, so its list is not re-read by a re-render.
  const findingsClient = useMemo<FindingsClient>(() => (DEV_MOCK ? mockFindingsClient() : teamApi(teamId)), [teamId]);

  const app = scopeId ? apps.find((a) => a.app_scope_id === scopeId) : undefined;
  // Which menu child is open (#1767) — derived from the sub-view, never stored beside it.
  const section: ObsSection = sectionOf(view);
  const logMode = view === 'events' ? 'events' : view === 'requests' ? 'requests' : view === 'patterns' ? 'patterns' : 'logs';
  // The app filter narrows or widens the grain and keeps everything else — the window,
  // and the sub-view, which every child can now open in either mode (Logs and Processes
  // ask for an app rather than falling back). A stale invocation filter is dropped: it
  // names one app's call.
  const pickApp = (next: string | null) => onNav({ ...(next ? { app: next } : {}), invocationId: undefined, ...(view ? { view } : {}) });
  // #1752 §7a: one request, over whichever page is open. In the URL, so a request can be
  // linked to, and closing it is a step back to the page exactly as it was.
  const openRequest = (invocationId: string, atMs: number) => openRequestInUrl(invocationId, atMs);
  // One reading of the address for every page that hosts the panel (`lib/request-url.ts`):
  // a request named by a transition card deep in a record's timeline opens here too, and in
  // the scope it belongs to when that is not the page's own.
  const open = requestInUrl(query);
  const rec = recordInUrl(query);
  const trace = traceInUrl(query);
  const slideOver = (
    <>
      {rec && (rec.scopeId ?? scopeId) && (
        <RecordPanel key={`${rec.entityType}:${rec.entityId}`} teamId={teamId} scopeId={(rec.scopeId ?? scopeId)!} entityType={rec.entityType} entityId={rec.entityId} onClose={closeRecordInUrl} />
      )}
      {open && (open.scopeId ?? scopeId) && (
        <RequestSlideOver key={open.invocationId} teamId={teamId} scopeId={(open.scopeId ?? scopeId)!} invocationId={open.invocationId} atMs={open.atMs} onClose={closeRequestInUrl} teamApps={apps.map((a) => a.app_scope_id)} />
      )}
      {/* #3628: a trace stacks over the request it was opened from; Back closes it first. */}
      {trace && <TraceSlideOver key={trace.traceId} teamId={teamId} traceId={trace.traceId} atMs={trace.atMs} onClose={closeTraceInUrl} teamApps={apps.map((a) => a.app_scope_id)} />}
    </>
  );

  /**
   * Failures open their recorded details around the marker's own instant, independently
   * of the recent schedule runs. Migrations open the deployment's schema history.
   */
  const onMarker = (m: OverlayMarker): void => {
    if (!scopeId) return;
    if (m.kind === 'migration') {
      navigate(`/apps/${scopeId}/deployments`);
      return;
    }
    onNav({ app: scopeId, view: 'failures', ...windowAround(m.at) });
  };

  if (resolved.error) return <Page><p role="alert">{resolved.error}</p><Button onClick={() => navigateQuery({ ...q, hours: '24', from: undefined, to: undefined })}>Reset time</Button></Page>;

  const refresh = (
    <Button variant="ghost" size="sm" onClick={() => setNonce((n) => n + 1)}>
      Refresh
    </Button>
  );

  if (view === 'failures') {
    return <Page>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
        <PageHead title="Failures" sub={app ? `Recorded errors for ${app.name}.` : 'Recorded errors for an app.'} />
        <AppFilter apps={apps} value={scopeId} onChange={pickApp} />
        {refresh}
      </div>
      {scopeId ? <AppFailures teamId={teamId} scopeId={scopeId} window={window} nonce={nonce} onNav={onNav} />
        : <PickApp section="pulse" apps={appsReq} onRetry={onRetryApps} onPick={(app) => onNav({ app, view: 'failures' })} />}
      {slideOver}
    </Page>;
  }

  if (section === 'pulse') {
    return (
      <>
      <Pulse
        teamId={teamId}
        apps={appsReq}
        onRetryApps={onRetryApps}
        scopeId={scopeId}
        hours={hours}
        window={panelWindow}
        requestWindow={requestWindow}
        cursor={cursor}
        nonce={nonce}
        timeError={timeError}
        onNav={onNav}
        onRange={applyWindow}
        onPreset={preset}
        onApp={pickApp}
        onRefresh={() => setNonce((n) => n + 1)}
        onMarker={onMarker}
      />
      {slideOver}
      </>
    );
  }

  if (section === 'findings') {
    return (
      <Page>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
          <PageHead title="Findings" sub="Anomalies worth a look, triaged like email: acknowledge, resolve or suppress." />
          {refresh}
        </div>
        <Findings client={findingsClient} tab={tabOf(q.tab)} canManage={canManageFindings} nonce={nonce} onTab={(t) => onNav({ view: 'findings', tab: t })} />
      </Page>
    );
  }

  if (section === 'processes') {
    // Two views of one app (#1744): its declared state machines with what moved through
    // them, and a current snapshot of its wiring. Only the map has a period, and it keeps
    // its own (24h / 7 days / 30 days) — a lifecycle's week is not the log's hour.
    const sub = view === 'flow' ? 'flow' : 'map';
    const period = q.period === '24h' || q.period === '30d' ? q.period : '7d';
    return (
      <Page>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
          <PageHead
            title="Processes"
            sub={
              sub === 'map'
                ? app
                  ? <>What moved through <strong style={{ fontWeight: 550 }}>{app.name}</strong>'s declared lifecycles.</>
                  : "What moved through each app's declared lifecycles."
                : app
                  ? <>How <strong style={{ fontWeight: 550 }}>{app.name}</strong> is wired: triggers, events, consumers and connections.</>
                  : 'How each app is wired: triggers, events, consumers and connections.'
            }
          />
          <AppFilter apps={apps} value={scopeId} onChange={pickApp} />
          {refresh}
        </div>
        <Tabs
          tabs={[
            { value: 'map', label: 'State machines' },
            { value: 'flow', label: 'Flow' },
          ]}
          value={sub}
          onChange={(v) => onNav({ ...(scopeId ? { app: scopeId } : {}), view: v })}
        />
        {!app ? (
          <PickApp section={section} apps={appsReq} onRetry={onRetryApps} onPick={(s) => onNav({ app: s, view: sub })} />
        ) : sub === 'flow' ? (
          <Flow key={`${app.app_scope_id}:${nonce}`} teamId={teamId} app={app} />
        ) : (
          <ProcessMap
            teamId={teamId}
            app={app}
            entity={q.entity}
            period={period}
            sel={q.sel}
            compare={q.compare === '1'}
            nonce={nonce}
            onChange={(next) =>
              onNav({
                app: app.app_scope_id,
                view: 'map',
                ...(('entity' in next ? next.entity : q.entity) ? { entity: 'entity' in next ? next.entity : q.entity } : {}),
                period: next.period ?? period,
                ...(('sel' in next ? next.sel : q.sel) ? { sel: 'sel' in next ? next.sel : q.sel } : {}),
                ...((next.compare ?? q.compare === '1') ? { compare: '1' } : {}),
              })
            }
          />
        )}
        {slideOver}
      </Page>
    );
  }

  // The query bar and what is under it, gated as one: an app that cannot be read gets neither.
  const reads = (
    <>
      <LogQueryBar
        query={q}
        mode={logMode}
        cursor={cursor}
        onQuery={(next) => navigateQuery({ ...next, ...(scopeId ? { app: scopeId } : {}), ...(view ? { view } : {}) })}
      >
        <Select
          ariaLabel="Time range"
          size="sm"
          // A custom window is not one of the presets; it shows as the `time` chip, and
          // the select says so rather than claiming a range the read is not using.
          options={[...(cursor ? [{ value: '', label: 'Custom window', disabled: true }] : []), ...RANGE_OPTIONS]}
          value={cursor ? '' : String(hours)}
          onChange={(e) => preset(Number(e.target.value))}
          style={{ width: 150 }}
        />
        {/* A native toggle: the kit's Button carries no pressed state, and a toggle a screen
            reader cannot tell is on is half a control. Styled as the kit's sm primary/secondary. */}
        <button
          type="button"
          aria-pressed={live}
          disabled={!!cursor}
          title={cursor ? 'Live follows a range that ends now — reset the custom window first' : `Re-read every ${LIVE_INTERVAL_MS / 1000} s`}
          onClick={() => navigateQuery({ ...q, live: live ? undefined : '1' })}
          style={{
            height: 'var(--control-h-sm)',
            padding: '0 10px',
            borderRadius: 'var(--radius-sm)',
            fontFamily: 'var(--font-sans)',
            fontSize: 'var(--text-sm)',
            fontWeight: 'var(--weight-medium)',
            whiteSpace: 'nowrap',
            boxShadow: 'var(--shadow-xs)',
            border: '1px solid',
            borderColor: live ? 'transparent' : 'var(--border-default)',
            background: live ? 'var(--action-primary-bg)' : 'var(--surface-card)',
            color: live ? 'var(--action-primary-text)' : 'var(--text-primary)',
            cursor: cursor ? 'not-allowed' : 'pointer',
            opacity: cursor ? 0.5 : 1,
          }}
        >
          {live ? '● Live' : 'Live'}
        </button>
        {refresh}
      </LogQueryBar>
      {timeError && <p role="alert" style={{ margin: 0, fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{timeError}</p>}
      {scopeId && logMode === 'requests' ? (
        // #2762: Requests lays the page out as the design does — the histogram card on top,
        // the facets beside the stream card — so it draws the card itself, as its `frame`.
        <RequestsMode
          teamId={teamId}
          scopeId={scopeId}
          q={q}
          window={panelWindow}
          nonce={nonce}
          live={live}
          onFilters={(filters) => navigateQuery({ ...q, ...filters })}
          onRange={applyWindow}
          zoomed={!!cursor}
          onResetZoom={() => preset(null)}
          // A request opens over the page, so closing it leaves the list as it was.
          onOpenCall={openRequest}
          onCount={onRequestsCount}
          frame={(body) => (
            <LogStream mode={logMode} counts={counts} onMode={(k) => onNav({ app: scopeId, view: k, ...(cursor ?? {}) })}>
              {body}
            </LogStream>
          )}
        />
      ) : scopeId && logMode === 'logs' ? (
        // #2762: Lines lays out as Requests does — its histogram on top, its facets beside the stream.
        <LinesCounts
          teamId={teamId}
          scopeId={scopeId}
          q={q}
          window={panelWindow}
          nonce={nonce}
          live={live}
          onFilters={(filters) => navigateQuery({ ...q, ...filters })}
          onRange={applyWindow}
          zoomed={!!cursor}
          onResetZoom={() => preset(null)}
        >
          <LogStream mode={logMode} counts={counts} onMode={(k) => onNav({ app: scopeId, view: k, ...(cursor ?? {}) })}>
            <LinesMode teamId={teamId} scopeId={scopeId} q={q} hours={hours} nonce={nonce} live={live} cursor={cursor} window={panelWindow} onFilters={(filters) => navigateQuery({ ...q, ...filters })} onOpenRequest={openRequest} />
          </LogStream>
        </LinesCounts>
      ) : scopeId ? (
        // One card, two modes. A tab switch is a sub-view switch — same URL key, and the
        // cursor comes along: "what was happening at 09:13" is one question asked of both.
        <LogStream mode={logMode} counts={counts} onMode={(k) => onNav({ app: scopeId, view: k, ...(cursor ?? {}) })}>
          {logMode === 'patterns' && (
            <PatternsMode
              teamId={teamId}
              scopeId={scopeId}
              window={panelWindow}
              nonce={nonce}
              onCount={onPatternsCount}
              // A pattern opens its lines, in the window the reader is already looking at —
              // and ONLY the template narrows them. A level, search or invocation left over
              // from an earlier visit to Lines would otherwise quietly cut the pattern's
              // lines down to a subset, or to none.
              onOpenPattern={(tpl) =>
                onNav({ app: scopeId, view: 'logs', tpl, level: undefined, search: undefined, invocationId: undefined, op: undefined, pk: undefined, ...(cursor ?? {}) })
              }
            />
          )}
          {/* Event filters stay mounted on refresh; snapshot panels refresh by remount. */}
          {logMode === 'events' && (
            <EventExplorer
              teamId={teamId}
              key={scopeId}
              embedded
              nonce={nonce}
              query={q}
              onQuery={(filters) => navigateQuery({ ...q, ...filters })}
              scopeId={scopeId}
              hours={hours}
              {...(focusEventType ? { focusEventType } : {})}
              window={panelWindow}
            />
          )}
        </LogStream>
      ) : (
        <PickApp section={section} apps={appsReq} onRetry={onRetryApps} onPick={(s) => onNav({ app: s, view: logMode, ...(cursor ?? {}) })} />
      )}
    </>
  );

  return (
    <Page>
      {/* The app being read, named at the top with the way to another beside it: the menu
          opens Logs on the last app looked at, so which one it is must not be guessed. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0, fontSize: 18, lineHeight: '24px', fontWeight: 600, color: 'var(--text-primary)' }}>Logs</h1>
        <span style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>App</span>
        <AppFilter apps={apps} value={scopeId} onChange={pickApp} />
      </div>
      {scopeId ? (
        <AppLogsGate
          teamId={teamId}
          team={teamName}
          scopeId={scopeId}
          unlisted={appsComplete && !app}
          picker={<PickApp section={section} apps={appsReq} onRetry={onRetryApps} onPick={(s) => onNav({ app: s, view: logMode, ...(cursor ?? {}) })} />}
        >
          {reads}
        </AppLogsGate>
      ) : (
        reads
      )}
      {slideOver}
    </Page>
  );
}

/**
 * The Lines mode, with the one fact its empty state needs from outside: whether the app
 * served anything over the range. That came off the old page's traffic chart; with the
 * chart gone from Logs it is the per-app metrics read instead — and only without a
 * cursor, since under one the panel withholds the hint anyway.
 */
function LinesMode({
  teamId,
  scopeId,
  q,
  hours,
  nonce,
  live,
  cursor,
  window,
  onFilters,
  onOpenRequest,
}: {
  teamId: string;
  scopeId: string;
  q: ObsQuery;
  hours: number;
  nonce: number;
  live: boolean;
  cursor: { from: string; to: string } | null;
  window: { from: string; to: string };
  onFilters: (filters: Partial<ObsQuery>) => void;
  onOpenRequest: (invocationId: string, atMs: number) => void;
}) {
  const [metrics, setMetrics] = useState<AppMetricsView | null>(null);
  useEffect(() => {
    let live = true;
    setMetrics(null);
    if (cursor) return;
    if (DEV_MOCK) {
      setMetrics(MOCK_APP_METRICS);
      return;
    }
    api.appMetrics(teamId, hours).then((m) => live && setMetrics(m)).catch(() => {});
    return () => {
      live = false;
    };
  }, [teamId, hours, nonce, cursor === null]);
  const requests = metrics?.available ? metrics.rows.find((r) => r.scopeId === scopeId)?.requests : undefined;
  return (
    <TenantLogs
      teamId={teamId}
      embedded
      scopeId={scopeId}
      filters={q}
      onFilters={onFilters}
      onOpenRequest={onOpenRequest}
      hours={hours}
      nonce={nonce}
      live={live}
      {...(typeof requests === 'number' ? { hadTraffic: requests > 0 } : {})}
      window={window}
    />
  );
}

const NO_APPS: AppRow[] = [];

/**
 * Logs and Processes answer per app. With the filter on All apps they say so and list
 * the apps to pick, rather than falling back to Pulse — the menu would then name a page
 * the reader is not on.
 */
function PickApp({ section, apps, onRetry, onPick }: { section: ObsSection; apps: RequestState<AppRow[]>; onRetry?: () => void; onPick: (scopeId: string) => void }) {
  return (
    <div style={{ ...card, padding: 16, display: 'grid', gap: 10 }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>Pick an app</div>
      <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
        {section === 'logs' ? 'Logs and events are read one app at a time.' : 'The flow map is drawn one app at a time.'}
      </div>
      <RequestView
        state={apps}
        what="this team's apps"
        onRetry={onRetry}
        errorStyle={{ padding: 0 }}
        skeleton={
          // The app buttons, as blocks of a small button's height.
          <SkeletonRegion label="Loading apps…" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {[96, 120, 84].map((w, i) => (
              <Skeleton key={i} w={w} h={28} r={8} />
            ))}
          </SkeletonRegion>
        }
        empty={<div style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>This team has no apps yet.</div>}
      >
        {(rows) => (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {rows.map((a) => (
              <Button key={a.app_scope_id} variant="secondary" size="sm" onClick={() => onPick(a.app_scope_id)}>
                {a.name}
              </Button>
            ))}
          </div>
        )}
      </RequestView>
    </div>
  );
}
