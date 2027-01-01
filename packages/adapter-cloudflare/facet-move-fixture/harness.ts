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
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLATFORM_SECRET_HEADER, SCOPE_FACET_MOVE_VAR, SUPERVISED_SCOPE_CLASS, type DeployManifest } from '@substrat-run/contracts';
import { emitEntry } from '../../cli/dist/entry.js';
import { buildRelease, readVerticalMeta } from '../../cli/dist/push.js';
import { platformBrokerDecision, platformScopeFacetDecision, platformSweeperDecision, TEXT_MODULE, withPlatformEntry } from '../../control-plane-api/dist/platform-entry.js';
import type { VerticalBundle } from '../../control-plane-api/dist/deploy.js';
import { createDevIssuer } from '../../dev-issuer/dist/index.js';
import { pick } from '../../../examples/facet-move/pick-version.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, '../../../examples/facet-move');
const WORK = join(here, '../.workerd-uploaded');

export type Version = 'a' | 'b' | 'b2' | 'c';
export const PLATFORM_SECRET = 'test-platform-secret';
const ROUTER_SECRET = 'test-router-secret';
const APP = 'https://facet-move.test';
/** The adapter's `SCOPE_SWEEPER_NAME`, whose module imports `cloudflare:workers` and so loads in no node suite. */
const SWEEPER_NAME = 'scope-sweeper';
const ISSUER = 'https://issuer.test';
export const OWNER = { sub: 'dev|owner', name: 'Olle Owner', email: 'owner@example.test' };

/** What this suite uses of Miniflare. Control-plane-api declares it, for its own suites that start workerd; this package does not. */
interface Runtime {
  dispatchFetch(url: string, init?: RequestInit): Promise<Response>;
  setOptions(options: object): Promise<void>;
  getDurableObjectNamespace(binding: string): Promise<{ idFromName(name: string): unknown; get(id: unknown): { sweepNow(): Promise<unknown> } }>;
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
  const picked = pick(version, read('package.json'), read('src/release.ts'));
  writeFileSync(join(dir, 'package.json'), picked.packageJson);
  writeFileSync(join(dir, 'src/release.ts'), picked.release);
  // Every other package is found in this one's node_modules, further up. Its own name is not there.
  mkdirSync(join(dir, 'node_modules/@substrat-run'), { recursive: true });
  symlinkSync(join(here, '..'), join(dir, 'node_modules/@substrat-run/adapter-cloudflare'));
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
export async function releases(): Promise<{ of: Record<Version, Release>; remove(): void }> {
  mkdirSync(WORK, { recursive: true });
  const root = mkdtempSync(join(WORK, 'facet-move-'));
  const of = {} as Record<Version, Release>;
  for (const version of ['a', 'b', 'b2', 'c'] as const) of[version] = await releaseOf(version, join(root, version));
  return { of, remove: () => rmSync(root, { recursive: true, force: true }) };
}

/** The script the uploader makes of a release: its modules, its bindings and the switches it binds. */
function script({ manifest, modules }: Release) {
  const bundle = { entry: manifest.entry, modules };
  const taken = <T extends object>(what: string, d: T | { refuse: string }): T => {
    if ('refuse' in d) throw new Error(`the push route would refuse this release (${what}): ${d.refuse}`);
    return d;
  };
  const uploaded = withPlatformEntry({
    ...bundle,
    doClasses: manifest.doClasses,
    bindings: manifest.bindings,
    compatibilityDate: manifest.compatibilityDate,
    compatibilityFlags: manifest.compatibilityFlags ?? [],
    supplySweeper: taken('sweeper', platformSweeperDecision(manifest, bundle)).supply,
    supplyBroker: platformBrokerDecision(manifest, bundle).supply,
    supplyScopeFacet: taken('scope facet', platformScopeFacetDecision(manifest, bundle)).supply,
  } as VerticalBundle);
  const bindings = uploaded.bindings as { type: string; name: string; class_name?: string; text?: string }[];
  const ofType = (type: string) => bindings.filter((b) => b.type === type);
  return {
    modules: uploaded.modules.map((m) => ({ type: m.contentType === TEXT_MODULE ? 'Text' : 'ESModule', path: m.name, contents: new TextDecoder().decode(m.content) })),
    modulesRoot: '/',
    compatibilityDate: uploaded.compatibilityDate ?? manifest.compatibilityDate,
    compatibilityFlags: uploaded.compatibilityFlags,
    durableObjects: Object.fromEntries(ofType('durable_object_namespace').map((b) => [b.name, { className: b.class_name, useSQLite: true }])),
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
  const options = (release: Release) => ({
    ...script(release),
    name: 'facet-move',
    // The app's lines are not this suite's to print.
    handleRuntimeStdio: () => {},
    durableObjectsPersist: join(storage, 'do'),
    r2Persist: join(storage, 'r2'),
    r2Buckets: [`ATTACHMENTS__${at.tenant}`],
    // The script's requests out: the issuer, and nothing else.
    outboundService: (request: Request) => {
      if (new URL(request.url).origin !== ISSUER) throw new Error(`no network but the issuer: ${request.url}`);
      return issuer.fetch(request);
    },
  });
  const mf = new Miniflare(options(first));
  const routed = { 'x-substrat-router': ROUTER_SECRET, 'x-substrat-tenant': at.tenant, 'x-substrat-scope': at.scope, 'x-substrat-vertical': 'facet-move', 'x-substrat-surface': 'app' };
  const json = { 'content-type': 'application/json' };
  const cookies = (r: Response) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  return {
    /** Put another version on the same script and storage. */
    promote: (release: Release) => mf.setOptions(options(release)),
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
    async stop(): Promise<void> {
      await mf.dispose();
      rmSync(storage, { recursive: true, force: true });
    },
  };
}
