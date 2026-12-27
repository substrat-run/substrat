import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppIntegrations } from '../src/views/Integrations';
import type { AppRow } from '../src/lib/api';
import { buttons } from './wa';

/**
 * #4315: a provider the app connects in its spaces. Only a connector that declares so loses the card's
 * Connect; a list the dashboard inferred from another space's connection comes under the card, which keeps
 * the Connect the app may still need. Neither offers an action on another space's row.
 */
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
  vi.unstubAllGlobals();
});

async function render(declared: boolean) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === '/api/teams/team-a/apps/app-a/integrations') {
      return Response.json({ providers: [{
        provider: 'acme.filestore', name: 'File store', description: 'Files', monogram: 'F', fields: [{ key: 'token', label: 'Token', secret: true }],
        connectFlow: null, multiAccount: false, sendsMail: false, takesPayments: false, required: true, connection: null, connections: [],
        // A manager is told mode, state and the archived count; a reader the names alone.
        perSpace: declared
          ? { declared, details: true, more: 0, archived: 2, rows: [{ scopeId: 'north', scopeName: 'North', mode: 'read-write', state: 'usable', account: 'acct-1', folder: null }] }
          : { declared, details: false, more: 0, rows: [{ scopeId: 'north', scopeName: 'North' }] },
      }] });
    }
    if (path === '/api/teams/team-a/apps/app-a/mail-in') return Response.json({ address: null, landing: null, receiving: true });
    return Response.json({ error: `unexpected ${path}` }, { status: 500 });
  }));
  await act(async () => root.render(<AppIntegrations teamId="team-a" app={{ app_scope_id: 'app-a' } as AppRow} />));
  await act(async () => undefined);
}

const labels = () => buttons(container).map((b) => b.textContent?.trim());

it('lists the spaces in place of Connect when the connector declares it, and names no archived space', async () => {
  await render(true);
  expect(container.textContent).toContain('Connected and managed inside the app, per space.');
  expect(container.textContent).toContain('North');
  expect(container.textContent).toContain('2 archived spaces not shown');
  expect(container.textContent).not.toContain('Not connected');
  expect(container.textContent).not.toContain('Required by this app');
  expect(labels()).not.toContain('Connect');
});

it('keeps the card, its Connect and its required line, with the spaces under it, when the list is inferred', async () => {
  await render(false);
  expect(container.textContent).toContain('North');
  expect(container.textContent).not.toContain('Usable');
  expect(container.textContent).toContain('Not connected');
  expect(container.textContent).toContain('Required by this app');
  expect(labels()).toContain('Connect');
});
