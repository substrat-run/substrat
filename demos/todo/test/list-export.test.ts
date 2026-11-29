/**
 * A list as a Markdown checklist, the body of todo's own `GET /api/lists/:listId/export.md`
 * (#3523). The route itself is a three-line mount compiled with the generated entry; what can go
 * wrong is the page walk, so the walk is driven here with small pages rather than the
 * production page of 200.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ScopeHost } from '@substrat-run/kernel';
import { buildHost, seed, type World } from '../src/seed.js';
import { listChecklist } from '../src/list-export.js';

let dir: string;
let host: ScopeHost;
let world: World;
let listId: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'todo-export-'));
  host = buildHost(dir);
  world = await seed(host);
  const ada = await host.getScope(world.ada.principal, world.tenant, world.scope);
  listId = (await ada.invoke<{ id: string }>('todo/create-list', { name: 'Groceries' })).id;
  const ids: string[] = [];
  for (const text of ['milk', 'oat\nbread', 'eggs']) {
    ids.push((await ada.invoke<{ id: string }>('todo/add-item', { listId, text })).id);
  }
  await ada.invoke('todo/set-item-done', { itemId: ids[0], done: true });
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('walks every page into one checklist, and says what a capped walk left out', async () => {
  const ada = await host.getScope(world.ada.principal, world.tenant, world.scope);
  expect(await listChecklist(ada, listId, { pageSize: 2 })).toBe('- [x] milk\n- [ ] oat bread\n- [ ] eggs\n');
  expect(await listChecklist(ada, listId, { pageSize: 2, pages: 1 })).toBe(
    '- [x] milk\n- [ ] oat bread\n\n<!-- 1 more items are not in this export -->\n',
  );
});

it('refuses a person the list was not shared with, as the app does', async () => {
  const bjorn = await host.getScope(world.bjorn.principal, world.tenant, world.scope);
  await expect(listChecklist(bjorn, listId)).rejects.toThrow(/permission denied/i);
});
