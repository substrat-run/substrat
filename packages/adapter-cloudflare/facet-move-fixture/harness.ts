/**
 * `examples/facet-move`, built and run as the platform would run it, without the platform.
 *
 * Each version is the release `substrat push` uploads (`buildRelease`), taken through the decisions the push
 * route makes over it and wrapped by the uploader's own `withPlatformEntry`, then run in workerd through
 * Miniflare. `promote` puts another version on the same storage, as an upload over a live script does.
 *
 * The fixture is not a workspace member and CI never installs it, so its files are copied to a gitignored
 * folder of this package, where every `@substrat-run` package resolves to this checkout's. So this holds the
 * fixture against the platform as it is here; `pnpm lint:fixture-entries` holds it to the releases it pins.
 *
 * Built output, like the other suites that call the CLI and control-plane-api: build first.
 */
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { MOVED_APP_HOST_FLOOR, PLATFORM_BROKER_BINDING, PLATFORM_HOST_MODULE, PLATFORM_SECRET_HEADER, SCOPE_FACET_MOVE_VAR, SCOPE_PROMPTS_BINDING, SUPERVISED_SCOPE_CLASS, type DeployManifest } from '@substrat-run/contracts';
import { emitEntry } from '../../cli/dist/entry.js';
import { buildRelease, readVerticalMeta } from '../../cli/dist/push.js';
import { bundleOnTurned } from '../../control-plane-api/dist/scope-end-form.js';
import { platformBrokerDecision, platformBrokerFacetDecision, platformRoutesFacetDecision, platformScopeFacetDecision, platformSweeperDecision, TEXT_MODULE, withPlatformEntry } from '../../control-plane-api/dist/platform-entry.js';
import type { VerticalBundle } from '../../control-plane-api/dist/deploy.js';
import { brokerName } from '@substrat-run/kernel';
import type { DeliveryBrokerDeadLetterRpc, DeliveryBrokerRpc } from '../src/delivery-broker-do.js';
import { createDevIssuer } from '../../dev-issuer/dist/index.js';
import { pick } from '../../../examples/facet-move/pick-version.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, '../../../examples/facet-move');
const WORK = join(here, '../.workerd-uploaded');

/** `h` is `b2` on the platform's own host: every scope in its facet, the routes in theirs, no code of the app's in the script. */
export type Version = 'a' | 'b' | 'b2' | 'c' | 'h';
export const PLATFORM_SECRET = 'test-platform-secret';
const ROUTER_SECRET = 'test-router-secret';
const APP = 'https://facet-move.test';
/** The adapter's `SCOPE_SWEEPER_NAME`, whose module imports `cloudflare:workers` and so loads in no node suite. */
const SWEEPER_NAME = 'scope-sweeper';
const ISSUER = 'https://issuer.test';
export const OWNER = { sub: 'dev|owner', name: 'Olle Owner', email: 'owner@example.test' };

/** What this suite uses of Miniflare. Control-plane-api declares it, for its own suites that start workerd; this package does not. */
/** What this suite asks of the broker over RPC. */
type Broker = Pick<DeliveryBrokerRpc & DeliveryBrokerDeadLetterRpc, 'handOff' | 'marks' | 'deliveryQueue' | 'resumeReceiver' | 'sendNow'>;
interface Runtime {
  dispatchFetch(url: string, init?: RequestInit): Promise<Response>;
  setOptions(options: object): Promise<void>;
  getDurableObjectNamespace(binding: string): Promise<{ idFromName(name: string): unknown; get(id: unknown): { sweepNow(): Promise<unknown>; fetch(url: string): Promise<Response> } }>;
  dispose(): Promise<void>;
}
const { Miniflare } = createRequire(join(here, '../../control-plane-api/package.json'))('miniflare') as { Miniflare: new (options: object) => Runtime };

export interface Release {
  manifest: DeployManifest;
  modules: VerticalBundle['modules'];
}

