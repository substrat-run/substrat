import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareWorkerBundle, resolveWranglerConfig } from '@substrat-run/cli/dist/push.js';
import { wireNonceStoreOf, wireUpCallsOf } from '@substrat-run/control-plane-api';
import { expect, it } from 'vitest';

/**
 * What the control plane reads out of this app's real bundle, built as a push builds it. The auth server
 * has no kernel scope host and registers its issuer object as the nonce store instead (`src/worker.ts`).
 * Read as keeping none, it would be held in `dual` for good; the workerd suite (`signed-calls.test.ts`)
 * holds that the store it is read as having is one the platform's entry can spend in.
 */
it('the auth server’s own bundle reads as keeping nonces, and as making no up-call on the shared credential', async () => {
  const dir = fileURLToPath(new URL('..', import.meta.url));
  // The app's own build step rewrites files the suites beside this one read: they are built before any of them.
  // Naming the needs is what makes the push write the config it is handed, not read this app's own file.
  const { cfg } = resolveWranglerConfig(dir);
  const needs = { entry: 'src/worker.ts', needsNodeCompat: false, stores: [], scopeStores: [], tenantStores: [], blobStores: [] };
  const { out } = await prepareWorkerBundle(dir, { cfg: { ...cfg, build: undefined }, needs }, 'auth-server');
  try {
    const modules = readdirSync(out)
      .filter((name) => name.endsWith('.js'))
      .map((name) => ({ name, content: new Uint8Array(readFileSync(join(out, name))), contentType: 'application/javascript+module' }));
    expect(wireNonceStoreOf(modules)).toBe(true);
    // The root of contracts is in this bundle, the table of up-call paths is not. Its relay sign-in's healing
    // is marked as made on the proven caller alone, which the control plane never lets in on the shared
    // credential (K-58 step 7): it reads as making no credential up-call at all, so it holds no withdrawal.
    expect(wireUpCallsOf(modules)).toEqual([]);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
  // Wrangler bundles the whole worker: seconds here, more on a loaded runner.
}, 90_000);
