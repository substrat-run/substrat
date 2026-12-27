/**
 * A delivery's mark (`executorDeliveredKey`) is its own: two deliveries reading the same type each start at
 * theirs, and an event one of them still owes holds back only that one's mark.
 */
import { expect, it } from 'vitest';
import { executorWalkKey, firstAttemptBound, moveDeliveredMark, type ExecutorWalkStamps } from '../src/executor-first-window.js';
import { ulidFloor } from '../src/ulid.js';

const HOUR = 3_600_000;

it('two deliveries of one type keep marks of their own', () => {
  const kept = new Map<string, string>();
  const stamps: ExecutorWalkStamps = { get: (k) => kept.get(k) ?? null, set: (k, v) => void kept.set(k, v), drop: (k) => void kept.delete(k) };
  const now = Date.parse('2026-01-02T12:30:00.000Z');
  for (const d of ['executor:a', 'executor:b']) stamps.set(executorWalkKey(d, 't'), new Date(now - 60_000).toISOString());
  // a still owes an event from five hours ago; b owes nothing.
  const owed = ulidFloor(now - 5 * HOUR);
  moveDeliveredMark(stamps, firstAttemptBound(stamps, 'executor:a', 't', now), owed);
  moveDeliveredMark(stamps, firstAttemptBound(stamps, 'executor:b', 't', now), null);
  const a = firstAttemptBound(stamps, 'executor:a', 't', now);
  const b = firstAttemptBound(stamps, 'executor:b', 't', now);
  expect(a.after).toBe(owed.slice(0, 10));
  expect(b.after).toBe(ulidFloor(Date.parse('2026-01-02T11:00:00.000Z')).slice(0, 10));
  expect(a.after < b.after).toBe(true);
});
