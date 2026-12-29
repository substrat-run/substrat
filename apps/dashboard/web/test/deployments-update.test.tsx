import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type AppDeployments, type AppRow } from '../src/lib/api';
import { goLive } from '../src/lib/live';
import { MOCK_APP_DEPLOYMENTS } from '../src/lib/mock-deployments';
import { shortDate } from '../src/lib/format';
import { updatePlacement } from '../src/lib/release-ledger';
import { Deployments } from '../src/views/AppDetail';
import { settle } from './settle';
import { buttons } from './wa';

// The team client the cards reach through `teamApi(teamId)` (#2170); the wire is `deployments-client.test.ts`.
const client = vi.hoisted(() => ({
  getAppDeployments: vi.fn(),
  getDeploymentReleases: vi.fn(),
  listChannelHistory: vi.fn(),
  getPromotionReview: vi.fn(),
  listAppBookmarks: vi.fn(),
  getAppReleaseComparison: vi.fn(),
  listAppMigrations: vi.fn(),
  getAppReleaseNotice: vi.fn(),
  getAppMoveReview: vi.fn(),
  moveInstalledAppMajor: vi.fn(),
}));
vi.mock('../src/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/api')>()),
  teamApi: () => client,
}));

/**
 * The Update action is the one action on the Deployments tab (#1767). It moved from the
 * Running bar into the comparison card's header, so where it renders — and that it
 * renders exactly once — is held here against the whole tab, not only the card.
 */

const V300 = '01J2Q8Z3V9K4W7X2M5N6P7V300';
const V400 = '01J2Q8Z3V9K4W7X2M5N6P7V400';
const app = { app_scope_id: 'S1', name: 'Acme HR', vertical_slug: 'acme/helpdesk', status: 'active' } as AppRow;
// The app's own team promotes from this tab (#3530): the app page hands it the promote.
const promote = async () => {};
// The mock's 0.4.0-beta.7 is a prerelease, which production is never offered; the same push
// labelled as a release is what a promotion waits on.
const RELEASED: AppDeployments = {
  ...MOCK_APP_DEPLOYMENTS,
  versions: MOCK_APP_DEPLOYMENTS.versions.map((v) => (v.id === V400 ? { ...v, version: '0.4.0' } : v)),
};

describe('updatePlacement', () => {
  it('puts Update in the card, the Running bar when prod is off the page, or nowhere', () => {
    expect(updatePlacement(true, true)).toBe('card');
    expect(updatePlacement(true, false)).toBe('bar');
    expect(updatePlacement(false, true)).toBeNull();
    expect(updatePlacement(false, false)).toBeNull();
  });
});

