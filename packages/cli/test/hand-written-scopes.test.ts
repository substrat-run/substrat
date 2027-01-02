import { afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  PLATFORM_FEATURE_HAND_WRITTEN_SCOPES,
  PLATFORM_FEATURE_SCOPE_FACET,
  PLATFORM_FEATURES_HEADER,
  PLATFORM_SCOPE_FACET_MODULE,
} from '@substrat-run/contracts';
import { assertGeneratedEntryCurrent, assertScopesDeployable, entryVerdict } from '../src/entry.js';
import { handWrittenScopesProblems } from '../src/hand-written-entry.js';
import { assertPlaneShipsScopeFacets, withSupervisedScopeClass } from '../src/push.js';
import { installFakeWrangler } from './fake-wrangler.js';
import { built, pushCheck, pushJsUrl, pushTo, vertical } from './push-harness.js';

/**
 * Track B (#3466): an app that keeps its own `src/worker.ts`, a data class of its own included, ships both
 * scope forms with `substrat.handWrittenEntry`. Its release is assembled by the compiled `buildRelease`
 * (./push-harness.ts says why) with a wrangler that bundles the entry for real, so the built module's
 * exports are the entry's.
 */

const write = (root: string, rel: string, body: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};
const pin = (root: string, name: string, body: string) => {
  write(root, `node_modules/${name}/package.json`, JSON.stringify({ name, version: '1.0.0', type: 'module', exports: { '.': './index.js' } }));
  write(root, `node_modules/${name}/index.js`, body);
};
const EMITTER = `export const renderScopeFacet = ({ provision }) =>
  "import { defineScopeFacet } from '@substrat-run/adapter-cloudflare';\\n" +
  "import { MODULES, permissions } from " + JSON.stringify(provision) + ";\\n" +
  "export const ScopeFacet = defineScopeFacet(MODULES, {}, { permissions });\\n";\n`;
const ADAPTER = `export const defineScopeDO = () => class {};
export const defineScopeFacet = () => class { static pinned = 'the facet class'; };
export const defineScopeSupervisorDO = () => class {};
export const scopeFacetCodeFrom = () => null;
export const supervisedScopesFrom = () => ({});
export class CloudflareScopeHost { constructor(options) { this.options = options; } }\n`;

const SCOPE = 'export const ScopeDO = defineScopeDO(MODULES, {}, { permissions });';
const SUPERVISOR = "export const SupervisedScopeDO = defineScopeSupervisorDO({ code: scopeFacetCodeFrom, app: 'helpdesk' });";
const HOST = 'new CloudflareScopeHost({ scope: env.SCOPE, permissions, ...supervisedScopesFrom(env) })';
const WORKER = `import { CloudflareScopeHost, defineScopeDO, defineScopeSupervisorDO, scopeFacetCodeFrom, supervisedScopesFrom } from '@substrat-run/adapter-cloudflare';
import { MODULES, permissions } from './provision.js';
interface Env { SCOPE: unknown }
${SCOPE}
${SUPERVISOR}
export class CallLogDO { own() { return 'the app keeps this class'; } }
const hostFor = (env: Env) => ${HOST};
export default { fetch: (_req: Request, env: Env) => hostFor(env) };
`;
const WRANGLER = `
const args = process.argv.slice(2);
const out = args[args.indexOf('--outdir') + 1];
require(${JSON.stringify(createRequire(import.meta.url).resolve('esbuild'))}).buildSync({
  entryPoints: ['src/worker.ts'], outfile: require('node:path').join(out, 'worker.js'), bundle: true, format: 'esm', minify: args.includes('--minify'),
});
`;

/** Null: the app does not opt in. */
type Declared = Record<string, unknown> | null;
const OPT_IN = { scopes: 'new-supervised' };

