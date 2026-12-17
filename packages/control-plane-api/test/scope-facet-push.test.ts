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
  PLATFORM_FEATURE_ROUTES_FACET,
  PLATFORM_FEATURES_HEADER,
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
  const auth = { [DEV_ACTOR_HEADER]: platformActorId.parse(ulid()) };
  const deployVertical = vi.fn(async (_ref: string, _bundle: VerticalBundle) => {});

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-scope-facet-'));
    host = new SqliteScopeHost({ dir });
    const common = { host, authenticate: UNSAFE_devPlatformActorAuth(), deployVertical };
    off = createControlPlaneApi(common);
    on = createControlPlaneApi({ ...common, scopeFacets: true });
    routesOn = createControlPlaneApi({ ...common, scopeFacets: true, routesFacets: true });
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
    expect(await refused.text()).toMatch(/does not ship a supervised scope's facet: remove substrat\.entry\.scopes/);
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
    expect(await off_.text()).toMatch(/does not ship a supervised broker's facet: remove substrat\.entry\.broker/);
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
});
