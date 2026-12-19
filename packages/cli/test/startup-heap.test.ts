import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installFakeWrangler } from './fake-wrangler.js';
import { pushRun, vertical } from './push-harness.js';
import { measureStartupHeapMB } from '../src/startup-heap.js';

/** The BUILT child, as it ships. */
const childPath = fileURLToPath(new URL('../dist/startup-heap-child.js', import.meta.url));
const bundle = (source: string): string => {
  const path = join(mkdtempSync(join(tmpdir(), 'substrat-startup-')), 'worker.js');
  writeFileSync(path, source);
  return path;
};
const measured = (source: string, timeoutMs = 20_000) => measureStartupHeapMB(bundle(source), { childPath, timeoutMs });

describe.skipIf(!existsSync(childPath))('the startup memory of a built worker', { timeout: 60_000 }, () => {
  it('reads what the module scope leaves allocated, whatever the bundle imports, prints or leaves running', async () => {
    const app = (n: number) => `
      import { DurableObject, env as bindings } from 'cloudflare:workers';
      console.log('999');
      globalThis.process = undefined;
      setInterval(() => {}, 60_000);
      export class ScopeDO extends DurableObject {}
      export const kept = Array.from({ length: ${n} }, (_, i) => ({ i, at: [i] }));
      export default { fetch() { return bindings; } };`;
    const [light, heavy] = await Promise.all([measured(app(1)), measured(app(400_000))]);
    expect(light).toBeLessThan(5);
    expect(heavy).toBeGreaterThan(light + 20);
    expect(heavy).toBeLessThan(200);
  });

  it('answers no number for a bundle that throws, or that never finishes starting', async () => {
    await expect(measured(`throw new Error('no table');`)).rejects.toThrow(/did not import \(exit 1\).*no table/s);
    await expect(measured('for (;;);', 500)).rejects.toThrow('no answer in 0.5 s');
  });

  it('is part of a release whose build asks for it, and a bundle it cannot import still builds', () => {
    const dir = vertical([{ id: '@acme/notes' }]);
    const startupOf = (extra: Record<string, unknown>) => {
      const run = pushRun(dir, extra);
      expect(run.status, run.stderr).toBe(0);
      return { heapMB: JSON.parse(/^STARTUP (.*)$/m.exec(run.stdout)![1]!) as number | null, stdout: run.stdout };
    };
    expect(startupOf({ measureStartup: true }).heapMB).toEqual(expect.any(Number));
    expect(startupOf({}).heapMB).toBeNull();

    installFakeWrangler(
      dir,
      `const a = process.argv; require('node:fs').writeFileSync(require('node:path').join(a[a.indexOf('--outdir') + 1], 'worker.js'), "throw new Error('needs the platform');");`,
    );
    const thrown = startupOf({ measureStartup: true });
    expect(thrown.heapMB).toBeNull();
    expect(thrown.stdout).toContain("note: the app's startup memory was not measured: the bundle did not import");
  });
});
