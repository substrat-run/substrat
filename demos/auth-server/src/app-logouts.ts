import { DELIVER_LOGOUT_KIND, DELIVER_LOGOUT_WINDOW_MS, type DeliverLogoutRequest } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import type { SqlExec } from './introspect.js';
import { log } from './log.js';
import type { People } from './people.js';
import { MAX_PENDING_LOGOUTS, PlatformRequestsFull, enqueuePlatformRequest } from './platform-requests.js';

/**
 * Telling the apps that a session ended here (OpenID Connect Back-Channel Logout 1.0), for the
 * apps the platform runs.
 *
 * An app keeps its own session for days after the issuer's has ended. The OAuth plugin's own sender
 * tells a client that registered an address: one POST, from inside this object, never repeated, and
 * nothing at all for the ends this issuer writes in SQL (an erasure, SCIM, a merge). An app the
 * platform runs has registered none. For those the issuer signs the logout token and writes a
 * `deliver-logout` request in its own journal (`platform-requests.ts`); the platform's drain finds
 * the app's address and delivers it, for up to `DELIVER_LOGOUT_WINDOW_MS`.
 *
 * **What a token says decides what the app ends** (`ended-sessions.ts` in `@substrat-run/vertical-auth`):
 *
 *  - *One session ended* (a sign-out, one session revoked): `sid` and `sub`. The app sessions opened
 *    from it, and those of the person that name no issuer session, since any of them may be from it.
 *  - *The person's other sessions ended, and one stays* (a password change that ends the others):
 *    `sid` alone, one token for each that ended, so the apps opened from the one that stays go on.
 *    A client whose ID tokens carry no `sid` gets the `sub` too: its sessions cannot be told apart.
 *  - *The person is shut out* (a password reset, a ban, all sessions revoked, an erasure, a merge that
 *    retires their id): `sub` alone, and one token per app however many sessions they had.
 *
 * **Who is told** is every app that ever got a token for the person (`user_client_activity`, which
 * nothing prunes) or holds one, read BEFORE the rows go. Not only the apps the ended session
 * opened: which those were is known only until its tokens are pruned, and an app the session never
 * opened ends nothing on a `sid` it has not seen.
 *
 * **Which of those are ours to tell** (`platformApps`): a client the platform recorded here for an app
 * of this issuer's own tenant, that registered no address of its own. One that did is the plugin's,
 * so nobody is told twice. An app of another tenant is left out because the platform refuses to
 * deliver to it.
 */

/** Of `MAX_PENDING_LOGOUTS`, what sign-outs may fill. The rest is kept for people who are shut out. */
export const MAX_PENDING_SIGN_OUTS = 100;
/** Sign-outs one app may have waiting, so that an app that is down does not use up everybody's room. */
export const MAX_PENDING_SIGN_OUTS_PER_APP = 32;

/** The drain's window, and an hour for its last attempt and for clocks that disagree. */
export const LOGOUT_TOKEN_LIFETIME_S = (DELIVER_LOGOUT_WINDOW_MS + 60 * 60_000) / 1000;

/**
 * How far ahead of this issuer's clock a token says it was issued. An app ends the sessions it made up
 * to `iat`, by its own clock, and clocks on two machines disagree: measured on the platform, an app
 * was 0.8 s ahead, so a session opened just before a ban counted as newer and stayed for its week. An
 * app takes the earlier of `iat` and its own time, so what this can cost is a sign-in made within
 * these two seconds AFTER the end, which is asked for once more.
 */
export const CLOCK_ALLOWANCE_S = 2;

const LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

/** Every client that ever got a token for this person, or holds one, latest first. A person operation. */
export function clientsOf(sql: SqlExec, userId: string): string[] {
  const rows = sql
    .exec(
      `SELECT client_id FROM (
         SELECT client_id, last_token_at AS at FROM user_client_activity WHERE user_id = ?
         UNION ALL SELECT client_id, created_at FROM oauth_access_token WHERE user_id = ?
         UNION ALL SELECT client_id, created_at FROM oauth_refresh_token WHERE user_id = ?
       ) GROUP BY client_id ORDER BY max(at) DESC, client_id`,
      userId,
      userId,
      userId,
    )
    .toArray() as { client_id: string }[];
  return rows.map((r) => r.client_id);
}

interface PlatformApp {
  clientId: string;
  scopeId: string;
  /** Whether its ID tokens carry `sid`: the plugin adds one only for a client with end-session. */
  namesSessions: boolean;
  /** The origin it gets its tokens from (`noteClientOrigin`). */
  origin: string | null;
}

