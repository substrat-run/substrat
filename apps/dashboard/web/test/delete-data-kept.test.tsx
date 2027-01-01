import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MOCK_APPS, MOCK_ME } from '../src/lib/mock';
import { App } from '../src/App';
import { button } from './wa';

/** A delete whose wipe the plane refused: the app is gone from the list, and the page says its data is not. */

vi.mock('../src/lib/version', () => ({ APP_VERSION: 'test', APP_SHA: 'test', VERSION_LABEL: 'vtest' }));
vi.mock('../src/views/AppDetail', () => ({ AppDetail: ({ onDeleted }: { onDeleted: () => void }) => <button onClick={onDeleted}>delete it</button> }));

const team = vi.hoisted(() => ({ reads: {} as Record<string, () => Promise<unknown>> }));
vi.mock('../src/lib/api', async (importOriginal) => {
  const pending = () => new Promise(() => {});
  const client = new Proxy({}, { get: (_t, key) => (key === 'then' ? undefined : (team.reads[String(key)] ?? pending)) });
  return {
    ...(await importOriginal<typeof import('../src/lib/api')>()),
    api: new Proxy({}, { get: (_t, key) => (key === 'then' ? undefined : key === 'me' ? async () => MOCK_ME : pending) }),
    teamApi: () => client,
  };
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('fetch', () => new Promise(() => {}));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('names the app, says why its data is kept, and never says it was deleted', async () => {
  const app = MOCK_APPS[0]!;
  let entries = [app];
  team.reads = {
    listApps: async () => ({ entries, nextCursor: null }),
    removeApp: async () => {
      entries = [];
      return { removed: true, dataKept: 'why, and whom to ask' };
    },
  };
  window.history.replaceState(null, '', `/acme/apps/${app.app_scope_id}/settings`);
  const settle = () => act(async () => await new Promise((r) => setTimeout(r, 0)));
  await act(async () => root.render(<App />));
  await settle();
  await act(async () => button('delete it', container)!.click());
  await settle();

  expect(container.querySelector(`wa-dialog[label="${app.name} is offline, but its data is kept"]`)?.textContent).toContain('why, and whom to ask');
  expect(container.textContent).not.toContain(`${app.name} deleted`);
  expect(window.location.pathname).toMatch(/\/apps$/);
});

it('a delete that left some stored data behind says so beside the deletion', async () => {
  const app = MOCK_APPS[0]!;
  let entries = [app];
  team.reads = {
    listApps: async () => ({ entries, nextCursor: null }),
    removeApp: async () => {
      entries = [];
      return { removed: true, dataLeft: true, releasedAddresses: ['oldest.example.com'] };
    },
  };
  window.history.replaceState(null, '', `/acme/apps/${app.app_scope_id}/settings`);
  const settle = () => act(async () => await new Promise((r) => setTimeout(r, 0)));
  await act(async () => root.render(<App />));
  await settle();
  await act(async () => button('delete it', container)!.click());
  await settle();

  expect(container.textContent).toContain(`${app.name} deleted`);
  expect(container.textContent).toContain('Some of its stored data could not be deleted; we have recorded it.');
  // #5796
  expect(container.textContent).toContain('oldest.example.com is no longer kept for it.');
});
