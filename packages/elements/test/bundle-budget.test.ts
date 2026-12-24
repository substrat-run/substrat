/**
 * The element's weight, held to a budget (#2970, RFC `docs/rfc/assistant.md` §5.5, §10).
 *
 * A host loads `<sub-assistant>` lazily, so its cost is what it adds when the overlay first opens.
 * This builds each entry the way a host's bundler does (Vite, library-free, minified) and judges
 * the gzipped JS. The unit is KiB (1024 bytes), the bundler is the repo's own Vite, and the
 * budget sits a little above what was measured, so a dependency or a stray import that doubles the
 * entry is red here and ordinary growth is not.
 *
 * Measured under Vite 8.4 on 2026-12-24: `/assistant` 17.6 KiB (Lit included), `/assistant-model`
 * 2.1 KiB. The RFC's 14.4 / 1.9 were under Vite 8.3.5, before the element's labels and sources.
 * `/assistant-model` imports nothing at run time, which `subpaths.test.ts` holds; its budget here
 * is what that costs in bytes. Raising a budget is a decision, so say why in the PR that does it.
 */
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';

/** Gzipped KiB each entry may weigh. */
const BUDGET_KIB: Record<string, number> = {
  assistant: 19,
  'assistant-model': 3,
};

async function gzippedKiB(entry: string): Promise<number> {
  const out = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: true,
      target: 'es2022',
      lib: { entry: fileURLToPath(new URL(`../src/${entry}.ts`, import.meta.url)), formats: ['es'], fileName: 'out' },
      rollupOptions: { external: [/^@substrat-run\//] },
    },
  });
  const outputs = (Array.isArray(out) ? out : [out]).flatMap((o) => ('output' in o ? o.output : []));
  const code = outputs.filter((o) => o.type === 'chunk').map((o) => o.code).join('\n');
  return gzipSync(code, { level: 9 }).length / 1024;
}

describe('bundle budget', () => {
  // A cold Vite build can be slow on a loaded runner, so the timeout is explicit and generous.
  it.each(Object.entries(BUDGET_KIB))('%s stays within %i KiB gzipped', async (entry, budget) => {
    const kib = await gzippedKiB(entry);
    expect(kib, `${entry} is ${kib.toFixed(1)} KiB gzipped`).toBeLessThanOrEqual(budget);
  }, 60_000);
});
