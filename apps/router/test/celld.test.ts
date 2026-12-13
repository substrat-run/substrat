import { expect, it, vi } from 'vitest';
import { RateLimitDO } from '../src/celld.js';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(readonly ctx: DurableObjectState) {}
  },
}));

it('counts and refuses requests synchronously without touching durable storage', () => {
  const ctx = {
    get storage(): never {
      throw new Error('Rate-limit windows must stay in memory');
    },
  } as unknown as DurableObjectState;
  const counter = new RateLimitDO(ctx, {});
  const policy = { limit: 1, period: 60 };
  expect(counter.take(policy)).toEqual({ success: true });
  expect(counter.take(policy)).toEqual({ success: false });
});
