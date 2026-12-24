import { requestOk } from '@substrat-run/ui/wa';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppTraffic } from '../src/views/AppTraffic';
import { Pulse } from '../src/views/Pulse';
import { ApiError } from '../src/lib/api.generated';
import { api, teamApi, type AppRow, type ReleaseMarker, type TrafficSeries } from '../src/lib/api';
import { liveSpans } from '../src/lib/log-links';
import { resetOverlayPrefs, setOverlayVisible } from '../src/lib/overlay-prefs';
import { bandBoxes, boxAt } from '../src/lib/version-band';
import { goLive } from '../src/lib/live';
import { settle } from './settle';

const HOUR = 3_600_000;
const day = { from: '2026-09-01T00:00:00.000Z', to: '2026-09-02T00:00:00.000Z' };
const iso = (hours: number) => new Date(Date.parse(day.from) + hours * HOUR).toISOString();
const live = (hours: number, n: number): ReleaseMarker => ({ at: iso(hours), kind: 'went-live', version: `1.0.${n}`, versionId: `v${n}` });
const before = { version: '1.0.0', versionId: 'v0' };

/** 56px of a 900px band, as the component asks for it. */
const MIN = 56 / 900;

describe('bandBoxes', () => {
  const cases = [
    { name: 'one version', markers: [] as ReleaseMarker[], versions: 1, boxes: [1] },
    // Six releases inside nine minutes between two long stretches: one box for the burst.
    { name: 'seven versions', markers: [1, 2, 3, 4, 5, 6].map((n) => live(9 + n * 0.025, n)), versions: 7, boxes: [1, 5, 1] },
    { name: 'sixty versions', markers: Array.from({ length: 59 }, (_, i) => live((i + 1) * 0.4, i + 1)), versions: 60, boxes: null },
  ];
  it.each(cases)('keeps every version of $name, in order, in boxes that can be pressed', ({ markers, versions, boxes: expected }) => {
    const spans = liveSpans(markers, day, before);
    const boxes = bandBoxes(spans, day, MIN);
    expect(boxes.flatMap((b) => b.spans.map((s) => s.version))).toEqual(spans.map((s) => s.version));
    expect(spans).toHaveLength(versions);
    if (expected) expect(boxes.map((b) => b.spans.length)).toEqual(expected);
    // Sixty spread over a day stay spread: several boxes, not one that says nothing about when.
    else expect(boxes.length).toBeGreaterThan(5);
    let end = 0;
    for (const b of boxes) {
      expect(b.left).toBeGreaterThanOrEqual(end - 1e-9);
      expect(b.width).toBeGreaterThanOrEqual(MIN - 1e-9);
      end = b.left + b.width;
    }
    expect(end).toBeLessThanOrEqual(1 + 1e-9);
  });

  it('claims nothing before the first go-live when nothing was live', () => {
    const boxes = bandBoxes(liveSpans([live(12, 1)], day), day, MIN);
    expect(boxAt(boxes, iso(6))).toBe(-1);
    expect(boxAt(boxes, iso(12))).toBe(0);
    expect(boxAt(boxes, day.to)).toBe(0);
  });
});

const series: TrafficSeries = {
  window: { since: day.from, until: day.to },
  buckets: Array.from({ length: 24 }, (_, i) => ({ start: iso(i), requests: 100, errors: 0 })),
  markers: [{ at: iso(5.5), kind: 'pushed', version: '1.0.1', versionId: 'v1' }, live(6, 1)],
  liveAtStart: before,
  runsProdHead: true,
  bucketMinutes: 60,
  available: true,
};

