import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installFakeWrangler } from './fake-wrangler.js';
import { PLATFORM_FEATURES_HEADER, type DeployManifest } from '@substrat-run/contracts';

/**
 * A vertical passed through the real platform `buildRelease()` — the only place the deploy manifest, and the
 * digests the promotion gate compares, are assembled (#1677, #1995).
 *
 * The compiled assembler, in a plain node child: the push imports a module it bundles on the fly,
 * which vitest's module runner cannot load (the `--check` suite in push.test.ts runs the
 * built CLI for the same reason). The wrangler build is a fake `wrangler` package in the
 * vertical's node_modules (fake-wrangler.ts) that writes one module where wrangler would, and
 * the upload is a stubbed `fetch` that prints the manifest part.
 * Everything between those two is the push as it ships.
 */
export const pushJs = fileURLToPath(new URL('../dist/push.js', import.meta.url));
export const built = existsSync(pushJs);
/** What a plain-node runner passes to `import()`: a file URL works on every OS, a path does not on Windows. */
export const pushJsUrl = pathToFileURL(pushJs).href;

/** `migrations` per module, as a `ModuleRegistration` carries them; `searchables` and `lists`
 *  as its manifest declares them (#1677: the host derives index migrations from those). */
export type ModuleSpec = {
  id: string;
  reserved?: boolean;
  ownerGrants?: string[];
  migrations?: { version: string; sql: string; moves?: Record<string, string>; discards?: Record<string, string> }[];
  searchables?: unknown[];
  lists?: unknown[];
  /** As its manifest declares them (#1995: the push derives the attachment store from these). */
  attachmentTargets?: unknown[];
  /** Connection landings, as its manifest declares them (#2732). */
  connections?: unknown[];
  delegations?: unknown[];
  /** The contracts it offers (app-contracts §6), as its manifest declares them. */
  offers?: unknown[];
  /** Which key reads, and which uploads to, a connector's storage (#4315), as its manifest declares them. */
  sourceReads?: unknown[];
  sourceWrites?: unknown[];
};

/** The workspace kernel, linked into a fixture the way a vertical's node_modules has it. */
const workspaceKernel = fileURLToPath(new URL('../../kernel', import.meta.url));
export const kernelBuilt = existsSync(join(workspaceKernel, 'dist', 'index.js'));
/** The workspace adapter-sqlite, whose `SCOPE_SPINE_DDL` the data-loss replay builds first (#2321). */
const workspaceAdapterSqlite = fileURLToPath(new URL('../../adapter-sqlite', import.meta.url));
export const adapterSqliteBuilt = existsSync(join(workspaceAdapterSqlite, 'dist', 'index.js'));

export const STORES = [{ binding: 'SCOPE', class: 'ScopeDO' }];

export function vertical(
  modules: ModuleSpec[],
  stores: { binding: string; class: string }[] = STORES,
  /** `needs`: further `runtimeNeeds` fields, beside `entry` and `stores`. */
  /** `storeKeys`: the surface's `stores` (#2996), the key each scope-store operation is called under. */
  opts: { kernel?: boolean; adapterSqlite?: boolean; needs?: Record<string, unknown>; connectors?: unknown[]; storeKeys?: unknown[] } = {},
): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'substrat-cli-migrations-')));
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name: '@acme/helpdesk',
      version: '1.0.0',
      substrat: {
        permissions: 'perms.mjs',
        runtimeNeeds: { entry: 'src/worker.ts', stores, ...opts.needs },
        ...(opts.connectors ? { connectors: 'connectors.mjs' } : {}),
      },
    }),
  );
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'worker.ts'), 'export default {};\n');
  writeFileSync(join(dir, 'pnpm-lock.yaml'), '');
  installFakeWrangler(dir);
  const entries = modules.map((m) => ({
    manifest: {
      id: m.id,
      permissions: [{ key: `${m.id.split('/').pop()}:read`, description: 'Read', ...(m.reserved ? { holder: 'system' } : {}) }],
      ...(m.ownerGrants ? { ownerGrants: m.ownerGrants } : {}),
      ...(m.searchables ? { searchables: m.searchables } : {}),
      ...(m.lists ? { lists: m.lists } : {}),
      ...(m.attachmentTargets ? { attachmentTargets: m.attachmentTargets } : {}),
      ...(m.connections ? { connections: m.connections } : {}),
      ...(m.delegations ? { delegations: m.delegations } : {}),
      ...(m.offers ? { offers: m.offers } : {}),
      ...(m.sourceReads ? { sourceReads: m.sourceReads } : {}),
      ...(m.sourceWrites ? { sourceWrites: m.sourceWrites } : {}),
    },
    ...(m.migrations ? { migrations: m.migrations } : {}),
  }));
  if (opts.kernel) {
    mkdirSync(join(dir, 'node_modules', '@substrat-run'), { recursive: true });
    symlinkSync(workspaceKernel, join(dir, 'node_modules', '@substrat-run', 'kernel'), 'junction');
  }
  if (opts.adapterSqlite) {
    mkdirSync(join(dir, 'node_modules', '@substrat-run'), { recursive: true });
    symlinkSync(workspaceAdapterSqlite, join(dir, 'node_modules', '@substrat-run', 'adapter-sqlite'), 'junction');
  }
  const surface = { modules: entries, roles: [], ...(opts.storeKeys ? { stores: opts.storeKeys } : {}) };
  writeFileSync(join(dir, 'perms.mjs'), `export const permissions = ${JSON.stringify(surface)};\n`);
  if (opts.connectors) {
    writeFileSync(join(dir, 'connectors.mjs'), `export const connectors = { declarations: () => (${JSON.stringify(opts.connectors)}) };\n`);
  }
  return dir;
}

