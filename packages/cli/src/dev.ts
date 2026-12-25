/** Transparent local dev-script wrapper with an optional request-trace preload. */
import { execFileSync, spawn } from 'node:child_process';
import { constants } from 'node:os';
import { resolve } from 'node:path';
import type { DevConnectorMode } from '@substrat-run/contracts';

export interface DevOptions {
  dir?: string;
  trace?: boolean;
  /** false (`--no-models`): never reach models through the signed-in workspace. */
  models?: boolean;
  /** The workspace model calls are made for (`--tenant`); else SUBSTRAT_TENANT, the project's pin, the login's default. */
  tenant?: string;
  /** The control plane the model relay signs in to (`--cp`); else SUBSTRAT_CP_URL, the current environment. */
  cp?: string;
  /** `--connectors`: a local connector run's network — the provider, the provider recorded, or the recording (#3379). */
  connectors?: DevConnectorMode;
  /** `--any-outbound`: leave the app's own `fetch` unheld in this run (D-93 Q1). A connector's stays held. */
  anyOutbound?: boolean;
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
 * The declared outbound hosts a local connector run (#3379) and the app's own `fetch` (D-93) are held
 * to, loaded on demand for the reason model access is: a missing or broken piece of the CLI must not
 * stop the dev script.
 */
async function devOutboundEnv(project: string, env: NodeJS.ProcessEnv, options: DevOptions): Promise<void> {
  const log = (line: string) => process.stderr.write(`${line}\n`);
  try {
    const { applyDevEgress, applyDevOutbound } = await import('./dev-outbound.js');
    applyDevOutbound(project, env, log, options.connectors);
    applyDevEgress(project, env, options.anyOutbound === true);
  } catch (error) {
    log(`warning: declared outbound hosts unavailable, a local connector call is refused every host and the app's own calls are not held: ${String(error)}`);
  }
}

export async function dev(options: DevOptions = {}): Promise<number> {
  const project = resolve(options.dir ?? '.');
  const env = { ...process.env };
  // What the app's outbound calls are held to, as the egress worker holds hosted ones.
  await devOutboundEnv(project, env, options);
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
