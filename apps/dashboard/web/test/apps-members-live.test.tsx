import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MOCK_ME } from '../src/lib/mock';
import { App } from '../src/App';

/**
 * #4454: the team's apps and members are live reads like the rest of the dashboard. A roster that changed
 * elsewhere shows within half a minute, an install in flight is looked at every five seconds, and a hidden
 * tab asks for nothing at all.
 */

vi.mock('../src/lib/version', () => ({ APP_VERSION: 'test', APP_SHA: 'test', VERSION_LABEL: 'vtest' }));

const team = vi.hoisted(() => ({ reads: {} as Record<string, (...a: unknown[]) => Promise<unknown>> }));
vi.mock('../src/lib/api', async (importOriginal) => {
  const pending = () => new Promise(() => {});
  const client = new Proxy({}, { get: (_t, key) => (key === 'then' ? undefined : (team.reads[String(key)] ?? pending)) });
  return {
    ...(await importOriginal<typeof import('../src/lib/api')>()),
    api: new Proxy({}, { get: (_t, key) => (key === 'then' ? undefined : key === 'me' ? async () => MOCK_ME : pending) }),
    teamApi: () => client,
  };
});

let container: HTMLDivElement;
let root: Root;
const visibility = vi.spyOn(document, 'visibilityState', 'get');
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  visibility.mockReturnValue('visible');
  vi.stubGlobal('fetch', () => new Promise(() => {}));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  team.reads = {};
});

const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const member = (email: string) => ({ id: email, principal: email, email, role_key: 'member', status: 'active', invitation_id: null, invited_by: null, invited_at: null, joined_at: '2026-10-01T00:00:00Z' });
const open = async (path: string) => {
  window.history.replaceState(null, '', path);
  await act(async () => root.render(<App />));
  await later(10);
};

it('a member who joined elsewhere shows within half a minute, and each list is asked once a lap', async () => {
  const roster = [member('a@acme.test')];
  const listApps = vi.fn(async () => ({ entries: [], nextCursor: null }));
  const listMembers = vi.fn(async () => ({ entries: [...roster], nextCursor: null }));
  team.reads = { listApps, listMembers };
  await open('/acme/team');
  expect(container.textContent).toContain('a@acme.test');
  expect([listApps.mock.calls.length, listMembers.mock.calls.length]).toEqual([1, 1]);
  roster.push(member('b@acme.test'));
  await later(30_000);
  expect(container.textContent).toContain('b@acme.test');
  expect([listApps.mock.calls.length, listMembers.mock.calls.length]).toEqual([2, 2]);
});

it('a hidden tab asks for nothing, an install in flight included', async () => {
  const row = { id: '1', app_scope_id: 'S1', vertical_slug: 'crm', name: 'CRM', status: 'provisioning', hostname: null, created_by: 'a@acme.test', created_at: '2026-10-01T00:00:00Z' };
  const listApps = vi.fn(async () => ({ entries: [row], nextCursor: null }));
  const listMembers = vi.fn(async () => ({ entries: [], nextCursor: null }));
  team.reads = { listApps, listMembers };
  await open('/acme/apps');
  const before = [listApps.mock.calls.length, listMembers.mock.calls.length];
  visibility.mockReturnValue('hidden');
  await later(120_000);
  expect([listApps.mock.calls.length, listMembers.mock.calls.length]).toEqual(before);
});

it('a fresher direct read is not put back by the live read flipping to refreshing with its held answer', async () => {
  const row = (status: string, name: string) => ({ id: '1', app_scope_id: 'S1', vertical_slug: 'crm', name, status, hostname: null, created_by: 'a@acme.test', created_at: '2026-10-01T00:00:00Z' });
  const answers = [() => Promise.resolve({ entries: [row('provisioning', 'Older')], nextCursor: null }), () => Promise.resolve({ entries: [row('active', 'Newer')], nextCursor: null })];
  // The first read is the live one's, the second the install poll's; the live refresh after them never answers.
  const listApps = vi.fn((): Promise<unknown> => (answers.shift() ?? (() => new Promise(() => {})))());
  team.reads = { listApps, listMembers: async () => ({ entries: [], nextCursor: null }) };
  await open('/acme/apps');
  expect(container.textContent).toContain('Older');
  await later(5_000);
  expect(container.textContent).toContain('Newer');
  await later(30_000);
  expect(listApps.mock.calls.length).toBeGreaterThanOrEqual(3); // the live refresh is in flight, holding the old answer
  expect(container.textContent).toContain('Newer');
  expect(container.textContent).not.toContain('Older');
});
