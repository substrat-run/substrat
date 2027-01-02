/**
 * The way out of an app on the platform's host, end to end (D-91, broker RFC §6.4 and §8): a push of a small
 * app with connectors, the release uploaded, and its calls through the egress gate to a provider.
 *
 * The pieces each have suites with stand-ins for the next one. Here they are the real ones, joined: the CLI's
 * `buildRelease`, the control plane's own worker with its push and promote routes and its uploader, the
 * router's `PeerCalls` and `ConnectorCalls`, the egress worker with its gate and fence, the directory, the sealed connections. Each
 * worker runs with the TEST settings of its own wrangler.jsonc, plus the switches this path needs. The app's
 * script is exactly what the uploader sent to Cloudflare: its modules and the bindings of its metadata.
 *
 * Stand-ins, all of them: Cloudflare's API (keeps an upload and hands it back) and its dispatch of a script under an
 * outbound policy (`gate-router-entry.mjs`, `gate-egress-entry.mjs`), the builder's container (the
 * release is built here), the provider at the far end, and the trust row of this checkout's host build, which
 * `PLATFORM_HOST_BUILDS` gains only at a release.
 *
 * Built output (the CLI, platform-host and every package the workers import): build first.
 */
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Miniflare, type MiniflareOptions } from 'miniflare';
import { connectionId, credentialBodyMarker, credentialRefHeader, principalId, scopeId, tenantId, verticalConnectorBindingKey, PLATFORM_HOST_MODULE } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { createDevIssuer } from '@substrat-run/dev-issuer';
import { buildRelease, readVerticalMeta } from '@substrat-run/cli/dist/push.js';
import { emitEntry } from '@substrat-run/cli/dist/entry.js';
import { parseJsonc } from '../../../tools/jsonc.mjs';
import { PERSONAS } from '../src/personas.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
// The egress worker's own esbuild: Tock bundles nothing itself, so it declares none.
const { build } = createRequire(join(ROOT, 'apps/vertical-egress/package.json'))('esbuild') as typeof import('../../../apps/vertical-egress/node_modules/esbuild/lib/main.js');
const APP_DIR = fileURLToPath(new URL('../node_modules/.cache/gate-app', import.meta.url));
const SLUG = 'gate-app';
const APP = 'https://gate-app.test';
const STAFF = ulid();
const ROUTER_SECRET = 'test-router-secret';
const PLATFORM_SECRET = 'test-platform-secret';
const PROVIDER = 'gate.crm';
/** `one`'s tenant, known before its install: the script is started with its file store. */
const ONE = ulid();
/** How often one team's app may call one host in a minute here. */
const RATE = 30;
const [PLANE, ROUTER, EGRESS] = ['substrat-control-plane-test', 'substrat-router-test', 'substrat-vertical-egress-test'] as const;
/** What the control plane is switched on with, beside TEST's own settings. */
const PLANE_SWITCHES = { SCOPE_FACETS: SLUG, BROKER_FACETS: SLUG, ROUTES_FACETS: 'on', PLATFORM_HOST: 'on', FACET_EGRESS_APPS: SLUG, EGRESS_GATE_SERVICE: EGRESS, CREDENTIAL_RESOLVER: 'on', GATED_FENCE: 'on' };
const EGRESS_SWITCHES = { GATED_FENCE: 'on', CREDENTIAL_INJECTION: 'on' };

type Worker = Extract<MiniflareOptions, { workers: unknown[] }>['workers'][number];
interface Binding {
  type: string;
  name: string;
  text?: string;
  class_name?: string;
  dataset?: string;
  service?: string;
  entrypoint?: string;
  props?: Record<string, unknown>;
}
interface Upload {
  metadata: { main_module: string; compatibility_date: string; compatibility_flags: string[]; bindings: Binding[] };
  modules: File[];
}

interface Ask {
  url: string;
  init?: { method?: string; headers?: Record<string, string>; body?: string };
}
/** The app's two kinds of code, each in its own facet: a route of its own, and an operation in its scope. */
const DOORS = { route: '/api/tries', scope: '/api/scope-tries' } as const;
type Door = keyof typeof DOORS;
const doors = Object.keys(DOORS) as Door[];

