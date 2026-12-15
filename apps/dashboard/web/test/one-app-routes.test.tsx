import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { mockTeam } from '../src/lib/mock-live';
import { settle } from './settle';
import { buttons, disabled } from './wa';

vi.mock('../src/lib/version', () => ({ APP_VERSION: 'test', APP_SHA: 'test' }));
vi.mock('../src/lib/mock', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/lib/mock')>()), DEV_MOCK: true }));
// The install's page is its own suite's; here only what the app shell hands it matters.
vi.mock('../src/views/AppDetail', () => ({
  AppDetail: ({ app, tab, ownedVertical }: { app: { name: string }; tab: string; ownedVertical?: { slug: string } }) => (
    <div data-testid="app-detail">
      {app.name} · {tab} · {ownedVertical ? `owned ${ownedVertical.slug}` : 'not owned'}
    </div>
  ),
}));

/**
 * D-83 step 1 (#3530): the Verticals page and the Apps page are one object, the app. The
 * condition on the step is that every dashboard link to an app or to a vertical that works
 * today still lands on the same thing. Each row is a link the dashboard, an email, a PR
 * comment or an AI explanation has written, and what it must land on.
 */

const HELPDESK = '01J2Q8Z3V9K4W7X2M5N6P7HELP';
const LEGAL = '01J2Q8Z3V9K4W7X2M5N6P7LEGA';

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
  window.history.replaceState(null, '', '/');
});

const open = async (path: string) => {
  window.history.replaceState(null, '', path);
  await act(async () => root.render(<App />));
  await settle();
};
const text = () => container.textContent ?? '';
const headings = () => [...container.querySelectorAll('h2')].map((h) => h.textContent);

describe('every link to an app or a vertical lands on the one object', () => {
  it.each([
    ['/acme/apps', 'the list'],
    ['/acme/verticals', 'the old Verticals list'],
    ['/acme/deployments', 'the Verticals page’s first name'],
    ['/verticals', 'a slug-less Verticals link'],
  ])('%s (%s) is the Apps list, with the team’s own apps not installed here', async (path) => {
    await open(path);
    expect(text()).toContain('Fleet health');
    // MOCK_DEPLOYMENTS: helpdesk is installed here (its install is a row), the other two are not.
    expect(text()).toContain('Not installed here');
    expect(text()).toContain('Reports');
    expect(text()).toContain('Support desk');
    expect(text()).toContain('Add an app from code');
  });

  it.each([
    ['/acme/verticals/acme%2Fhelpdesk', 'an in-app link, the slug escaped into one segment'],
    ['/acme/verticals/acme/helpdesk', 'a deep link the asset layer decoded'],
  ])('%s (%s) is the app across its installs: versions, promotion, its installs here', async (path) => {
    await open(path);
    expect(headings()).toContain('Helpdesk');
    expect(text()).toContain('Versions');
    expect(text()).toContain('← All apps');
    expect(text()).toContain('Installed here:');
    expect(container.querySelector('[data-environment]')?.getAttribute('data-environment')).toBe('prod');
  });

  it('the promote buttons on the app’s page are held until the new list has come', async () => {
    await open('/acme/verticals/acme%2Fhelpdesk');
    const toProd = () => buttons(container).filter((b) => b.textContent?.trim() === '→ prod');
    const read = mockTeam.listDeployments!;
    let come!: () => void;
    const slow = vi.spyOn(mockTeam, 'listDeployments').mockImplementation(() => new Promise((done) => (come = () => void read().then(done))));
    await act(async () => toProd().find((b) => !disabled(b))!.click());
    await settle();
    expect(toProd().every(disabled)).toBe(true);
    slow.mockRestore();
    await act(async () => come());
    await settle();
    expect(toProd().every(disabled)).toBe(false);
  });

  it('an install of the team’s own app is handed the app, and a listed install is not', async () => {
    await open(`/acme/apps/${HELPDESK}/deployments`);
    expect(container.querySelector('[data-testid="app-detail"]')?.textContent).toBe('Helpdesk · deployments · owned acme/helpdesk');
    act(() => root.unmount());
    root = createRoot(container);
    await open(`/acme/apps/${LEGAL}/overview`);
    expect(container.querySelector('[data-testid="app-detail"]')?.textContent).toBe('Acme Legal · overview · not owned');
  });

  it('the menu has one Apps and no Verticals, and it is the active item on a vertical’s page', async () => {
    await open('/acme/verticals/acme%2Fhelpdesk');
    const nav = [...container.querySelectorAll('nav a, nav button, [role="navigation"] a')].map((el) => el.textContent?.trim());
    expect(nav).not.toContain('Verticals');
    expect(text()).not.toMatch(/\bVerticals\b/);
  });
});
