import { requestOk } from '@substrat-run/ui/wa';
import { act, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrafficChart } from '../src/components/TrafficChart';
import { LogList } from '../src/components/LogList';
import { LogQueryBar } from '../src/components/LogQueryBar';
import { Observability } from '../src/views/Observability';
import { api, teamApi, type ObservabilityLogEvent, type AppRow, type AppHealthRow } from '../src/lib/api';
import { obsPath } from '../src/lib/router';
import { readObsQuery } from '../src/lib/observability-query';
import { buttons, type as typeInto } from './wa';
import { goLive } from '../src/lib/live';
import { settle } from './settle';

const windowRange = { since: '2026-09-01T10:00:00.000Z', until: '2026-09-01T11:00:00.000Z' };
const buckets = [0, 15, 30, 45].map((minute) => ({
  start: `2026-09-01T10:${String(minute).padStart(2, '0')}:00.000Z`,
  requests: 12,
  errors: 1,
  green: 10,
  yellow: 1,
}));
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  goLive(teamApi('team-a') as never, { retryAfterMs: 1 });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  localStorage.clear();
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = () => false;
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 400,
    height: 100,
    right: 400,
    bottom: 100,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});
const click = (element: Element) =>
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
const button = (text: string) => buttons(container).find((b) => b.textContent === text)!;
function pointer(target: Element, kind: string, x: number, pointerType = 'mouse') {
  act(() => {
    const e = new MouseEvent(kind, { bubbles: true, clientX: x, button: 0 });
    Object.defineProperties(e, { pointerId: { value: 1 }, pointerType: { value: pointerType } });
    target.dispatchEvent(e);
  });
}
function key(target: Element, key: string) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key }));
  });
}

