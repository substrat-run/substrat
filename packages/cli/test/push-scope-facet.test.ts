import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  PLATFORM_BROKER_FACET_MODULE,
  PLATFORM_FEATURE_BROKER_FACET,
  PLATFORM_FEATURE_SCOPE_FACET,
  PLATFORM_FEATURES_HEADER,
  PLATFORM_ROUTES_FACET_MODULE,
  PLATFORM_SCOPE_FACET_MODULE,
  SUPERVISED_SCOPE_CLASS,
} from '@substrat-run/contracts';
import { built, pushJsUrl, vertical } from './push-harness.js';
import { assertPlaneShipsBrokerFacet, assertPlaneShipsScopeFacets, withSupervisedScopeClass } from '../src/push.js';

/**
 * Track B (#3466): a supervised entry's scope code rides the release as a Text module, packaged from
 * the versions the vertical pins, and a push asks the plane whether it uploads one before anything
 * leaves. The release is assembled by the compiled `buildRelease` (./push-harness.ts says why); the
 * vertical pins stand-ins for model-emit and adapter-cloudflare, as scope-facet.test.ts does, so the
 * packaged text carries their marks.
 */

const write = (root: string, rel: string, body: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};
const pin = (root: string, name: string, version: string, body: string) => {
  write(root, `node_modules/${name}/package.json`, JSON.stringify({ name, version, type: 'module', exports: { '.': './index.js' } }));
  write(root, `node_modules/${name}/index.js`, body);
};
const EMITTER = `export function renderScopeFacet({ provision }) {
  return "import { defineScopeFacet } from '@substrat-run/adapter-cloudflare';\\n" +
    "import { permissions } from " + JSON.stringify(provision) + ";\\n" +
    "export const ScopeFacet = defineScopeFacet(permissions.modules, {}, { permissions });\\n";
}
export function renderRoutesFacet({ routes }) {
  return "import { mountRoutes } from " + JSON.stringify(routes) + ";\\n" +
    "export const RoutesHooks = 'routes of model-emit 9.9.9-pinned';\\nexport default { fetch: mountRoutes };\\n";
}\n`;
const ADAPTER =
  `export function defineScopeFacet() { return class { static pinned = 'adapter-cloudflare 7.7.7-pinned'; }; }\n` +
  `export function definePlatformDeliveryBrokerFacet() { return class { static pinned = 'broker of adapter-cloudflare 7.7.7-pinned'; }; }\n`;

/** The harness's vertical, its provision module a `.ts` file as the facet's packaging requires. */
function deskVertical(scopes?: 'supervised' | 'new-supervised', broker = false, routesFacet = false): string {
  const dir = vertical([{ id: 'helpdesk' }]);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  write(dir, 'perms.ts', readFileSync(join(dir, 'perms.mjs'), 'utf8'));
  pkg.substrat.permissions = 'perms.ts';
  pkg.substrat.slug = 'helpdesk';
  if (scopes) pkg.substrat.entry = { scopes, ...(broker ? { broker: 'supervised' } : {}), ...(routesFacet ? { routes: 'routes.ts', routesFacet: true } : {}) };
  if (routesFacet) write(dir, 'routes.ts', "export const mountRoutes = () => 'route of the helpdesk';\n");
  write(dir, 'package.json', JSON.stringify(pkg));
  pin(dir, '@substrat-run/model-emit', '9.9.9-pinned', EMITTER);
  pin(dir, '@substrat-run/adapter-cloudflare', '7.7.7-pinned', ADAPTER);
  return dir;
}

const RUNNER = `
const [pushJs, dir] = process.argv.slice(2);
const { buildRelease } = await import(pushJs);
globalThis.fetch = async () => { throw new Error('release assembly must not call the control plane'); };
const { form } = await buildRelease({ dir, slug: 'helpdesk', version: '1.0.0', controlPlaneUrl: 'http://cp.invalid', authHeader: {}, skipLint: true });
const parts = [];
for (const [name, value] of form.entries()) {
  if (typeof value === 'string') continue;
  parts.push({ name, type: value.type, text: await value.text() });
}
process.stdout.write('\\nRELEASE ' + JSON.stringify({ manifest: JSON.parse(form.get('manifest')), parts }) + '\\n');
`;

