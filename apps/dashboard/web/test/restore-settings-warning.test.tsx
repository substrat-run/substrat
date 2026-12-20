import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Data } from '../src/views/AppDetail';
import type { AppRow } from '../src/lib/api';
import { button } from './wa';

/**
 * The import's confirm tells what it does to the stores' settings first (D-100), needs a second
 * click when it has something to say, and says after it runs which stores' settings it left out.
 */
let container: HTMLDivElement;
let root: Root;

const BASE = '/api/teams/team-a/apps/app-a';
const REVISION = 'a'.repeat(64);
const LIVE = '{"on":true}';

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

const dump = (settings: Record<string, string> | null) => ({
  tables: [{ name: 'notes', ddl: 'CREATE TABLE notes (id)', columns: ['id'], rows: [['n1']] }],
  stores: [{
    binding: 'GRAPH',
    driver: 'demo',
    tables: settings === null ? [] : [{
      name: '_substrat_settings', ddl: 'x', columns: ['namespace', 'document'], rows: Object.entries(settings).map(([k, v]) => [k, v]),
    }],
  }],
});

/** A plane whose GRAPH store runs a release that takes `namespaces`; it records every request. */
function plane(namespaces: { namespace: string; document: string | null; revision: string | null }[], restored: object = {}, extraStores: string[] = []) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(BASE, '');
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    if (path === '/permissions') {
      return Response.json({ running: { versionId: 'v1', version: '1.0.0', registry: { stores: ['GRAPH', ...extraStores].map((binding) => ({ binding, operations: [] })) } }, update: null });
    }
    if (path === '/stores/GRAPH/settings') return Response.json({ namespaces });
    if (path === '/stores/DOCS/settings') return Response.json({ detail: 'store unreachable' }, { status: 503 });
    if (path === '/restore') return Response.json({ restored: 'app-a', tables: 1, safetyCopyId: '01SAFETYCOPY00000000000000', ...restored });
    return Response.json({ detail: 'unexpected' }, { status: 500 });
  }));
  return calls;
}

const app = { app_scope_id: 'app-a', name: 'Notes' } as AppRow;
const settle = () => act(async () => await new Promise((r) => setTimeout(r, 0)));
/** The confirm holds for a second after its first click of two. */
const afterTheHold = () => act(async () => await new Promise((r) => setTimeout(r, 1100)));

/** Render the Export & import section, and choose `file` the way a person does. */
async function choose(file: object) {
  await act(async () => root.render(<Data teamId="team-a" app={app} section="export" onSection={() => undefined} canRestore />));
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  // jsdom's File has no `text()`, which is all the page reads of it.
  const upload = { name: 'backup.dump.json', text: async () => JSON.stringify(file) };
  Object.defineProperty(input, 'files', { value: [upload], configurable: true });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
  await settle();
}

describe('the import’s confirm and the stores’ settings', () => {
  it('asks once when the backup and the live settings agree byte for byte', async () => {
    const calls = plane([{ namespace: 'index', document: LIVE, revision: REVISION }]);
    await choose(dump({ index: LIVE }));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await act(async () => button('Replace data', container)!.click());
    await settle();
    expect(calls).toContain('POST /restore');
  });

  it('lists what the import does to the settings and needs a second click', async () => {
    const calls = plane([{ namespace: 'index', document: LIVE, revision: REVISION }]);
    await choose(dump(null));
    expect(container.textContent).toContain('The backup holds no settings for the store GRAPH.');
    // Reading the settings is one list call for the store, once.
    expect(calls.filter((c) => c === 'GET /stores/GRAPH/settings')).toHaveLength(1);

    await act(async () => button('Replace data anyway', container)!.click());
    await settle();
    expect(calls).not.toContain('POST /restore');

    await afterTheHold();
    await act(async () => button('Confirm: replace data anyway', container)!.click());
    await settle();
    expect(calls).toContain('POST /restore');
  });

  it('does not let a double-click be both clicks', async () => {
    const calls = plane([{ namespace: 'index', document: LIVE, revision: REVISION }]);
    await choose(dump(null));
    await act(async () => button('Replace data anyway', container)!.click());
    await act(async () => button('Confirm: replace data anyway', container)!.click());
    await settle();
    expect(calls).not.toContain('POST /restore');
    await afterTheHold();
    await act(async () => button('Confirm: replace data anyway', container)!.click());
    await settle();
    expect(calls).toContain('POST /restore');
  });

  it('says nothing, and asks once, for a backup that carries no store dump (the dashboard’s own export)', async () => {
    const calls = plane([{ namespace: 'index', document: LIVE, revision: REVISION }]);
    await choose({ ...dump(null), stores: [] });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await act(async () => button('Replace data', container)!.click());
    await settle();
    expect(calls).toContain('POST /restore');
  });

  it('names a store it could not read beside the real warnings of the others', async () => {
    plane([{ namespace: 'index', document: LIVE, revision: REVISION }], {}, ['DOCS']);
    await choose(dump(null));
    const alert = container.querySelector('[role="alert"]')!.textContent!;
    expect(alert).toContain('The backup holds no settings for the store GRAPH.');
    expect(alert).toContain('The settings of the store DOCS could not be read');
  });

  it('starts over when the file is chosen again, so the second click is for the file the warnings were about', async () => {
    const calls = plane([{ namespace: 'index', document: LIVE, revision: REVISION }]);
    await choose(dump(null));
    await act(async () => button('Replace data anyway', container)!.click());
    expect(button('Confirm: replace data anyway', container)).toBeDefined();
    await act(async () => button('Cancel', container)!.click());
    await choose(dump(null));
    expect(button('Confirm: replace data anyway', container)).toBeUndefined();
    expect(calls).not.toContain('POST /restore');
  });

  it('says after the restore which stores’ settings the plane left out', async () => {
    plane([], { settingsDropped: ['GRAPH'] });
    await choose(dump({ index: LIVE }));
    expect(container.textContent).toContain('The store GRAPH takes no settings');
    await act(async () => button('Replace data anyway', container)!.click());
    await afterTheHold();
    await act(async () => button('Confirm: replace data anyway', container)!.click());
    await settle();
    expect(container.textContent).toContain('The settings in the backup were not applied for the store GRAPH, because it takes no settings.');
  });

  it('says nothing of dropped settings when the backup held none, though the plane lists the store', async () => {
    plane([], { settingsDropped: ['GRAPH'] });
    await choose(dump(null));
    await act(async () => button('Replace data', container)!.click());
    await settle();
    expect(container.textContent).toContain('Imported 1 tables');
    expect(container.textContent).not.toContain('were not applied');
  });
});
