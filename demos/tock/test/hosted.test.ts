/**
 * Tock on the platform's own host, as the uploader ships it (RFC §6.4, scope-facets.md §9).
 *
 * Tock declares `scopes: "supervised"`, `broker: "supervised"`, `routesFacet` and `platformHost`, so a push of it runs none of its
 * code in the script. This suite does not build a copy another way. It takes the release the CLI's
 * `buildRelease` makes, the one `substrat push` and the platform build upload, reads it back as the push
 * route does, and asks control-plane-api's decisions what the push route asks: the sweeper, the scope
 * facet, the broker and its facet, the routes facet and the host. Then `withPlatformEntry` wraps it as the uploader does, and it runs
 * in workerd through Miniflare, with the bindings an upload gives a script and the switches the uploader
 * would act on.
 *
 * Sign-in is the real round trip, against the real dev issuer (`createDevIssuer`), which is where the
 * script's own requests go: the routes facet has no network, so nothing it does can reach the issuer.
 *
 * The host is this checkout's build of `@substrat-run/platform-host`, so its digest is in no row of
 * `PLATFORM_HOST_BUILDS` between releases (the Version PR records it, so the state is whatever the list says). That changes nothing here: the mark it would get is the egress gate's to read,
 * and the only call out this suite lets through is the platform relay's, from the door handle.
 *
 * Built output (the CLI, control-plane-api, platform-host and every package Tock imports): build first.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Miniflare } from 'miniflare';
import { principalId, scopeId, tenantId, platformHostBuildState, PLATFORM_BROKER_BINDING, PLATFORM_HOST_MODULE, PLATFORM_ROUTES_FACET_MODULE } from '@substrat-run/contracts';
import { brokerName, ulid } from '@substrat-run/kernel';
import { createDevIssuer } from '@substrat-run/dev-issuer';
import { buildRelease, readVerticalMeta } from '@substrat-run/cli/dist/push.js';
import {
  platformBrokerDecision,
  platformBrokerFacetDecision,
  platformHostDecision,
  platformRoutesFacetDecision,
  platformScopeFacetDecision,
  platformSweeperDecision,
  TEXT_MODULE,
  withPlatformEntry,
  // By path, as tools/workerd-as-uploaded.mjs reads them: the package's index exports only some of the
  // push route's decisions. The devDependency is the edge that reruns this suite when they change.
} from '../../../packages/control-plane-api/dist/platform-entry.js';
import { PERSONAS } from '../src/personas.js';

const DIR = new URL('..', import.meta.url).pathname;
const ROUTER_SECRET = 'test-router-secret';
const PLATFORM_SECRET = 'test-platform-secret';
const ISSUER = 'https://issuer.test';
const PLATFORM = 'https://platform.test';
const APP = 'https://tock.test';
/**
 * The installs whose files this suite keeps. The platform binds an attachment bucket per installed tenant,
 * `ATTACHMENTS__<tenant>`, from the blob store the push declares (`withAttachmentBlobStore`), so a tenant
 * that uploads is named before the script starts, as an install is before the script is bound to it.
 */
const FILED = [tenantId.parse(ulid()), tenantId.parse(ulid())] as const;

interface Module {
  name: string;
  content: Uint8Array;
  contentType: string;
}
interface Manifest {
  entry: string;
  compatibilityDate: string;
  compatibilityFlags?: string[];
  doClasses: string[];
  bindings: { type: string; name: string; class_name?: string }[];
  schedules?: unknown;
  blobStores?: { binding: string }[];
  sweeperClasses?: string[];
}

