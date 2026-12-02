import { calendarEventChange } from '@substrat-run/contracts';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { eventsOf, IcsZones, parseIcs, type IcsEventChange } from '../src/index.js';
import { fixture } from './world.js';

/**
 * The connector builds its changes against a structural copy of `calendarEventChange` (its peer
 * floor predates the schema, `src/events.ts`). This holds the copy to the schema: the type is the
 * schema's input, and every change built from every fixture parses unchanged.
 */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameType: Same<IcsEventChange, z.input<typeof calendarEventChange>> = true;

describe('the neutral calendar shape', () => {
  it('is what every change built from the fixtures is, unchanged', () => {
    expect(sameType).toBe(true);
    for (const name of ['google.ics', 'outlook.ics', 'icloud.ics']) {
      const calendar = parseIcs(fixture(name));
      const { events } = eventsOf(calendar, { connectionId: 'c1', calendarId: 'cal', calendarName: null }, new IcsZones(calendar));
      for (const event of events) expect(calendarEventChange.parse(event)).toEqual(event);
    }
  });
});
