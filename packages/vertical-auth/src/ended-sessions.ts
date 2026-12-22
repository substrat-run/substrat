/**
 * The sessions an issuer said have ended (OpenID Connect Back-Channel Logout 1.0).
 *
 * This app's session is a signed cookie, so nothing here lists the sessions there are: a cookie
 * is valid until it expires. What is kept instead is what has ENDED, for as long as a cookie from
 * before it could still be presented. One table per tenant's identity directory, not per scope,
 * because a session may be shared across a tenant's scopes (`OidcRpConfig.cookieDomain`).
 */
import type { LogoutToken, SessionRef } from '@substrat-run/oidc-rp';
import type { RegistrySql } from './site-registry.js';
import type { IdentityStub } from './identity-do.js';

/**
 * `kind` says what `value` is, and which sessions the row ends:
 *
 * - `sid`: an issuer session. The app sessions signed in from it, whenever they were made.
 * - `sub`: a person. Each of their sessions made up to `ended_at`.
 * - `unnamed`: a person, one of whose issuer sessions ended. Their sessions made up to `ended_at`
 *   that name no issuer session: any of them may be the one, so each ends and asks to sign in again.
 */
export const ENDED_SESSION_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS ended_session (kind TEXT NOT NULL, value TEXT NOT NULL, issuer TEXT NOT NULL,
    ended_at TEXT NOT NULL, recorded_at TEXT NOT NULL, PRIMARY KEY (kind, value, issuer))`,
  `CREATE INDEX IF NOT EXISTS ended_session_recorded_at ON ended_session (recorded_at)`,
];

/**
 * How long a row is kept: `SESSION_MAXAGE` in `@substrat-run/oidc-rp`, restated as
 * `SESSION_REFRESH_MAX_AGE_MS` is, and held equal by a test. By then every session from before it
 * has expired by itself.
 */
export const ENDED_SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Rows a single sweep deletes at most. */
export const ENDED_SESSION_SWEEP_BATCH = 32;

export interface EndedSessions {
  /**
   * Record what a verified logout token ends. Repeating one renews how long it is kept, and ends
   * nothing new unless the issuer's clock runs ahead: `issuedAt` then moves with ours, up to the
   * token's own `iat` and by 60 seconds at most.
   */
  record(token: LogoutToken): Promise<void>;
  /** The issuers that ended this session; empty while it stands. The caller reads its own out of them. */
  endedBy(session: SessionRef): Promise<string[]>;
}

export interface SqlEndedSessionsOptions {
  now?: () => Date;
  maxAgeMs?: number;
  sweepBatch?: number;
}

/**
 * Over the directory's own SQL seam; the caller runs {@link ENDED_SESSION_DDL} first. Every
 * `record` first deletes up to `sweepBatch` expired rows and writes at most two, so they cannot
 * pile up.
 */
export function sqlEndedSessions(sql: RegistrySql, options: SqlEndedSessionsOptions = {}) {
  const now = options.now ?? (() => new Date());
  const maxAgeMs = options.maxAgeMs ?? ENDED_SESSION_MAX_AGE_MS;
  const batch = options.sweepBatch ?? ENDED_SESSION_SWEEP_BATCH;
  return {
    record(token: LogoutToken): void {
      const at = now();
      sql.exec(
        `DELETE FROM ended_session WHERE rowid IN
           (SELECT rowid FROM ended_session WHERE recorded_at < ? ORDER BY recorded_at LIMIT ?)`,
        new Date(at.getTime() - maxAgeMs).toISOString(),
        batch,
      );
      const put = (kind: 'sid' | 'sub' | 'unnamed', value: string) =>
        sql.exec(
          // A retry delivered late must not bring an older end back over a newer one.
          `INSERT INTO ended_session (kind, value, issuer, ended_at, recorded_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(kind, value, issuer) DO UPDATE SET ended_at = max(ended_at, excluded.ended_at), recorded_at = excluded.recorded_at`,
          kind,
          value,
          token.issuer,
          token.issuedAt,
          at.toISOString(),
        );
      // §2.4: with a `sid` one session ended; without one, every session of the person.
      if (token.sid !== undefined) put('sid', token.sid);
      if (token.sub !== undefined) put(token.sid === undefined ? 'sub' : 'unnamed', token.sub);
    },
    endedBy(session: SessionRef): string[] {
      const rows = sql.exec(
        `SELECT DISTINCT issuer FROM ended_session
          WHERE (kind = 'sub' AND value = ? AND ended_at >= ?)
             OR (kind = ? AND value = ? AND (kind = 'sid' OR ended_at >= ?))`,
        session.sub,
        session.issuedAt,
        ...(session.issuerSid === undefined ? ['unnamed', session.sub] : ['sid', session.issuerSid]),
        session.issuedAt,
      );
      return [...rows].map((r) => r.issuer as string);
    },
  };
}

/** What the identity directory answers `authWiring` about one session. */
export interface AskedSession {
  session: SessionRef;
  endedBy: string[];
}

/**
 * {@link EndedSessions} over the tenant's identity DO. `asked` is the answer that already came
 * with `authWiring`, so the session a request carries costs no call of its own.
 */
export function identityEndedSessions(
  directory: Pick<IdentityStub, 'recordLogout' | 'sessionEndedBy'>,
  asked?: AskedSession,
): EndedSessions {
  return {
    record: (token) => directory.recordLogout(token),
    endedBy: async (session) =>
      asked && sameSession(asked.session, session) ? asked.endedBy : directory.sessionEndedBy(session),
  };
}

const sameSession = (a: SessionRef, b: SessionRef): boolean =>
  a.sub === b.sub && a.issuedAt === b.issuedAt && a.issuerSid === b.issuerSid;
