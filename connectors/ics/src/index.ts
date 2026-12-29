import { connectionBindingHealth, CONNECTION_BINDING_SKIPPED_LISTED, type ConnectionBindingHealth, type ConnectionCredential, type ConnectionProbe } from '@substrat-run/contracts';
import type { ConnectionContext, FetchLike, ScopedConnectionContext } from '@substrat-run/kernel';
import { ConnectorRefusal, deadlineFetch, landingRefusalSaid } from '@substrat-run/kernel';
import { calendarNameOf, calendarRelIdOf, eventsOf, type IcsEventChange, type IcsEventUpsert } from './events.js';
import { googleCalendarIdOf, icsFeedUrl, IcsFeedUrlError, icsServiceOf, withoutAddress, type IcsFeedUrl } from './feed-url.js';
import { IcsParseError, parseIcs, type IcsComponent } from './ics.js';
import { IcsZones } from './time.js';

export { icsCredentialHosts, type CredentialHost } from './credential-hosts.js';
export { eventUpsertOf, eventsOf, ICS_RECURRENCE_MAX_LINES, type IcsCalendarKey, type IcsEventChange, type IcsEventRemoved, type IcsEventUpsert, type IcsSkippedEvent } from './events.js';
export { googleCalendarIdOf, icsFeedUrl, IcsFeedUrlError, icsServiceOf, withoutAddress, type IcsFeedUrl } from './feed-url.js';
export { icsContentLine, IcsParseError, icsText, parseIcs, type IcsComponent, type IcsProperty } from './ics.js';
export { IcsZones, icsDurationMs, icsWhen, type CalendarTime, type IcsWhen } from './time.js';
export { runIcsCall, icsCallOptionsOf, type IcsCallDeps, type IcsScopeDoor } from './call.js';
export { ICS_SCRIPT_ROLES, ICS_SCRIPT_SWEEP, serveIcsCall, type IcsScriptAnswer } from './remote.js';

/**
 * The iCal connector (#3562) — one calendar, read from its **secret iCal address**, landed in a
 * scope in the provider-neutral calendar shape (`calendarEventChange` in `@substrat-run/contracts`).
 *
 * Google Calendar gives every calendar such an address (Settings › Integrate calendar › Secret
 * address in iCal format), and Outlook and iCloud publish the same kind of feed. No OAuth, no app
 * review: the person pastes the address, and it keeps working until they reset it.
 *
 * ## The address is the credential
 *
 * A connection's secret is one field, `url`. Whoever holds it reads the calendar, so it is treated
 * as a key: it is sent only to its own host, by `GET` ({@link icsCredentialHosts},
 * D-81); no error, refusal, fact or log line this package builds carries it ({@link withoutAddress}
 * is run over every message that leaves); and the probe names the calendar, never the address.
 *
 * ## Poll-only, read-only, and only what changed
 *
 * A feed is the whole calendar every time. A pass fetches it with `If-None-Match` /
 * `If-Modified-Since` from the last whole pass, so an unchanged calendar costs one `304`. A changed
 * one is parsed whole (recurrence rules, changed occurrences, all-day events, time zones, see
 * `src/events.ts` and `src/time.ts`), and each event is landed only when it differs from what this
 * scope was last handed: a fingerprint per event id is kept in the connection's state for the scope
 * (`ctx.state`, in {@link ICS_SEEN_BUCKETS} rows). An id that was delivered and is gone from the
 * feed is landed as `removed`.
 *
 * A pass lands at most {@link ICS_LANDINGS_PER_PASS} changes, so a long calendar's first pass is
 * spread over a few. A pass that stops there is not caught up, and the next pass fetches without
 * the conditional headers, since a `304` would hide what is still to land.
 *
 * ## What it does NOT see, and says so
 *
 * - **Real time.** Google refreshes a secret address's feed on its own schedule, hours behind at
 *   times. The shape is the same; the latency is the provider's.
 * - **Tasks.** A feed carries none (`taskChange` waits for the Google connectors).
 * - **A zone it cannot read.** A time in a zone that is neither an IANA name nor defined in the
 *   feed is read as UTC; the pass lists the zone's name (`unreadZones`).
 *
 * ## A truncated feed deletes nothing
 *
 * A removal lands only on a feed that parsed whole (`parseIcs` refuses one cut off before its
 * `END:VCALENDAR`), and a provider's refusal (the address was reset: `404`, `410`, `401`, `403`) is
 * a refusal of the pass, never an empty calendar.
 *
 * ## One record never holds the calendar
 *
 * An event the app's landing operation refuses is tried again on each of
 * {@link ICS_ROW_ATTEMPTS} passes, then skipped until the event changes; the pass goes on to the
 * next. A failure that says nothing about the record (the landing permission, the scope) ends the
 * pass, keeping what landed before it.
 *
 * ## Handed one connection per call (D-73, #3377)
 *
 * As Shopify's: {@link runIcsCall} serves `probe-candidate`, `probe` and `sweep` over the one call
 * contract, handed one opened connection per call, the connection's state for the one scope a sweep
 * is for and a door that lands through that scope's binding. Which connection a binding opens and
 * the bindings themselves are the platform's. The control plane registers it
 * (`apps/control-plane/src/connectors.ts`): its probes and its sweep are those calls, made in the
 * control plane's process, every 30 minutes for each bound scope.
 */

