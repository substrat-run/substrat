import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StoreSettings } from '../src/views/StoreSettings';
import type { AppRow } from '../src/lib/api';
import { button, type as typeInto } from './wa';

/**
 * A store's settings page (D-100): one list call per store, a JSON editor per namespace with the
 * revision it was read at, the driver's status and refusal as the driver wrote them, and a conflict
 * that offers to reload. What the page sends is read off the stubbed plane.
 */
let container: HTMLDivElement;
let root: Root;

const BASE = '/api/teams/team-a/apps/app-a';
const REVISION = 'a'.repeat(64);
const LATER = 'b'.repeat(64);
const SENTENCE = 'Settings for index: “cap” must be a whole number of at least 1,000.';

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

type Call = { method: string; path: string; body: unknown };

/** A plane with the stores `GRAPH` and `DOCS`; `answer` replaces what a settings call answers. */
function plane(answer: (call: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { method: init?.method ?? 'GET', path: String(input).replace(BASE, ''), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const custom = answer(call);
    if (custom) return custom;
    if (call.path === '/permissions') {
      return Response.json({ running: { versionId: 'v1', version: '1.0.0', registry: { stores: [{ binding: 'GRAPH', operations: [] }, { binding: 'DOCS', operations: [] }] } }, update: null });
    }
    if (call.path === '/stores/GRAPH/settings') {
      return Response.json({ namespaces: [{ namespace: 'index', document: '{"on":true}', revision: REVISION, status: 'Building: 40% of the store indexed.' }] });
    }
    if (call.path === '/stores/DOCS/settings') return Response.json({ namespaces: [] });
    if (call.method === 'PUT') return Response.json({ revision: LATER, changed: true });
    if (call.path === '/stores/GRAPH/settings/index') return Response.json({ document: call.method === 'GET' && calls.some((c) => c.method === 'PUT') ? '{"on":false}' : '{"on":true}', revision: calls.some((c) => c.method === 'PUT') ? LATER : REVISION });
    return Response.json({ detail: 'unexpected' }, { status: 500 });
  }));
  return calls;
}

const problem = (status: number, detail: string, extra: object = {}) =>
  new Response(JSON.stringify({ type: 'about:blank', title: 'refused', status, detail, ...extra }), { status, headers: { 'content-type': 'application/problem+json' } });

const app = { app_scope_id: 'app-a' } as AppRow;
const render = (canManage = true) => act(async () => root.render(<StoreSettings teamId="team-a" app={app} canManage={canManage} />));
const settle = () => act(async () => await new Promise((r) => setTimeout(r, 0)));
const editor = () => container.querySelector('wa-textarea') as (HTMLElement & { value: string }) | null;
const alerts = () => [...container.querySelectorAll('[role="alert"]')].map((a) => a.textContent);

