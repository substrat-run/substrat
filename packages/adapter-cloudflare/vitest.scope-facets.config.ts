/**
 * Track B (#3466): the scope supervisor and its facet, in workerd — `scope-facets/`, and nothing else.
 *
 * The fixture script (`scope-facets/fixture/worker.ts`) is platform code only: its scope class is
 * `defineScopeSupervisorDO`. The app's code (`scope-facets/fixture/facet.ts`, the scope class in
 * facet mode over a fixture module) is bundled here, once, into one text var the supervisor loads
 * inert through the Worker Loader — the shape a supervised upload would carry it in.
 *
 * Its own config, because the adapter's main suite runs `test/worker.ts`, a different worker.
 * Built output (kernel and contracts `dist`), like every caller of those packages from a config:
 * run their build first.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import { bundledEntry } from '../../tools/bundled-entry.mjs';
import { defineConfig } from 'vitest/config';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';
import { EGRESS_APP, EGRESS_DECLARED_HOST, EGRESS_VERSION } from './scope-facets/fixture/egress.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'scope-facets', 'fixture');

const config = join(here, 'node_modules/.cache/scope-facets/wrangler.json');
// #3466: the router's key pair for this run, so no key is written into the repository.
const routerPair = await generateScopeStoreKeyPair();
// #3466, Track B row 25: the control plane's key pair for this run, which the signed suite signs with.
const platformPair = await generateScopeStoreKeyPair();
mkdirSync(dirname(config), { recursive: true });
writeFileSync(
  config,
  JSON.stringify({
    name: 'scope-facets-fixture',
    main: join(fixture, 'worker.ts'),
    // Facets and the Worker Loader, at the date the Track B spikes ran on.
    compatibility_date: '2026-07-01',
    compatibility_flags: ['nodejs_compat'],
    durable_objects: {
      bindings: [
        { name: 'SCOPE', class_name: 'ScopeDO' },
        { name: 'SCRATCH', class_name: 'ScratchDO' },
        // #3466: a supervised scope with a broker, a sweeper and a control plane to reach.
        { name: 'PLATFORM_SCOPE', class_name: 'PlatformScopeDO' },
        { name: 'UNCONFIRMED_SCOPE', class_name: 'UnconfirmedScopeDO' },
        { name: 'STANDALONE_SCOPE', class_name: 'StandaloneScopeDO' },
        { name: 'CREDENTIAL_ONLY_SCOPE', class_name: 'CredentialOnlyScopeDO' },
        { name: 'LOCAL_SERVE_SCOPE', class_name: 'LocalServeScopeDO' },
        { name: 'FACET_BROKER', class_name: 'FacetBrokerDO' },
        { name: 'FACET_SWEEPER', class_name: 'FacetSweeperDO' },
        // #3466: a supervised scope that takes signed relays, and the broker they reach.
        { name: 'SIGNED_RELAY_SCOPE', class_name: 'SignedRelayScopeDO' },
        { name: 'SIGNED_RELAY_BROKER', class_name: 'SignedRelayBrokerDO' },
        // A supervised scope whose checks read the directory through its supervisor.
        { name: 'DIRECTORY_SCOPE', class_name: 'DirectoryScopeDO' },
        { name: 'FACET_DIRECTORY', class_name: 'FacetDirectoryDO' },
        // A supervised scope whose supervisor writes the facet's scope-work counts.
        { name: 'SCOPE_WORK_SCOPE', class_name: 'ScopeWorkScopeDO' },
        // K-63: a supervised scope whose supervisor reads the profile copy for its facet.
        { name: 'PEOPLE_SCOPE', class_name: 'PeopleScopeDO' },
        // A supervised scope whose facet's network is the egress gate.
        { name: 'EGRESS_SCOPE', class_name: 'EgressScopeDO' },
        // Track B (`scope-facet-move.ts`): the object form a scope moves out of, switch on and off.
        { name: 'OBJECT_SCOPE', class_name: 'ObjectScopeDO' },
        { name: 'OBJECT_SCOPE_OFF', class_name: 'ObjectScopeOffDO' },
        // The object form whose wake copies one small page and pauses: a scope too large for one wake.
        { name: 'OBJECT_SCOPE_PAGED', class_name: 'ObjectScopePagedDO' },
        // The platform's broker in an app that runs both classes: `OBJECT_SCOPE` with `SCOPE` beside it.
        { name: 'TWO_CLASS_BROKER', class_name: 'TwoClassBrokerDO' },
        { name: 'TYPED_SCOPE', class_name: 'TypedScopeDO' },
        { name: 'TYPED_OBJECT_SCOPE', class_name: 'TypedObjectScopeDO' },
        // #4361 row 9: a supervised scope with signals for reads on.
        { name: 'SIGNALS_SCOPE', class_name: 'SignalsScopeDO' },
        // `supervisor.test.ts`'s scopes: their alarm fires only when a test runs it.
        { name: 'HELD_SCOPE', class_name: 'HeldScopeDO' },
        // A move and a rollback with the signed relay on.
        // A supervisor over scope code that predates the held transfer routes.
        { name: 'OLDER_FACET_SCOPE', class_name: 'OlderFacetScopeDO' },
        { name: 'SIGNED_MOVE_SCOPE', class_name: 'SignedMoveScopeDO' },
        { name: 'SIGNED_MOVE_OBJECT_SCOPE', class_name: 'SignedMoveObjectScopeDO' },
        // `install-move.test.ts`: the same app on a second script, which an install is moved to.
        { name: 'SIGNED_NEXT_SCOPE', class_name: 'SignedNextScopeDO' },
        { name: 'AUTH', class_name: 'IdentityDO' },
        // `move-wake-reset.test.ts`: the object form whose wake's transition claim is leased for a moment.
        { name: 'OBJECT_SCOPE_SHORT_LEASE', class_name: 'ObjectScopeShortLeaseDO' },
        // `move-try-bound.test.ts`: the object form whose wake judges a move against a 4 KB object limit.
        { name: 'OBJECT_SCOPE_SMALL_LIMIT', class_name: 'ObjectScopeSmallLimitDO' },
        // `rollback-route-on-call.test.ts`: the object form whose call waits a moment for a rollback's route back.
        { name: 'OBJECT_SCOPE_QUICK_ROUTE_BACK', class_name: 'ObjectScopeQuickRouteBackDO' },
        // `move-pins-tenant.test.ts`: a move pins the supervisor's tenant, so an idle moved scope runs its due work.
        { name: 'PIN_SCOPE', class_name: 'PinScopeDO' },
        { name: 'PIN_OBJECT_SCOPE', class_name: 'PinObjectScopeDO' },
        { name: 'PIN_SWEEPER', class_name: 'PinSweeperDO' },
        // K-69 `first-due.test.ts`: a facet's first attempts on its supervisor's alarm, the object form it moves
        // out of and back into, and the sweeper both ask, whose passes run the net.
        { name: 'FIRST_DUE_FACET_SCOPE', class_name: 'FirstDueFacetScopeDO' },
        { name: 'FIRST_DUE_OBJECT_SCOPE', class_name: 'FirstDueObjectScopeDO' },
        // `unarmed-calls.test.ts`: the first-due app, whose alarm fires only when the test runs it.
        { name: 'UNARMED_SCOPE', class_name: 'UnarmedScopeDO' },
        { name: 'FIRST_DUE_FACET_SWEEPER', class_name: 'FirstDueFacetSweeperDO' },
        // `alarm-writes.test.ts`: a supervised scope whose alarm runs are noted, under a short pre-arm.
        { name: 'ALARM_LOG_SCOPE', class_name: 'AlarmLogScopeDO' },
        // `move-rounds.test.ts`: the object form whose wake holds the scope's calls for 50 ms at most.
        { name: 'OBJECT_SCOPE_SHORT_HOLD', class_name: 'ObjectScopeShortHoldDO' },
        // `kept-copy.test.ts`: the object form whose wake wipes a copy left unserved after 200 ms.
        { name: 'OBJECT_SCOPE_KEPT_COPY', class_name: 'ObjectScopeKeptCopyDO' },
        // `read-signals-moved.test.ts`: the object form with signals for reads on, moving into `SIGNALS_SCOPE`.
        { name: 'OBJECT_SIGNALS_SCOPE', class_name: 'ObjectSignalsScopeDO' },
        // #3535 `plugin-scope.test.ts`: the scopes of a plugin inside the fixture app.
        { name: 'PLUGIN_SCOPE', class_name: 'PluginScopeDO' },
        { name: 'SIGNED_PLUGIN_SCOPE', class_name: 'SignedPluginScopeDO' },
        { name: 'TIGHT_PLUGIN_SCOPE', class_name: 'TightPluginScopeDO' },
      ],
    },
    migrations: [
      { tag: 'v1', new_sqlite_classes: ['ScopeDO', 'ScratchDO'] },
      { tag: 'v2', new_sqlite_classes: ['PlatformScopeDO', 'FacetBrokerDO', 'FacetSweeperDO'] },
      { tag: 'v3', new_sqlite_classes: ['SignedRelayScopeDO', 'SignedRelayBrokerDO'] },
      { tag: 'v4', new_sqlite_classes: ['UnconfirmedScopeDO'] },
      { tag: 'v5', new_sqlite_classes: ['StandaloneScopeDO'] },
      { tag: 'v6', new_sqlite_classes: ['CredentialOnlyScopeDO', 'LocalServeScopeDO'] },
      { tag: 'v7', new_sqlite_classes: ['DirectoryScopeDO', 'FacetDirectoryDO'] },
      { tag: 'v8', new_sqlite_classes: ['ScopeWorkScopeDO'] },
      { tag: 'v9', new_sqlite_classes: ['EgressScopeDO'] },
      { tag: 'v10', new_sqlite_classes: ['ObjectScopeDO', 'ObjectScopeOffDO', 'TypedScopeDO', 'TypedObjectScopeDO'] },
      { tag: 'v11', new_sqlite_classes: ['TwoClassBrokerDO'] },
      { tag: 'v12', new_sqlite_classes: ['SignalsScopeDO'] },
      { tag: 'v13', new_sqlite_classes: ['ObjectScopePagedDO'] },
      { tag: 'v14', new_sqlite_classes: ['HeldScopeDO'] },
      { tag: 'v15', new_sqlite_classes: ['SignedMoveScopeDO', 'SignedMoveObjectScopeDO'] },
      { tag: 'v16', new_sqlite_classes: ['OlderFacetScopeDO'] },
      { tag: 'v17', new_sqlite_classes: ['ObjectScopeShortLeaseDO'] },
      { tag: 'v18', new_sqlite_classes: ['ObjectScopeSmallLimitDO'] },
      { tag: 'v19', new_sqlite_classes: ['ObjectScopeQuickRouteBackDO'] },
      { tag: 'v20', new_sqlite_classes: ['PinScopeDO', 'PinObjectScopeDO', 'PinSweeperDO'] },
      { tag: 'v21', new_sqlite_classes: ['AlarmLogScopeDO'] },
      { tag: 'v22', new_sqlite_classes: ['FirstDueFacetScopeDO', 'FirstDueObjectScopeDO', 'FirstDueFacetSweeperDO'] },
      { tag: 'v23', new_sqlite_classes: ['ObjectScopeShortHoldDO'] },
      { tag: 'v24', new_sqlite_classes: ['ObjectScopeKeptCopyDO'] },
      { tag: 'v25', new_sqlite_classes: ['ObjectSignalsScopeDO'] },
      { tag: 'v26', new_sqlite_classes: ['SignedNextScopeDO', 'IdentityDO'] },
      { tag: 'v27', new_sqlite_classes: ['UnarmedScopeDO'] },
      { tag: 'v28', new_sqlite_classes: ['PluginScopeDO', 'SignedPluginScopeDO', 'TightPluginScopeDO'] },
      { tag: 'v29', new_sqlite_classes: ['PeopleScopeDO'] },
    ],
    worker_loaders: [{ binding: 'SCOPE_LOADER' }],
    // #3476: the egress gate, bound as an upload binds the platform's, with the release's static
    // props. Every supervisor sees it; only `EgressScopeDO` switches its facet's network onto it.
    services: [
      {
        binding: 'SUBSTRAT_EGRESS_GATE',
        service: 'scope-facets-fixture',
        entrypoint: 'FixtureGate',
        props: { app: EGRESS_APP, version: EGRESS_VERSION, hosts: [EGRESS_DECLARED_HOST] },
      },
    ],
    vars: {
      FACET_BUNDLE: new TextDecoder().decode(await bundledEntry(join(fixture, 'facet.ts'), { nodeCompat: true })),
      PLATFORM_FACET_BUNDLE: new TextDecoder().decode(await bundledEntry(join(fixture, 'platform-facet.ts'), { nodeCompat: true })),
      OLDER_FACET_BUNDLE: new TextDecoder().decode(await bundledEntry(join(fixture, 'older-facet.ts'), { nodeCompat: true })),
      PIN_FACET_BUNDLE: new TextDecoder().decode(await bundledEntry(join(fixture, 'pin-facet.ts'), { nodeCompat: true })),
      FIRST_DUE_FACET_BUNDLE: new TextDecoder().decode(await bundledEntry(join(fixture, 'first-due-facet.ts'), { nodeCompat: true })),
      TYPED_FACET_BUNDLE: new TextDecoder().decode(await bundledEntry(join(fixture, 'typed-facet.ts'), { nodeCompat: true })),
      // 25d A: an app's routes facet, loaded as text by the fixture's main module.
      ROUTES_FACET_BUNDLE: new TextDecoder().decode(await bundledEntry(join(fixture, 'routes-facet.ts'), { nodeCompat: true })),
      SUBSTRAT_VERSION_ID: '01JTESTFACETRE1EASE0000000A',
      SUBSTRAT_VERTICAL: 'facets-fixture',
      SIGNED_RELAY_ROUTER_PUBLIC: routerPair.publicKey,
      SIGNED_RELAY_ROUTER_PRIVATE: routerPair.privateKey,
      SIGNED_PLATFORM_PUBLIC: platformPair.publicKey,
      SIGNED_PLATFORM_PRIVATE: platformPair.privateKey,
    },
  }),
);

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: config } })],
  define: {
    // `SUBSTRAT_PROBE_HIBERNATION=1` runs the eviction probe: 15 s idle, so never part of the gate.
    __PROBE_HIBERNATION__: JSON.stringify(process.env.SUBSTRAT_PROBE_HIBERNATION === '1'),
  },
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['scope-facets/**/*.test.ts'],
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
});
