/**
 * #3562: the provider-neutral calendar and task vocabulary. Each refusal sits beside the nearest
 * input it must still admit, so a bound that drifts in either direction goes red.
 */
import { describe, expect, it } from 'vitest';
import { calendarEventChange, calendarTime, taskChange } from '../src/calendar-source.js';

const timed = (over: Record<string, unknown> = {}) => ({
  change: 'upsert',
  connectionId: 'c1',
  calendarId: 'cal',
  eventId: 'e1',
  calendarName: 'Work',
  seriesId: null,
  originalStart: null,
  title: 'Standup',
  description: null,
  location: null,
  allDay: false,
  start: { dateTime: '2026-12-03T09:00:00+01:00', timeZone: 'Europe/Stockholm' },
  end: { dateTime: '2026-12-03T09:15:00+01:00', timeZone: 'Europe/Stockholm' },
  recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE'],
  status: 'confirmed',
  webUrl: null,
  modifiedAt: '2026-12-01T10:00:00Z',
  ...over,
});

describe('calendarTime', () => {
  it('admits a date or an instant with its offset, and refuses a date that does not exist or an instant without one', () => {
    expect(calendarTime.safeParse({ date: '2028-02-29' }).success).toBe(true);
    expect(calendarTime.safeParse({ date: '2026-02-29' }).success).toBe(false);
    expect(calendarTime.safeParse({ dateTime: '2026-12-03T09:00:00Z', timeZone: null }).success).toBe(true);
    expect(calendarTime.safeParse({ dateTime: '2026-12-03T09:00:00', timeZone: 'Europe/Stockholm' }).success).toBe(false);
    expect(calendarTime.safeParse({ date: '2026-12-03', dateTime: '2026-12-03T09:00:00Z', timeZone: null }).success).toBe(false);
  });
});

describe('calendarEventChange', () => {
  it('admits a timed series, an all-day event, a changed occurrence and a removal', () => {
    expect(calendarEventChange.parse(timed()).change).toBe('upsert');
    expect(calendarEventChange.safeParse(timed({ allDay: true, start: { date: '2026-12-03' }, end: { date: '2026-12-04' }, recurrence: [] })).success).toBe(true);
    const occurrence = timed({ eventId: 'e1#20261207', seriesId: 'e1', originalStart: { dateTime: '2026-12-07T09:00:00+01:00', timeZone: 'Europe/Stockholm' }, status: 'cancelled', recurrence: [] });
    expect(calendarEventChange.safeParse(occurrence).success).toBe(true);
    expect(calendarEventChange.parse({ change: 'removed', connectionId: 'c1', calendarId: 'cal', eventId: 'e1', observedAt: '2026-12-02T08:00:00+01:00' })).toMatchObject({
      observedAt: '2026-12-02T07:00:00.000Z',
    });
  });

  it('refuses an all-day flag that disagrees with its ends, an end before its start, and half a changed occurrence', () => {
    expect(calendarEventChange.safeParse(timed({ allDay: true })).success).toBe(false);
    expect(calendarEventChange.safeParse(timed({ allDay: true, start: { date: '2026-12-03' } })).success).toBe(false);
    expect(calendarEventChange.safeParse(timed({ end: { dateTime: '2026-12-03T08:59:00+01:00', timeZone: null } })).success).toBe(false);
    expect(calendarEventChange.safeParse(timed({ seriesId: 'e0' })).success).toBe(false);
    expect(calendarEventChange.safeParse(timed({ status: 'busy' })).success).toBe(false);
  });
});

describe('taskChange', () => {
  const task = (over: Record<string, unknown> = {}) => ({
    change: 'upsert',
    connectionId: 'c1',
    listId: 'l1',
    taskId: 't1',
    listName: null,
    parentTaskId: null,
    title: 'Send the minutes',
    notes: null,
    status: 'completed',
    due: { date: '2026-12-05' },
    completedAt: '2026-12-04T16:00:00Z',
    webUrl: null,
    modifiedAt: null,
    ...over,
  });

  it('admits a completed task and a removal, and refuses an open task that says when it was completed', () => {
    expect(taskChange.safeParse(task()).success).toBe(true);
    expect(taskChange.safeParse(task({ status: 'open', completedAt: null })).success).toBe(true);
    expect(taskChange.safeParse(task({ status: 'open' })).success).toBe(false);
    expect(taskChange.safeParse({ change: 'removed', connectionId: 'c1', listId: 'l1', taskId: 't1', observedAt: '2026-12-02T08:00:00Z' }).success).toBe(true);
  });
});