/** What the provider's hosts were sent: what left the platform. */
const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
/** What reached this machine's own port past the gate. */
const reached: string[] = [];
const uploads = new Map<string, Upload>();
/** The outbound policy of the dispatch under way: what Cloudflare hands the egress worker with each request the script makes. */
let dispatched: unknown;
let mf: Miniflare;
let server: Server;
let origin: string;
let persist: string;
let release: FormData;

/** One of the platform's workers as wrangler bundles it, with this checkout's host build in the trust table. */
async function bundled(entry: string, digest: string): Promise<Worker['modules']> {
  const out = await build({
    entryPoints: [join(ROOT, entry)],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    conditions: ['workerd', 'worker', 'browser'],
    external: ['cloudflare:*', 'node:*'],
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'this-host-is-trusted',
        setup: (b) =>
          b.onLoad({ filter: /platform-host-builds\.js$/ }, ({ path }) => ({
            contents: readFileSync(path, 'utf8').replace('// platform-host-builds: rows', `{ digest: '${digest}', version: '999.0.0', state: 'trusted' },`),
          })),
      },
    ],
  });
  return [{ type: 'ESModule', path: 'worker.mjs', contents: out.outputFiles[0]!.text }];
}

interface WranglerEnv {
  vars: Record<string, string>;
  ratelimits?: { name: string; namespace_id: string; simple: { limit: number; period: number } }[];
  durable_objects?: { bindings: { name: string; class_name: string; script_name?: string }[] };
}
const testEnv = (app: string) =>
  (parseJsonc(readFileSync(join(ROOT, 'apps', app, 'wrangler.jsonc'), 'utf8')) as { env: { test: WranglerEnv } }).env.test;

/** Cloudflare's API, as far as an upload and its read-back go. */
async function cloudflare(request: Request): Promise<Response> {
  const script = /\/scripts\/([^/]+)(\/content)?$/.exec(new URL(request.url).pathname);
  const name = script && decodeURIComponent(script[1]!);
  if (name && request.method === 'PUT') {
    const form = await new Response(await request.arrayBuffer(), { headers: { 'content-type': request.headers.get('content-type')! } }).formData();
    const metadata = form.get('metadata')!;
    uploads.set(name, {
      metadata: JSON.parse(typeof metadata === 'string' ? metadata : await metadata.text()),
      modules: [...form.entries()].filter(([part]) => part !== 'metadata').map(([part, v]) => (typeof v === 'string' ? new File([v], part) : new File([v], part, { type: v.type }))),
    });
    return Response.json({ success: true, result: {} });
  }
  if (name && script[2] && uploads.has(name)) {
    const form = new FormData();
    for (const m of uploads.get(name)!.modules) form.set(m.name, m);
    return asSent(form);
  }
  return new Response('not in this suite', { status: 404 });
}

/** Cloudflare's dispatch of a script under an outbound policy, for the router's connector calls. */
async function dispatch(request: Request): Promise<Response> {
  const { script: name, policy } = JSON.parse(request.headers.get('x-suite-dispatch')!) as { script: string; policy: unknown };
  const headers = Object.fromEntries([...request.headers].filter(([k]) => k !== 'x-suite-dispatch'));
  dispatched = policy;
  try {
    const answer = await (await mf.getWorker(name)).fetch(request.url, { method: request.method, headers, body: await request.text() });
    return new Response(await answer.text(), { status: answer.status, headers: { 'content-type': 'application/json' } });
  } finally {
    dispatched = undefined;
  }
}

/** A form as bytes, so the response crosses into workerd whole. */
async function asSent(form: FormData): Promise<Response> {
  const made = new Response(form);
  return new Response(await made.arrayBuffer(), { headers: { 'content-type': made.headers.get('content-type')! } });
}