function release(dir: string): { status: number | null; stderr: string; out?: { manifest: { digests: { manifest: string }; doClasses: string[]; bindings: { name: string }[] }; parts: { name: string; type: string; text: string }[] } } {
  const runner = join(mkdtempSync(join(tmpdir(), 'substrat-cli-facet-')), 'run.mjs');
  writeFileSync(runner, RUNNER);
  const r = spawnSync(process.execPath, [runner, pushJsUrl, dir], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '' } });
  const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('RELEASE '));
  return { status: r.status, stderr: r.stderr ?? '', ...(line ? { out: JSON.parse(line.slice('RELEASE '.length)) } : {}) };
}

const sha256 = async (bytes: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

describe.runIf(built)('a supervised entry\'s release carries its scope facet (#3466)', () => {
  it('as a Text module packaged from the vertical\'s pins, inside the bundle digest; an object-form release carries none', async () => {
    const r = release(deskVertical('supervised'));
    expect(r.status, r.stderr).toBe(0);
    const facet = r.out!.parts.find((p) => p.name === PLATFORM_SCOPE_FACET_MODULE);
    expect(facet?.type).toBe('text/plain');
    expect(facet?.text).toContain('adapter-cloudflare 7.7.7-pinned');
    // The digest is over every module part, the facet's bytes included.
    const modules = r.out!.parts.filter((p) => p.name !== 'manifest');
    const bytes = new TextEncoder().encode(modules.map((p) => p.text).join(''));
    expect(await sha256(bytes)).toMatch(new RegExp(`^${r.out!.manifest.digests.manifest}`));

    expect(r.out!.parts.map((p) => p.name)).not.toContain(PLATFORM_BROKER_FACET_MODULE);

    const plain = release(deskVertical());
    expect(plain.status, plain.stderr).toBe(0);
    expect(plain.out!.parts.map((p) => p.name)).not.toContain(PLATFORM_SCOPE_FACET_MODULE);
    expect(plain.out!.manifest.doClasses).toEqual(['ScopeDO']);
  });

  it('and a supervised broker\'s facet as a second Text module from the same pins, inside the digest, with no class of its own', async () => {
    const r = release(deskVertical('supervised', true));
    expect(r.status, r.stderr).toBe(0);
    const broker = r.out!.parts.find((p) => p.name === PLATFORM_BROKER_FACET_MODULE);
    expect(broker?.type).toBe('text/plain');
    expect(broker?.text).toContain('broker of adapter-cloudflare 7.7.7-pinned');
    expect(broker?.text).toMatch(/\bBrokerFacet\b/);
    const modules = r.out!.parts.filter((p) => p.name !== 'manifest');
    expect(await sha256(new TextEncoder().encode(modules.map((p) => p.text).join('')))).toMatch(new RegExp(`^${r.out!.manifest.digests.manifest}`));
    // The platform supplies the broker's class and binding; the release declares none.
    expect(r.out!.manifest.doClasses).toEqual(['ScopeDO']);
  });

  it('and an app\'s routes facet as a Text module from the same pins, inside the digest (25d A)', async () => {
    const r = release(deskVertical('supervised', false, true));
    expect(r.status, r.stderr).toBe(0);
    const routes = r.out!.parts.find((p) => p.name === PLATFORM_ROUTES_FACET_MODULE);
    expect(routes?.type).toBe('text/plain');
    expect(routes?.text).toContain('routes of model-emit 9.9.9-pinned');
    expect(routes?.text).toContain('route of the helpdesk');
    const modules = r.out!.parts.filter((p) => p.name !== 'manifest');
    expect(await sha256(new TextEncoder().encode(modules.map((p) => p.text).join('')))).toMatch(new RegExp(`^${r.out!.manifest.digests.manifest}`));
    expect(release(deskVertical('supervised')).out!.parts.map((p) => p.name)).not.toContain(PLATFORM_ROUTES_FACET_MODULE);
  });

  it('and, where only new scopes are supervised, the second scope class and its binding beside the app\'s own', () => {
    const r = release(deskVertical('new-supervised'));
    expect(r.status, r.stderr).toBe(0);
    expect(r.out!.parts.map((p) => p.name)).toContain(PLATFORM_SCOPE_FACET_MODULE);
    expect(r.out!.manifest.doClasses).toEqual(['ScopeDO', SUPERVISED_SCOPE_CLASS]);
    expect(r.out!.manifest.bindings.map((b) => b.name)).toEqual(['SCOPE', 'SCOPE_SUPERVISED']);

    // The declaration is the one place an app says so: a store of its own under those names is refused.
    const cfg = { durable_objects: { bindings: [{ name: 'SCOPE_SUPERVISED', class_name: 'Mine' }] } };
    expect(() => withSupervisedScopeClass(deskVertical('new-supervised'), cfg)).toThrow(/declares by itself/);
    expect(withSupervisedScopeClass(deskVertical('supervised'), cfg)).toBe(cfg);
  });
});

describe('a push asks the plane whether it ships the facet (#3466)', () => {
  const orig = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = orig;
  });
  const plane = (features: string | null) => {
    globalThis.fetch = (async () =>
      new Response('[]', { status: 200, headers: features === null ? {} : { [PLATFORM_FEATURES_HEADER]: features } })) as typeof fetch;
  };
  const opts = { controlPlaneUrl: 'http://cp.test', authHeader: {}, slug: 'helpdesk' };

  it('refuses before upload when the plane is silent or lists other features, and passes when it lists it', async () => {
    plane(null);
    await expect(assertPlaneShipsScopeFacets(opts)).rejects.toThrow(
      new RegExp(`does not say it ships a supervised scope's facet for 'helpdesk' \\(no '${PLATFORM_FEATURE_SCOPE_FACET}'[^]*Remove substrat\\.entry\\.scopes[^]*operator to open it for this app \\(SCOPE_FACETS\\)`),
    );
    plane('scope-sweeper, source-builds');
    await expect(assertPlaneShipsScopeFacets(opts)).rejects.toThrow(/does not say it ships/);
    plane(`scope-sweeper, ${PLATFORM_FEATURE_SCOPE_FACET}`);
    await expect(assertPlaneShipsScopeFacets(opts)).resolves.toBeUndefined();
  });

  it('and, for a supervised broker, whether it ships the broker\'s facet: a plane listing only the scope\'s refuses', async () => {
    plane(`scope-sweeper, ${PLATFORM_FEATURE_SCOPE_FACET}`);
    await expect(assertPlaneShipsBrokerFacet(opts)).rejects.toThrow(
      new RegExp(`does not say it ships a supervised broker's facet for 'helpdesk' \\(no '${PLATFORM_FEATURE_BROKER_FACET}'[^]*Remove substrat\\.entry\\.broker[^]*operator to open it for this app \\(BROKER_FACETS\\)`),
    );
    // An app on the platform's host has to declare its broker, so it is never told to take that out.
    const dir = mkdtempSync(join(tmpdir(), 'broker-on-host-'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ substrat: { entry: { broker: 'supervised', platformHost: true } } }));
    const said = await assertPlaneShipsBrokerFacet({ ...opts, dir }).then(() => '', (e: Error) => e.message);
    rmSync(dir, { recursive: true, force: true });
    expect(said).toMatch(/Ask the platform's operator to open it for this app \(BROKER_FACETS\), or remove substrat\.entry\.platformHost/);
    expect(said).not.toContain('emove substrat.entry.broker');
    plane(`${PLATFORM_FEATURE_SCOPE_FACET},${PLATFORM_FEATURE_BROKER_FACET}`);
    await expect(assertPlaneShipsBrokerFacet(opts)).resolves.toBeUndefined();
  });
});
