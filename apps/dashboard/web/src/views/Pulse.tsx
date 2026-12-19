import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Badge, Button, IconButton, RequestView, Skeleton, SkeletonRegion, Tabs, valueOr, type RequestState } from '@substrat-run/ui/wa';
import {
  api,
  isApiError,
  teamApi,
  type AppHealthRow,
  type AppMetricsView,
  type AppOverlays,
  type AppRow,
  type BusinessVolumeRow,
  type BusinessVolumesView,
  type ConnectorCallsView,
  type OverlayMarker,
  type ReleaseMarker,
  type TeamTrafficSeries,
} from '../lib/api';
import { DEV_MOCK, MOCK_APP_METRICS, MOCK_APP_OVERLAYS, MOCK_BUSINESS_VOLUMES, MOCK_FLEET_HEALTH, MOCK_TEAM_TRAFFIC } from '../lib/mock';
import { MOCK_PULSE_LIVE_AT_START, MOCK_PULSE_MARKERS } from '../lib/mock-pulse';
import { isPlainClick, navigate, obsPath, teamPath } from '../lib/router';
import { liveSpans, logsPath } from '../lib/log-links';
import { boxAt, within, type BandBox } from '../lib/version-band';
import { bucketWindow } from '../lib/app-traffic';
import { BarPanel, PeriodPanel, PushBars, UNCONFIRMED_VERSIONS, VersionBand, useBandBoxes, useNarrow } from '../components/VersionBand';
import { dragWindow, type ObsQuery } from '../lib/observability-query';
import { VERDICTS, compact, duration, errorRate } from '../lib/fleet-rows';
import { applyOverlayPrefs, useOverlayPrefs } from '../lib/overlay-prefs';
import { axisLabels, clock } from '../lib/schedule-rows';
import {
  AXIS_LEFT,
  AXIS_RIGHT,
  PULSE_GRID,
  bucketSpans,
  businessChange,
  businessLabel,
  isBusinessOutcome,
  errorBarsPath,
  metricLinePath,
  pulseAppRows,
  pulseConnectorRows,
  pulseStamp,
  sparkPaths,
  xOf,
  type PulseAppRow,
  type PulseConnectorRow,
} from '../lib/pulse-rows';
import { Page } from '../components/layout';
import { OverlayChips } from '../components/OverlayChips';
import { AppFilter, PageHead } from '../components/ObsControls';
import { AppSchedules } from './AppSchedules';
import { PublicReadsCard } from './PublicReadsCard';

/**
 * Pulse (#1767): every app on one clock. The design's one-clock card — each row a name,
 * three numbers and a sparkline, every section on one grid so the sparkline column is the
 * same stretch of time all the way down — replaces the old sub-view switch and the big
 * traffic chart.
 *
 * Narrowed to one app the card gains what only one app can say: its deploy strip (release
 * markers are per-app facts; the team series carries none, and drawing one app's across
 * every row would claim instants the others never had) and its Schedules and freshness.
 *
 * Connector calls and business volumes come from their own tenant-scoped reads, so a slow
 * analytics source or a busy outbox does not hold the app rows. A business row is a move a
 * running version's declared lifecycle lets the outbox count exactly (#1750): today against
 * yesterday, and its series on the same clock.
 */

/** The ranges the plane answers — capped at 72h, so the design's 7 and 30 days are 3 days here. */
const RANGES = [
  { value: '1', label: '1h', words: 'last hour' },
  { value: '3', label: '3h', words: 'last 3 hours' },
  { value: '24', label: '24h', words: 'last 24 hours' },
  { value: '72', label: '3 days', words: 'last 3 days' },
] as const;

/** What the card's own read produces. The overlays are a second read that must not gate it. */
interface ChartRead {
  series: TeamTrafficSeries;
  markers: ReleaseMarker[];
  liveAtStart?: ReleaseMarkerVersion | undefined;
  runsProdHead?: boolean | undefined;
}

type ReleaseMarkerVersion = { version: string; versionId: string };

