/**
 * K-69: the scope's kick to the control plane is bounded, and the bound's timer does not outlive the call.
 * The scope's alarm awaits the kick before its retries, purge and prune, so an ask that never answers
 * must not hold them. A small bound is injected; one test holds the default.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SCOPE_PROMPT_BOUND_MS as WAKE_KICK_BOUND_MS } from '../src/scope-prompt.js';
import { kickControlPlane } from '../src/scope-wake.js';

const body = () => ({ tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()), platformRequests: true, events: false, source: 'scope' as const, brokerEnvironments: true as const });

describe('the wake kick is bounded', () => {
  afterEach(() => vi.useRealTimers());

  it('gives up on an ask that never answers, even one that ignores its signal', async () => {
    const hang = () => new Promise<Response>(() => {});
    await expect(kickControlPlane(hang, body(), 20)).rejects.toThrow(/took over 20 ms/);
  });

  it('leaves no timer behind after an answer, a refusal or a throw', async () => {
    vi.useFakeTimers();
    await kickControlPlane(async () => Response.json({ wake: { platformRequests: 'scope' } }), body(), 5_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(await kickControlPlane(async () => new Response('no', { status: 503 }), body(), 5_000)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    await expect(kickControlPlane(async () => { throw new Error('down'); }, body(), 5_000)).rejects.toThrow('down');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is about a minute by default', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const hang = (_b: unknown, s?: AbortSignal) => new Promise<Response>(() => { signal = s; });
    const kicked = kickControlPlane(hang, body()).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(WAKE_KICK_BOUND_MS - 1);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    expect((await kicked) as Error).toBeInstanceOf(Error);
    expect(WAKE_KICK_BOUND_MS).toBe(60_000);
  });
});
