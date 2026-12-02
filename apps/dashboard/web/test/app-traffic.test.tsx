import { requestOk } from '@substrat-run/ui/wa';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppTraffic } from '../src/views/AppTraffic';
import { Pulse } from '../src/views/Pulse';
import { api, teamApi, type TrafficSeries } from '../src/lib/api';
import { ApiError as GeneratedApiError } from '../src/lib/api.generated';
import { useTenantMetrics } from '../src/lib/use-tenant-metrics';
import { classTotals, rangeLabel, resolveClockRange, seriesWindow, sizeCoverage, surfaceRows } from '../src/lib/app-traffic';
import { applyOverlayPrefs, OVERLAY_PREFS_KEY, parseOverlayPrefs, resetOverlayPrefs } from '../src/lib/overlay-prefs';
import { buttons, type } from './wa';

const day = { since: '2026-09-01T00:00:00.000Z', until: '2026-09-02T00:00:00.000Z' };
const hourly = Array.from({ length: 24 }, (_, i) => ({
  start: new Date(Date.parse(day.since) + i * 3_600_000).toISOString(),
  requests: 100,
  errors: 2,
  green: 95,
  yellow: 3,
}));
const series: TrafficSeries = {
  window: day,
  buckets: hourly,
  markers: [
    { at: '2026-09-01T06:30:00.000Z', kind: 'pushed', version: '1.2.0', versionId: 'v2' },
    { at: '2026-09-01T07:30:00.000Z', kind: 'went-live', version: '1.2.0', versionId: 'v2' },
  ],
  bucketMinutes: 60,
  available: true,
};

let container: HTMLDivElement, root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  localStorage.clear();
  resetOverlayPrefs();
  window.history.replaceState(null, '', '/');
  HTMLElement.prototype.setPointerCapture = vi.fn();
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, width: 480, height: 130, right: 480, bottom: 130, x: 0, y: 0, toJSON: () => ({}),
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

function pointer(target: Element, kind: string, x: number) {
  act(() => {
    const e = new MouseEvent(kind, { bubbles: true, cancelable: true, clientX: x, button: 0 });
    Object.defineProperties(e, { pointerId: { value: 1 } });
    target.dispatchEvent(e);
  });
}
const buttonNamed = (text: string) => buttons(container).find((b) => b.textContent?.includes(text));
const pushedGlyphs = () => [...container.querySelectorAll('svg[aria-label^="Overlay markers"] text')].filter((t) => t.textContent === '○');