/** The release `substrat push` uploads, read back as the push route reads its form. */
async function pushedRelease(): Promise<{ manifest: Manifest; modules: Module[]; startupHeapMB?: number }> {
  const { form, startupHeapMB } = await buildRelease({
    ...readVerticalMeta(DIR),
    dir: DIR,
    slug: 'tock',
    version: '0.0.0-hosted',
    controlPlaneUrl: 'https://build.invalid',
    authHeader: {},
    tenant: undefined,
    // Tock's screens are not part of what this suite holds, and its package serves none.
    allowUnservedUi: true,
    // As the platform's build asks: the host's module scope, which builds Tock from its data.
    measureStartup: true,
  });
  const manifest = JSON.parse(String(form.get('manifest'))) as Manifest;
  const modules: Module[] = [];
  for (const [name, part] of form.entries()) {
    if (typeof part === 'string' || name.startsWith('asset:')) continue;
    modules.push({ name, content: new Uint8Array(await part.arrayBuffer()), contentType: part.type });
  }
  return { manifest, modules, startupHeapMB };
}

/** The push route's decisions over that release, each of which must supply what Tock declares. */
async function decided(manifest: Manifest, modules: Module[]) {
  const bundle = { entry: manifest.entry, modules };
  const sweeper = platformSweeperDecision(manifest as never, bundle as never);
  const broker = platformBrokerDecision(manifest as never, bundle as never);
  const facet = platformScopeFacetDecision(manifest as never, bundle as never);
  const brokerFacet = platformBrokerFacetDecision(bundle as never, broker, facet as never);
  const routes = platformRoutesFacetDecision({ modules, compatibilityFlags: manifest.compatibilityFlags ?? [] } as never, facet as never);
  const host = await platformHostDecision(bundle as never);
  for (const [what, d] of Object.entries({ sweeper, facet, brokerFacet, routes, host })) {
    if ('refuse' in d) throw new Error(`the push route would refuse Tock's release (${what}): ${d.refuse}`);
  }
  return { sweeper, broker, facet, brokerFacet, routes, host } as {
    sweeper: { supply: boolean };
    broker: { supply: boolean };
    facet: { supply: boolean };
    brokerFacet: { supply: boolean };
    routes: { supply: boolean };
    host: { supply: boolean; digest?: string; state?: string };
  };
}

/** Workerd running the release as uploaded, its outbound requests answered by `outbound`. */
async function uploaded(
  manifest: Manifest,
  modules: Module[],
  outbound: (request: Request) => Response | Promise<Response>,
): Promise<Miniflare> {
  const d = await decided(manifest, modules);
  const bundle = withPlatformEntry({
    entry: manifest.entry,
    modules,
    doClasses: manifest.doClasses,
    bindings: manifest.bindings as never,
    compatibilityDate: manifest.compatibilityDate,
    compatibilityFlags: manifest.compatibilityFlags ?? [],
    supplySweeper: d.sweeper.supply,
    supplyBroker: d.broker.supply,
    supplyScopeFacet: d.facet.supply,
    supplyBrokerFacet: d.brokerFacet.supply,
    supplyRoutesFacet: d.routes.supply,
  });
  const bindings = (bundle.bindings ?? []) as unknown as { type: string; name: string; class_name?: string; text?: string }[];
  return new Miniflare({
    modules: bundle.modules.map((m) => ({
      type: m.contentType === TEXT_MODULE ? ('Text' as const) : ('ESModule' as const),
      path: m.name,
      contents: new TextDecoder().decode(m.content),
    })),
    modulesRoot: '/',
    compatibilityDate: bundle.compatibilityDate ?? manifest.compatibilityDate,
    compatibilityFlags: bundle.compatibilityFlags,
    durableObjects: Object.fromEntries(
      bindings
        .filter((b) => b.type === 'durable_object_namespace')
        .map((b) => [b.name, { className: (b as { class_name: string }).class_name, useSQLite: true }]),
    ),
    workerLoaders: Object.fromEntries(bindings.filter((b) => b.type === 'worker_loader').map((b) => [b.name, {}])),
    bindings: {
      ...Object.fromEntries(
        bindings.filter((b) => b.type === 'plain_text').map((b) => [b.name, (b as { text: string }).text]),
      ),
      // What every upload binds beside the bundle's own (the control plane's `scopeWorkBindings` and secrets).
      ROUTER_SECRET,
      PLATFORM_SECRET,
      SUBSTRAT_VERSION_ID: '01JTESTHOSTEDV1000000000000',
      SUBSTRAT_VERTICAL: 'tock',
      // The platform's address, a script secret of an upload: the door handle's platform calls are made through it.
      CONTROL_PLANE_URL: PLATFORM,
    },
    // What the platform binds for each installed tenant, from the release's declared blob store.
    r2Buckets: FILED.map((t) => `ATTACHMENTS__${t}`),
    outboundService: outbound,
  });
}

