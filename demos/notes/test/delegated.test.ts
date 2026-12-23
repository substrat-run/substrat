/**
 * Todo calls Notes AS the person signed in to Todo (#3161) — over HTTP, through Todo's own routes.
 *
 * Both apps on their own hosts, the local broker between them, Todo's install bound to Notes for the
 * notepad contract it uses as the person (`bindTodo`, D-89 part C), and the dev issuer in process with
 * the delegation Notes' offer implies (`src/delegations.ts`). Nothing is stubbed on the way: each person
 * signs in at Todo through the real login round-trip (with `offline_access`, so Todo keeps the
 * refresh token it acts from), Todo trades it for a token addressed to Notes, and Notes' person
 * contract door admits whoever the token names. Only the door's clock is the test's, so the time
 * Todo's answer is kept for is crossed by moving it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Hono } from 'hono';
import { errorCodeOf, type PrincipalId } from '@substrat-run/contracts';
import { PEOPLE_TTL_SECONDS, createDevIssuer, devDelegate, devLogin, devPeople, devRefreshStore, type DevDelegate } from '@substrat-run/dev-issuer';
import { PERSONAS } from '@substrat-run/demo-todo/src/personas.js';
import { createApp as createTodoApp } from '@substrat-run/demo-todo/src/app.js';
import { DELEGATIONS, NOTES_CLIENT_ID, NOTES_DELEGATIONS, TODO_CLIENT_ID } from '../src/delegations.js';
import { rolesFromMaster } from '../src/provision.js';
import { DEV_PROVIDER, installNotes, seedPair, type Pair } from '../src/seed.js';
import { NOTES_VIA_TODO, notesCallRoutes } from '../src/todo-calls.js';
import { bindTodo } from './bind-todo.js';

// Loopback, as the real dev issuer is (the relying party takes plain http only there). Nothing
// listens on it: `fetch` to it is handed to the issuer in this process.
const ISSUER = 'http://localhost:18879';
const TODO = 'http://todo.test';
const issuer = createDevIssuer({ personas: PERSONAS, delegations: DELEGATIONS, allowedRedirectPrefixes: [TODO] });

let realFetch: typeof globalThis.fetch;
let dir: string;
let pair: Pair;
let todoApp: Hono;
let store: ReturnType<typeof devRefreshStore>;
let todoLogin: ReturnType<typeof devLogin>;
let delegate: DevDelegate;
let ada: Headers;
let bjorn: Headers;
/** The operations Todo's plugin routes invoked on Todo's own scope, in order. */
const askedTodo: string[] = [];

/** The door's clock. */
let now = Date.UTC(2026, 10, 15);
const expire = () => void (now += PEOPLE_TTL_SECONDS * 1000);

const cookieOf = (res: Response) =>
  res.headers.getSetCookie().map((c) => c.split(';')[0]!).filter((c) => !c.endsWith('=')).join('; ');

/** `sub` signs in at Todo with the issuer's picker; the session cookie, and Todo has seen them. */
async function signIn(sub: string): Promise<Headers> {
  const begin = await todoApp.request(`${TODO}/api/auth/login`);
  const picked = await issuer.fetch(new Request(`${begin.headers.get('location')}&sub=${encodeURIComponent(sub)}`, { redirect: 'manual' }));
  const done = await todoApp.request(picked.headers.get('location') ?? '', { headers: { cookie: cookieOf(begin) } });
  expect(done.status).toBe(302);
  const session = new Headers({ cookie: cookieOf(done) });
  expect((await todoApp.request(`${TODO}/api/me`, { headers: session })).status).toBe(200);
  return session;
}

/** Ada, Todo's admin, gives or takes a member's plugin access through Todo's own API. */
const access = (principal: PrincipalId, method: 'POST' | 'DELETE') =>
  todoApp.request(`${TODO}/api/members/${principal}/plugin-access`, { method, headers: ada });

const notes = (session: Headers, text?: string) =>
  todoApp.request(`${TODO}${NOTES_VIA_TODO}/notes`, {
    headers: session,
    ...(text === undefined ? {} : { method: 'POST', body: JSON.stringify({ text }) }),
  });

const codeOf = (call: Promise<unknown>) => call.then(() => 'answered', (e: unknown) => errorCodeOf(e));

