/**
 * Whom a credential may name as an install's owner. Staff name anybody. Everyone else names the person the
 * request is made for, so an install is never given to somebody who did not ask for it. The one credential
 * with no person that names an owner is the studio's plugin install, which seats an id derived from the
 * scope and hands the seat to a verified address.
 */
import { PLATFORM_IDENTITY_PROVIDER, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import type { Principal } from './auth.js';
import { studioOwnerOf } from './studio-install.js';

/**
 * The principal in `tenantId` that the request is made for, or null when the credential names no person:
 * a push token, a build or scope builder's sign-in, or a team credential minted for nobody.
 */
export async function memberFor(
  principal: Principal,
  tenantId: TenantId,
  admin: Pick<HostAdmin, 'resolveIdentity'>,
): Promise<PrincipalId | null> {
  if (principal.kind === 'tenant') return principal.onBehalfOf?.principal ?? null;
  if (principal.kind !== 'builder' || !principal.person || principal.scope || principal.build) return null;
  return (await admin.resolveIdentity(tenantId, PLATFORM_IDENTITY_PROVIDER, principal.person.id))?.principal ?? null;
}

/** The refusal to answer with, or null when this credential may name `owner`. */
export async function ownerNamingRefusal(
  principal: Principal,
  named: {
    tenantId: TenantId;
    owner: string;
    /** Set on the install route only: the one a studio plugin install comes through. */
    studioSeat?: { scopeId: ScopeId; ownerEmail: string | undefined };
  },
  admin: Pick<HostAdmin, 'resolveIdentity'>,
): Promise<string | null> {
  if (principal.kind === 'staff') return null;
  const member = await memberFor(principal, named.tenantId, admin);
  if (member !== null && member === named.owner) return null;
  if (principal.kind === 'tenant' && !principal.onBehalfOf && named.studioSeat?.ownerEmail) {
    if (named.owner === (await studioOwnerOf(named.studioSeat.scopeId))) return null;
  }
  if (principal.kind === 'builder' && !principal.person) {
    return 'a push token names no owner, so it adds no scope. Sign in as the person who will own it, or ask platform staff.';
  }
  return (
    'an install can name only the person signing in as its owner. Run it signed in as the person who will own the ' +
    'app, or ask platform staff.'
  );
}