/** The builder's answer: the release this suite built, and what the build says about it. */
function builder(): Promise<Response> {
  const form = new FormData();
  for (const [part, v] of release.entries()) form.set(part, v as never);
  form.set('buildResult', JSON.stringify({ projectId: 'p', revision: 'a'.repeat(40), dataLoss: { status: 'skipped', why: 'a first version' } }));
  return asSent(form);
}

/** The script as its upload describes it. A binding of a kind this suite does not know is a failure, not a gap. */
async function asUploaded(name: string, { metadata, modules }: Upload): Promise<Worker> {
  const of = (type: string) => metadata.bindings.filter((b) => b.type === type);
  const known = ['plain_text', 'secret_text', 'durable_object_namespace', 'worker_loader', 'service', 'analytics_engine'];
  expect(metadata.bindings.filter((b) => !known.includes(b.type))).toEqual([]);
  const ordered = [...modules].sort((a, b) => Number(b.name === metadata.main_module) - Number(a.name === metadata.main_module));
  return {
    name,
    modulesRoot: '/',
    modules: await Promise.all(ordered.map(async (m) => ({ type: m.type.startsWith('text/plain') ? ('Text' as const) : ('ESModule' as const), path: m.name, contents: await m.text() }))),
    compatibilityDate: metadata.compatibility_date,
    compatibilityFlags: metadata.compatibility_flags,
    // `one`'s file store, which the platform makes and binds at an install.
    r2Buckets: [`ATTACHMENTS__${ONE}`],
    bindings: Object.fromEntries([...of('plain_text'), ...of('secret_text')].map((b) => [b.name, b.text!])),
    durableObjects: Object.fromEntries(of('durable_object_namespace').map((b) => [b.name, { className: b.class_name!, useSQLite: true }])),
    workerLoaders: Object.fromEntries(of('worker_loader').map((b) => [b.name, {}])),
    analyticsEngineDatasets: Object.fromEntries(of('analytics_engine').map((b) => [b.name, { dataset: b.dataset! }])),
    serviceBindings: Object.fromEntries(of('service').map((b) => [b.name, { name: b.service!, entrypoint: b.entrypoint, props: b.props }])),
    // Under a dispatch, every request of the script goes to the egress worker with the dispatch's policy. In no
    // dispatch the script's own isolate has the network, this machine's ports included, as an app's has the internet:
    // so a facet's call that reached `origin` went past the gate.
    outboundService: async (request: Request) => {
      if (dispatched === undefined) return fetch(request.url, { method: request.method, headers: Object.fromEntries(request.headers), redirect: 'manual', ...(request.body ? { body: await request.arrayBuffer() } : {}) });
      const headers = { ...Object.fromEntries(request.headers), 'x-suite-policy': JSON.stringify(dispatched) };
      return (await mf.getWorker(EGRESS)).fetch(request.url, { method: request.method, headers, redirect: 'manual', ...(request.body ? { body: await request.arrayBuffer() } : {}) });
    },
  } as Worker;
}

const post = (url: string, body: unknown, headers: Record<string, string>) =>
  mf.dispatchFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), redirect: 'manual' });

/** A call of the control plane's own API, as staff. */
async function plane<T>(path: string, body: unknown): Promise<T> {
  const res = await post(`https://console.test/api${path}`, body, { 'x-platform-actor': STAFF });
  const text = await res.text();
  expect(res.status, `${path}: ${text}`).toBeLessThan(300);
  return JSON.parse(text) as T;
}

interface Install {
  t: string;
  s: string;
  cookie: string;
  /** Its connection to the provider. */
  c: string;
}
const routed = (at: { t: string; s: string }) => ({
  'x-substrat-router': ROUTER_SECRET,
  'x-substrat-tenant': at.t,
  'x-substrat-scope': at.s,
  'x-substrat-vertical': SLUG,
  'x-substrat-surface': 'app',
});
const cookies = (r: { headers: { getSetCookie(): string[] } }) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

let script: string;
const onApp = async (path: string, init: Parameters<Miniflare['dispatchFetch']>[1]) => (await mf.getWorker(script)).fetch(`${APP}${path}`, init as never);

