/**
 * Notes asks Todo AS the person signed in to Notes (D-96), before it shows or keeps a note on a
 * Todo item: their own read of the list or the item, in place of a question Notes asks as itself.
 *
 * Both apps on their own hosts, the local broker between them, and the dev issuer in process with
 * both apps' declared delegations (`src/delegations.ts`). Each person signs in at Notes through the
 * real login round-trip, with `offline_access`, so Notes keeps the refresh token it acts from. Notes
 * trades it for a token addressed to Todo, and Todo's door admits the person its own directory binds
 * to that login, held to reads (`devOwnerDelegated`).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Hono } from 'hono';
import { createDevIssuer, devDelegate, devLogin, devOwnerDelegated, devPeople, devRefreshStore, type DevDelegate } from '@substrat-run/dev-issuer';
import { PERSONAS } from '@substrat-run/demo-todo/src/personas.js';
import { todoManifest } from '@substrat-run/demo-todo/src/manifest.js';
import { createApp } from '../src/app.js';
import { DELEGATIONS, NOTES_CLIENT_ID, TODO_CLIENT_ID } from '../src/delegations.js';
import { seenAsPerson } from '../src/item-notes.js';
import { rolesFromMaster } from '../src/provision.js';
import { DEV_PROVIDER, seedPair, type Pair } from '../src/seed.js';

// Loopback, as the real dev issuer is. Nothing listens on it: `fetch` to it is handed to the issuer here.
const ISSUER = 'http://localhost:18879';
const NOTES = 'http://notes.test';
const issuer = createDevIssuer({ personas: PERSONAS, delegations: DELEGATIONS, allowedRedirectPrefixes: [NOTES] });

let realFetch: typeof globalThis.fetch;
let dir: string;
let pair: Pair;
let notesApp: Hono;
let store: ReturnType<typeof devRefreshStore>;
let notesLogin: ReturnType<typeof devLogin>;
/** Notes calling Todo as whoever a request is signed in as. */
let delegate: DevDelegate;
let ada: Headers;
let bjorn: Headers;

const cookieOf = (res: Response) =>
  res.headers.getSetCookie().map((c) => c.split(';')[0]!).filter((c) => !c.endsWith('=')).join('; ');

/** `sub` signs in at Notes with the issuer's picker; the session cookie. */
async function signIn(sub: string): Promise<Headers> {
  const begin = await notesApp.request(`${NOTES}/api/auth/login`);
  const picked = await issuer.fetch(new Request(`${begin.headers.get('location')}&sub=${encodeURIComponent(sub)}`, { redirect: 'manual' }));
  const done = await notesApp.request(picked.headers.get('location') ?? '', { headers: { cookie: cookieOf(begin) } });
  expect(done.status).toBe(302);
  return new Headers({ cookie: cookieOf(done) });
}

const post = (session: Headers, text: string): RequestInit => ({
  method: 'POST',
  headers: new Headers([...session, ['content-type', 'application/json']]),
  body: JSON.stringify({ text }),
});
const texts = async (res: Response) => ((await res.json()) as { entries: { text: string }[] }).entries.map((n) => n.text).sort();

beforeAll(async () => {
  realFetch = globalThis.fetch;
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const req = input instanceof Request && !init ? input : new Request(input, init);
    return req.url.startsWith(ISSUER) ? Promise.resolve(issuer.fetch(req)) : realFetch(input, init);
  }) as typeof globalThis.fetch;

  dir = mkdtempSync(join(tmpdir(), 'notes-reads-todo-'));
  pair = await seedPair(dir);
  const { world } = pair;

  // Todo's side: its door for a call Notes makes for a person, over its own directory.
  const todoLogin = devLogin({
    issuer: ISSUER,
    clientId: TODO_CLIENT_ID,
    delegation: { actors: [NOTES_CLIENT_ID], channels: ['peer'] },
    directory: pair.todo.admin,
    actor: world.staff,
    provider: DEV_PROVIDER,
  });
  const todoNode = { tenantId: world.tenant, scopeId: world.scope };
  pair.serveOwner(
    devOwnerDelegated({ login: todoLogin, delegations: todoManifest.delegations ?? [], directory: pair.todo.admin, provider: DEV_PROVIDER, node: todoNode }),
    todoNode,
  );

  // Notes' side: it signs people in, keeps each session's refresh token, and asks Todo as them.
  store = devRefreshStore(new Database(':memory:'));
  notesLogin = devLogin({ issuer: ISSUER, clientId: NOTES_CLIENT_ID, refreshStore: store, directory: pair.notes.admin, actor: world.staff, provider: DEV_PROVIDER });
  const people = devPeople({
    login: notesLogin,
    db: new Database(join(dir, 'people.sqlite')),
    host: pair.notes,
    actor: world.staff,
    provider: DEV_PROVIDER,
    node: pair.node,
    resolve: (login) => pair.peer.invoke('todo', 'todo/resolve-person', login),
    roles: rolesFromMaster,
  });
  delegate = devDelegate({ login: notesLogin, store, peer: pair.peer });
  notesApp = createApp({
    host: pair.notes,
    login: notesLogin,
    people,
    vouch: (c, at) => seenAsPerson((operation, input) => delegate.invoke(c.req.raw.headers, 'todo', operation, input), at),
  });

  // Ada, Todo's admin, lets both of them into the plugin.
  const todoAda = await pair.todo.getScope(world.ada.principal, world.tenant, world.scope);
  for (const who of [world.ada, world.bjorn]) await todoAda.invoke('todo/grant-plugin-access', { memberId: who.principal });
  ada = await signIn('dev|ada');
  bjorn = await signIn('dev|bjorn');
});

