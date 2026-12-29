import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppRow } from '../src/lib/api';
import { AppDetail } from '../src/views/AppDetail';
import { goLive } from '../src/lib/live';
import { settle } from './settle';
import { type } from './wa';

/**
 * The Identity card (Settings tab) holds what is being typed. The app shell hands it the team's auth
 * servers as a new list on every render, and only a change in what the list says seeds the form again.
 */

const client = vi.hoisted(() => ({ getAppAuth: vi.fn() }));
vi.mock('../src/lib/api', async (original) => ({
  ...(await original<typeof import('../src/lib/api')>()),
  // The card's own read answers; every other read the Settings tab makes stays unanswered.
  teamApi: () => new Proxy(client, { get: (t, name) => (t as Record<string | symbol, unknown>)[name] ?? (() => new Promise(() => undefined)) }),
}));

const app = { app_scope_id: 'S1', name: 'Desk', vertical_slug: 'acme/desk', status: 'active', hostname: 'desk.substrat.run' } as AppRow;
const server = { app_scope_id: 'A1', name: 'Sign-in', hostname: 'auth.substrat.run' } as AppRow;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  goLive({} as never, { retryAfterMs: 1 });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  client.getAppAuth.mockResolvedValue({
    auth: { mode: 'oidc', issuer: 'https://auth.substrat.run', clientId: 'desk', audience: null, hasClientSecret: true, updatedAt: '2026-12-24T10:00:00Z' },
    callbackUrl: 'https://desk.substrat.run/api/auth/callback',
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

const show = async (authServers: AppRow[]) => {
  await act(async () =>
    root.render(
      <AppDetail teamId="team" app={app} tab="settings" authServers={authServers} onTab={() => undefined} onDeleted={async () => undefined} canRestore={false} canManageApp />,
    ),
  );
  await settle();
};
const field = (label: string) =>
  [...host.querySelectorAll<HTMLElement & { value: string; label?: string }>('wa-input')].find(
    (i) => (i.label ?? i.getAttribute('label')) === label,
  );

it('keeps what is being typed over a re-render, and still follows a change in the servers', async () => {
  // No server is listed yet, so the stored issuer reads as an external one.
  await show([]);
  await act(async () => type(field('Client ID')!, 'typed-id'));
  await act(async () => type(field('Client secret')!, 'typed-secret'));

  await show([]);
  expect(field('Client ID')!.value).toBe('typed-id');
  expect(field('Client secret')!.value).toBe('typed-secret');

  // The server the issuer belongs to arrives: the form is seeded again and selects it.
  await show([server]);
  expect(field('Client ID')).toBeUndefined();
  expect(host.textContent).toContain('The app is re-registered at this Auth Server when you save');
});