/** Display app traffic and health with release, failure, and schedule evidence on one clock. */
export function Pulse({
  teamId,
  apps: appsReq,
  onRetryApps,
  scopeId,
  hours,
  window,
  requestWindow,
  cursor,
  nonce,
  timeError,
  onNav,
  onRange,
  onPreset,
  onApp,
  onRefresh,
  onMarker,
}: {
  teamId: string;
  /** A request, not an array (#3244): "No apps yet" waits for the team's apps to be read. */
  apps: RequestState<AppRow[]>;
  onRetryApps?: () => void;
  scopeId: string | null;
  hours: number;
  /** The card's clock — the page's range, or the custom window a drag or a link set. */
  window: { from: string; to: string };
  /** Sent only for an explicit window; a preset keeps the hours-only request its cache is keyed on. */
  requestWindow: { since: string; until: string } | undefined;
  cursor: { from: string; to: string } | null;
  nonce: number;
  timeError: string;
  onNav: (q: ObsQuery) => void;
  onRange: (w: { from: string; to: string }) => void;
  onPreset: (hours: number | null) => void;
  onApp: (scopeId: string | null) => void;
  onRefresh: () => void;
  onMarker: (m: OverlayMarker) => void;
}) {
  const apps = useMemo(() => valueOr(appsReq, NO_APPS), [appsReq]);
  const oneApp = scopeId !== null;
  const app = scopeId ? apps.find((a) => a.app_scope_id === scopeId) : undefined;
  const [series, setSeries] = useState<TeamTrafficSeries | null>(null);
  const [markers, setMarkers] = useState<ReleaseMarker[]>([]);
  const [liveAtStart, setLiveAtStart] = useState<ReleaseMarkerVersion | undefined>(undefined);
  const [runsProdHead, setRunsProdHead] = useState<boolean | undefined>(undefined);
  // An instant inside the version period the reader chose.
  const [picked, setPicked] = useState<string | null>(null);
  const narrow = useNarrow();
  const [overlays, setOverlays] = useState<AppOverlays | undefined>(undefined);
  const [overlayError, setOverlayError] = useState(false);
  const [chartError, setChartError] = useState(false);
  const [health, setHealth] = useState<AppHealthRow[] | null | undefined>(undefined);
  const [metrics, setMetrics] = useState<AppMetricsView | null | undefined>(undefined);
  const [connectorCalls, setConnectorCalls] = useState<ConnectorCallsView | null>(null);
  const [connectorError, setConnectorError] = useState(false);
  const [business, setBusiness] = useState<BusinessVolumesView | null>(null);
  const [businessError, setBusinessError] = useState(false);
  const [allMoves, setAllMoves] = useState(false);
  const prefs = useOverlayPrefs();

  useEffect(() => {
    let live = true;
    // Cleared before the refetch: a card drawn for one app under a heading that now names
    // another is the misreading the whole page exists to prevent.
    setSeries(null);
    setMarkers([]);
    setLiveAtStart(undefined);
    setRunsProdHead(undefined);
    setPicked(null);
    setOverlays(undefined);
    setChartError(false);
    setOverlayError(false);
    if (DEV_MOCK) {
      setSeries(scopeId ? { ...MOCK_TEAM_TRAFFIC, series: MOCK_TEAM_TRAFFIC.series.filter((s) => s.scopeId === scopeId) } : MOCK_TEAM_TRAFFIC);
      if (scopeId) {
        setMarkers(MOCK_PULSE_MARKERS);
        setLiveAtStart(MOCK_PULSE_LIVE_AT_START);
        setRunsProdHead(true);
        setOverlays(MOCK_APP_OVERLAYS);
      }
      return;
    }
    // One app is the per-app route's question, and it answers the release markers with the
    // series — the team route cannot, because it plots several verticals at once.
    const read: Promise<ChartRead> = scopeId
      ? teamApi(teamId).getAppTraffic({ scopeId, hours: String(hours), ...requestWindow }).then((t) => ({
          series: { window: t.window, series: [{ scopeId, buckets: t.buckets }], bucketMinutes: t.bucketMinutes, available: t.available },
          markers: t.markers,
          liveAtStart: t.liveAtStart,
          runsProdHead: t.runsProdHead,
        }))
      : api.teamTraffic(teamId, { hours, ...requestWindow }).then((s) => ({ series: s, markers: [] }));
    // The overlays ride a second route, started beside the first and never awaited with
    // it: the card draws the moment the series lands, and a slow overlay source must not
    // hold it. A failure costs the glyphs and nothing else.
    if (scopeId) {
      teamApi(teamId)
        .getAppOverlays({ scopeId, hours: String(hours), ...requestWindow })
        .then((o) => live && setOverlays(o))
        .catch(() => live && setOverlayError(true));
    }
    read
      .then((r) => {
        if (!live) return;
        setSeries(r.series);
        setMarkers(r.markers);
        setLiveAtStart(r.liveAtStart);
        setRunsProdHead(r.runsProdHead);
      })
      .catch((e) => {
        if (!live) return;
        // A 501 and a worker predating the route say the same thing: nothing can be drawn.
        // Neither is an empty series, which would read as silence.
        setChartError(!(isApiError(e) && e.status === 501));
        setSeries({ series: [], bucketMinutes: 60, available: false });
      });
    return () => {
      live = false;
    };
  }, [teamId, scopeId, hours, nonce, requestWindow?.since, requestWindow?.until]);

  useEffect(() => {
    let live = true;
    setConnectorCalls(null);
    setConnectorError(false);
    if (DEV_MOCK) {
      const sample = MOCK_TEAM_TRAFFIC.series[0]?.buckets ?? [];
      setConnectorCalls({ available: true, buckets: sample.map((b) => ({
        provider: 'mail', start: b.start, bucketMinutes: 60,
        calls: Math.round(b.requests / 4), errors: b.errors, ok: Math.round(b.requests / 4) - b.errors,
        class4xx: 0, class5xx: b.errors, timeouts: 0, failed: 0,
        durationP50: 50, durationP95: b.durationP95 ?? 0,
      })) });
      return;
    }
    api.connectorCalls(teamId, { hours, ...requestWindow })
      .then((v) => live && setConnectorCalls(v))
      .catch(() => { if (live) { setConnectorError(true); setConnectorCalls({ available: false, buckets: [] }); } });
    return () => { live = false; };
  }, [teamId, hours, nonce, requestWindow?.since, requestWindow?.until]);

  useEffect(() => {
    let live = true;
    setBusiness(null);
    setBusinessError(false);
    if (DEV_MOCK) {
      setBusiness(scopeId ? { ...MOCK_BUSINESS_VOLUMES, rows: MOCK_BUSINESS_VOLUMES.rows.filter((r) => r.scopeId === scopeId) } : MOCK_BUSINESS_VOLUMES);
      return;
    }
    api.businessVolumes(teamId, { ...(scopeId ? { scopeIds: [scopeId] } : {}), hours, ...requestWindow })
      .then((v) => live && setBusiness(v))
      .catch(() => live && setBusinessError(true));
    return () => { live = false; };
  }, [teamId, scopeId, hours, nonce, requestWindow?.since, requestWindow?.until]);

  useEffect(() => {
    let live = true;
    setHealth(undefined);
    setMetrics(undefined);
    if (DEV_MOCK) {
      setHealth(MOCK_FLEET_HEALTH);
      setMetrics(MOCK_APP_METRICS);
      return;
    }
    // Two reads, and neither gates the other: a missing verdict still leaves the traffic,
    // and missing traffic still leaves the verdicts.
    api.fleetHealth(teamId).then((r) => live && setHealth(r.rows)).catch(() => live && setHealth(null));
    api.appMetrics(teamId, hours).then((m) => live && setMetrics(m)).catch(() => live && setMetrics(null));
    return () => {
      live = false;
    };
  }, [teamId, hours, nonce]);

  const rows = useMemo(() => {
    const all = pulseAppRows({ apps, health: health ?? null, metrics: metrics ?? null, series, custom: cursor !== null });
    return scopeId ? all.filter((r) => r.scopeId === scopeId) : all;
  }, [apps, health, metrics, series, cursor, scopeId]);
  const connectorBucketMinutes = connectorCalls?.buckets[0]?.bucketMinutes ?? (Date.parse(window.to) - Date.parse(window.from) <= 6 * 3_600_000 ? 15 : 60);
  const connectorRows = useMemo(
    () => pulseConnectorRows(connectorCalls?.available ? connectorCalls.buckets : [], window, connectorBucketMinutes),
    [connectorCalls, window.from, window.to, connectorBucketMinutes],
  );
  const shown = applyOverlayPrefs(prefs, markers, overlays);
  // The read marks from its first bucket's start, which can be earlier than the card's.
  const inWindow = shown.markers.filter((m) => xOf(m.at, window) !== null);
  const pushes = oneApp ? inWindow.filter((m) => m.kind === 'pushed').map((m) => m.at) : [];
  const spans = oneApp && prefs.live && runsProdHead ? liveSpans(markers, window, liveAtStart) : [];
  const unconfirmed = oneApp && prefs.live && runsProdHead === false;
  const { ref: bandRef, boxes, width: bandWidth } = useBandBoxes(spans, window);
  const chosen = boxAt(boxes, picked);
  const appBuckets = series?.series.find((s) => s.scopeId === scopeId)?.buckets ?? [];
  const minutes = series?.bucketMinutes ?? 60;
  const barOf = (b: (typeof appBuckets)[number]) => bucketWindow(b, minutes, { since: window.from, until: window.to });
  // The bars on the card's clock: a read may start with one that was over before it.
  const bars = appBuckets.filter((b) => Date.parse(barOf(b).to) > Date.parse(barOf(b).from));
  // A phone has one detail box, on the tapped bar or else the last one.
  const pickedBar = bars.findIndex((b) => picked !== null && within(picked, barOf(b)));
  const barIndex = pickedBar >= 0 ? pickedBar : bars.length - 1;
  const phoneBar = narrow ? bars[barIndex] : undefined;
  const migrations = (shown.overlays?.markers ?? []).filter((m) => m.kind === 'migration').map((m) => m.at);
  const panel = !scopeId ? null : narrow ? (
    phoneBar && (
      <BarPanel
        scopeId={scopeId}
        bars={bars}
        index={barIndex}
        onIndex={(i) => setPicked(barOf(bars[i]!).from)}
        bucketMinutes={minutes}
        window={window}
        measured={series?.available === true}
        spans={prefs.live && runsProdHead !== undefined ? spans : null}
        unconfirmed={unconfirmed}
        pushes={pushes}
        migrations={migrations}
      />
    )
  ) : (
    chosen >= 0 && (
      <PeriodPanel
        scopeId={scopeId}
        boxes={boxes}
        index={chosen}
        window={window}
        buckets={appBuckets}
        measured={series?.available === true}
        bucketMinutes={minutes}
        pushes={pushes}
        migrations={migrations}
        onPick={setPicked}
      />
    )
  );
  const loading = health === undefined || metrics === undefined;
  const stamp = pulseStamp(window.to);
  const range = RANGES.find((r) => Number(r.value) === hours);
  const bins = series?.bucketMinutes ? binLabel(series.bucketMinutes) : null;
  const notYet = (business?.apps ?? []).filter((a) => a.unavailable === 'not-yet-available');
  const outcomes = (business?.rows ?? []).filter(isBusinessOutcome);
  const businessShown = allMoves ? (business?.rows ?? []) : outcomes;
  const hiddenMoves = (business?.rows.length ?? 0) - outcomes.length;

  // Drag-to-zoom on the sparkline column: any row's sparkline is a handle on the card's
  // one clock. A drag shorter than a click leaves the row's own link to work.
  const drag = useRef<{ x0: number; width: number; left: number } | null>(null);
  const dragged = useRef(false);
  const [brush, setBrush] = useState<[number, number] | null>(null);
  const handle = {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      const r = e.currentTarget.getBoundingClientRect();
      drag.current = { x0: e.clientX - r.left, width: r.width, left: r.left };
      dragged.current = false;
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d) return;
      const x = e.clientX - d.left;
      if (Math.abs(x - d.x0) >= 5) setBrush([Math.max(0, Math.min(d.x0, x)) / d.width, Math.min(d.width, Math.max(d.x0, x)) / d.width]);
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      const d = drag.current;
      drag.current = null;
      setBrush(null);
      if (!d) return;
      const w = dragWindow(d.x0, e.clientX - d.left, d.width, { since: window.from, until: window.to });
      if (w) {
        dragged.current = true;
        onRange(w);
      } else if (narrow && bars.length > 0 && d.width > 0) {
        // On a phone a tap on the chart chooses the bar under the finger.
        dragged.current = true;
        const from = Date.parse(window.from);
        setPicked(new Date(from + Math.max(0, Math.min(0.999, d.x0 / d.width)) * (Date.parse(window.to) - from)).toISOString());
      }
    },
    // The click a drag or a choosing tap ends in is stopped here, before an app's row takes
    // it as its own. A touch browser may send it in a later task, or not at all, so nothing
    // times it out: the next press clears the flag.
    onClick: (e: React.MouseEvent) => {
      if (!dragged.current) return;
      dragged.current = false;
      e.stopPropagation();
    },
    onPointerCancel: () => {
      drag.current = null;
      setBrush(null);
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Escape' && drag.current) {
        drag.current = null;
        setBrush(null);
      }
    },
  };
  const openRow = (r: PulseAppRow) => {
    if (r.verdict === 'failing') {
      onNav({ app: r.scopeId, view: 'failures', hours: '24', from: undefined, to: undefined });
      return;
    }
    // All apps: a row narrows the page to its app. Already narrowed: it opens the app.
    if (oneApp) navigate(`/apps/${r.scopeId}/overview`);
    else onNav({ app: r.scopeId });
  };

  return (
    <Page>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
        <PageHead
          title="Pulse"
          sub={
            <>
              {stamp.day} · <span style={{ fontFamily: 'var(--font-mono)' }}>{stamp.time}</span> UTC ·{' '}
              {cursor ? (
                <span style={{ fontFamily: 'var(--font-mono)' }}>
                  {clock(cursor.from)}–{clock(cursor.to)}
                </span>
              ) : (
                (range?.words ?? `last ${hours} hours`)
              )}{' '}
              · {app ? app.name : 'All apps'}
            </>
          }
        />
        <AppFilter apps={apps} value={scopeId} onChange={onApp} />
        {cursor && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 28, padding: '0 4px 0 10px', fontSize: 12.5, color: 'var(--text-secondary)', background: 'var(--surface-inset)', border: '1px solid var(--border-subtle)', borderRadius: 8 }}>
            Custom interval
            <IconButton
              label="Clear custom time interval"
              onClick={() => onPreset(null)}
              style={{ '--wa-form-control-height': '20px', '--wa-form-control-padding-inline': '6px', display: 'flex', color: 'var(--text-tertiary)', fontSize: 14 } as CSSProperties}
            >
              ×
            </IconButton>
          </span>
        )}
        <div role="group" aria-label="Time range">
          <Tabs tabs={RANGES.map((r) => ({ value: r.value, label: r.label }))} value={cursor ? '' : String(hours)} onChange={(v) => onPreset(Number(v))} style={{ borderBottom: 'none' }} />
        </div>
        <Button variant="ghost" size="sm" onClick={onRefresh}>
          Refresh
        </Button>
      </div>
      {timeError && <p role="alert" style={{ margin: 0, fontSize: 12.5, color: 'var(--status-danger-fg)' }}>{timeError}</p>}

      {oneApp && (
        <div style={{ marginBottom: -8 }}>
          <OverlayChips label="On every chart" />
        </div>
      )}

      {/* On a phone the card keeps its columns and this wrapper scrolls it sideways (app.css). */}
      <div className="m-scroll-x">
        <div data-pulse-card style={{ position: 'relative', border: '1px solid var(--border-default)', borderRadius: 12, background: 'var(--surface-card)', boxShadow: 'var(--shadow-sm)', overflow: 'hidden' }}>
          {oneApp && (
            <VersionStrip
              /* Told only where the history was read and its lines are on: no list is not "no release". */
              wentLive={prefs.live && runsProdHead !== undefined ? inWindow.filter((m) => m.kind === 'went-live').length : null}
              unconfirmed={unconfirmed}
              window={window}
              boxes={boxes}
              bandRef={bandRef}
              bandWidth={bandWidth}
              selected={chosen}
              onPick={setPicked}
              narrow={narrow}
              pushes={pushes}
              buckets={appBuckets}
              bucketMinutes={series?.bucketMinutes ?? 60}
              overlayMarkers={shown.overlays?.markers ?? []}
              onMarker={onMarker}
            />
          )}
          {!narrow && panel && <div style={{ padding: '8px 16px', borderBottom: '1px solid var(--border-default)' }}>{panel}</div>}
          <div data-pulse-rows style={{ position: 'relative' }}>
            <SectionHead
              cells={['Apps', 'Requests', 'Errors', 'p95', bins ? `Requests · errors · p95 trend, ${bins} bins` : 'Requests · errors · p95 trend', 'Status']}
              first={!oneApp}
            />
            <RequestView
              state={appsReq}
              what="this team's apps"
              onRetry={onRetryApps}
              errorStyle={{ borderTop: '1px solid var(--border-subtle)' }}
              skeleton={<AppLinesSkeleton />}
              empty={<Note>No apps yet — traffic appears here once one is serving.</Note>}
            >
              {() => rows.map((r) => (
                <AppLine
                  key={r.scopeId}
                  row={r}
                  loading={loading}
                  series={series}
                  window={window}
                  stale={oneApp ? (shown.overlays?.spans ?? []) : []}
                  handle={handle}
                  onOpen={() => openRow(r)}
                  href={teamPath(r.verdict === 'failing' ? obsPath({ app: r.scopeId, view: 'failures', hours: '24' }) : oneApp ? `/apps/${r.scopeId}/overview` : obsPath({ app: r.scopeId }))}
                />
              ))}
            </RequestView>
            {series && !series.available && (
              <Note>
                {chartError
                  ? 'Traffic over time is unavailable right now.'
                  : 'Traffic over time is not available on this plane — no sparkline is drawn rather than one that would read as silence.'}
              </Note>
            )}
            <SectionHead cells={[oneApp ? 'Connectors · team' : 'Connectors', 'Calls', 'Failed', 'Latest p95', 'Calls · failed · p95', '']} />
            {connectorCalls === null ? <Note>Reading connector calls…</Note> : connectorCalls.available ? (
              connectorRows.length ? connectorRows.map((row) => (
                <ConnectorLine key={row.provider} row={row} bucketMinutes={connectorBucketMinutes} window={window} handle={handle} />
              )) : <Note>No connector calls in this window.</Note>
            ) : <Note>{connectorError ? 'Connector calls are unavailable right now.' : 'Connector call analytics are not available on this plane.'}</Note>}
            <SectionHead cells={['Business today', 'Today', 'Yesterday', 'Change', business ? `Moves per ${binLabel(business.bucketMinutes)}` : 'Moves per bucket', '']} />
            {businessError ? <Note>Business volumes are unavailable right now.</Note> : business === null ? <Note>Reading business volumes…</Note> : businessShown.length ? (
              businessShown.map((row) => (
                <BusinessLine
                  key={`${row.scopeId}:${row.entityType}:${row.state}:${row.fromInitial}`}
                  row={row}
                  app={oneApp ? null : (apps.find((a) => a.app_scope_id === row.scopeId)?.name ?? null)}
                  bucketMinutes={business.bucketMinutes}
                  window={window}
                  handle={handle}
                />
              ))
            ) : <Note>{business.rows.length ? 'No app declares a move that opens or ends a record.' : 'No app declares a lifecycle whose moves can be counted yet.'}</Note>}
            {hiddenMoves > 0 && (
              <div style={{ padding: '6px 16px', borderTop: '1px solid var(--border-subtle)' }}>
                <Button variant="ghost" size="sm" onClick={() => setAllMoves((v) => !v)}>
                  {allMoves ? 'Show outcomes only' : `Show all moves (${hiddenMoves} more)`}
                </Button>
              </div>
            )}
            {scopeId && (
              <AppSchedules
                key={`${scopeId}:${nonce}`}
                embedded
                teamId={teamId}
                scopeId={scopeId}
                window={window}
                focused={cursor !== null}
                {...(app ? { appName: app.name } : {})}
                onOpen={(next) => onNav({ app: scopeId, ...next })}
              />
            )}
            <AxisRow window={window} schedules={oneApp} />
            <PeriodMark window={window} period={narrow ? phoneBar && barOf(phoneBar) : boxes[chosen]} brush={brush} />
          </div>
        </div>
      </div>

      {narrow && panel && <div style={{ border: '1px solid var(--border-default)', borderRadius: 12, background: 'var(--surface-card)', padding: '8px 12px' }}>{panel}</div>}

      <PublicReadsCard teamId={teamId} hours={hours} window={requestWindow} nonce={nonce} />

      {oneApp && !!overlays?.incompleteSources?.length && <Footnote>Partial change history: {overlays.incompleteSources.join(', ')}. Older records may be omitted.</Footnote>}
      {oneApp && overlayError && <Footnote>Change overlays are unavailable.{series?.available ? ' Traffic is still shown.' : ''}</Footnote>}
      {oneApp && !!overlays?.unavailableSources?.length && <Footnote>Unavailable change sources: {overlays.unavailableSources.join(', ')}.</Footnote>}
      {notYet.length > 0 && (
        <Footnote>
          Business volumes need a re-push of{' '}
          {notYet.map((a) => apps.find((x) => x.app_scope_id === a.scopeId)?.name ?? a.scopeId).join(', ')}.
        </Footnote>
      )}
      {metrics === null && <Footnote>Per-app requests, errors and p95 could not be read.</Footnote>}
      {metrics && !metrics.available && <Footnote>Per-app requests, errors and p95 are not measured on this platform.</Footnote>}
      <Footnote>
        Traffic to your installations — approximate, sampled at high volume. Drag across a sparkline to narrow the window.
        {!oneApp && ' Narrow to one app for the versions it ran and its schedules on the same clock.'}
      </Footnote>
    </Page>
  );
}

