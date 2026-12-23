import { DELIVER_LOGOUT_KIND, DELIVER_LOGOUT_WINDOW_MS, type DeliverLogoutRequest } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SESSION_MAXAGE } from '@substrat-run/oidc-rp';
import { decodeJwt } from 'jose';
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
 * platform runs has registered none. For those the issuer keeps what ended in `waiting_logout`, and,
 * as there is room, signs the logout token and writes a `deliver-logout` request in its own journal
 * (`platform-requests.ts`); the platform's drain finds the app's address and delivers it, for up to
 * `DELIVER_LOGOUT_WINDOW_MS`.
 *
 * **Nothing is dropped for want of room.** The journal holds few logouts at a time, because the drain
 * reads all of it and an app that is down keeps its rows there for a day. What does not fit waits:
 *
 *  - *One row for a person*, however many apps and sessions: when they were shut out, and the clients not
 *    told yet. A person's row takes in the waiting rows of the sessions their `sub` token covers.
 *  - *Handed over* each time the drain reads the journal (`handOver`), and nowhere else, so that all who
 *    wait are taken in one order. The request that ended something asks for a drain, which reads again
 *    after each round that settled something; every scheduled pass reads as well. No alarm is set for it. People who were shut out go before sign-outs, oldest first, and an app with
 *    no room holds up no other.
 *  - *Signed then*, with the time it ENDED as `iat`, so a session made since stands.
 *  - *Bounded* by the people there are: one row for each, and `MAX_WAITING_SESSIONS` for sessions, past
 *    which the person's row stands for them all. Every row goes after `WAITING_LIFETIME_MS`.
 *  - *Again*, for a person whose app did not answer within the window (`waitAgain`), until then.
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
/** Logouts one app may have in the journal, so that one that is down leaves room for the others. */
export const MAX_PENDING_LOGOUTS_PER_APP = 32;
/** Of those, what sign-outs may fill. */
export const MAX_PENDING_SIGN_OUTS_PER_APP = 16;
/** Ended sessions of one person that may wait. One more, and all of the person's sessions end instead. */
export const MAX_WAITING_SESSIONS = 32;
/** By then every app session made before the end has run out by itself, so there is nobody left to tell. */
export const WAITING_LIFETIME_MS = SESSION_MAXAGE * 1000;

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

/** One end: a person shut out, or one session of theirs (`sid`). */
export interface End {
  sub: string;
  sid?: string;
  clients: readonly string[];
  /** The same act kept another session of the person. */
  othersStay: boolean;
}

/** What ended in one request, and which clients each person had, noted while the rows still stand. */
export class EndedHere {
  /** People shut out: their clients. */
  readonly #people = new Map<string, readonly string[]>();
  readonly #sessions = new Map<string, { userId: string; clients: readonly string[]; othersStay: boolean }>();
  readonly #read = new Map<string, Promise<string[]>>();

  /**
   * `keep` stores an end at once: whether any app is to be told, or nothing when it could not. Used for one
   * whose rows are already gone, so that a bulk request cut off half way has told of everybody it got to.
   */
  constructor(
    private readonly people: Pick<People, 'ofUser'>,
    private readonly keep?: (end: End) => boolean | undefined,
  ) {}