const issuer = createDevIssuer({ personas: PERSONAS, issuer: ISSUER, allowedRedirectPrefixes: [`${APP}/`] });
/** What the script asked of the platform, as a stand-in for the control plane's relay: only the door handle makes these calls. */
const platformAsked: { path: string; body: unknown; headers: string[] }[] = [];
let platformAnswers: () => Response = () => Response.json({ bindings: [], connections: [] });
/** The script's requests out: the issuer and the platform's relay, and nothing else. */
const toIssuer = async (request: Request): Promise<Response> => {
  const origin = new URL(request.url).origin;
  if (origin === ISSUER) return issuer.fetch(request);
  if (origin === PLATFORM) {
    platformAsked.push({ path: new URL(request.url).pathname, body: await request.clone().json(), headers: [...request.headers.keys()] });
    return platformAnswers();
  }
  return new Response('no network but the issuer and the platform', { status: 502 });
};

const routed = (t: string, s: string) => ({
  'x-substrat-router': ROUTER_SECRET,
  'x-substrat-tenant': t,
  'x-substrat-scope': s,
  'x-substrat-vertical': 'tock',
  'x-substrat-surface': 'app',
});

let release: { manifest: Manifest; modules: Module[]; startupHeapMB?: number };
let mf: Miniflare;
beforeAll(async () => {
  release = await pushedRelease();
  mf = await uploaded(release.manifest, release.modules, toIssuer);
}, 120_000);
afterAll(() => mf?.dispose());