/** The app: two stores of its own config, an entry of its own, and the opt-in when `declared` says so. */
function desk(declared: Declared = OPT_IN, files: Record<string, string> = {}, substrat: Record<string, unknown> = {}): string {
  const dir = vertical([{ id: 'helpdesk' }], [{ binding: 'SCOPE', class: 'ScopeDO' }, { binding: 'CALLS', class: 'CallLogDO' }]);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  Object.assign(pkg.substrat, { permissions: 'src/provision.ts', slug: 'helpdesk', ...(declared ? { handWrittenEntry: declared } : {}), ...substrat });
  write(dir, 'package.json', JSON.stringify(pkg));
  write(dir, 'src/provision.ts', `${readFileSync(join(dir, 'perms.mjs'), 'utf8')}export const MODULES = permissions.modules;\n`);
  write(dir, 'src/worker.ts', WORKER);
  for (const [file, body] of Object.entries(files)) write(dir, file, body);
  pin(dir, '@substrat-run/model-emit', EMITTER);
  pin(dir, '@substrat-run/adapter-cloudflare', ADAPTER);
  installFakeWrangler(dir, WRANGLER);
  return dir;
}
/** The app's entry, loading `src/jobs.ts` beside the documented host, with this in it. */
const jobs = (body: string, more: Record<string, string> = {}) => ({
  ...changed('const hostFor', "import './jobs.js';\nconst hostFor"), 'src/jobs.ts': body, ...more,
});
const FROM_ADAPTER = "from '@substrat-run/adapter-cloudflare';";
/** The app's entry with one part changed. */
const changed = (from: string, to: string) => {
  expect(WORKER).toContain(from);
  return { 'src/worker.ts': WORKER.replace(from, to) };
};

const RUNNER = `
const [pushJs, dir] = process.argv.slice(2);
const { buildRelease } = await import(pushJs);
const { form } = await buildRelease({ dir, slug: 'helpdesk', version: '1.0.0', controlPlaneUrl: 'http://cp.invalid', authHeader: {}, skipLint: true });
const parts = {};
for (const [name, value] of form.entries()) if (typeof value !== 'string') parts[name] = await value.text();
process.stdout.write('\\nRELEASE ' + JSON.stringify({ manifest: JSON.parse(form.get('manifest')), parts }) + '\\n');
`;
interface Release { manifest: { doClasses: string[]; bindings: { name: string; class_name?: string }[]; digests: { manifest: string } }; parts: Record<string, string> }
function release(dir: string): { stderr: string; out?: Release } {
  const runner = join(mkdtempSync(join(tmpdir(), 'substrat-cli-hand-')), 'run.mjs');
  writeFileSync(runner, RUNNER);
  const r = spawnSync(process.execPath, [runner, pushJsUrl, dir], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '' } });
  const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('RELEASE '));
  return { stderr: r.stderr ?? '', ...(line ? { out: JSON.parse(line.slice('RELEASE '.length)) } : {}) };
}

describe.runIf(built)('a release of an app whose entry is written by hand', () => {
  it('carries both scope classes and the facet beside the app\'s own class, and only where the app opts in', () => {
    const both = release(desk());
    expect(both.out, both.stderr).toBeDefined();
    expect(both.out!.manifest.doClasses).toEqual(['ScopeDO', 'CallLogDO', 'SupervisedScopeDO']);
    expect(both.out!.manifest.bindings.map((b) => [b.name, b.class_name])).toEqual([['SCOPE', 'ScopeDO'], ['CALLS', 'CallLogDO'], ['SCOPE_SUPERVISED', 'SupervisedScopeDO']]);
    expect(both.out!.parts[PLATFORM_SCOPE_FACET_MODULE]).toContain('the facet class');

    // The same source with no opt-in: the worker's own bytes, and nothing of the second form.
    const plain = release(desk(null));
    expect(plain.out, plain.stderr).toBeDefined();
    expect(Object.keys(plain.out!.parts)).toEqual(['worker.js']);
    expect(plain.out!.parts['worker.js']).toBe(both.out!.parts['worker.js']);
    expect(plain.out!.manifest.doClasses).toEqual(['ScopeDO', 'CallLogDO']);
    expect(plain.out!.manifest.bindings.map((b) => b.name)).toEqual(['SCOPE', 'CALLS']);
  });

  it('is refused when the built module drops a class the source exports', () => {
    const dir = desk();
    // A build of the app's own that writes another module than the source says.
    installFakeWrangler(dir, WRANGLER.replace("entryPoints: ['src/worker.ts']", "stdin: { contents: 'export class ScopeDO {}; export default {};' }"));
    const r = release(dir);
    expect(r.out).toBeUndefined();
    expect(r.stderr).toContain('the built worker does not export SupervisedScopeDO');
  });
});

