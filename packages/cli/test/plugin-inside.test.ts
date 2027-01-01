import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PLATFORM_FEATURE_PLUGIN_INSIDE, PLATFORM_FEATURES_HEADER, PLATFORM_PLUGIN_FACET_MODULE, PLATFORM_PLUGIN_FACTS_MODULE } from '@substrat-run/contracts';
import { assertPlaneTakesPluginInside, declaredPluginInside } from '../src/plugin-inside.js';
import { built, pushJsUrl, vertical } from './push-harness.js';

/**
 * D-84: a plugin that may run inside its host carries its packaged module and its facts in the one release it has.
 * Assembled by the compiled `buildRelease` (./push-harness.ts says why), over stand-ins for the packages the app
 * pins, so what is packaged and the protocol it states carry the app's versions and never this CLI's.
 */
const write = (root: string, rel: string, body: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};
const pin = (root: string, name: string, body: string) => {
  write(root, `node_modules/${name}/package.json`, JSON.stringify({ name, version: '9.9.9', type: 'module', exports: { '.': './index.js' } }));
  write(root, `node_modules/${name}/index.js`, body);
};
const EMITTER = `export const renderScopeFacet = ({ provision }) =>
  "import { defineScopeFacet } from '@substrat-run/adapter-cloudflare';\\nimport { permissions } from " + JSON.stringify(provision) + ";\\n" +
  "export const ScopeFacet = defineScopeFacet(permissions);\\n";\n`;

interface Notes { plugin?: unknown; contracts?: string; rolesFromMaster?: string; more?: string }
function notes({ plugin, contracts = 'export const PLUGIN_FACET_PROTOCOL = 1;', rolesFromMaster = "(r) => r.includes('member') ? ['writer'] : []", more = '' }: Notes): string {
  const dir = vertical([{ id: 'notes' }]);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const surface = JSON.parse(readFileSync(join(dir, 'perms.mjs'), 'utf8').replace(/^export const permissions = /, '').replace(/;\n$/, ''));
  surface.roles = [{ key: 'writer', permissions: ['notes:read'], source: 'vertical' }];
  write(dir, 'perms.ts', `${more}\nexport const permissions = ${JSON.stringify(surface)};\nexport const rolesFromMaster = ${rolesFromMaster};\n`.replace('(r) =>', '(r: string[]) =>'));
  Object.assign(pkg.substrat, { permissions: 'perms.ts', slug: 'notes', ...(plugin !== undefined ? { plugin } : {}) });
  write(dir, 'package.json', JSON.stringify(pkg));
  const person = { operations: { resolve: { input: { type: 'object' }, output: { type: 'object' } } } };
  write(dir, 'model.json', JSON.stringify({ entities: {}, plugin: true, uses: { '@substrat/identity.person@1': person } }));
  pin(dir, '@substrat-run/model-emit', EMITTER);
  pin(dir, '@substrat-run/adapter-cloudflare', `export const defineScopeFacet = (p) => class { static of = ['adapter the app pins', p]; };\n`);
  pin(dir, '@substrat-run/contracts', `${contracts}\n`);
  return dir;
}
const INSIDE = { inside: true, roles: { member: ['writer'] } };

const RUNNER = `
const [pushJs, dir] = process.argv.slice(2);
const { buildRelease } = await import(pushJs);
const { form } = await buildRelease({ dir, slug: 'notes', version: '1.0.0', controlPlaneUrl: 'http://cp.invalid', authHeader: {}, skipLint: true });
const parts = [];
for (const [name, value] of form.entries()) if (typeof value !== 'string') parts.push({ name, type: value.type, text: await value.text() });
process.stdout.write('\\nRELEASE ' + JSON.stringify({ manifest: JSON.parse(form.get('manifest')), parts }) + '\\n');
`;
function release(dir: string): { stderr: string; out?: { manifest: { digests: { manifest: string } }; parts: { name: string; type: string; text: string }[] } } {
  const runner = join(mkdtempSync(join(tmpdir(), 'substrat-cli-plugin-')), 'run.mjs');
  writeFileSync(runner, RUNNER);
  const r = spawnSync(process.execPath, [runner, pushJsUrl, dir], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '' } });
  const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('RELEASE '));
  return { stderr: r.stderr ?? '', ...(line ? { out: JSON.parse(line.slice('RELEASE '.length)) } : {}) };
}
const sha256 = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');