let container: HTMLDivElement, root: Root;
beforeEach(() => {
  goLive(teamApi('team-a') as never, { retryAfterMs: 1 });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  localStorage.clear();
  resetOverlayPrefs();
  window.history.replaceState(null, '', '/');
  vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockResolvedValue(series);
  vi.spyOn(teamApi('team-a'), 'getAppOverlays').mockResolvedValue({ markers: [], spans: [], truncated: false });
  vi.spyOn(api, 'appTenantMetrics').mockResolvedValue([]);
  vi.spyOn(teamApi('team-a'), 'connectorCalls').mockResolvedValue({ available: true, buckets: [] });
  vi.spyOn(teamApi('team-a'), 'businessVolumes').mockRejectedValue(new Error('unavailable'));
  vi.spyOn(teamApi('team-a'), 'fleetHealth').mockResolvedValue({ rows: [] });
  vi.spyOn(teamApi('team-a'), 'appMetrics').mockResolvedValue({ available: true, cap: null, rows: [] });
  vi.spyOn(api, 'appSchedules').mockRejectedValue(new Error('unavailable'));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const card = (scopeId = 'app-a') => act(async () => root.render(<AppTraffic teamId="team-a" scopeId={scopeId} surfaces={[]} />));
const overview = async (scopeId = 'app-a') => {
  await act(async () =>
    root.render(
      <Pulse
        teamId="team-a"
        apps={requestOk([{ app_scope_id: 'app-a', name: 'App A', vertical_slug: 'helpdesk', status: 'active' } as AppRow])}
        scopeId={scopeId}
        hours={24}
        window={day}
        requestWindow={{ since: day.from, until: day.to }}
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
    ),
  );
  await settle();
};

const boxes = () => [...container.querySelectorAll<HTMLButtonElement>('[data-version-band] button')];
const panel = () => container.querySelector('[data-period-panel]');
const links = () => [...panel()!.querySelectorAll('a')].map((a) => new URL(a.getAttribute('href')!, 'http://x').searchParams);
const press = (el: Element) => act(() => (el as HTMLElement).click());
const phone = () => vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width'), addEventListener: () => {}, removeEventListener: () => {} }));

describe('the version band', () => {
  it('shows the versions that ran, and the logs of the one chosen', async () => {
    await card();
    expect(boxes().map((b) => b.getAttribute('aria-label'))).toEqual(['Version 1.0.0, Tue 00:00–06:00 UTC', 'Version 1.0.1, Tue 06:00–Wed 00:00 UTC']);
    expect(container.querySelector('[data-push-bars]')!.getAttribute('aria-label')).toBe('1 push in this window, at most 1 in one bar, at Tue 05:00 UTC');
    expect(panel()).toBeNull();

    press(boxes()[0]!);
    expect(boxes()[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(panel()!.textContent).toContain('live before this window');
    expect(panel()!.textContent).toContain('1 push');
    expect(panel()!.textContent).toContain('600 requests in the bars Tue 00:00–Tue 06:00');
    expect(Object.fromEntries(links()[0]!)).toEqual({ app: 'app-a', view: 'logs', from: day.from, to: iso(6), version: '1.0.0' });
    expect(container.querySelectorAll('[data-period-veil]')).toHaveLength(2);

    // Keyboard: the arrows walk the band, Escape closes what it opened.
    const key = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
    boxes()[0]!.focus();
    key(boxes()[0]!, 'ArrowRight');
    expect(document.activeElement).toBe(boxes()[1]);
    key(boxes()[1]!, 'Escape');
    expect(panel()).toBeNull();
  });

  it('draws no band, and names no version, where nothing had gone live', async () => {
    vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockResolvedValue({ ...series, markers: [series.markers[0]!], liveAtStart: undefined });
    await card();
    expect(container.querySelector('[data-push-bars]')).not.toBeNull();
    expect(container.querySelector('[data-version-band]')).toBeNull();
    expect(container.textContent).not.toContain('Version that ran');
  });

  it.each(['desktop', 'phone'])('names no version on a %s for an app that does not run what prod was last moved to, and still tells the go-lives', async (screen) => {
    if (screen === 'phone') phone();
    // A go-live and no push: an older push promoted, with the app pinned elsewhere.
    vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockResolvedValue({ ...series, markers: [live(6, 1)], runsProdHead: false, liveAtStart: undefined });
    await card();
    expect(container.querySelector('[data-version-band]')).toBeNull();
    expect(container.textContent).toContain('No versions named: this app is not known to run prod’s latest · 1 release went to prod');
    const logs = new URL(container.querySelector('[data-logs-link]')!.getAttribute('href')!, 'http://x').searchParams;
    expect(logs.get('version')).toBeNull();
  });

  it('gives a phone one box: the chosen bar and its logs, then the version that ran then', async () => {
    phone();
    await card();
    const box = () => container.querySelector('[data-bar-panel]')!;
    const heading = () => box().querySelector('h3')!.textContent;
    const arrow = (name: 'Earlier' | 'Later') => box().querySelector<HTMLButtonElement>(`[aria-label="${name} bar"]`)!;
    expect(boxes()).toHaveLength(0);
    expect(panel()).toBeNull();
    // It starts on the last bar, and the arrows step bars, not versions.
    expect(heading()).toBe('Tue 23:00–Wed 00:00 UTC');
    expect(arrow('Later').disabled).toBe(true);
    press(arrow('Earlier'));
    expect(heading()).toBe('Tue 22:00–23:00 UTC');

    act(() => void container.querySelectorAll('[data-traffic-plot] [role=button]')[5]!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(heading()).toBe('Tue 05:00–06:00 UTC');
    expect(box().textContent).toContain('100 requests');
    expect(box().textContent).toContain('1 push');
    const targets = [...box().querySelectorAll('a')];
    expect(targets.map((a) => Object.fromEntries(new URL(a.getAttribute('href')!, 'http://x').searchParams))).toEqual([
      { app: 'app-a', view: 'logs', from: iso(5), to: iso(6), version: '1.0.0' },
      { app: 'app-a', view: 'logs', from: day.from, to: iso(6), version: '1.0.0' },
    ]);
    // The bar's logs are in the box alone: the header keeps the whole window.
    const header = new URL(container.querySelector('[data-logs-link]')!.getAttribute('href')!, 'http://x').searchParams;
    expect([header.get('from'), header.get('to')]).toEqual([day.from, day.to]);
    expect(container.textContent).not.toContain('Open logs for this window');
    for (const el of [arrow('Earlier'), arrow('Later'), ...targets]) expect(el.style.minHeight || el.style.height).toBe('44px');
  });

  // A touch browser sends the tap's click from a task of its own, after the pointerup: here
  // each click is sent a timer tick later, or (after a finger that moved) not at all.
  it.each(['its own chart', 'another chart'])('does not open the app for a tap on %s, and does for the next tap on its row', async (where) => {
    phone();
    // jsdom lays nothing out, and a tap on a chart of no width chooses nothing.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 480 } as DOMRect);
    vi.spyOn(teamApi('team-a'), 'connectorCalls').mockResolvedValue({ available: true, buckets: [{ provider: 'example', start: iso(3), calls: 5, errors: 0, durationP95: 10 }] } as never);
    await act(async () =>
      root.render(
        <Pulse teamId="team-a" apps={requestOk([{ app_scope_id: 'app-a', name: 'App A' } as AppRow])} scopeId="app-a" hours={24} window={day} requestWindow={undefined} cursor={null} nonce={0} timeError="" onNav={vi.fn()} onRange={vi.fn()} onPreset={vi.fn()} onApp={vi.fn()} onRefresh={vi.fn()} onMarker={vi.fn()} />,
      ),
    );
    const own = where === 'its own chart';
    const chart = container.querySelector(own ? '[data-app-row] [data-pulse-axis]' : '[data-pulse-axis][aria-label*="onnector"]')!;
    const before = window.location.pathname;
    await act(async () => {
      for (const kind of ['pointerdown', 'pointerup']) {
        const e = new MouseEvent(kind, { bubbles: true, clientX: 125, button: 0 });
        Object.defineProperties(e, { pointerId: { value: 1 } });
        chart.dispatchEvent(e);
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    if (own) press(chart);
    expect(window.location.pathname).toBe(before);
    // The tap did choose the bar under the finger.
    expect(container.querySelector('[data-bar-panel] h3')!.textContent).toBe('Tue 06:00–07:00 UTC');
    press(container.querySelector('[data-app-row]')!);
    expect(window.location.pathname).toMatch(/\/apps\/app-a\/overview$/);
  });

  it('does not carry one app’s unconfirmed versions over to the next, whose read fails', async () => {
    vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockImplementation(async ({ scopeId }) => {
      if (scopeId !== 'app-a') throw new Error('unreachable');
      return { ...series, runsProdHead: false, liveAtStart: undefined };
    });
    const apps = requestOk([{ app_scope_id: 'app-a', name: 'App A' } as AppRow, { app_scope_id: 'app-b', name: 'App B' } as AppRow]);
    const show = async (scopeId: string) => {
      await act(async () =>
        root.render(
          <Pulse teamId="team-a" apps={apps} scopeId={scopeId} hours={24} window={day} requestWindow={undefined} cursor={null} nonce={0} timeError="" onNav={vi.fn()} onRange={vi.fn()} onPreset={vi.fn()} onApp={vi.fn()} onRefresh={vi.fn()} onMarker={vi.fn()} />,
        ),
      );
      await settle();
    };
    await show('app-a');
    expect(container.textContent).toContain('No versions named');
    await show('app-b');
    expect(container.textContent).not.toContain('No versions named');
  });

  it('leaves out what was over before the overview window opened', async () => {
    // A preset window starts at now − hours; the read collects markers from the bucket
    // boundary before that, so both go-lives and the push here are older than the window.
    vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockResolvedValue({ ...series, markers: [live(-0.7, 1), { ...series.markers[0]!, at: iso(-0.6) }, live(-0.5, 2)] });
    await act(async () =>
      root.render(
        <Pulse teamId="team-a" apps={requestOk([{ app_scope_id: 'app-a', name: 'App A' } as AppRow])} scopeId="app-a" hours={24} window={day} requestWindow={undefined} cursor={null} nonce={0} timeError="" onNav={vi.fn()} onRange={vi.fn()} onPreset={vi.fn()} onApp={vi.fn()} onRefresh={vi.fn()} onMarker={vi.fn()} />,
      ),
    );
    await settle();
    expect(boxes().map((b) => b.getAttribute('aria-label'))).toEqual(['Version 1.0.2, Tue 00:00–Wed 00:00 UTC']);
    press(boxes()[0]!);
    expect(panel()!.textContent).toContain('live before this window');
    expect(container.querySelector('[data-pulse-card]')!.textContent).toContain('No release went live');
    expect(container.querySelector('[data-push-bars]')).toBeNull();
  });

  it('is drawn once on the overview, which only marks the chosen period down its rows', async () => {
    await overview();
    expect(container.querySelectorAll('[data-version-band]')).toHaveLength(1);
    expect(container.querySelector('[data-deploy-line]')).toBeNull();
    expect(container.querySelector('[data-period-mark]')).toBeNull();
    press(boxes()[1]!);
    expect(container.querySelectorAll('[data-period-mark]')).toHaveLength(1);
    expect(links()[0]!.get('version')).toBe('1.0.1');
  });

  it.each(['desktop', 'phone'])('keeps the versions and counts no requests on a %s overview where traffic was not measured', async (screen) => {
    if (screen === 'phone') phone();
    // What a plane without the metrics read answers: the grid, every bucket zero.
    vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockResolvedValue({ ...series, available: false, buckets: series.buckets.map((b) => ({ ...b, requests: 0 })) });
    await overview();
    if (screen === 'desktop') press(boxes()[1]!);
    const box = container.querySelector(screen === 'phone' ? '[data-bar-panel]' : '[data-period-panel]')!.textContent!;
    expect(box).toContain('1.0.1');
    expect(box).toContain('Requests were not measured');
    expect(box).not.toMatch(/\d requests/);
  });
});

// What a chart may say when its read is not there, or does not say which versions ran: no
// count, version or release it was not told of, and the same on a desktop as on a phone.
describe('what a chart claims', () => {
  const unnamed = { ...series, liveAtStart: undefined };
  const states = [
    { state: 'is still loading', read: () => new Promise<TrafficSeries>(() => {}), traffic: false, answered: false, told: null },
    { state: 'failed to read', read: () => Promise.reject(new Error('unreachable')), traffic: false, answered: false, told: null },
    { state: 'was refused as unmeasured', read: () => Promise.reject(new ApiError(501, 'not available', null)), traffic: false, answered: true, told: null },
    // An installed app, or a registry that could not be read: nothing about releases is known.
    { state: 'has no release history', read: async () => ({ ...unnamed, markers: [], runsProdHead: undefined }), traffic: true, answered: true, told: null },
    { state: 'is not known to run prod’s latest', read: async () => ({ ...unnamed, markers: [live(6, 1)], runsProdHead: false }), traffic: true, answered: true, told: '1 release went to prod' },
    { state: 'has versions switched off', read: async () => series, off: true, traffic: true, answered: true, told: null },
  ];
  const cases = states.flatMap((st) => ['app page', 'overview'].flatMap((view) => ['desktop', 'phone'].map((screen) => ({ ...st, view, screen }))));

  it.each(cases)('on the $view of a $screen, where the read $state', async ({ view, screen, read, off, traffic, answered, told }) => {
    if (screen === 'phone') phone();
    if (off) setOverlayVisible('live', false);
    vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockImplementation(read);
    vi.spyOn(teamApi('team-a'), 'getAppOverlays').mockRejectedValue(new Error('unreachable'));
    await (view === 'overview' ? overview() : card());
    const text = container.textContent!;
    const named = [...container.querySelectorAll('a')].filter((a) => a.getAttribute('href')!.includes('version='));
    expect(named).toEqual([]);
    expect(text).not.toMatch(/1\.0\.\d|releases? went live|No version is recorded/);
    expect(text.match(/\d releases? went to prod/)?.[0] ?? null).toBe(told);
    expect(text.includes('not known to run prod’s latest')).toBe(told !== null);
    if (!traffic) expect(text).not.toMatch(/\d requests|Drag to zoom|Tap a bar|Traffic is still shown/);
    if (!answered) expect(container.querySelector('[title="Not measured for this window"]')).toBeNull();
  });

  const switches = ['app page', 'overview'].flatMap((view) => ['desktop', 'phone'].map((screen) => ({ view, screen })));
  it.each(switches)('keeps nothing of the last app on the $view of a $screen while the next one is read', async ({ view, screen }) => {
    if (screen === 'phone') phone();
    vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockImplementation(({ scopeId }) => (scopeId === 'app-a' ? Promise.resolve(series) : new Promise<TrafficSeries>(() => {})));
    const show = view === 'overview' ? overview : card;
    await show();
    if (screen === 'desktop') press(boxes()[1]!);
    expect(container.textContent).toContain('1.0.1');
    await show('app-b');
    expect(container.textContent).not.toMatch(/1\.0\.\d|releases? went|\d requests/);
    expect([...container.querySelectorAll('a')].filter((a) => a.getAttribute('href')!.includes('version='))).toEqual([]);
  });
});
