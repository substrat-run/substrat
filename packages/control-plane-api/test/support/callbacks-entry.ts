import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts';

/**
 * The fixture's own worker entry (`examples/connector-callbacks/src/worker.ts`), bundled and called as the platform calls a
 * deployed app: through `fetch`, at `/internal/connector-probe`. The fixture is not a workspace member and CI never installs
 * it, so its `src` and `spec` are copied to a temporary folder (which finds no node_modules of its own) and every package
 * resolves to this package's own workspace ones. Three things are stood in for, none of them on the path under test: the
 * `cloudflare:workers` module (a node run has none), the Cloudflare adapter's host and Durable Object classes (the
 * connector routes run no scope), and the attachment extractors. The package.json the connectors read their provider
 * host from is the one given.
 */
const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '..', '..', '..', '..', 'examples', 'connector-callbacks');
const STUB = `export class DurableObject { constructor(state, env) { this.ctx = state; this.env = env; } }
export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }
export class RpcTarget {}
export const env = {};
`;
const ADAPTER_STUB = `export class CloudflareScopeHost { registerModule() {} }
export const defineScopeDO = () => class ScopeDO {};
export const defineScopeSweeperDO = () => class SweeperDO {};
export const SCOPE_SWEEPER_NAME = 'sweeper';
`;
const EXTRACTORS_STUB = 'export const defaultAttachmentExtractors = () => [];\n';
export const ENTRY_SECRET = 'a-platform-secret-of-the-trial-1234';

export async function loadEntry(outbound: string[]): Promise<{ call(path: string, body: unknown): Promise<Response>; close(): void }> {
  const dir = mkdtempSync(join(tmpdir(), 'callbacks-entry-'));
  const stub = join(dir, 'cloudflare-workers.mjs');
  writeFileSync(stub, STUB);
  const app = join(dir, 'app');
  mkdirSync(app);
  for (const sub of ['src', 'spec']) cpSync(join(fixture, sub), join(app, sub), { recursive: true });
  writeFileSync(join(app, 'package.json'), JSON.stringify({ substrat: { outbound } }));
  const adapter = join(dir, 'adapter-cloudflare.mjs');
  const extractors = join(dir, 'attachment-extractors.mjs');
  writeFileSync(adapter, ADAPTER_STUB);
  writeFileSync(extractors, EXTRACTORS_STUB);
  const out = await build({
    entryPoints: [join(app, 'src', 'worker.ts')],
    nodePaths: [join(here, '..', '..', 'node_modules')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    logLevel: 'silent',
    alias: { 'cloudflare:workers': stub, '@substrat-run/adapter-cloudflare': adapter, '@substrat-run/attachment-extractors': extractors },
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
