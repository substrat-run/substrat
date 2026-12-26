/**
 * The `AsyncLocalStorage` class the control plane's objects meter their rows with (`platform-object-work.ts`),
 * handed over under the key the platform entry publishes its own under. The adapter cannot import
 * `node:async_hooks` itself (the dashboard and the scaffold bundle it with no node flag, #2245), so the worker
 * that has the flag does: `nodejs_als` in this worker's `wrangler.jsonc`, which gives `node:async_hooks` alone.
 * Without the class every row is booked as `unattributed`, the one thing the meter exists to avoid.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { ASYNC_LOCAL_STORAGE_GLOBAL } from '@substrat-run/adapter-cloudflare';

(globalThis as unknown as Record<symbol, unknown>)[Symbol.for(ASYNC_LOCAL_STORAGE_GLOBAL)] = AsyncLocalStorage;
