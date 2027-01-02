import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  PLATFORM_BROKER_FACET_KEY,
  PLATFORM_BROKER_FACET_MODULE,
  PLATFORM_DELIVERY_BROKER_KEY,
  PLATFORM_FEATURE_PLATFORM_HOST,
  PLATFORM_FEATURE_ROUTES_FACET,
  PLATFORM_FEATURES_HEADER,
  PLATFORM_HOST_DATA_MODULE,
  PLATFORM_HOST_DATA_VERSION,
  PLATFORM_HOST_MODULE,
  PLATFORM_ROUTES_DOOR_KEY,
  PLATFORM_ROUTES_FACET_MODULE,
  PLATFORM_SCOPE_FACET_KEY,
  PLATFORM_SCOPE_FACET_MODULE,
  platformActorId,
} from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalBundle } from '../src/index.js';

/**
 * #3466 (Track B): a release carrying a supervised scope's facet is taken only by a plane whose
 * switch says it ships one, and then only when the bundle's adapter reads what the platform entry
 * hands over. Through the real push route over the pure host; the upload is a spy.
 */
const CURRENT = `globalThis[Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")]; export default { fetch() { return new Response("ok") } }`;
const OLDER = 'export default { fetch() { return new Response("ok") } }';

describe('a push carrying a supervised scope\'s facet (#3466)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let off: ReturnType<typeof createControlPlaneApi>;
  let on: ReturnType<typeof createControlPlaneApi>;
  let routesOn: ReturnType<typeof createControlPlaneApi>;
  let hostOn: ReturnType<typeof createControlPlaneApi>;
  let hostWithoutBroker: ReturnType<typeof createControlPlaneApi>;
  const auth = { [DEV_ACTOR_HEADER]: platformActorId.parse(ulid()) };
  const deployVertical = vi.fn(async (_ref: string, _bundle: VerticalBundle) => {});

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-scope-facet-'));
    host = new SqliteScopeHost({ dir });
    const common = { host, authenticate: UNSAFE_devPlatformActorAuth(), deployVertical };
    off = createControlPlaneApi(common);
    on = createControlPlaneApi({ ...common, scopeFacetApps: 'all', brokerFacetApps: 'all' });
    routesOn = createControlPlaneApi({ ...common, scopeFacetApps: 'all', brokerFacetApps: 'all', routesFacets: true });
    hostOn = createControlPlaneApi({ ...common, scopeFacetApps: 'all', brokerFacetApps: 'all', routesFacets: true, platformHost: true });
    hostWithoutBroker = createControlPlaneApi({ ...common, scopeFacetApps: 'all', routesFacets: true, platformHost: true });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const push = (app: typeof on, worker: string, facet = true, brokerFacet = false, routesFacet = false) => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify({
      version: '0.1.0',
      entry: 'worker.js',
      compatibilityDate: '2025-01-01',
      doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: 'm', permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [] },
    }));
    fd.set('worker.js', new Blob([worker], { type: 'application/javascript+module' }), 'worker.js');
    if (facet) fd.set(PLATFORM_SCOPE_FACET_MODULE, new Blob(['export class ScopeFacet {}'], { type: 'text/plain' }), PLATFORM_SCOPE_FACET_MODULE);
    if (brokerFacet) fd.set(PLATFORM_BROKER_FACET_MODULE, new Blob(['export class BrokerFacet {}'], { type: 'text/plain' }), PLATFORM_BROKER_FACET_MODULE);
    if (routesFacet) fd.set(PLATFORM_ROUTES_FACET_MODULE, new Blob(['export default {}'], { type: 'text/plain' }), PLATFORM_ROUTES_FACET_MODULE);
    return app.request(`/verticals/desk-${ulid().toLowerCase()}/deploy`, { method: 'POST', headers: auth, body: fd });
  };

  it('is refused by a plane whose switch is off, and by one whose bundle cannot read the facet', async () => {
    const refused = await push(off, CURRENT);
    expect(refused.status).toBe(422);
    expect(await refused.text()).toMatch(/does not ship a supervised scope's facet for 'desk-[a-z0-9]+': remove substrat\.entry\.scopes/);
    const older = await push(on, OLDER);
    expect(older.status).toBe(422);
    expect(await older.text()).toMatch(/adapter-cloudflare predates/);
    expect(deployVertical).not.toHaveBeenCalled();
  });

  it('is uploaded with the facet supplied where the switch is on, and a release without one is untouched', async () => {
    const taken = await push(on, CURRENT);
    expect(taken.status, await taken.clone().text()).toBe(201);
    const [, uploaded] = deployVertical.mock.calls.at(-1)!;
    expect(uploaded.supplyScopeFacet).toBe(true);
    expect(uploaded.modules.find((m) => m.name === PLATFORM_SCOPE_FACET_MODULE)?.contentType).toBe('text/plain');

    const plain = await push(off, OLDER, false);
    expect(plain.status, await plain.clone().text()).toBe(201);
    expect(deployVertical.mock.calls.at(-1)![1].supplyScopeFacet).toBeUndefined();
  });

  // #3466 (scope-facets.md §8): a supervised broker. The worker registers the broker's supervisor for the
  // platform's class (the delivery-broker key) and its adapter reads both facets' keys.
  const SUPERVISED_BROKER =
    `globalThis[Symbol.for("${PLATFORM_DELIVERY_BROKER_KEY}")]; globalThis[Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")]; ` +
    `globalThis[Symbol.for("${PLATFORM_BROKER_FACET_KEY}")]; export default { fetch() { return new Response("ok") } }`;

  it('a supervised broker\'s facet is refused where the switch is off and without supervised scopes, and uploaded beside the platform broker where both hold', async () => {
    const off_ = await push(off, SUPERVISED_BROKER, false, true);
    expect(off_.status).toBe(422);
    expect(await off_.text()).toMatch(/does not ship a supervised broker's facet for 'desk-[a-z0-9]+': remove substrat\.entry\.broker/);
    const alone = await push(on, SUPERVISED_BROKER, false, true);
    expect(alone.status).toBe(422);
    expect(await alone.text()).toMatch(/scopes are not served through the supervisor/);
    const calls = deployVertical.mock.calls.length;
    const taken = await push(on, SUPERVISED_BROKER, true, true);
    expect(taken.status, await taken.clone().text()).toBe(201);
    expect(deployVertical.mock.calls.length).toBe(calls + 1);
    const [, uploaded] = deployVertical.mock.calls.at(-1)!;
    expect(uploaded).toMatchObject({ supplyBroker: true, supplyScopeFacet: true, supplyBrokerFacet: true });
    expect(uploaded.modules.find((m) => m.name === PLATFORM_BROKER_FACET_MODULE)?.contentType).toBe('text/plain');
  });

  // 25d A (scope-facets.md §9): a routes facet. The worker's adapter reads the scope facet's key and
  // registers the routes door the platform's routes module forwards to.
  const ROUTED = `globalThis[Symbol.for("${PLATFORM_SCOPE_FACET_KEY}")]; globalThis[Symbol.for("${PLATFORM_ROUTES_DOOR_KEY}")]; export default { fetch() { return new Response("ok") } }`;

  it('a routes facet is refused by a plane without its own switch and without supervised scopes, and uploaded where both hold', async () => {
    const calls = deployVertical.mock.calls.length;
    const scopesOnly = await push(on, ROUTED, true, false, true);
    expect(scopesOnly.status).toBe(422);
    expect(await scopesOnly.text()).toMatch(/does not serve one yet/);
    expect((await on.request('/verticals', { headers: auth })).headers.get(PLATFORM_FEATURES_HEADER)?.split(',')).not.toContain(PLATFORM_FEATURE_ROUTES_FACET);
    const unsupervised = await push(routesOn, ROUTED, false, false, true);
    expect(unsupervised.status).toBe(422);
    expect(await unsupervised.text()).toMatch(/scopes are not served through the supervisor/);
    const older = await push(routesOn, CURRENT, true, false, true);
    expect(older.status).toBe(422);
    expect(await older.text()).toMatch(/predates registering the routes door/);
    expect(deployVertical.mock.calls.length).toBe(calls);

    const taken = await push(routesOn, ROUTED, true, false, true);
    expect(taken.status, await taken.clone().text()).toBe(201);
    expect(taken.headers.get(PLATFORM_FEATURES_HEADER)?.split(',')).toContain(PLATFORM_FEATURE_ROUTES_FACET);
    const [, uploaded] = deployVertical.mock.calls.at(-1)!;
    expect(uploaded).toMatchObject({ supplyScopeFacet: true, supplyRoutesFacet: true });
    expect(uploaded.modules.find((m) => m.name === PLATFORM_ROUTES_FACET_MODULE)?.contentType).toBe('text/plain');
  });

  // RFC §6.4 (scope-facets.md §9): the platform's own host as the release's entry, the app's data beside it.
  // The platform's own host carries the broker's two keys whatever an app declares.
  const ROUTED_WITH_BROKER = `globalThis[Symbol.for("${PLATFORM_DELIVERY_BROKER_KEY}")]; globalThis[Symbol.for("${PLATFORM_BROKER_FACET_KEY}")]; ${ROUTED}`;
  const pushHost = (app: typeof on, { extra, data = { broker: true }, brokerFacet = true }: { extra?: string; data?: object; brokerFacet?: boolean } = {}) => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify({
      version: '0.1.0',
      entry: PLATFORM_HOST_MODULE,
      compatibilityDate: '2025-01-01',
      doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: 'm', permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [] },
    }));
    fd.set(PLATFORM_HOST_MODULE, new Blob([ROUTED_WITH_BROKER], { type: 'application/javascript+module' }), PLATFORM_HOST_MODULE);
    fd.set(PLATFORM_HOST_DATA_MODULE, new Blob([JSON.stringify({ v: PLATFORM_HOST_DATA_VERSION, ...data })], { type: 'text/plain' }), PLATFORM_HOST_DATA_MODULE);
    fd.set(PLATFORM_SCOPE_FACET_MODULE, new Blob(['export class ScopeFacet {}'], { type: 'text/plain' }), PLATFORM_SCOPE_FACET_MODULE);
    fd.set(PLATFORM_ROUTES_FACET_MODULE, new Blob(['export default {}'], { type: 'text/plain' }), PLATFORM_ROUTES_FACET_MODULE);
    if (brokerFacet) fd.set(PLATFORM_BROKER_FACET_MODULE, new Blob(['export class BrokerFacet {}'], { type: 'text/plain' }), PLATFORM_BROKER_FACET_MODULE);
    if (extra) fd.set(extra, new Blob(['export const app = 1'], { type: 'application/javascript+module' }), extra);
    return app.request(`/verticals/desk-${ulid().toLowerCase()}/deploy`, { method: 'POST', headers: auth, body: fd });
  };

  it('a release on the platform\'s host is refused by a plane without its own switch and with script of the app\'s own, and uploaded where the switch is on', async () => {
    const calls = deployVertical.mock.calls.length;
    const off_ = await pushHost(routesOn);
    expect(off_.status).toBe(422);
    expect(await off_.text()).toMatch(/does not upload one yet: remove substrat\.entry\.platformHost/);
    expect(off_.headers.get(PLATFORM_FEATURES_HEADER)?.split(',')).not.toContain(PLATFORM_FEATURE_PLATFORM_HOST);
    const added = await pushHost(hostOn, { extra: 'app.js' });
    expect(added.status).toBe(422);
    expect(await added.text()).toMatch(/script of its own beside the host \(app\.js\)/);
    // Its data and its modules have to say the same: a broker, and the facet it runs in.
    for (const undeclared of [{ data: {} }, { brokerFacet: false }, { data: {}, brokerFacet: false }]) {
      const refused = await pushHost(hostOn, undeclared);
      expect(refused.status).toBe(422);
      expect(await refused.text()).toMatch(/has to declare its delivery broker.*substrat\.entry\.broker to \\"supervised\\".*ask its operator to open it \(BROKER_FACETS, the whole id team\/slug\), or remove substrat\.entry\.platformHost/);
    }
    // Nor does a plane that leaves the app out of its list say to take the broker out again: that is the refusal above.
    const unnamed = await pushHost(hostWithoutBroker);
    expect(unnamed.status).toBe(422);
    const why = await unnamed.text();
    expect(why).toMatch(/for 'desk-[a-z0-9]+': ask the platform's operator to open it for 'desk-[a-z0-9]+' \(BROKER_FACETS\), or remove substrat\.entry\.platformHost/);
    expect(why).not.toContain('remove substrat.entry.broker');
    expect(deployVertical.mock.calls.length).toBe(calls);

    const taken = await pushHost(hostOn);
    expect(taken.status, await taken.clone().text()).toBe(201);
    expect(taken.headers.get(PLATFORM_FEATURES_HEADER)?.split(',')).toContain(PLATFORM_FEATURE_PLATFORM_HOST);
    const [, uploaded] = deployVertical.mock.calls.at(-1)!;
    expect(uploaded).toMatchObject({ supplyScopeFacet: true, supplyRoutesFacet: true });
    expect(uploaded.modules.find((m) => m.name === PLATFORM_HOST_DATA_MODULE)?.contentType).toBe('text/plain');
  });
});
