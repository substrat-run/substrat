import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareWorkerBundle, resolveWranglerConfig } from '@substrat-run/cli/dist/push.js';
import { wireNonceStoreOf, wireUpCallsOf } from '@substrat-run/control-plane-api';
import { expect, it } from 'vitest';

/**
 * What the control plane reads out of an ordinary app's real bundle, built as a push builds it: a scope host
 * that keeps the wire's nonces, so the app can be given signed-only. The control plane looks for the store in
 * the bundle's text, so a build that spelled it another way would hold every app in dual. `demos/auth-server`
 * holds the other side.
 */
it('todo’s own bundle reads as keeping the wire’s nonces', async () => {
  const dir = fileURLToPath(new URL('..', import.meta.url));
  // The app's own build step rewrites files the suites beside this one read: they are built before any of them.
  const { cfg, needs } = resolveWranglerConfig(dir);
  const { out } = await prepareWorkerBundle(dir, { cfg: { ...cfg, build: undefined }, needs }, 'todo');
  try {
    const modules = readdirSync(out)
      .filter((name) => name.endsWith('.js'))
      .map((name) => ({ name, content: new Uint8Array(readFileSync(join(out, name))), contentType: 'application/javascript+module' }));
    expect(wireNonceStoreOf(modules)).toBe(true);
    // Given the drain door, its drains go over it: nothing in the bundle reads as asking with the shared credential.
    expect(wireUpCallsOf(modules, true)).not.toContain('drain-prompt');
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
  // Wrangler bundles the whole worker: seconds here, more on a loaded runner.
}, 90_000);
