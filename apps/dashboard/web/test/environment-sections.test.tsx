import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, type AppEnvironmentRow, type AppRow } from '../src/lib/api';
import { AppDetail } from '../src/views/AppDetail';
import { goLive } from '../src/lib/live';

/**
 * D-83: under a named environment, a section whose read takes a scope reads the ENVIRONMENT's
 * scope — Data → Schema (the model of the version it runs) and Settings → Members — and does not
 * fall back to the "not narrowed" notice or to production's scope.
 */

const client = vi.hoisted(() => ({
  appMembers: vi.fn(),
  listAppEnvironments: vi.fn(),
}));
const teamApiStub = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/api', async (original) => ({
  ...(await original<typeof import('../src/lib/api')>()), teamApi: teamApiStub,
}));

const staging = {
  name: 'staging', production: false, scopeId: 'staging-scope', versionId: 'v2', hostname: null, url: null,
  effects: 'none', ownScript: false, settings: {}, secrets: [], createdAt: null,
} satisfies AppEnvironmentRow;

let container: HTMLDivElement, root: Root;
beforeEach(() => {
  goLive({} as never, { retryAfterMs: 1 });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  // Every read not named stays pending: only the section under test is judged.
  teamApiStub.mockReturnValue(new Proxy(client, { get: (t, k) => (k in t ? t[k as keyof typeof t] : () => new Promise(() => undefined)) }));
  client.listAppEnvironments.mockResolvedValue([{ ...staging, name: 'prod', production: true, scopeId: 'prod-scope' }, staging]);
  vi.spyOn(api, 'appModel').mockReturnValue(new Promise(() => undefined));
  client.appMembers.mockResolvedValue({ roles: ['admin'], members: [], invites: [] });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

const pageApp = { app_scope_id: 'prod-scope', name: 'HR', vertical_slug: 'acme/hr', status: 'active', hostname: null } as AppRow;
const page = (tab: string) => (
  <AppDetail teamId="team" app={pageApp} tab={tab} environment="staging" onTab={() => undefined} onDeleted={() => undefined} canRestore={false} canManageApp />
);

it('Data → Schema reads the environment’s model, not production’s', async () => {
  await act(async () => root.render(page('data/schema')));
  expect(api.appModel).toHaveBeenCalledWith('team', 'staging-scope');
  expect(api.appModel).not.toHaveBeenCalledWith('team', 'prod-scope');
  expect(container.querySelector('[data-not-narrowed]')).toBeNull();
});

it('Settings → Members lists the environment’s own members', async () => {
  await act(async () => root.render(page('settings/members')));
  expect(client.appMembers).toHaveBeenCalledWith({ scopeId: 'staging-scope' });
  expect(client.appMembers).not.toHaveBeenCalledWith({ scopeId: 'prod-scope' });
  expect(container.querySelector('[data-not-narrowed]')).toBeNull();
});