it('a Lines row opens its fields as JSON, and an underlined value adds that filter', async () => {
  const onFilter = vi.fn();
  const event: ObservabilityLogEvent = {
    timestamp: Date.parse(windowRange.since),
    level: 'error',
    message: 'failure',
    service: 'service',
    outcome: 'exception',
    trigger: 'POST /api/orders',
    invocation: 'fetch',
    entrypoint: null,
    requestId: 'provider-request-1',
    invocationId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    cpuTimeMs: 2,
    wallTimeMs: 12,
    raw: { privateExample: 'raw' },
  };
  await act(async () => root.render(<LogList events={[event]} onFilter={onFilter} />));
  const row = container.querySelector<HTMLElement>('[role="row"][aria-expanded]')!;
  // The dense row: UTC clock to the millisecond, the level tag, the trigger as the operation.
  expect(row.textContent).toContain('10:00:00.000');
  expect(row.textContent).toContain('ERR');
  expect(row.textContent).toContain('POST /api/orders');
  expect(container.querySelector('[aria-label="Log details"]')).toBeNull();
  click(row);
  const details = container.querySelector('[aria-label="Log details"]')!;
  expect(row.getAttribute('aria-expanded')).toBe('true');
  // Only the fields the line carried: `entrypoint` was null, so it is not listed as one.
  expect(details.textContent).toContain('"wallTimeMs":12');
  expect(details.textContent).not.toContain('entrypoint');
  // Filterable values are links; the rest are plain text.
  const values = [...details.querySelectorAll('button[title^="Filter by"]')].map((b) => b.getAttribute('title'));
  expect(values).toEqual(['Filter by level', 'Filter by message', 'Filter by invocationId']);
  click(details.querySelector('button[title="Filter by level"]')!);
  expect(onFilter).toHaveBeenLastCalledWith({ level: 'error' });
  click(details.querySelector('button[title="Filter by message"]')!);
  expect(onFilter).toHaveBeenLastCalledWith({ search: 'failure' });
  // The row's invocation link filters without toggling the row it sits in.
  click(row.querySelector('button')!);
  expect(onFilter).toHaveBeenLastCalledWith({ invocationId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' });
  expect(row.getAttribute('aria-expanded')).toBe('true');
  key(details, 'Escape');
  expect(container.querySelector('[aria-label="Log details"]')).toBeNull();
});

it('an open stamped line links each record it touched to that record’s history', async () => {
  const event: ObservabilityLogEvent = {
    timestamp: Date.parse(windowRange.since),
    level: 'info',
    message: 'POST /api/orders',
    service: 'service',
    outcome: 'ok',
    trigger: 'POST /api/orders',
    invocation: 'fetch',
    entrypoint: null,
    requestId: 'provider-request-1',
    invocationId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    cpuTimeMs: 2,
    wallTimeMs: 12,
    raw: { source: { substrat: 'invocation', entities: ['order:01ARZ3NDEKTSV4RRFFQ69G5FAW', 'customer:c1'] } },
  };
  await act(async () => root.render(<LogList events={[event]} />));
  click(container.querySelector('[role="row"][aria-expanded]')!);
  const links = buttons(container.querySelector('[aria-label="Log details"]')!).filter((b) => b.textContent!.endsWith('history →'));
  expect(links.map((b) => b.textContent)).toEqual(['order:01ARZ3…5FAW history →', 'customer:c1 history →']);
  click(links[0]!);
  expect(new URLSearchParams(window.location.search).get('rec')).toBe('order:01ARZ3NDEKTSV4RRFFQ69G5FAW');
  window.history.replaceState(null, '', window.location.pathname);
});

it('Lines is a table of rows of cells, and an open line is a row of its own whose block parses as JSON', async () => {
  const event: ObservabilityLogEvent = {
    timestamp: Date.parse(windowRange.since),
    level: 'warn',
    message: 'said "slow"',
    service: 'service',
    outcome: 'ok',
    trigger: 'GET /api/orders',
    invocation: 'fetch',
    entrypoint: null,
    requestId: 'provider-request-2',
    invocationId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    cpuTimeMs: 3,
    wallTimeMs: 40,
  };
  for (const compact of [false, true]) {
    await act(async () => root.render(<LogList events={[event, { ...event, level: 'info' }]} onFilter={vi.fn()} compact={compact} />));
    const table = container.querySelector('[role="table"]')!;
    click(table.querySelector('[role="row"][aria-expanded]')!);
    const rows = [...table.querySelectorAll('[role="row"]')];
    // Header, the open line, its details, the closed line.
    expect(rows).toHaveLength(4);
    const [header, ...body] = rows;
    const width = compact ? 4 : 6;
    expect([...header!.children].map((c) => c.getAttribute('role'))).toEqual(Array(width).fill('columnheader'));
    for (const row of body) expect([...row.children].every((c) => c.getAttribute('role') === 'cell')).toBe(true);
    expect(body[0]!.children).toHaveLength(width);
    const details = body[1]!;
    expect(details.getAttribute('aria-label')).toBe('Log details');
    expect(details.children).toHaveLength(1);
    expect(details.children[0]!.getAttribute('aria-colspan')).toBe(String(width));
    // The block reads as JSON, and is JSON: commas between fields, none after the last.
    const parsed = JSON.parse(details.querySelector('[data-log-json]')!.textContent!);
    expect(parsed).toEqual({
      timestamp: windowRange.since,
      level: 'warn',
      message: 'said "slow"',
      service: 'service',
      outcome: 'ok',
      trigger: 'GET /api/orders',
      invocation: 'fetch',
      requestId: 'provider-request-2',
      invocationId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      cpuTimeMs: 3,
      wallTimeMs: 40,
    });
    // The underlined values survive the commas, and no comma is inside a link.
    expect([...details.querySelectorAll('button[title^="Filter by"]')].map((b) => b.textContent)).toEqual(['"warn"', '"said \\"slow\\""', '"01ARZ3NDEKTSV4RRFFQ69G5FAV"']);
  }
});

it('the custom-window chip dates a window that crosses a UTC day', async () => {
  const cursor = { from: '2026-09-01T10:00:00.000Z', to: '2026-09-02T10:00:00.000Z' };
  await act(async () => root.render(<LogQueryBar query={{ view: 'logs', ...cursor }} mode="logs" cursor={cursor} onQuery={vi.fn()} />));
  expect(container.querySelector('[data-chip="time"]')!.textContent).toContain('2026-09-01 10:00 – 2026-09-02 10:00 UTC');
});

/** The page as the app mounts it: URL in, navigation out, re-rendered on popstate. */
function UrlPage({ apps = [{ app_scope_id: 'app-a', name: 'App A' } as AppRow] }: { apps?: AppRow[] }) {
  const [search, setSearch] = useState(window.location.search);
  useEffect(() => {
    const read = () => setSearch(window.location.search);
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, []);
  const q = readObsQuery(search);
  return (
    <Observability teamId="team-a"
      apps={requestOk(apps)}
      query={search}
      scopeId={q.app ?? null}
      view={q.view ?? null}
      focusEventType={q.type ?? null}
      cursor={q.from && q.to ? { from: q.from, to: q.to } : null}
      onNav={(next) => {
        window.history.pushState(null, '', obsPath(next));
        window.dispatchEvent(new PopStateEvent('popstate'));
      }}
    />
  );
}

it('Logs reads the URL window and filters; refresh and URL replay preserve them, and it reads no traffic', async () => {
  const traffic = vi.spyOn(teamApi('team-a'), 'getAppTraffic');
  const logs = vi.spyOn(api, 'appTenantLogsRead').mockResolvedValue({ events: [], incomplete: false });
  const next = { since: '2026-09-01T10:15:00.000Z', until: '2026-09-01T10:45:00.000Z' };
  const initial = obsPath({ app: 'app-a', view: 'logs', from: windowRange.since, to: windowRange.until, level: 'error', search: 'failure' });
  window.history.replaceState(null, '', initial);
  await act(async () => root.render(<UrlPage />));
  expect(logs).toHaveBeenLastCalledWith('team-a', 'app-a', expect.objectContaining({ ...windowRange, level: 'error', search: 'failure' }));
  // A narrower window — what a bar click on the app page links here with.
  await act(async () => {
    window.history.pushState(null, '', obsPath({ app: 'app-a', view: 'logs', from: next.since, to: next.until, level: 'error', search: 'failure' }));
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  expect(logs).toHaveBeenLastCalledWith('team-a', 'app-a', expect.objectContaining({ ...next, level: 'error', search: 'failure' }));
  const calls = logs.mock.calls.length;
  await act(async () => click(button('Refresh')));
  expect(logs.mock.calls.length).toBe(calls + 1);
  expect(logs).toHaveBeenLastCalledWith('team-a', 'app-a', expect.objectContaining({ ...next, level: 'error', search: 'failure' }));
  await act(async () => {
    window.history.replaceState(null, '', initial);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  expect(logs).toHaveBeenLastCalledWith('team-a', 'app-a', expect.objectContaining({ ...windowRange, level: 'error', search: 'failure' }));
  // The filters are chips, read back from the URL.
  expect(container.querySelector('[data-chip="search"]')!.textContent).toContain('failure');
  expect(container.querySelector('[data-chip="level"]')!.textContent).toContain('error');
  // The traffic chart went with the shared header: Logs asks for lines, not traffic.
  expect(traffic).not.toHaveBeenCalled();
});

it('Logs filter chips round-trip the URL: Enter adds one, × removes it, Clear removes them all', async () => {
  const logs = vi.spyOn(api, 'appTenantLogsRead').mockResolvedValue({ events: [], incomplete: false });
  vi.spyOn(teamApi('team-a'), 'appMetrics').mockResolvedValue({ available: true, cap: null, rows: [] });
  window.history.replaceState(null, '', obsPath({ app: 'app-a', view: 'logs', hours: '1' }));
  await act(async () => root.render(<UrlPage />));
  const input = () => container.querySelector('wa-input[label="Search logs"]')!;
  const type = async (text: string) => {
    await act(async () => typeInto(input(), text));
    await act(async () => key(input(), 'Enter'));
  };
  await type('timeout');
  expect(readObsQuery(window.location.search)).toEqual({ app: 'app-a', view: 'logs', hours: '1', search: 'timeout' });
  expect(logs).toHaveBeenLastCalledWith('team-a', 'app-a', expect.objectContaining({ search: 'timeout' }));
  await type('level:warn');
  expect(readObsQuery(window.location.search)).toMatchObject({ search: 'timeout', level: 'warn' });
  expect(container.querySelectorAll('[data-chip]')).toHaveLength(2);
  await act(async () => click(container.querySelector('[aria-label="Remove search filter"]')!));
  expect(readObsQuery(window.location.search)).toEqual({ app: 'app-a', view: 'logs', hours: '1', level: 'warn' });
  expect(logs).toHaveBeenLastCalledWith('team-a', 'app-a', expect.objectContaining({ level: 'warn', search: undefined }));
  // A malformed filter is refused with its reason, and the URL does not move.
  await type('invocation:nope');
  expect(container.querySelector('[role="alert"]')!.textContent).toContain('ULID');
  expect(readObsQuery(window.location.search)).toEqual({ app: 'app-a', view: 'logs', hours: '1', level: 'warn' });
  await act(async () => click(button('Clear')));
  expect(readObsQuery(window.location.search)).toEqual({ app: 'app-a', view: 'logs', hours: '1' });
  expect(container.querySelector('[data-chip]')).toBeNull();
});

it('preserves URL event grouping and type through refresh without remounting controls', async () => {
  vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockResolvedValue({ buckets, markers: [], available: true, bucketMinutes: 15 });
  vi.spyOn(teamApi('team-a'), 'getAppOverlays').mockResolvedValue({ markers: [], spans: [], truncated: false });
  const facets = vi
    .spyOn(api, 'appFacets')
    .mockResolvedValue({ buckets: [], total: 0, erased: 0, truncated: false } as Awaited<
      ReturnType<typeof api.appFacets>
    >);
  const query = new URLSearchParams({
    app: 'app-a',
    view: 'events',
    from: windowRange.since,
    to: windowRange.until,
    groupBy: 'operation',
    type: 'receipt.sent',
  }).toString();
  await act(async () =>
    root.render(
      <Observability teamId="team-a"
        apps={requestOk([{ app_scope_id: 'app-a', name: 'App A' } as AppRow])}
        query={query}
        scopeId="app-a"
        view="events"
        focusEventType="receipt.sent"
        cursor={{ from: windowRange.since, to: windowRange.until }}
        onNav={vi.fn()}
      />,
    ),
  );
  expect(facets).toHaveBeenCalledTimes(1);
  await act(async () => click(button('Refresh')));
  expect(facets).toHaveBeenCalledTimes(2);
  expect(facets).toHaveBeenLastCalledWith(
    'team-a',
    'app-a',
    expect.objectContaining({ groupBy: 'operation', type: 'receipt.sent', ...windowRange }),
  );
  expect((container.querySelector('wa-radio-group[label="Group by"]') as HTMLElement & { value: string }).value).toBe('operation');
  expect(container.querySelector('[aria-label="Clear event type"]')!.parentElement!.textContent).toContain(
    'receipt.sent',
  );
});

it('a drag across a Pulse sparkline narrows the whole card to that interval, without choosing an app', async () => {
  const traffic = vi
    .spyOn(teamApi('team-a'), 'teamTraffic')
    .mockResolvedValue({ series: [{ scopeId: 'app-a', buckets }], available: true, bucketMinutes: 15 });
  vi.spyOn(teamApi('team-a'), 'fleetHealth').mockResolvedValue({ rows: [] });
  vi.spyOn(teamApi('team-a'), 'appMetrics').mockResolvedValue({ available: true, cap: null, rows: [] });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 400, height: 32, right: 400, bottom: 32, x: 0, y: 0, toJSON: () => ({}) });
  const onNav = vi.fn();
  await act(async () =>
    root.render(
      <Observability teamId="team-a"
        apps={requestOk([{ app_scope_id: 'app-a', name: 'App A' } as AppRow])}
        query={new URLSearchParams({ from: windowRange.since, to: windowRange.until }).toString()}
        scopeId={null}
        view="traffic"
        focusEventType={null}
        cursor={{ from: windowRange.since, to: windowRange.until }}
        onNav={onNav}
      />,
    ),
  );
  await settle();
  const target = container.querySelector('[data-pulse-axis]')!;
  pointer(target, 'pointerdown', 100);
  pointer(target, 'pointermove', 300);
  expect(container.querySelector('[data-pulse-brush]')).not.toBeNull();
  pointer(target, 'pointerup', 300);
  click(target);
  expect(traffic).toHaveBeenCalledWith({ hours: '24', ...windowRange });
  expect(onNav).toHaveBeenCalledExactlyOnceWith({ from: '2026-09-01T10:15:00.000Z', to: '2026-09-01T10:45:00.000Z' });
  expect(container.querySelector('[data-pulse-brush]')).toBeNull();
});

it('Pulse draws one row per app — its numbers, its verdict in words — and a row narrows the page to it', async () => {
  // Inside the page's trailing 24h, where the sparkline column is.
  const recent = [3, 2, 1].map((h) => ({ start: new Date(Date.now() - h * 3_600_000).toISOString(), requests: 12, errors: 1 }));
  vi.spyOn(teamApi('team-a'), 'teamTraffic').mockResolvedValue({ series: [{ scopeId: 'app-a', buckets: recent }, { scopeId: 'app-b', buckets: recent }], available: true, bucketMinutes: 60 });
  const connectorCalls = vi.spyOn(teamApi('team-a'), 'connectorCalls').mockResolvedValue({ available: true, buckets: [{
    provider: 'mail', start: new Date(Math.floor((Date.now() - 3_600_000) / 3_600_000) * 3_600_000).toISOString(),
    bucketMinutes: 60, calls: 5, errors: 1, ok: 4, class4xx: 0, class5xx: 1,
    timeouts: 0, failed: 0, durationP50: 40, durationP95: 90,
  }] });
  vi.spyOn(teamApi('team-a'), 'fleetHealth').mockResolvedValue({
    rows: [
      { scopeId: 'app-a', state: 'ok', reason: 'Swept, nothing failing.' } as AppHealthRow,
      { scopeId: 'app-b', state: 'failing', reason: '2 failures recorded.' } as AppHealthRow,
    ],
  });
  const metrics = vi.spyOn(teamApi('team-a'), 'appMetrics').mockResolvedValue({
    available: true,
    cap: null,
    rows: [
      { scopeId: 'app-a', requests: 3344, errors: 3, p95: 140 },
      { scopeId: 'app-b', requests: 412, errors: 8, p95: 1240 },
    ],
  });
  const onNav = vi.fn();
  const apps = [
    { app_scope_id: 'app-a', name: 'App A', vertical_slug: 'helpdesk', status: 'active' },
    { app_scope_id: 'app-b', name: 'App B', vertical_slug: 'crm', status: 'active' },
  ] as AppRow[];
  await act(async () =>
    root.render(<Observability teamId="team-a" apps={requestOk(apps)} query="view=traffic" scopeId={null} view="traffic" focusEventType={null} cursor={null} onNav={onNav} />),
  );
  await settle();
  expect(metrics).toHaveBeenCalledWith({ hours: '24' });
  expect(connectorCalls).toHaveBeenCalledWith({ hours: '24' });
  const rows = [...container.querySelectorAll<HTMLElement>('[data-pulse-card] [data-app-row]')];
  // Name order stays consistent regardless of health or traffic.
  expect(rows.map((r) => [...r.querySelectorAll('[role="cell"]')].map((c) => c.textContent))).toEqual([
    ['App AhelpdeskLogs', '3.3k', '<0.1%', '140 ms', '', 'OK'],
    ['App BcrmLogs', '412', '1.9%', '1.2 s', '', 'Failing'],
  ]);
  // Each row carries its own sparkline, drawn from its own series.
  expect(rows[0]!.querySelector('svg path')).not.toBeNull();
  const connectorRow = [...container.querySelectorAll('[data-pulse-card] div[role="row"]')]
    .find((r) => r.querySelector('[role="cell"]')?.textContent === 'mail');
  expect(connectorRow?.textContent).toContain('5');
  expect(connectorRow?.querySelector('path[stroke-dasharray]')).not.toBeNull();
  expect(connectorRow?.querySelector('[data-pulse-axis]')?.getAttribute('aria-label'))
    .toContain('90 ms');
  // Each row's own way to its lines: the app and the card's exact period, in the address.
  const logs = new URL(rows[1]!.querySelector('a[aria-label="Logs for App B"]')!.getAttribute('href')!, 'http://x');
  expect(logs.pathname).toBe('/observability');
  expect([logs.searchParams.get('app'), logs.searchParams.get('view')]).toEqual(['app-b', 'logs']);
  expect(Date.parse(logs.searchParams.get('to')!) - Date.parse(logs.searchParams.get('from')!)).toBe(24 * 3_600_000);
  click(rows[0]!);
  expect(onNav).toHaveBeenLastCalledWith(expect.objectContaining({ app: 'app-a' }));
});

it('Pulse draws the business outcomes by default — today, yesterday, the change, a series — and every move behind a toggle (#1750)', async () => {
  const hour = Math.floor((Date.now() - 3_600_000) / 3_600_000) * 3_600_000;
  vi.spyOn(teamApi('team-a'), 'teamTraffic').mockResolvedValue({ series: [], available: true, bucketMinutes: 60 });
  vi.spyOn(teamApi('team-a'), 'connectorCalls').mockResolvedValue({ available: true, buckets: [] });
  vi.spyOn(teamApi('team-a'), 'fleetHealth').mockResolvedValue({ rows: [] });
  vi.spyOn(teamApi('team-a'), 'appMetrics').mockResolvedValue({ available: true, cap: null, rows: [] });
  const business = vi.spyOn(teamApi('team-a'), 'businessVolumes').mockResolvedValue({
    window: { since: new Date(Date.now() - 86_400_000).toISOString(), until: new Date().toISOString() },
    bucketMinutes: 60,
    rows: [
      { scopeId: 'app-a', entityType: 'order', state: 'closed', terminal: true, fromInitial: false, operations: ['shop/close'], today: 6, yesterday: 4, buckets: [{ start: new Date(hour).toISOString(), count: 6 }] },
      { scopeId: 'app-a', entityType: 'order', state: 'shipped', terminal: false, fromInitial: true, operations: ['shop/ship'], today: 2, yesterday: 0, buckets: [{ start: new Date(hour).toISOString(), count: 2 }] },
      // Neither opens nor ends an order: counted, but not an outcome.
      { scopeId: 'app-a', entityType: 'order', state: 'on_hold', terminal: false, fromInitial: false, operations: ['shop/hold'], today: 1, yesterday: 1, buckets: [{ start: new Date(hour).toISOString(), count: 1 }] },
    ],
    apps: [{ scopeId: 'app-a', unavailable: null }, { scopeId: 'app-b', unavailable: 'not-yet-available' }],
  });
  const apps = [
    { app_scope_id: 'app-a', name: 'App A', vertical_slug: 'shop', status: 'active' },
    { app_scope_id: 'app-b', name: 'App B', vertical_slug: 'crm', status: 'active' },
  ] as AppRow[];
  await act(async () =>
    root.render(<Observability teamId="team-a" apps={requestOk(apps)} query="view=traffic" scopeId={null} view="traffic" focusEventType={null} cursor={null} onNav={vi.fn()} />),
  );
  await settle();
  expect(business).toHaveBeenCalledWith({ hours: '24' });
  const businessRows = () => [...container.querySelectorAll('[data-pulse-card] div[role="row"]')]
    .filter((r) => r.querySelector('[role="cell"]')?.textContent?.startsWith('order'));
  const cells = () => businessRows().map((r) => [...r.querySelectorAll('[role="cell"]')].slice(0, 4).map((c) => c.textContent));
  // By default, only what opens or ends an order, named by the model's own ids.
  expect(cells()).toEqual([
    ['order closedApp A', '6', '4', '+50%'],
    ['order shippedApp A', '2', '0', 'new'],
  ]);
  const rows = businessRows();
  expect(rows[0]!.querySelector('svg path')).not.toBeNull();
  expect(rows[0]!.querySelector('a')?.getAttribute('href')).toContain('entity=order');
  // An app whose code predates the read is named, not silently missing.
  expect(container.textContent).toContain('Business volumes need a re-push of App B.');
  // The twin: the toggle shows every countable move, the edge written as one.
  const toggle = buttons(container).find((b) => b.textContent === 'Show all moves (1 more)')!;
  click(toggle);
  expect(cells()).toEqual([
    ['order closedApp A', '6', '4', '+50%'],
    ['order shippedApp A', '2', '0', 'new'],
    ['order → on holdApp A', '1', '1', '±0%'],
  ]);
  click(buttons(container).find((b) => b.textContent === 'Show outcomes only')!);
  expect(cells()).toHaveLength(2);
});

it('relative presets retain hours-only requests for legacy readers and shared cache keys', async () => {
  const traffic = vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockResolvedValue({ buckets, markers: [], available: true, bucketMinutes: 15 });
  const overlays = vi.spyOn(teamApi('team-a'), 'getAppOverlays').mockResolvedValue({ markers: [], spans: [], truncated: false });
  const metrics = vi.spyOn(teamApi('team-a'), 'appMetrics').mockResolvedValue({ available: true, cap: null, rows: [] });
  vi.spyOn(teamApi('team-a'), 'fleetHealth').mockResolvedValue({ rows: [] });
  vi.spyOn(api, 'appSchedules').mockRejectedValue(new Error('unavailable'));
  const team = vi.spyOn(teamApi('team-a'), 'teamTraffic').mockResolvedValue({ series: [], available: true, bucketMinutes: 60 });
  const props = { apps: requestOk([{ app_scope_id: 'app-a', name: 'App A' } as AppRow]), view: 'traffic', focusEventType: null, cursor: null, onNav: vi.fn() };
  await act(async () => root.render(<Observability teamId="team-a" {...props} query="app=app-a&hours=24" scopeId="app-a" />));
  expect(traffic).toHaveBeenLastCalledWith({ scopeId: 'app-a', hours: '24' });
  expect(overlays).toHaveBeenLastCalledWith({ scopeId: 'app-a', hours: '24' });
  expect(metrics).toHaveBeenLastCalledWith({ hours: '24' });
  await act(async () => click(button('Refresh')));
  expect(traffic).toHaveBeenLastCalledWith({ scopeId: 'app-a', hours: '24' });
  await act(async () => root.render(<Observability teamId="team-a" {...props} query="hours=24" scopeId={null} />));
  await settle();
  expect(team).toHaveBeenLastCalledWith({ hours: '24' });
});

it('partial-window marker stacks keep separate buckets independently visible', async () => {
  const markers = [16, 17, 31, 32].map((minute) => ({
    at: `2026-09-01T10:${minute}:00.000Z`, kind: 'failure' as const, label: `Failure ${minute}`, detail: null,
  }));
  await act(async () => root.render(<TrafficChart buckets={buckets.slice(0, 3)} markers={[]} bucketMinutes={15}
    plotWindow={{ since: '2026-09-01T10:07:00.000Z', until: '2026-09-01T10:37:00.000Z' }}
    overlays={{ markers, spans: [], truncated: false }} onMarker={vi.fn()} />));
  const overlay = container.querySelector('svg[aria-label^="Overlay markers:"]')!;
  expect(overlay.querySelectorAll('[role="button"]')).toHaveLength(4);
  expect(overlay.textContent).not.toContain('+1');
});

describe('menu children (#1767)', () => {
  const render = async (view: string, scopeId: string | null, onNav = vi.fn()) => {
    vi.spyOn(teamApi('team-a'), 'teamTraffic').mockResolvedValue({ series: [{ scopeId: 'app-a', buckets }], available: true, bucketMinutes: 15 });
    vi.spyOn(teamApi('team-a'), 'getAppTraffic').mockResolvedValue({ buckets, markers: [], available: true, bucketMinutes: 15 } as Awaited<ReturnType<ReturnType<typeof teamApi>['getAppTraffic']>>);
    await act(async () =>
      root.render(
        <Observability teamId="team-a"
          apps={requestOk([{ app_scope_id: 'app-a', name: 'App A' } as AppRow])}
          query={new URLSearchParams({ view, ...(scopeId ? { app: scopeId } : {}) }).toString()}
          scopeId={scopeId}
          view={view}
          focusEventType={null}
          cursor={null}
          onNav={onNav}
        />,
      ),
    );
    return onNav;
  };
  const heading = () => container.querySelector('h1')!.textContent;
  const modes = () => [...container.querySelectorAll('[data-log-modes] wa-tab')].map((b) => b.textContent);

  it('titles the page by the child and draws its sub-views as the stream card’s modes', async () => {
    vi.spyOn(api, 'appFacets').mockResolvedValue({ buckets: [], total: 0, erased: 0, truncated: false });
    const onNav = await render('events', 'app-a');
    expect(heading()).toBe('Logs');
    expect(modes()).toEqual(['Lines', 'Requests', 'Patterns', 'Events']);
    expect(container.querySelector('[aria-label="Sub-view"]')).toBeNull();
    act(() => void container.querySelector('[data-log-modes] wa-tab-group')!.dispatchEvent(new CustomEvent('wa-tab-show', { detail: { name: 'logs' } })));
    expect(onNav).toHaveBeenLastCalledWith(expect.objectContaining({ app: 'app-a', view: 'logs' }));
  });

  it('opens a pattern on its template alone, dropping filters left over from Lines (#1747)', async () => {
    vi.spyOn(api, 'appLogPatterns').mockResolvedValue({
      total: 3,
      bucketMs: 360_000,
      truncated: false,
      estimated: false,
      patterns: [{ template: 'sent {id}', count: 3, share: 1, levels: { debug: 0, info: 3, warn: 0, error: 0 }, dominant: 'info', buckets: [] }],
    });
    const onNav = vi.fn();
    await act(async () =>
      root.render(
        <Observability teamId="team-a"
          apps={requestOk([{ app_scope_id: 'app-a', name: 'App A' } as AppRow])}
          query="view=patterns&app=app-a&level=error&search=boom&invocationId=01J8Z3KX0Q5R7T9V1W2Y4A6B8C"
          scopeId="app-a"
          view="patterns"
          focusEventType={null}
          cursor={null}
          onNav={onNav}
        />,
      ),
    );
    await act(async () => container.querySelector('[data-pattern]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    const next = onNav.mock.calls.at(-1)![0];
    expect(next).toMatchObject({ app: 'app-a', view: 'logs', tpl: 'sent {id}' });
    expect(next.level).toBeUndefined();
    expect(next.search).toBeUndefined();
    expect(next.invocationId).toBeUndefined();
  });

  it('#2762: Requests puts the facets beside the stream card, and Live re-reads on a timer', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      vi.spyOn(api, 'appRequestVolume').mockResolvedValue({ bucketMs: 120_000, buckets: [], estimated: false });
      vi.spyOn(api, 'appRequestFacets').mockResolvedValue({ total: 0, facets: { operation: [{ value: 'acme/assign', count: 1 }] }, estimated: false } as Awaited<ReturnType<typeof api.appRequestFacets>>);
      const list = vi.spyOn(api, 'appRequests').mockResolvedValue([]);
      vi.spyOn(api, 'appGoLives').mockResolvedValue([]);
      const onNav = vi.fn();
      await act(async () =>
        root.render(
          <Observability teamId="team-a"
            apps={requestOk([{ app_scope_id: 'app-a', name: 'App A' } as AppRow])}
            query="view=requests&app=app-a&live=1"
            scopeId="app-a"
            view="requests"
            focusEventType={null}
            cursor={null}
            onNav={onNav}
          />,
        ),
      );
      const card = container.querySelector('[data-log-modes]')!.parentElement!;
      const sidebar = container.querySelector('[aria-label="Request filters"]')!;
      expect(card.contains(sidebar)).toBe(false);
      expect(card.querySelector('wa-input[label="Find a request by id"]')).not.toBeNull();
      expect(button('● Live').getAttribute('aria-pressed')).toBe('true');
      const before = list.mock.calls.length;
      await act(async () => vi.advanceTimersByTime(15_000));
      expect(list.mock.calls.length).toBe(before + 1);
      click(button('● Live'));
      const next = onNav.mock.calls.at(-1)![0];
      expect(next).toMatchObject({ app: 'app-a', view: 'requests' });
      expect(next.live).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks for an app on Logs with All apps, instead of falling back to Pulse', async () => {
    const onNav = await render('logs', null);
    expect(heading()).toBe('Logs');
    click(button('App A'));
    expect(onNav).toHaveBeenLastCalledWith(expect.objectContaining({ app: 'app-a', view: 'logs' }));
  });

  it('draws no sub-view switch on a child with one view', async () => {
    await render('flow', null);
    expect(heading()).toBe('Processes');
    expect(container.querySelector('[aria-label="Sub-view"]')).toBeNull();
  });

  it('still falls back to Traffic for a per-app Pulse view on All apps', async () => {
    await render('schedules', null);
    expect(heading()).toBe('Pulse');
    expect(container.textContent).not.toContain('Pick an app');
  });
});


it('opens retained failure details without relying on the recent schedule history', async () => {
  const message = 'permission denied: widgets:dispatch';
  const read = vi.spyOn(teamApi('team-a'), 'getAppFailures').mockResolvedValue({ entries: [{ id: 'failed-run', kind: 'sweep', at: windowRange.since, operation: 'widgets/queue-due', stage: 'schedule', message, code: null }], unavailableSources: [], incompleteSources: [] });
  const schedules = vi.spyOn(api, 'appSchedules');
  const onNav = vi.fn();
  await act(async () => root.render(<Observability teamId="team-a" apps={requestOk([{ app_scope_id: 'app-a', name: 'App A' } as AppRow])} query={`app=app-a&view=failures&level=warn&tpl=unrelated&search=other&invocationId=old-call&from=${windowRange.since}&to=${windowRange.until}`} scopeId="app-a" view="failures" cursor={{ from: windowRange.since, to: windowRange.until }} focusEventType={null} onNav={onNav} />));
  expect(read).toHaveBeenCalledWith({ scopeId: 'app-a', ...windowRange });
  expect(schedules).not.toHaveBeenCalled();
  expect(container.querySelector('h1')?.textContent).toBe('Failures');
  expect(container.textContent).toContain(message);
  expect(container.textContent).toContain('widgets/queue-due');
  const link = [...container.querySelectorAll<HTMLAnchorElement>('a')].find((a) => a.textContent === 'Logs around this failure')!;
  const destination = readObsQuery(new URL(link.href).search);
  expect(destination).toEqual({ app: 'app-a', view: 'logs', from: '2026-09-01T09:55:00.000Z', to: '2026-09-01T10:05:00.000Z' });
  await act(async () => link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })));
  expect(onNav).not.toHaveBeenCalled();
  await act(async () => link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
  expect(onNav).toHaveBeenLastCalledWith(expect.objectContaining({ ...destination, tpl: undefined, level: undefined, search: undefined, invocationId: undefined }));
});

it('counts the mail waiting for the daily quota beside the failures (#4374)', async () => {
  vi.spyOn(teamApi('team-a'), 'getAppFailures').mockResolvedValue({ entries: [], unavailableSources: [], incompleteSources: [], quotaWaiting: 3 });
  await act(async () => root.render(<Observability teamId="team-a" apps={requestOk([])} query="app=app-a&view=failures" scopeId="app-a" view="failures" cursor={null} focusEventType={null} onNav={vi.fn()} />));
  expect(container.textContent).toContain("Waiting for tomorrow's quota: 3 mails.");
  expect(container.textContent).toContain('No failures recorded');
});

it('shows a failure read error and does not claim that no failures exist', async () => {
  vi.spyOn(teamApi('team-a'), 'getAppFailures').mockRejectedValue(new Error('unavailable'));
  await act(async () => root.render(<Observability teamId="team-a" apps={requestOk([])} query="app=app-a&view=failures" scopeId="app-a" view="failures" cursor={null} focusEventType={null} onNav={vi.fn()} />));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('unavailable');
  expect(container.textContent).not.toContain('No failures recorded');
});