beforeAll(async () => {
  realFetch = globalThis.fetch;
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const req = input instanceof Request && !init ? input : new Request(input, init);
    return req.url.startsWith(ISSUER) ? Promise.resolve(issuer.fetch(req)) : realFetch(input, init);
  }) as typeof globalThis.fetch;

  dir = mkdtempSync(join(tmpdir(), 'notes-delegated-'));
  pair = await seedPair(dir);
  const { world } = pair;

  store = devRefreshStore(new Database(':memory:'));
  todoLogin = devLogin({ issuer: ISSUER, clientId: TODO_CLIENT_ID, refreshStore: store, directory: pair.todo.admin, actor: world.staff, provider: DEV_PROVIDER });
  delegate = devDelegate({ login: todoLogin, store, peer: pair.todoClientFor({ tenantId: world.tenant, scopeId: world.scope }) });
  // Every operation the plugin routes ask Todo's own scope, so a test can say which read decides a list.
  todoApp = createTodoApp({
    host: pair.todo,
    login: todoLogin,
    routes: (app, scope) =>
      notesCallRoutes(delegate)(app, async (c) => {
        const stub = await scope(c);
        return { invoke: (operation: string, ...rest: unknown[]) => (askedTodo.push(operation), stub.invoke(operation, ...(rest as [unknown]))) };
      }),
  });

  const notesLogin = devLogin({
    issuer: ISSUER,
    clientId: NOTES_CLIENT_ID,
    delegation: { actors: [TODO_CLIENT_ID], channels: ['peer'] },
    directory: pair.notes.admin,
    actor: world.staff,
    provider: DEV_PROVIDER,
  });
  const people = devPeople({
    login: notesLogin,
    master: 'todo',
    delegations: NOTES_DELEGATIONS,
    db: new Database(join(dir, 'people.sqlite')),
    host: pair.notes,
    actor: world.staff,
    provider: DEV_PROVIDER,
    node: pair.node,
    resolve: (login) => pair.peer.invoke('todo', 'todo/resolve-person', login),
    roles: rolesFromMaster,
    now: () => new Date(now),
  });
  pair.servePeople(people, pair.node);
  await bindTodo(pair);

  ada = await signIn('dev|ada');
  bjorn = await signIn('dev|bjorn');
  // Ada at Notes herself holds what her own sign-in there seats; a call through Todo seats
  // nothing (D-96), so the reads below made as her at Notes stand on this seat.
  await pair.notes.admin.assignRole(world.staff, { principalId: world.ada.principal, roleKey: 'writer', node: pair.node });
  expect((await access(world.ada.principal, 'POST')).status).toBe(200);
});

afterAll(() => {
  globalThis.fetch = realFetch;
  rmSync(dir, { recursive: true, force: true });
});

