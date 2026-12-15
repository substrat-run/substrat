/**
 * The read behind `ctx.personProfile` (K-63): the platform's profile copy of a person, for module code.
 *
 * A dependent app keeps no names or addresses in its own tables. Its door asks the master the person
 * contract's profile question about each person it lets in, and keeps the answer in a store the
 * platform owns: the tenant's identity directory hosted, the dev server's people store locally.
 * Neither is the scope's database, so a scope cannot read it with `ctx.sql`. The host is handed a
 * reader instead, and both hosts answer through {@link readPersonProfile}.
 *
 * Module code reads the copy and has no verb to write it, so the copy stays one the platform knows
 * to erase when the master erases the person.
 */
import { personProfile, type PersonProfile, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';

/** Whose profile, kept where: the operation's own tenant and scope, and the person asked about. */
export interface PersonProfileAt {
  readonly tenantId: TenantId;
  readonly scopeId: ScopeId;
  readonly principal: PrincipalId;
}

/**
 * Where a host reads the profile copy. Answers the kept profile, or null when none is kept for that
 * person in that scope. Its answer is parsed, so a store on another version cannot hand module code
 * a shape the contract does not have.
 */
export type PersonProfileReader = (at: PersonProfileAt) => Promise<unknown>;

/**
 * The profile copy of `at.principal` in the operation's scope, or null. Null too on a host given no
 * reader: an app that is nobody's dependent keeps its people's names in its own tables, and the
 * platform holds no copy for it.
 */
export async function readPersonProfile(reader: PersonProfileReader | undefined, at: PersonProfileAt): Promise<PersonProfile | null> {
  if (reader === undefined) return null;
  return personProfile.nullable().parse(await reader(at));
}
