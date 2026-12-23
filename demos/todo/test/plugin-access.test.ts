/**
 * Todo as the app that owns the people (`identity.person@1`): who may decide plugin access,
 * and that the question a plugin asks is answerable by a plugin alone.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scopeId, type PersonResolveOutput } from '@substrat-run/contracts';
import type { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { bindNotes, buildHost, seed, type World } from '../src/seed.js';

let dir: string;
let host: SqliteScopeHost;
let world: World;
/** An install of Notes, bound to this Todo for the contracts it uses. */
let notes: ReturnType<typeof scopeId.parse>;

const as = (who: World['ada']) => host.getScope(who.principal, world.tenant, world.scope);
/** The peer door, as that install of the `notes` plugin, admitted by its binding. */
const asNotes = () => host.getVerticalScope({ vertical: 'notes', scope: notes }, world.tenant, world.scope);
const resolve = async (verifiedEmail: string | null) =>
  (await asNotes()).invoke<PersonResolveOutput, unknown>('todo/resolve-person', { issuer: null, sub: 'any', verifiedEmail });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'todo-plugin-access-'));
  host = buildHost(dir);
  world = await seed(host);
  notes = await bindNotes(host, world);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('plugin access', () => {
  it('a plugin is answered a member by the address they joined with: known, and holding what they were given', async () => {
    const id = world.bjorn.principal;
    expect(await resolve(world.bjorn.email)).toEqual({ person: { id, status: 'active', roles: [] } });

    await (await as(world.ada)).invoke('todo/grant-plugin-access', { memberId: id });
    expect(await resolve(world.bjorn.email)).toEqual({ person: { id, status: 'active', roles: ['member'] } });

    await (await as(world.ada)).invoke('todo/revoke-plugin-access', { memberId: id });
    expect(await resolve(world.bjorn.email)).toEqual({ person: { id, status: 'active', roles: [] } });
  });

  // D-89: Todo names no plugin in its `peers`, so only a binding admits one.
  it('refuses an install of Notes that is not bound here, whatever it asks', async () => {
    const unbound = await host.getVerticalScope({ vertical: 'notes', scope: scopeId.parse(ulid()) }, world.tenant, world.scope);
    await expect(unbound.invoke('todo/resolve-person', { issuer: null, sub: 'any', verifiedEmail: world.bjorn.email })).rejects.toMatchObject({
      code: 'forbidden',
    });
  });

  // D-89: Todo names no Notes in its `peers`. A Notes pushed pinned to its tenant is bound under its registered
  // name, and an operator's switch-off is recorded under the name its binding carries (#4631).
  it('admits a pinned Notes install by its binding, and keeps it out while switched off under its name', async () => {
    const slug = (await host.admin.getTenant(world.staff, world.tenant))!.slug;
    const pinned = await bindNotes(host, world, scopeId.parse(ulid()), `${slug}/notes`);
    const asPinned = async () =>
      (await host.getVerticalScope({ vertical: `${slug}/notes`, scope: pinned, tenantSlug: slug }, world.tenant, world.scope))
        .invoke('todo/resolve-person', { issuer: null, sub: 'any', verifiedEmail: world.bjorn.email })
        .then(() => 'admitted', (e: { code?: string }) => e.code);
    expect(await asPinned()).toBe('admitted');
    const node = { tenantId: world.tenant, scopeId: world.scope };
    await host.admin.revokeFromPeer(world.staff, { vertical: `${slug}/notes`, node, reason: 'incident' });
    try {
      expect(await asPinned()).toBe('forbidden');
    } finally {
      await host.admin.restoreToPeer(world.staff, { vertical: `${slug}/notes`, node, reason: 'resolved' });
    }
    expect(await asPinned()).toBe('admitted');
  });

  it.each([
    ['an address nobody joined with', 'nobody@example.com'],
    ['a login with no verified address', null],
  ])('a plugin is answered nobody for %s', async (_name, email) => {
    expect(await resolve(email)).toEqual({ person: null });
  });

  it('an admin sees each member with whether they may use plugins; a member is refused the read', async () => {
    await (await as(world.ada)).invoke('todo/grant-plugin-access', { memberId: world.ada.principal });
    const page = await (await as(world.ada)).invoke<{ entries: { id: string; plugin_access: boolean }[] }, unknown>('todo/list-members', {});
    expect(Object.fromEntries(page.entries.map((m) => [m.id, m.plugin_access]))).toMatchObject({
      [world.ada.principal]: true,
      [world.bjorn.principal]: false,
    });
    await expect((await as(world.bjorn)).invoke('todo/list-members', {})).rejects.toMatchObject({ code: 'permission_denied' });
  });

  it('only an admin decides plugin access', async () => {
    await expect((await as(world.bjorn)).invoke('todo/grant-plugin-access', { memberId: world.bjorn.principal })).rejects.toMatchObject({
      code: 'permission_denied',
    });
  });

  it("vouches for a list's owner and the people it is shared with, through an item too, and for nobody else", async () => {
    const ada = await as(world.ada);
    const shared = await ada.invoke<{ id: string }, unknown>('todo/create-list', { name: 'Groceries' });
    const own = await ada.invoke<{ id: string }, unknown>('todo/create-list', { name: 'Work' });
    await ada.invoke('todo/share-list', { listId: shared.id, email: world.bjorn.email });
    const item = await ada.invoke<{ id: string }, unknown>('todo/add-item', { listId: own.id, text: 'plan' });
    const vouch = async (principal: string, at: { listId?: string; itemId?: string }) =>
      (await asNotes()).invoke<{ visible: boolean; listId: string | null }, unknown>('todo/vouch-access', { principal, ...at });

    expect(await vouch(world.bjorn.principal, { listId: shared.id })).toEqual({ visible: true, listId: shared.id });
    expect(await vouch(world.bjorn.principal, { itemId: item.id })).toEqual({ visible: false, listId: own.id });
    expect(await vouch(world.ada.principal, { itemId: item.id })).toEqual({ visible: true, listId: own.id });
    expect(await vouch(world.ada.principal, { itemId: 'no-such-item' })).toEqual({ visible: false, listId: null });

    await ada.invoke('todo/trash-list', { listId: own.id });
    expect(await vouch(world.ada.principal, { itemId: item.id })).toEqual({ visible: false, listId: null });
    await expect(ada.invoke('todo/vouch-access', { principal: world.ada.principal, listId: shared.id })).rejects.toMatchObject({
      code: 'permission_denied',
    });
  });

  it('no person can ask who a login is, an admin included', async () => {
    await expect(
      (await as(world.ada)).invoke('todo/resolve-person', { issuer: null, sub: 'any', verifiedEmail: world.bjorn.email }),
    ).rejects.toMatchObject({ code: 'permission_denied' });
  });
});
