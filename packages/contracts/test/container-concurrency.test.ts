import { describe, expect, it } from 'vitest';
import {
  CONTAINER_PASS_CONCURRENCY_DEFAULT,
  CONTAINER_PASS_CONCURRENCY_MAX,
  containerPassConcurrencyOf,
  containerPlacementOf,
} from '../src/index.js';

// #3823 item 1: how many of one job's passes may hold a container in one scope at a time.
describe('a container job declares how many of its passes run at once', () => {
  const base = { placement: 'container', runtime: 'node24' };

  it('is the platform default when undeclared, and the declared count up to the ceiling', () => {
    expect(containerPlacementOf('j', base).maxConcurrent).toBeUndefined();
    expect(containerPassConcurrencyOf(containerPlacementOf('j', base))).toBe(CONTAINER_PASS_CONCURRENCY_DEFAULT);
    expect(containerPassConcurrencyOf(containerPlacementOf('j', { ...base, maxConcurrent: 2 }))).toBe(2);
    expect(containerPassConcurrencyOf(containerPlacementOf('j', { ...base, maxConcurrent: CONTAINER_PASS_CONCURRENCY_MAX }))).toBe(
      CONTAINER_PASS_CONCURRENCY_MAX,
    );
    for (const bad of [0, 1.5, CONTAINER_PASS_CONCURRENCY_MAX + 1, '3']) {
      expect(() => containerPlacementOf('j', { ...base, maxConcurrent: bad })).toThrow(/maxConcurrent is an integer from 1 to/);
    }
  });

  it('reads a placement a release carried as the default when its count is missing or malformed', () => {
    const stored = { runtime: 'node24', instance: 'lite', passDeadlineMs: 60_000 };
    expect(containerPassConcurrencyOf(stored as { maxConcurrent?: number })).toBe(CONTAINER_PASS_CONCURRENCY_DEFAULT);
    expect(containerPassConcurrencyOf({ ...stored, maxConcurrent: -1 })).toBe(CONTAINER_PASS_CONCURRENCY_DEFAULT);
    expect(containerPassConcurrencyOf({ ...stored, maxConcurrent: 10_000 })).toBe(CONTAINER_PASS_CONCURRENCY_MAX);
  });
});
