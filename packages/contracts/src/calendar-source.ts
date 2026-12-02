import { z } from 'zod';
import { calendarDate, instant } from './ids.js';

/**
 * Calendar-source vocabulary (#3562): what a vertical sees of a provider that holds calendars and
 * task lists, whichever provider it is.
 *
 * A calendar source is a connector whose far side is a calendar: events, some of them recurring,
 * some of them all-day, each in a time zone. The first to land it is the secret iCal address
 * (`connectors/ics`); the Google Workspace and per-person Google connectors (#3564, #3565) land the
 * same shapes, so a vertical codes against these names and swapping how a calendar is brought in
 * keeps its landing operation, its tables and the schemas it parses. The CONNECTION stays the
 * provider's (its credential, its probe, its binding).
 *
 * Two shapes cross, each landed through the vertical's own operation, one record per invoke:
 *
 * - {@link calendarEventChange} — an event as it now stands, or that it is gone;
 * - {@link taskChange} — a task as it now stands, or that it is gone. No connector lands it yet:
 *   an iCal feed carries no tasks. It is here so the first provider that does lands on these words.
 *
 * The invariants a provider's sync holds, which no schema here can:
 *
 * - **Delivery is at least once, keyed by the provider's id** (`eventId`, `taskId`). A landing
 *   operation upserts by it and may see the same change twice.
 * - **A recurring event arrives once, as its series**, with its rules in `recurrence` as the
 *   source states them (RFC 5545 `RRULE`, `RDATE` and `EXDATE` lines). Occurrences are not
 *   expanded: a vertical that needs them expands the rules itself, over the window it shows.
 * - **One changed occurrence of a series arrives as an event of its own**, with `seriesId` naming
 *   the series and `originalStart` the occurrence it replaces. A cancelled occurrence is such an
 *   event with `status: 'cancelled'`, which is how a source says "not this one".
 * - **A removal is reported only for an id that was delivered**, and is as safe to repeat as an
 *   upsert. It says the event left the calendar (deleted, or the source stopped showing it); a
 *   cancelled event the source still shows is an upsert with that status, never a removal.
 * - **An all-day event has dates, a timed event has instants.** `allDay` says which, both ends are
 *   the same kind, and an all-day `end` is the day AFTER the last day, as RFC 5545 and every
 *   calendar API count it.
 *
 * An event carries personal data (who meets whom, where, about what). A vertical that lands it
 * declares those columns as such.
 */

/**
 * When something starts, ends or is due: a whole day (`date`), or an instant (`dateTime`, RFC 3339
 * with its UTC offset) with the time zone the source placed it in, as the source names it (an IANA
 * name such as `Europe/Stockholm`, or the provider's own, such as Outlook's
 * `W. Europe Standard Time`). `timeZone` is `null` when the source named none; the offset is then
 * the whole truth.
 */
export const calendarTime = z.union([
  z.object({ date: calendarDate }).strict(),
  z
    .object({
      dateTime: z.string().datetime({ offset: true }),
      timeZone: z.string().min(1).max(100).nullable(),
    })
    .strict(),
]);
export type CalendarTime = z.infer<typeof calendarTime>;

const isDate = (t: CalendarTime): t is { date: string } => 'date' in t;
const startOf = (t: CalendarTime): number => (isDate(t) ? Date.parse(`${t.date}T00:00:00Z`) : Date.parse(t.dateTime));

/** Where an event stands at the source. A cancelled one is still shown by the source. */
export const calendarEventStatus = z.enum(['confirmed', 'tentative', 'cancelled']);
export type CalendarEventStatus = z.infer<typeof calendarEventStatus>;

/** Most recurrence lines one event may carry. */
export const CALENDAR_RECURRENCE_MAX_LINES = 100;

const eventKey = {
  connectionId: z.string().min(1),
  /** The calendar's id at the source. One connection may hold several calendars. */
  calendarId: z.string().min(1),
  /** The event's id at the source — the stable key. A changed occurrence has an id of its own. */
  eventId: z.string().min(1),
};

