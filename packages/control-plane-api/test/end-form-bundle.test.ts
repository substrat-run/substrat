import { describe, expect, it } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { endFormBundle } from '../src/scope-end-form.js';

/**
 * What a script turned to the end form asks of a release (`endFormBundle`), judged over what a real build emits. The
 * adapter that writes the mark is in every app's bundle, so only a build shows that the mark is there where a host takes its
 * classes from `supervisedScopesFrom`, and not otherwise. Reads adapter-cloudflare's BUILT output, as a push does: run `pnpm build` first.
 */
const here = dirname(fileURLToPath(import.meta.url));
const adapter = JSON.stringify(join(here, '..', '..', 'adapter-cloudflare', 'dist', 'index.js'));

/** An app that runs both scope classes, whose host takes the second one as `options` says. */
const entry = (options: string) => `
import { CloudflareScopeHost, defineScopeDO, defineScopeSupervisorDO, scopeFacetCodeFrom, supervisedScopesFrom } from ${adapter};
export const ScopeDO = defineScopeDO([], {});
export const SupervisedScopeDO = defineScopeSupervisorDO({ code: scopeFacetCodeFrom, app: 'acme' });
const hostFor = (env) => new CloudflareScopeHost({ scope: env.SCOPE, ${options} });
export default { fetch: (_request, env) => new Response(String(hostFor(env))) };
`;

async function released(options: string, minify: boolean): Promise<Parameters<typeof endFormBundle>[0]> {
  const result = await build({
    stdin: { contents: entry(options), resolveDir: here, loader: 'ts', sourcefile: 'worker.ts' },
    bundle: true,
    minify,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    conditions: ['workerd', 'worker', 'browser'],
    mainFields: ['module', 'main'],
    external: ['cloudflare:*', 'node:*'],
    write: false,
    logLevel: 'silent',
  });
  return {
    entry: 'worker.js',
    modules: [{ name: 'worker.js', content: result.outputFiles[0]!.contents, contentType: 'application/javascript+module' }],
    compatibilityDate: '2026-01-01',
    compatibilityFlags: [],
    doClasses: ['ScopeDO', 'SupervisedScopeDO'],
    bindings: [
      { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' },
      { type: 'durable_object_namespace', name: 'SCOPE_SUPERVISED', class_name: 'SupervisedScopeDO' },
    ],
    supplyScopeFacet: true,
  };
}

describe.each([false, true])('a real esbuild bundle on a turned script (minify: %s)', (minify) => {
  it('is taken where its host starts with SCOPE alone, and bound to the supervisor class', async () => {
    const turned = endFormBundle(await released('...supervisedScopesFrom(env)', minify), 'acme');
    expect(turned.bindings).toEqual([
      { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'SupervisedScopeDO' },
      { type: 'durable_object_namespace', name: 'SCOPE_OBJECT', class_name: 'ScopeDO' },
    ]);
  });

  it.each([
    ['hands the class over without asking whether it is bound', "supervisedScope: env.SCOPE_SUPERVISED, newScopes: 'supervised'"],
    ['never begins a scope in a facet', '...(env.SCOPE_SUPERVISED ? { supervisedScope: env.SCOPE_SUPERVISED } : {})'],
  ])('is refused where its host %s', async (_name, options) => {
    const bundle = await released(options, minify);
    expect(() => endFormBundle(bundle, 'acme')).toThrow('predates the end form');
  });
});