/** The provider slug: what its connections and bindings are keyed by. */
export const ICS_PROVIDER = 'ics';

/** The standing grants this connector requires: none, the landing operation's permission is checked at bind time. */
export const ICS_CONNECTION_GRANTS = [] as const;

/** The most changes (upserts and removals) one pass lands. */
export const ICS_LANDINGS_PER_PASS = 500;

/** How many passes an event the app refuses is tried on before it is skipped until it changes. */
export const ICS_ROW_ATTEMPTS = 3;

/** The largest feed a pass reads: a decade of a busy calendar is a few megabytes. */
export const ICS_MAX_FEED_BYTES = 20 * 1024 * 1024;

/** How many rows the fingerprints are spread over in the connection's state. */
export const ICS_SEEN_BUCKETS = 64;

/** The `ctx.state` key a scoped sweep keeps {@link IcsSync} under. */
export const ICS_SYNC_STATE = 'sync';
const SEEN_PREFIX = 'seen:';

/** An event the app refused, and how often. Never its content. */
export interface IcsRowFailure {
  eventId: string;
  /** The fingerprint it failed at: a changed event is tried afresh. */
  fingerprint: string;
  attempts: number;
  error: string;
  firstFailedAt: string;
  failedAt: string;
  /** The pass that last tried it, where the platform repeats a pass in calls (`passId`): once a pass. */
  pass?: string;
}

/** Where one scope's sweep stands. */
export interface IcsSync {
  syncedAt: string;
  /** The validators of the last feed read, sent back only once a pass caught up. */
  etag: string | null;
  lastModified: string | null;
  caughtUp: boolean;
  /** Events in the feed at the last pass, and those it could not read. */
  events: number;
  unreadable: number;
  landed: { upserts: number; removed: number };
  unreadZones: string[];
  failing: IcsRowFailure[];
}

export interface IcsSyncResult {
  scopeId: string;
  /** False when the feed had not changed, or nothing in it had. */
  changed: boolean;
  upserts: number;
  removed: number;
  caughtUp: boolean;
  /** Events held back by the app's refusal, after {@link ICS_ROW_ATTEMPTS} passes. */
  skipped: number;
  /** Events the feed carries that cannot be read as events (no UID, no start). */
  unreadable: number;
  unreadZones: string[];
  /**
   * What identifies the feed this pass read (its etag, else a digest of its text), only where the call asks
   * ({@link IcsConnectorOptions.reportVersion}): a platform that repeats a pass in chunks stops when it moves.
   */
  version?: string;
}

export interface IcsConnectorOptions {
  fetch: FetchLike;
  timeoutMs?: number;
  now?: () => number;
  /** {@link ICS_LANDINGS_PER_PASS} by default. */
  landingsPerPass?: number;
  /**
   * The most bytes of changes one pass lands (their JSON), besides {@link landingsPerPass}: event texts can be long, and
   * a platform that lands through a door lives by that door's time. Unset, a pass is bounded by count alone.
   */
  landingBytesPerPass?: number;
  /**
   * Set where a platform repeats one pass in calls (the connector's script): the pass's id. An event the app refused at
   * this fingerprint in this pass is not tried again in it, so its attempts are spent one a pass as they are in
   * process, and a call's budget counts what was tried, not only what landed.
   */
  passId?: string;
  /** The most failing events one pass keeps in its record, where the record must fit a call's answer. Unset, all. */
  maxFailing?: number;
  /** Answer {@link IcsSyncResult.version}. Set by the connector's script, never by the configuration. */
  reportVersion?: boolean;
  /** {@link ICS_MAX_FEED_BYTES} by default. */
  maxFeedBytes?: number;
}

