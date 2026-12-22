import { z } from 'zod';
import { scopeId, type ScopeId } from './ids.js';
import { isPlatformRequest, type PlatformRequestEntry } from './platform-request.js';

/**
 * A back-channel logout as a platform intent: an issuer asks the platform to tell one app that a
 * session ended (OpenID Connect Back-Channel Logout 1.0). The issuer names the app's SCOPE and never
 * an address: the platform takes the hostname from its own directory, so an issuer cannot have it
 * call anywhere else, and it reaches only apps of the tenant the request was read from.
 */
export const DELIVER_LOGOUT_KIND = 'deliver-logout';

/** Where an app takes its issuer's logout (`@substrat-run/vertical-auth`), and where the platform posts it. */
export const BACKCHANNEL_LOGOUT_PATH = '/api/auth/backchannel-logout';

/**
 * How long a delivery is retried, from the request. A token has to stay valid at least this long
 * after the request is written, or the last retries are refused as expired instead of delivered.
 */
export const DELIVER_LOGOUT_WINDOW_MS = 24 * 60 * 60_000;

export const deliverLogoutRequest = z
  .object({
    /** The app's scope, in the same tenant as the issuer that asks. */
    scopeId,
    /** The signed logout token, for that app's client: a compact JWS. */
    logoutToken: z
      .string()
      .max(8192)
      .regex(/^[\w-]+\.[\w-]+\.[\w-]+$/),
  })
  .strict();
export type DeliverLogoutRequest = z.infer<typeof deliverLogoutRequest>;

/**
 * A logout's payload once its token is gone. Strict, down to each value: the payload is whatever the
 * issuer wrote, so a mark that merely looks like this one can hold the token itself.
 */
export const clearedLogoutRequest = z
  .object({
    scopeId: scopeId.optional(),
    _substratCleared: z
      .object({ reason: z.enum(['settled', 'handed-off']), at: z.string().datetime(), fields: z.tuple([z.literal('logoutToken')]) })
      .strict(),
  })
  .strict();

/** The app a logout's payload names, when it is a scope id and nothing else; else nothing. */
export function logoutTargetOf(payload: unknown): { scopeId?: ScopeId } {
  const named = z.object({ scopeId }).safeParse(payload);
  return named.success ? named.data : {};
}

/**
 * An intent as a person may see it. A pending logout still holds its signed token, which stays
 * between the issuer, the platform and the app; every other intent is returned unchanged. Only the
 * app is shown, so a token written under another name does not show either.
 */
export function viewedPlatformRequest(entry: PlatformRequestEntry): PlatformRequestEntry {
  if (entry.kind !== DELIVER_LOGOUT_KIND || !isPlatformRequest(entry)) return entry;
  if (clearedLogoutRequest.safeParse(entry.payload).success) return entry;
  return { ...entry, payload: { ...logoutTargetOf(entry.payload), logoutToken: '[redacted]' } };
}
