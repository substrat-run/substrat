import { requestOk } from '@substrat-run/ui/wa';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppTraffic } from '../src/views/AppTraffic';
import { Observability } from '../src/views/Observability';
import { DashShell } from '../src/components/DashShell';
import { Pulse } from '../src/views/Pulse';
import { api, signOut, teamApi, type AppRow, type TrafficSeries } from '../src/lib/api';
import { ApiError as GeneratedApiError } from '../src/lib/api.generated';
import { LAST_APP_KEY, forgetApp, rememberApp, rememberedApp } from '../src/lib/last-app';
import { liveSpans, versionDuring } from '../src/lib/log-links';
import { buttons } from './wa';

const at = (h: number) => new Date(Date.parse('2026-09-01T00:00:00.000Z') + h * 3_600_000).toISOString();
const goLive = (h: number, version: string) => ({ at: at(h), kind: 'went-live' as const, version, versionId: `id-${version}` });

let container: HTMLDivElement, root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe('which version a period names', () => {
  const spans = liveSpans([goLive(6, '1.1.0'), goLive(12, '1.2.0'), { ...goLive(3, '9.9.9'), kind: 'pushed' }], { from: at(0), to: at(24) });

  it.each([
    ['wholly inside one release', 7, 9, '1.1.0'],
    ['on the newest release up to now', 12, 24, '1.2.0'],
    ['across two releases', 11, 13, null],
    // Which version ran before the first go-live in the window is not known.
    ['before the first go-live', 1, 2, null],
  ])('%s', (_, from, to, version) => {
    expect(versionDuring(spans, { from: at(from), to: at(to) })).toBe(version);
  });
});

