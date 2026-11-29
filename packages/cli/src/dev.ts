/** Transparent local dev-script wrapper with an optional request-trace preload. */
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { constants } from 'node:os';
import { join, resolve } from 'node:path';
import { DEV_OUTBOUND_ENV, outboundHost, z } from '@substrat-run/contracts';

export interface DevOptions {
  dir?: string;
  trace?: boolean;
  /** false (`--no-models`): never reach models through the signed-in workspace. */
  models?: boolean;
  /** The workspace model calls are made for (`--tenant`); else SUBSTRAT_TENANT, the project's pin, the login's default. */
  tenant?: string;
}

/** The relay `dev-models.ts` starts, as far as `dev` needs it. */
interface DevModelRelay {
  readonly baseUrl: string;
  readonly key: string;
  close(): Promise<void>;
}

/**
 * Model access, loaded on demand: like the trace preload, a missing or broken piece of the CLI
 * must not stop the project's own dev script, so a failure to load it is one warning.
 */
async function devModelRelay(project: string, env: NodeJS.ProcessEnv, options: DevOptions): Promise<DevModelRelay | undefined> {
  const log = (line: string) => process.stderr.write(`${line}\n`);
  try {
    const { modelAccessFor } = await import('./dev-models.js');
    return await modelAccessFor(project, env, options, log);
  } catch (error) {
    log(`warning: model access unavailable: ${String(error)}`);
    return undefined;
  }
}

/**
 * The declared outbound surface (package.json `substrat.outbound`, #303), as a push sends it: `[]`
 * when undeclared. A local run of a connector is held to it (#3379). A declaration a push would
 * refuse is not handed over, so the run holds the connector to nothing, and says why.
 */
export function devOutbound(project: string): { hosts: string[] } | { problem: string } {
  let raw: unknown;
  try {
    raw = (JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')) as { substrat?: { outbound?: unknown } }).substrat?.outbound;
  } catch {
    return { hosts: [] };
  }
  if (raw === undefined) return { hosts: [] };
  const parsed = z.array(outboundHost).max(32).safeParse(raw);
  if (parsed.success) return { hosts: parsed.data };
  const issue = parsed.error.issues[0];
  return { problem: `package.json substrat.outbound is not a list of hosts a push accepts (${issue?.path.join('.') || 'outbound'}: ${issue?.message ?? 'invalid'})` };
}

export async function dev(options: DevOptions = {}): Promise<number> {
  const project = resolve(options.dir ?? '.');
  const env = { ...process.env };
  // What a vertical's local connector calls are held to, as the egress worker holds hosted ones.
  const outbound = devOutbound(project);
  if ('hosts' in outbound) env[DEV_OUTBOUND_ENV] = JSON.stringify(outbound.hosts);
  else {
    delete env[DEV_OUTBOUND_ENV];
    process.stderr.write(`warning: ${outbound.problem}; a local connector call is refused every host\n`);
  }
  const relay = await devModelRelay(project, env, options);
  if (relay) {
    env.CLOUDFLARE_AI_BASE_URL = relay.baseUrl;
    env.CLOUDFLARE_AI_API_TOKEN = relay.key;
  }
  if (options.trace !== false) {
    delete env.SUBSTRAT_DEV_TRACE_WARNED;
    // A missing/broken CLI preload must not stop the project's own dev script. The tiny
    // data-URL module catches its dynamic import error before Node loads the script.
    const preload = new URL('./dev-preload.js', import.meta.url).href;
    const source = `try{await import(${JSON.stringify(preload)})}catch(error){if(!process.env.SUBSTRAT_DEV_TRACE_WARNED){process.env.SUBSTRAT_DEV_TRACE_WARNED='1';process.stderr.write('warning: local request traces unavailable: '+String(error)+'\\n')}}`;
    const option = `--import=data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
    // Error stacks captured by the local trace should point at authored TypeScript when
    // the project's compiled JavaScript ships source maps.
    env.NODE_OPTIONS = [env.NODE_OPTIONS, '--enable-source-maps', option].filter(Boolean).join(' ');
    env.SUBSTRAT_DEV_TRACE_DIR = project;
  }

  // Give the script and its subprocesses one group. A dev script commonly runs through
  // pnpm -> concurrently -> tsx watch; signaling pnpm alone leaves the watcher alive.
  const windows = process.platform === 'win32';
  const grouped = !windows;
  // Windows installs pnpm as a .cmd shim. Only this fixed command goes through
  // cmd.exe: the project path stays in cwd and never becomes shell input.
  const child = spawn(windows ? 'pnpm run dev' : 'pnpm', windows ? [] : ['run', 'dev'], {
    cwd: project, env, stdio: 'inherit', detached: grouped, shell: windows,
  });
  const forward = (signal: NodeJS.Signals) => {
    try {
      if (windows && child.pid) {
        // Killing cmd.exe alone leaves pnpm's watcher and server alive. Windows has
        // no POSIX process-group signals, so stop the whole tree before returning.
        execFileSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], {
          stdio: 'ignore', windowsHide: true,
        });
      } else if (grouped && child.pid) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch {
      /* the dev script already exited */
    }
  };
  const onInt = () => forward('SIGINT');
  const onTerm = () => forward('SIGTERM');
  process.on('SIGINT', onInt);
  process.on('SIGTERM', onTerm);
  try {
    return await new Promise<number>((done) => {
      child.once('error', (error) => {
        process.stderr.write(`error: could not run dev script: ${error.message}\n`);
        done(127);
      });
      child.once('exit', (code, signal) => {
        done(code ?? (signal ? 128 + (constants.signals[signal] ?? 1) : 1));
      });
    });
  } finally {
    process.off('SIGINT', onInt);
    process.off('SIGTERM', onTerm);
    await relay?.close();
  }
}