afterAll(() => {
  globalThis.fetch = realFetch;
  rmSync(dir, { recursive: true, force: true });
});

describe('Notes asks Todo as the person signed in to Notes (D-96)', () => {
  it('keeps a note on an item for whoever sees its list at Todo, and refuses a list or item they do not see alike', async () => {
    const { world } = pair;
    const todoAda = await pair.todo.getScope(world.ada.principal, world.tenant, world.scope);
    const shared = await todoAda.invoke<{ id: string }, unknown>('todo/create-list', { name: 'Offsite' });
    const own = await todoAda.invoke<{ id: string }, unknown>('todo/create-list', { name: 'Ada only' });
    await todoAda.invoke('todo/share-list', { listId: shared.id, email: world.bjorn.email });
    const item = await todoAda.invoke<{ id: string }, unknown>('todo/add-item', { listId: shared.id, text: 'book the room' });
    const hidden = await todoAda.invoke<{ id: string }, unknown>('todo/add-item', { listId: own.id, text: 'secret' });

    const added = await notesApp.request(`${NOTES}/api/items/${item.id}/notes`, post(bjorn, 'the big one, please'));
    expect(added.status).toBe(200);
    expect(await added.json()).toMatchObject({ item_id: item.id, list_id: shared.id, author_id: world.bjorn.principal });
    expect((await notesApp.request(`${NOTES}/api/items/${hidden.id}/notes`, post(ada, 'only mine'))).status).toBe(200);

    expect(await texts(await notesApp.request(`${NOTES}/api/lists/${shared.id}/item-notes`, { headers: bjorn }))).toEqual(['the big one, please']);
    // Across lists, only the notes on lists each sees at Todo.
    expect(await texts(await notesApp.request(`${NOTES}/api/item-notes`, { headers: bjorn }))).toEqual(['the big one, please']);
    expect(await texts(await notesApp.request(`${NOTES}/api/item-notes`, { headers: ada }))).toEqual(['only mine', 'the big one, please']);

    // A list nobody shared with him, an item on it, and ids that are nothing: the same 403.
    expect((await notesApp.request(`${NOTES}/api/lists/${own.id}/item-notes`, { headers: bjorn })).status).toBe(403);
    expect((await notesApp.request(`${NOTES}/api/items/${hidden.id}/notes`, post(bjorn, 'x'))).status).toBe(403);
    expect((await notesApp.request(`${NOTES}/api/lists/nothing/item-notes`, { headers: bjorn })).status).toBe(403);
    expect((await notesApp.request(`${NOTES}/api/items/nothing/notes`, post(bjorn, 'x'))).status).toBe(403);
  });

  it('asks as the person and only reads: a write through the same door is refused at Todo, whatever the key allows', async () => {
    const { world } = pair;
    const todoAda = await pair.todo.getScope(world.ada.principal, world.tenant, world.scope);
    const list = await todoAda.invoke<{ id: string }, unknown>('todo/create-list', { name: 'Groceries' });
    // `list:contribute` lets Ada add an item at Todo herself; a call made for her from Notes may not.
    await expect(delegate.invoke(ada, 'todo', 'todo/get-list', { listId: list.id })).resolves.toMatchObject({ id: list.id });
    await expect(delegate.invoke(ada, 'todo', 'todo/add-item', { listId: list.id, text: 'milk' })).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('401 for a session that keeps no refresh token, never a guess', async () => {
    const { sid } = (await notesLogin.subject(bjorn))!;
    await store.delete(sid!);
    expect((await notesApp.request(`${NOTES}/api/lists/any/item-notes`, { headers: bjorn })).status).toBe(401);
  });
});