/**
 * An event as it now stands at the source. `title` is `''` when the source gave none.
 * `modifiedAt` is when the source last changed it, when the source says.
 */
export const calendarEventUpsert = z
  .object({
    change: z.literal('upsert'),
    ...eventKey,
    /** The calendar's name, when the source gives one. */
    calendarName: z.string().nullable(),
    /** For one changed occurrence of a series: the series' `eventId`. `null` for anything else. */
    seriesId: z.string().min(1).nullable(),
    /** For one changed occurrence: the start the series gave it, which it replaces. */
    originalStart: calendarTime.nullable(),
    title: z.string(),
    description: z.string().nullable(),
    location: z.string().nullable(),
    allDay: z.boolean(),
    start: calendarTime,
    /** Exclusive: an all-day event on 3 December ends `{ date: '…-12-04' }`. */
    end: calendarTime,
    /** The series' rules, one RFC 5545 line each (`RRULE:…`, `RDATE…`, `EXDATE…`). `[]` when it does not repeat. */
    recurrence: z.array(z.string().min(1)).max(CALENDAR_RECURRENCE_MAX_LINES),
    status: calendarEventStatus,
    /** The event's page at the source, when it has one a person can open. */
    webUrl: z.string().nullable(),
    modifiedAt: instant.nullable(),
  })
  .refine((e) => isDate(e.start) === e.allDay && isDate(e.end) === e.allDay, {
    message: 'an all-day event starts and ends on dates, a timed event on instants',
    path: ['allDay'],
  })
  .refine((e) => startOf(e.end) >= startOf(e.start), { message: 'an event ends no earlier than it starts', path: ['end'] })
  .refine((e) => (e.seriesId === null) === (e.originalStart === null), {
    message: 'a changed occurrence names both its series and the start it replaces',
    path: ['originalStart'],
  });

/** The event left the calendar. Reported only for an id that was delivered. */
export const calendarEventRemoved = z.object({
  change: z.literal('removed'),
  ...eventKey,
  /** When the connector saw it gone. */
  observedAt: instant,
});

/**
 * What a calendar sync lands through the binding's operation, one event per invoke. Parsed with
 * this schema on the way out, so a vertical compiled against one version of a connector gets a
 * throw rather than a reshaped change from another.
 */
export const calendarEventChange = z.union([calendarEventUpsert, calendarEventRemoved]);
export type CalendarEventChange = z.infer<typeof calendarEventChange>;

/** Where a task stands. */
export const taskStatus = z.enum(['open', 'completed']);
export type TaskStatus = z.infer<typeof taskStatus>;

const taskKey = {
  connectionId: z.string().min(1),
  /** The task list's id at the source. */
  listId: z.string().min(1),
  /** The task's id at the source — the stable key. */
  taskId: z.string().min(1),
};

/** A task as it now stands at the source. */
export const taskUpsert = z
  .object({
    change: z.literal('upsert'),
    ...taskKey,
    listName: z.string().nullable(),
    /** The task this one is a subtask of, when the source nests them. */
    parentTaskId: z.string().min(1).nullable(),
    title: z.string(),
    notes: z.string().nullable(),
    status: taskStatus,
    /** When it is due: a day, or an instant where the source keeps a time. */
    due: calendarTime.nullable(),
    /** When it was completed; `null` while it is open. */
    completedAt: instant.nullable(),
    webUrl: z.string().nullable(),
    modifiedAt: instant.nullable(),
  })
  .refine((t) => t.status === 'completed' || t.completedAt === null, {
    message: 'an open task has no completion time',
    path: ['completedAt'],
  });

/** The task left its list. Reported only for an id that was delivered. */
export const taskRemoved = z.object({
  change: z.literal('removed'),
  ...taskKey,
  observedAt: instant,
});

/** What a task sync lands through the binding's operation, one task per invoke. */
export const taskChange = z.union([taskUpsert, taskRemoved]);
export type TaskChange = z.infer<typeof taskChange>;
