/**
 * The published host as the platform uploads it (RFC §6.4, scope-facets.md §9): the bytes of
 * `dist/platform-host.js`, as a push carries them, judged by control-plane-api's `platformHostDecision`
 * and put behind the platform's entry and routes module by `withPlatformEntry`, run in workerd. That the
 * host answers as the rendered entry does over a real app is Todo's supervised suite; this holds the
 * prebuilt module, which no other suite loads. Built output: run the package's build first.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MOVED_APP_HOST_FLOOR,
  PLATFORM_BROKER_FACET_MODULE,
  PLATFORM_HOST_CLASSES,
  PLATFORM_HOST_DATA_MODULE,
  PLATFORM_HOST_DATA_VERSION,
  PLATFORM_HOST_MODULE,
  PLATFORM_ROUTES_FACET_MODULE,
  PLATFORM_SCOPE_FACET_MODULE,
  RUNTIME_BASELINE,
  SCOPE_END_FORM_MARK,
  type PlatformHostBuild,
} from '@substrat-run/contracts';
import { platformHostDecision, TEXT_MODULE, withPlatformEntry } from '@substrat-run/control-plane-api';
import { appDeclarationsOf } from '@substrat-run/kernel';
import { operationSurfaceOf } from '@substrat-run/vertical-host';

const HOST = readFileSync(fileURLToPath(new URL('../dist/platform-host.js', import.meta.url)));
const SECRET = 'router-sekret';
const routed = {
  'x-substrat-router': SECRET,
  'x-substrat-tenant': '01JZ0000000000000000TEN001',
  'x-substrat-scope': '01JZ0000000000000000SCP001',
  'x-substrat-vertical': 'acme/widgets',
  'x-substrat-surface': 'app',
};

/** An app with no modules and no operations, as `platformHostDataOf` states one. */
const DATA = {
  v: PLATFORM_HOST_DATA_VERSION,
  app: 'widgets',
  ownerRole: 'owner',
  declarations: appDeclarationsOf({ modules: [], roles: [] }),
  operations: operationSurfaceOf({}),
  broker: true,
};

/** The app's routes, packed: one route that says what it was handed. */
const ROUTES = `export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/api/r') return new Response(null, { status: 404, headers: { 'x-substrat-routes-unmatched': '1' } });
    return Response.json({
      node: JSON.parse(request.headers.get('x-substrat-routes-node')),
      env: Object.keys(env).sort(),
      network: await fetch('https://example.com/').then(() => 'reached', () => 'closed'),
    });
  },
};`;

const text = (name: string, body: string) => ({ name, content: new TextEncoder().encode(body), contentType: TEXT_MODULE });
const release = {
  entry: PLATFORM_HOST_MODULE,
  modules: [
    { name: PLATFORM_HOST_MODULE, content: new Uint8Array(HOST), contentType: 'application/javascript+module' },
    text(PLATFORM_HOST_DATA_MODULE, JSON.stringify(DATA)),
    text(PLATFORM_SCOPE_FACET_MODULE, 'export {}'),
    text(PLATFORM_ROUTES_FACET_MODULE, ROUTES),
    // Never loaded here: Tock's hosted suite runs the real one.
    text(PLATFORM_BROKER_FACET_MODULE, 'export {}'),
  ],
};

it('exports every class the control plane takes it to have, which is what a script that has run one is judged by', () => {
  const exported = /export\{([^{}]*)\};?\s*$/.exec(HOST.toString('utf8'))![1]!.split(',').map((e) => e.split(' as ').at(-1)!.trim());
  expect(exported.filter((e) => e.endsWith('DO')).sort()).toEqual([...PLATFORM_HOST_CLASSES].sort());
});

