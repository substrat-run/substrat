/** Run with CHROME_BIN pointing at a Chromium executable. Builds the real controls into
 * an isolated test document. Only the pass/fail labels leave the browser. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'form-test-'));
try {
  const bundle = await build({
    root, logLevel: 'error',
    build: { write: false, lib: { entry: join(root, 'test/install-autofill.jsx'), name: 'Test', formats: ['iife'] } },
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const script = [bundle].flat().flatMap((b) => b.output).find((out) => out.type === 'chunk').code;
  const file = join(dir, 'test.html');
  writeFileSync(join(dir, 'test.js'), script);
  writeFileSync(file, '<!doctype html><body><main></main><output>unfinished</output><script src="test.js"></script>');
  const dom = execFileSync(process.env.CHROME_BIN, [
    '--headless', '--disable-background-networking', '--no-first-run', '--user-data-dir=' + dir,
    '--virtual-time-budget=5000', '--dump-dom', file,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000 });
  const result = dom.match(/<output>(.*?)<\/output>/)?.[1];
  if (result !== 'pass') throw new Error('Install autofill: ' + result);
  console.log('Install autofill passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
