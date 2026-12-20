import { platformActorId, tenantId as tenantIdSchema, verticalSlug, z, type TenantId } from '@substrat-run/contracts';
import { SERVICE_TOKEN_HEADER, type BuilderAuth, type BuilderIdentity } from './auth.js';
import { buildRevision } from './built-version.js';
import { pushActorFor } from './push-token.js';
import { hasTokenPrefix, openToken, signToken } from './token-codec.js';

/**
 * Build tokens (D-66): the credential that starts one platform build of one commit, and nothing else.
 *
 *   `sbt1.<b64url payload>.<b64url HMAC-SHA256 sig>`
 *
 * A push to a connected GitHub repository builds the app with nobody signed in. The dashboard, which
 * judges the push, is kept off the deploy and build routes by its own tenant credential, so the
 * build rides a credential of its own: it names the tenant, the app and the commit, and the plane
 * confines it to `POST /verticals/:slug/builds` for exactly those (`BuilderIdentity.build`).
 *
 * Minted by `POST /build-tokens`, staff only, so neither a tenant's credential nor this one can mint
 * another, and only once a push has passed every rule. It EXPIRES after `BUILD_TOKEN_TTL_MS`: the
 * holder spends it at once and stores it nowhere. Withdrawing the team owner's consent stops the
 * minting, and rotating the signing key refuses every token already out. The expiry is judged when the
 * request starts, so a build that outlasts it still publishes.
 *
 * Nothing is stored when one is used, yet using it again starts nothing more: it carries the build's
 * id, which the builder accepts once and answers a repeat with, and the version label, of which an app
 * has one.
 *
 * Its prefix is inside the signed input (`token-codec.ts`), so no other kind of token signed with the
 * same key is accepted as this one, or the reverse. The claim names no actor: what it starts is
 * recorded as the tenant's CI pushes are (`pushActorFor`).
 */
const PREFIX = 'sbt1';

/** A build's id: a ULID. */
export const buildIdSchema = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);

/** How long a build token is accepted: room for the one request it is minted for. */
export const BUILD_TOKEN_TTL_MS = 10 * 60_000;

/** The one build a token starts. */
export interface BuildGrant {
  tenantId: TenantId;
  tenantSlug: string;
  /** The app's registry slug, the tenant's prefix included. */
  vertical: string;
  /** The commit to build, whole. */
  revision: string;
  /** The version label it releases as. */
  version: string;
  /** The id the build is accepted under: the builder accepts an id once. */
  buildId: string;
}

interface BuildClaim extends BuildGrant {
  v: 1;
  /** Epoch milliseconds after which the token is refused. */
  exp: number;
}

/** Mint a build token valid for `ttlMs` from `now`. */
export async function mintBuildToken(secret: string, grant: BuildGrant, now: number, ttlMs = BUILD_TOKEN_TTL_MS): Promise<string> {
  const claim: BuildClaim = { v: 1, ...grant, exp: now + ttlMs };
  return signToken(PREFIX, secret, claim);
}

/** Verify a build token at `now` → its grant, or null (bad prefix, shape, signature, or expired). */
export async function verifyBuildToken(secret: string, token: string, now: number): Promise<BuildGrant | null> {
  const opened = await openToken(PREFIX, secret, token);
  if (opened === null) return null;
  try {
    const claim = opened as BuildClaim;
    if (claim.v !== 1 || typeof claim.exp !== 'number' || now >= claim.exp) return null;
    if (typeof claim.tenantSlug !== 'string' || !claim.tenantSlug) return null;
    return {
      tenantId: tenantIdSchema.parse(claim.tenantId),
      tenantSlug: claim.tenantSlug,
      vertical: verticalSlug.parse(claim.vertical),
      revision: buildRevision.parse(claim.revision),
      version: z.string().min(1).parse(claim.version),
      buildId: buildIdSchema.parse(claim.buildId),
    };
  } catch {
    return null;
  }
}

/**
 * A `BuilderAuth` over build tokens: reads `x-service-token`, handles only `sbt1.…` values (anything
 * else → null, so every other reader is untouched), and returns a builder of the tenant, bound to
 * the one build.
 */
export function buildTokenAuth(secret: string, now: () => number = Date.now): BuilderAuth {
  return async (request): Promise<BuilderIdentity | null> => {
    const presented = request.headers.get(SERVICE_TOKEN_HEADER);
    if (!presented || !hasTokenPrefix(PREFIX, presented)) return null;
    const grant = await verifyBuildToken(secret, presented, now());
    if (!grant) return null;
    return {
      actor: platformActorId.parse(await pushActorFor(grant.tenantId)),
      tenantId: grant.tenantId,
      tenantSlug: grant.tenantSlug,
      build: { vertical: grant.vertical, revision: grant.revision, version: grant.version, buildId: grant.buildId },
    };
  };
}