describe.runIf(built)('the release of a plugin that may run inside its host', () => {
  it('carries the packaged module and its facts as Text modules inside its digest, and is otherwise the release it was', async () => {
    const { out, stderr } = release(notes({ plugin: INSIDE }));
    expect(out, stderr).toBeDefined();
    const [facet, facts] = [PLATFORM_PLUGIN_FACET_MODULE, PLATFORM_PLUGIN_FACTS_MODULE].map((name) => out!.parts.find((p) => p.name === name)!);
    expect([facet!.type, facts!.type]).toEqual(['text/plain', 'text/plain']);
    expect(facet!.text).toContain('adapter the app pins');
    expect(JSON.parse(facts!.text)).toEqual({
      protocol: 1, plugin: 'notes', version: '1.0.0', roles: [{ key: 'writer', permissions: ['notes:read'], source: 'vertical' }], offers: [], hostRoles: { member: ['writer'] },
    });
    const own = out!.parts.filter((p) => p.name !== 'manifest');
    expect(await sha256(own.map((p) => p.text).join(''))).toMatch(new RegExp(`^${out!.manifest.digests.manifest}`));

    const plain = release(notes({})).out!;
    const { digests: _with, ...manifest } = out!.manifest;
    const { digests: _without, ...before } = plain.manifest;
    expect(manifest).toEqual(before);
    expect(own.filter((p) => p !== facet && p !== facts)).toEqual(plain.parts.filter((p) => p.name !== 'manifest'));
  });

  it('is refused where the app\'s own door maps a role otherwise, and where the packages it pins know no plugin inside a host', () => {
    const { out, stderr } = release(notes({ plugin: INSIDE, rolesFromMaster: "(r) => r.length ? ['writer', 'owner'] : []", contracts: 'export {};' }));
    expect(out).toBeUndefined();
    expect(stderr).toMatch(/for the host's roles \[member\], substrat\.plugin\.roles gives \[writer\] and perms\.ts's rolesFromMaster gives \["writer","owner"\]/);
    expect(stderr).toMatch(/adapter-cloudflare it pins predates plugins inside a host app/);
  });

  it('is refused where its own code reads a profile, and by the judge the control plane shares', () => {
    const { out, stderr } = release(notes({
      plugin: INSIDE, contracts: 'export const PLUGIN_FACET_PROTOCOL = 2;', more: 'export const whoIs = (ctx: any) => ctx.personProfile("p");',
    }));
    expect(out).toBeUndefined();
    expect(stderr).toMatch(/packaged for plugin protocol 2[^]*perms\.ts reads a person's profile/);
  });
});

describe('before anything is uploaded', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a declaration it cannot read is refused with the one to write', () => {
    expect(declaredPluginInside(notes({}))).toBeNull();
    expect(() => declaredPluginInside(notes({ plugin: { inside: true } }))).toThrow(/substrat\.plugin\.roles:[^]*Write: "plugin"/);
  });

  it('a plane that does not say it takes one is refused', async () => {
    const plane = (features: string) => vi.stubGlobal('fetch', async () => new Response('[]', { headers: { [PLATFORM_FEATURES_HEADER]: features } }));
    const opts = { controlPlaneUrl: 'http://cp.test', authHeader: {}, slug: 'notes' };
    plane('scope-sweeper');
    await expect(assertPlaneTakesPluginInside(opts)).rejects.toThrow(/does not say it takes one[^]*Remove substrat\.plugin/);
    plane(`scope-sweeper,${PLATFORM_FEATURE_PLUGIN_INSIDE}`);
    await expect(assertPlaneTakesPluginInside(opts)).resolves.toBeUndefined();
  });
});
