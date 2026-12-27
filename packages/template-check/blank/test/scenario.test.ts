import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { errorCodeOf } from '@substrat-run/contracts';
import { buildHost, seedApp, type AppWorld } from '../src/seed.js';
import { mountApi } from '../src/routes.js';

// The app's scenario, headlessly against a temp dir: the owner adds and reads a note, and the same
// calls are refused for the person who holds no role — the denial paired with the control that the
// door is open for the owner, so a green test is never a silently broken one.
describe('the app', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let w: AppWorld;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-app-'));
    host = buildHost(dir);
    w = await seedApp(host);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lets the owner add and read a note, and turns away a person with no role', async () => {
    const ada = await host.getScope(w.ada, w.tenant, w.scope);
    const bo = await host.getScope(w.bo, w.tenant, w.scope);
    const note = await ada.invoke<{ id: string; title: string }>('app/add-note', { title: 'first' });
    expect(note).toMatchObject({ title: 'first' });
    expect((await ada.invoke<{ entries: { id: string }[] }>('app/list-notes', {})).entries.map((n) => n.id)).toEqual([note.id]);
    for (const [op, input] of [
      ['app/add-note', { title: 'x' }],
      ['app/list-notes', {}],
    ] as const) {
      expect(errorCodeOf(await bo.invoke(op, input).catch((e: unknown) => e))).toBe('permission_denied');
    }
  });

  it('serves the same operations over HTTP, on the routes they declare', async () => {
    const app = new Hono();
    const routes = mountApi(app, async () => host.getScope(w.ada, w.tenant, w.scope));
    expect(routes).toEqual([
      { operation: 'app/list-notes', method: 'GET', path: '/api/notes' },
      { operation: 'app/add-note', method: 'POST', path: '/api/notes' },
    ]);
    const res = await app.request('/api/notes');
    expect(res.status).toBe(200);
  });
});