/** The release a push of `version` uploads, read back from its form as the push route reads it. */
async function releaseOf(version: Version, dir: string): Promise<Release> {
  mkdirSync(dir, { recursive: true });
  for (const part of ['src', 'spec', 'public', 'tsconfig.json', 'model.json', 'PERMISSIONS.md']) cpSync(join(FIXTURE, part), join(dir, part), { recursive: true });
  const read = (file: string) => readFileSync(join(FIXTURE, file), 'utf8');
  const picked = pick(version === 'h' ? 'b2' : version, read('package.json'), read('src/release.ts'));
  if (version === 'h') {
    const pkg = JSON.parse(picked.packageJson) as { substrat: { entry: object } };
    Object.assign(pkg.substrat.entry, { scopes: 'supervised', routesFacet: true, platformHost: true });
    picked.packageJson = JSON.stringify(pkg);
  }
  // The team's delivery broker in its facet too, which the host serves it from alone.
  if (version === 'b2' || version === 'h') {
    const pkg = JSON.parse(picked.packageJson) as { substrat: { entry: object } };
    Object.assign(pkg.substrat.entry, { broker: 'supervised' });
    picked.packageJson = JSON.stringify(pkg);
  }
  writeFileSync(join(dir, 'package.json'), picked.packageJson);
  writeFileSync(join(dir, 'src/release.ts'), picked.release);
  // Every other package is found in this one's node_modules, further up. Its own name is not there.
  mkdirSync(join(dir, 'node_modules/@substrat-run'), { recursive: true });
  symlinkSync(join(here, '..'), join(dir, 'node_modules/@substrat-run/adapter-cloudflare'));
  symlinkSync(join(here, '../../platform-host'), join(dir, 'node_modules/@substrat-run/platform-host'));
  await emitEntry(dir);
  const { form } = await buildRelease({ ...readVerticalMeta(dir), dir, slug: 'facet-move', version: `0.0.0-${version}`, controlPlaneUrl: 'https://build.invalid', authHeader: {}, tenant: undefined });
  const modules: VerticalBundle['modules'] = [];
  for (const [name, part] of form.entries()) {
    if (typeof part === 'string' || name.startsWith('asset:')) continue;
    modules.push({ name, content: new Uint8Array(await part.arrayBuffer()), contentType: part.type });
  }
  return { manifest: JSON.parse(String(form.get('manifest'))) as DeployManifest, modules };
}

/** The four releases, built one after another: each is a wrangler build of its own. */
export async function releases(versions: readonly Version[] = ['a', 'b', 'b2', 'c']): Promise<{ of: Record<Version, Release>; remove(): void }> {
  mkdirSync(WORK, { recursive: true });
  const root = mkdtempSync(join(WORK, 'facet-move-'));
  const of = {} as Record<Version, Release>;
  for (const version of versions) of[version] = await releaseOf(version, join(root, version));
  return { of, remove: () => rmSync(root, { recursive: true, force: true }) };
}