describe('Deployments tab — the Update action', () => {
  let container: HTMLDivElement, root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    goLive(client as never, { retryAfterMs: 0 });
    // Every secondary read fails: the Update action must not depend on any of them.
    const refuse = () => Promise.reject(new Error('not served'));
    client.listAppBookmarks.mockImplementation(refuse);
    client.getDeploymentReleases.mockImplementation(refuse);
    client.listChannelHistory.mockImplementation(refuse);
    client.getAppReleaseComparison.mockImplementation(refuse);
    vi.spyOn(api, 'appPermissions').mockImplementation(refuse);
    vi.spyOn(api, 'appModel').mockImplementation(refuse);
    client.listAppMigrations.mockImplementation(refuse);
    client.getPromotionReview.mockImplementation(refuse);
    client.getAppReleaseNotice.mockImplementation(refuse);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  const render = async (dep: AppDeployments, canManageApp = true) => {
    client.getAppDeployments.mockResolvedValue(dep);
    await act(async () => root.render(<Deployments teamId="T1" app={app} canManageApp={canManageApp} onPromote={promote} />));
    await settle();
  };
  const updateButtons = () => buttons(container).filter((b) => /^Update (this app|to latest)$/.test(b.textContent ?? ''));
  const comparisonHeader = () => [...container.querySelectorAll('span')].find((s) => s.textContent === 'Release comparison')!.parentElement!;
  const runningBar = () => [...container.querySelectorAll('div')].find((d) => d.firstElementChild?.textContent === 'Running')!;

  it('(e) on an earlier major (K-65, #3539 part 3): no Update to the newer major; the notice offers the move', async () => {
    client.getAppReleaseNotice.mockResolvedValue({
      running: { versionId: V300, version: '1.0.0', major: 1 },
      update: null,
      newerMajor: { versionId: V400, version: '2.0.0', major: 2, endsAt: '2027-03-01T00:00:00.000Z' },
      retirement: null,
    });
    // The same tab as (a), where prod is ahead of the app and an Update is offered.
    await render({ ...MOCK_APP_DEPLOYMENTS, versions: MOCK_APP_DEPLOYMENTS.versions.filter((v) => v.id !== V400) });
    expect(updateButtons()).toHaveLength(0);
    expect(buttons(container).filter((b) => b.textContent === 'Move to major 2')).toHaveLength(1);
    // A viewer is told, and offered nothing.
    await render({ ...MOCK_APP_DEPLOYMENTS, versions: MOCK_APP_DEPLOYMENTS.versions.filter((v) => v.id !== V400) }, false);
    expect(buttons(container).filter((b) => b.textContent === 'Move to major 2')).toHaveLength(0);
    expect(container.textContent).toContain('This app stays where it is until you move it');
  });

  it('(e2) the move to the newer major shows its install review first, and moves only on Move (D-84, #3614)', async () => {
    client.getAppReleaseNotice.mockResolvedValue({
      running: { versionId: V300, version: '1.0.0', major: 1 },
      update: null,
      newerMajor: { versionId: V400, version: '2.0.0', major: 2, endsAt: '2027-03-01T00:00:00.000Z' },
      retirement: null,
    });
    client.getAppMoveReview.mockResolvedValue({
      review: {
        versionId: V400, version: '2.0.0', major: 2, digest: 'd', ownerGrants: [{ key: 'note:read', description: 'Read notes' }],
        permissionsMd: [
          '## 1. Registry', '', '| Key | Description | Declared by | Reserved to a system principal |', '| --- | --- | --- | --- |',
          '| `note:read` | Read notes | `notes` | — |', '| `note:sweep` | Sweep notes | `notes` | yes |', '',
          '## 2. Roles', '', '| Role | Permissions |', '| --- | --- |', '| `member` | `note:read`, `note:write` |', '',
          '## 4. Entity-narrowed grant shapes', '', '| Entity type | Permissions granted per entity |', '| --- | --- |', '| `note` | `note:share` |', '',
        ].join('\n'),
        registry: [], outbound: ['files.example.com'],
        connectors: [{ name: 'Calendar', description: '', asks: [], readable: [], typedHost: false, detail: 'Calendar (acme.calendar)' }],
        publicReadMaxBytes: null, apps: [{ app: 'todo', people: false }], dependencies: ['dep-on-todo'], contracts: [{ name: 'exports', rows: ['note.created'] }],
        migrations: 2, unreadable: ['offers'],
      },
    });
    client.moveInstalledAppMajor.mockResolvedValue({ major: 2, version: '2.0.0', snapshot: null, alreadyOnMajor: false });
    await render({ ...MOCK_APP_DEPLOYMENTS, versions: MOCK_APP_DEPLOYMENTS.versions.filter((v) => v.id !== V400) });
    await act(async () => buttons(container).find((b) => b.textContent === 'Move to major 2')!.click());
    await settle();
    expect(client.getAppMoveReview).toHaveBeenCalledWith({ scopeId: 'S1' });
    const shown = document.body.textContent ?? '';
    for (const fact of ['What 2.0.0 asks of this team', 'note:read, note:write', 'files.example.com', 'acme.calendar', 'todo', 'note:share', 'dep-on-todo', 'note.created', 'offers', 'Read notes', 'Only the platform']) expect(shown).toContain(fact);
    expect(client.moveInstalledAppMajor).not.toHaveBeenCalled();
    await act(async () => buttons(document.body).find((b) => b.textContent === 'Move')!.click());
    await settle();
    // The move binds what was reviewed: the version and digest on the screen travel with it.
    expect(client.moveInstalledAppMajor).toHaveBeenCalledWith({ scopeId: 'S1', major: 2, review: { versionId: V400, digest: 'd' } });
  });

  it('(e3) a review that cannot be read allows no move (D-84, #3614)', async () => {
    client.getAppReleaseNotice.mockResolvedValue({
      running: { versionId: V300, version: '1.0.0', major: 1 },
      update: null,
      newerMajor: { versionId: V400, version: '2.0.0', major: 2, endsAt: '2027-03-01T00:00:00.000Z' },
      retirement: null,
    });
    client.getAppMoveReview.mockResolvedValue({ review: null });
    client.moveInstalledAppMajor.mockClear();
    await render({ ...MOCK_APP_DEPLOYMENTS, versions: MOCK_APP_DEPLOYMENTS.versions.filter((v) => v.id !== V400) });
    await act(async () => buttons(container).find((b) => b.textContent === 'Move to major 2')!.click());
    await settle();
    const move = buttons(document.body).find((b) => b.textContent === 'Move')!;
    await act(async () => move.click());
    await settle();
    expect(client.moveInstalledAppMajor).not.toHaveBeenCalled();
  });

  it('(f) within its major (K-65): the update that landed is told, badged and dated, with nothing to approve', async () => {
    client.getAppReleaseNotice.mockResolvedValue({
      running: { versionId: V400, version: '1.1.0', major: 1 },
      update: { from: { versionId: V300, version: '1.0.0' }, to: { versionId: V400, version: '1.1.0' }, badge: 'schema-change', at: '2026-11-20T09:00:00.000Z' },
      newerMajor: null,
      retirement: null,
    });
    await render({ ...MOCK_APP_DEPLOYMENTS, boundVersionId: V400 });
    const told = [...container.querySelectorAll('div')].find((d) => d.firstElementChild?.textContent === 'Updated')!;
    expect(told.textContent).toContain('1.0.0→1.1.0');
    expect(told.textContent).toContain('schema change');
    expect(told.textContent).toContain(`within major 1 on ${shortDate('2026-11-20T09:00:00.000Z')}`);
    expect(buttons(told)).toHaveLength(0);
  });

  it('(g) a retiring version (#3374 (c)): the notice and the version row both show its date', async () => {
    const at = '2027-04-01T00:00:00.000Z';
    client.getAppReleaseNotice.mockResolvedValue({
      running: { versionId: V300, version: '1.0.0', major: 1 }, update: null, newerMajor: null,
      retirement: { versionId: V300, version: '1.0.0', retiresAt: at },
    });
    await render({ ...MOCK_APP_DEPLOYMENTS, versions: MOCK_APP_DEPLOYMENTS.versions.map((v) => (v.id === V300 ? { ...v, retiresAt: at } : v)) });
    const told = [...container.querySelectorAll('div')].find((d) => d.firstElementChild?.textContent === 'Retiring')!;
    expect(told.textContent).toContain(`is scheduled to be retired on ${shortDate(at)}`);
    expect(container.querySelector(`#version-${V300}`)?.textContent).toContain(`retires ${shortDate(at)}`);
  });

  it('(a) update with prod loaded: one button, in the comparison header', async () => {
    await render({ ...MOCK_APP_DEPLOYMENTS, versions: MOCK_APP_DEPLOYMENTS.versions.filter((v) => v.id !== V400) });
    expect(updateButtons()).toHaveLength(1);
    expect(updateButtons()[0]!.textContent).toBe('Update this app');
    expect(comparisonHeader().contains(updateButtons()[0]!)).toBe(true);
  });

  it('hides Update and Bind for a viewer', async () => {
    await render({ ...MOCK_APP_DEPLOYMENTS, versions: MOCK_APP_DEPLOYMENTS.versions.filter((v) => v.id !== V400) }, false);
    expect(updateButtons()).toHaveLength(0);
    expect(buttons(container).some((b) => b.textContent === 'Bind')).toBe(false);
  });

  it('(b) update with prod beyond the loaded page: the button is in the Running bar', async () => {
    await render({ ...MOCK_APP_DEPLOYMENTS, versions: MOCK_APP_DEPLOYMENTS.versions.filter((v) => v.id !== V300 && v.id !== V400) });
    expect(updateButtons()).toHaveLength(1);
    expect(updateButtons()[0]!.textContent).toBe('Update to latest');
    expect(runningBar().contains(updateButtons()[0]!)).toBe(true);
    // Not knowing what prod is must never read as being current.
    expect(container.textContent).not.toContain('Running the latest version');
    expect(comparisonHeader().parentElement!.textContent).toContain('An update is available');
  });

  it('(c) no update: no Update button anywhere', async () => {
    await render({ ...MOCK_APP_DEPLOYMENTS, versions: MOCK_APP_DEPLOYMENTS.versions.filter((v) => v.id !== V400), boundVersionId: V300 });
    expect(updateButtons()).toHaveLength(0);
    expect(container.textContent).toContain('Running the latest version — nothing to update to.');
  });

  it('(d) an admitted push waiting for prod: the promotion is offered, no Update', async () => {
    // Running = prod = 0.3.0, while 0.4.0 is admitted and not in prod.
    await render({ ...RELEASED, boundVersionId: V300 });
    expect(updateButtons()).toHaveLength(0);
    const header = comparisonHeader();
    expect(header.textContent).toContain('0.4.0');
    expect(header.textContent).toContain('not live');
    expect(buttons(header).map((b) => b.textContent)).toEqual(['Promote to prod']);
    // A vertical the team does not promote itself says who does.
    act(() => root.unmount());
    root = createRoot(container);
    await render({ ...RELEASED, boundVersionId: V300, listed: true });
    expect(comparisonHeader().textContent).toContain('the Substrat team promotes it to prod');
  });

  it('(d′) an admitted prerelease above prod is never offered: prod moves to releases alone', async () => {
    await render({ ...MOCK_APP_DEPLOYMENTS, boundVersionId: V300 });
    expect(container.textContent).toContain('Running the latest version — nothing to update to.');
    expect(buttons(container).map((b) => b.textContent?.trim())).not.toContain('Promote to prod');
    // Its own row offers no promote either; older releases keep theirs.
    expect(buttons(container.querySelector(`#version-${V400}`)!).map((b) => b.textContent?.trim())).not.toContain('→ prod');
  });

  it('(h) prod moved back under a serving script: the pointer left ahead is not what runs, and no older prod is an Update', async () => {
    // Prod is 0.3.0 again and the script runs it; the pointer still names 0.4.0.
    await render({ ...RELEASED, boundVersionId: V400, runningVersionId: V300 });
    expect(updateButtons()).toHaveLength(0);
    expect(runningBar().textContent).toContain('0.3.0');
    expect(runningBar().textContent).toContain('via the prod channel');
    const header = comparisonHeader();
    expect(header.textContent).toContain('0.4.0');
    expect(header.textContent).toContain('not live');
    expect(buttons(header).map((b) => b.textContent)).toEqual(['Promote to prod']);
    expect(container.querySelector(`#version-${V300}`)?.textContent).toContain('running');
  });

  describe('the newest admitted push is not on the first page', () => {
    const pending = { ...MOCK_APP_DEPLOYMENTS.versions[0]!, id: 'PENDING1', version: '0.5.0-pending', admission: 'pending' as const };
    const page1: AppDeployments = { ...MOCK_APP_DEPLOYMENTS, boundVersionId: V300, versions: [pending], nextCursor: 'c1' };
    const page2: AppDeployments = { ...RELEASED, boundVersionId: V300, nextCursor: null };

    it('walks older pages until an admitted version is found, then offers the promotion', async () => {
      client.getAppDeployments.mockImplementation(({ cursor }) => Promise.resolve(cursor === 'c1' ? page2 : page1));
      await act(async () => root.render(<Deployments teamId="T1" app={app} canManageApp onPromote={promote} />));
      await settle();
      expect(client.getAppDeployments.mock.calls.map(([input]) => input.cursor)).toEqual([undefined, 'c1']);
      const header = comparisonHeader();
      expect(header.textContent).toContain('0.4.0');
      expect(buttons(header).map((b) => b.textContent)).toEqual(['Promote to prod']);
    });

    it('when the look fails, says it does not know rather than claiming the latest', async () => {
      client.getAppDeployments.mockImplementation(({ cursor }) => (cursor === 'c1' ? Promise.reject(new Error('down')) : Promise.resolve(page1)));
      await act(async () => root.render(<Deployments teamId="T1" app={app} canManageApp />));
      await settle();
      expect(container.textContent).toContain('Could not check whether a newer version is waiting for prod.');
      expect(container.textContent).not.toContain('Running the latest version');
      expect(updateButtons()).toHaveLength(0);
    });
  });
});
