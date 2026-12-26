import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ASYNC_LOCAL_STORAGE_GLOBAL } from '@substrat-run/adapter-cloudflare';
import config from '../wrangler.jsonc?raw';
import { PlatformDrainKickDO } from '../src/worker.js';

/**
 * The meter of the rows each method of the control plane's objects reads and writes needs
 * `AsyncLocalStorage`, and the deployed worker has it only by `nodejs_als` (this pool adds
 * `nodejs_compat` of its own, so a suite that merely ran would pass without it). Held here: the flag in
 * both environments, and the class handed to the meter by the worker itself.
 */
describe('the control plane meters its objects\' rows (platform-object-work.ts)', () => {
  it('has the node flag that gives it AsyncLocalStorage, in both environments', () => {
    // Top level and `env.test`: a named environment inherits nothing it is not given.
    expect(config.match(/"compatibility_flags":\s*\[[^\]]*"nodejs_als"[^\]]*\]/g)).toHaveLength(2);
  });

  it('hands the meter the class itself, not what a test pool happens to give', () => {
    // Published by the worker's own import, under the key the adapter reads before it falls back to node's.
    const published = (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(ASYNC_LOCAL_STORAGE_GLOBAL)];
    expect(typeof published).toBe('function');
    expect(new (published as new () => { run(s: unknown, f: () => unknown): unknown })().run(1, () => 'ran')).toBe('ran');
  });

  it('meters the drain kick object: its methods are wrapped and it holds a meter where the dataset is bound', async () => {
    expect(PlatformDrainKickDO.prototype.kick.name).toBe('meteredEntry');
    expect(PlatformDrainKickDO.prototype.alarm.name).toBe('meteredEntry');
    const kicks = (env as unknown as { PLATFORM_DRAIN_KICK: DurableObjectNamespace }).PLATFORM_DRAIN_KICK;
    await runInDurableObject(kicks.get(kicks.idFromName('meter-wiring')), (instance) => {
      expect((instance as unknown as { objectWork?: unknown }).objectWork).toBeDefined();
    });
  });
});
