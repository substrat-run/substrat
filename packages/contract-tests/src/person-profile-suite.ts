/**
 * Contract suite for `ctx.personProfile` (K-63): module code reads the platform's profile copy of a
 * person, kept outside the scope, through a reader the host is handed.
 *
 * Both adapters run it with {@link contractPersonProfiles} wired as that reader: the SQLite host as
 * its `personProfiles` option, the Durable Object as `defineScopeDO`'s, so on that adapter the read
 * runs inside workerd, from the scope object, as a deployed dependent's does. The fixture answers an
 * address naming the scope it was asked about, which is how the suite sees that the host asks about
 * the operation's own scope and no other.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId, type PersonProfile, type PrincipalId } from '@substrat-run/contracts';
import { ulid, type PersonProfileReader, type ScopeHost, type ScopeStub } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { addressMod } from './modules.js';

/** The person the fixture keeps a profile for, in every scope. */
export const PROFILED_PRINCIPAL = principalId.parse('01JZ0000000000000000PR0F11');
/** A person the fixture answers off the contract for (an empty name), as a skewed store might. */
export const MALFORMED_PROFILE_PRINCIPAL = principalId.parse('01JZ000000000000000MA1F0RM');

/**
 * The reader both adapters' contract hosts are given: a profile for {@link PROFILED_PRINCIPAL}, whose
 * address names the scope asked about; an answer off the contract for
 * {@link MALFORMED_PROFILE_PRINCIPAL}; and nothing kept for anybody else.
 */
export const contractPersonProfiles: PersonProfileReader = async (at) => {
  if (at.principal === PROFILED_PRINCIPAL) return { name: 'Anna', email: `anna@${at.scopeId.toLowerCase()}.example` };
  if (at.principal === MALFORMED_PROFILE_PRINCIPAL) return { name: '' };
  return null;
};

export function personProfileContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`ctx.personProfile (K-63): ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t1 = tenantId.parse(ulid());
    const s1 = scopeId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    let stub: ScopeStub;

    const read = (principal: PrincipalId) => stub.invoke<PersonProfile | null>('address/profile', { principal });

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(addressMod);
      await host.admin.createTenant(staff, { id: t1, slug: `profile-${ulid().toLowerCase()}`, name: 'Profile Tenant' });
      await host.admin.grantEntitlement(staff, t1, 'address');
      await host.provisionScope(staff, { tenantId: t1, scopeId: s1, vertical: 'address-vertical' });
      await host.admin.activateScope(staff, t1, s1);
      // Somebody else reads Anna's profile: the copy is about the person asked for, not the caller.
      stub = await host.getScope(principalId.parse(ulid()), t1, s1);
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it("answers the copy kept for a person in the operation's own scope, name and address", async () => {
      expect(await read(PROFILED_PRINCIPAL)).toEqual({ name: 'Anna', email: `anna@${s1.toLowerCase()}.example` });
    });

    it('answers null for a person nothing is kept for', async () => {
      expect(await read(principalId.parse(ulid()))).toBeNull();
    });

    it('refuses an answer off the contract rather than hand it to module code', async () => {
      await expect(() => read(MALFORMED_PROFILE_PRINCIPAL)).rejects.toThrow();
    });
  });
}
