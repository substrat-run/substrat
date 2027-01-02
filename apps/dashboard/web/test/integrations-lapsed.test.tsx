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

it('says what a connection waits for a person to do, in place of the error', async () => {
  const waits = { ...lapsed, lapsed: false, waitsFor: { code: 'approval-needed', since: new Date(Date.now() - 3_600_000).toISOString() } };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) =>
    String(input) === '/api/teams/team-a/integrations'
      ? Response.json({ providers: [{
          provider: 'acme.crm', name: 'Acme CRM', description: 'CRM', monogram: 'AC', fields: [],
          connectFlow: null, multiAccount: false, sendsMail: false, connectTargets: [],
          connections: [{ ...waits, vertical: 'acme/sales', apps: [{ scopeId: 'app-a', name: 'Sales desk', hostname: null }], sweepRuns: [] }],
        }] })
      : Response.json({ error: 'unexpected' }, { status: 500 })));
  await act(async () => root.render(<Integrations teamId="team-a" />));

  expect(container.textContent).toContain('Waits for a person');
  expect(container.textContent).toContain('Approve the access at Acme CRM, then press Test connection.');
  expect(container.textContent).not.toContain('Last error');
});

it("says an app connector's state is nearly full, how full and of which limit, before the limit stops it", async () => {
  const near = { ...lapsed, status: 'active', lastError: null, lastErrorAt: null, lapsed: false, stateUsage: { limit: 'keys', percent: 91, owner: 'app' } };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) =>
    String(input) === '/api/teams/team-a/integrations'
      ? Response.json({ providers: [{
          provider: 'acme.crm', name: 'Acme CRM', description: 'CRM', monogram: 'AC', fields: [],
          connectFlow: null, multiAccount: false, sendsMail: false, connectTargets: [],
          connections: [{ ...near, vertical: 'acme/sales', apps: [{ scopeId: 'app-a', name: 'Sales desk', hostname: null }], sweepRuns: [] }],
        }] })
      : Response.json({ error: 'unexpected' }, { status: 500 })));
  await act(async () => root.render(<Integrations teamId="team-a" />));

  expect(container.textContent).toContain('Connector state nearly full: 91% of its 2,000 state entries, for one app');
});

it("starts the team's own sign-in again, says why when it could not, and says how it ended on the way back", async () => {
  let answer = () => Response.json({ url: 'https://cp.example/connect-oauth/start?token=t' });
  const asked: unknown[] = [];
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
      asked.push(JSON.parse(String(init?.body)));
      return answer();
    }
    return Response.json({ error: `unexpected ${path}` }, { status: 500 });
  }));
  const assign = vi.fn();
  const at = (search: string) => vi.stubGlobal('location', { ...window.location, href: `http://localhost/acme-x1/integrations${search}`, pathname: '/acme-x1/integrations', assign });
  const replaced = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
  at('');
  await act(async () => root.render(<Integrations key="start" teamId="team-a" />));
  expect(container.textContent).toContain('The sign-in to Acme CRM has ended. Nothing that was fetched is lost; sign in again with the same account.');
  const press = () => act(async () => buttons(container).find((b) => b.textContent?.trim() === 'Reconnect')!.click());

  answer = () => Response.json({ title: 'Conflict', status: 409, detail: 'used by no running install' }, { status: 409 });
  await press();
  expect(container.textContent).toContain('used by no running install');
  expect(assign).not.toHaveBeenCalled();

  answer = () => Response.json({ url: 'https://cp.example/connect-oauth/start?token=t' });
  await press();
  expect(asked.at(-1)).toEqual({ returnPath: '/acme-x1/integrations' });
  expect(assign).toHaveBeenCalledWith('https://cp.example/connect-oauth/start?token=t');

  for (const [search, said] of [
    ['?error=oauth_declined', 'The sign-in was not approved, so nothing was changed. Press Reconnect to try again.'],
    ['?error=oauth_new_reason', 'The sign-in did not finish, so nothing was changed.'],
    ['?connected=1&account=acct-1', 'Signed in again. The connection is renewed.'],
  ] as const) {
    at(search);
    await act(async () => root.render(<Integrations key={search} teamId="team-a" />));
    expect(container.textContent).toContain(said);
    expect(replaced).toHaveBeenLastCalledWith(null, '', '/acme-x1/integrations');
  }
  replaced.mockRestore();
});
