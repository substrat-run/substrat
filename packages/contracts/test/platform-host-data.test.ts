import { describe, expect, it } from 'vitest';
import { PLATFORM_HOST_DATA_VERSION, PLATFORM_HOST_DOOR_OPTIONS, platformHostData } from '../src/index.js';

const withDoor = (door: Record<string, unknown>) => ({
  v: PLATFORM_HOST_DATA_VERSION,
  app: 'todo',
  ownerRole: 'owner',
  declarations: {},
  operations: {},
  door: { kind: 'door-declaration', version: 1, door },
});

describe('platformHostData: the door options the host takes from the app (RFC §6.4)', () => {
  it("admits the door's own options", () => {
    const own = Object.fromEntries(PLATFORM_HOST_DOOR_OPTIONS.map((k) => [k, true]));
    expect(platformHostData.safeParse(withDoor(own)).success).toBe(true);
  });

  // Every option the entry writes itself, one the host never takes from an app, and one nobody declares yet.
  it.each([
    'directory', 'nodeFor', 'hostFor', 'envSpec', 'join', 'world', 'worldBuild', 'attachments', 'services',
    'people', 'delegations', 'mcpDelegations', 'offers', 'refreshTokens', 'storeCalls', 'signUp', 'declaredEntitlements', 'someFutureOption',
  ])('refuses %s in a door declaration', (key) => {
    const r = platformHostData.safeParse(withDoor({ members: true, [key]: { role: 'owner' } }));
    expect(r.success).toBe(false);
    expect(r.error?.issues).toEqual([expect.objectContaining({ path: ['door', 'door', key] })]);
  });
});
