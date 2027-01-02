import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MOCK_APPS } from '../src/lib/mock';
import { DeleteAppDialog } from '../src/components/DeleteAppDialog';
import { TeamDeleteReleases, useTeamDeleteForecast } from '../src/components/KeptAddressForecast';
import { button, disabled, type as typeInto } from './wa';

/** #5796: the delete dialog names the kept address that will be released, before it can be confirmed. */

const client = vi.hoisted(() => ({ getKeptAddressLimit: vi.fn(), listApps: vi.fn() }));
vi.mock('../src/lib/mock', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/lib/mock')>()), DEV_MOCK: false }));
vi.mock('../src/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/api')>()),
  api: { fleetHealth: async () => ({ rows: [] }) },
  teamApi: () => client,
}));

const app = MOCK_APPS[0]!;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const confirm = () => button('Delete app', container)!;
const open = async () => {
  await act(async () => root.render(<DeleteAppDialog teamId="T1" app={app} open onClose={() => {}} onDeleted={() => {}} />));
  await act(async () => typeInto(container.querySelector('wa-input')!, app.name));
};

it('holds the confirm until the forecast is read, then names the address', async () => {
  let answer!: (v: unknown) => void;
  client.getKeptAddressLimit.mockReturnValue(new Promise((r) => { answer = r; }));
  await open();
  expect(disabled(confirm())).toBe(true);
  await act(async () => answer({ kept: 20, limit: 20, releases: ['oldest.example.com'] }));
  expect(client.getKeptAddressLimit).toHaveBeenCalledWith({ archiving: app.app_scope_id });
  expect(container.textContent).toContain('the address kept longest is released');
  expect(container.textContent).toContain('oldest.example.com');
  expect(disabled(confirm())).toBe(false);
});

it('a forecast that cannot be read says so and does not stop the delete', async () => {
  client.getKeptAddressLimit.mockRejectedValue(new Error('down'));
  await open();
  expect(container.textContent).toContain('could not be read; you are told afterwards');
  expect(disabled(confirm())).toBe(false);
});

it('the team delete asks about every app at once and names what goes', async () => {
  const Team = () => <TeamDeleteReleases forecast={useTeamDeleteForecast('T1', true)} />;
  client.listApps.mockResolvedValue({ entries: [{ app_scope_id: 'A' }, { app_scope_id: 'B' }], nextCursor: null });
  client.getKeptAddressLimit.mockResolvedValue({ kept: 19, limit: 20, releases: ['oldest.example.com'] });
  await act(async () => root.render(<Team />));
  expect(client.getKeptAddressLimit).toHaveBeenLastCalledWith({ archiving: 'A,B' });
  expect(container.textContent).toContain('1 of its addresses is released at once, since at most 20 stay reserved');
  expect(container.textContent).toContain('oldest.example.com');
});