/** The script the uploader makes of a release: its modules, its bindings and the switches it binds. */
async function script({ manifest, modules, turned }: Release & { turned?: boolean }) {
  const bundle = { entry: manifest.entry, modules };
  const taken = <T extends object>(what: string, d: T | { refuse: string }): T => {
    if ('refuse' in d) throw new Error(`the push route would refuse this release (${what}): ${d.refuse}`);
    return d;
  };
  const facet = taken('scope facet', platformScopeFacetDecision(manifest, bundle));
  const broker = platformBrokerDecision(manifest, bundle);
  const declared = {
    ...bundle,
    doClasses: manifest.doClasses,
    bindings: manifest.bindings,
    compatibilityDate: manifest.compatibilityDate,
    compatibilityFlags: manifest.compatibilityFlags ?? [],
    supplySweeper: taken('sweeper', platformSweeperDecision(manifest, bundle)).supply,
    supplyBroker: broker.supply,
    supplyBrokerFacet: taken('broker facet', platformBrokerFacetDecision(bundle, broker, facet, manifest.doClasses.includes(SUPERVISED_SCOPE_CLASS))).supply,
    supplyScopeFacet: facet.supply,
    supplyRoutesFacet: taken('routes facet', platformRoutesFacetDecision({ modules, compatibilityFlags: manifest.compatibilityFlags ?? [] } as never, facet as never)).supply,
  } as VerticalBundle;
  // The host these packages build is on no list until they are released, so it is put on one here, by its digest.
  const builds = modules.filter((m) => m.name === PLATFORM_HOST_MODULE).map((m) => ({ digest: createHash('sha256').update(m.content).digest('hex'), version: MOVED_APP_HOST_FLOOR, state: 'trusted' as const }));
  const uploaded = withPlatformEntry(turned ? await bundleOnTurned(declared, 'facet-move', { state: 'supervised', at: new Date().toISOString() as never }, builds) : declared);
  const bindings = uploaded.bindings as { type: string; name: string; class_name?: string; text?: string }[];
  const ofType = (type: string) => bindings.filter((b) => b.type === type);
  return {
    modules: uploaded.modules.map((m) => ({ type: m.contentType === TEXT_MODULE ? 'Text' : 'ESModule', path: m.name, contents: new TextDecoder().decode(m.content) })),
    modulesRoot: '/',
    compatibilityDate: uploaded.compatibilityDate ?? manifest.compatibilityDate,
    compatibilityFlags: uploaded.compatibilityFlags,
    // `OLD_SCOPE`: the objects the scopes were moved out of, which nothing binds once the script is turned.
    durableObjects: {
      OLD_SCOPE: { className: 'ScopeDO', useSQLite: true },
      ...Object.fromEntries(ofType('durable_object_namespace').map((b) => [b.name, { className: b.class_name, useSQLite: true }])),
    },
    workerLoaders: Object.fromEntries(ofType('worker_loader').map((b) => [b.name, {}])),
    bindings: {
      ...Object.fromEntries(ofType('plain_text').map((b) => [b.name, b.text])),
      ROUTER_SECRET,
      PLATFORM_SECRET,
      SUBSTRAT_VERTICAL: 'facet-move',
      SUBSTRAT_VERSION_ID: `01JTESTFACETM0VE0000000${manifest.version.slice(6).toUpperCase().padStart(3, '0')}`,
      // As the uploader binds it for an app `SCOPE_FACET_MOVE_APPS` names: only beside the supervisor's class.
      ...(manifest.doClasses.includes(SUPERVISED_SCOPE_CLASS) ? { [SCOPE_FACET_MOVE_VAR]: 'on' } : {}),
    },
  };
}

