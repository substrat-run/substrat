import { expect, it } from 'vitest';
import { liveModeOf } from '../src/live-mode.js';

/** The one-day way back (#4361 row 8): `?live=feed` keeps the old path for this browser until `?live=reads`. */
it('keeps the old path once asked for, until asked back', () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  };
  expect(liveModeOf('', storage)).toBe('reads');
  expect(liveModeOf('?live=feed', storage)).toBe('feed');
  expect(liveModeOf('', storage)).toBe('feed');
  expect(liveModeOf('?live=reads', storage)).toBe('reads');
  expect(liveModeOf('', storage)).toBe('reads');
  // Storage that refuses: the address alone decides.
  const refusing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => {} };
  expect(liveModeOf('?live=feed', refusing)).toBe('feed');
  expect(liveModeOf('', refusing)).toBe('reads');
});
