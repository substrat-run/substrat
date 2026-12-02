import { icsLine, icsText, prop, type IcsComponent } from './ics.js';
import { addDays, icsDurationMs, icsWhen, instantOf, type CalendarTime, type IcsWhen, type IcsZones } from './time.js';

/**
 * The provider-neutral event change, written STRUCTURALLY here rather than imported: it is
 * `calendarEventChange` in `@substrat-run/contracts` (#3562), which is newer than this package's
 * peer floor, so importing it would move the floor to a contracts release that does not exist yet.
 * `test/neutral-shape.test.ts` holds every change this package builds to that schema, and holds the
 * two types to each other, so they cannot drift. Once a contracts release carries the schema, the
 * floor moves to it and the sync parses each change with it on the way out.
 */
export interface IcsEventUpsert {
  change: 'upsert';
  connectionId: string;
  calendarId: string;
  eventId: string;
  calendarName: string | null;
  seriesId: string | null;
  originalStart: CalendarTime | null;
  title: string;
  description: string | null;
  location: string | null;
  allDay: boolean;
  start: CalendarTime;
  end: CalendarTime;
  recurrence: string[];
  status: 'confirmed' | 'tentative' | 'cancelled';
  webUrl: string | null;
  modifiedAt: string | null;
}

export interface IcsEventRemoved {
  change: 'removed';
  connectionId: string;
  calendarId: string;
  eventId: string;
  observedAt: string;
}

export type IcsEventChange = IcsEventUpsert | IcsEventRemoved;

/** Where a feed's events land: the connection and the calendar they are keyed under. */
export interface IcsCalendarKey {
  connectionId: string;
  calendarId: string;
  calendarName: string | null;
}

/** An event the feed carries that cannot be landed, and why. Never the event's content. */
export interface IcsSkippedEvent {
  uid: string | null;
  reason: string;
}

const RECURRENCE = ['RRULE', 'RDATE', 'EXDATE'];
/** The most recurrence lines an event carries (`CALENDAR_RECURRENCE_MAX_LINES` in contracts). */
export const ICS_RECURRENCE_MAX_LINES = 100;

function text(c: IcsComponent, name: string): string | null {
  const p = prop(c, name);
  if (p === undefined) return null;
  const v = icsText(p.value).trim();
  return v === '' ? null : v;
}

/** A link a person can open: `http(s)` only. */
function webUrlOf(c: IcsComponent): string | null {
  const v = prop(c, 'URL')?.value.trim() ?? '';
  return /^https?:\/\/\S+$/i.test(v) ? v : null;
}

/** `LAST-MODIFIED` as an ISO instant; it is always written in UTC. */
function modifiedAtOf(c: IcsComponent): string | null {
  const p = prop(c, 'LAST-MODIFIED');
  const w = p ? icsWhen(p) : null;
  return w?.kind === 'dateTime' && w.zone === 'UTC' ? new Date(w.wallMs).toISOString() : null;
}

function statusOf(c: IcsComponent): IcsEventUpsert['status'] {
  const v = prop(c, 'STATUS')?.value.trim().toUpperCase();
  return v === 'TENTATIVE' ? 'tentative' : v === 'CANCELLED' ? 'cancelled' : 'confirmed';
}

/** The key one changed occurrence is told apart by: the series' UID and the start it replaces. */
function occurrenceKey(t: CalendarTime): string {
  return 'date' in t ? t.date : new Date(Date.parse(t.dateTime)).toISOString().replace('.000Z', 'Z');
}

/** Where an event ends: `DTEND`, else `DTSTART` + `DURATION`, else a day after a date or at the start. */
function endOf(c: IcsComponent, start: IcsWhen): IcsWhen {
  const dtend = prop(c, 'DTEND');
  const end = dtend ? icsWhen(dtend) : null;
  if (end !== null && end.kind === start.kind) return end;
  const duration = prop(c, 'DURATION');
  const ms = duration ? icsDurationMs(duration.value) : null;
  if (ms !== null && ms >= 0) return start.kind === 'date' ? addDays(start, Math.max(1, Math.round(ms / 86_400_000))) : { ...start, wallMs: start.wallMs + ms };
  return start.kind === 'date' ? addDays(start, 1) : start;
}

