import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts';

/**
 * The fixture's own worker entry (`examples/connector-callbacks/src/worker.ts`), bundled as `substrat push` would from its own
 * installed packages and called as the platform calls a deployed app: through `fetch`, at `/internal/connector-probe`. Only
 * `cloudflare:workers` is stood in for (a node run has no such module), and the package.json the connectors read their
 * provider host from is the one given. The entry is the thing under test, never a copy of it.
 */
const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '..', '..', '..', '..', 'examples', 'connector-callbacks');
const STUB = `export class DurableObject { constructor(state, env) { this.ctx = state; this.env = env; } }
export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }
export class RpcTarget {}
export const env = {};
`;
export const ENTRY_SECRET = 'a-platform-secret-of-the-trial-1234';

export async function loadEntry(outbound: string[]): Promise<{ call(path: string, body: unknown): Promise<Response>; close(): void }> {
  const dir = mkdtempSync(join(tmpdir(), 'callbacks-entry-'));
  const stub = join(dir, 'cloudflare-workers.mjs');
  writeFileSync(stub, STUB);
  const out = await build({
    entryPoints: [join(fixture, 'src', 'worker.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    logLevel: 'silent',
    alias: { 'cloudflare:workers': stub },
    plugins: [
      {
        name: 'package-json-outbound',
        setup(b) {
          b.onResolve({ filter: /package\.json$/ }, (a) => ({ path: a.path, namespace: 'given-package' }));
          b.onLoad({ filter: /.*/, namespace: 'given-package' }, () => ({ contents: JSON.stringify({ substrat: { outbound } }), loader: 'json' }));
        },
      },
    ],
  });
  const file = join(dir, 'entry.mjs');
  writeFileSync(file, out.outputFiles[0]!.text);
  const entry = (await import(pathToFileURL(file).href)) as { default: { fetch(r: Request, env: unknown): Promise<Response> } };
  const env = { PLATFORM_SECRET: ENTRY_SECRET };
  return {
    call: (path, body) =>
      Promise.resolve(entry.default.fetch(new Request(`https://app.example.test${path}`, { method: 'POST', headers: { [PLATFORM_SECRET_HEADER]: ENTRY_SECRET, 'content-type': 'application/json' }, body: JSON.stringify(body) }), env)),
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}