describe('what the entry has to say for both forms to be in the release', () => {
  it('takes the documented spelling, and the same parts kept in modules of their own', () => {
    expect(handWrittenScopesProblems(desk())).toEqual([]);
    const split = desk(OPT_IN, {
      'src/worker.ts': "export { ScopeDO, SupervisedScopeDO } from './scopes.js';\nimport { hostFor } from './host.js';\nexport default { fetch: hostFor };\n",
      'src/modules.ts': 'export const MODULES = [];\n',
      'src/provision.ts': "export { MODULES } from './modules.js';\nexport const permissions = { modules: [] } as const;\n",
      'src/scopes.ts':
        "import { defineScopeDO, defineScopeSupervisorDO, scopeFacetCodeFrom } from '@substrat-run/adapter-cloudflare';\n" +
        "import { MODULES as APP } from './modules.js';\nimport { permissions } from './provision.js';\nconst APP_SLUG = 'helpdesk';\n" +
        'export const ScopeDO: unknown = defineScopeDO(APP, {}, { permissions }) as unknown;\n' +
        'const Supervised = defineScopeSupervisorDO({ app: APP_SLUG, code: scopeFacetCodeFrom });\nexport { Supervised as SupervisedScopeDO };\n',
      'src/host.ts':
        "import { CloudflareScopeHost as Host, supervisedScopesFrom } from '@substrat-run/adapter-cloudflare';\n" +
        'export const hostFor = (_r: Request, env: { SCOPE: never }) => new Host({ ...supervisedScopesFrom(env), scope: env.SCOPE });\n',
    });
    expect(handWrittenScopesProblems(split)).toEqual([]);
  });

  it.each<[string, Record<string, string>, RegExp]>([
    ['the scope class has operations of its own', changed('(MODULES, {}, {', '(MODULES, { extra }, {'), /given operations of its own[^]*move them into a module/],
    ['it takes a profile read, which a facet has not', changed('{ permissions });', '{ permissions, personProfiles: read });'), /nothing else[^]*personProfiles/],
    ['it takes no permissions, which the facet does', changed('{}, { permissions });', '{});'), /a missing permissions would start to/],
    ['its permissions are not the provision module\'s', changed('{}, { permissions });', '{}, { permissions: { modules: [] } });'), /is not given `\{ permissions \}`/],
    ['it runs modules the facet does not', changed('defineScopeDO(MODULES,', 'defineScopeDO([...MODULES, extra],'), /not built from the MODULES src\/provision\.ts exports/],
    ['it runs another file\'s MODULES', { ...changed("import { MODULES, permissions } from './provision.js';", "import { permissions } from './provision.js';\nimport { MODULES } from './other.js';"), 'src/other.ts': 'export const MODULES = [];\n' }, /not built from the MODULES/],
    ['it is a class of its own over the platform\'s', changed(SCOPE, 'export class ScopeDO extends defineScopeDO(MODULES, {}, { permissions }) { more() {} }'), /is not `defineScopeDO\(…\)`[^]*itself/],
    ['the supervisor class is not exported', changed(SUPERVISOR, ''), /exports no SupervisedScopeDO/],
    ['the supervisor is another app\'s', changed("app: 'helpdesk'", "app: 'todo'"), /not the platform's supervisor over this app's facet[^]*app: 'helpdesk'/],
    ['the supervisor loads other code', changed('code: scopeFacetCodeFrom', 'code: () => mine'), /not the platform's supervisor/],
    ['the host is told of one class', changed(', ...supervisedScopesFrom(env)', ''), /CloudflareScopeHost at src\/worker\.ts:7 is not told/],
    ['the host undoes what it is told', changed('...supervisedScopesFrom(env)', '...supervisedScopesFrom(env), supervisedScope: undefined'), /is not told/],
    ['a second host, in another file, is told of one class', jobs(`import { CloudflareScopeHost } ${FROM_ADAPTER}\nexport const jobs = (env: any) => new CloudflareScopeHost({ scope: env.SCOPE });\n`), /src\/jobs\.ts:2 is not told/],
    ['a host is built through the whole adapter under one name', jobs(`import * as cf ${FROM_ADAPTER}\nexport const jobs = (env: any) => new cf.CloudflareScopeHost({ scope: env.SCOPE });\n`), /src\/jobs\.ts:1 takes all of [^]*under another name/],
    ['it is taken from the adapter as it runs', jobs("export const jobs = async (env: any) => { const { CloudflareScopeHost } = await import('@substrat-run/adapter-cloudflare'); return new CloudflareScopeHost({ scope: env.SCOPE }); };\n"), /src\/jobs\.ts:1 takes all of/],
    ['it is extended', jobs(`import { CloudflareScopeHost } ${FROM_ADAPTER}\nexport class Mine extends CloudflareScopeHost {}\n`), /src\/jobs\.ts:2 uses CloudflareScopeHost for something other than/],
    ['it is given another name', jobs(`import { CloudflareScopeHost } ${FROM_ADAPTER}\nconst Host = CloudflareScopeHost;\nexport const jobs = (env: any) => new Host({ scope: env.SCOPE });\n`), /src\/jobs\.ts:2 uses CloudflareScopeHost for something other than/],
    ['a file of the app\'s hands on all of the adapter', jobs("import { CloudflareScopeHost } from './cf.js';\nexport const jobs = (env: any) => new CloudflareScopeHost({ scope: env.SCOPE });\n", { 'src/cf.ts': `export * ${FROM_ADAPTER}\n` }), /src\/cf\.ts:1 takes all of [^]*to hand it on/],
    ['a file of the app\'s hands on the host class', jobs("import * as cf from './cf.js';\nexport const jobs = (env: any) => new cf.Host({ scope: env.SCOPE });\n", { 'src/cf.ts': `export { CloudflareScopeHost as Host } ${FROM_ADAPTER}\n` }), /src\/cf\.ts:1 takes CloudflareScopeHost to hand it on/],
    ['a file of the app\'s is loaded by a path alias', jobs("export { jobs } from '@/host';\n"), /src\/jobs\.ts:1 imports '@\/host', which is neither[^]*by its relative path/],
    ['a module is loaded by a name made as it runs', jobs('export const jobs = (name: string) => import(name);\n'), /src\/jobs\.ts:1 loads a module by import\(\) whose name/],
    ['a file of the app\'s is CommonJS', jobs("import './old.cjs';\n", { 'src/old.cjs': 'module.exports = {};\n' }), /src\/jobs\.ts:1 loads '\.\/old\.cjs' in a form this does not follow/],
    ['a file does not parse', jobs('const = ;\n'), /src\/jobs\.ts could not be read/],
    ['the second class is looked for in another object than env', changed('supervisedScopesFrom(env)', 'supervisedScopesFrom({ SCOPE: env.SCOPE })'), /is not told/],
    ['the two come from different envs', changed('supervisedScopesFrom(env)', 'supervisedScopesFrom(other.env)'), /is not told/],
    ['the host is given another namespace', changed('scope: env.SCOPE', 'scope: env.OTHER'), /is not told/],
    ['a later spread can undo what the host is told', changed('...supervisedScopesFrom(env)', '...supervisedScopesFrom(env), ...more'), /is not told/],
    ['a spread after the namespace can replace it', changed('permissions, ...supervisedScopesFrom(env)', '...more, ...supervisedScopesFrom(env)'), /is not told/],
    ['the scope class is built by a function of the app\'s with that name', { ...changed('defineScopeDO, ', ''), 'src/worker.ts': WORKER.replace('defineScopeDO, ', '').replace(SCOPE, `const defineScopeDO = (..._: unknown[]) => class {};\n${SCOPE}`) }, /is not `defineScopeDO\(…\)`[^]*itself/],
    ['no host is found', changed(HOST, 'elsewhere(env)'), /build no CloudflareScopeHost/],
    ['the provision module exports no MODULES', { 'src/provision.ts': 'export const permissions = { modules: [] };\n' }, /src\/provision\.ts exports no MODULES/],
  ])('is refused, with the remedy, when %s', (_name, files, message) => {
    const problems = handWrittenScopesProblems(desk(OPT_IN, files));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(message);
    expect(problems[0]).toContain('Remedy: ');
  });

  it('takes an env reached another way, a spread before the two, and the host class as a type', () => {
    const files = jobs(
      `import { CloudflareScopeHost, supervisedScopesFrom } ${FROM_ADAPTER}\nimport type { Later } from '@/types';\nimport { AsyncLocalStorage } from 'node:async_hooks';\n` +
        "import { env as ambient } from 'cloudflare:workers';\nimport { MODULES } from '@substrat-run/engine-x';\n" +
        'export class Jobs { env: any; host?: CloudflareScopeHost; kind?: typeof CloudflareScopeHost;\n' +
        '  build(common: object): CloudflareScopeHost { return new CloudflareScopeHost({ ...common, scope: this.env.SCOPE as never, ...supervisedScopesFrom(this.env) }); } }\n' +
        "export type { CloudflareScopeHost };\nexport const lazy = () => import('./lazy.js');\n",
      { 'src/lazy.ts': 'export const at = { CloudflareScopeHost: 1 };\n' },
    );
    const dir = desk(OPT_IN, files);
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    write(dir, 'package.json', JSON.stringify({ ...pkg, devDependencies: { ...pkg.devDependencies, '@substrat-run/engine-x': '*' } }));
    expect(handWrittenScopesProblems(dir)).toEqual([]);
  });

  it('is refused, with the remedy, when the app has no slug to name the isolate by', () => {
    expect(handWrittenScopesProblems(desk(OPT_IN, {}, { slug: undefined }))).toEqual([expect.stringMatching(/declares no substrat\.slug[^]*Remedy: declare it/)]);
  });

  it('and when the deploy config keeps the scope class under another name, or binds the second one itself', () => {
    const dir = desk();
    const cfg = (name: string, class_name: string) => ({ main: 'src/worker.ts', durable_objects: { bindings: [{ name, class_name }] } });
    expect(handWrittenScopesProblems(dir, cfg('SCOPE', 'ScopeDO'))).toEqual([]);
    expect(handWrittenScopesProblems(dir, cfg('SCOPES', 'ScopeDO')).join()).toContain('does not bind ScopeDO as SCOPE');
    expect(() => withSupervisedScopeClass(dir, cfg('SCOPE_SUPERVISED', 'Mine'))).toThrow(/substrat\.handWrittenEntry\.scopes: "new-supervised" declares by itself/);
  });
});

describe('the declaration, before anything is built or uploaded', () => {
  const on = { scopeFacets: true };

  it.each<[string, Declared, Record<string, unknown>, RegExp]>([
    ['beside substrat.entry', OPT_IN, { entry: { out: 'src/worker.generated.ts' } }, /declares both substrat\.entry and substrat\.handWrittenEntry/],
    ['with a broker', { ...OPT_IN, broker: 'supervised' }, {}, /holds `broker`, and `scopes` is the only key/],
    ['with routesFacet and platformHost', { ...OPT_IN, routesFacet: true, platformHost: true }, {}, /holds `routesFacet`, `platformHost`/],
    ['as "supervised", for an app that has scopes', { scopes: 'supervised' }, {}, /is "new-supervised" and nothing else/],
    ['empty', {}, {}, /is "new-supervised" and nothing else/],
  ])('is refused %s, by a push, a local run and the platform\'s build alike', async (_name, declared, substrat, message) => {
    const dir = desk(declared, {}, substrat);
    for (const verb of ['push', 'serve'] as const) await expect(assertGeneratedEntryCurrent(dir, verb)).rejects.toThrow(message);
    expect((await entryVerdict(dir, () => undefined, on))?.refusal).toMatch(message);
  });

  it('is built by a platform told it ships facets, and refused by one that is not, or whose settings differ', async () => {
    const dir = desk();
    expect(await entryVerdict(dir, () => undefined, on)).toMatchObject({ refusal: null });
    expect((await entryVerdict(dir, () => undefined))?.refusal).toMatch(/SCOPE_LOADER[^]*Remove substrat\.handWrittenEntry, commit/);
    const differ = { ...on, platformSettings: { SCOPE_FACETS: 'the builder is off' } };
    expect((await entryVerdict(dir, () => undefined, differ))?.refusal).toMatch(/a setting of the platform/);
    expect((await entryVerdict(desk(OPT_IN, changed(SUPERVISOR, '')), () => undefined, on))?.refusal).toMatch(/exports no SupervisedScopeDO/);
    // No opt-in: a hand-written entry is not judged, as before.
    expect(await entryVerdict(desk(null, changed(SUPERVISOR, '')), () => undefined)).toBeUndefined();
  });

  it('gets a note from --check, which asks no platform, naming its own key', () => {
    expect(assertScopesDeployable(desk())).toMatch(/^note: substrat\.handWrittenEntry\.scopes is "new-supervised": [^]*asked at the push/);
    expect(assertScopesDeployable(desk(null))).toBeUndefined();
  });

  // A schedule nothing would run: the last of the faults --check looks for, past the surface and its migrations.
  const SCHEDULED = `const permissions = { roles: [], modules: [{ manifest: {
  id: 'helpdesk', permissions: [{ key: 'helpdesk:remind', description: 'Remind' }],
  schedules: [{ operation: 'helpdesk/remind', cadence: { everyMinutes: 60 }, permissions: ['helpdesk:remind'] }],
} }] };
export { permissions };
export const MODULES = permissions.modules;\n`;

  it.runIf(built)('passes the whole of --check, --strict included, and its other faults are still refused', () => {
    const ok = pushCheck(desk(), '--strict');
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('note: substrat.handWrittenEntry.scopes is "new-supervised"');
    const unswept = desk(OPT_IN, { 'src/provision.ts': SCHEDULED });
    // A vertical-host too old to register the host the platform's own sweeper runs.
    pin(unswept, '@substrat-run/vertical-host', 'export {};\n');
    const fault = pushCheck(unswept);
    expect(fault.status).not.toBe(0);
    expect(fault.stdout).toContain('note: substrat.handWrittenEntry.scopes');
    expect(fault.stderr).toContain('helpdesk/remind');
  });

  it.runIf(built)('and a push of that same tree is refused by a platform without it, uploading nothing', () => {
    const { refusal, asked } = pushTo(desk(), 'scope-sweeper');
    expect(refusal).toMatch(/substrat\.handWrittenEntry\.scopes asks for supervised scopes, and the control plane at http:\/\/cp\.test does not say it ships/);
    expect(asked).toEqual(['GET /verticals/helpdesk/versions']);
  });

  describe('and a push asks the platform for this form by its own name', () => {
    const orig = globalThis.fetch;
    afterEach(() => {
      globalThis.fetch = orig;
    });
    it('so one that builds facets for a generated entry alone is refused', async () => {
      const opts = { controlPlaneUrl: 'http://cp.test', authHeader: {}, slug: 'helpdesk', dir: desk() };
      const plane = (features: string) => {
        globalThis.fetch = (async () => new Response('[]', { headers: { [PLATFORM_FEATURES_HEADER]: features } })) as typeof fetch;
      };
      plane(PLATFORM_FEATURE_SCOPE_FACET);
      await expect(assertPlaneShipsScopeFacets(opts)).rejects.toThrow(/for 'helpdesk', whose entry is written by hand \(no 'hand-written-scopes'[^]*Remove substrat\.handWrittenEntry, commit[^]*once the platform is updated/);
      plane('scope-sweeper');
      await expect(assertPlaneShipsScopeFacets(opts)).rejects.toThrow(/operator to open it for this app \(SCOPE_FACETS\)/);
      plane(`${PLATFORM_FEATURE_SCOPE_FACET},${PLATFORM_FEATURE_HAND_WRITTEN_SCOPES}`);
      await expect(assertPlaneShipsScopeFacets(opts)).resolves.toBeUndefined();
    });
  });
});
