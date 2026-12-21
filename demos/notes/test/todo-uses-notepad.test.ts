/**
 * Todo uses Notes' notepad contract AS the person signed in to Todo (D-89 part C, owner decision
 * 2026-12-21): the access Todo has had through Notes' `delegations` and `peers` entries naming it, held
 * by the contract binding alone.
 *
 * Notes runs here as the version that no longer names Todo (no `peers` entry, no `delegations` entry
 * for it): what admits Todo is its install's binding to this Notes for `@notes/notepad@1`, whose running
 * version uses the contract as the person. So a call Todo makes for a person reads and writes with the
 * offer's keys, within what that person holds here, and a call Todo makes as itself is refused: the
 * binding seats no key for the app, and the door admits it to none of the contract's operations.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Hono } from 'hono';
import { definePermissions, errorCodeOf, type PrincipalId } from '@substrat-run/contracts';
import { heldVersion } from '@substrat-run/contract-tests';
import { ulid } from '@substrat-run/kernel';
import { createDevIssuer, devDelegate, devLogin, devPeople, devRefreshStore, type DevDelegate } from '@substrat-run/dev-issuer';
import { PERSONAS } from '@substrat-run/demo-todo/src/personas.js';
import { createApp as createTodoApp } from '@substrat-run/demo-todo/src/app.js';
import { todoManifest } from '@substrat-run/demo-todo/src/manifest.js';
import { NOTES_PERMISSIONS, NOTEPAD_CONTRACT } from '../spec/model.js';
import { DELEGATIONS, NOTES_CLIENT_ID, NOTES_DELEGATIONS, TODO_CLIENT_ID } from '../src/delegations.js';
import { NOTES_PERM } from '../src/manifest.js';
import { MODULES, ROLES, rolesFromMaster } from '../src/provision.js';
import { DEV_PROVIDER, seedPair, type Pair } from '../src/seed.js';
import { NOTES_VIA_TODO, notesCallRoutes } from '../src/todo-calls.js';

const ISSUER = 'http://localhost:18879';
const TODO = 'http://todo.test';
const issuer = createDevIssuer({ personas: PERSONAS, delegations: DELEGATIONS, allowedRedirectPrefixes: [TODO] });

// Notes as its next version: nothing in it names Todo. Its offer of the notepad stays.
const unnamed = MODULES.map((m) => ({ ...m, manifest: { ...m.manifest, peers: undefined, delegations: undefined } }));
const NOTES_UNNAMED = {
  modules: unnamed as unknown as typeof MODULES,
  permissions: definePermissions({ modules: unnamed, roles: ROLES, entityGrants: [], keys: NOTES_PERMISSIONS }),
};
// What its door takes a call for a person by: the offer's implied delegation alone.
const THROUGH_CONTRACT = NOTES_DELEGATIONS.filter((d) => d.contract !== undefined);
const NOTEPAD_KEYS = [NOTES_PERM.noteRead, NOTES_PERM.noteWrite, NOTES_PERM.itemNoteRead];

let realFetch: typeof globalThis.fetch;
let dir: string;
let pair: Pair;
let todoApp: Hono;
let delegate: DevDelegate;
let ada: Headers;

const cookieOf = (res: Response) =>
  res.headers.getSetCookie().map((c) => c.split(';')[0]!).filter((c) => !c.endsWith('=')).join('; ');

async function signIn(sub: string): Promise<Headers> {
  const begin = await todoApp.request(`${TODO}/api/auth/login`);
  const picked = await issuer.fetch(new Request(`${begin.headers.get('location')}&sub=${encodeURIComponent(sub)}`, { redirect: 'manual' }));
  const done = await todoApp.request(picked.headers.get('location') ?? '', { headers: { cookie: cookieOf(begin) } });
  expect(done.status).toBe(302);
  return new Headers({ cookie: cookieOf(done) });
}

const access = (principal: PrincipalId) =>
  todoApp.request(`${TODO}/api/members/${principal}/plugin-access`, { method: 'POST', headers: ada });
const notes = (session: Headers, text?: string) =>
  todoApp.request(`${TODO}${NOTES_VIA_TODO}/notes`, {
    headers: session,
    ...(text === undefined ? {} : { method: 'POST', body: JSON.stringify({ text }) }),
  });
const codeOf = (call: Promise<unknown>) => call.then(() => 'answered', (e: unknown) => errorCodeOf(e));

/** Todo's install, as Notes' directory knows it, running a version whose use of the notepad is Todo's own declaration. */
async function bindTodo(): Promise<void> {
  const { staff, tenant, scope } = pair.world;
  const admin = pair.notes.admin;
  const id = ulid();
  await admin.registerVertical(staff, { slug: 'todo', name: 'Todo', source: 'cli' });
  await admin.publishVersion(staff, await heldVersion({
    id, verticalSlug: 'todo', version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
    manifestJson: JSON.stringify({
      version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01', digests: { manifest: 'm', permission: 'p', migration: 'g' },
      registry: { permissions: [], roles: [], entityGrants: [], uses: (todoManifest.uses ?? []).filter((u) => u.as === 'person' || u.personalData) },
    }),
  }));
  await admin.admitVersion(staff, id);
  await pair.notes.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: 'todo' });
  await admin.activateScope(staff, tenant, scope);
  await admin.bindScopeVersion(staff, tenant, scope, id);
  await admin.setPeerBinding(staff, tenant, scope, 'notes', pair.node.scopeId, [NOTEPAD_CONTRACT]);
}