/** A bin's width as the card's headers say it. */
const binLabel = (minutes: number) => (minutes < 60 ? `${minutes} min` : `${minutes / 60} h`);

const caps: CSSProperties = { fontSize: 11, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-tertiary)' };
const num: CSSProperties = { textAlign: 'right', paddingRight: 16, fontFamily: 'var(--font-mono)', fontSize: 13 };

function SectionHead({ cells, first }: { cells: string[]; first?: boolean }) {
  return (
    <div role="row" style={{ display: 'grid', gridTemplateColumns: PULSE_GRID, alignItems: 'center', padding: '0 16px', height: 32, ...(first ? {} : { borderTop: '1px solid var(--border-subtle)' }), ...caps }}>
      <span role="columnheader">{cells[0]}</span>
      <span role="columnheader" style={{ textAlign: 'right', paddingRight: 16 }}>{cells[1]}</span>
      <span role="columnheader" style={{ textAlign: 'right', paddingRight: 16 }}>{cells[2]}</span>
      <span role="columnheader" style={{ textAlign: 'right', paddingRight: 16 }}>{cells[3]}</span>
      <span role="columnheader">{cells[4]}</span>
      <span role="columnheader" style={{ textAlign: 'right' }}>{cells[5]}</span>
    </div>
  );
}