/** One `VEVENT` as the neutral upsert, or why it cannot be one. */
export function eventUpsertOf(c: IcsComponent, key: IcsCalendarKey, zones: IcsZones): IcsEventUpsert | IcsSkippedEvent {
  const uid = prop(c, 'UID')?.value.trim() || null;
  if (uid === null) return { uid, reason: 'it has no UID' };
  const dtstart = prop(c, 'DTSTART');
  const startWhen = dtstart ? icsWhen(dtstart) : null;
  if (startWhen === null) return { uid, reason: 'it has no start a calendar can read' };
  const start = zones.render(startWhen);
  let end = zones.render(endOf(c, startWhen));
  // A feed that ends an event before it starts is read as ending when it starts.
  if (instantOf(end) < instantOf(start)) end = start;

  const recurrenceIdProp = prop(c, 'RECURRENCE-ID');
  const recurrenceId = recurrenceIdProp ? icsWhen(recurrenceIdProp) : null;
  if (recurrenceIdProp && recurrenceId === null) return { uid, reason: 'its RECURRENCE-ID is not a time a calendar can read' };
  const originalStart = recurrenceId === null ? null : zones.render(recurrenceId);
  // A changed occurrence carries no rules of its own: they are the series'.
  const recurrence = originalStart !== null ? [] : c.properties.filter((p) => RECURRENCE.includes(p.name)).map(icsLine);
  if (recurrence.length > ICS_RECURRENCE_MAX_LINES) return { uid, reason: `it has more than ${ICS_RECURRENCE_MAX_LINES} recurrence lines` };

  return {
    change: 'upsert',
    connectionId: key.connectionId,
    calendarId: key.calendarId,
    eventId: originalStart === null ? uid : `${uid}#${occurrenceKey(originalStart)}`,
    calendarName: key.calendarName,
    seriesId: originalStart === null ? null : uid,
    originalStart,
    title: text(c, 'SUMMARY') ?? '',
    description: text(c, 'DESCRIPTION'),
    location: text(c, 'LOCATION'),
    allDay: startWhen.kind === 'date',
    start,
    end,
    recurrence,
    status: statusOf(c),
    webUrl: webUrlOf(c),
    modifiedAt: modifiedAtOf(c),
  };
}

/**
 * Every event a calendar carries, keyed by `eventId`, in `eventId` order. Where a feed carries one
 * id twice (an event re-sent with a higher `SEQUENCE`), the highest sequence wins, then the later.
 */
export function eventsOf(calendar: IcsComponent, key: IcsCalendarKey, zones: IcsZones): { events: IcsEventUpsert[]; skipped: IcsSkippedEvent[] } {
  const byId = new Map<string, { event: IcsEventUpsert; sequence: number }>();
  const skipped: IcsSkippedEvent[] = [];
  for (const c of calendar.components) {
    if (c.name !== 'VEVENT') continue;
    const out = eventUpsertOf(c, key, zones);
    if (!('change' in out)) {
      skipped.push(out);
      continue;
    }
    const sequence = Number(prop(c, 'SEQUENCE')?.value ?? 0) || 0;
    const held = byId.get(out.eventId);
    if (held === undefined || sequence >= held.sequence) byId.set(out.eventId, { event: out, sequence });
  }
  const events = [...byId.values()].map((v) => v.event).sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));
  return { events, skipped };
}

/** The calendar's name, as the feed gives it. */
export function calendarNameOf(calendar: IcsComponent): string | null {
  return text(calendar, 'X-WR-CALNAME');
}

/** The id a feed gives its own calendar (`X-WR-RELCALID`), when it gives one. */
export function calendarRelIdOf(calendar: IcsComponent): string | null {
  return text(calendar, 'X-WR-RELCALID');
}