const RUNNER = `
const [pushJs, dir, extra] = process.argv.slice(2);
const { buildRelease } = await import(pushJs);
globalThis.fetch = async () => { throw new Error('release assembly must not call the control plane'); };
const v = await buildRelease({ dir, slug: 'helpdesk', version: '1.0.0', controlPlaneUrl: 'http://cp.invalid', authHeader: {}, skipLint: true, ...JSON.parse(extra) });
process.stdout.write('\\nMANIFEST ' + v.form.get('manifest') + '\\n');
process.stdout.write('\\nDATALOSS ' + JSON.stringify(v.dataLoss) + '\\n');
process.stdout.write('\\nSTARTUP ' + JSON.stringify(v.startupHeapMB ?? null) + '\\n');
`;

export function pushed(dir: string): DeployManifest {
  return pushedWith(dir).manifest;
}

export function pushedWith(dir: string): { manifest: DeployManifest; stderr: string } {
  const r = pushRun(dir);
  const line = r.stdout.split('\n').find((l) => l.startsWith('MANIFEST '));
  if (r.status !== 0 || !line) throw new Error(`push did not upload (${r.status}):\n${r.stdout}\n${r.stderr}`);
  return { manifest: JSON.parse(line.slice('MANIFEST '.length)) as DeployManifest, stderr: r.stderr };
}

/** The push as a process: its exit status and both streams, uploaded or not. */
export function pushRun(
  dir: string,
  /** Further `PushOptions`, e.g. `{ requireDataLossCheck: true }`. */
  extra: Record<string, unknown> = {},
): { status: number | null; stdout: string; stderr: string } {
  const runner = join(mkdtempSync(join(tmpdir(), 'substrat-cli-push-')), 'run.mjs');
  writeFileSync(runner, RUNNER);
  const r = spawnSync(process.execPath, [runner, pushJsUrl, dir, JSON.stringify(extra)], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_ACTIONS: '' },
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
/** `substrat push --check` by the built CLI, with no stored credential and no control plane named. */
export function pushCheck(dir: string, ...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const home = mkdtempSync(join(tmpdir(), 'substrat-cli-home-'));
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
  for (const name of ['SUBSTRAT_CP_URL', 'SUBSTRAT_SERVICE_TOKEN', 'SUBSTRAT_TENANT']) delete env[name];
  return spawnSync(process.execPath, [cli, 'push', dir, '--check', '--skip-lint', ...args], { env, encoding: 'utf8' });
}

const PUSH_RUNNER = `
const [pushJs, dir, features, header] = process.argv.slice(2);
const { push } = await import(pushJs);
const asked = [];
globalThis.fetch = async (url, init) => {
  asked.push((init?.method ?? 'GET') + ' ' + new URL(String(url?.url ?? url)).pathname);
  return new Response('[]', { headers: { [header]: features } });
};
const refusal = await push({ dir, slug: 'helpdesk', version: '1.0.0', controlPlaneUrl: 'http://cp.test', authHeader: {} }).then(() => null, (err) => err.message);
process.stdout.write('\\nPUSH ' + JSON.stringify({ refusal, asked }) + '\\n');
`;
/** A real push of `dir` to a control plane that lists `features`: what refused it, and every request it made. */
export function pushTo(dir: string, features: string): { refusal: string | null; asked: string[] } {
  const runner = join(mkdtempSync(join(tmpdir(), 'substrat-cli-push-')), 'run.mjs');
  writeFileSync(runner, PUSH_RUNNER);
  const r = spawnSync(process.execPath, [runner, pushJsUrl, dir, features, PLATFORM_FEATURES_HEADER], { encoding: 'utf8' });
  const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('PUSH '));
  if (!line) throw new Error(r.stderr);
  return JSON.parse(line.slice('PUSH '.length));
}