describe('Todo calls Notes as the person signed in to Todo', () => {
  it('writes and reads a note as Ada, and Notes records Ada as its author', async () => {
    const written = await notes(ada, 'agenda for Monday');
    expect(written.status).toBe(200);
    const note = (await written.json()) as { id: string; author_id: string };
    expect(note.author_id).toBe(pair.world.ada.principal);

    const read = (await (await notes(ada)).json()) as { entries: { id: string; text: string }[] };
    expect(read.entries.map((n) => n.text)).toContain('agenda for Monday');
    // What Notes keeps, read by Ada at Notes herself rather than through Todo.
    const own = await pair.notes.getScope(pair.world.ada.principal, pair.node.tenantId, pair.node.scopeId);
    const kept = await own.invoke<{ entries: { id: string; author_id: string }[] }, unknown>('notes/list-notes', {});
    expect(kept.entries.find((n) => n.id === note.id)?.author_id).toBe(pair.world.ada.principal);
  });

  it('reads item notes through Todo on the lists the person sees there, and cannot write one: Todo was delegated the read alone', async () => {
    const { world } = pair;
    const todoAda = await pair.todo.getScope(world.ada.principal, world.tenant, world.scope);
    const shared = await todoAda.invoke<{ id: string }, unknown>('todo/create-list', { name: 'Offsite' });
    const own = await todoAda.invoke<{ id: string }, unknown>('todo/create-list', { name: 'Ada only' });
    await todoAda.invoke('todo/share-list', { listId: shared.id, email: world.bjorn.email });
    // Written at Notes by Ada herself: writing an item note is Notes' own door's, never Todo's.
    const notesAda = await pair.notes.getScope(world.ada.principal, pair.node.tenantId, pair.node.scopeId);
    await notesAda.invoke('notes/add-item-note', { itemId: 'item-shared', listId: shared.id, text: 'book the room' });
    await notesAda.invoke('notes/add-item-note', { itemId: 'item-own', listId: own.id, text: 'only mine' });

    const texts = async (res: Response) => ((await res.json()) as { entries: { text: string }[] }).entries.map((n) => n.text).sort();
    const read = (session: Headers, path: string) => todoApp.request(`${TODO}${NOTES_VIA_TODO}${path}`, { headers: session });

    expect(await texts(await read(ada, `/lists/${shared.id}/item-notes`))).toEqual(['book the room']);
    expect(await texts(await read(ada, '/item-notes'))).toEqual(['book the room', 'only mine']);

    expect((await access(world.bjorn.principal, 'POST')).status).toBe(200);
    expire();
    askedTodo.length = 0;
    try {
      // Björn sees the list Ada shared with him, and only its notes: Todo asks itself, as him.
      expect(await texts(await read(bjorn, `/lists/${shared.id}/item-notes`))).toEqual(['book the room']);
      expect(await texts(await read(bjorn, '/item-notes'))).toEqual(['book the room']);
      // A list nobody shared with him and an id that is nothing: the same 403.
      expect((await read(bjorn, `/lists/${own.id}/item-notes`)).status).toBe(403);
      expect((await read(bjorn, '/lists/nothing/item-notes')).status).toBe(403);
      // Each list is decided by the one-row read, never a page of its items, whose total is a COUNT.
      expect(askedTodo).toEqual(['todo/get-list', 'todo/get-list', 'todo/get-list', 'todo/get-list', 'todo/get-list']);
    } finally {
      expect((await access(world.bjorn.principal, 'DELETE')).status).toBe(200);
      expire();
    }

    // The write is not delegated: the kernel's ceiling refuses it, though Ada holds the key here.
    expect(
      await codeOf(delegate.invoke(ada, 'notes', 'notes/add-item-note', { itemId: 'item-shared', listId: shared.id, text: 'x' })),
    ).toBe('permission_denied');
    const kept = await notesAda.invoke<{ entries: { text: string }[] }, unknown>('notes/list-item-notes', {});
    expect(kept.entries.map((n) => n.text).sort()).toEqual(['book the room', 'only mine']);
  });

  it('refuses Björn without plugin access, admits him once given it, and refuses him again once the kept answer expires', async () => {
    const { bjorn: who } = pair.world;
    expect((await notes(bjorn)).status).toBe(403);

    expect((await access(who.principal, 'POST')).status).toBe(200);
    expire();
    expect((await notes(bjorn, 'from Björn')).status).toBe(200);

    expect((await access(who.principal, 'DELETE')).status).toBe(200);
    // Inside the time the answer is kept for: the bound is real, and this is its cost.
    expect((await notes(bjorn)).status).toBe(200);
    expire();
    expect((await notes(bjorn)).status).toBe(403);
  });

  it('refuses everyone through Todo while the operator has Todo switched off here, under the name its binding recorded, and admits them again once on', async () => {
    const peerSwitch = { vertical: 'todo', node: pair.node, reason: 'incident' };
    await pair.notes.admin.revokeFromPeer(pair.world.staff, peerSwitch);
    try {
      expect((await notes(ada)).status).toBe(403);
      expect(await codeOf(delegate.invoke(ada, 'notes', 'notes/list-notes', {}))).toBe('forbidden');
    } finally {
      await pair.notes.admin.restoreToPeer(pair.world.staff, { ...peerSwitch, reason: 'resolved' });
    }
    expect((await notes(ada)).status).toBe(200);
  });

  it('refuses a call for a Notes scope the harness does not serve, before reading the token, saying why only on the operator’s line', async () => {
    const { world } = pair;
    // Notes installed in Todo's other tenant too, and Todo's scope there calling it as Ada.
    const other = await installNotes(pair.notes, { staff: world.staff, tenant: world.otherTenant });
    const elsewhere = devDelegate({ login: todoLogin, store, peer: pair.todoClientFor({ tenantId: world.otherTenant, scopeId: world.otherScope }) });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const refused = await elsewhere.invoke(ada, 'notes', 'notes/list-notes', {}).catch((e: unknown) => e);
      expect(errorCodeOf(refused)).toBe('forbidden');
      expect((refused as Error).message).toBe('this call for a person was refused');
      expect(warn.mock.calls.map((c) => JSON.parse(String(c[0])) as unknown)).toContainEqual({
        host: 'peer-on-behalf-refused', ...other, caller: 'todo', reason: 'not-served',
      });
    } finally {
      warn.mockRestore();
    }
  });
});
