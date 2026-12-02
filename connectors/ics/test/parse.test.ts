import { describe, expect, it } from 'vitest';
import { icsContentLine, icsDurationMs, IcsParseError, icsText, parseIcs } from '../src/index.js';

describe('parseIcs', () => {
  it('unfolds lines, reads quoted parameters and keeps nesting', () => {
    const calendar = parseIcs(
      'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nATTENDEE;CN="Lund, Eva";ROLE=REQ-PARTICIPANT:mailto:eva@\r\n example.com\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n',
    );
    const event = calendar.components[0]!;
    expect(event.properties[0]).toEqual({ name: 'ATTENDEE', params: { CN: 'Lund, Eva', ROLE: 'REQ-PARTICIPANT' }, value: 'mailto:eva@example.com' });
    expect(event.components[0]!.name).toBe('VALARM');
  });

  it('refuses a body cut off before its calendar ends, a block closed out of order, and what is no calendar at all', () => {
    const cut = 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:a\nEND:VEVENT\nBEGIN:VEVENT\nUID:b\n';
    expect(() => parseIcs(cut)).toThrow(/cut off/);
    expect(() => parseIcs('BEGIN:VCALENDAR\nBEGIN:VEVENT\nEND:VCALENDAR\n')).toThrow(IcsParseError);
    expect(() => parseIcs('<!doctype html><html><body>Sign in</body></html>')).toThrow(/not an iCalendar feed/);
    expect(() => parseIcs('BEGIN:VCALENDAR\nEND:VCALENDAR\nBEGIN:VCALENDAR\nEND:VCALENDAR\n')).toThrow(/after its calendar ends/);
  });

  it('reads TEXT escapes, durations, and refuses a content line without a value', () => {
    expect(icsText('a\\, b\; c\\nd\\\\e')).toBe('a, b; c\nd\\e');
    expect(icsDurationMs('PT1H30M')).toBe(5_400_000);
    expect(icsDurationMs('-P1W')).toBe(-604_800_000);
    expect(icsDurationMs('P')).toBeNull();
    expect(icsContentLine('SUMMARY')).toBeNull();
  });
});
