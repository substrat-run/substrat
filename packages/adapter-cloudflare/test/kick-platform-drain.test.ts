import { afterEach, describe, expect, it, vi } from 'vitest';
import { scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { kickPlatformDrain } from '../src/scope-sweeper-do.js';

/** The drain kick asks the control plane and does not read the answer: it must not leave the body open. */
describe('kickPlatformDrain', () => {
  it('cancels the answer body it does not read, and asks without one when there is no door', async () => {
    let cancelled = false;
    const body = new ReadableStream({ cancel: () => void (cancelled = true) });
    const env = { SUBSTRAT_SCOPE_PROMPTS: { fetch: async () => new Response(body, { status: 202 }) } };
    await kickPlatformDrain(env, tenantId.parse(ulid()), scopeId.parse(ulid()));
    expect(cancelled).toBe(true);
    // A cancel that fails does not fail a kick that landed.
    const bad = { SUBSTRAT_SCOPE_PROMPTS: { fetch: async () => new Response(new ReadableStream({ cancel: () => Promise.reject(new Error('x')) }), { status: 202 }) } };
    await expect(kickPlatformDrain(bad, tenantId.parse(ulid()), scopeId.parse(ulid()))).resolves.toBeUndefined();
    await expect(kickPlatformDrain({}, tenantId.parse(ulid()), scopeId.parse(ulid()))).resolves.toBeUndefined();
  });

  afterEach(() => vi.useRealTimers());

  it('gives up on a control plane that never answers, since nothing awaits the kick, and leaves no timer', async () => {
    const hang = { SUBSTRAT_SCOPE_PROMPTS: { fetch: () => new Promise<Response>(() => {}) } };
    await expect(kickPlatformDrain(hang, tenantId.parse(ulid()), scopeId.parse(ulid()), 20)).rejects.toThrow(/took over 20 ms/);
    vi.useFakeTimers();
    const ok = { SUBSTRAT_SCOPE_PROMPTS: { fetch: async () => new Response(null, { status: 202 }) } };
    await kickPlatformDrain(ok, tenantId.parse(ulid()), scopeId.parse(ulid()), 5_000);
    expect(vi.getTimerCount()).toBe(0);
  });
});
