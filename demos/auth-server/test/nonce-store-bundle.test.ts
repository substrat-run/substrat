import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareWorkerBundle, resolveWranglerConfig } from '@substrat-run/cli/dist/push.js';
import { wireNonceStoreOf, wireUpCallsOf } from '@substrat-run/control-plane-api';
import { expect, it } from 'vitest';

/**
 * What the control plane reads out of this app's real bundle, built as a push builds it. The auth server
 * has no scope host, so nothing in it keeps the nonces a signed-only script needs, and the platform has to
 * see that: a script read as keeping them would be given signed-only and refuse every call that changes
 * state. It still carries the NAMES of the store, from contracts and the kernel, which is what a hand-written
 * fixture would leave out. `demos/todo` holds the other side.
 */
it('the auth server’s own bundle reads as keeping no nonces, and as prompting no drain', async () => {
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
    const text = modules.map((m) => new TextDecoder().decode(m.content)).join('\n');
    expect(text).toContain('_substrat_wire_nonces');
    expect(wireNonceStoreOf(modules)).toBe(false);
    // The root of contracts is in this bundle, the table of up-call paths is not: it reads as making the
    // calls its own code can make, its relay sign-in's healing among them, and no drain prompt.
    expect(wireUpCallsOf(modules)).not.toContain('drain-prompt');
    expect(wireUpCallsOf(modules)).toContain('social-relay-self');
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
  // Wrangler bundles the whole worker: seconds here, more on a loaded runner.
}, 90_000);
