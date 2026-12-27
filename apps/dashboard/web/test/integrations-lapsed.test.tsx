import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppIntegrations, Integrations } from '../src/views/Integrations';
import type { AppRow } from '../src/lib/api';
import { buttons } from './wa';

/**
 * #4806: the provider ended the grant a consent round made for an app's own connector. The plane
 * keeps the connection, its bindings and what it fetched, and a new round for the same account
 * renews it in place, so the page says that and sends the person to the app, where the round
 * starts. It offers no reconnect of its own: the dashboard cannot start that round.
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

const lapsed = {
  id: 'conn-1', label: 'Acme CRM — sales', status: 'error', externalAccountRef: 'acct-1', ownerScopeId: 'app-a',
  expiresAt: null, lastOkAt: '2026-11-17T10:00:00.000Z', createdAt: '2026-10-01T10:00:00.000Z',
  lastError: 'the grant at the provider has lapsed', lastErrorAt: '2026-11-18T10:00:00.000Z', lapsed: true,
};

it("says the sign-in ended and links to the app's own address, with no reconnect button", async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === '/api/teams/team-a/apps/app-a/integrations') {
      return Response.json({ providers: [{
        provider: 'acme.crm', name: 'Acme CRM', description: 'CRM', monogram: 'AC', fields: [],
        connectFlow: 'redirect', multiAccount: false, required: true, connection: lapsed, connections: [lapsed],
      }] });
    }
    return Response.json({ error: `unexpected ${path}` }, { status: 500 });
  }));
  await act(async () => root.render(
    <AppIntegrations teamId="team-a" app={{ app_scope_id: 'app-a', name: 'Sales desk', hostname: 'sales.example.com' } as AppRow} />,
  ));

  expect(container.textContent).toContain('The sign-in to Acme CRM has ended. Nothing that was fetched is lost; connect it again from Sales desk, with the same account.');
  expect(container.querySelector('a[href="https://sales.example.com/"]')?.textContent).toBe('Sales desk');
  // The stored reason is the plane's wording; the person reads the line above instead.
  expect(container.textContent).not.toContain('has lapsed');
  const labels = buttons(container).map((b) => b.textContent?.trim());
  expect(labels).not.toEqual(expect.arrayContaining(['Re-consent']));
  expect(labels).not.toEqual(expect.arrayContaining(['Rotate']));
});

it('names the app on the team page when the dashboard has no address for it', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === '/api/teams/team-a/integrations') {
      return Response.json({ providers: [{
        provider: 'acme.crm', name: 'Acme CRM', description: 'CRM', monogram: 'AC', fields: [],
        connectFlow: null, multiAccount: false, sendsMail: false, connectTargets: [],
        connections: [{ ...lapsed, vertical: 'acme/sales', apps: [{ scopeId: 'app-a', name: 'Sales desk', hostname: null }], sweepRuns: [] }],
      }] });
    }
    return Response.json({ error: `unexpected ${path}` }, { status: 500 });
  }));
  await act(async () => root.render(<Integrations teamId="team-a" />));

  expect(container.textContent).toContain('The sign-in to Acme CRM has ended. Nothing that was fetched is lost; connect it again from Sales desk, with the same account.');
  expect(container.querySelector('a[href^="https://"]')).toBeNull();
});
