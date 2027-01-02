/**
 * K-63, #3466: an app's `ctx.personProfile` answers the same whether its scope runs as an object or as a
 * facet, through the entry the generator writes for an app that declares a people profile and runs both
 * classes (`vitest.people-entry.config.ts`), over the tenant's real identity directory (`IdentityDO`).
 *
 * What it holds: one scope asked the same questions as an object, moved into a facet, and moved back: the
 * names, the nulls and the refusals are the same each time. And a scope that starts in a facet reads a name
 * in its first call, before any call has pinned its tenant.
 *
 * What a hostile facet may not ask is `scope-facets/person-profile.test.ts`'s to hold.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { errorCodeOf, principalId, scopeId, tenantId, type PersonProfile, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { MODULES, OWNER_ROLE_KEY, permissions, ROLES } from './fixture/perms.js';

interface PeopleEnv {
  SCOPE: DurableObjectNamespace;
  SCOPE_SUPERVISED: DurableObjectNamespace;
  AUTH: DurableObjectNamespace;
}
const e = env as unknown as PeopleEnv;
const owner = principalId.parse(ulid());
const newPerson = () => principalId.parse(ulid());

const hostOver = (newScopes?: 'supervised') => {
  const h = new CloudflareScopeHost({ scope: e.SCOPE, supervisedScope: e.SCOPE_SUPERVISED, permissions, ...(newScopes ? { newScopes } : {}) });
  for (const m of MODULES) h.registerModule(m);
  return h;
};
/** The app's host: every call goes where the scope's record says it runs. */
const host = hostOver();

const directory = (t: TenantId) => e.AUTH.get(e.AUTH.idFromName(t));
/** Keep a person's profile as the app's door does, in the directory of `t` for the scope `s`. */
const keep = (t: TenantId, s: ScopeId, principal: PrincipalId, profile: PersonProfile) =>
  (directory(t) as unknown as { savePersonProfile(s: string, p: string, profile: PersonProfile): Promise<void> }).savePersonProfile(s, principal, profile);
const inDirectory = (t: TenantId, sql: string) => runInDurableObject(directory(t), (_i, state) => void state.storage.sql.exec(sql));

/** What a caller is told about one person: the answer, or the refusal as they see it. */
const who = async (h: CloudflareScopeHost, t: TenantId, s: ScopeId, principal: PrincipalId, caller = owner): Promise<unknown> => {
  try {
    return await (await h.getScope(caller, t, s)).invoke('people-fixture/who', { principal });
  } catch (err) {
    const { name, message } = err as Error;
    return { refused: { name, message, code: errorCodeOf(err) } };
  }
};

async function scope(h: CloudflareScopeHost): Promise<{ t: TenantId; s: ScopeId }> {
  const at = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) };
  await h.provisionScopeLocal({ tenantId: at.t, scopeId: at.s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  return at;
}

describe('a person’s name, read in both forms of a generated entry (K-63, #3466)', () => {
  it('answers the same as an object, in a facet, and as an object again', async () => {
    const { t, s } = await scope(host);
    const [anna, bo, elsewhere, abroad, malformed, nobody] = Array.from({ length: 6 }, newPerson) as [PrincipalId, PrincipalId, PrincipalId, PrincipalId, PrincipalId, PrincipalId];
    await keep(t, s, anna, { name: 'Anna', email: 'anna@people.example' });
    await keep(t, s, bo, { name: 'Bo' });
    // Kept for another scope of the tenant, and for this scope's id in another tenant: neither is this scope's.
    await keep(t, scopeId.parse(ulid()), elsewhere, { name: 'Elsewhere' });
    await keep(tenantId.parse(ulid()), s, abroad, { name: 'Abroad' });
    await keep(t, s, malformed, { name: '' });

    const ask = async () => {
      const read = [];
      for (const person of [anna, bo, elsewhere, abroad, nobody, malformed]) read.push(await who(host, t, s, person));
      // Somebody the app gives no role is refused by its own check, before any read.
      const stranger = await who(host, t, s, anna, newPerson());
      // The store cannot answer.
      await inDirectory(t, 'ALTER TABLE person_profile RENAME TO person_profile_away');
      const dead = await who(host, t, s, anna);
      await inDirectory(t, 'ALTER TABLE person_profile_away RENAME TO person_profile');
      return { read, stranger, dead };
    };

    expect(await host.scopeClassLocal(s)).toBe('object');
    const asObject = await ask();
    expect(asObject).toEqual({
      read: [
        { profile: { name: 'Anna', email: 'anna@people.example' } },
        { profile: { name: 'Bo' } },
        { profile: null },
        { profile: null },
        { profile: null },
        { refused: expect.anything() },
      ],
      stranger: { refused: expect.objectContaining({ code: 'permission_denied' }) },
      dead: { refused: expect.objectContaining({ message: expect.stringMatching(/no such table: person_profile/) }) },
    });

    await host.moveScopeIntoFacetLocal(s);
    expect(await host.scopeClassLocal(s)).toBe('supervised');
    expect(await ask()).toEqual(asObject);
    // A name the master changed since the move is the one both forms read: the copy is not the scope's to carry.
    await keep(t, s, bo, { name: 'Bo Berg' });
    expect(await who(host, t, s, bo)).toEqual({ profile: { name: 'Bo Berg' } });

    await host.rollbackScopeFromFacetLocal(s);
    expect(await host.scopeClassLocal(s)).toBe('object');
    expect(await who(host, t, s, bo)).toEqual({ profile: { name: 'Bo Berg' } });
    await keep(t, s, bo, { name: 'Bo' });
    expect(await ask()).toEqual(asObject);
  });

  it('reads a name in the first call of a scope that starts in a facet', async () => {
    const fresh = hostOver('supervised');
    const { t, s } = await scope(fresh);
    expect(await fresh.scopeClassLocal(s)).toBe('supervised');
    const anna = newPerson();
    await keep(t, s, anna, { name: 'Anna' });
    expect(await who(fresh, t, s, anna)).toEqual({ profile: { name: 'Anna' } });
  });
});
