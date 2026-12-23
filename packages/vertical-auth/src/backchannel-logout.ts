/**
 * The two halves of taking a back-channel logout (OpenID Connect Back-Channel Logout 1.0), for any
 * app that keeps its session in `@substrat-run/oidc-rp`'s signed cookie: the door an issuer posts
 * to, and the question each request asks about its own session. `oidcRpAuthProvider` is built on
 * both. An app that mounts its own sign-in calls them itself, over a store of its own
 * (`EndedSessionsDO`, or the tenant's identity directory).
 */
import { BACKCHANNEL_LOGOUT_PATH, PROBLEM_CONTENT_TYPE, problemForStatus } from '@substrat-run/contracts';
import { LogoutTokenRefused, verifyLogoutToken, type LogoutToken, type SessionRef } from '@substrat-run/oidc-rp';
import { sameIssuer } from '@substrat-run/oidc-rp/discovery';
import type { EndedSessions } from './ended-sessions.js';

export { BACKCHANNEL_LOGOUT_PATH };

/** An issuer the app signs people in at, and the client it is there. */
export interface LogoutIssuer {
  OIDC_ISSUER: string;
  OIDC_CLIENT_ID: string;
}

/**
 * An issuer says a session ended there. 200 once it is recorded; 400 for a token that must not be
 * acted on; 503 when an issuer's keys could not be read, or the logout not recorded, so it may be
 * sent again. The body is a problem document carrying the `error` member §2.8 asks for.
 *
 * With several issuers the token is recorded when one of them vouches for it, and refused for good
 * only when every one of them could be asked.
 */
export async function receiveBackchannelLogout(
  request: Request,
  issuers: readonly LogoutIssuer[],
  ended: Pick<EndedSessions, 'record'>,
): Promise<Response> {
  const [token, ...more] = new URLSearchParams(await request.text()).getAll('logout_token');
  if (!token || more.length > 0) return answer(400, 'invalid_request', 'the body must carry one logout_token');
  const refused: string[] = [];
  let unjudged = false;
  for (const issuer of issuers) {
    let logout: LogoutToken;
    try {
      logout = await verifyLogoutToken(issuer, token);
    } catch (err) {
      if (err instanceof LogoutTokenRefused) {
        refused.push(err.message);
      } else {
        unjudged = true;
        console.error('oidc.backchannel_logout.unjudged', { reason: err instanceof Error ? err.message : String(err) });
      }
      continue;
    }
    try {
      await ended.record(logout);
    } catch (err) {
      console.error('oidc.backchannel_logout.unrecorded', { reason: err instanceof Error ? err.message : String(err) });
      return answer(503, 'temporarily_unavailable', 'the logout could not be recorded');
    }
    return answer(200);
  }
  if (unjudged) return answer(503, 'temporarily_unavailable', "the issuer's keys could not be read");
  const reason = refused.join('; ') || 'no issuer is configured';
  console.warn('oidc.backchannel_logout.refused', { reason });
  return answer(400, 'invalid_request', reason);
}

function answer(status: number, error?: string, detail = ''): Response {
  return new Response(error ? JSON.stringify({ ...problemForStatus(status, detail, BACKCHANNEL_LOGOUT_PATH), error, error_description: detail }) : null, {
    status,
    headers: { 'cache-control': 'no-store', ...(error ? { 'content-type': PROBLEM_CONTENT_TYPE } : {}) },
  });
}

/**
 * Has one of `issuers` ended this session? Another issuer that shares the store has no say over it.
 * A store that cannot answer throws: whether the session stands is then unknown, and it must not
 * be taken as standing.
 */
export async function sessionHasEnded(
  ended: Pick<EndedSessions, 'endedBy'>,
  session: SessionRef,
  issuers: readonly string[],
): Promise<boolean> {
  const by = await ended.endedBy(session);
  return by.some((one) => issuers.some((issuer) => sameIssuer(one, issuer)));
}
