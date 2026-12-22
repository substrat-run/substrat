import { z } from 'zod';
import { scopeId } from './ids.js';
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

/** What a view of a logout's payload shows as it is: the app, and the mark a settle leaves. */
const SHOWN = new Set(['scopeId', '_substratCleared']);

/**
 * An intent as a person may see it. A pending logout still holds its signed token, which stays
 * between the issuer, the platform and the app; every other intent is returned unchanged. Every field
 * but the known ones is hidden, so a token under a misspelled name does not show either.
 */
export function viewedPlatformRequest(entry: PlatformRequestEntry): PlatformRequestEntry {
  if (entry.kind !== DELIVER_LOGOUT_KIND || !isPlatformRequest(entry)) return entry;
  const { payload } = entry;
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return { ...entry, payload: '[redacted]' };
  return { ...entry, payload: Object.fromEntries(Object.entries(payload).map(([k, v]) => [k, SHOWN.has(k) ? v : '[redacted]'])) };
}
