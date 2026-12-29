import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppIntegrations, Integrations } from '../src/views/Integrations';
import type { AppRow } from '../src/lib/api';
import { buttons } from './wa';

/**
 * #4806: the provider ended the grant a consent round made for an app's own connector. The plane
 * keeps the connection, its bindings and what it fetched, and a new round for the same account
 * renews it in place, so the page says that. An app's own connection is renewed in that app, so the
 * page sends the person there; the team's is started again from the page.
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

it("starts the team's own sign-in again in a tab of its own, and says why when it could not", async () => {
  let answer = () => Response.json({ url: 'https://cp.example/connect-oauth/start?token=t' });
  const asked: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path === '/api/teams/team-a/integrations') {
      return Response.json({ providers: [{
        provider: 'acme.crm', name: 'Acme CRM', description: 'CRM', monogram: 'AC', fields: [],
        connectFlow: null, multiAccount: false, sendsMail: false, connectTargets: [],
        connections: [{ ...lapsed, ownerScopeId: null, vertical: 'acme/sales', apps: [{ scopeId: 'app-a', name: 'Sales desk', hostname: null }], sweepRuns: [] }],
      }] });
    }
    if (path === '/api/teams/team-a/integrations/connections/conn-1/reconnect') {
      asked.push(init?.method ?? 'GET');
      return answer();
    }
    return Response.json({ error: `unexpected ${path}` }, { status: 500 });
  }));
  const tab = { opener: window as unknown, location: { href: '' }, close: vi.fn() };
  vi.stubGlobal('open', vi.fn(() => tab));
  await act(async () => root.render(<Integrations teamId="team-a" />));

  expect(container.textContent).toContain('The sign-in to Acme CRM has ended. Nothing that was fetched is lost; sign in again with the same account.');
  const press = () => act(async () => buttons(container).find((b) => b.textContent?.trim() === 'Reconnect')!.click());
  await press();
  expect(asked).toEqual(['POST']);
  expect(tab.location.href).toBe('https://cp.example/connect-oauth/start?token=t');
  expect(tab.opener).toBeNull();
  expect(container.textContent).toContain('Finish in the tab that opened');

  answer = () => Response.json({ title: 'Conflict', status: 409, detail: 'no running app uses this connection' }, { status: 409 });
  await press();
  expect(tab.close).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain('no running app uses this connection');
});
