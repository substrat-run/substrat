import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppIntegrations, Integrations } from '../src/views/Integrations';
import type { AppRow } from '../src/lib/api';
import { button } from './wa';

/** A connection that takes payments is disconnected with its checkouts, so both dialogs say to wait for them first. */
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

const NOTE = 'Wait until no checkout says opened, open or processing; Details lists each one with its status.';
const connection = {
  id: 'conn-1', label: 'Acme pay', status: 'active', externalAccountRef: null, ownerScopeId: null,
  expiresAt: null, lastOkAt: null, lastError: null, lastErrorAt: null, createdAt: '2026-11-01T09:00:00.000Z',
};
const provider = (takesPayments: boolean) => ({
  provider: 'pay', name: 'Pay', description: 'Payments.', monogram: 'Pa', fields: [{ key: 'k', label: 'K', secret: true }],
  connectFlow: null, multiAccount: takesPayments, sendsMail: false, takesPayments,
});

/** The text of the dialog the page's Disconnect opens. */
async function asked(path: string, answer: object, page: React.ReactNode): Promise<string> {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) =>
    String(input) === path ? Response.json({ providers: [answer] }) : Response.json({ error: 'unexpected' }, { status: 500 })));
  await act(async () => root.render(page));
  await act(async () => button('Disconnect', container)!.click());
  return [...container.querySelectorAll('wa-dialog')].map((d) => d.textContent).join(' ');
}

it.each([[true], [false]])("the app's own dialog, for a provider that takes payments: %s", async (pays) => {
  const text = await asked(
    '/api/teams/team-a/apps/app-a/integrations',
    { ...provider(pays), required: false, connection, connections: [connection] },
    <AppIntegrations teamId="team-a" app={{ app_scope_id: 'app-a', name: 'Shop', hostname: null } as AppRow} />,
  );
  expect(text).toMatch(/the stored credential is deleted/i);
  expect(text.includes(NOTE)).toBe(pays);
});

it.each([
  ['takes payments', true, [{ scopeId: 'app-a', name: 'Shop' }], true],
  ['takes payments, with no app left to hear of one', true, [], false],
  ['takes none', false, [{ scopeId: 'app-a', name: 'Shop' }], false],
])("the team page's dialog, for a provider that %s", async (_, pays, apps, said) => {
  const text = await asked(
    '/api/teams/team-a/integrations',
    { ...provider(pays), connections: [{ ...connection, vertical: 'acme/shop', apps, sweepRuns: [] }], connectTargets: [] },
    <Integrations teamId="team-a" />,
  );
  expect(text).toContain('The stored Pay credential is deleted');
  expect(text.includes(NOTE)).toBe(said);
});