it.each([
  [true, '1.1.0'],
  // Pinned or held elsewhere, the app did not run what prod's history says.
  [false, undefined],
])('the traffic card links to the logs of what it shows, where the app runs prod’s latest: %s, a pinned bar names %s', async (runsProdHead, named) => {
  const series: TrafficSeries = {
    window: { since: at(0), until: at(24) },
    buckets: Array.from({ length: 24 }, (_, i) => ({ start: at(i), requests: 10, errors: 0, green: 10, yellow: 0 })),
    markers: [goLive(6, '1.1.0')],
    runsProdHead,
    bucketMinutes: 60,
    available: true,
  };
  vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockResolvedValue(series);
  vi.spyOn(teamApi('team-a'), 'getAppOverlays').mockResolvedValue({ markers: [], spans: [], truncated: false });
  vi.spyOn(api, 'appTenantMetrics').mockResolvedValue([]);
  await act(async () => root.render(<AppTraffic teamId="team-a" scopeId="app-a" surfaces={[]} />));

  const query = () => new URL(container.querySelector('[data-logs-link]')!.getAttribute('href')!, 'http://x').searchParams;
  expect(Object.fromEntries(query())).toEqual({ app: 'app-a', view: 'logs', from: at(0), to: at(24) });
  // Enter on the eighth bar pins 07:00–08:00, all of it on 1.1.0.
  act(() => {
    container.querySelectorAll('[data-traffic-plot] [role="button"]')[7]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(Object.fromEntries(query())).toEqual({ app: 'app-a', view: 'logs', from: at(7), to: at(8), ...(named ? { version: named } : {}) });
});

it.each([
  [true, { from: at(6), to: at(24), version: '1.1.0' }],
  // Not known to run prod's latest: the five minutes either side of the go-live, and no version.
  [false, { from: at(6 - 1 / 12), to: at(6 + 1 / 12) }],
])('a release pill on the overview, where the app runs prod’s latest: %s', async (runsProdHead, opened) => {
  vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockResolvedValue({ buckets: [], markers: [goLive(6, '1.1.0')], runsProdHead, bucketMinutes: 60, available: true });
  vi.spyOn(teamApi('team-a'), 'getAppOverlays').mockResolvedValue({ markers: [], spans: [], truncated: false });
  vi.spyOn(api, 'connectorCalls').mockResolvedValue({ available: true, buckets: [] });
  vi.spyOn(api, 'businessVolumes').mockRejectedValue(new Error('unavailable'));
  vi.spyOn(api, 'fleetHealth').mockResolvedValue({ rows: [] });
  vi.spyOn(api, 'appMetrics').mockResolvedValue({ available: true, cap: null, rows: [] });
  vi.spyOn(api, 'appSchedules').mockRejectedValue(new Error('unavailable'));
  const onNav = vi.fn();
  await act(async () =>
    root.render(
      <Pulse teamId="team-a" apps={requestOk([{ app_scope_id: 'app-a', name: 'App A' } as AppRow])} scopeId="app-a" hours={24} window={{ from: at(0), to: at(24) }} requestWindow={undefined} cursor={null} nonce={0} timeError="" onNav={onNav} onRange={vi.fn()} onPreset={vi.fn()} onApp={vi.fn()} onRefresh={vi.fn()} onMarker={vi.fn()} />,
    ),
  );
  act(() => container.querySelector<HTMLButtonElement>('button[title^="1.1.0 went live"]')!.click());
  expect(onNav.mock.lastCall![0]).toEqual({ app: 'app-a', view: 'logs', ...opened });
});

const windowQuery = `from=${at(6)}&to=${at(8)}`;
const logsPage = (scopeId: string, extra: { apps?: AppRow[]; onNav?: (q: unknown) => void } = {}) => (
  <Observability
    teamId="team-a"
    teamName="Acme"
    appsComplete
    apps={requestOk(extra.apps ?? [{ app_scope_id: 'app-a', name: 'App A' } as AppRow])}
    query={`app=${scopeId}&view=logs&version=1.1.0&${windowQuery}`}
    scopeId={scopeId}
    view="logs"
    focusEventType={null}
    cursor={{ from: at(6), to: at(8) }}
    onNav={extra.onNav ?? vi.fn()}
  />
);

it('shows the version the window was chosen for, and drops it when the window is', async () => {
  vi.spyOn(api, 'appTenantLogsRead').mockResolvedValue({ events: [], incomplete: false });
  const onNav = vi.fn();
  await act(async () => root.render(logsPage('app-a', { onNav })));
  expect(container.querySelector('[data-chip="version"]')!.textContent).toContain('1.1.0');
  act(() => buttons(container).find((b) => b.getAttribute('title') === 'Remove time filter')!.click());
  expect(onNav.mock.lastCall![0]).not.toHaveProperty('version');
  expect(onNav.mock.lastCall![0]).not.toHaveProperty('from');
});

it.each([
  [404, 'This app isn’t in Acme.', 'gone', null],
  [403, 'You don’t have access to this app’s logs.', 'gone', null],
  // A second scope of an app is not in the list and reads fine: it is now the one looked at last.
  [200, null, 'app-a', 'gone'],
])('an app the team does not list, answered %i', async (status, words, before, after) => {
  const read = vi.spyOn(api, 'appTenantLogsRead').mockImplementation(async () => {
    if (status !== 200) throw new GeneratedApiError(status, 'no', 'about:blank');
    return { events: [], incomplete: false };
  });
  const onNav = vi.fn();
  rememberApp('team-a', before);
  await act(async () => root.render(logsPage('gone', { onNav })));
  const alert = container.querySelector('[role="alert"]');
  if (words) {
    expect(alert!.textContent).toContain(words);
    // The page under it is not drawn, and another app is one press away.
    expect(container.querySelector('[data-chip="version"]')).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    // The other app gets the same period, and not the version, which was this app's.
    act(() => buttons(container).find((b) => b.textContent === 'App A')!.click());
    expect(onNav.mock.lastCall![0]).toMatchObject({ app: 'app-a', view: 'logs', from: at(6), to: at(8) });
    expect(onNav.mock.lastCall![0].version).toBeUndefined();
  } else {
    expect(alert).toBeNull();
    expect(container.querySelector('[data-chip="version"]')).not.toBeNull();
  }
  // An app that cannot be read is not the one Logs opens next.
  expect(rememberedApp('team-a')).toBe(after);
});

it('the menu’s Logs link names the app, so opening it in a new tab goes to the same one', () => {
  const nothing = () => {};
  act(() =>
    root.render(
      <DashShell active="observability" onNav={nothing} obsSection="pulse" onObsNav={nothing} logsApp="app-a" org="Acme" teams={[]} currentTeamId="team-a" onSwitchTeam={nothing} onNewTeam={nothing} userEmail="you@example.test" userName="You" crumbs={[]} unread={false} onToggleTheme={nothing} onOpenPalette={nothing} onOpenNotifications={nothing} onSignOut={nothing}>
        {null}
      </DashShell>,
    ),
  );
  const hrefs = [...container.querySelectorAll('a[href*="view=logs"]')].map((a) => new URL(a.getAttribute('href')!, 'http://x').searchParams.get('app'));
  expect(hrefs).toEqual(['app-a']);
});

it('remembers one app per team, ids only, and forgets all of it on sign-out', () => {
  rememberApp('team-a', 'app-a');
  rememberApp('team-b', 'app-b');
  forgetApp('team-b', 'another');
  expect(localStorage.getItem(LAST_APP_KEY)).toBe('{"team-a":"app-a","team-b":"app-b"}');
  signOut();
  expect(localStorage.getItem(LAST_APP_KEY)).toBeNull();
});