describe('app traffic derivations (#1767)', () => {
  it('resolves clock inputs to their most recent occurrence, across midnight', () => {
    const now = Date.parse('2026-09-02T10:00:00.000Z');
    expect(resolveClockRange('22:00', '02:00', now)).toEqual({ from: '2026-09-01T22:00:00.000Z', to: '2026-09-02T02:00:00.000Z' });
    // An end later than now today is yesterday's.
    expect(resolveClockRange('09:00', '11:00', now)).toEqual({ from: '2026-09-01T09:00:00.000Z', to: '2026-09-01T11:00:00.000Z' });
    expect(resolveClockRange('nine', '11:00', now)).toHaveProperty('error');
  });

  it('names the days when a range ends exactly at midnight', () => {
    expect(rangeLabel({ since: '2026-09-01T23:00:00.000Z', until: '2026-09-02T00:00:00.000Z' }, 15)).toBe('Tue 23:00 → Wed 00:00 UTC · 15 min bars');
    // Same UTC date at both ends: no day names.
    expect(rangeLabel({ since: '2026-09-01T22:00:00.000Z', until: '2026-09-01T23:59:00.000Z' }, 15)).toBe('22:00 → 23:59 UTC · 15 min bars');
  });

  it('accepts only timezone-qualified instants, never one read in the browser zone', () => {
    const now = Date.parse('2026-09-02T10:00:00.000Z');
    expect(resolveClockRange('2026-09-02T08:00:00Z', '2026-09-02T09:00:00+00:00', now)).toEqual({ from: '2026-09-02T08:00:00.000Z', to: '2026-09-02T09:00:00.000Z' });
    expect(resolveClockRange('2026-09-02T08:00:00', '2026-09-02T09:00:00Z', now)).toHaveProperty('error');
    expect(resolveClockRange('2026-09-02T08:00:00Z', '2026-09-02T09:00:00', now)).toHaveProperty('error');
  });

  it('never counts a 4xx as ok when the split is missing', () => {
    expect(classTotals(hourly)).toEqual({ ok: 2280, refused: 72, failed: 48 });
    expect(classTotals([{ start: day.since, requests: 10, errors: 1 }])).toEqual({ ok: null, refused: null, failed: 1 });
  });

  it('clips an unechoed window to now, and labels the bucket width', () => {
    const { window: _, ...bare } = series;
    expect(seriesWindow(bare, Date.parse('2026-09-01T23:30:00.000Z'))).toEqual({ since: day.since, until: '2026-09-01T23:30:00.000Z' });
    expect(rangeLabel({ since: '2026-09-01T10:00:00.000Z', until: '2026-09-01T11:00:00.000Z' }, 15)).toBe('10:00 → 11:00 UTC · 15 min bars');
  });

  it('gives a surface with no traffic no rate, and names bound surfaces by their label', () => {
    const rows = surfaceRows(
      [
        { scopeId: 's', vertical: null, surface: 'api', requests: 0, errors: 0, durationP50: 0, durationP95: 0 },
        { scopeId: 's', vertical: null, surface: 'app', requests: 200, errors: 4, durationP50: 80, durationP95: 450 },
      ],
      [{ surface: 'app', label: 'Web app', hostname: 'acme.example' }],
    );
    expect(rows.map((r) => [r.name, r.sub, r.rate, r.rateHigh, r.p95Slow])).toEqual([
      ['Web app', 'app · acme.example', '2.00%', true, true],
      ['api', null, '—', false, false],
    ]);
  });

  it('shows the bytes served for the sized requests, names the unsized ones, and guesses at neither (#3709)', () => {
    const base = { scopeId: 's', vertical: null, errors: 0, durationP50: 1, durationP95: 1 };
    const rows = surfaceRows(
      [
        // Ranges and downloads with a length, and a stream without one.
        { ...base, surface: 'media', requests: 40, responseBytes: 157_286_400, sizedRequests: 30, unsizedRequests: 10 },
        // Every request sized: no note.
        { ...base, surface: 'api', requests: 20, responseBytes: 4_200, sizedRequests: 20, unsizedRequests: 0 },
        // Nothing sized: no figure, only how many could not be.
        { ...base, surface: 'app', requests: 10, responseBytes: 0, sizedRequests: 0, unsizedRequests: 4 },
        // A plane that predates the size, or a window from before the router measured it.
        { ...base, surface: 'old', requests: 5 },
      ],
      [],
    );
    expect(rows.map((r) => [r.name, r.served, r.servedNotes])).toEqual([
      ['media', '157.29 MB', ['30 of 40 sized (75%)']],
      ['api', '4.2 kB', ['all 20 sized']],
      ['app', '—', ['none of 4 sized', '6 before sizing']],
      ['old', '—', []],
    ]);
  });

  it('reads coverage over the measured requests only, never the history routed before sizing (#3709)', () => {
    const base = { scopeId: 's', vertical: null, surface: 'media', errors: 0, durationP50: 1, durationP95: 1, responseBytes: 1_000 };
    // A window across the deploy that started measuring: 50 points from before it read as
    // unrecorded, and must neither count as unknown nor pull the share down.
    expect(sizeCoverage({ ...base, requests: 150, sizedRequests: 90, unsizedRequests: 10 })).toEqual({
      sized: 90, unsized: 10, measured: 100, unmeasured: 50, share: 0.9,
    });
    // Only history in the window: nothing measured, so no share at all rather than 0 %.
    expect(sizeCoverage({ ...base, requests: 7, sizedRequests: 0, unsizedRequests: 0 })).toMatchObject({ measured: 0, unmeasured: 7, share: null });
    // A plane that does not carry the size has no coverage to report.
    expect(sizeCoverage({ ...base, requests: 7 })).toBeNull();

    const notes = (sized: number, unsized: number, requests = sized + unsized) =>
      surfaceRows([{ ...base, requests, sizedRequests: sized, unsizedRequests: unsized }], [])[0]?.servedNotes;
    expect(notes(90, 10, 150)).toEqual(['90 of 100 sized (90%)', '50 before sizing']);
    expect(notes(0, 0, 7)).toEqual(['7 before sizing']);
    // One unsized request in a thousand is not 100 %, and one sized is not 0 %.
    expect(notes(999, 1)).toEqual(['999 of 1,000 sized (99%)']);
    expect(notes(1, 999)).toEqual(['1 of 1,000 sized (<1%)']);
  });

  it('reads unreadable prefs as all on, and filters each kind by its own switch', () => {
    expect(parseOverlayPrefs('{bad')).toEqual({ pushed: true, live: true, mig: true, fail: true, rec: true, stale: true });
    const prefs = { ...parseOverlayPrefs(null), pushed: false, stale: false };
    const out = applyOverlayPrefs(prefs, series.markers, { markers: [], spans: [{ from: day.since, to: day.until, kind: 'stale', label: 'x' }], truncated: false });
    expect(out.markers.map((m) => m.kind)).toEqual(['went-live']);
    expect(out.overlays?.spans).toEqual([]);
  });
});