/** A call on the script's platform surface, as the control plane makes it. */
const platform = (path: string, body: unknown, on: Miniflare = mf) =>
  on.dispatchFetch(`${APP}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-substrat-platform': PLATFORM_SECRET },
    body: JSON.stringify(body),
  });

/** A fresh scope, provisioned as the platform does: through the script's own platform surface. */
async function provisioned(t = tenantId.parse(ulid()), on: Miniflare = mf) {
  const at = { t, s: scopeId.parse(ulid()), owner: principalId.parse(ulid()) };
  // The owner seat reserved for Ines's address, as the dashboard's install does: her first sign-in claims it.
  const res = await platform('/internal/provision', { tenantId: at.t, scopeId: at.s, owner: at.owner, ownerEmail: 'ines@fjord.test' }, on);
  expect(res.status, await res.clone().text()).toBe(201);
  // The install's sign-in, delivered as the platform delivers it (`substrat:auth`): the dev issuer.
  const configured = await platform('/internal/configure', {
    tenantId: at.t,
    scopeId: at.s,
    entries: [{ key: 'substrat:auth', value: JSON.stringify({ mode: 'oidc', issuer: ISSUER, clientId: 'tock', clientSecret: 'unchecked' }) }],
  }, on);
  expect(configured.status, await configured.clone().text()).toBe(200);
  return at;
}

/**
 * A person signed in through the real round trip: the script to the issuer and back. Returns the session cookie.
 * `seated: false` is a person the sign-in seats nobody for: the callback ends on the host's no-access page, a 403
 * that still carries their session, instead of going back to the app.
 */
async function signedIn(at: { t: string; s: string }, sub: string, seated = true): Promise<string> {
  const cookies = (r: Response) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const login = await mf.dispatchFetch(`${APP}/api/auth/login`, { headers: routed(at.t, at.s), redirect: 'manual' });
  expect(login.status, await login.clone().text()).toBe(302);
  const authorize = new URL(login.headers.get('location')!);
  expect(authorize.origin).toBe(ISSUER);
  // The person picks a name at the issuer, which sends them back with a code.
  authorize.searchParams.set('sub', sub);
  const picked = await issuer.fetch(new Request(authorize));
  expect(picked.status).toBe(302);
  const callback = await mf.dispatchFetch(picked.headers.get('location')!, {
    headers: { ...routed(at.t, at.s), cookie: cookies(login) },
    redirect: 'manual',
  });
  expect(callback.status, await callback.clone().text()).toBe(seated ? 302 : 403);
  if (!seated) expect(await callback.clone().text()).toContain('No access with this account');
  // The page carries the same session the redirect did, so what follows is asked as this person.
  expect(cookies(callback)).toMatch(/(^|; )sb_session=./);
  return cookies(callback);
}

describe("Tock's release on the platform's host, as uploaded (RFC §6.4)", () => {
  it("is a release the push route takes: the host as its entry, its scopes and routes in their facets", async () => {
    const d = await decided(release.manifest, release.modules);
    expect(release.manifest.entry).toBe(PLATFORM_HOST_MODULE);
    expect(release.modules.map((m) => m.name)).toContain(PLATFORM_ROUTES_FACET_MODULE);
    expect(d).toMatchObject({ facet: { supply: true }, broker: { supply: true }, brokerFacet: { supply: true }, routes: { supply: true }, host: { supply: true } });
    // The state is the build list's to say: 'unknown' on main between releases, 'trusted' once the Version PR
    // records this build's digest. Hold the digest and that the state is what the list says of it, not a value.
    expect(d.host.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(d.host.state).toBe(platformHostBuildState(d.host.digest));
    // The store each install's files are kept in, which the platform binds per tenant.
    expect(release.manifest.blobStores).toContainEqual(expect.objectContaining({ binding: 'ATTACHMENTS' }));
    // Measured as it ships, the host beside its data: what Cloudflare's startup limit judges. The number is
    // `lint:worker-startup`'s to hold to a budget; here, that the build measures it at all.
    expect(release.startupHeapMB).toBeGreaterThan(1);
  });

  it("keeps the team's messages in its delivery broker, which runs in its facet on the host", async () => {
    const at = await provisioned();
    const brokers = await mf.getDurableObjectNamespace(PLATFORM_BROKER_BINDING);
    const broker = brokers.get(brokers.idFromName(brokerName(at.t, 'tock'))) as unknown as {
      handOff(messages: object[], options: object): Promise<{ acked: string[] }>;
      marks(t: string, s: string): Promise<{ intent: string | null }>;
    };
    const id = ulid();
    const handed = await broker.handOff([{ id, kind: 'intent', tenantId: at.t, scopeId: at.s, type: 'test.nothing', body: '{}', committedAt: new Date().toISOString() }], { mode: 'live' });
    expect([...handed.acked]).toEqual([id]);
    expect((await broker.marks(at.t, at.s)).intent).toBe(id);
  });

  it("answers one of Tock's own routes from its routes facet, refusing nobody signed in", async () => {
    const at = await provisioned();
    const res = await mf.dispatchFetch(`${APP}/api/sources/nothing/upload`, { method: 'POST', headers: routed(at.t, at.s), body: 'a,b\n1,2\n' });
    expect(res.status, await res.clone().text()).toBe(401);
  });

  it("reads the workspace's connections for a person who may read reports, through the door handle, as the routed workspace and no other", async () => {
    const at = await provisioned();
    const cookie = await signedIn(at, 'dev|ines');
    platformAsked.length = 0;
    platformAnswers = () => Response.json({ bindings: [], connections: [] });
    const res = await mf.dispatchFetch(`${APP}/api/connections`, { headers: { ...routed(at.t, at.s), cookie } });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({ connections: [] });
    // The facet has no network: this call was made by the handle, for the pinned tenant and the routed scope, with no credential.
    expect(platformAsked).toEqual([{ path: '/internal/connections/bindings', body: { tenantId: at.t, scopeId: at.s, connections: true }, headers: expect.not.arrayContaining(['authorization', 'x-substrat-platform']) }]);
  });

  it('answers what the platform refuses as the platform refused it, and asks it nothing for nobody signed in', async () => {
    const at = await provisioned();
    platformAsked.length = 0;
    const nobody = await mf.dispatchFetch(`${APP}/api/connections`, { headers: routed(at.t, at.s) });
    expect(nobody.status).toBe(401);
    expect(platformAsked).toEqual([]);
    const cookie = await signedIn(at, 'dev|ines');
    platformAnswers = () => new Response(JSON.stringify({ status: 403, code: 'forbidden', detail: 'not this caller' }), { status: 403, headers: { 'content-type': 'application/problem+json' } });
    const refused = await mf.dispatchFetch(`${APP}/api/connections`, { headers: { ...routed(at.t, at.s), cookie } });
    expect(refused.status, await refused.clone().text()).toBe(403);
    // The platform's own refusal says so, in its words and its code: a 403 here is told from the app's own refusal,
    // which is `permission_denied` from the operation (a person without `report:read`), and from a person who is no one here (401).
    expect(await refused.json()).toMatchObject({ code: 'forbidden', detail: expect.stringMatching(/^the platform refused to list own connections \(403\): not this caller/) });
    const petra = await signedIn(at, 'dev|petra', false);
    platformAnswers = () => Response.json({ bindings: [], connections: [] });
    platformAsked.length = 0;
    const unseated = await mf.dispatchFetch(`${APP}/api/connections`, { headers: { ...routed(at.t, at.s), cookie: petra } });
    expect(unseated.status).toBe(401);
    expect(platformAsked).toEqual([]);
  });

  it('signs a person in through the real round trip at the issuer, from the script, and seats them as the owner', async () => {
    const at = await provisioned();
    const cookie = await signedIn(at, 'dev|ines');
    const me = await mf.dispatchFetch(`${APP}/api/me`, { headers: { ...routed(at.t, at.s), cookie } });
    expect(me.status, await me.clone().text()).toBe(200);
    expect(await me.json()).toMatchObject({ principal: at.owner, display: 'Ines Delgado', email: 'ines@fjord.test' });
  });

  it("streams an upload's body through the host and the routes facet to Tock's route, which opens a run over it", async () => {
    const at = await provisioned(FILED[0]);
    const cookie = await signedIn(at, 'dev|ines');
    const declared = await mf.dispatchFetch(`${APP}/api/sources`, {
      method: 'POST',
      headers: { ...routed(at.t, at.s), cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'feed', title: 'Feed', expectedCadence: 'daily' }),
    });
    expect(declared.status, await declared.clone().text()).toBe(200);
    // Chunked: no content-length, the file arriving in pieces, as a large upload does.
    const lines = ['at,subject,n', ...Array.from({ length: 200 }, (_, i) => `2026-03-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z,s${i},${i}`)];
    const chunks = lines.map((l) => new TextEncoder().encode(`${l}\n`));
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        const next = chunks.shift();
        if (next) c.enqueue(next);
        else c.close();
      },
    });
    const res = await mf.dispatchFetch(`${APP}/api/sources/feed/upload?timeField=at&subjectField=subject`, {
      method: 'POST',
      headers: { ...routed(at.t, at.s), cookie },
      body,
      duplex: 'half',
    } as never);
    expect(res.status, await res.clone().text()).toBe(201);
    const uploadedRun = (await res.json()) as { run: { id: string }; records: number; malformed: number };
    // Every byte arrived, in order: the route's own hash of what it read is the hash of what was sent.
    const sent = new TextEncoder().encode(`${lines.join('\n')}\n`);
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', sent)), (b) => b.toString(16).padStart(2, '0')).join('');
    expect(uploadedRun).toMatchObject({ records: 200, malformed: 0, run: { byte_size: sent.byteLength, content_hash: `sha256:${hash}` } });
    // The run is in the scope: read back through a generated route, by another request.
    const run = await mf.dispatchFetch(`${APP}/api/runs/${uploadedRun.run.id}`, { headers: { ...routed(at.t, at.s), cookie } });
    expect(run.status, await run.clone().text()).toBe(200);
  });

  it("does not carry a session from one install to another: the platform's tenant decides, not the cookie", async () => {
    const a = await provisioned();
    const b = await provisioned();
    const cookie = await signedIn(a, 'dev|ines');
    const there = await mf.dispatchFetch(`${APP}/api/me`, { headers: { ...routed(b.t, b.s), cookie } });
    // The cookie is refused there (`session-invalid`): `/api/me` answers as it does to nobody signed in.
    expect(there.status, await there.clone().text()).toBe(200);
    const anonymous = await (await mf.dispatchFetch(`${APP}/api/me`, { headers: routed(b.t, b.s) })).json();
    expect(await there.json()).toEqual(anonymous);
    expect(anonymous).not.toHaveProperty('principal');
    const upload = await mf.dispatchFetch(`${APP}/api/sources/feed/upload?timeField=at`, { method: 'POST', headers: { ...routed(b.t, b.s), cookie }, body: 'at\n2026-03-01T00:00:00Z\n' });
    expect(upload.status).toBe(401);
    // Nor does a request the router did not assert reach the routes at all.
    const unrouted = await mf.dispatchFetch(`${APP}/api/me`, { headers: { ...routed(a.t, a.s), 'x-substrat-router': 'forged', cookie } });
    expect(unrouted.status).not.toBe(200);
  });
});

describe('a routes facet that fails to load', () => {
  let broken: Miniflare;
  beforeAll(async () => {
    // The release as pushed, its routes facet's module replaced by one that throws as it is evaluated: what
    // an app's routes do when they cannot start. Everything else, the host included, is the release's own.
    const modules = release.modules.map((m) =>
      m.name === PLATFORM_ROUTES_FACET_MODULE
        ? { ...m, content: new TextEncoder().encode("throw new Error('the routes could not start');\nexport default {};\n") }
        : m,
    );
    broken = await uploaded(release.manifest, modules, toIssuer);
  }, 60_000);
  afterAll(() => broken?.dispose());

  it("answers the app's routes with the platform's problem document, none of the app's error text, and keeps the door", async () => {
    const at = await provisioned(undefined, broken);
    for (const [method, path] of [['POST', '/api/sources/feed/upload'], ['GET', '/api/sources'], ['GET', '/openapi.json']] as const) {
      const res = await broken.dispatchFetch(`${APP}${path}`, { method, headers: routed(at.t, at.s), ...(method === 'POST' ? { body: 'at\n' } : {}) });
      const text = await res.text();
      expect([path, res.status, res.headers.get('content-type')]).toEqual([path, 500, 'application/problem+json']);
      expect(text).not.toContain('could not start');
    }
    // The platform's own door is not the app's routes: sign-in still starts, and /api/me still answers.
    const login = await broken.dispatchFetch(`${APP}/api/auth/login`, { headers: routed(at.t, at.s), redirect: 'manual' });
    expect(login.status, await login.clone().text()).toBe(302);
    const me = await broken.dispatchFetch(`${APP}/api/me`, { headers: routed(at.t, at.s) });
    expect(me.status, await me.clone().text()).toBe(200);
  });
});