type Handle = {
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
  onClick: (e: React.MouseEvent) => void;
  onPointerCancel: () => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
};

/** One app on the clock: its numbers, its sparkline, its verdict. */
/** Render an app’s traffic and health on the shared timeline, linking failing apps to retained errors. */
function AppLine({
  row,
  loading,
  series,
  window,
  stale,
  handle,
  onOpen,
  href,
}: {
  row: PulseAppRow;
  loading: boolean;
  series: TeamTrafficSeries | null;
  window: { from: string; to: string };
  stale: AppOverlays['spans'];
  handle: Handle;
  onOpen: () => void;
  href: string;
}) {
  const [hover, setHover] = useState(false);
  const v = VERDICTS[row.verdict];
  const rate = row.requests !== null && row.errors !== null ? errorRate(row.errors, row.requests) : null;
  const hot = row.requests !== null && row.errors !== null && row.requests > 0 && row.errors / row.requests >= 0.01;
  const dash = (title: string | null) => <span title={title ?? undefined} style={{ color: 'var(--text-placeholder)' }}>{loading ? '…' : '—'}</span>;
  const spark = useMemo(() => {
    if (!row.buckets || !series) return null;
    // A bucket wholly outside the window (an edge the read rounded out to) has no place on it.
    const all = bucketSpans(row.buckets, series.bucketMinutes, window);
    const keep = row.buckets.flatMap((b, i) => (all[i]![1] > all[i]![0] ? [{ b, span: all[i]! }] : []));
    const spans = keep.map((k) => k.span);
    const buckets = keep.map((k) => k.b);
    if (buckets.length === 0) return null;
    const req = buckets.map((b) => b.requests);
    const top = Math.max(...req) * 1.1;
    const latency = buckets.map((b) => b.durationP95 ?? null);
    const latencyTop = Math.max(1, ...latency.filter((v): v is number => v !== null)) * 1.1;
    // Errors on the requests' own scale: one failed request among hundreds is a sliver,
    // not a bar as tall as the busiest hour. The path keeps a 2px floor so it is still seen.
    return {
      paths: sparkPaths(req, spans, top),
      bars: errorBarsPath(buckets.map((b) => b.errors), spans, top),
      latency: metricLinePath(latency, spans, latencyTop),
      latencyValues: buckets.map((b) => `${b.start}: ${b.durationP95 === null ? 'unavailable' : duration(b.durationP95)}`),
    };
  }, [row.buckets, series, window.from, window.to]);
  return (
    // A row, not one link: it holds two ways on. The name opens what the row always
    // opened (as does a click anywhere else in it), and Logs goes to this app's lines.
    <div
      role="row"
      data-app-row
      title={row.why}
      onClick={(e) => {
        if (!(e.target as Element).closest('a')) onOpen();
      }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{ display: 'grid', gridTemplateColumns: PULSE_GRID, alignItems: 'center', padding: '0 16px', height: 48, borderTop: '1px solid var(--border-subtle)', color: 'var(--text-primary)', cursor: 'pointer', background: hover ? 'var(--surface-hover)' : undefined }}
    >
      <span role="cell" style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, paddingRight: 8 }}>
        <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
          <a
            href={href}
            draggable={false}
            onClick={(e) => {
              if (!isPlainClick(e)) return;
              e.preventDefault();
              onOpen();
            }}
            style={{ fontSize: 13.5, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: 'inherit', textDecoration: 'none' }}
          >
            {row.name}
          </a>
          <span title={row.scopeId} style={{ fontSize: 11.5, color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {row.vertical}
          </span>
        </span>
        <a
          href={teamPath(logsPath(row.scopeId, window))}
          aria-label={`Logs for ${row.name}`}
          draggable={false}
          onClick={(e) => {
            if (!isPlainClick(e)) return;
            e.preventDefault();
            navigate(logsPath(row.scopeId, window));
          }}
          style={{ flexShrink: 0, fontSize: 12, fontWeight: 600, lineHeight: '22px', padding: '0 8px', borderRadius: 6, border: '1px solid var(--border-default)', background: 'var(--surface-card)', color: 'var(--text-link)', textDecoration: 'none' }}
        >
          Logs
        </a>
      </span>
      <span role="cell" style={num}>{row.requests === null ? dash(row.unread) : compact(row.requests)}</span>
      <span role="cell" style={{ ...num, color: hot ? 'var(--status-danger-fg)' : 'var(--text-primary)' }}>{rate ?? dash(row.unread)}</span>
      <span role="cell" style={{ ...num, color: 'var(--text-secondary)' }}>{row.p95 === null ? dash(row.p95Why ?? row.unread) : duration(row.p95)}</span>
      <span
        role="cell"
        data-pulse-axis
        aria-label={spark?.latency ? `p95 per bucket: ${spark.latencyValues.join(', ')}` : 'No p95 bucket trend available'}
        {...handle}
        style={{ position: 'relative', display: 'block', height: 44, touchAction: 'none' }}
      >
        {stale.map((s) => {
          const a = Math.max(0, xOf(s.from, window) ?? (Date.parse(s.from) < Date.parse(window.from) ? 0 : 1));
          const b = Math.min(1, xOf(s.to, window) ?? (Date.parse(s.to) > Date.parse(window.to) ? 1 : 0));
          return b > a ? (
            <span
              key={`${s.from}:${s.label}`}
              title={`${s.label} stale`}
              style={{ position: 'absolute', top: 0, bottom: 0, left: `${(a * 100).toFixed(2)}%`, width: `${((b - a) * 100).toFixed(2)}%`, background: 'repeating-linear-gradient(135deg, color-mix(in srgb, var(--status-warning-fg) 22%, transparent) 0 4px, transparent 4px 8px)' }}
            />
          ) : null;
        })}
        {spark?.paths && (
          <svg viewBox="0 0 480 32" preserveAspectRatio="none" aria-hidden style={{ position: 'absolute', top: 6, left: 0, width: '100%', height: 32, display: 'block' }}>
            <path d={spark.paths.area} fill="color-mix(in srgb, var(--text-secondary) 12%, transparent)" stroke="none" />
            <path d={spark.paths.line} fill="none" stroke="var(--text-secondary)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
            {spark.bars && <path d={spark.bars} fill="var(--status-danger-fg)" stroke="none" />}
            {spark.latency && <path data-p95-path d={spark.latency} fill="none" stroke="var(--status-info-fg)" strokeWidth={1.5} strokeDasharray="3 2" vectorEffect="non-scaling-stroke"><title>p95 per bucket, scaled separately from requests</title></path>}
          </svg>
        )}
      </span>
      <span role="cell" style={{ display: 'flex', justifyContent: 'flex-end' }}>
        {loading ? <span style={{ color: 'var(--text-placeholder)' }}>…</span> : <Badge status={v.status}>{v.label}</Badge>}
      </span>
    </div>
  );
}