const ORIGIN_KEY = 'client_origin:';

/** Which of `clientIds` this module tells, in the order given. The issuer's own rows, wherever the people are. */
export function platformApps(sql: SqlExec, tenantId: string, clientIds: readonly string[]): PlatformApp[] {
  if (clientIds.length === 0) return [];
  const rows = sql
    .exec(
      `SELECT c.client_id, a.app_scope_id, c.enable_end_session, o.value AS origin
         FROM json_each(?) wanted
         JOIN oauth_client c ON c.client_id = wanted.value
         JOIN (SELECT client_id, app_scope_id FROM platform_client_redirects
               UNION SELECT client_id, app_scope_id FROM managed_client
               UNION SELECT client_id, preview_scope_id FROM preview_client) a ON a.client_id = c.client_id
         LEFT JOIN config o ON o.key = ? || c.client_id
        WHERE c.backchannel_logout_uri IS NULL
          AND NOT EXISTS (SELECT 1 FROM managed_client m WHERE m.app_scope_id = a.app_scope_id AND m.app_tenant_id <> ?)
          AND NOT EXISTS (SELECT 1 FROM place_app p WHERE p.app_scope_id = a.app_scope_id AND p.tenant_id <> ?)
        ORDER BY wanted.key, a.app_scope_id`,
      JSON.stringify(clientIds),
      ORIGIN_KEY,
      tenantId,
      tenantId,
    )
    .toArray() as { client_id: string; app_scope_id: string; enable_end_session: number | null; origin: string | null }[];
  return rows.map((r) => ({ clientId: r.client_id, scopeId: r.app_scope_id, namesSessions: Boolean(r.enable_end_session), origin: r.origin }));
}

/**
 * Remember which of this issuer's origins a platform app gets its tokens from. An issuer answers as
 * itself on every hostname it has, and an app believes only the one it is configured with; the ban
 * or the SCIM call that ends its sessions may arrive on another. Kept in `config`, for the
 * platform's own apps alone (anybody can register a client), and written only when it changes.
 */
export function noteClientOrigin(sql: SqlExec, clientId: string, origin: string): void {
  const key = ORIGIN_KEY + clientId;
  if (sql.exec('SELECT 1 FROM config WHERE key = ? AND value = ?', key, origin).toArray().length) return;
  const wrote = sql
    .exec(
      `INSERT OR REPLACE INTO config (key, value)
       SELECT ?, ? WHERE EXISTS (SELECT 1 FROM platform_client_redirects WHERE client_id = ?)
         OR EXISTS (SELECT 1 FROM managed_client WHERE client_id = ?)
         OR EXISTS (SELECT 1 FROM preview_client WHERE client_id = ?)
       RETURNING key`,
      key,
      origin,
      clientId,
      clientId,
      clientId,
    )
    .toArray();
  if (!wrote.length) return;
  // A removed client's goes with the next one written.
  sql.exec(
    `DELETE FROM config WHERE substr(key, 1, ?) = ? AND substr(key, ? + 1) NOT IN (SELECT client_id FROM oauth_client)`,
    ORIGIN_KEY.length,
    ORIGIN_KEY,
    ORIGIN_KEY.length,
  );
}

/** What ended in one request, and which clients each person had, noted while the rows still stand. */
export class EndedHere {
  /** People shut out: their clients. */
  readonly #people = new Map<string, readonly string[]>();
  readonly #sessions = new Map<string, { userId: string; clients: readonly string[]; othersStay: boolean }>();
  readonly #read = new Map<string, Promise<string[]>>();

  constructor(private readonly people: Pick<People, 'ofUser'>) {}

  /** A person's clients, read once in a request: the first read is the one made before anything went. Never rejects. */
  clientsOf(userId: string): Promise<string[]> {
    let read = this.#read.get(userId);
    if (!read) {
      read = this.people
        .ofUser(userId, 'clientsOf', userId)
        .then((clients) => clients ?? [])
        .catch((error: unknown) => {
          log.error('back-channel logout: the apps to tell could not be read', { error });
          return [];
        });
      this.#read.set(userId, read);
    }
    return read;
  }

  /** One session ended. `othersStay`: the same act kept another session of the person. */
  async sessionEnded(session: { id: string; userId: string }, othersStay = false): Promise<void> {
    this.#sessions.set(session.id, { userId: session.userId, clients: await this.clientsOf(session.userId), othersStay });
  }

