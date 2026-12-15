/**
 * A page of this app from end to end (#4361): the generated client, the library that keeps a page
 * current and the batched read, over the real module. Ada's and Björn's pages are two stores in one
 * test, as two browsers are.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { connect, type Connection, type LiveState, type ReadOf } from '@substrat-run/app-client';
import { queryStore } from '@substrat-run/app-client/query';
import type { ScopeHost } from '@substrat-run/kernel';
import { createClient, reads, type Item } from '../app/src/api.generated.js';
import { mountApi } from '../src/routes.js';
import { buildHost, seed, type Person, type World } from '../src/seed.js';

let dir: string;
let host: ScopeHost;
let world: World;
const open: Connection[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'todo-live-'));
  host = buildHost(dir);
  world = await seed(host);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  for (const connection of open.splice(0)) connection.close();
});

/** One person's browser: their session, their client, their store, and the requests it made. */
function browser(person: Person) {
  const app = new Hono();
  mountApi(app, () => host.getScope(person.principal, world.tenant, world.scope));
  const requests: string[] = [];
  const api = createClient({
    fetch: async (input, init) => {
      requests.push(`${init?.method} ${input as string}`);
      return await app.request(input as string, init);
    },
  });
  const connection = connect(api);
  open.push(connection);
  const store = queryStore(connection);
  const show = <T>(read: ReadOf<T>) => {
    const watch = store.watch(read);
    watch.subscribe(() => {});
    return watch;
  };
  return { api, store, requests, show, refresh: () => connection.stale() };
}
const texts = (state: LiveState<Item[]>) => state.data?.map((i) => i.text);

describe('a list two people have open', () => {
  it('shows Ada’s change to Björn, and takes the list from him when the share is withdrawn', async () => {
    const ada = browser(world.ada);
    const bjorn = browser(world.bjorn);
    const { id: listId } = await ada.api.createList({ name: 'Groceries' });
    await ada.api.addItem({ listId, text: 'Milk' });
    const share = await ada.api.shareList({ listId, email: world.bjorn.email });

    const his = bjorn.show(reads.listItems({ listId }));
    const hisShares = bjorn.show(reads.listShares({ listId }));
    await expect.poll(() => texts(his.state())).toEqual(['Milk']);
    // Both reads in one request, and the one he may not make is refused by itself.
    expect(bjorn.requests).toEqual(['POST /api/reads']);
    expect(hisShares.state()).toMatchObject({ status: 'refused', error: { status: 403 } });

    const hers = ada.show(reads.listItems({ listId }));
    await expect.poll(() => hers.state().status).toBe('ready');
    const adding = ada.store.act(() => ada.api.addItem({ listId, text: 'Eggs' }), {
      show: [[reads.listItems({ listId }), (items) => [...items, { ...items[0]!, id: 'draft', text: 'Eggs' }]]],
    });
    expect(texts(hers.state())).toEqual(['Milk', 'Eggs']);
    expect(hers.state()).toMatchObject({ total: 2 });
    await adding;
    await expect.poll(() => hers.state().data?.some((i) => i.id === 'draft')).toBe(false);
    expect(hers.state()).toMatchObject({ data: [{ text: 'Milk' }, { text: 'Eggs' }], total: 2 });

    bjorn.refresh();
    await expect.poll(() => texts(his.state())).toEqual(['Milk', 'Eggs']);

    await ada.api.revokeShare({ shareId: share.id });
    bjorn.refresh();
    await expect.poll(() => his.state()).toMatchObject({ status: 'refused', data: undefined, error: { status: 403 } });
    expect(bjorn.requests.every((r) => r === 'POST /api/reads')).toBe(true);
  });

  it('shows a page more on request, with the number of items there are', async () => {
    const ada = browser(world.ada);
    const { id: listId } = await ada.api.createList({ name: 'Long' });
    for (let i = 0; i < 5; i++) await ada.api.addItem({ listId, text: `item ${i}` });
    const items = ada.show(reads.listItems({ listId, limit: 2 }));
    await expect.poll(() => items.state()).toMatchObject({ status: 'ready', hasMore: true, total: 5 });
    items.more();
    await expect.poll(() => texts(items.state())).toHaveLength(4);
    items.more();
    await expect.poll(() => items.state()).toMatchObject({ hasMore: false });
    expect(texts(items.state())).toHaveLength(5);
  });
});
