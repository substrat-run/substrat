import { scopeId as scopeIdSchema, tenantId as tenantIdSchema, type PlatformActorId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { SERVICE_TOKEN_HEADER, type BuilderAuth, type BuilderIdentity } from './auth.js';
import { hasTokenPrefix, openToken, signToken } from './token-codec.js';

/**
 * Scope-builder tokens (D-94): what the studio pushes with for a person the app holding a scope let
 * build there.
 *
 *   `ssb1.<b64url payload>.<b64url HMAC-SHA256 sig>`
 *
 * The studio reaches the control plane with the platform's own credential, which the plane cannot
 * tell from any other use of it. D-94 has the platform, not the studio alone, hold what such a
 * builder may do, so the bounds ride a credential of their own. It authenticates as a `builder`
 * confined to the tenant holding the scope and carrying the scope (`BuilderIdentity.scope`), and
 * the plane narrows that principal to the deploy routes, a plugin, and uses that bind to the app
 * serving the scope.
 *
 * Minted by the plane only when the app has just answered that the login may build there (the
 * admission `studioBuilderAnswerFor` writes), and it EXPIRES: a refused or withdrawn answer stops a
 * push within the answer's own lifetime, `STUDIO_BUILDER_ANSWER_TTL_MS`. The expiry is judged when
 * a request starts. A build may outlast it, so the app is asked about the login again just before the
 * release is published (`stillMayBuild`), which is why the claim carries the verified address as well.
 *
 * Its prefix is inside the signed input (`token-codec.ts`), so no other kind of token signed with
 * the same key is accepted as this one, or the reverse. The claim names no actor:
 * who a row is audited as is the host's, as for a tenant token.
 */
const PREFIX = 'ssb1';

interface ScopeBuilderClaim {
  v: 1;
  tenantId: string;
  tenantSlug: string;
  scopeId: string;
  issuer: string;
  sub: string;
  verifiedEmail: string | null;
  /** Epoch milliseconds after which the token is refused. */
  exp: number;
}

export interface ScopeBuilderGrant {
  tenantId: TenantId;
  tenantSlug: string;
  scopeId: ScopeId;
  issuer: string;
  sub: string;
  verifiedEmail: string | null;
}

/** Mint a scope-builder token valid for `ttlMs` from `now`. */
export async function mintScopeBuilderToken(secret: string, grant: ScopeBuilderGrant, now: number, ttlMs: number): Promise<string> {
  const claim: ScopeBuilderClaim = { v: 1, ...grant, exp: now + ttlMs };
  return signToken(PREFIX, secret, claim);
}

/** Verify a scope-builder token at `now` → its grant, or null (bad prefix, shape, signature, or expired). */
export async function verifyScopeBuilderToken(secret: string, token: string, now: number): Promise<ScopeBuilderGrant | null> {
  const opened = await openToken(PREFIX, secret, token);
  if (opened === null) return null;
  try {
    const claim = opened as ScopeBuilderClaim;
    if (claim.v !== 1 || typeof claim.exp !== 'number' || now >= claim.exp) return null;
    if (typeof claim.tenantSlug !== 'string' || !claim.tenantSlug) return null;
    if (typeof claim.issuer !== 'string' || !claim.issuer || typeof claim.sub !== 'string' || !claim.sub) return null;
    if (claim.verifiedEmail !== null && (typeof claim.verifiedEmail !== 'string' || !claim.verifiedEmail)) return null;
    return {
      tenantId: tenantIdSchema.parse(claim.tenantId),
      tenantSlug: claim.tenantSlug,
      scopeId: scopeIdSchema.parse(claim.scopeId),
      issuer: claim.issuer,
      sub: claim.sub,
      verifiedEmail: claim.verifiedEmail,
    };
  } catch {
    return null;
  }
}

/**
 * A `BuilderAuth` over scope-builder tokens: reads `x-service-token`, handles only `ssb1.…`
 * values (anything else → null, so every other reader is untouched), and returns a builder of the
 * tenant holding the scope, bound to it. `actor` is the audited subject the host supplies.
 */
export function scopeBuilderTokenAuth(secret: string, actor: PlatformActorId, now: () => number = Date.now): BuilderAuth {
  return async (request): Promise<BuilderIdentity | null> => {
    const presented = request.headers.get(SERVICE_TOKEN_HEADER);
    if (!presented || !hasTokenPrefix(PREFIX, presented)) return null;
    const grant = await verifyScopeBuilderToken(secret, presented, now());
    if (!grant) return null;
    return {
      actor,
      tenantId: grant.tenantId,
      tenantSlug: grant.tenantSlug,
      scope: { scopeId: grant.scopeId, issuer: grant.issuer, sub: grant.sub, verifiedEmail: grant.verifiedEmail },
    };
  };
}
