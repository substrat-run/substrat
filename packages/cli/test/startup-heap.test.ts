import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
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

  // The platform's host reads the app's data from a Text module beside it and builds the app from it at
  // module scope, so what it builds is part of the measure.
  it('imports a Text module beside the bundle as workerd does, as its string', async () => {
    const path = bundle(`
      import DATA from './data.txt';
      const { n } = JSON.parse(DATA);
      export const kept = Array.from({ length: n }, (_, i) => ({ i, at: [i] }));
      export default {};`);
    writeFileSync(join(path, '..', 'data.txt'), JSON.stringify({ n: 400_000 }));
    await expect(measureStartupHeapMB(path, { childPath, timeoutMs: 20_000 })).resolves.toBeGreaterThan(20);
  });

  it('answers no number for a bundle that throws, or that never finishes starting', async () => {
    await expect(measured(`throw new Error('no table');`)).rejects.toThrow(/did not import \(exit 1\).*no table/s);
    await expect(measured('for (;;);', 500)).rejects.toThrow('no answer in 0.5 s');
  });

  // `tools/worker-startup.mjs --bundle` takes one from a shell. A file below this directory: one reached
  // through enough `../` resolves from anywhere.
  it('reads a relative path from the caller, not from where the child runs', async () => {
    const path = relative(process.cwd(), fileURLToPath(new URL('../dist/startup-heap.js', import.meta.url)));
    await expect(measureStartupHeapMB(path, { childPath, timeoutMs: 20_000 })).resolves.toEqual(expect.any(Number));
  });

  it.skipIf(process.platform === 'win32')('rejects, and leaves the build running, on a host with no descriptor left for the child', () => {
    const script = `
      import { openSync, writeSync } from 'node:fs';
      const { measureStartupHeapMB } = await import(${JSON.stringify(new URL('../dist/startup-heap.js', import.meta.url).href)});
      try { for (;;) openSync('/dev/null'); } catch {}
      await measureStartupHeapMB('/worker.js').catch((e) => writeSync(1, 'rejected ' + e.code));
      setTimeout(() => writeSync(1, ', still running'), 50);`;
    const run = spawnSync('/bin/sh', ['-c', 'ulimit -n 64; exec "$0" --input-type=module -e "$1"', process.execPath, script], { encoding: 'utf8', env: {} });
    expect(run.stdout, run.stderr).toBe('rejected EMFILE, still running');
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