  /** People whose end is stored already. */
  readonly kept = new Set<string>();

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
    const kept = clients && this.keep?.({ sub: userId, clients, othersStay: false });
    if (kept) this.kept.add(userId);
    else if (kept === undefined) this.#people.set(userId, clients ?? (await this.clientsOf(userId)));
  }

  /** What to tell and is not stored yet: the people first, then the sessions of anybody else. */
  ends(): End[] {
    return [
      ...[...this.#people].map(([sub, clients]) => ({ clients, sub, othersStay: false })),
      ...[...this.#sessions]
        .filter(([, s]) => !this.#people.has(s.userId) && !this.kept.has(s.userId))
        .map(([sid, s]) => ({ clients: s.clients, sub: s.userId, sid, othersStay: s.othersStay })),
    ];
  }
}

interface WaitingRow {
  user_id: string;
  session_id: string;
  ended_at: number;
  others_stay: number;
  origin: string;
  clients: string;
}

const clientsIn = (row: Pick<WaitingRow, 'clients'>): string[] => JSON.parse(row.clients) as string[];

function putRow(sql: SqlExec, row: Omit<WaitingRow, 'clients'>, clients: ReadonlySet<string>): void {
  sql.exec(
    'INSERT OR REPLACE INTO waiting_logout (user_id, session_id, ended_at, others_stay, origin, clients) VALUES (?, ?, ?, ?, ?, ?)',
    row.user_id,
    row.session_id,
    row.ended_at,
    row.others_stay,
    row.origin,
    JSON.stringify([...clients]),
  );
}

/**
 * Store one end until its apps are told, and answer whether any app is to be. Synchronous, so it is one
 * step for the object. `at` is when it ended, and `origin` what an app never seen at one is told it is from.
 * A row past its lifetime at `now` is left to the sweep: nobody is to be told of it any more.
 */
export function keepWaiting(sql: SqlExec, tenantId: string, end: End, at: number, origin: string, now = at): boolean {
  const clients = new Set(platformApps(sql, tenantId, end.clients).map((a) => a.clientId));
  const rows = sql
    .exec('SELECT * FROM waiting_logout WHERE user_id = ? AND ended_at >= ?', end.sub, now - WAITING_LIFETIME_MS)
    .toArray() as unknown as WaitingRow[];
  if (end.sid !== undefined) {
    if (clients.size === 0) return false;
    const sessions = rows.filter((r) => r.session_id !== '' && r.session_id !== end.sid);
    if (sessions.length < MAX_WAITING_SESSIONS) {
      putRow(sql, { user_id: end.sub, session_id: end.sid, ended_at: at, others_stay: end.othersStay ? 1 : 0, origin }, clients);
      return true;
    }
  }
  // The person. Their token ends every session made up to then, so it says what these rows would have.
  let endedAt = at;
  for (const row of rows) {
    if (row.session_id !== '' && row.ended_at > at) continue;
    endedAt = Math.max(endedAt, row.ended_at);
    for (const client of clientsIn(row)) clients.add(client);
    sql.exec('DELETE FROM waiting_logout WHERE user_id = ? AND session_id = ?', row.user_id, row.session_id);
  }
  if (clients.size === 0) return false;
  putRow(sql, { user_id: end.sub, session_id: '', ended_at: endedAt, others_stay: 0, origin }, clients);
  return true;
}

export interface LogoutWriter {
  sql: SqlExec;
  /** This issuer's own tenant, whose apps the platform delivers to. */
  tenantId: string;
  /** The one origin this issuer answers as, when it is pinned to one. */
  pinned?: string;
  /** Sign a logout token with the key ID tokens are signed with. */
  sign(claims: Record<string, unknown>): Promise<string>;
  transaction<T>(fn: () => T): T;
  now(): Date;
}

/**
 * Store what a request ended. Answers whether any app is to be told, so whether the platform has
 * something to fetch. Never throws: a person's sign-out or reset has happened, and does not fail because
 * an app could not be told.
 */
export function storeLogouts(w: Pick<LogoutWriter, 'sql' | 'tenantId' | 'transaction' | 'now'>, ended: EndedHere, origin: string): boolean {
  try {
    const at = w.now().getTime();
    return w.transaction(() => {
      let any = ended.kept.size > 0;
      for (const end of ended.ends()) any = keepWaiting(w.sql, w.tenantId, end, at, origin) || any;
      return any;
    });
  } catch (error) {
    log.error('back-channel logout not written', { error });
    // Those kept as they were noted are stored all the same.
    return ended.kept.size > 0;
  }
}

/** Waiting rows read at a time. */
const PAGE = 50;

/**
 * Move waiting logouts into the journal while there is room, and answer how many. Never throws. What cannot be signed stays waiting for the next call.
 */
export async function handOver(w: LogoutWriter): Promise<number> {
  let written = 0;
  let cause: unknown;
  try {
    if (w.sql.exec('SELECT 1 FROM waiting_logout LIMIT 1').toArray().length === 0) return 0;
    const over = w.sql.exec('DELETE FROM waiting_logout WHERE ended_at < ? RETURNING 1', w.now().getTime() - WAITING_LIFETIME_MS).toArray().length;
    if (over) log.warn('back-channel logouts not delivered before the app sessions ran out', { ended: over });
    const apps = new Map<string, PlatformApp[]>();
    const appsOf = (client: string) => {
      let found = apps.get(client);
      if (!found) apps.set(client, (found = platformApps(w.sql, w.tenantId, [client])));
      return found;
    };
    for (const signOut of [false, true]) {
      // Clients with nothing more to hand over in this call. Every turn below moves one out of a row or in here.
      const held = new Set<string>();
      for (let rows = page(w.sql, signOut, held); rows.length; rows = page(w.sql, signOut, held)) {
        for (const row of rows) {
          for (const client of clientsIn(row)) {
            if (held.has(client)) continue;
            if (!appsOf(client).every((a) => hasRoom(w.sql, a.scopeId, signOut))) {
              held.add(client);
              continue;
            }
            try {
              // One token for a client, whichever of its scopes it goes to.
              const [app] = appsOf(client);
              const token = app && (await w.sign(claimsOf(w, row, app)));
              const moved = w.transaction(() => move(w, row, client, appsOf(client), token));
              if (moved === 'full') held.add(client);
              else written += moved;
            } catch (error) {
              if (!(error instanceof PlatformRequestsFull)) cause = error;
              held.add(client);
            }
          }
        }
      }
    }
  } catch (error) {
    cause = error;
  }
  if (cause !== undefined) log.error('back-channel logout not handed over; it waits', { error: cause });
  return written;
}

/** The oldest waiting rows with a client that is not `held`. */
function page(sql: SqlExec, signOut: boolean, held: ReadonlySet<string>): WaitingRow[] {
  return sql
    .exec(
      `SELECT * FROM waiting_logout
        WHERE (session_id <> '') = ?
          AND EXISTS (SELECT 1 FROM json_each(clients) c WHERE c.value NOT IN (SELECT value FROM json_each(?)))
        ORDER BY ended_at LIMIT ?`,
      signOut ? 1 : 0,
      JSON.stringify([...held]),
      PAGE,
    )
    .toArray() as unknown as WaitingRow[];
}

function claimsOf(w: LogoutWriter, row: WaitingRow, app: PlatformApp): Record<string, unknown> {
  const seconds = (ms: number) => Math.floor(ms / 1000) + CLOCK_ALLOWANCE_S;
  return {
    iss: w.pinned ?? app.origin ?? row.origin,
    aud: app.clientId,
    iat: seconds(row.ended_at),
    exp: seconds(w.now().getTime()) + LOGOUT_TOKEN_LIFETIME_S,
    jti: ulid(),
    ...(row.session_id === '' || !row.others_stay || !app.namesSessions ? { sub: row.user_id } : {}),
    ...(row.session_id === '' ? {} : { sid: row.session_id }),
    events: { [LOGOUT_EVENT]: {} },
  };
}

/** `client` out of its row and into the journal, as one step. Nothing, if the row changed while its token was signed. */
function move(w: LogoutWriter, row: WaitingRow, client: string, apps: readonly PlatformApp[], token: string | undefined): number | 'full' {
  const now = w.sql
    .exec('SELECT ended_at, clients FROM waiting_logout WHERE user_id = ? AND session_id = ?', row.user_id, row.session_id)
    .toArray()[0] as Pick<WaitingRow, 'ended_at' | 'clients'> | undefined;
  if (!now || now.ended_at !== row.ended_at || !clientsIn(now).includes(client)) return 0;
  // Another call may have used the room while this one was signing.
  if (!apps.every((a) => hasRoom(w.sql, a.scopeId, row.session_id !== ''))) return 'full';
  // No app: its client was removed while it waited.
  for (const app of apps) {
    const payload: DeliverLogoutRequest = { scopeId: app.scopeId as DeliverLogoutRequest['scopeId'], logoutToken: token! };
    enqueuePlatformRequest(w.sql, { kind: DELIVER_LOGOUT_KIND, payload }, w.now());
  }
  const left = clientsIn(now).filter((c) => c !== client);
  if (left.length) {
    w.sql.exec('UPDATE waiting_logout SET clients = ? WHERE user_id = ? AND session_id = ?', JSON.stringify(left), row.user_id, row.session_id);
  } else {
    w.sql.exec('DELETE FROM waiting_logout WHERE user_id = ? AND session_id = ?', row.user_id, row.session_id);
  }
  return apps.length;
}

/** The longest the drain waits between two attempts, so how early before the window's end it gives up. */
const LAST_WAIT_MS = 60 * 60_000;

/**
 * The drain is about to settle request `id` as failed. A person's logout that it tried for the whole
 * window goes back to waiting, for an app that is down longer than that. One the app refused at once
 * does not, and neither does a sign-out. A refusal after a day of no answer looks the same from here and
 * is tried once more; that one is refused at once. Call it before the settle takes the token.
 */
export function waitAgain(sql: SqlExec, tenantId: string, id: string, now: Date): void {
  const row = sql
    .exec("SELECT payload FROM platform_request WHERE id = ? AND status = 'pending' AND kind = ? AND requested_at <= ?",
      id, DELIVER_LOGOUT_KIND, new Date(now.getTime() - DELIVER_LOGOUT_WINDOW_MS + LAST_WAIT_MS).toISOString())
    .toArray()[0] as { payload: string } | undefined;
  if (!row) return;
  try {
    const { iss, aud, iat, sub, sid } = decodeJwt((JSON.parse(row.payload) as DeliverLogoutRequest).logoutToken);
    if (sid !== undefined || typeof sub !== 'string' || typeof aud !== 'string' || typeof iss !== 'string') return;
    const endedAt = (iat! - CLOCK_ALLOWANCE_S) * 1000;
    if (endedAt < now.getTime() - WAITING_LIFETIME_MS) return;
    keepWaiting(sql, tenantId, { sub, clients: [aud], othersStay: false }, endedAt, iss, now.getTime());
  } catch (error) {
    // Never in the way of the settle.
    log.error('back-channel logout: an undelivered one could not be kept', { error });
  }
}

/** Whether the journal takes one more for this app. */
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
  return signOut
    ? row.total < MAX_PENDING_SIGN_OUTS && row.app < MAX_PENDING_SIGN_OUTS_PER_APP
    : row.total < MAX_PENDING_LOGOUTS && row.app < MAX_PENDING_LOGOUTS_PER_APP;
}
