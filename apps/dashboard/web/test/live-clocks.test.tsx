import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { goLive, reads, useLive } from '../src/lib/live';

/** #4454 step 2: each read is asked for on the clock its cost earns, and never while the tab is hidden. */

const client = vi.hoisted(() => ({ listDomains: vi.fn(), fleetHealth: vi.fn(), appMetrics: vi.fn(), listDeploymentIssues: vi.fn() }));

function Probe() {
  useLive(reads.listDomains({}));
  useLive(reads.fleetHealth());
  useLive(reads.appMetrics({ hours: '24' }));
  useLive(reads.listDeploymentIssues({}));
  return null;
}

let root: Root;
let container: HTMLDivElement;
const visibility = vi.spyOn(document, 'visibilityState', 'get');
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  visibility.mockReturnValue('visible');
  for (const fn of Object.values(client)) fn.mockResolvedValue([]);
  goLive(client as never);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const asked = () => Object.values(client).map((f) => f.mock.calls.length);

it('a cheap read is asked every half minute, a telemetry read every two minutes, the failure record every five', async () => {
  await act(async () => root.render(<Probe />));
  await wait(10);
  expect(asked()).toEqual([1, 1, 1, 1]);
  await wait(30_000);
  expect(asked()).toEqual([2, 1, 1, 1]);
  await wait(90_000);
  // Two minutes in: domains four more times, the telemetry reads once more.
  expect(asked()).toEqual([5, 2, 2, 1]);
  await wait(180_000);
  expect(asked()).toEqual([11, 3, 3, 2]);
});

it('pages that name the same read share one request, and a window that has ended is not asked again by the minute', async () => {
  function Twice() {
    useLive(reads.fleetHealth());
    useLive(reads.appMetrics({ hours: '24' }));
    useLive(reads.appMetrics({ hours: '24', since: '2026-09-01T00:00:00.000Z', until: '2026-09-01T01:00:00.000Z' }));
    return null;
  }
  await act(async () => root.render(<><Probe /><Twice /></>));
  await wait(10);
  // The Overview, the app header and Pulse all show fleet health; the 24 hours are the same read as Pulse's.
  expect(asked()).toEqual([1, 1, 2, 1]);
  await wait(600_000);
  // Ten minutes: the live 24 hours five times over, the ended window not at all.
  expect(client.appMetrics.mock.calls.filter(([i]) => i.until === undefined)).toHaveLength(6);
  expect(client.appMetrics.mock.calls.filter(([i]) => i.until !== undefined)).toHaveLength(1);
});

it('nothing is asked for while the tab is hidden', async () => {
  await act(async () => root.render(<Probe />));
  await wait(10);
  visibility.mockReturnValue('hidden');
  await wait(600_000);
  expect(asked()).toEqual([1, 1, 1, 1]);
});

it('usage is read on its own slow clock, apps and members on the short one', async () => {
  const more = { listApps: vi.fn(), listMembers: vi.fn(), readMeteredUsage: vi.fn(), readPlatformUsage: vi.fn() };
  for (const fn of Object.values(more)) fn.mockResolvedValue({ entries: [], nextCursor: null });
  goLive(more as never);
  function Pages() {
    useLive(reads.listApps({}));
    useLive(reads.listMembers({}));
    useLive(reads.readMeteredUsage());
    useLive(reads.readPlatformUsage({ days: 30 }));
    return null;
  }
  await act(async () => root.render(<Pages />));
  await wait(10);
  const n = () => Object.values(more).map((f) => f.mock.calls.length);
  expect(n()).toEqual([1, 1, 1, 1]);
  await wait(300_000);
  // Five minutes: the two lists ten more times; the usage reads, which move a day at a time, not at all.
  expect(n()).toEqual([11, 11, 1, 1]);
  await wait(300_000);
  expect(n()).toEqual([21, 21, 2, 2]);
});
