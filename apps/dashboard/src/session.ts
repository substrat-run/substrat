/**
 * Who a request's session cookie says is asking: the one place this worker verifies it.
 *
 * The cookie is signed and good for seven days, so its signature cannot say that the session has
 * since ended at the issuer. The issuer says so itself, by back-channel logout
 * (`mountBackchannelLogout`), and every read of the cookie asks for it here.
 */
import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { envForIdp, peekSessionRef, readCookie, SESSION_COOKIE, verifySession, type OidcEnv, type SessionUser } from '@substrat-run/oidc-rp';
import { BACKCHANNEL_LOGOUT_PATH, receiveBackchannelLogout, sessionHasEnded } from '@substrat-run/vertical-auth/backchannel-logout';
import { deploymentEndedSessions } from '@substrat-run/vertical-auth/ended-sessions-do';

export interface SessionEnv extends OidcEnv {
  /**
   * The sessions the issuer ended. Optional for a local run and a test that signs nobody out;
   * `wrangler.jsonc` binds it in both deployed environments, and `test/session.test.ts` holds that.
   */
  ENDED_SESSIONS?: DurableObjectNamespace;
}

/** Every issuer a sign-in here may come from: the default, and the alternate when it is set up. */
function issuersOf(env: OidcEnv): OidcEnv[] {
  const alternate = envForIdp(env, 'alt');
  return alternate ? [env, alternate] : [env];
}

const asked = new WeakMap<Request, Promise<SessionUser | null>>();

/**
 * The signed-in person, or `null` for no session, an invalid one and one that ended. Answered once
 * for each request, however many handlers ask, and never remembered past it. A store that cannot
 * answer is a 503: an ended session must not pass because nobody could be asked.
 */
export function signedInUser<B extends SessionEnv>(c: Context<{ Bindings: B }>): Promise<SessionUser | null> {
  const known = asked.get(c.req.raw);
  if (known) return known;
  const answer = standingSession(c.env, readCookie(c.req.header('cookie'), SESSION_COOKIE));
  asked.set(c.req.raw, answer);
  return answer;
}

async function standingSession(env: SessionEnv, cookie: string | undefined): Promise<SessionUser | null> {
  const user = await verifySession(env, cookie);
  if (!user || !env.ENDED_SESSIONS) return user;
  // Of a cookie just verified, so what it claims is what was signed.
  const session = peekSessionRef(cookie);
  if (!session) return null;
  try {
    const ended = await sessionHasEnded(deploymentEndedSessions(env.ENDED_SESSIONS), session, issuersOf(env).map((one) => one.OIDC_ISSUER));
    return ended ? null : user;
  } catch (cause) {
    console.error('dashboard.session.unjudged', { reason: cause instanceof Error ? cause.message : String(cause) });
    throw new HTTPException(503, { message: 'your session could not be checked, try again', cause });
  }
}

/** Where the issuer posts a logout token. The token is the credential, so no session is asked for. */
export function mountBackchannelLogout<B extends SessionEnv>(app: Hono<{ Bindings: B }>): void {
  app.post(BACKCHANNEL_LOGOUT_PATH, (c) => {
    const env: SessionEnv = c.env;
    // Nowhere to keep it is not a logout taken.
    if (!env.ENDED_SESSIONS) throw new HTTPException(503, { message: 'this deployment keeps no ended sessions' });
    return receiveBackchannelLogout(c.req.raw, issuersOf(env), deploymentEndedSessions(env.ENDED_SESSIONS));
  });
}