it("carries no end-form mark, which an app's own entry is asked for: a build is taken by its digest in the table alone", async () => {
  expect(HOST.toString('utf8')).not.toContain(SCOPE_END_FORM_MARK);
  const digest = createHash('sha256').update(HOST).digest('hex');
  const table: PlatformHostBuild[] = [{ version: MOVED_APP_HOST_FLOOR, digest, state: 'trusted' }];
  expect(await platformHostDecision(release, table)).toMatchObject({ supply: true, digest, state: 'trusted' });
  // And the mark makes no build known: a turned script refuses this one (control-plane-api's host-on-turned suite).
  const marked = new TextEncoder().encode(`${HOST.toString('utf8')}\n/* ${SCOPE_END_FORM_MARK} */`);
  const modules = release.modules.map((m) => (m.name === PLATFORM_HOST_MODULE ? { ...m, content: marked } : m));
  expect(await platformHostDecision({ ...release, modules }, table)).toMatchObject({ state: 'unknown' });
});

it('is refused over an app that does not declare its delivery broker, by its data and by its modules alike', async () => {
  // The file itself always looks as if it had one, so what the platform reads is the app's declaration.
  const { broker: _, ...undeclared } = DATA;
  const without = {
    data: release.modules.map((m) => (m.name === PLATFORM_HOST_DATA_MODULE ? text(m.name, JSON.stringify(undeclared)) : m)),
    facet: release.modules.filter((m) => m.name !== PLATFORM_BROKER_FACET_MODULE),
  };
  for (const modules of Object.values(without)) {
    expect(await platformHostDecision({ ...release, modules })).toEqual({ refuse: expect.stringMatching(/has to declare its delivery broker/) });
  }
});

describe('the published host, as uploaded and run on workerd (RFC §6.4)', () => {
  let mf: Miniflare;
  beforeAll(() => {
    const uploaded = withPlatformEntry({
      ...release,
      bindings: [],
      compatibilityDate: RUNTIME_BASELINE,
      compatibilityFlags: ['nodejs_compat'],
      supplyScopeFacet: true,
      supplyRoutesFacet: true,
    });
    mf = new Miniflare({
      modules: uploaded.modules.map((m) => ({
        type: m.contentType === TEXT_MODULE ? ('Text' as const) : ('ESModule' as const),
        path: m.name,
        contents: new TextDecoder().decode(m.content),
      })),
      modulesRoot: '/',
      compatibilityDate: RUNTIME_BASELINE,
      compatibilityFlags: uploaded.compatibilityFlags,
      bindings: { ROUTER_SECRET: SECRET, SUBSTRAT_VERSION_ID: 'v1', SUBSTRAT_VERTICAL: 'widgets' },
      workerLoaders: Object.fromEntries(uploaded.bindings.filter((b) => b.type === 'worker_loader').map((b) => [b.name, {}])),
      durableObjects: {
        SCOPE: { className: 'ScopeDO', useSQLite: true },
        SCOPE_SUPERVISED: { className: 'SupervisedScopeDO', useSQLite: true },
      },
      outboundService: () => new Response('reached'),
    });
  });
  afterAll(() => mf?.dispose());

  it('is the release the uploader takes, named by the digest of the published bytes', async () => {
    expect(await platformHostDecision(release)).toMatchObject({ supply: true, digest: createHash('sha256').update(HOST).digest('hex') });
  });

  it('loads its data and hands a routed request to the app\'s routes, through the handles it registers, with no network', async () => {
    const res = await mf.dispatchFetch('https://acme.example/api/r', { headers: routed });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({
      node: { tenantId: routed['x-substrat-tenant'], scopeId: routed['x-substrat-scope'] },
      env: ['SUBSTRAT_DOOR', 'SUBSTRAT_LIVE'],
      network: 'closed',
    });
    // A path no route and no declared operation serves is the host's own to refuse.
    expect((await mf.dispatchFetch('https://acme.example/elsewhere', { headers: routed })).status).toBe(404);
  });

  it.each(['SCOPE', 'SCOPE_SUPERVISED'])('serves the scope supervisor through %s', async (binding) => {
    const ns = await mf.getDurableObjectNamespace(binding);
    const scope = ns.get(ns.idFromName('s')) as unknown as { releaseCalls(holdId: string): Promise<unknown> };
    // A door only the supervisor has; the object form and the class the platform keeps in its place do not.
    expect(await scope.releaseCalls('none')).toEqual({ released: false });
  });
});
