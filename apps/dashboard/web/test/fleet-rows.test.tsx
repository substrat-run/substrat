import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appVerdict, compact, duration, errorRate, fleetRows } from '../src/lib/fleet-rows';
import { FleetHealth } from '../src/views/FleetHealth';
import { Apps } from '../src/views/Apps';
import { api, teamApi, type AppHealthRow, type AppRow } from '../src/lib/api';
import { button } from './wa';
import { goLive } from '../src/lib/live';
import { settle } from './settle';

const app = (id: string, status: AppRow['status'] = 'active') => ({ app_scope_id: id, name: `App ${id}`, vertical_slug: 'todo', status }) as AppRow;
const health = (scopeId: string, state: AppHealthRow['state']) =>
  ({ scopeId, name: `App ${scopeId}`, vertical: 'todo', state, reason: `${state} reason`, failures: 0, sweepFailures: 0, stale: 0, lastSweepAt: null }) as AppHealthRow;

describe('an app whose deletion did not finish', () => {
  it('reads as such, never as a failed install, and is told apart from one that did fail', () => {
    const half = { ...app('half', 'failed'), provision_result: 'delete_unfinished' } as AppRow;
    expect(appVerdict(half, undefined).verdict).toBe('delete-unfinished');
    expect(appVerdict(app('broke', 'failed'), undefined).verdict).toBe('install-failed');
  });
});

describe('fleetRows (#1767)', () => {
  it('keeps name order before and after health and traffic load', () => {
    const rows = fleetRows({
      apps: [app('ok'), app('silent'), app('failing'), app('failing2')],
      health: [health('ok', 'ok'), health('silent', 'silent'), health('failing', 'failing'), health('failing2', 'failing')],
      metrics: { available: true, cap: null, rows: [{ scopeId: 'failing', requests: 5, errors: 1, p95: 10 }, { scopeId: 'failing2', requests: 50, errors: 1, p95: 20 }] },
    });
    expect(rows.map((r) => r.scopeId)).toEqual(['failing', 'failing2', 'ok', 'silent']);
    const initial = fleetRows({ apps: [app('silent'), app('ok'), app('failing2'), app('failing')], health: null, metrics: null });
    expect(initial.map((r) => r.scopeId)).toEqual(rows.map((r) => r.scopeId));
  });

  it('puts a plugin right after its host, and one whose host is not listed in its own place (D-84)', () => {
    const plugin = (id: string, hostScopeId: string) => ({ ...health(id, 'ok'), hostScopeId });
    const rows = fleetRows({
      apps: [app('a'), app('b-plugin'), app('c-host'), app('d-plugin')],
      health: [health('a', 'ok'), plugin('b-plugin', 'c-host'), health('c-host', 'ok'), plugin('d-plugin', 'gone')],
      metrics: null,
    });
    expect(rows.map((r) => [r.scopeId, r.pluginOf])).toEqual([['a', null], ['c-host', null], ['b-plugin', 'App c-host'], ['d-plugin', null]]);
  });

  it('keeps a plugin whose host became a plugin itself in its own place, never dropping it (D-84)', () => {
    const plugin = (id: string, hostScopeId: string) => ({ ...health(id, 'ok'), hostScopeId });
    const rows = fleetRows({
      apps: [app('x-a'), app('x-b'), app('x-c')],
      health: [plugin('x-a', 'x-b'), plugin('x-b', 'x-c'), health('x-c', 'ok')],
      metrics: null,
    });
    expect(rows.map((r) => r.scopeId)).toEqual(['x-a', 'x-c', 'x-b']);
  });

  it('judges an app that is not running by its install state, not by sweeps', () => {
    const rows = fleetRows({ apps: [app('p', 'provisioning'), app('f', 'failed')], health: [health('p', 'silent'), health('f', 'silent')], metrics: null });
    expect(rows.map((r) => [r.scopeId, r.verdict])).toEqual([['f', 'install-failed'], ['p', 'installing']]);
  });

  it('reads an app nobody can sign in to as needing setup, with the remedy, whatever its sweeps say (#3462)', () => {
    const setup = { setting: 'sign-in' as const, reason: 'Sign-in is not configured.', remedy: 'Pick an issuer under Settings → Identity.' };
    const rows = fleetRows({ apps: [app('a'), app('b')], health: [{ ...health('a', 'ok'), setup }, health('b', 'ok')], metrics: null });
    expect(rows.map((r) => [r.scopeId, r.verdict])).toEqual([['a', 'needs-setup'], ['b', 'ok']]);
    expect(rows[0]!.why).toBe('Sign-in is not configured. Pick an issuer under Settings → Identity.');
  });

  it('reads unknown traffic as null, never zero, and a quiet app as zero', () => {
    expect(fleetRows({ apps: [app('a')], health: null, metrics: null })[0]).toMatchObject({ verdict: 'unknown', requests: null, errors: null, p95: null });
    expect(fleetRows({ apps: [app('a')], health: null, metrics: { available: false, cap: null, rows: [] } })[0]!.requests).toBeNull();
    expect(fleetRows({ apps: [app('a')], health: null, metrics: { available: true, cap: null, rows: [] } })[0]).toMatchObject({ requests: 0, errors: 0, p95: null, unread: null });
  });

  it('reads an app past a full traffic read as unread, and says why', () => {
    const rows = fleetRows({ apps: [app('busy'), app('past')], health: null, metrics: { available: true, cap: 200, rows: [{ scopeId: 'busy', requests: 9, errors: 0, p95: 5 }, { scopeId: 'past', requests: null, errors: null, p95: null }] } });
    expect(rows.find((r) => r.scopeId === 'past')).toMatchObject({ requests: null, errors: null, p95: null, unread: expect.stringContaining('top 200') });
    expect(rows.find((r) => r.scopeId === 'busy')).toMatchObject({ requests: 9, unread: null });
  });

  it('formats like the design', () => {
    expect([compact(412), compact(3344), compact(412_000), compact(1_100_000)]).toEqual(['412', '3.3k', '412k', '1.1M']);
    expect([errorRate(33, 3344), errorRate(0, 10), errorRate(1, 5000), errorRate(0, 0)]).toEqual(['1.0%', '0%', '<0.1%', null]);
    expect([duration(310), duration(1240)]).toEqual(['310 ms', '1.2 s']);
  });
});