describe('the store settings page', () => {
  it('reads each store with one list call and shows the namespace, its revision, the status and the sentence beside the editor', async () => {
    const calls = plane();
    await render();
    await settle();
    expect(calls.map((c) => `${c.method} ${c.path}`).sort()).toEqual(['GET /permissions', 'GET /stores/DOCS/settings', 'GET /stores/GRAPH/settings']);
    expect(container.textContent).toContain('GRAPH');
    expect(container.textContent).toContain('index');
    expect(container.textContent).toContain('aaaa…aaaa');
    expect(container.textContent).toContain('Building: 40% of the store indexed.');
    expect(container.textContent).toContain('Configuration only: no personal data and no credentials. This is kept in backups.');
    expect(editor()!.value).toBe('{"on":true}');
    expect(container.textContent).toContain('The release this store runs takes no settings.');
  });

  it('asks nothing of the plane for someone who may not manage settings', async () => {
    const calls = plane();
    await render(false);
    await settle();
    expect(calls).toEqual([]);
    expect(container.textContent).toContain('needs an owner or admin');
  });

  it('sends the text against the revision it read, then shows what the store holds', async () => {
    const calls = plane();
    await render();
    await settle();
    await act(async () => typeInto(editor()!, '{"on":false}'));
    await act(async () => button('Save', container)!.click());
    await settle();
    expect(calls.find((c) => c.method === 'PUT')).toEqual({ method: 'PUT', path: '/stores/GRAPH/settings/index', body: { document: '{"on":false}', ifRevision: REVISION } });
    expect(container.textContent).toContain('bbbb…bbbb');
    expect(container.textContent).toContain('Saved.');
    expect(alerts()).toEqual([]);
  });

  it('refuses text the platform’s own rules refuse before sending it, and says why', async () => {
    const calls = plane();
    await render();
    await settle();
    await act(async () => typeInto(editor()!, '{"on":true,"on":false}'));
    await act(async () => button('Save', container)!.click());
    await settle();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatch(/twice|duplicate|more than once/i);
  });

  it('shows the driver’s refusal exactly as the driver wrote it', async () => {
    plane((c) => (c.method === 'PUT' ? problem(422, SENTENCE, { storeCode: 'settings_refused' }) : undefined));
    await render();
    await settle();
    await act(async () => typeInto(editor()!, '{"cap":12.5}'));
    await act(async () => button('Save', container)!.click());
    await settle();
    expect(alerts()).toEqual([SENTENCE]);
    // The text stays, so the person can correct it.
    expect(editor()!.value).toBe('{"cap":12.5}');
  });

  it('answers a conflict with a message that offers to reload, and a reload shows what is stored now', async () => {
    const calls = plane((c) => {
      if (c.method === 'PUT') return problem(409, 'another write came first', { storeCode: 'settings_conflict', revision: LATER });
      if (c.method === 'GET' && c.path === '/stores/GRAPH/settings/index') return Response.json({ document: '{"on":"theirs"}', revision: LATER });
      return undefined;
    });
    await render();
    await settle();
    await act(async () => typeInto(editor()!, '{"on":false}'));
    await act(async () => button('Save', container)!.click());
    await settle();
    expect(alerts()[0]).toContain('Someone else changed these settings first');
    expect(editor()!.value).toBe('{"on":false}');

    const reloads = [...container.querySelectorAll('wa-button')].filter((b) => b.textContent?.trim() === 'Reload');
    expect(reloads.length).toBeGreaterThan(0);
    await act(async () => (reloads[0] as HTMLElement).click());
    await settle();
    expect(calls.filter((c) => c.method === 'GET' && c.path === '/stores/GRAPH/settings/index')).toHaveLength(1);
    expect(editor()!.value).toBe('{"on":"theirs"}');
    expect(container.textContent).toContain('bbbb…bbbb');
    expect(alerts()).toEqual([]);
  });

  it('removes a namespace’s document, after a confirm, by sending null against the revision it read', async () => {
    const calls = plane();
    await render();
    await settle();
    await act(async () => button('Remove settings', container)!.click());
    await settle();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    await act(async () => button('Remove', container)!.click());
    await settle();
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ document: null, ifRevision: REVISION });
  });

  it('keeps the revision a write landed at when reading it back fails, so the next write names it', async () => {
    let reads = 0;
    const calls = plane((c) => {
      if (c.method === 'PUT') return Response.json({ revision: LATER, changed: true });
      if (c.method === 'GET' && c.path === '/stores/GRAPH/settings/index') {
        reads += 1;
        return problem(503, 'the plane is busy');
      }
      return undefined;
    });
    await render();
    await settle();
    await act(async () => typeInto(editor()!, '{"on":false}'));
    await act(async () => button('Save', container)!.click());
    await settle();
    expect(reads).toBe(1);
    // Not shown as a failed write, and the page holds what was sent at the revision answered.
    expect(alerts()).toEqual([]);
    expect(container.textContent).toContain('Saved.');
    expect(container.textContent).toContain('bbbb…bbbb');
    expect(editor()!.value).toBe('{"on":false}');

    await act(async () => typeInto(editor()!, '{"on":"again"}'));
    await act(async () => button('Save', container)!.click());
    await settle();
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([
      { document: '{"on":false}', ifRevision: REVISION },
      { document: '{"on":"again"}', ifRevision: LATER },
    ]);
  });
});
