import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Integrations } from '../src/views/Integrations';
import { button, buttons } from './wa';

/**
 * D-99: the share list under a team connection. The holder alone is offered an add (`canShare` from the
 * dashboard's door, which compares the signed-in person with who connected it); anyone else sees the list
 * and may take an app off it, after being told the app loses the connection at once and keeps what it landed.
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

const BASE = '/api/teams/team-a/integrations/connections/conn-s/shares';

function stubPlane(canShare: boolean) {
  const requests: string[] = [];
  let shares = [{ scopeId: 'app-b', name: 'Books B', sharedAt: '2026-12-20T10:00:00.000Z' }];
  let candidates = canShare ? [{ scopeId: 'app-c', name: 'Books C' }] : [];
  const view = () => ({ shares, candidates, canShare });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    requests.push(`${method} ${path}`);
    if (path === '/api/teams/team-a/integrations') {
      return Response.json({ providers: [{
        provider: 'scrive', name: 'Scrive', description: 'E-signing.', monogram: 'Sc', fields: [{ key: 'k', label: 'K', secret: true }],
        connectFlow: null, multiAccount: false, sendsMail: false,
        connections: [{
          id: 'conn-s', label: 'Scrive main', status: 'active', externalAccountRef: null, ownerScopeId: null,
          expiresAt: null, lastOkAt: null, lastError: null, lastErrorAt: null, createdAt: '2026-11-01T09:00:00.000Z',
          vertical: 'acme/books', apps: [{ scopeId: 'app-a', name: 'Books' }], sweepRuns: [],
        }],
        connectTargets: [],
      }] });
    }
    if (path === BASE && method === 'GET') return Response.json(view());
    if (path === `${BASE}/app-c` && method === 'PUT') {
      shares = [...shares, { scopeId: 'app-c', name: 'Books C', sharedAt: '2026-12-27T10:00:00.000Z' }];
      candidates = [];
      return Response.json(view());
    }
    if (path === `${BASE}/app-b` && method === 'DELETE') {
      shares = [];
      return Response.json(view());
    }
    return Response.json({ error: `unexpected ${method} ${path}` }, { status: 500 });
  }));
  return requests;
}

async function openShares() {
  await act(async () => root.render(<Integrations teamId="team-a" />));
  await act(async () => button('Shared apps', container)!.click());
}

it('offers the holder the apps it could be shared with, and shares one', async () => {
  const requests = stubPlane(true);
  await openShares();
  expect(container.textContent).toContain('Books B');
  await act(async () => button('Share with Books C', container)!.click());
  expect(requests).toContain(`PUT ${BASE}/app-c`);
  expect(container.textContent).toContain('Books C');
  expect(button('Share with Books C', container)).toBeUndefined();
});

it('offers anyone else no add, and says what a removal does before it ends the use', async () => {
  const requests = stubPlane(false);
  await openShares();
  expect(buttons(container).some((b) => b.textContent?.trim().startsWith('Share with'))).toBe(false);
  await act(async () => button('Remove', container)!.click());
  const dialog = container.querySelector('wa-dialog')!;
  expect(dialog.textContent).toContain('Books B loses Scrive main at once');
  expect(dialog.textContent).toContain('What it has already landed stays');
  // Nothing is asked until it is confirmed.
  expect(requests.some((r) => r.startsWith('DELETE'))).toBe(false);
  await act(async () => buttons(dialog).find((b) => b.textContent?.trim() === 'Remove')!.click());
  expect(requests).toContain(`DELETE ${BASE}/app-b`);
  expect(container.textContent).toContain('No other app uses this connection.');
});
