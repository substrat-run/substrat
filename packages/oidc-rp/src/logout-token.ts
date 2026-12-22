import { errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { discoverIssuer } from './discovery.js';
import { jwksFor } from './jwks.js';

/** The member of `events` that makes a token a logout token. */
const LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';
/** How far the issuer's clock may be from ours. Its tokens live about two minutes. */
const CLOCK_TOLERANCE_SEC = 60;

/** What an issuer says has ended. At least one of `sid` and `sub` is set. */
export interface LogoutToken {
  issuer: string;
  /** One session at the issuer: `issuerSid` on the app sessions signed in from it. */
  sid?: string;
  /** The person. With no `sid`, every session they have here. */
  sub?: string;
  /** When the issuer said it, as ISO 8601: a session made after this is not the one that ended. Never later than now. */
  issuedAt: string;
}

/** The token itself is no good: answer 400. Sending the same one again does not help. */
export class LogoutTokenRefused extends Error {
  override readonly name = 'LogoutTokenRefused';
}

/**
 * Verify the `logout_token` an issuer posts when a session ends there (OpenID Connect
 * Back-Channel Logout 1.0 §2.6), against `OIDC_ISSUER` and `OIDC_CLIENT_ID`.
 *
 * Throws `LogoutTokenRefused` for a token that must not be acted on. Any other error means the
 * issuer's discovery document or keys could not be read, so the token was never judged and the
 * issuer may send it again.
 *
 * It keeps no `jti`, so a replay inside the token's life verifies again. A caller that ends only
 * sessions made up to `issuedAt` loses little by that: `issuedAt` is never later than the token's own
 * `iat`, so no replay reaches past it. From an issuer whose clock runs ahead it does move, with our
 * clock, until it gets to that `iat`: 60 seconds at most.
 */
export async function verifyLogoutToken(env: { OIDC_ISSUER: string; OIDC_CLIENT_ID: string }, token: string): Promise<LogoutToken> {
  const d = await discoverIssuer(env.OIDC_ISSUER);
  const jwks = jwksFor(d);
  let unreadable: { cause: unknown } | undefined;
  const keys: JWTVerifyGetKey = async (header, jws) => {
    try {
      return await jwks(header, jws);
    } catch (cause) {
      // These say the keys were read and none is this token's; anything else, that they were not.
      const judged = cause instanceof errors.JWKSNoMatchingKey || cause instanceof errors.JWKSMultipleMatchingKeys || cause instanceof errors.JOSENotSupported;
      if (!judged) unreadable = { cause };
      throw cause;
    }
  };

  let payload: JWTPayload;
  let typ: unknown;
  try {
    const verified = await jwtVerify(token, keys, {
      issuer: d.issuer,
      audience: env.OIDC_CLIENT_ID,
      requiredClaims: ['iat', 'exp', 'jti'],
      clockTolerance: CLOCK_TOLERANCE_SEC,
    });
    payload = verified.payload;
    typ = verified.protectedHeader.typ;
  } catch (err) {
    if (unreadable) throw unreadable.cause;
    throw new LogoutTokenRefused(err instanceof Error ? err.message : 'not a verifiable token', { cause: err });
  }

  // `logout+jwt` is recommended, not required, and issuers send the generic `JWT` or nothing.
  // Any other type is a token made for something else.
  const type = typeof typ === 'string' ? typ.toLowerCase().replace(/^application\//, '') : typ;
  if (type !== undefined && type !== 'logout+jwt' && type !== 'jwt') throw new LogoutTokenRefused(`unexpected typ '${typ}'`);
  const event = (payload['events'] as Record<string, unknown> | null | undefined)?.[LOGOUT_EVENT];
  if (typeof event !== 'object' || event === null || Array.isArray(event)) throw new LogoutTokenRefused('no back-channel logout event');
  // Prohibited so that an ID token can never pass for a logout token, nor the reverse.
  if ('nonce' in payload) throw new LogoutTokenRefused('a logout token carries no nonce');
  stringClaim(payload, 'jti');
  const sid = stringClaim(payload, 'sid');
  const sub = stringClaim(payload, 'sub');
  if (sid === undefined && sub === undefined) throw new LogoutTokenRefused('neither sid nor sub');

  const now = Date.now();
  const issued = payload.iat! * 1000;
  if (issued > now + CLOCK_TOLERANCE_SEC * 1000) throw new LogoutTokenRefused('issued in the future');
  const issuedAt = new Date(Math.min(issued, now));
  if (Number.isNaN(issuedAt.getTime())) throw new LogoutTokenRefused('iat is not a date');
  return {
    issuer: d.issuer,
    ...(sid !== undefined ? { sid } : {}),
    ...(sub !== undefined ? { sub } : {}),
    issuedAt: issuedAt.toISOString(),
  };
}

/** Absent, or a non-empty string. */
function stringClaim(payload: JWTPayload, name: 'jti' | 'sid' | 'sub'): string | undefined {
  const value = payload[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value === '') throw new LogoutTokenRefused(`${name} is not a non-empty string`);
  return value;
}
