import { DurableObject } from 'cloudflare:workers';
import type { LogoutToken, SessionRef } from '@substrat-run/oidc-rp';
import { ENDED_SESSION_DDL, identityEndedSessions, sqlEndedSessions, type EndedSessions } from './ended-sessions.js';

/**
 * The sessions an issuer said have ended, for an app that has no tenant identity directory to keep
 * them in: a platform app that signs people in on one hostname. The app exports the class, binds
 * it and calls {@link deploymentEndedSessions}.
 *
 * One object for the whole deployment. A logout token may name a `sid` alone, which says nothing
 * about whose session it was, so there is no key to split them by. It holds this one table and
 * nothing else, so asking it on every request waits for no other work.
 */
export class EndedSessionsDO extends DurableObject {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    for (const statement of ENDED_SESSION_DDL) ctx.storage.sql.exec(statement);
  }

  recordLogout(token: LogoutToken): void {
    sqlEndedSessions(this.ctx.storage.sql).record(token);
  }

  sessionEndedBy(session: SessionRef): string[] {
    return sqlEndedSessions(this.ctx.storage.sql).endedBy(session);
  }
}

/** The deployment's one store, over its binding to {@link EndedSessionsDO}. */
export function deploymentEndedSessions(binding: DurableObjectNamespace): EndedSessions {
  const stub = binding.get(binding.idFromName('ended-sessions'));
  return identityEndedSessions(stub as unknown as Parameters<typeof identityEndedSessions>[0]);
}
