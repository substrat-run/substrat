import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

const DIST = fileURLToPath(new URL('../dist/index.js', import.meta.url));

/** The bundle a vertical's worker gets when all it reads from this package is `names`. */
async function bundleReading(names: string[]): Promise<string> {
  const result = await build({
    stdin: { contents: `import { ${names.join(', ')} } from ${JSON.stringify(DIST)}; console.log(${names.join(', ')});`, resolveDir: '/' },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    logLevel: 'silent',
  });
  return result.outputFiles[0]!.text;
}

// A Worker's module scope builds every schema it keeps, and Cloudflare refuses a Worker whose startup
// costs too much (validation 10021). `dist` is marked so a bundler drops the schemas nothing reads
// (`scripts/annotate-pure.mjs`, `sideEffects: false`); this is what notices when it stops being true.
describe.skipIf(!existsSync(DIST))('what a bundle keeps of the built package', () => {
  it('drops the schemas and modules nothing it reads refers to', async () => {
    const out = await bundleReading(['moduleId']);
    // `adminLogEntry` is a control-plane schema, `deployManifest` a deploy one: neither is read.
    expect(out).not.toContain('adminLogEntry');
    expect(out).not.toContain('deployManifest');
  });

  it('drops an unread schema from a module that is kept for another', async () => {
    // Both are declared in `control-plane.ts`: only the annotation on each initializer, not the
    // `sideEffects` flag, which can only drop a whole module, tells a bundler `poolTopology` may go.
    const out = await bundleReading(['orgMembership']);
    expect(out).toContain('orgMembership');
    expect(out).not.toContain('poolTopology');
  });
});