/** Connect the provider for `t`'s install `s`, under secrets that name the tenant. */
async function connected(t: string, s: string, owner: string): Promise<string> {
  const secret = { apiKey: `key-of-${t}`, login: 'ann', pairSecret: `pair-of-${t}`, password: `password-of-${t}` };
  return (await plane<{ connectionId: string }>(`/tenants/${t}/connections`, { scopeId: s, createdBy: owner, vertical: SLUG, provider: PROVIDER, label: 'CRM', secret })).connectionId;
}

/**
 * A tenant with the app installed, its provider connected under its own secrets, and its owner signed in. With
 * `of`, a preview beside that install instead: a scope of the same tenant on the same release, connected to nothing.
 */
async function installed(of?: Install, tenant: string = ulid()): Promise<Install> {
  const [t, s, owner] = [tenantId.parse(of?.t ?? tenant), scopeId.parse(ulid()), principalId.parse(ulid())];
  const seated = await post('https://console.test/__seat', [
    ...(of ? [] : [['admin', 'createTenant', STAFF, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' }]]),
    ['host', 'provisionScope', STAFF, { tenantId: t, scopeId: s, vertical: SLUG, ...(of ? { kind: 'preview', forkedFrom: of.s, forkedAt: new Date().toISOString() } : { kind: 'served' }) }],
    ['admin', 'activateScope', STAFF, t, s],
  ], {});
  expect(seated.status, await seated.text()).toBe(200);
  // Stored once the app's own code found that the key works, through the gate.
  const c = of ? '' : await connected(t, s, owner);
  const platform = async (path: string, body: unknown) => {
    const res = await onApp(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-substrat-platform': PLATFORM_SECRET }, body: JSON.stringify(body) });
    expect(res.status, `${path}: ${await res.text()}`).toBeLessThan(300);
  };
  await platform('/internal/provision', { tenantId: t, scopeId: s, owner, ownerEmail: 'ines@fjord.test' });
  await platform('/internal/configure', { tenantId: t, scopeId: s, entries: [{ key: 'substrat:auth', value: JSON.stringify({ mode: 'oidc', issuer: origin, clientId: 'gate', clientSecret: 'unchecked' }) }] });
  if (c) await platform('/internal/connector-grant', { connectionId: c, scopeId: s, tenantId: t, permission: 'gate:land' });
  const login = await onApp('/api/auth/login', { headers: routed({ t, s }), redirect: 'manual' });
  expect(login.status, await login.clone().text()).toBe(302);
  const authorize = new URL(login.headers.get('location')!);
  authorize.searchParams.set('sub', 'dev|ines');
  const back = new URL((await fetch(authorize, { redirect: 'manual' })).headers.get('location')!);
  const callback = await onApp(back.pathname + back.search, { headers: { ...routed({ t, s }), cookie: cookies(login) }, redirect: 'manual' });
  expect(callback.status, await callback.clone().text()).toBe(302);
  // Never invoked: a test's first call from the scope is made inside its very first invocation.
  return { t, s, c, cookie: cookies(callback) };
}

/** Make these calls from the app's own code behind `door`, for this install: what each got. */
async function tried(at: Install, door: Door, ...tries: Ask[]): Promise<string[]> {
  const body = JSON.stringify(door === 'scope' ? { tries } : tries);
  const res = await onApp(DOORS[door], { method: 'POST', headers: { ...routed(at), cookie: at.cookie, 'content-type': 'application/json' }, body });
  const text = await res.text();
  expect(res.status, text).toBeLessThan(300);
  return (JSON.parse(text) as { got: string[] }).got;
}

let one: Install;
let other: Install;
beforeAll(async () => {
  let issuer: ReturnType<typeof createDevIssuer> | undefined;
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const url = `${origin}${req.url}`;
    if (new URL(url).pathname === '/past-the-gate') {
      reached.push(url);
      return void res.end('past the gate');
    }
    const answer = await issuer!.fetch(new Request(url, { method: req.method, headers: req.headers as Record<string, string>, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }));
    res.writeHead(answer.status, Object.fromEntries(answer.headers));
    res.end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  issuer = createDevIssuer({ personas: PERSONAS, issuer: origin, allowedRedirectPrefixes: [`${APP}/`] });

  // A copy under Tock's own node_modules, where the app's imports resolve and nothing is checked in.
  rmSync(APP_DIR, { recursive: true, force: true });
  mkdirSync(APP_DIR, { recursive: true });
  cpSync(fileURLToPath(new URL('./gate-app', import.meta.url)), APP_DIR, { recursive: true });
  await emitEntry(APP_DIR);
  ({ form: release } = await buildRelease({
    ...readVerticalMeta(APP_DIR),
    dir: APP_DIR,
    slug: SLUG,
    version: '0.0.1',
    controlPlaneUrl: 'https://build.invalid',
    authHeader: {},
    tenant: undefined,
    allowUnservedUi: true,
    // The app breaks a module rule on purpose (see its module.ts): a lint is not the wall this suite holds.
    skipLint: true,
  }));
  const digest = createHash('sha256').update(new Uint8Array(await (release.get(PLATFORM_HOST_MODULE) as File).arrayBuffer())).digest('hex');
  const [planeCode, routerCode, egressCode] = await Promise.all(
    ['demos/tock/test/gate-plane-entry.mjs', 'demos/tock/test/gate-router-entry.mjs', 'demos/tock/test/gate-egress-entry.mjs'].map((e) => bundled(e, digest)),
  );
  const [cp, ro, eg] = [testEnv('control-plane'), testEnv('router'), testEnv('vertical-egress')];
  const none = () => new Response('not in this suite', { status: 501 });
  const platformWorkers = [
    {
      name: PLANE,
      modules: planeCode,
      compatibilityDate: '2025-01-01',
      compatibilityFlags: ['nodejs_als'],
      durableObjects: Object.fromEntries(cp.durable_objects!.bindings.map((b) => [b.name, { className: b.class_name, useSQLite: true }])),
      bindings: {
        ...cp.vars,
        ...PLANE_SWITCHES,
        ROUTER_SECRET,
        PLATFORM_SECRET,
        ALLOW_DEV_ACTOR: 'true',
        SECRET_BOX_KEY: btoa('\x07'.repeat(32)),
        SERVICE_TOKEN: 'test',
        CF_API_TOKEN: 'test',
        CF_ACCOUNT_ID: 'test',
      },
      serviceBindings: { SOURCE_BUILDER: builder, CONNECTOR_CALLS: { name: ROUTER, entrypoint: 'ConnectorCalls' } },
      outboundService: cloudflare,
    },
    {
      name: ROUTER,
      modules: routerCode,
      compatibilityDate: '2025-01-01',
      compatibilityFlags: ['nodejs_als'],
      bindings: { ...ro.vars, ROUTER_SECRET, PLATFORM_SECRET },
      serviceBindings: { SCRIPTS: dispatch },
      durableObjects: { CONTROL_PLANE: { className: 'ControlPlaneDO', scriptName: PLANE, useSQLite: true } },
      outboundService: none,
    },
    {
      name: EGRESS,
      modules: egressCode,
      compatibilityDate: '2025-01-01',
      bindings: { ...eg.vars, ...EGRESS_SWITCHES },
      // TEST's own counter, its number turned down: this suite fills it with real calls.
      ratelimits: Object.fromEntries(eg.ratelimits!.map((r) => [r.name, { namespace_id: r.namespace_id, simple: { ...r.simple, limit: RATE } }])),
      serviceBindings: { ROUTER: none, PEER_CALLS: { name: ROUTER, entrypoint: 'PeerCalls' }, CREDENTIALS: { name: PLANE, entrypoint: 'CredentialResolverCalls' } },
      outboundService: async (r: Request) => {
        sent.push({ url: r.url, headers: Object.fromEntries(r.headers), body: await r.text() });
        return new Response('from the provider');
      },
    },
  ] as unknown as Worker[];
  persist = mkdtempSync(join(tmpdir(), 'gate-'));
  const options = (workers: Worker[]) => ({ workers, defaultPersistRoot: persist }) as MiniflareOptions;
  mf = new Miniflare(options(platformWorkers));

  const builderTenant = tenantId.parse(ulid());
  await plane('/tenants', { id: builderTenant, slug: 'builder', name: 'Builder' });
  await plane('/verticals', { slug: SLUG, name: 'Gate', source: 'cli', ownerTenant: builderTenant });
  const version = await plane<{ id: string }>(`/verticals/${SLUG}/deploy`, { version: '0.0.1', revision: 'a'.repeat(40) });
  await plane(`/verticals/${SLUG}/channels/prod/promote`, { versionId: version.id });
  // The script every install is served by: the last one the promote wrote.
  script = [...uploads.keys()].at(-1)!;
  await mf.setOptions(options([...platformWorkers, await asUploaded(script, uploads.get(script)!)]));
  one = await installed(undefined, ONE);
  other = await installed();
}, 180_000);
afterAll(async () => {
  await mf?.dispose();
  server?.close();
  if (persist) rmSync(persist, { recursive: true, force: true });
});
beforeEach(() => {
  sent.length = 0;
  reached.length = 0;
});

const orders = (init: Ask['init'] = {}, host = 'api.declared.example'): Ask => ({ url: `https://${host}/orders`, init });
/** The same call, asking for the connection's `field` by name: the app never holds the value. */
const naming = (field: string, { headers, ...init }: NonNullable<Ask['init']> = {}): Ask =>
  orders({ ...init, headers: { ...headers, 'x-substrat-credential': credentialRefHeader({ provider: PROVIDER, field }) } });
const SENT = '200 from the provider';
/** What a request carried out, without what the local runtime adds to every one. */
const carried = () =>
  sent.map(({ url, headers, body }) => {
    const { host: _h, 'cf-worker': _w, 'content-length': _l, 'content-type': _t, ...rest } = headers;
    return { url, headers: rest, body };
  });

/** `one`'s own list of the hosts this app may call. */
async function list(policy: object | null): Promise<void> {
  const res = await post('https://console.test/__seat', [['admin', 'setEgressPolicy', STAFF, one.t, SLUG, policy]], {});
  expect(res.status, await res.text()).toBe(200);
}

describe.each(doors)("a %s's call out of an app on the platform's host", (door) => {
  it('reaches a host the version declares, and carries nothing of the platform or the app there', async () => {
    expect(await tried(one, door, orders())).toEqual([SENT]);
    expect(carried()).toEqual([{ url: 'https://api.declared.example/orders', headers: {}, body: '' }]);
  });

  it("has the connection's secret put in on the way, each its declared way, and each install its own", async () => {
    const login = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: 'ann', password: credentialBodyMarker('plain') }) };
    expect(await tried(one, door, naming('apiKey'), naming('pairSecret'), naming('password', login))).toEqual([SENT, SENT, SENT]);
    expect(await tried(other, door, naming('apiKey'))).toEqual([SENT]);
    const url = 'https://api.declared.example/orders';
    expect(carried()).toEqual([
      { url, headers: { authorization: `Bearer key-of-${one.t}` }, body: '' },
      { url, headers: { 'x-auth': `ann:pair-of-${one.t}` }, body: '' },
      { url, headers: {}, body: JSON.stringify({ user: 'ann', password: `password-of-${one.t}` }) },
      { url, headers: { authorization: `Bearer key-of-${other.t}` }, body: '' },
    ]);
  });

  it("is never the install's when a preview of the same tenant makes it, after the install has called", async () => {
    expect(await tried(one, door, naming('apiKey'))).toEqual([SENT]);
    sent.length = 0;
    expect(await tried(await installed(one), door, naming('apiKey'))).toEqual(['403 forbidden']);
    expect(sent).toEqual([]);
  });

  it('is refused at a host the version does not declare, and at one it declares but the secret is not sent to', async () => {
    const elsewhere = { ...naming('apiKey'), url: 'https://api.second.example/orders' };
    expect(await tried(one, door, orders({}, 'api.undeclared.example'), elsewhere)).toEqual(['403 undeclared', '403 forbidden']);
    expect(sent).toEqual([]);
  });

  it("is refused by the tenant's own list, which stops no other tenant's", async () => {
    const second = orders({}, 'api.second.example');
    await list({ deny: ['api.second.example'] });
    try {
      expect(await tried(one, door, second, orders())).toEqual(['403 tenant-denied', SENT]);
      expect(await tried(other, door, second)).toEqual([SENT]);
    } finally {
      await list(null);
    }
    expect(await tried(one, door, second)).toEqual([SENT]);
  });

  it('is the only way out: no address and no socket is reached beside the gate', async () => {
    expect(await tried(one, door, { url: `${origin}/past-the-gate` }, { url: `tcp:${new URL(origin).host}` })).toEqual(['403 platform-denied', 'no network']);
    expect(reached).toEqual([]);
  });
});

/** One turn of the connection's sweep, its binding naming these calls: what the app's connector landed in the scope. */
async function swept(at: Install, options: { tries?: Ask[]; afterEnd?: true; files?: number }): Promise<{ answer: { found: number; failed: unknown[]; landed: number }; lines: string[] }> {
  const named = { tries: JSON.stringify(options.tries ?? []), ...(options.afterEnd ? { afterEnd: 'yes' } : {}), ...(options.files ? { files: String(options.files) } : {}) };
  const binding = { scopeId: at.s, operation: 'gate/land', permission: 'gate:land', options: named, declared: named, boundAt: new Date().toISOString() };
  const seated = await post('https://console.test/__seat', [['admin', 'putConnectorState', at.c, verticalConnectorBindingKey(at.s), binding, { tenantId: at.t }]], {});
  expect(seated.status, await seated.text()).toBe(200);
  const res = await post('https://console.test/__sweep', { actor: STAFF, tenantId: at.t, id: at.c }, {});
  const text = await res.text();
  expect(res.status, text).toBe(200);
  const landed = (await (await onApp('/api/landed', { headers: { ...routed(at), cookie: at.cookie } })).json()) as { lines: string[] };
  return { answer: JSON.parse(text), lines: JSON.parse(landed.lines.at(-1) ?? '[]') as string[] };
}

/** What the provider was sent, without what Node's own client adds where it stands in for Cloudflare's dispatch. */
const asked = () => sent.map(({ url, headers }) => [url, headers.authorization, ...Object.keys(headers).filter((h) => h.startsWith('x-'))]);

describe("the app's own connector code, run by the platform for its connection", () => {
  it('tries the key with the provider and never holds it', async () => {
    const answer = await plane(`/tenants/${one.t}/connections/${one.c}/verify`, {});
    expect(answer).toMatchObject({ ok: true, accountLabel: 'login' });
    expect(asked()).toEqual([['https://api.declared.example/orders', `Bearer key-of-${one.t}`]]);
  });

  it('sweeps its scope through the gate alone, keeps its state, and lands as the connection', async () => {
    const { answer, lines } = await swept(one, { tries: [naming('apiKey')] });
    expect(answer).toMatchObject({ found: 1, failed: [], landed: 1 });
    expect(lines).toEqual([SENT, 'beside: no network', 'session key: 43', 'runs: 1']);
    expect(asked()).toEqual([['https://api.declared.example/orders', `Bearer key-of-${one.t}`]]);
  });

  it('is held by the gate: an undeclared host, the platform, an address and what the team refuses are not sent', async () => {
    const calls = [orders({}, 'api.undeclared.example'), orders({}, 'console.substrat.net'), { url: `${origin}/past-the-gate` }, orders({}, 'api.second.example')];
    const got = async () => (await swept(one, { tries: calls })).lines.slice(0, 8);
    const none = 'beside: no network';
    await list({ deny: ['api.second.example'] });
    try {
      expect(await got()).toEqual(['403 undeclared', none, '403 platform-denied', none, '403 platform-denied', none, '403 tenant-denied', none]);
      expect(sent).toEqual([]);
    } finally {
      await list(null);
    }
    expect((await got())[6]).toBe(SENT);
    expect(reached).toEqual([]);
  });

  it("is not sent while the platform has no record of the host its release runs on", async () => {
    const res = await post('https://console.test/__unmarked', { actor: STAFF, slug: SLUG }, {});
    const rows = (await res.json()) as object[];
    expect(rows.length).toBeGreaterThan(0);
    try {
      expect(await plane(`/tenants/${one.t}/connections/${one.c}/verify`, {})).toMatchObject({ ok: false, error: expect.stringContaining('no record of the host it runs on') });
      expect((await swept(one, { tries: [orders()] })).lines[0]).toBe('403 forbidden');
      expect(sent).toEqual([]);
    } finally {
      const back = await post('https://console.test/__seat', rows.map((r) => ['admin', 'recordWireAuth', STAFF, { ...r, recordedAt: new Date().toISOString() }]), {});
      expect(back.status, await back.text()).toBe(200);
    }
    expect((await swept(one, { tries: [orders()] })).lines[0]).toBe(SENT);
  });

  it('keeps a file it holds and one it streams from the provider, and reads both back', async () => {
    const { answer, lines } = await swept(one, { files: 'from the provider'.length });
    expect(answer.failed).toEqual([]);
    expect(lines.slice(0, 2)).toEqual(['file: held', 'file: from the provider']);
  });

  it("shares no memory with another connection's, of the same tenant and scope", async () => {
    const at = await installed();
    await swept(at, {});
    // The same connection again finds what its earlier call kept; the second one finds nothing.
    expect((await swept(at, { afterEnd: true })).lines[0]).toMatch(/^kept fetch/);
    const c = connectionId.parse(ulid());
    const second = await post('https://console.test/__seat', [['admin', 'createConnection', STAFF, { id: c, tenantId: at.t, vertical: SLUG, provider: PROVIDER, label: 'CRM 2', externalAccountRef: 'b', secret: { apiKey: 'another' } }]], {});
    expect(second.status, await second.text()).toBe(200);
    const grant = await onApp('/internal/connector-grant', { method: 'POST', headers: { 'content-type': 'application/json', 'x-substrat-platform': PLATFORM_SECRET }, body: JSON.stringify({ connectionId: c, scopeId: at.s, tenantId: at.t, permission: 'gate:land' }) });
    expect(grant.status, await grant.text()).toBeLessThan(300);
    expect((await swept({ ...at, c }, { afterEnd: true })).lines).toEqual(['session key: 43', 'runs: 1']);
  });

  it('acts for nobody with what an ended call was handed', async () => {
    await swept(one, {});
    sent.length = 0;
    const { lines } = await swept(one, { afterEnd: true });
    expect(lines.slice(0, 2)).toEqual([expect.stringMatching(/^kept fetch: .*(has ended|disposed)/), expect.stringMatching(/^kept land: .*(has ended|disposed)/)]);
    expect(sent).toEqual([]);
  });
});

describe('the rate limit at the gate', () => {
  it("is one count for a team's app and a host, whichever of its code calls, and no other team's or host's", async () => {
    // The counter starts afresh with each minute of the clock: a round that saw one pass says nothing, and is made again.
    const minute = () => Math.floor(Date.now() / 60_000);
    let at: number;
    do {
      at = minute();
      const filled = await tried(one, 'route', ...Array.from({ length: RATE + 1 }, () => orders()));
      const from = sent.length;
      const spent = [await tried(one, 'scope', orders()), (await swept(one, { tries: [orders()] })).lines.slice(0, 1)];
      if (minute() !== at) continue;
      expect(filled.at(-1)).toBe('429 rate-limited');
      expect(spent).toEqual([['429 rate-limited'], ['429 rate-limited']]);
      expect(sent.length).toBe(from);
      expect(await tried(one, 'route', orders({}, 'api.second.example'))).toEqual([SENT]);
      expect(await tried(other, 'route', orders())).toEqual([SENT]);
    } while (minute() !== at);
  });
});