/** One provider on the same clock as every app. Counts and p95 keep separate scales. */
function ConnectorLine({ row, bucketMinutes, window, handle }: {
  row: PulseConnectorRow;
  bucketMinutes: number;
  window: { from: string; to: string };
  handle: Handle;
}) {
  const spans = bucketSpans(row.buckets, bucketMinutes, window);
  const calls = row.buckets.map((b) => b.calls);
  const top = Math.max(1, ...calls) * 1.1;
  const latency = row.buckets.map((b) => b.durationP95);
  const latencyTop = Math.max(1, ...latency.filter((v): v is number => v !== null)) * 1.1;
  const paths = sparkPaths(calls, spans, top);
  const bars = errorBarsPath(row.buckets.map((b) => b.errors), spans, top);
  const p95 = metricLinePath(latency, spans, latencyTop);
  return (
    <div role="row" style={{ display: 'grid', gridTemplateColumns: PULSE_GRID, alignItems: 'center', padding: '0 16px', height: 48, borderTop: '1px solid var(--border-subtle)' }}>
      <span role="cell" style={{ fontSize: 13.5, fontWeight: 500 }}>{row.provider}</span>
      <span role="cell" style={num}>{compact(row.calls)}</span>
      <span role="cell" style={{ ...num, color: row.errors ? 'var(--status-danger-fg)' : 'var(--text-primary)' }}>{compact(row.errors)}</span>
      <span role="cell" style={{ ...num, color: 'var(--text-secondary)' }} title="Latest bucket with a latency observation">{row.latestP95 === null ? '—' : duration(row.latestP95)}</span>
      <span
        role="cell"
        data-pulse-axis
        aria-label={p95
          ? `Connector p95 per bucket: ${row.buckets.map((b) => `${b.start}: ${b.durationP95 === null ? 'unavailable' : duration(b.durationP95)}`).join(', ')}`
          : 'No connector p95 bucket trend available'}
        {...handle}
        style={{ position: 'relative', display: 'block', height: 44, touchAction: 'none' }}
      >
        <svg viewBox="0 0 480 32" preserveAspectRatio="none" aria-hidden style={{ position: 'absolute', top: 6, left: 0, width: '100%', height: 32, display: 'block' }}>
          {paths && <path d={paths.line} fill="none" stroke="var(--text-secondary)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />}
          {bars && <path d={bars} fill="var(--status-danger-fg)" stroke="none" />}
          {p95 && <path d={p95} fill="none" stroke="var(--status-info-fg)" strokeWidth={1.5} strokeDasharray="3 2" vectorEffect="non-scaling-stroke"><title>Connector p95 per bucket, scaled separately from calls</title></path>}
        </svg>
      </span>
      <span role="cell" style={{ textAlign: 'right', fontSize: 12 }}><a href={teamPath('/integrations')} style={{ color: 'var(--text-link)' }}>Integrations →</a></span>
    </div>
  );
}

/** One declared move on the clock: what moved where, today against yesterday, and its series. */
function BusinessLine({ row, app, bucketMinutes, window, handle }: {
  row: BusinessVolumeRow;
  /** The app's name, shown when the card covers every app. */
  app: string | null;
  bucketMinutes: number;
  window: { from: string; to: string };
  handle: Handle;
}) {
  const spans = bucketSpans(row.buckets, bucketMinutes, window);
  const counts = row.buckets.map((b) => b.count);
  const paths = sparkPaths(counts, spans, Math.max(1, ...counts) * 1.1);
  const change = businessChange(row.today, row.yesterday);
  const tone = change?.tone === 'up' ? 'var(--status-success-fg)' : change?.tone === 'down' ? 'var(--status-danger-fg)' : 'var(--text-secondary)';
  return (
    <div role="row" style={{ display: 'grid', gridTemplateColumns: PULSE_GRID, alignItems: 'center', padding: '0 16px', height: 48, borderTop: '1px solid var(--border-subtle)' }}>
      <span role="cell" style={{ minWidth: 0 }} title={`Counted from ${row.operations.join(', ')}`}>
        <span style={{ display: 'block', fontSize: 13.5, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {businessLabel(row)}
        </span>
        {app && <span style={{ display: 'block', fontSize: 12, color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{app}</span>}
      </span>
      <span role="cell" style={num}>{compact(row.today)}</span>
      <span role="cell" style={{ ...num, color: 'var(--text-secondary)' }}>{compact(row.yesterday)}</span>
      <span role="cell" style={{ ...num, color: tone }}>{change?.text ?? '—'}</span>
      <span
        role="cell"
        data-pulse-axis
        aria-label={`${row.entityType} moved to ${row.state} per bucket: ${row.buckets.map((b) => `${b.start}: ${b.count}`).join(', ')}`}
        {...handle}
        style={{ position: 'relative', display: 'block', height: 44, touchAction: 'none' }}
      >
        <svg viewBox="0 0 480 32" preserveAspectRatio="none" aria-hidden style={{ position: 'absolute', top: 6, left: 0, width: '100%', height: 32, display: 'block' }}>
          {paths && <path d={paths.area} fill="var(--surface-inset)" stroke="none" />}
          {paths && <path d={paths.line} fill="none" stroke="var(--text-secondary)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />}
        </svg>
      </span>
      <span role="cell" style={{ textAlign: 'right', fontSize: 12 }}>
        <a href={teamPath(obsPath({ app: row.scopeId, view: 'map', entity: row.entityType, period: '24h' }))} style={{ color: 'var(--text-link)' }}>Process →</a>
      </span>
    </div>
  );
}

/**
 * The strip over one app's card: the version band on the sparkline column, the pushes as
 * small bars under it, and a rail of the other facts — migrations (■), failed runs (×)
 * and recorded failures (!) — each a way into what explains it.
 */
function VersionStrip({
  wentLive,
  unconfirmed,
  window,
  boxes,
  bandRef,
  bandWidth,
  selected,
  onPick,
  narrow,
  pushes,
  buckets,
  bucketMinutes,
  overlayMarkers,
  onMarker,
}: {
  /** Null = nothing is known to say about releases. */
  wentLive: number | null;
  unconfirmed: boolean;
  window: { from: string; to: string };
  boxes: BandBox[];
  bandRef: (node: HTMLElement | null) => void;
  bandWidth: number;
  selected: number;
  onPick: (instant: string | null) => void;
  narrow: boolean;
  pushes: string[];
  buckets: TeamTrafficSeries['series'][number]['buckets'];
  bucketMinutes: number;
  overlayMarkers: OverlayMarker[];
  onMarker: (m: OverlayMarker) => void;
}) {
  const rail = overlayMarkers.flatMap((m, i) => {
    const x = xOf(m.at, window);
    if (x === null) return [];
    const [glyph, color] = m.kind === 'migration' ? ['■', 'var(--text-secondary)'] : m.kind === 'run-failed' ? ['×', 'var(--status-danger-fg)'] : ['!', 'var(--status-danger-fg)'];
    return [{ key: `o:${i}`, x, glyph, color, title: `${m.label}${m.detail ? ` · ${m.detail}` : ''} · ${clock(m.at)} UTC`, go: () => onMarker(m) }];
  });
  return (
    <div style={{ display: 'grid', gridTemplateColumns: PULSE_GRID, padding: '4px 16px', borderBottom: '1px solid var(--border-default)', background: 'var(--surface-inset)' }}>
      <span style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
        <span style={caps}>Versions</span>
        {wentLive !== null && (
          <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
            {wentLive === 0 ? 'No release went' : `${wentLive} ${wentLive === 1 ? 'release' : 'releases'} went`} {unconfirmed ? 'to prod' : 'live'}
          </span>
        )}
        {unconfirmed && <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{UNCONFIRMED_VERSIONS}</span>}
        {pushes.length > 0 && <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>Small bars are pushes</span>}
      </span>
      <span />
      <span />
      <span />
      <span ref={bandRef} style={{ display: 'block', minWidth: 0 }}>
        {!narrow && <VersionBand boxes={boxes} width={bandWidth} window={window} selected={selected} onPick={onPick} />}
        <PushBars pushes={pushes} buckets={buckets} bucketMinutes={bucketMinutes} window={window} />
        {rail.length > 0 && (
          <span style={{ position: 'relative', display: 'block', height: 16 }} role="group" aria-label="Changes">
            {rail.map((r) => (
              <button
                key={r.key}
                type="button"
                title={r.title}
                aria-label={r.title}
                onClick={r.go}
                style={{ appearance: 'none', border: 0, background: 'none', padding: 0, position: 'absolute', left: `${(r.x * 100).toFixed(2)}%`, top: 1, transform: 'translateX(-50%)', fontFamily: 'var(--font-mono)', fontSize: 10.5, lineHeight: '14px', color: r.color, cursor: 'pointer' }}
              >
                {r.glyph}
              </button>
            ))}
          </span>
        )}
      </span>
      <span />
    </div>
  );
}

/** The chosen period and the drag brush, marked down the sparkline column. */
function PeriodMark({ window, period, brush }: { window: { from: string; to: string }; period: { from: string; to: string } | undefined; brush: [number, number] | null }) {
  const mark = (left: number, right: number): CSSProperties => ({
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: `${(left * 100).toFixed(2)}%`,
    width: `${(Math.max(0, right - left) * 100).toFixed(2)}%`,
    background: 'color-mix(in srgb, var(--brand-400) 14%, transparent)',
    borderLeft: '1px solid var(--brand-400)',
    borderRight: '1px solid var(--brand-400)',
  });
  const start = Date.parse(window.from);
  const length = Date.parse(window.to) - start;
  return (
    <div aria-hidden style={{ position: 'absolute', top: 0, bottom: 28, left: AXIS_LEFT, right: AXIS_RIGHT, pointerEvents: 'none' }}>
      {period && <span data-period-mark style={mark((Date.parse(period.from) - start) / length, (Date.parse(period.to) - start) / length)} />}
      {brush && <span data-pulse-brush style={mark(brush[0], brush[1])} />}
    </div>
  );
}

/** The card's time axis: the legend, then the ticks under the sparkline column. */
function AxisRow({ window, schedules }: { window: { from: string; to: string }; schedules: boolean }) {
  const swatch = (style: CSSProperties, label: string) => (
    <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
      <span style={style} />
      {label}
    </span>
  );
  return (
    <div style={{ display: 'grid', gridTemplateColumns: PULSE_GRID, padding: '0 16px', height: 28, borderTop: '1px solid var(--border-default)' }}>
      <span style={{ fontSize: 11.5, color: 'var(--text-tertiary)', display: 'flex', alignItems: 'center', gap: 10 }}>
        {swatch({ width: 10, height: 2, background: 'var(--text-secondary)' }, 'runtime')}
        {schedules && swatch({ width: 2, height: 10, background: 'var(--text-tertiary)' }, 'run')}
        {schedules && swatch({ width: 2, height: 12, background: 'var(--status-danger-fg)' }, 'failed')}
        <span>UTC</span>
      </span>
      <span />
      <span />
      <span />
      <span style={{ position: 'relative' }}>
        {axisLabels(window).map((t) => (
          <span
            key={t.left}
            style={{
              position: 'absolute',
              left: `${(t.left * 100).toFixed(2)}%`,
              top: 6,
              transform: t.left === 0 ? 'none' : t.left === 1 ? 'translateX(-100%)' : 'translateX(-50%)',
              fontFamily: 'var(--font-mono)',
              fontSize: 10.5,
              color: 'var(--text-tertiary)',
              whiteSpace: 'nowrap',
            }}
          >
            {t.label}
          </span>
        ))}
      </span>
      <span />
    </div>
  );
}

const NO_APPS: AppRow[] = [];

/** The apps section while the team's apps are read: `AppLine`'s height, in its grid (#3244). */
function AppLinesSkeleton() {
  return (
    <SkeletonRegion label="Loading apps…">
      {[0, 1, 2].map((i) => (
        <div key={i} style={{ display: 'grid', gridTemplateColumns: PULSE_GRID, alignItems: 'center', padding: '0 16px', height: 48, borderTop: '1px solid var(--border-subtle)' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Skeleton w={8} h={8} r={4} />
            <Skeleton w="60%" h={12} />
          </span>
          <Skeleton w={40} h={12} />
          <Skeleton w={32} h={12} />
          <Skeleton w={44} h={12} />
          <Skeleton w="85%" h={22} />
          <Skeleton w={64} h={20} r={999} />
        </div>
      ))}
    </SkeletonRegion>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <div style={{ padding: '10px 16px', borderTop: '1px solid var(--border-subtle)', fontSize: 12.5, color: 'var(--text-tertiary)' }}>{children}</div>;
}

function Footnote({ children }: { children: ReactNode }) {
  return <p style={{ margin: '-8px 0 0', fontSize: 12, color: 'var(--text-tertiary)' }}>{children}</p>;
}
