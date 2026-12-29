import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppHealthRow, AppRow } from '../src/lib/api';
import { PluginsOverview, PluginsSettings } from '../src/views/AppPlugins';
import { button, check, disabled, type } from './wa';

const plugin = { scopeId: 'S2', name: 'Helpdesk', vertical: 'acme/helpdesk', state: 'ok', reason: 'Swept.', setup: null, hostScopeId: 'S1' } as AppHealthRow;
const installed = { id: '6', app_scope_id: 'S2', vertical_slug: 'acme/helpdesk', name: 'Helpdesk', status: 'active', hostname: 'help.example.com' } as AppRow;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('lists a host’s plugins on its Overview with a way to manage them, and draws nothing for none (#3614)', async () => {
  await act(async () => root.render(<PluginsOverview hostScopeId="S1" plugins={[plugin]} apps={[installed]} />));
  expect(container.textContent).toContain('Helpdesk');
  expect(container.textContent).toContain('help.example.com');
  expect([...container.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
    expect.stringContaining('/apps/S1/settings/plugins'),
    expect.stringContaining('/apps/S2'),
  ]);
  await act(async () => root.render(<PluginsOverview hostScopeId="S1" plugins={[]} apps={[]} />));
  expect(container.textContent).toBe('');
});

it('does not call a plugin list it could not read empty (#3614)', async () => {
  await act(async () => root.render(<PluginsSettings teamId="T" plugins={null} apps={[]} onDelete={() => {}} />));
  expect(container.textContent).toContain('The plugins could not be read.');
  expect(container.textContent).not.toContain('no plugins');
});

it('deletes a plugin from its host’s Settings only once its export was offered (#3614)', async () => {
  const onDelete = vi.fn(async () => undefined);
  await act(async () => root.render(<PluginsSettings teamId="T" plugins={[plugin]} apps={[installed]} onDelete={onDelete} />));
  await act(async () => button('Delete…')!.click());
  expect(document.body.textContent).toContain('Helpdesk is a plugin');
  const confirm = () => button('Delete app')!;
  await act(async () => type(document.querySelector('wa-input[label="Type the app name to confirm"]')!, 'Helpdesk'));
  expect(disabled(confirm())).toBe(true);
  await act(async () => check(document.querySelector('wa-checkbox')!, true));
  expect(disabled(confirm())).toBe(false);
  await act(async () => confirm().click());
  expect(onDelete).toHaveBeenCalledWith(installed, { exportOffered: true });
});
