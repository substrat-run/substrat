import { expect, it, vi } from 'vitest';
import { consumerWalks, executorWalks, ulidFloor } from '../src/index.js';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-01-10T12:30:00.000Z');
const A = { moduleId: '@m/a', eventType: 'x.done' };
const B = { moduleId: '@m/b', eventType: 'x.done' };
const store = () => {
  const held = new Map<string, string>();
  return { held, stamps: { get: (k: string) => held.get(k) ?? null, set: (k: string, v: string) => void held.set(k, v), drop: (k: string) => void held.delete(k) } };
};
const prefix = (ms: number) => ulidFloor(ms).slice(0, 10);

it('one stamp and one mark serve every consumer, under a key of exactly that set', () => {
  expect(consumerWalks.id([A, B])).toBe(consumerWalks.id([B, A]));
  const { held, stamps } = store();
  const first = consumerWalks.pass(stamps, [A], NOW);
  expect(first.after(0)).toBe('');
  // A later round looks for what the consumers emitted since, never through the history again.
  expect(first.after(1)).toBe(prefix(NOW - 1.5 * HOUR));
  expect(held.size).toBe(0);
  first.ended();
  expect(held.size).toBe(2);
  expect(consumerWalks.pass(stamps, [A], NOW).after(0)).toBe(prefix(NOW - 1.5 * HOUR));
  // Another set of consumers walks everything, and so does the day after.
  expect(consumerWalks.pass(stamps, [A, B], NOW).after(0)).toBe('');
  expect(consumerWalks.pass(stamps, [A], NOW + executorWalks.periodMs).after(0)).toBe('');
});

it('a pass that did not end writes nothing, so the next walks again', () => {
  const { held, stamps } = store();
  consumerWalks.pass(stamps, [A], NOW).found(`${prefix(NOW)}0000000000000000`);
  expect(held.size).toBe(0);
});

it('a stamp that was untrue is caught by the day’s walk: logged, dropped, and walked again', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    const { held, stamps } = store();
    consumerWalks.pass(stamps, [A], NOW).ended();
    const day = consumerWalks.pass(stamps, [A], NOW + executorWalks.periodMs);
    day.found(`${prefix(NOW - 5 * HOUR)}0000000000000000`);
    day.ended();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(held.size).toBe(0);
  } finally {
    warn.mockRestore();
  }
});
