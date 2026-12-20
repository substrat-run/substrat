import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModelBudgetCard } from '../src/views/ModelBudget';
import { bytesOfGb, endOf, lastDayProblem, raiseDays, sizeOf, untilOfLastDay } from '../src/lib/model-budget';
import type { AppRow } from '../src/lib/api';
import { button, type as typeInto } from './wa';

/**
 * An app's model budget card (D-101): today's figure and where it comes from, the raise in force
 * with its end, a raise through a day at most seven days ahead, and the raise ended early. The clock is faked (`Date`
 * only), so the days offered are exact; what the card sends is read off the stubbed plane.
 */
let container: HTMLDivElement;
let root: Root;

const PATH = '/api/teams/team-a/apps/app-a/model-budget';
const NOW = new Date('2026-12-12T12:00:00.000Z');
const DEFAULT = 4_000_000_000;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Call = { method: string; path: string; body: unknown };

function plane(read: unknown, answer: (call: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { method: init?.method ?? 'GET', path: String(input), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const custom = answer(call);
    if (custom) return custom;
    if (call.path === PATH && call.method === 'GET') return Response.json(read);
    if (call.path === PATH && call.method === 'PUT') {
      const body = call.body as { bytesPerDay: number | null; until?: string };
      const standing = (read as { standing: number | null }).standing;
      return Response.json(body.bytesPerDay === null ? { bytesPerDay: standing, standing, raise: null, default: DEFAULT } : { bytesPerDay: body.bytesPerDay, standing, raise: body, default: DEFAULT });
    }
    return Response.json({ detail: 'unexpected' }, { status: 500 });
  }));
  return calls;
}

const app = { app_scope_id: 'app-a' } as AppRow;
const render = (canManage = true) => act(async () => root.render(<ModelBudgetCard teamId="team-a" app={app} canManage={canManage} />));
const settle = () => act(async () => await new Promise((r) => setTimeout(r, 0)));
const inputs = () => [...container.querySelectorAll('wa-input')];
const alerts = () => [...container.querySelectorAll('[role="alert"]')].map((a) => a.textContent);
const text = (id: string) => container.querySelector(`[data-testid="${id}"]`)?.textContent;

describe('the days a raise may run through', () => {
  it('offers today to six days on, each ending inside the plane’s seven days', () => {
    expect(raiseDays(NOW)).toEqual({ first: '2026-12-12', last: '2026-12-18' });
    expect(untilOfLastDay('2026-12-18')).toBe('2026-12-19T00:00:00.000Z');
    expect(lastDayProblem('2026-12-19', NOW)).toBe('A raise runs for at most 7 days: choose a day from 2026-12-12 to 2026-12-18.');
    expect(lastDayProblem('2026-12-11', NOW)).not.toBeNull();
    expect(lastDayProblem('2026-12-12', NOW)).toBeNull();
  });

  it('reads gigabytes a day as whole bytes, and refuses what is not a positive amount', () => {
    expect([bytesOfGb('10'), bytesOfGb('2.5'), bytesOfGb('0'), bytesOfGb('-1'), bytesOfGb('ten')]).toEqual([10_000_000_000, 2_500_000_000, null, null, null]);
  });

  it('shows a figure below a gigabyte in megabytes or bytes, and an end in UTC', () => {
    expect([sizeOf(4_000_000_000), sizeOf(12_500_000_000), sizeOf(250_000_000), sizeOf(1_500_000), sizeOf(900)]).toEqual(['4 GB', '12.5 GB', '250 MB', '1.5 MB', '900 bytes']);
    expect(endOf('2026-12-16T00:00:00.000Z')).toBe('Dec 16, 00:00 UTC');
  });
});

describe('the model budget card', () => {
  it('shows the raise in force over the standing figure, with when it ends and what follows, and ends it now', async () => {
    const calls = plane({ bytesPerDay: 9_000_000_000, standing: 2_000_000_000, raise: { bytesPerDay: 9_000_000_000, until: '2026-12-14T00:00:00.000Z' }, default: DEFAULT });
    await render();
    await settle();
    expect(text('model-budget-today')).toBe('Today: 9 GB a day (raised)');
    expect(text('model-budget-raise')).toBe('Raised to 9 GB a day until Dec 14, 00:00 UTC; then 2 GB a day again.');
    await act(async () => button('End the raise now')!.click());
    await settle();
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ bytesPerDay: null }]);
    expect(text('model-budget-today')).toBe('Today: 2 GB a day (set by the platform)');
    expect(button('End the raise now')).toBeUndefined();
    expect(container.textContent).toContain('The raise has ended; the budget is 2 GB a day again.');
  });

  it('shows the platform’s default when no figure is set, and sends a raise through the chosen day', async () => {
    const calls = plane({ bytesPerDay: null, standing: null, raise: null, default: DEFAULT });
    await render();
    await settle();
    expect(text('model-budget-today')).toBe('Today: the platform’s default, 4 GB a day');
    expect(button('End the raise now')).toBeUndefined();
    const [gb, day] = inputs();
    // The picker offers the days the plane accepts, counted in UTC.
    expect([day!.getAttribute('min'), day!.getAttribute('max')]).toEqual(['2026-12-12', '2026-12-18']);
    await act(async () => {
      typeInto(gb!, '0.5');
      typeInto(day!, '2026-12-15');
    });
    await act(async () => button('Raise')!.click());
    await settle();
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ bytesPerDay: 500_000_000, until: '2026-12-16T00:00:00.000Z' }]);
    // Below the default it replaced, so the note says "set", not "raised".
    expect(text('model-budget-today')).toBe('Today: 500 MB a day (raised)');
    expect(container.textContent).toContain('Set to 500 MB a day until Dec 16, 00:00 UTC.');
  });

  it('refuses a day past the seven before sending, and shows the plane’s own sentence when it refuses', async () => {
    const sentence = 'a raise ends at most 7 days ahead, by 2026-12-19T12:00:00.000Z; 2026-12-20T00:00:00.000Z is later';
    const calls = plane({ bytesPerDay: null, standing: null, raise: null }, (c) =>
      c.method === 'PUT' ? new Response(JSON.stringify({ status: 422, detail: sentence }), { status: 422, headers: { 'content-type': 'application/problem+json' } }) : undefined);
    await render();
    await settle();
    const [gb, day] = inputs();
    await act(async () => {
      typeInto(gb!, '10');
      typeInto(day!, '2026-12-19');
    });
    await act(async () => button('Raise')!.click());
    expect(alerts()).toEqual(['A raise runs for at most 7 days: choose a day from 2026-12-12 to 2026-12-18.']);
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([]);
    // The plane judges with its own clock: here it is later there than here, so it refuses a day this page allowed.
    await act(async () => typeInto(day!, '2026-12-18'));
    await act(async () => button('Raise')!.click());
    await settle();
    expect(alerts()).toEqual([sentence]);
  });

  it('draws nothing for a role that cannot read the budget, and asks the plane nothing', async () => {
    const calls = plane({ bytesPerDay: null, standing: null, raise: null, default: DEFAULT });
    await render(false);
    await settle();
    expect(container.textContent).toBe('');
    expect(calls).toEqual([]);
  });
});
