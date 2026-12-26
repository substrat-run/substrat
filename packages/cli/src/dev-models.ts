/**
 * Workers AI for a local run (#3420): whether a project gets model access, and the relay that
 * gives it. `substrat dev` hands the relay to its dev script's environment; `substrat serve` hands
 * it to the served worker's vars. Both load this on demand, so the run goes on whatever happens here.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveAuth } from './config.js';
import { startModelRelay, type ModelRelay } from './model-relay.js';
import { planeFor, viaPlane } from './plane.js';
import { failureMessage } from './problem.js';

/** The `substrat` block of the project's package.json, the two fields `dev` reads. */
function projectSubstrat(project: string): { usesModels?: unknown; tenant?: unknown } {
  try {
    const pkg = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')) as { substrat?: { usesModels?: unknown; tenant?: unknown } };
    return pkg.substrat ?? {};
  } catch {
    return {};
  }
}

/** Whether a dotenv file (the project's `.env`, a served worker's `.dev.vars`) sets a Workers AI key of its own. */
function fileNamesModelKey(file: string): boolean {
  try {
    return /^\s*(?:export\s+)?CLOUDFLARE_AI_(?:API_TOKEN|BASE_URL)\s*=\s*\S/m.test(readFileSync(file, 'utf8'));
  } catch {
    return false;
  }
}

/** The two variables the model host's `cloudflare` row reads, pointing at the relay. */
export function modelRelayVars(relay: Pick<ModelRelay, 'baseUrl' | 'key'>): { CLOUDFLARE_AI_BASE_URL: string; CLOUDFLARE_AI_API_TOKEN: string } {
  return { CLOUDFLARE_AI_BASE_URL: relay.baseUrl, CLOUDFLARE_AI_API_TOKEN: relay.key };
}

/** Whether a set of variables already gives the app a Workers AI key of its own. */
function namesModelKey(vars: Record<string, unknown>): boolean {
  return Boolean(vars.CLOUDFLARE_AI_BASE_URL || vars.CLOUDFLARE_AI_API_TOKEN);
}

/**
 * Workers AI for a project that declares `substrat.usesModels` (#3420): a loopback relay over
 * the signed-in workspace's short-lived model access, handed to the app as the two variables
 * the model host's `cloudflare` row reads. Every way this can decline leaves the dev script
 * running as it would have without it, and says why in one line.
 */
export async function modelAccessFor(
  project: string,
  env: NodeJS.ProcessEnv,
  options: { models?: boolean; tenant?: string; cp?: string },
  log: (line: string) => void,
): Promise<ModelRelay | undefined> {
  if (options.models === false) return undefined;
  const substrat = projectSubstrat(project);
  if (substrat.usesModels !== true) return undefined;
  if (namesModelKey(env)) {
    log('models: using CLOUDFLARE_AI_* from your environment (unset them to use your substrat login)');
    return undefined;
  }
  // A key the app loads from its own `.env` would lose to the relay's (a loaded file does not
  // override the environment), so a project that brought one keeps it.
  if (fileNamesModelKey(join(project, '.env'))) {
    log('models: using CLOUDFLARE_AI_* from .env (remove them to use your substrat login)');
    return undefined;
  }
  return await signedInModelRelay(substrat, env, options, log);
}

/**
 * The same relay for `substrat serve`, whose worker runs in workerd on the deploy config a push
 * derives: hosted, the platform binds `AI` on a version that declares `usesModels`; locally the
 * worker gets the relay's two variables instead, so the entry's model host takes the `cloudflare`
 * row's HTTP transport. The process environment and `.env` never reach a served worker, so only
 * the config's own `vars` and the `.dev.vars` wrangler reads beside the config `serve` writes can
 * bring a key of its own, and one that does is kept (`.dev.vars` would win over the relay's anyway).
 */
export async function serveModelAccessFor(
  project: string,
  worker: { vars: Record<string, unknown>; devVarsFile: string },
  env: NodeJS.ProcessEnv,
  options: { models?: boolean; tenant?: string; cp?: string },
  log: (line: string) => void,
): Promise<ModelRelay | undefined> {
  if (options.models === false) return undefined;
  const substrat = projectSubstrat(project);
  if (substrat.usesModels !== true) return undefined;
  if (namesModelKey(worker.vars)) {
    log('models: using CLOUDFLARE_AI_* from the deploy config\'s vars (remove them to use your substrat login)');
    return undefined;
  }
  if (fileNamesModelKey(worker.devVarsFile)) {
    log(`models: using CLOUDFLARE_AI_* from ${worker.devVarsFile} (remove them to use your substrat login)`);
    return undefined;
  }
  return await signedInModelRelay(substrat, env, options, log);
}

/**
 * The relay itself, over the `substrat login` session for the selected workspace: `--tenant`,
 * then `SUBSTRAT_TENANT`, then the project's pinned `substrat.tenant`, then the login's default.
 * The server checks the person's membership before it issues anything.
 */
async function signedInModelRelay(
  substrat: { tenant?: unknown },
  env: NodeJS.ProcessEnv,
  options: { tenant?: string; cp?: string },
  log: (line: string) => void,
): Promise<ModelRelay | undefined> {
  let auth;
  try {
    const pinned = typeof substrat.tenant === 'string' ? substrat.tenant : undefined;
    auth = resolveAuth({ ...(options.cp ? { cp: options.cp } : {}), tenant: options.tenant ?? env.SUBSTRAT_TENANT ?? pinned });
  } catch {
    log('models: not signed in — run `substrat login` to call Workers AI from this app');
    return undefined;
  }
  if (auth.kind !== 'session') {
    log('models: model access needs a person signed in with `substrat login`, not a service token');
    return undefined;
  }
  const plane = planeFor(auth.controlPlaneUrl, auth.header);
  const relay = await startModelRelay({
    issue: async () => {
      const access = await viaPlane(() => plane.issueModelAccess(), (e) => new Error(failureMessage('refused', e.status, e.body ?? e.statusText ?? '')));
      return { ...access, baseUrl: `${auth.controlPlaneUrl}/model-access/${encodeURIComponent(access.tenant.id)}/v1` };
    },
  });
  try {
    const access = await relay.access();
    log(`models: Workers AI through ${auth.controlPlaneUrl}, for workspace ${access.tenant.slug} — usage lands on its model usage ledger`);
    return relay;
  } catch (error) {
    await relay.close();
    log(`models: no model access (${error instanceof Error ? error.message : String(error)})`);
    return undefined;
  }
}

