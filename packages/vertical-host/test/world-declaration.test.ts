/**
 * The world module as data (25d A): an entry holding the declaration seats the same cast, and the routes
 * facet's `build` makes the same calls through the bridge as the module's `build` makes in the script.
 */
import { describe, expect, it } from 'vitest';
import { permissionKey, principalId, substratError, tenantId, scopeId } from '@substrat-run/contracts';
import { seatWorldWith, ulid, type SeedWorld, type WorldPersona } from '@substrat-run/kernel';
import { readWorldDeclaration, worldDeclarationOf } from '../src/world-declaration.js';
import { routesWorldBuild } from '../src/routes-door.js';
import { routesFacetHooks } from '../src/routes-facet.js';

const PERSONAS: WorldPersona[] = [
  { sub: 'ada', name: 'Ada', email: 'ada@example.test', role: 'owner' },
  { sub: 'bo', name: 'Bo', email: 'bo@example.test', note: 'a member' },
  { sub: 'cy', name: 'Cy', email: 'cy@example.test', invited: true },
];

const WORLD: SeedWorld = {
  personas: PERSONAS,
  async build(world) {
    for (const p of world.personas) {
      const seat = world.as(p.sub);
      await seat.invoke('app/join', { displayName: p.name });
      await world.grantShape({ to: p.sub, entity: { entityType: 'owner', entityId: seat.principal }, permissions: [permissionKey.parse('app:read')], grantedBy: p.sub });
    }
  },
};

/** Seat `world` over a recording seating, as the door's `seedWorld` does, and answer what it recorded. */
async function seated(world: SeedWorld, invoke?: (operation: string) => unknown): Promise<string[]> {
  const calls: string[] = [];
  let n = 0;
  await seatWorldWith(
    {
      resolve: async () => null,
      principalFor: async () => principalId.parse(`01J0000000000000000000000${n++}`),
      seat: async (p, principal) => void calls.push(`seat ${p.sub} ${principal}`),
      grantShape: async ({ principal, entity, permissions, grantedBy }) =>
        void calls.push(`grant ${principal} ${entity.entityType}/${entity.entityId} ${permissions.join(',')} by ${grantedBy}`),
      invoke: async (p, principal, operation, input) => {
        calls.push(`invoke ${p.sub} ${principal} ${operation} ${JSON.stringify(input)}`);
        return invoke?.(operation) as never;
      },
    },
    { world, build: true },
  );
  return calls;
}

/** The declared world as the entry hands its door: the cast as JSON, the build run through the routes facet's hooks. */
function declared(impl: SeedWorld['build']): SeedWorld {
  const decl = readWorldDeclaration(JSON.parse(JSON.stringify(worldDeclarationOf(WORLD))));
  expect(decl.build).toBe(true);
  const hooks = routesFacetHooks({ worldBuild: impl });
  const tenant = tenantId.parse(ulid());
  const build = routesWorldBuild({
    // The facet the build runs in is the seated node's tenant's.
    hooksFor: (t) => (expect(t).toBe(tenant), hooks),
    target: (calls) => calls,
  });
  return { personas: decl.personas, build: build({ tenantId: tenant, scopeId: scopeId.parse(ulid()) }) };
}

describe('the world module as data', () => {
  it('seats and builds through the routes facet exactly as the module does in the script', async () => {
    expect(await seated(declared(WORLD.build))).toEqual(await seated(WORLD));
  });

  it('refuses a persona the platform did not seat, and hands a refusal back with its code', async () => {
    // The invited persona is not seated, so `as` refuses it in the facet as the kernel's builder does.
    await expect(seated(declared(async (w) => void w.as('cy')))).rejects.toThrow(/no persona 'cy' is seated/);
    const refusal = seated(declared(WORLD.build), () => {
      throw substratError('forbidden', 'not you');
    });
    await expect(refusal).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('refuses code beside build, a field no persona has, and any other value or version', () => {
    expect(() => worldDeclarationOf({ ...WORLD, seed: () => null })).toThrow(/WORLD\.seed is no part of a world/);
    expect(() => worldDeclarationOf({ personas: [{ ...PERSONAS[0], greet: () => 'hi' }] })).toThrow(/WORLD\.personas\[0\]\.greet is code/);
    expect(() => worldDeclarationOf({ personas: [{ ...PERSONAS[0], age: 3 }] })).toThrow(/WORLD\.personas\[0\]\.age is no field/);
    expect(() => worldDeclarationOf({ personas: [PERSONAS[0], PERSONAS[0]] })).toThrow(/names 'ada' twice/);
    const good = JSON.parse(JSON.stringify(worldDeclarationOf(WORLD))) as Record<string, unknown>;
    expect(readWorldDeclaration({ ...good, build: false }).build).toBe(false);
    expect(() => readWorldDeclaration(WORLD)).toThrow(/kind undefined/);
    expect(() => readWorldDeclaration({ ...good, version: 2 })).toThrow(/version 2/);
    expect(() => readWorldDeclaration({ ...good, personas: [{ sub: 'x' }] })).toThrow(/personas\[0\]\.name is not text/);
  });
});
