import { describe, expect, it } from 'vitest';
import { eventsOf, IcsZones, parseIcs, type IcsEventUpsert } from '../src/index.js';
import { fixture } from './world.js';

const KEY = { connectionId: 'c1', calendarId: 'cal', calendarName: 'Team calendar' };
const read = (name: string) => {
  const calendar = parseIcs(fixture(name));
  const zones = new IcsZones(calendar);
  return { ...eventsOf(calendar, KEY, zones), zones };
};
const byId = (events: IcsEventUpsert[], id: string) => events.find((e) => e.eventId === id)!;

describe('a Google secret-address feed', () => {
  const { events, skipped } = read('google.ics');
  const SERIES = 'standup-1@google.com';

  it('lands a series once, with its rules and exceptions as written, in its zone', () => {
    expect(byId(events, SERIES)).toEqual({
      change: 'upsert',
      ...KEY,
      eventId: SERIES,
      seriesId: null,
      originalStart: null,
      title: 'Standup',
      description: null,
      location: null,
      allDay: false,
      start: { dateTime: '2026-11-30T09:15:00+01:00', timeZone: 'Europe/Stockholm' },
      end: { dateTime: '2026-11-30T09:30:00+01:00', timeZone: 'Europe/Stockholm' },
      recurrence: ['RRULE:FREQ=WEEKLY;WKST=MO;BYDAY=MO,WE', 'EXDATE;TZID=Europe/Stockholm:20261202T091500'],
      status: 'confirmed',
      webUrl: null,
      modifiedAt: '2026-11-20T10:15:00.000Z',
    });
  });

  it('lands a moved and a cancelled occurrence as events of their own, naming the series and the start they replace', () => {
    const moved = byId(events, `${SERIES}#2026-12-07T08:15:00Z`);
    expect(moved).toMatchObject({
      seriesId: SERIES,
      originalStart: { dateTime: '2026-12-07T09:15:00+01:00', timeZone: 'Europe/Stockholm' },
      start: { dateTime: '2026-12-07T10:00:00+01:00', timeZone: 'Europe/Stockholm' },
      title: 'Standup (moved)',
      recurrence: [],
    });
    expect(byId(events, `${SERIES}#2026-12-09T08:15:00Z`)).toMatchObject({ seriesId: SERIES, status: 'cancelled' });
  });

  it('reads an all-day event as dates with an exclusive end, a UTC event, escaped and folded text, and a duration across summer time', () => {
    expect(byId(events, 'holiday-1@google.com')).toMatchObject({ allDay: true, start: { date: '2026-12-24' }, end: { date: '2026-12-27' }, title: 'Christmas, office closed' });
    expect(byId(events, 'review-1@google.com')).toMatchObject({
      start: { dateTime: '2026-12-03T13:00:00Z', timeZone: 'UTC' },
      location: 'Room 4, second floor',
      description: 'Agenda:\n1. Numbers\n2. Hiring; budget\nJoin: https://meet.example.com/abc-defg-hij',
      webUrl: 'https://calendar.example.com/event?eid=review-1',
      status: 'tentative',
    });
    expect(byId(events, 'summer-1@google.com')).toMatchObject({
      start: { dateTime: '2026-06-15T08:00:00+02:00', timeZone: 'Europe/Stockholm' },
      end: { dateTime: '2026-06-15T09:30:00+02:00', timeZone: 'Europe/Stockholm' },
    });
  });

  it('orders events by id, and names an event it cannot read without its content', () => {
    expect(events.map((e) => e.eventId)).toEqual([...events.map((e) => e.eventId)].sort());
    expect(events).toHaveLength(6);
    expect(skipped).toEqual([{ uid: null, reason: 'it has no UID' }]);
  });
});

describe('time zones a feed names', () => {
  it("reads Outlook's Windows zone from the feed's own VTIMEZONE, on both sides of summer time", () => {
    const { events } = read('outlook.ics');
    expect(events.map((e) => e.start)).toEqual([
      { dateTime: '2026-06-10T14:00:00+02:00', timeZone: 'W. Europe Standard Time' },
      { dateTime: '2026-12-15T09:00:00+01:00', timeZone: 'W. Europe Standard Time' },
    ]);
  });

  it("reads a floating time in the calendar's own zone", () => {
    const { events } = read('icloud.ics');
    expect(events.map((e) => e.start)).toEqual([
      { dateTime: '2026-07-04T12:00:00-04:00', timeZone: 'America/New_York' },
      { dateTime: '2026-12-01T08:30:00-05:00', timeZone: 'America/New_York' },
    ]);
  });

  it('reads a zone it cannot resolve as UTC, keeping its name, and lists it', () => {
    const calendar = parseIcs(fixture('icloud.ics').replace('TZID=America/New_York', 'TZID=Mars/Olympus'));
    const zones = new IcsZones(calendar);
    const dentist = eventsOf(calendar, KEY, zones).events.find((e) => e.title === 'Dentist')!;
    expect(dentist.start).toEqual({ dateTime: '2026-12-01T08:30:00Z', timeZone: 'Mars/Olympus' });
    expect([...zones.unread]).toEqual(['Mars/Olympus']);
  });
});