describe('App › Overview traffic card (#1767)', () => {
  const mount = async () => {
    const traffic = vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockImplementation(async ({ since, until }) =>
      since && until ? { ...series, window: { since, until }, bucketMinutes: 15, buckets: hourly.slice(0, 4).map((b, i) => ({ ...b, start: new Date(Date.parse(since) + i * 900_000).toISOString() })) } : series,
    );
    vi.spyOn(teamApi('team-a'), 'getAppOverlays').mockResolvedValue({ markers: [], spans: [], truncated: false });
    const metrics = vi.spyOn(api, 'appTenantMetrics').mockResolvedValue([]);
    await act(async () => root.render(<AppTraffic teamId="team-a" scopeId="app-a" surfaces={[]} />));
    return { traffic, metrics };
  };

  // `wa-button` is `type="button"` unless told otherwise, and nothing else would say so.
  it('Apply submits the range form, which reads the typed window', async () => {
    const { traffic } = await mount();
    const apply = buttonNamed('Apply')!;
    expect(apply.getAttribute('type')).toBe('submit');
    act(() => type(container.querySelector('wa-input[label="From (UTC, HH:MM)"]')!, 'nonsense'));
    await act(async () => apply.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(traffic).toHaveBeenCalledTimes(1);
  });

  it('a drag re-reads the narrower window, which the plane answers in finer bars; Undo steps back', async () => {
    const { traffic, metrics } = await mount();
    expect(container.textContent).toContain('Last 24 hours · 1 h bars');
    const plot = container.querySelector('[data-traffic-plot] rect')!;
    await act(async () => {
      pointer(plot, 'pointerdown', 240);
      pointer(plot, 'pointermove', 280);
      pointer(plot, 'pointerup', 280);
    });
    const zoomed = { since: '2026-09-01T12:00:00.000Z', until: '2026-09-01T14:00:00.000Z' };
    expect(traffic).toHaveBeenLastCalledWith({ scopeId: 'app-a', hours: '24', ...zoomed });
    expect(metrics).toHaveBeenLastCalledWith('team-a', 'app-a', 24, zoomed);
    expect(container.textContent).toContain('12:00 → 14:00 UTC · 15 min bars');
    await act(async () => [...container.querySelectorAll('a')].find((a) => a.textContent === 'Undo zoom')!.click());
    expect(traffic).toHaveBeenLastCalledWith({ scopeId: 'app-a', hours: '24' });
  });

  it('with the parent\'s 24h read it asks for no metrics of its own, until a zoom needs a window', async () => {
    vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockImplementation(async ({ since, until }) =>
      since && until ? { ...series, window: { since, until }, bucketMinutes: 15, buckets: hourly.slice(0, 4).map((b, i) => ({ ...b, start: new Date(Date.parse(since) + i * 900_000).toISOString() })) } : series,
    );
    vi.spyOn(teamApi('team-a'), 'getAppOverlays').mockResolvedValue({ markers: [], spans: [], truncated: false });
    const metrics = vi.spyOn(api, 'appTenantMetrics').mockResolvedValue([]);
    const rows = [{ scopeId: 'app-a', vertical: null, surface: 'api', requests: 1234, errors: 5, durationP50: 10, durationP95: 20 }];
    await act(async () => root.render(<AppTraffic teamId="team-a" scopeId="app-a" surfaces={[]} metrics24={{ state: 'ok', rows }} />));
    expect(metrics).not.toHaveBeenCalled();
    expect(container.textContent).toContain('1,234');
    const plot = container.querySelector('[data-traffic-plot] rect')!;
    await act(async () => {
      pointer(plot, 'pointerdown', 240);
      pointer(plot, 'pointermove', 280);
      pointer(plot, 'pointerup', 280);
    });
    expect(metrics).toHaveBeenCalledTimes(1);
    expect(metrics).toHaveBeenLastCalledWith('team-a', 'app-a', 24, { since: '2026-09-01T12:00:00.000Z', until: '2026-09-01T14:00:00.000Z' });
  });

  it('the Overview reads 24h metrics once, and the traffic card rides that read', async () => {
    vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockResolvedValue(series);
    vi.spyOn(teamApi('team-a'), 'getAppOverlays').mockResolvedValue({ markers: [], spans: [], truncated: false });
    const metrics = vi.spyOn(api, 'appTenantMetrics').mockResolvedValue([]);
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    const Both = () => {
      const m = useTenantMetrics('team-a', 'app-a');
      return (
        <>
          <AppTraffic teamId="team-a" scopeId="app-a" surfaces={[]} metrics24={m} />
        </>
      );
    };
    await act(async () => root.render(<Both />));
    expect(metrics).toHaveBeenCalledTimes(1);
    expect(metrics).toHaveBeenCalledWith('team-a', 'app-a', 24);
  });

  it('reads a 501 from the tenant metrics as absent, and any other failure as an error', async () => {
    const states: string[] = [];
    const Probe = () => {
      states.push(useTenantMetrics('team-a', 'app-a').state);
      return null;
    };
    const metrics = vi.spyOn(api, 'appTenantMetrics').mockRejectedValueOnce(new GeneratedApiError(501, 'no traffic here', null));
    await act(async () => root.render(<Probe />));
    expect(states.at(-1)).toBe('absent');
    metrics.mockRejectedValueOnce(new GeneratedApiError(500, 'boom', null));
    await act(async () => root.render(<Probe key="again" />));
    expect(states.at(-1)).toBe('error');
  });

  it('a click pins its bar, and the pin opens the logs for exactly that window', async () => {
    await mount();
    const plot = container.querySelector('[data-traffic-plot] rect')!;
    pointer(plot, 'pointerdown', 101);
    pointer(plot, 'pointerup', 101);
    expect(container.textContent).toContain('05:00–06:00 UTC');
    act(() => buttonNamed('Open logs for this window')!.click());
    const at = new URL(window.location.href);
    expect(at.pathname).toBe('/observability');
    expect(Object.fromEntries(at.searchParams)).toEqual({ app: 'app-a', view: 'logs', from: '2026-09-01T05:00:00.000Z', to: '2026-09-01T06:00:00.000Z' });
  });

  it('shares one overlay switch across charts, and persists it for the viewer', async () => {
    await mount();
    vi.spyOn(api, 'fleetHealth').mockResolvedValue({ rows: [] });
    vi.spyOn(api, 'appMetrics').mockResolvedValue({ available: true, cap: null, rows: [] });
    vi.spyOn(api, 'appSchedules').mockRejectedValue(new Error('unavailable'));
    // Two live charts over the same day: the app page's traffic card and Pulse's one-clock
    // card, each with its own row of chips.
    await act(async () =>
      root.render(
        <>
          <AppTraffic teamId="team-a" scopeId="app-a" surfaces={[]} />
          <Pulse
            teamId="team-a"
            apps={requestOk([{ app_scope_id: 'app-a', name: 'App A', vertical_slug: 'helpdesk', status: 'active' } as AppRow])}
            scopeId="app-a"
            hours={24}
            window={{ from: day.since, to: day.until }}
            requestWindow={day}
            cursor={null}
            nonce={0}
            timeError=""
            onNav={vi.fn()}
            onRange={vi.fn()}
            onPreset={vi.fn()}
            onApp={vi.fn()}
            onRefresh={vi.fn()}
            onMarker={vi.fn()}
          />
        </>,
      ),
    );
    const pulsePushes = () => container.querySelectorAll('[data-pulse-card] button[aria-label*=" pushed "]');
    const pulseLines = () => container.querySelectorAll('[data-deploy-line="pushed"]');
    expect(container.querySelectorAll('[aria-label="Chart overlays"]')).toHaveLength(2);
    expect(pushedGlyphs()).toHaveLength(1);
    expect(pulsePushes()).toHaveLength(1);
    expect(pulseLines()).toHaveLength(1);
    // One chip, on the app card: the kind leaves both charts.
    act(() => buttonNamed('Pushed')!.click());
    expect(pushedGlyphs()).toHaveLength(0);
    expect(pulsePushes()).toHaveLength(0);
    expect(pulseLines()).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem(OVERLAY_PREFS_KEY)!)).toMatchObject({ pushed: false, live: true });
  });

  it('shows the plane-unavailable state when the generated traffic client returns 501', async () => {
    vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockRejectedValue(new GeneratedApiError(501, 'traffic unavailable', null));
    vi.spyOn(teamApi('team-a'), 'getAppOverlays').mockResolvedValue({ markers: [], spans: [], truncated: false });
    vi.spyOn(api, 'fleetHealth').mockResolvedValue({ rows: [] });
    vi.spyOn(api, 'appMetrics').mockResolvedValue({ available: true, cap: null, rows: [] });
    vi.spyOn(api, 'appSchedules').mockRejectedValue(new Error('unavailable'));
    await act(async () => root.render(
      <Pulse
        teamId="team-a"
        apps={requestOk([{ app_scope_id: 'app-a', name: 'App A', vertical_slug: 'helpdesk', status: 'active' } as AppRow])}
        scopeId="app-a"
        hours={24}
        window={{ from: day.since, to: day.until }}
        requestWindow={day}
        cursor={null}
        nonce={0}
        timeError=""
        onNav={vi.fn()}
        onRange={vi.fn()}
        onPreset={vi.fn()}
        onApp={vi.fn()}
        onRefresh={vi.fn()}
        onMarker={vi.fn()}
      />,
    ));
    expect(container.textContent).toContain('Traffic over time is not available on this plane');
  });

  it('a reverse drag queries its exact bounds once and pins nothing; Escape or a cancel mid-drag query nothing', async () => {
    const { traffic } = await mount();
    const calls = traffic.mock.calls.length;
    const plot = container.querySelector('[data-traffic-plot] rect')!;
    await act(async () => {
      pointer(plot, 'pointerdown', 280);
      pointer(plot, 'pointermove', 240);
      pointer(plot, 'pointerup', 240);
    });
    act(() => plot.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(traffic).toHaveBeenCalledTimes(calls + 1);
    expect(traffic).toHaveBeenLastCalledWith({ scopeId: 'app-a', hours: '24', since: '2026-09-01T12:00:00.000Z', until: '2026-09-01T14:00:00.000Z' });
    expect(buttonNamed('Open logs for this window')).toBeUndefined();
    const zoomed = container.querySelector('[data-traffic-plot] rect')!;
    pointer(zoomed, 'pointerdown', 50);
    pointer(zoomed, 'pointermove', 150);
    act(() => zoomed.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })));
    pointer(zoomed, 'pointerup', 150);
    pointer(zoomed, 'pointerdown', 50);
    pointer(zoomed, 'pointermove', 150);
    pointer(zoomed, 'pointercancel', 150);
    pointer(zoomed, 'pointerup', 250);
    expect(traffic).toHaveBeenCalledTimes(calls + 1);
  });

  it('the keyboard pins a bar and Escape lets go; a release past the plot clamps to its edge', async () => {
    const { traffic } = await mount();
    const bar = container.querySelector('[data-traffic-plot] [role="button"]')!;
    act(() => bar.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })));
    expect(buttonNamed('Open logs for this window')).toBeDefined();
    act(() => bar.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })));
    expect(buttonNamed('Open logs for this window')).toBeUndefined();
    const plot = container.querySelector('[data-traffic-plot] rect')!;
    await act(async () => {
      pointer(plot, 'pointerdown', 360);
      pointer(plot, 'pointermove', 900);
      pointer(plot, 'pointerup', 900);
    });
    expect(traffic).toHaveBeenLastCalledWith({ scopeId: 'app-a', hours: '24', since: '2026-09-01T18:00:00.000Z', until: day.until });
  });

  it('says so when the overlays cannot be read, and names partial or unavailable sources', async () => {
    vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockResolvedValue(series);
    vi.spyOn(api, 'appTenantMetrics').mockResolvedValue([]);
    const overlays = vi.spyOn(teamApi('team-a'), 'getAppOverlays').mockRejectedValue(new Error('down'));
    await act(async () => root.render(<AppTraffic teamId="team-a" scopeId="app-a" surfaces={[]} />));
    expect(container.textContent).toContain('Change overlays are unavailable. Traffic is still shown.');
    expect(container.querySelector('[data-traffic-plot]')).not.toBeNull();
    overlays.mockResolvedValue({ markers: [], spans: [], truncated: false, incompleteSources: ['migrations'], unavailableSources: ['schedules'] });
    await act(async () => root.render(<AppTraffic teamId="team-a" scopeId="app-b" surfaces={[]} />));
    expect(container.textContent).not.toContain('Change overlays are unavailable');
    expect(container.textContent).toContain('Partial change history: migrations. Older records may be omitted.');
    expect(container.textContent).toContain('Unavailable change sources: schedules.');
  });

  it('still draws, all overlays on, when storage throws', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    await mount();
    expect(pushedGlyphs()).toHaveLength(1);
    act(() => buttonNamed('Pushed')!.click());
    expect(pushedGlyphs()).toHaveLength(0);
  });
});
