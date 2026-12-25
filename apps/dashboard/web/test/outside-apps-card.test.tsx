import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppRow } from '../src/lib/api';
import { OutsideAppsCard } from '../src/views/AppDetail';
import { settle } from './settle';

const client = vi.hoisted(() => ({ getAppOutsideClients: vi.fn(), setAppOutsideClients: vi.fn() }));
vi.mock('../src/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/api')>()),
  teamApi: () => client,
}));

/**
 * The Outside apps card (#4395): a removed app's token keeps working until it expires, and the card
 * says so, before and after a removal; saving sends the whole list that is left.
 */

const PORTAL = 'https://portal.example/oauth-client.json';
const app = { app_scope_id: 'S1', name: 'Desk', vertical_slug: 'acme/desk' } as AppRow;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  client.getAppOutsideClients.mockResolvedValue({ clientIds: [PORTAL, 'registered-client'], updatedAt: '2026-12-24T10:00:00Z' });
  client.setAppOutsideClients.mockResolvedValue({ clientIds: ['registered-client'], updatedAt: '2026-12-24T11:00:00Z', delivered: true });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

it("says a removed app's token works until it expires, and saves what is left", async () => {
  act(() => root.render(<OutsideAppsCard teamId="T1" app={app} />));
  await settle();
  expect(host.textContent).toContain('A token it already holds keeps working until it expires.');
  const box = host.querySelector('textarea')!;
  expect(box.value).toBe(`${PORTAL}\nregistered-client`);

  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setValue.call(box, 'registered-client');
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.textContent).toContain('One app will be removed when you save.');

  const save = [...host.querySelectorAll<HTMLElement>('wa-button')].find((b) => b.textContent?.includes('Save outside apps'))!;
  await act(async () => save.click());
  await settle();
  expect(client.setAppOutsideClients).toHaveBeenCalledWith({ scopeId: 'S1', clientIds: ['registered-client'] });
  expect(host.textContent).toContain('Saved and applied at the auth server.');
});
