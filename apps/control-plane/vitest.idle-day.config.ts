import { generateKeyPairSync } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';
import { bundledEntry } from '../../tools/bundled-entry.mjs';
import { ownSourceMaps } from '../../tools/vitest/own-source-maps.mjs';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url).href);
const migrations = fileURLToPath(new URL('./migrations/', import.meta.url).href);

/**
 * The idle day (`test/idle-day/`, D-79) in a world of its own: empty storage, the control plane's
 * `wrangler.jsonc` with its production vars, and one pushed app's scope and sweeper classes beside it
 * (`test/idle-day/worker.ts`). Separate from the other suites because it counts everything every object
 * does, so nothing another test wrote may be there, and because it must not be retried.
 */
export default defineConfig({
  define: {
    // `facet-cost.test.ts`, opt-in: `SUBSTRAT_PROBE_FACET_COST=object|facet|facet-kept|move`. Never part of the gate.
    __PROBE_FACET_COST__: JSON.stringify(process.env.SUBSTRAT_PROBE_FACET_COST ?? ''),
    // The whole `AUTH_DB` schema, so a new migration needs no line here.
    __AUTH_DDL__: JSON.stringify(
      readdirSync(migrations)
        .filter((file) => file.endsWith('.sql'))
        .sort()
        .map((file) => readFileSync(migrations + file, 'utf8'))
        .join('\n'),
    ),
  },
  plugins: [
    ownSourceMaps(),
    cloudflareTest({
      main: './test/idle-day/worker.ts',
      miniflare: {
        bindings: {
          SERVICE_TOKEN: 'idle-service-token',
          SESSION_SECRET: 'idle-session-secret-32-bytes-min-xx',
          SECRET_BOX_KEY: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=',
          CONNECT_STATE_KEY: 'idle-connect-state-key-of-its-own-32',
          PLATFORM_SECRET: 'idle-platform-secret',
          // As a deployed control plane must hold one (K-66): it signs every call, and refuses one it cannot sign.
          WIRE_PLATFORM_KEY: generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
          APP_VERSION_ID: '01JTESTVRSN0000000000000AA',
          // The app's scope class as a facet's code, in text, as an upload of a supervised entry carries it.
          SCOPE_FACET: new TextDecoder().decode(await bundledEntry(here('./test/idle-day/facet.ts'), { nodeCompat: true })),
        },
        // The workers `wrangler.jsonc` names and no test has. The suite counts a call into any of them.
        serviceBindings: {
          SOURCE_BUILDER: () => new Response('not here', { status: 503 }),
          SOCIAL_RELAY: () => new Response('not here', { status: 501 }),
          CONNECTOR_CALLS: () => new Response('not here', { status: 501 }),
          PEER_CALLS: () => new Response('not here', { status: 501 }),
        },
        workerLoaders: { SCOPE_LOADER: {} },
        durableObjects: {
          APP_SCOPE: { className: 'IdleScopeDO', useSQLite: true },
          APP_SCOPE_SUPERVISED: { className: 'IdleSupervisedScopeDO', useSQLite: true },
          APP_SWEEPER: { className: 'IdleSweeperDO', useSQLite: true },
        },
      },
      wrangler: { configPath: './wrangler.jsonc' },
    }),
  ],
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['test/idle-day/**/*.test.ts'],
    // No retry: a count that differs between two runs is a failure of the suite, not a transient.
    retry: 0,
    // The request to lower a budget is printed by a test that passes.
    silent: false,
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
});