/** What a call is configured with, beside the `fetch` the platform hands it. */
export type IcsCallOptions = Omit<IcsConnectorOptions, 'fetch'>;

/** The address's provider refused it: reset, removed, or never shared. Terminal for the pass. */
export class IcsFeedRefusal extends ConnectorRefusal {
  constructor(readonly status: number) {
    super(
      `the calendar address answered ${status}: it was reset, removed or is not a secret address — copy the secret address in iCal format again and reconnect`,
    );
    this.name = 'IcsFeedRefusal';
  }
}

/** The feed's server failed, or answered something other than a calendar. Worth retrying. */
export class IcsFeedError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'IcsFeedError';
  }
}

type Fetched = { notModified: true } | { notModified: false; text: string; etag: string | null; lastModified: string | null };

const header = (res: { headers?: { get(name: string): string | null } }, name: string): string | null => res.headers?.get(name) ?? null;

/** One fetch of the feed. A refusal or a failure throws; neither carries the address. */
async function fetchFeed(fetch: FetchLike, feed: IcsFeedUrl, validators: { etag: string | null; lastModified: string | null } | null, maxBytes: number): Promise<Fetched> {
  const headers: Record<string, string> = { accept: 'text/calendar, text/plain;q=0.5' };
  if (validators?.etag) headers['if-none-match'] = validators.etag;
  if (validators?.lastModified) headers['if-modified-since'] = validators.lastModified;
  const res = await fetch(feed.url, { method: 'GET', headers });
  if (res.status === 304 && validators !== null) return { notModified: true };
  // The platform's egress stopped a hop to another host than the one the address names (a calendar that moved).
  // That is this call's reach, not the address being reset: it still reads in process, where redirects are followed.
  if (res.status === 403 && header(res, 'x-substrat-egress') === 'refused') {
    throw new IcsFeedError('the calendar sent the request on to another host, which is not reached from here; the address itself is not refused', res.status);
  }
  if ([401, 403, 404, 410].includes(res.status)) throw new IcsFeedRefusal(res.status);
  if (!res.ok) throw new IcsFeedError(`the calendar's server answered ${res.status}`, res.status);
  const length = Number(header(res, 'content-length'));
  if (Number.isFinite(length) && length > maxBytes) throw new ConnectorRefusal(`the calendar's feed is larger than ${Math.round(maxBytes / 1024 / 1024)} MB, the most this connector reads`);
  const text = await res.text();
  if (text.length > maxBytes) throw new ConnectorRefusal(`the calendar's feed is larger than ${Math.round(maxBytes / 1024 / 1024)} MB, the most this connector reads`);
  return { notModified: false, text, etag: header(res, 'etag'), lastModified: header(res, 'last-modified') };
}

function parseFeed(text: string): IcsComponent {
  try {
    return parseIcs(text);
  } catch (err) {
    if (err instanceof IcsParseError) throw new IcsFeedError(`the address answered, but not with a whole calendar: ${err.message}`);
    throw err;
  }
}

/** The calendar's id: the feed's own, else Google's (from the address, before its token), else the connection's. */
function calendarIdOf(calendar: IcsComponent, feed: IcsFeedUrl, connectionId: string): string {
  return calendarRelIdOf(calendar) ?? googleCalendarIdOf(feed) ?? `ics:${connectionId}`;
}

function feedOf(secret: Readonly<Record<string, string>>): IcsFeedUrl {
  const url = secret.url;
  if (typeof url !== 'string' || url.trim() === '') throw new ConnectorRefusal('the connection holds no calendar address');
  try {
    return icsFeedUrl(url);
  } catch (err) {
    if (err instanceof IcsFeedUrlError) throw new ConnectorRefusal(err.message);
    throw err;
  }
}

