import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { teamApi, type AppDeployments, type AppRow, type Deployment } from '../src/lib/api';
import { goLive } from '../src/lib/live';
import { MOCK_APP_DEPLOYMENTS } from '../src/lib/mock-deployments';
import { installsOf, ownedVerticalOf, uninstalledVerticals } from '../src/lib/app-objects';
import { Deployments } from '../src/views/AppDetail';
import { settle } from './settle';
import { buttons } from './wa';

/**
 * D-83 step 1 (#3530): an app and its installs are one object. The Deployments tab is where
 * the two readers part: the team that pushes the app sees its versions and promotes them;
 * a team that installed somebody else's listed app sees its own install and nothing of the
 * publisher's. Both are held here against the whole tab.
 */

// Every team read the tab and its panels make stays in flight unless a case answers it, so
// nothing settles into text an assertion could trip on.
const client = vi.hoisted(() => ({ getAppDeployments: vi.fn(), listAppBookmarks: vi.fn(), listAppMigrations: vi.fn(), getAppReleaseComparison: vi.fn() }));
vi.mock('../src/lib/api', async (importOriginal) => {
  const pending = new Proxy(client as Record<string, unknown>, {
    get: (t, key) => (key === 'then' ? undefined : key in t ? t[key as string] : () => new Promise(() => {})),
  });
  return { ...(await importOriginal<typeof import('../src/lib/api')>()), teamApi: () => pending };
});

const V200 = '01J2Q8Z3V9K4W7X2M5N6P7V200';
const V300 = '01J2Q8Z3V9K4W7X2M5N6P7V300';
const V050 = '01J2Q8Z3V9K4W7X2M5N6P7V050';
const app = { app_scope_id: 'S1', name: 'Acme HR', vertical_slug: 'acme/helpdesk', status: 'active' } as AppRow;
// The helpdesk: this install runs 0.2.0, prod is on 0.3.0, 0.4.0-beta.7 and 0.1.0 are pending.
const owned: AppDeployments = MOCK_APP_DEPLOYMENTS;
// The same read as the worker answers it to a team that installed the app from the catalog:
// the publisher's versions are in it, and the tab must draw none of them.
const installed: AppDeployments = { ...MOCK_APP_DEPLOYMENTS, slug: 'protocol', displaySlug: 'protocol', owned: false, listed: true };

describe('the Deployments tab, by who reads it', () => {
  let container: HTMLDivElement, root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    goLive(teamApi('T1'));
    client.listAppBookmarks.mockResolvedValue([]);
    client.listAppMigrations.mockResolvedValue({ available: true, migrations: [] });
    client.getAppReleaseComparison.mockReturnValue(new Promise(() => {}));
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  const render = async (dep: AppDeployments, props: Partial<Parameters<typeof Deployments>[0]> = {}) => {
    client.getAppDeployments.mockResolvedValue(dep);
    await act(async () => root.render(<Deployments teamId="T1" app={app} canManageApp {...props} />));
    await settle();
  };
  const labelled = (text: string) => buttons(container).filter((b) => b.textContent?.trim() === text);

  it('the owner sees every version and promotes one to prod from the tab', async () => {
    const onPromote = vi.fn(async () => {});
    await render(owned, { ownedVertical: owned as Deployment, onPromote });
    for (const v of owned.versions) expect(container.textContent).toContain(v.version);
    expect(container.textContent).toContain('pending');
    // Admitted releases not on prod: 0.2.0 and 0.0.5 (0.3.0 is prod; 0.1.0 is pending). The
    // admitted 0.4.0-beta.7 is a prerelease, and production is never offered one.
    expect(labelled('→ prod')).toHaveLength(2);
    expect(container.textContent).toContain('Go-live history');
    await act(async () => labelled('→ prod')[1]!.click());
    expect(onPromote).toHaveBeenCalledWith(V050);
  });

  it('a team that installed a listed app sees its own install and nothing of the publisher’s', async () => {
    await render(installed, { onPromote: vi.fn(async () => {}) });
    const text = container.textContent ?? '';
    // Its own install: what it runs, and the update its publisher put in production.
    expect(text).toContain('0.2.0');
    expect(labelled('Update this app')).toHaveLength(1);
    expect(text).toContain('Schema history');
    // Nothing of the publisher's: their other pushes, admission, channels, releases, history.
    for (const v of installed.versions.filter((x) => x.id !== V200 && x.id !== V300)) expect(text).not.toContain(v.version);
    for (const word of ['pending', 'Admission', 'Channels', 'Releases', 'Go-live history', 'Every install of this app']) expect(text).not.toContain(word);
    for (const action of ['→ prod', 'Promote to prod', 'Bind']) expect(labelled(action)).toHaveLength(0);
  });

  it('a newer push waiting for prod is the owner’s to promote, and is not shown to an installer', async () => {
    // The install runs prod (0.3.0), so there is no update, and 0.4.0 is admitted above it:
    // a release waiting for prod, which is a fact about the publisher's pushes.
    const waiting = (d: AppDeployments): AppDeployments => ({
      ...d,
      boundVersionId: V300,
      versions: d.versions.map((v) => (v.version === '0.4.0-beta.7' ? { ...v, version: '0.4.0' } : v)),
    });
    const onPromote = vi.fn(async () => {});
    await render(waiting(owned), { ownedVertical: owned as Deployment, onPromote });
    expect(labelled('Promote to prod')).toHaveLength(1);
    act(() => root.unmount());
    root = createRoot(container);
    await render(waiting(installed), { onPromote });
    expect(labelled('Promote to prod')).toHaveLength(0);
    expect(container.textContent).not.toContain('0.4.0');
  });
});

describe('the joins that make an app one object', () => {
  const d = (slug: string) => ({ slug }) as Deployment;
  const a = (scope: string, slug: string) => ({ app_scope_id: scope, vertical_slug: slug }) as AppRow;
  it('pairs an install with the vertical the team owns, and lists the owned ones installed nowhere here', () => {
    const deployments = [d('acme/helpdesk'), d('acme/reports')];
    const apps = [a('S1', 'acme/helpdesk'), a('S2', 'protocol'), a('S3', 'acme/helpdesk')];
    expect(ownedVerticalOf(apps[0]!, deployments)?.slug).toBe('acme/helpdesk');
    // Somebody else's listed app joins nothing: its page carries nothing of the publisher's.
    expect(ownedVerticalOf(apps[1]!, deployments)).toBeUndefined();
    expect(installsOf('acme/helpdesk', apps).map((x) => x.app_scope_id)).toEqual(['S1', 'S3']);
    expect(uninstalledVerticals(apps, deployments).map((x) => x.slug)).toEqual(['acme/reports']);
  });
});