describe('FleetHealth table', () => {
  let container: HTMLDivElement, root: Root;
  beforeEach(() => {
    goLive(teamApi('team-a') as never, { retryAfterMs: 1 });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it('lists every app, and a verdict chip filters to it', async () => {
    vi.spyOn(teamApi('team-a'), 'fleetHealth').mockResolvedValue({ rows: [health('a', 'failing'), health('b', 'ok')] });
    vi.spyOn(teamApi('team-a'), 'appMetrics').mockResolvedValue({ available: true, cap: null, rows: [{ scopeId: 'a', requests: 3344, errors: 33, p95: 310 }] });
    const onOpen = vi.fn();
    await act(async () => root.render(<FleetHealth apps={[app('a'), app('b')]} onOpen={onOpen} />));
    await settle();
    const names = () => [...container.querySelectorAll('[role="row"]')].slice(1).map((r) => r.querySelector('[role="cell"]:nth-child(2) span')!.textContent);
    expect(names()).toEqual(['App a', 'App b']);
    expect(container.textContent).toContain('3.3k');
    expect(container.textContent).toContain('310 ms');
    const okChip = [...container.querySelectorAll('button[aria-pressed]')].find((b) => b.textContent?.startsWith('OK'))!;
    await act(async () => okChip.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(names()).toEqual(['App b']);
    await act(async () => container.querySelectorAll('[role="row"]')[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(onOpen).toHaveBeenCalledWith('b');
  });

  it('keeps row positions as health and traffic resolve independently', async () => {
    let resolveHealth!: (value: Awaited<ReturnType<ReturnType<typeof teamApi>['fleetHealth']>>) => void;
    let resolveMetrics!: (value: Awaited<ReturnType<ReturnType<typeof teamApi>['appMetrics']>>) => void;
    vi.spyOn(teamApi('team-a'), 'fleetHealth').mockReturnValue(new Promise(resolve => { resolveHealth = resolve; }));
    vi.spyOn(teamApi('team-a'), 'appMetrics').mockReturnValue(new Promise(resolve => { resolveMetrics = resolve; }));
    const apps = [app('b'), app('a')];
    await act(async () => root.render(<FleetHealth apps={apps} onOpen={() => {}} />));
    await settle();
    expect(names()).toEqual(['App a', 'App b']);
    await act(async () => resolveHealth({ rows: [health('a', 'ok'), health('b', 'failing')] }));
    expect(names()).toEqual(['App a', 'App b']);
    await act(async () => resolveMetrics({ available: true, cap: null, rows: [{ scopeId: 'b', requests: 999, errors: 10, p95: 20 }] }));
    expect(names()).toEqual(['App a', 'App b']);
    await act(async () => root.render(<FleetHealth apps={[...apps].reverse()} onOpen={() => {}} />));
    await settle();
    expect(names()).toEqual(['App a', 'App b']);
  });

  it('opens failure details from the Failing badge without triggering the app row', async () => {
    vi.spyOn(teamApi('team-a'), 'fleetHealth').mockResolvedValue({ rows: [health('a', 'failing')] });
    vi.spyOn(teamApi('team-a'), 'appMetrics').mockResolvedValue({ available: true, cap: null, rows: [] });
    const onOpen = vi.fn();
    await act(async () => root.render(<FleetHealth apps={[app('a')]} onOpen={onOpen} />));
    await settle();
    const link = container.querySelector<HTMLAnchorElement>('a[aria-label="Failures for App a"]')!;
    expect(link.href).toContain('view=failures');
    await act(async () => link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(onOpen).not.toHaveBeenCalled();
    expect(location.search).toContain('view=failures');
    window.history.replaceState(null, '', '/');
  });

  const names = () => [...container.querySelectorAll('[role="row"]')].slice(1).map((r) => r.querySelector('[role="cell"]:nth-child(2) span')!.textContent);
  const chip = (label: string) => [...container.querySelectorAll('button[aria-pressed]')].find((b) => b.textContent?.startsWith(label));
  const click = (el: Element) => act(async () => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  const key = (el: Element, k: string) => act(async () => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));

  it('keeps a selected chip when the search empties its verdict, so the filter can be cleared', async () => {
    vi.spyOn(teamApi('team-a'), 'fleetHealth').mockResolvedValue({ rows: [health('a', 'failing'), health('b', 'ok')] });
    vi.spyOn(teamApi('team-a'), 'appMetrics').mockResolvedValue({ available: true, cap: null, rows: [] });
    const onOpen = vi.fn();
    await act(async () => root.render(<FleetHealth apps={[app('a'), app('b')]} onOpen={onOpen} />));
    await settle();
    await click(chip('Failing')!);
    expect(names()).toEqual(['App a']);
    // The search (the parent) narrows the apps to one that is not failing.
    await act(async () => root.render(<FleetHealth apps={[app('b')]} onOpen={onOpen} />));
    await settle();
    const failing = chip('Failing');
    expect(failing?.getAttribute('aria-pressed')).toBe('true');
    expect(failing?.textContent).toContain('0');
    expect(names()).toEqual([]);
    await click(failing!);
    expect(names()).toEqual(['App b']);
  });

  it('retries on Enter at the Retry button without opening the row, and opens the row on Enter or Space', async () => {
    vi.spyOn(teamApi('team-a'), 'fleetHealth').mockResolvedValue({ rows: [] });
    vi.spyOn(teamApi('team-a'), 'appMetrics').mockResolvedValue({ available: true, cap: null, rows: [] });
    const onOpen = vi.fn();
    const onRetry = vi.fn();
    await act(async () => root.render(<FleetHealth apps={[app('f', 'failed')]} onOpen={onOpen} onRetry={onRetry} />));
    await settle();
    const row = container.querySelectorAll('[role="row"]')[1]!;
    const retry = button('Retry', row)!;
    await key(retry, 'Enter');
    await key(retry, ' ');
    expect(onOpen).not.toHaveBeenCalled();
    await key(row, 'Enter');
    await key(row, ' ');
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('walks every app page while the table shows, so a fleet past the first 20 is one table', async () => {
    vi.spyOn(teamApi('team-a'), 'fleetHealth').mockResolvedValue({ rows: [] });
    vi.spyOn(teamApi('team-a'), 'appMetrics').mockResolvedValue({ available: true, cap: null, rows: [] });
    const all = Array.from({ length: 45 }, (_, i) => ({ ...app(`app${String(i).padStart(2, '0')}`), id: `id${i}` }) as AppRow);
    let loaded = 20;
    const onLoadMore = vi.fn(() => {
      loaded = Math.min(all.length, loaded + 20);
    });
    const render = () =>
      root.render(<Apps apps={all.slice(0, loaded)} hasMore={loaded < all.length} loadingMore={false} onLoadMore={onLoadMore} onCreate={() => {}} onOpen={() => {}} onRetry={() => {}} />);
    // Each page that lands is rendered by the parent (App.tsx); the table asks for the next.
    for (let i = 0; i < 4; i++) await act(async () => render());
    expect(loaded).toBe(45);
    expect(names()).toHaveLength(45);
    expect(onLoadMore).toHaveBeenCalledTimes(2);
  });
});
