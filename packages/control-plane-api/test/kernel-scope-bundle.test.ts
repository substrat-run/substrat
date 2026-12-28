import { describe, expect, it } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { PLATFORM_HOST_DATA_MODULE, PLATFORM_HOST_MODULE, PLATFORM_ROUTES_FACET_MODULE, PLATFORM_SCOPE_FACET_MODULE } from '@substrat-run/contracts';
import { platformKernelScopeDecision } from '../src/platform-entry.js';

/**
 * The kernel-scope mark (K-74), judged over what a real build emits, minified and not. An app with no kernel scope still links
 * `vertical-host`, which READS the spine (`_substrat_outbox` in a query) but never creates it: the mark is the CREATE statement,
 * so such an app is not mistaken for a kernel app. An app with a scope object carries it, whatever the bundler does to the rest.
 * Reads the built output of vertical-host and adapter-cloudflare, as a push does: run `pnpm build` first.
 */
const here = dirname(fileURLToPath(import.meta.url));
const adapter = join(here, '..', '..', 'adapter-cloudflare', 'dist', 'index.js');

const NO_SCOPE = `
import { Hono } from 'hono';
import { invocationLog, mountPlatformSurface } from '@substrat-run/vertical-host';
const app = new Hono();
app.use('*', invocationLog({ routerSecret: (env) => env.ROUTER_SECRET }));
mountPlatformSurface(app, { platformSecret: (env) => env.PLATFORM_SECRET, hostFor: (env) => env.HOST, roles: [], ownerRoleKey: 'owner' });
export default app;
`;
const WITH_SCOPE = `
import { defineScopeDO } from ${JSON.stringify(adapter)};
export const ScopeDO = defineScopeDO([], {});
export default { fetch: () => new Response('ok') };
`;

async function bundled(contents: string, minify: boolean): Promise<string> {
  const result = await build({
    stdin: { contents, resolveDir: here, loader: 'ts', sourcefile: 'worker.ts' },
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
  return result.outputFiles[0]!.text;
}
const decide = (text: string) =>
  platformKernelScopeDecision({ modules: [{ name: 'worker.js', content: new TextEncoder().encode(text), contentType: 'application/javascript+module' }] });

describe.each([false, true])('a real esbuild bundle (minify: %s)', (minify) => {
  it('an app that links the host library but has no scope object has no kernel scope', async () => {
    const text = await bundled(NO_SCOPE, minify);
    // The query the host library reads the spine with is in it, which is why the mark is the CREATE.
    expect(text).toContain('_substrat_outbox');
    expect(decide(text)).toEqual({ kernelScope: false });
  });

  it('an app with the scope object has one', async () => {
    expect(decide(await bundled(WITH_SCOPE, minify))).toEqual({ kernelScope: true });
  });
});

/** The other shapes a release takes: the scope's code is not in the entry, and the platform's wrapper is left out of the read. */
describe('a supervised, a routes-facet and a platform-host release', () => {
  const mod = (name: string, text: string, contentType: string) => ({ name, content: new TextEncoder().encode(text), contentType });
  const FACET = `
import { defineScopeFacet } from ${JSON.stringify(adapter)};
export default defineScopeFacet;
`;
  it('says a kernel scope where it lives in the scope facet, and none in a routes facet alone', async () => {
    const facet = await bundled(FACET, true);
    const supervisor = mod('worker.js', 'export class Supervisor {} export default {}', 'application/javascript+module');
    expect(platformKernelScopeDecision({ modules: [supervisor, mod(PLATFORM_SCOPE_FACET_MODULE, facet, 'text/plain')] })).toEqual({ kernelScope: true });
    // A routes facet is the app's routes: no scope in it. Beside the scope facet of the same release the release has one.
    const routes = mod(PLATFORM_ROUTES_FACET_MODULE, 'export default { fetch() { return new Response("ok") } }', 'text/plain');
    expect(platformKernelScopeDecision({ modules: [supervisor, routes] })).toEqual({ kernelScope: false });
    expect(platformKernelScopeDecision({ modules: [supervisor, routes, mod(PLATFORM_SCOPE_FACET_MODULE, facet, 'text/plain')] })).toEqual({ kernelScope: true });
  });

  it('says a kernel scope for the prebuilt platform host, whose scopes run in their facets', () => {
    const host = readFileSync(join(here, '..', '..', 'platform-host', 'dist', 'platform-host.js'));
    const modules = [
      { name: PLATFORM_HOST_MODULE, content: new Uint8Array(host), contentType: 'application/javascript+module' },
      mod(PLATFORM_HOST_DATA_MODULE, '{}', 'text/plain'),
    ];
    expect(platformKernelScopeDecision({ modules })).toEqual({ kernelScope: true });
  });
});