beforeAll(async () => {
  realFetch = globalThis.fetch;
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const req = input instanceof Request && !init ? input : new Request(input, init);
    return req.url.startsWith(ISSUER) ? Promise.resolve(issuer.fetch(req)) : realFetch(input, init);
  }) as typeof globalThis.fetch;

  dir = mkdtempSync(join(tmpdir(), 'notes-notepad-'));
  pair = await seedPair(dir, NOTES_UNNAMED);
  const { world } = pair;
  const store = devRefreshStore(new Database(':memory:'));
  const todoLogin = devLogin({ issuer: ISSUER, clientId: TODO_CLIENT_ID, refreshStore: store, directory: pair.todo.admin, actor: world.staff, provider: DEV_PROVIDER });
  delegate = devDelegate({ login: todoLogin, store, peer: pair.todoClientFor({ tenantId: world.tenant, scopeId: world.scope }) });
  todoApp = createTodoApp({ host: pair.todo, login: todoLogin, routes: notesCallRoutes(delegate) });

  const notesLogin = devLogin({
    issuer: ISSUER,
    clientId: NOTES_CLIENT_ID,
    delegation: { actors: [TODO_CLIENT_ID], channels: ['peer'] },
    directory: pair.notes.admin,
    actor: world.staff,
    provider: DEV_PROVIDER,
  });
  pair.servePeople(
    devPeople({
      login: notesLogin,
      master: 'todo',
      delegations: THROUGH_CONTRACT,
      db: new Database(join(dir, 'people.sqlite')),
      host: pair.notes,
      actor: world.staff,
      provider: DEV_PROVIDER,
      node: pair.node,
      resolve: (login) => pair.peer.invoke('todo', 'todo/resolve-person', login),
      roles: rolesFromMaster,
    }),
    pair.node,
  );
  await bindTodo();

  ada = await signIn('dev|ada');
  await pair.notes.admin.assignRole(world.staff, { principalId: world.ada.principal, roleKey: 'writer', node: pair.node });
  expect((await access(world.ada.principal)).status).toBe(200);
});

afterAll(() => {
  globalThis.fetch = realFetch;
  rmSync(dir, { recursive: true, force: true });
});

describe('Todo uses the notepad contract as the person signed in to it (D-89 part C)', () => {
  it('writes and reads notes, and reads item notes, for Ada as before; the item-note write it never had stays refused', async () => {
    const { world } = pair;
    const written = await notes(ada, 'through the contract');
    expect(written.status).toBe(200);
    expect(((await written.json()) as { author_id: string }).author_id).toBe(world.ada.principal);
    const read = (await (await notes(ada)).json()) as { entries: { text: string }[] };
    expect(read.entries.map((n) => n.text)).toContain('through the contract');

    const list = await (await pair.todo.getScope(world.ada.principal, world.tenant, world.scope)).invoke<{ id: string }, unknown>('todo/create-list', { name: 'Notepad' });
    const notesAda = await pair.notes.getScope(world.ada.principal, pair.node.tenantId, pair.node.scopeId);
    await notesAda.invoke('notes/add-item-note', { itemId: 'item-1', listId: list.id, text: 'on the list' });
    const itemNotes = await todoApp.request(`${TODO}${NOTES_VIA_TODO}/lists/${list.id}/item-notes`, { headers: ada });
    expect(((await itemNotes.json()) as { entries: { text: string }[] }).entries.map((n) => n.text)).toEqual(['on the list']);
    expect(await codeOf(delegate.invoke(ada, 'notes', 'notes/add-item-note', { itemId: 'item-1', listId: list.id, text: 'x' })))
      .toBe('permission_denied');
  });

  it('refuses Todo calling as itself, and seats none of the offer’s keys for it', async () => {
    const { world } = pair;
    const asApp = pair.todoClientFor({ tenantId: world.tenant, scopeId: world.scope });
    expect(await codeOf(asApp.invoke('notes', 'notes/list-notes', {}))).toBe('forbidden');
    expect(await codeOf(asApp.invoke('notes', 'notes/add-note', { text: 'as the app' }))).toBe('forbidden');
    expect(await pair.notes.peerCovers(world.tenant, pair.node.scopeId, 'todo', NOTEPAD_KEYS)).toEqual(
      NOTEPAD_KEYS.map((permission) => ({ permission, held: false })),
    );
  });

  it('refuses the person’s call too once the binding is gone', async () => {
    const { staff, tenant, scope } = pair.world;
    await pair.notes.admin.setPeerBinding(staff, tenant, scope, 'notes', null);
    try {
      expect(await codeOf(delegate.invoke(ada, 'notes', 'notes/list-notes', {}))).toBe('forbidden');
    } finally {
      await pair.notes.admin.setPeerBinding(staff, tenant, scope, 'notes', pair.node.scopeId, [NOTEPAD_CONTRACT]);
    }
    expect(await codeOf(delegate.invoke(ada, 'notes', 'notes/list-notes', {}))).toBe('answered');
  });
});