/** The app on one deployment, with its storage kept from one promote to the next. */
export async function deployment(first: Release, at: { tenant: string; scope: string }) {
  mkdirSync(WORK, { recursive: true });
  const storage = mkdtempSync(join(WORK, 'facet-move-storage-'));
  const issuer = createDevIssuer({ personas: [OWNER], issuer: ISSUER, allowedRedirectPrefixes: [`${APP}/`] });
  /** The control plane's end of a broker's ask to run what waits in a scope. Away, as it is until a test says what it does. */
  let drain: ((scope: string) => Promise<boolean>) | undefined;
  const options = async (release: Release & { turned?: boolean }) => ({
    ...(await script(release)),
    name: 'facet-move',
    // The app's lines are not this suite's to print.
    handleRuntimeStdio: (out: { resume(): void }, err: { resume(): void }) => { out.resume(); err.resume(); },
    durableObjectsPersist: join(storage, 'do'),
    r2Persist: join(storage, 'r2'),
    r2Buckets: [`ATTACHMENTS__${at.tenant}`],
    serviceBindings: {
      [SCOPE_PROMPTS_BINDING]: async (request: Request) => {
        const ask = (await request.json()) as { scopeId: string; broker?: boolean };
        if (!ask.broker || !(await drain?.(ask.scopeId))) throw new Error('the control plane is away');
        return Response.json({});
      },
    },
    // The script's requests out: the issuer, and nothing else.
    outboundService: (request: Request) => {
      if (new URL(request.url).origin !== ISSUER) throw new Error(`no network but the issuer: ${request.url}`);
      return issuer.fetch(request);
    },
  });
  const mf = new Miniflare(await options(first));
  const routed = { 'x-substrat-router': ROUTER_SECRET, 'x-substrat-tenant': at.tenant, 'x-substrat-scope': at.scope, 'x-substrat-vertical': 'facet-move', 'x-substrat-surface': 'app' };
  const json = { 'content-type': 'application/json' };
  const cookies = (r: Response) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  return {
    /** Put another version on the same script and storage. */
    promote: async (release: Release & { turned?: boolean }) => mf.setOptions(await options(release)),
    /** A call as the control plane makes it. */
    platform: (path: string, body?: unknown) =>
      mf.dispatchFetch(`${APP}${path}`, {
        headers: { ...json, [PLATFORM_SECRET_HEADER]: PLATFORM_SECRET },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      }),
    /** A call as the router hands a browser's on. */
    app: (path: string, init: RequestInit & { cookie?: string } = {}) => {
      const { cookie, ...rest } = init;
      return mf.dispatchFetch(`${APP}${path}`, { redirect: 'manual', ...rest, headers: { ...json, ...routed, ...(cookie ? { cookie } : {}) } });
    },
    /** Sign the owner in through the real round trip at the issuer: their session cookie. */
    async signIn(): Promise<string> {
      const login = await mf.dispatchFetch(`${APP}/api/auth/login`, { headers: routed, redirect: 'manual' });
      const authorize = new URL(login.headers.get('location') ?? `https://refused.invalid/${login.status}`);
      if (authorize.origin !== ISSUER) throw new Error(`login went to ${authorize.href}, not to the issuer`);
      authorize.searchParams.set('sub', OWNER.sub);
      const picked = await issuer.fetch(new Request(authorize));
      const callback = await mf.dispatchFetch(picked.headers.get('location')!, { headers: { ...routed, cookie: cookies(login) }, redirect: 'manual' });
      if (callback.status !== 302) throw new Error(`the callback answered ${callback.status}: ${await callback.text()}`);
      return cookies(callback);
    },
    issuer: { mode: 'oidc', issuer: ISSUER, clientId: 'facet-move', clientSecret: 'unchecked' },
    /** One pass of the deployment's timer, now. */
    async sweep(): Promise<unknown> {
      const sweepers = await mf.getDurableObjectNamespace('SWEEPER');
      return sweepers.get(sweepers.idFromName(SWEEPER_NAME)).sweepNow();
    },
    /** From now on the control plane answers a broker's ask: `true` where it ran something. */
    answerDrains: (run: (scope: string) => Promise<boolean>) => { drain = run; },
    /** The team's delivery broker, as the platform's own code reaches it. */
    async broker(): Promise<Broker> {
      const brokers = await mf.getDurableObjectNamespace(PLATFORM_BROKER_BINDING);
      return brokers.get(brokers.idFromName(brokerName(at.tenant, 'facet-move'))) as never;
    },
    /** Every store the objects of a class have on disk, their facets' included, and all that is in each. */
    stores(className: string): Record<string, Record<string, unknown[]>> {
      const dir = join(storage, 'do', `facet-move-${className}`);
      return Object.fromEntries(readdirSync(dir).filter((f) => !/-(wal|shm)$/.test(f)).sort().map((f) => {
        if (!f.endsWith('.sqlite')) return [f, { bytes: [readFileSync(join(dir, f)).toString('hex')] }];
        const db = new DatabaseSync(join(dir, f), { readOnly: true });
        try {
          const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[];
          return [f, Object.fromEntries(tables.map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]))];
        } finally {
          db.close();
        }
      }));
    },
    /** Wake the object a scope was moved out of, which is all a late alarm needs to do harm: what it answers, or the words it refuses with. */
    async wakeOld(scope: string): Promise<unknown> {
      const old = await mf.getDurableObjectNamespace('OLD_SCOPE');
      try {
        const answer = await old.get(old.idFromName(scope)).fetch('https://old.invalid/');
        return `${answer.status} ${await answer.text()}`;
      } catch (e) {
        return (e as Error).message;
      }
    },
    async stop(): Promise<void> {
      await mf.dispose();
      rmSync(storage, { recursive: true, force: true });
    },
  };
}
