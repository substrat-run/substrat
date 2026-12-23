/**
 * The door module as data (25d A): what `bridgedDoorOptions` makes of the JSON is what it makes of the
 * module, so an entry holding the JSON serves the same door as one importing the module.
 */
import { describe, expect, it } from 'vitest';
import { doorDeclarationOf, readDoorDeclaration, ROUTES_FACET_HOOK } from '../src/door-declaration.js';
import { bridgedDoorOptions, type RoutesDoorHooks } from '../src/routes-door.js';

const hooks = {
  me: async () => ({}),
  admits: async () => false,
  onClaimed: async () => undefined,
  send: async () => null,
  cancel: async () => null,
} as unknown as RoutesDoorHooks;

/** Every hook a module may hold, beside data of each kind the door reads. */
const DOOR = {
  sites: true,
  me: async () => ({ site: 's' }),
  inviteLinks: { roles: ['viewer', 'admin'], admits: async () => true, ttlSeconds: 3600 },
  ownerClaim: { noun: 'site', onClaimed: async () => undefined },
  invites: { roles: ['viewer'], send: async () => null, cancel: async () => null },
  members: { roles: ['viewer', 'admin'] },
  skipped: undefined,
};

const throughJson = (door: object) => JSON.parse(JSON.stringify(doorDeclarationOf(door))) as unknown;

describe('the door module as data', () => {
  it('bridges to the same door as the module it was read from', () => {
    const declared = readDoorDeclaration<typeof DOOR>(throughJson(DOOR));
    expect(declared.me).toBe(ROUTES_FACET_HOOK);
    expect(bridgedDoorOptions(declared, hooks)).toEqual(bridgedDoorOptions(DOOR, hooks));
  });

  it('refuses code outside the hooks, and what JSON would not carry, naming where it is', () => {
    expect(() => doorDeclarationOf({ ...DOOR, members: { roles: [], filter: () => true } })).toThrow(/DOOR\.members\.filter is code/);
    expect(() => doorDeclarationOf({ inviteLinks: { roles: [new Date(0)] } })).toThrow(/DOOR\.inviteLinks\.roles\[0\] is a Date/);
    expect(() => doorDeclarationOf({ limit: 1n })).toThrow(/DOOR\.limit is a bigint/);
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(() => doorDeclarationOf(loop)).toThrow(/DOOR\.self is reached twice/);
  });

  it('reads no other value, version, or marker where no hook goes', () => {
    const good = throughJson(DOOR) as { door: Record<string, unknown> };
    expect(() => readDoorDeclaration(DOOR)).toThrow(/kind undefined/);
    expect(() => readDoorDeclaration({ ...good, version: 2 })).toThrow(/version 2/);
    expect(() => readDoorDeclaration({ ...good, door: { ...good.door, sites: ROUTES_FACET_HOOK } })).toThrow(/DOOR\.sites marks a hook/);
    expect(() => readDoorDeclaration({ ...good, door: { me: () => ({}) } })).toThrow(/DOOR\.me is a function/);
  });
});
