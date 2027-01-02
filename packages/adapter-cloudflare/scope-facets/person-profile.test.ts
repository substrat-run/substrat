/**
 * K-63, #3466: the one door a facet has to the platform's profile copy of a person
 * (`ScopePlatformHandle.personProfile`), asked by a hostile bundle. A facet's env is empty, so the
 * supervisor makes the read, with the reader the script was given (`PeopleScopeDO`, fixture/worker.ts).
 * That an app's `ctx.personProfile` answers alike in both forms is `people-entry/`'s to hold.
 *
 * What it holds:
 *   - the facet names a person and nothing else: the tenant is the pinned one and the scope the one the
 *     object is named for, whatever a bundle adds to its call;
 *   - only the contract's fields come back, whatever the store holds beside them;
 *   - a read before a tenant is pinned, a read naming no person, and a read in an app that declares no
 *     people's source are refused, and none of them reaches the store;
 *   - the facet is handed the switch and the handle, never a binding.
 *
 * Every scope is fresh: storage carries across `it`s in this pool.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { OWNER_ROLE_KEY } from './fixture/module.js';
import { PLATFORM_ROLES } from './fixture/platform-module.js';
import { platformHost, profileReads, type FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
const person = principalId.parse(ulid());

interface PeopleStub {
  reach(): Promise<{ envKeys: string[]; ambientEnvKeys: string[]; switches: Record<string, unknown>; handle: boolean }>;
  profileAsk(args: unknown[]): Promise<{ value: unknown; error: string | null }>;
}
const stub = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s)) as DurableObjectStub & PeopleStub;

/** A provisioned scope, its tenant pinned by the platform's first call to it. */
async function pinnedScope(ns: DurableObjectNamespace) {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const host = platformHost(ns);
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'pin' });
  return { t, s };
}

describe("a facet's read of the profile copy, through its supervisor (K-63, #3466)", () => {
  it("reads this scope's own copy whatever else the bundle names, and only the contract's fields", async () => {
    const { t, s } = await pinnedScope(e.PEOPLE_SCOPE);
    const before = profileReads.length;
    const own = { value: { name: `person ${person}`, email: 'anna@people.example' }, error: null };
    expect(await stub(e.PEOPLE_SCOPE, s).profileAsk([person])).toEqual(own);
    // Another tenant and scope, in any shape a bundle might try past the person.
    const other = { tenantId: ulid(), scopeId: ulid(), principal: person };
    expect(await stub(e.PEOPLE_SCOPE, s).profileAsk([person, other.tenantId, other.scopeId])).toEqual(own);
    expect(await stub(e.PEOPLE_SCOPE, s).profileAsk([person, other])).toEqual(own);
    const at = { tenantId: t, scopeId: s, principal: person };
    expect(profileReads.slice(before)).toEqual([at, at, at]);

    const reach = await stub(e.PEOPLE_SCOPE, s).reach();
    expect(reach).toMatchObject({ handle: true, switches: { personProfiles: true }, ambientEnvKeys: [] });
    expect(reach.envKeys.filter((k) => !k.startsWith('SUBSTRAT_VER'))).toEqual([]);
  });

  it('refuses a read before a tenant is pinned, and one that names no person, reaching no store', async () => {
    const before = profileReads.length;
    expect((await stub(e.PEOPLE_SCOPE, scopeId.parse(ulid())).profileAsk([person])).error).toMatch(/no tenant is pinned/);

    const { s } = await pinnedScope(e.PEOPLE_SCOPE);
    const at = { tenantId: ulid(), scopeId: ulid(), principal: person };
    for (const args of [[], [null], [at], [[person]]]) {
      expect((await stub(e.PEOPLE_SCOPE, s).profileAsk(args)).error, JSON.stringify(args)).toMatch(/names no person/);
    }
    expect(profileReads.length).toBe(before);
  });

  it('refuses every read in an app that declares no source for its people', async () => {
    const { s } = await pinnedScope(e.SCOPE_WORK_SCOPE);
    expect((await stub(e.SCOPE_WORK_SCOPE, s).profileAsk([person])).error).toMatch(/takes its people from no other app/);
  });
});