const encoder = new TextEncoder();
/**
 * What identifies the feed this pass read: its etag, else a digest of what the events say, never of the raw text.
 * A feed that stamps each download (DTSTAMP, a generated header) differs byte for byte on every read, which would
 * read as "the feed moved" and end a pass after two chunks; the events' own fingerprints are what a landing is by.
 */
async function feedVersion(etag: string | null, events: readonly IcsEventUpsert[]): Promise<string> {
  if (etag !== null) return `etag:${etag}`;
  const lines = (await Promise.all(events.map(async (e) => `${e.eventId}:${await fingerprint(e)}`))).sort();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(lines.join('\n'))));
  return `sha256:${[...digest.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

async function fingerprint(change: IcsEventUpsert): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(change))));
  return [...digest.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** FNV-1a: which state row an id's fingerprint lives in. Stable, cheap, not secret. */
function bucketOf(eventId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < eventId.length; i++) {
    h ^= eventId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % ICS_SEEN_BUCKETS;
}

/** The fingerprints of what this scope was handed, by event id, written back only where they moved. */
class Seen {
  private readonly rows = new Map<number, Map<string, string>>();
  private readonly dirty = new Set<number>();

  private constructor(private readonly state: ConnectionContext['state']) {}

  static async load(state: ConnectionContext['state']): Promise<Seen> {
    const seen = new Seen(state);
    for (const { key, value } of await state.list(SEEN_PREFIX)) {
      const b = Number(key.slice(SEEN_PREFIX.length));
      const ids = (value as { ids?: unknown } | null)?.ids;
      if (!Number.isInteger(b) || typeof ids !== 'object' || ids === null) continue;
      seen.rows.set(b, new Map(Object.entries(ids as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string')));
    }
    return seen;
  }

  get(id: string): string | undefined {
    return this.rows.get(bucketOf(id))?.get(id);
  }

  ids(): string[] {
    return [...this.rows.values()].flatMap((r) => [...r.keys()]).sort();
  }

  set(id: string, fp: string): void {
    const b = bucketOf(id);
    if (!this.rows.has(b)) this.rows.set(b, new Map());
    this.rows.get(b)!.set(id, fp);
    this.dirty.add(b);
  }

  delete(id: string): void {
    const b = bucketOf(id);
    if (this.rows.get(b)?.delete(id)) this.dirty.add(b);
  }

  async flush(): Promise<void> {
    for (const b of [...this.dirty].sort((x, y) => x - y)) {
      const row = this.rows.get(b)!;
      await this.state.put(`${SEEN_PREFIX}${b}`, row.size === 0 ? null : { ids: Object.fromEntries([...row].sort(([a], [c]) => (a < c ? -1 : 1))) });
    }
    this.dirty.clear();
  }
}

/** A landing call the app's own operation refused (#3235): `said` is what the binding's tenant may read. */
export class IcsLandingRefusal extends Error {
  constructor(
    readonly said: string,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'IcsLandingRefusal';
  }
}

/**
 * Sync ONE bound scope: fetch the feed, land every event that changed since this scope was last
 * handed it through the binding's operation as the connection itself (`ctx.land`), and every
 * delivered event the feed no longer carries as `removed`. Where it stands is kept in `ctx.state`.
 */
export async function syncIcsScope(ctx: ScopedConnectionContext, options: IcsCallOptions = {}): Promise<IcsSyncResult> {
  const { scopeId } = ctx.scope;
  if (ctx.scope.operation === null) throw new ConnectorRefusal(`ics: scope ${scopeId} has no binding, so there is nothing to sync into`);
  const operation: string = ctx.scope.operation;
  const feed = feedOf(ctx.secret);
  const now = (): string => new Date(options.now?.() ?? Date.now()).toISOString();
  const last = ((await ctx.state.get(ICS_SYNC_STATE)) ?? undefined) as IcsSync | undefined;
  // Ask "changed since?" only when nothing waits: a `304` would hide what is still to land, or an
  // event the app refused that has passes left to be tried on.
  const retrying = (last?.failing ?? []).some((f) => f.attempts < ICS_ROW_ATTEMPTS);
  const validators = last?.caughtUp && !retrying ? { etag: last.etag, lastModified: last.lastModified } : null;
  const fetched = await fetchFeed(deadlineFetch(ctx.fetch, options.timeoutMs ?? 30_000), feed, validators, options.maxFeedBytes ?? ICS_MAX_FEED_BYTES);
  if (fetched.notModified) {
    return { scopeId, changed: false, upserts: 0, removed: 0, caughtUp: true, skipped: last?.failing.filter((f) => f.attempts >= ICS_ROW_ATTEMPTS).length ?? 0, unreadable: last?.unreadable ?? 0, unreadZones: last?.unreadZones ?? [] };
  }

  const calendar = parseFeed(fetched.text);
  const zones = new IcsZones(calendar);
  const key = { connectionId: ctx.connection.id, calendarId: calendarIdOf(calendar, feed, ctx.connection.id), calendarName: calendarNameOf(calendar) };
  const { events, skipped: unreadable } = eventsOf(calendar, key, zones);
  const seen = await Seen.load(ctx.state);
  const failing = new Map((last?.failing ?? []).map((f) => [f.eventId, f]));
  const budget = options.landingsPerPass ?? ICS_LANDINGS_PER_PASS;
  let upserts = 0;
  let removed = 0;
  let more = false;
  let stop: unknown;
  let bytes = 0;
  let tried = 0;
  const byteBudget = options.landingBytesPerPass ?? Infinity;
  /** What counts against the budget: what landed, or, where a pass is repeated in calls, everything tried. */
  const spent = (): number => (options.passId === undefined ? upserts + removed : tried);
  /** Whether one more change fits the pass: by count, and by bytes once something has been tried. */
  const fits = (change: IcsEventChange): boolean => {
    if (spent() >= budget) return false;
    if (spent() > 0 && bytes + JSON.stringify(change).length > byteBudget) return false;
    return true;
  };
  /** The app refused this change at this fingerprint earlier in this same pass. */
  const refusedThisPass = (id: string, fp: string): boolean => options.passId !== undefined && failing.get(id)?.fingerprint === fp && failing.get(id)?.pass === options.passId;

  /** Land one change. False when the app refused this record; a failure that is not the record's own throws. */
  const land = async (change: IcsEventChange, fp: string): Promise<boolean> => {
    tried++;
    try {
      await ctx.land(change);
      failing.delete(change.eventId);
      return true;
    } catch (err) {
      const said = landingRefusalSaid(operation, err);
      if (said === undefined) throw err;
      const held = failing.get(change.eventId);
      const at = now();
      failing.set(change.eventId, {
        eventId: change.eventId,
        fingerprint: fp,
        attempts: held?.fingerprint === fp ? held.attempts + 1 : 1,
        error: said,
        firstFailedAt: held?.fingerprint === fp ? held.firstFailedAt : at,
        failedAt: at,
        ...(options.passId === undefined ? {} : { pass: options.passId }),
      });
      return false;
    }
  };

  try {
    for (const event of events) {
      const fp = await fingerprint(event);
      if (seen.get(event.eventId) === fp) continue;
      const held = failing.get(event.eventId);
      if (held?.fingerprint === fp && held.attempts >= ICS_ROW_ATTEMPTS) continue;
      if (refusedThisPass(event.eventId, fp)) continue;
      if (!fits(event)) {
        more = true;
        break;
      }
      bytes += byteBudget === Infinity ? 0 : JSON.stringify(event).length;
      if (await land(event, fp)) {
        seen.set(event.eventId, fp);
        upserts++;
      }
    }
    const inFeed = new Set(events.map((e) => e.eventId));
    for (const eventId of more ? [] : seen.ids()) {
      if (inFeed.has(eventId)) continue;
      if (refusedThisPass(eventId, 'removed')) continue;
      const change: IcsEventChange = { change: 'removed', connectionId: key.connectionId, calendarId: key.calendarId, eventId, observedAt: now() };
      if (!fits(change)) {
        more = true;
        break;
      }
      bytes += byteBudget === Infinity ? 0 : JSON.stringify(change).length;
      if (await land(change, 'removed')) {
        seen.delete(eventId);
        removed++;
      }
    }
    // A failure for an event that is neither in the feed nor delivered has nothing left to retry.
    for (const id of [...failing.keys()]) if (!inFeed.has(id) && seen.get(id) === undefined) failing.delete(id);
  } catch (err) {
    stop = err;
    more = true;
  }

  // The fingerprints first: a pass that dies between the two writes lands its changes again, which is safe.
  await seen.flush();
  const synced: IcsSync = {
    syncedAt: now(),
    etag: fetched.etag,
    lastModified: fetched.lastModified,
    caughtUp: !more,
    events: events.length,
    unreadable: unreadable.length,
    landed: { upserts, removed },
    unreadZones: [...zones.unread].sort(),
    failing: keptFailing([...failing.values()], options.maxFailing),
  };
  await ctx.state.put(ICS_SYNC_STATE, synced);
  if (stop !== undefined) {
    const said = landingRefusalSaid(operation, stop);
    throw said === undefined ? stop : new IcsLandingRefusal(said, stop);
  }
  return {
    scopeId,
    changed: upserts + removed > 0,
    upserts,
    removed,
    caughtUp: !more,
    skipped: synced.failing.filter((f) => f.attempts >= ICS_ROW_ATTEMPTS).length,
    unreadable: unreadable.length,
    unreadZones: synced.unreadZones,
    ...(options.reportVersion ? { version: await feedVersion(fetched.etag, events) } : {}),
  };
}

/** The failing events a record keeps: all, or the `max` with the most attempts (the rest are tried afresh), in id order. */
function keptFailing(all: IcsRowFailure[], max: number | undefined): IcsRowFailure[] {
  const kept = max === undefined || all.length <= max ? all : [...all].sort((a, b) => b.attempts - a.attempts || (a.eventId < b.eventId ? -1 : 1)).slice(0, max);
  return kept.sort((a, b) => (a.eventId < b.eventId ? -1 : 1));
}

/** What a sweep call answers for one scope: {@link IcsSyncResult}, or why it did not finish. */
export type IcsSweepOutcome =
  | ({ ok: true } & IcsSyncResult)
  | {
      ok: false;
      scopeId: string;
      /** Staff's. Never the address. */
      error: string;
      /** What the binding's tenant may read about it. */
      said?: string;
    };

/**
 * One scope's sweep, as the `sweep` role answers it. A sync that stopped is an answer, not a failed
 * call: what did land is kept in `ctx.state`, and the next pass resumes after it.
 */
export async function sweepIcsScope(ctx: ScopedConnectionContext, options: IcsCallOptions = {}): Promise<IcsSweepOutcome> {
  try {
    return { ok: true, ...(await syncIcsScope(ctx, options)) };
  } catch (err) {
    const error = withoutAddress(err instanceof Error ? err.message : String(err), ctx.secret.url);
    const said = err instanceof IcsLandingRefusal ? err.said : err instanceof IcsFeedRefusal || err instanceof IcsFeedError ? error : undefined;
    return { ok: false, scopeId: ctx.scope.scopeId, error, ...(said === undefined ? {} : { said }) };
  }
}

const failed = (refused: boolean, error: string): ConnectionProbe => ({ ok: false, refused, accountRef: null, accountLabel: null, facts: [], error: error.slice(0, 600) });
const clip = (s: string, n = 200): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * Probe a secret address — the connect-time check, and the stored connection's. One fetch, the
 * feed parsed whole, and an answer that names the calendar (`X-WR-CALNAME`) and counts its events.
 * Never the address. A refusal is the address's provider saying no (a reset address answers `404`)
 * or an address this connector will not call; a server that failed is inconclusive.
 */
export async function probeIcsSecret(secret: Readonly<Record<string, string>>, options: IcsConnectorOptions): Promise<ConnectionProbe> {
  let feed: IcsFeedUrl;
  try {
    feed = feedOf(secret);
  } catch (err) {
    return failed(true, err instanceof Error ? err.message : String(err));
  }
  try {
    const fetched = await fetchFeed(deadlineFetch(options.fetch, options.timeoutMs ?? 15_000), feed, null, options.maxFeedBytes ?? ICS_MAX_FEED_BYTES);
    // Asked with no validators, a feed is never `304`: `fetchFeed` reads one as a failure.
    if (fetched.notModified) throw new IcsFeedError('the calendar answered 304 to a request for the whole feed', 304);
    const calendar = parseFeed(fetched.text);
    const zones = new IcsZones(calendar);
    const name = calendarNameOf(calendar);
    const service = icsServiceOf(feed.host);
    const { events, skipped } = eventsOf(calendar, { connectionId: 'probe', calendarId: 'probe', calendarName: name }, zones);
    const series = events.filter((e) => e.recurrence.length > 0).length;
    const occurrences = events.filter((e) => e.seriesId !== null).length;
    const facts = [
      { label: 'Calendar', value: clip(name ?? '(no name)') },
      { label: 'Service', value: clip(service) },
      { label: 'Events', value: `${events.length}${series > 0 ? `, ${series} repeating` : ''}${occurrences > 0 ? `, ${occurrences} changed occurrence${occurrences === 1 ? '' : 's'}` : ''}` },
      ...(zones.calendarZone ? [{ label: 'Time zone', value: clip(zones.calendarZone) }] : []),
      ...(skipped.length > 0 ? [{ label: 'Not read', value: `${skipped.length} event(s) with no UID or no readable start` }] : []),
      ...(zones.unread.size > 0 ? [{ label: 'Zones read as UTC', value: clip([...zones.unread].sort().join(', ')) }] : []),
      { label: 'Freshness', value: 'as often as the calendar service refreshes the feed — not real time' },
    ];
    return {
      ok: true,
      refused: false,
      // A calendar the address names by an id of its own keeps its connection when the address is reset.
      accountRef: calendarRelIdOf(calendar) ?? googleCalendarIdOf(feed),
      accountLabel: clip(name ?? service),
      facts,
      error: null,
    };
  } catch (err) {
    const message = withoutAddress(err instanceof Error ? err.message : String(err), secret.url);
    if (err instanceof IcsFeedRefusal) return failed(true, message);
    if (err instanceof IcsFeedError && err.status === null) return failed(true, message);
    return failed(err instanceof ConnectorRefusal, message);
  }
}

/** Probe the address a live connection already holds, as the platform opened it. */
export async function probeIcsConnection(ctx: Pick<ConnectionContext, 'secret' | 'fetch'>, options: IcsCallOptions = {}): Promise<ConnectionProbe> {
  return probeIcsSecret(ctx.secret, { ...options, fetch: ctx.fetch });
}

/** A binding as the platform keeps it for this connector (`keyedBindings`), with this connector's record of its sweep. */
export interface IcsBinding {
  scopeId: string;
  tenantId: string;
  vertical: string;
  operation: string;
  permission: string;
  boundAt: string;
  externalAccountRef?: string | null;
  ownerScopeId?: string | null;
  lastSync?: IcsSync;
}

/**
 * How one binding fares, in the platform's shape (#3241): what a scope's `listBindings` reads. The
 * sweep moves past an event the app refuses, so nothing is ever stalled: every refused event is
 * listed as skipped, the longest-waiting first, by its id and the app's own words. Never the
 * address, which no part of the record holds.
 */
export function icsBindingHealth(binding: Pick<IcsBinding, 'lastSync'>): ConnectionBindingHealth {
  const s = binding.lastSync;
  const failing = [...(s?.failing ?? [])].sort((a, b) => (a.firstFailedAt < b.firstFailedAt ? -1 : a.firstFailedAt > b.firstFailedAt ? 1 : 0));
  return connectionBindingHealth.parse({
    caughtUp: s ? s.caughtUp : null,
    stalled: [],
    skipped: failing.slice(0, CONNECTION_BINDING_SKIPPED_LISTED).map((f) => ({
      record: 'event',
      recordId: clip(f.eventId, 100),
      message: clip(f.error, 300),
      firstFailedAt: f.firstFailedAt,
      failedAt: f.failedAt,
      attempts: f.attempts,
    })),
    skippedTotal: failing.length,
  });
}

/**
 * The stored credential as a console shows it: the host the address is on, never its path or query,
 * which is where every provider keeps the token. Once saved, the address is not shown again.
 */
export function icsCredentialSummary(stored: Readonly<Record<string, unknown>>): ConnectionCredential {
  const url = typeof stored.url === 'string' ? stored.url : '';
  let value = '••••••••';
  try {
    value = `https://${icsFeedUrl(url).host}/••••••••`;
  } catch {
    // An address this connector would not call: nothing of it is shown.
  }
  return { fields: [{ key: 'url', label: 'Secret address', value: clip(value), masked: true }] };
}
