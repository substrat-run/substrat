/**
 * A moved scope starts with no rewind points of its own: a recorded bookmark from before the move, and a raw one while the
 * move is younger than the platform's rewind history, are refused at the object that holds the scope now, `force` or not.
 * Recorded ones taken after the move, and a raw one past the history, work as before.
 */
import { expect, it } from 'vitest';
import { REWIND_HISTORY_MS, rewindCrossesMove, rewindMovedRefusalText } from '../src/rewind-moved.js';

const DAY = 24 * 60 * 60 * 1000;
const at = '2026-12-01T12:00:00.000Z';
const t = Date.parse(at);

it('refuses a recorded point from before the move and a raw one inside the history, and nothing else', () => {
  const held = (takenAt: string | null, now: number) => rewindCrossesMove({ heldSince: at, takenAt, now });
  // A scope never moved here: nothing is refused, recorded or raw.
  expect(rewindCrossesMove({ heldSince: null, takenAt: null, now: t })).toBe(false);
  expect(rewindCrossesMove({ heldSince: null, takenAt: '2026-01-01T00:00:00.000Z', now: t })).toBe(false);
  // Recorded: before the move refused whenever it is asked, at and after it allowed.
  expect(held('2026-12-01T11:59:59.999Z', t + 1)).toBe(true);
  expect(held('2026-12-01T11:59:59.999Z', t + 40 * DAY)).toBe(true);
  expect(held(at, t + 1)).toBe(false);
  expect(held('2026-12-01T12:00:01.000Z', t + 1)).toBe(false);
  // Raw: refused while the move is younger than the history, as before it after.
  expect(held(null, t + REWIND_HISTORY_MS - 1)).toBe(true);
  expect(held(null, t + REWIND_HISTORY_MS)).toBe(false);
  // A time that does not read is not known: refused.
  expect(held('not a time', t + 1)).toBe(true);
  expect(rewindCrossesMove({ heldSince: 'not a time', takenAt: at, now: t })).toBe(true);
});

it('names the reason: the scope was moved, and the points from before belong to the old storage', () => {
  expect(rewindMovedRefusalText(at)).toBe(
    `this scope was moved at ${at}, and rewind points from before it belong to the old storage; a moved scope starts with no rewind points of its own`,
  );
});
