import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppDeployments, AppRow } from '../src/lib/api';
import { act as live, goLive } from '../src/lib/live';
import { MOCK_DEPLOYMENTS, MOCK_PREVIEWS } from '../src/lib/mock';
import { MOCK_APP_DEPLOYMENTS } from '../src/lib/mock-deployments';
import { withWalked } from '../src/lib/release-ledger';
import { Deployments } from '../src/views/AppDetail';
import { OwnerPanels } from '../src/views/Verticals';
import { buttons, disabled } from './wa';

/** #4454: the Deployments tab follows what is pushed and promoted elsewhere, without a reload. */

const client = vi.hoisted(() => ({ getAppDeployments: vi.fn(), listAppBookmarks: vi.fn(), updateInstalledApp: vi.fn(), listPreviews: vi.fn(), deletePreview: vi.fn(), listDeploymentIssues: vi.fn(), listDeploymentFailures: vi.fn() }));
vi.mock('../src/lib/api', async (importOriginal) => {
  const pending = new Proxy(client as Record<string, unknown>, {
    get: (t, key) => (key === 'then' ? undefined : key in t ? t[key as string] : () => new Promise(() => {})),
  });
  return { ...(await importOriginal<typeof import('../src/lib/api')>()), teamApi: () => pending };
});

const app = { app_scope_id: 'S1', name: 'Acme HR', vertical_slug: 'acme/helpdesk', status: 'active' } as AppRow;
const version = (id: string) => ({ ...MOCK_APP_DEPLOYMENTS.versions[0]!, id, version: `9.0.${id}`, admission: 'pending' as const });
const before: AppDeployments = { ...MOCK_APP_DEPLOYMENTS, versions: MOCK_APP_DEPLOYMENTS.versions.filter((v) => v.version !== '0.4.0-beta.7') };

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  client.getAppDeployments.mockResolvedValue(before);
  client.listAppBookmarks.mockResolvedValue([]);
  goLive(client as never);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const open = async () => {
  await act(async () => root.render(<Deployments teamId="T1" app={app} canManageApp onPromote={async () => {}} />));
  await wait(10);
};

it('a version pushed elsewhere shows within half a minute, and the app itself is not asked on that clock', async () => {
  await open();
  expect(container.textContent).not.toContain('9.0.7');
  client.getAppDeployments.mockResolvedValue({ ...before, versions: [version('7'), ...before.versions] });
  await wait(30_000);
  expect(container.textContent).toContain('9.0.7');
  expect(client.listAppBookmarks).toHaveBeenCalledTimes(1);
  // What the app runs moved: a migration may have left a point to go back to.
  client.getAppDeployments.mockResolvedValue({ ...before, boundVersionId: before.channels[0]!.versionId });
  await wait(30_000);
  expect(client.listAppBookmarks).toHaveBeenCalledTimes(2);
});

it('an update made here is followed at once by what it changed', async () => {
  await open();
  client.updateInstalledApp.mockImplementation(async () => {
    client.getAppDeployments.mockResolvedValue({ ...before, boundVersionId: before.channels.find((c) => c.channel === 'prod')!.versionId });
    return { updated: true, previousVersion: '0.2.0', version: '0.3.0' };
  });
  await act(async () => buttons(container).find((b) => b.textContent === 'Update this app')!.click());
  await wait(10);
  expect(container.textContent).toContain('Running the latest version — nothing to update to.');
});

it('the failure record is asked for every five minutes, not every half', async () => {
  client.listPreviews.mockResolvedValue([]);
  client.listDeploymentIssues.mockResolvedValue([]);
  client.listDeploymentFailures.mockResolvedValue([]);
  await act(async () => root.render(<OwnerPanels teamId="T1" d={MOCK_DEPLOYMENTS[0]!} busy={false} onPromote={() => {}} />));
  await wait(10);
  const asked = () => [client.listPreviews, client.listDeploymentIssues, client.listDeploymentFailures].map((r) => r.mock.calls.length);
  await wait(240_000);
  expect(asked()).toEqual([9, 1, 1]);
  await wait(60_000);
  expect(asked()).toEqual([11, 2, 2]);
});

it('a promote button stays held until the list that takes it away has come', async () => {
  const older = before.versions.find((v) => v.version === '0.2.0')!;
  const toProd = () => buttons(container).filter((b) => b.textContent?.trim() === '→ prod');
  const onPromote = async () => {
    // The write is saved and everything is asked for again; the answer is slow to come.
    await live(async () => {});
  };
  await act(async () => root.render(<Deployments teamId="T1" app={app} canManageApp onPromote={onPromote} />));
  await wait(10);
  let answer!: (d: AppDeployments) => void;
  client.getAppDeployments.mockReturnValue(new Promise((r) => (answer = r)));
  const offered = toProd().length;
  await act(async () => toProd()[0]!.click());
  await wait(10);
  expect(toProd().map(disabled)).toEqual(Array(offered).fill(true));
  client.getAppDeployments.mockResolvedValue(before);
  await act(async () => answer({ ...before, channels: before.channels.map((c) => (c.channel === 'prod' ? { ...c, versionId: older.id } : c)) }));
  await wait(10);
  expect(toProd().some(disabled)).toBe(false);
});

it('a preview deleted on the second try takes the first try’s error with it', async () => {
  const [gone, kept] = MOCK_PREVIEWS;
  client.listPreviews.mockResolvedValue([gone, kept]);
  client.deletePreview.mockRejectedValueOnce(new Error('the delete was not answered')).mockImplementation(async () => {
    client.listPreviews.mockResolvedValue([kept]);
    return {};
  });
  await act(async () => root.render(<OwnerPanels teamId="T1" d={MOCK_DEPLOYMENTS[0]!} busy={false} onPromote={() => {}} />));
  await wait(10);
  const remove = async () => {
    await act(async () => buttons(container).find((b) => b.textContent?.trim() === 'Delete')!.click());
    await wait(10);
  };
  await remove();
  expect(container.textContent).toContain('the delete was not answered');
  await remove();
  expect(container.textContent).not.toContain(gone!.hostname);
  expect(container.textContent).toContain(kept!.hostname);
  expect(container.textContent).not.toContain('the delete was not answered');
});

it('the newest page is renewed over the older ones, and stands alone where the two no longer meet', () => {
  const page = (...ids: string[]): AppDeployments => ({ ...before, versions: ids.map(version), nextCursor: `after ${ids.at(-1)}` });
  const ids = (d: AppDeployments) => d.versions.map((v) => v.id);
  const walked = page('4', '3', '2', '1');
  const pushed = withWalked(page('5', '4'), walked);
  expect([ids(pushed), pushed.nextCursor]).toEqual([['5', '4', '3', '2', '1'], 'after 1']);
  const apart = withWalked(page('9', '8'), walked);
  expect([ids(apart), apart.nextCursor]).toEqual([['9', '8'], 'after 8']);
});