  /** The person is shut out, with whatever sessions they had. Pass `clients` when the rows are already gone. */
  async personEnded(userId: string, clients?: readonly string[]): Promise<void> {
    this.#people.set(userId, clients ?? (await this.clientsOf(userId)));
  }

  /** What to tell: the people first, then the sessions of anybody else. */
  ends(): { clients: readonly string[]; sub: string; sid?: string; othersStay: boolean }[] {
    return [
      ...[...this.#people].map(([sub, clients]) => ({ clients, sub, othersStay: false })),
      ...[...this.#sessions]
        .filter(([, s]) => !this.#people.has(s.userId))
        .map(([sid, s]) => ({ clients: s.clients, sub: s.userId, sid, othersStay: s.othersStay })),
    ];
  }
}

export interface LogoutWriter {
  sql: SqlExec;
  /** This issuer's own tenant, whose apps the platform delivers to. */
  tenantId: string;
  /** Who the token is from, for an app last seen at `origin`. */
  issuerOf(origin: string | null): string;
  /** Sign a logout token with the key ID tokens are signed with. */
  sign(claims: Record<string, unknown>): Promise<string>;
  now(): Date;
}

/**
 * Write one request for each app each end is news to, and answer how many. Never throws: a person's
 * sign-out or reset has happened, and does not fail because an app could not be told.
 *
 * With no room left (`MAX_PENDING_LOGOUTS`, and the two shares above) the logout is DROPPED, and the
 * log says for which app and how many, never for whom. An app that missed one keeps its session until
 * it expires, as every app did before this. Waiting rows are not displaced for a new one: each is
 * already the only word its app will get.
 */
export async function writeLogouts(w: LogoutWriter, ended: EndedHere): Promise<number> {
  let written = 0;
  const dropped = new Map<string, number>();
  let failed = 0;
  let cause: unknown;
  try {
    const ends = ended.ends();
    if (ends.length === 0) return 0;
    const at = w.now();
    const iat = Math.floor(at.getTime() / 1000) + CLOCK_ALLOWANCE_S;
    for (const end of ends) {
      for (const app of platformApps(w.sql, w.tenantId, end.clients)) {
        const withSub = end.sid === undefined || !end.othersStay || !app.namesSessions;
        const drop = () => void dropped.set(app.scopeId, (dropped.get(app.scopeId) ?? 0) + 1);
        if (!hasRoom(w.sql, app.scopeId, end.sid !== undefined)) {
          drop();
          continue;
        }
        try {
          const logoutToken = await w.sign({
            iss: w.issuerOf(app.origin),
            aud: app.clientId,
            iat,
            exp: iat + LOGOUT_TOKEN_LIFETIME_S,
            jti: ulid(),
            ...(withSub ? { sub: end.sub } : {}),
            ...(end.sid === undefined ? {} : { sid: end.sid }),
            events: { [LOGOUT_EVENT]: {} },
          });
          // Another request may have used the room while this one was signing.
          if (!hasRoom(w.sql, app.scopeId, end.sid !== undefined)) {
            drop();
            continue;
          }
          const payload: DeliverLogoutRequest = { scopeId: app.scopeId as DeliverLogoutRequest['scopeId'], logoutToken };
          enqueuePlatformRequest(w.sql, { kind: DELIVER_LOGOUT_KIND, payload }, at);
          written++;
        } catch (error) {
          if (error instanceof PlatformRequestsFull) drop();
          else {
            failed++;
            cause = error;
          }
        }
      }
    }
  } catch (error) {
    failed++;
    cause = error;
  }
  for (const [app, count] of dropped) log.warn('back-channel logout dropped: too many are waiting for the platform', { appScope: app, dropped: count });
  if (failed) log.error('back-channel logout not written', { failed, error: cause });
  return written;
}

function hasRoom(sql: SqlExec, scopeId: string, signOut: boolean): boolean {
  const row = sql
    .exec(
      `SELECT count(*) AS total,
              coalesce(sum(CASE WHEN json_valid(payload) THEN json_extract(payload, '$.scopeId') = ? END), 0) AS app
         FROM platform_request WHERE status = 'pending' AND kind = ?`,
      scopeId,
      DELIVER_LOGOUT_KIND,
    )
    .toArray()[0] as { total: number; app: number };
  return signOut ? row.total < MAX_PENDING_SIGN_OUTS && row.app < MAX_PENDING_SIGN_OUTS_PER_APP : row.total < MAX_PENDING_LOGOUTS;
}
