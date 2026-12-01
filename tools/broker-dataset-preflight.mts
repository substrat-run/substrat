#!/usr/bin/env tsx
/**
 * #3628: the delivery broker's dataset setting, held in the repo before an environment turns it on.
 *
 *   pnpm lint:broker-dataset
 *
 * `BROKER_ANALYTICS_DATASET` in `apps/control-plane/wrangler.jsonc` is one name for two halves: the
 * uploader binds it on every pushed app as `SUBSTRAT_BROKER_TELEMETRY`, and a trace read takes the
 * broker's deliveries from it. Turning it on is a human step (docs/architecture/observability.md), and
 * the control plane refuses a bad name at run time (`brokerDatasetReadiness`, the rule this imports),
 * but a refusal there is found after the deploy, by somebody reading a trace. This finds it in the PR
 * that sets the var, for each environment the config declares (production at the top level, each of
 * `env.*`, whose vars wrangler does not inherit):
 *
 * - the name is a bare Analytics Engine dataset name, the same rule the reader applies;
 * - it is not a dataset another writer already fills: the control plane's own router, connector-call
 *   and scope-work settings, and every `analytics_engine_datasets` binding in any app's config, in any
 *   environment — broker points among another writer's rows are read by each side as its own;
 * - no two environments name the same one, so test points stay out of production's.
 *
 * Unset is a pass and is reported as `not configured`: that is every environment today, and the
 * honest answer the trace read gives too. Exit 0 = every configured environment is usable, 1 = a
 * finding, 2 = the tool cannot read a config. Nothing is deployed or written.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { brokerDatasetReadiness, controlPlaneDatasetsTaken } from '../packages/control-plane-api/src/broker-dataset.ts';
import { parseJsonc } from './jsonc.mjs';
import { repoRoot } from './repo-path.mjs';

/** The control plane's directory under `apps/`, the one config that carries the setting. */
export const CONTROL_PLANE = 'control-plane';

type Config = Record<string, unknown>;
interface Environment {
  name: string;
  vars: Record<string, unknown>;
  datasets: { binding: string; dataset: string }[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Each environment a wrangler config declares, with its own vars and Analytics Engine bindings. */
export function environmentsOf(config: Config): Environment[] {
  const one = (name: string, block: Record<string, unknown>): Environment => ({
    name,
    vars: isRecord(block['vars']) ? block['vars'] : {},
    datasets: (Array.isArray(block['analytics_engine_datasets']) ? block['analytics_engine_datasets'] : []).flatMap((d) =>
      isRecord(d) && typeof d['dataset'] === 'string' ? [{ binding: String(d['binding'] ?? '?'), dataset: d['dataset'] }] : [],
    ),
  });
  const named = isRecord(config['env']) ? Object.entries(config['env']).filter(([, b]) => isRecord(b)) : [];
  return [one('production', config), ...named.map(([name, block]) => one(name, block as Record<string, unknown>))];
}

const asSetting = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/**
 * The findings for a set of app configs, keyed by the app's directory under `apps/`, and one report
 * line per control-plane environment.
 */
export function brokerDatasetFindings(configs: Readonly<Record<string, Config>>): { findings: string[]; report: string[] } {
  const findings: string[] = [];
  const report: string[] = [];
  const controlPlane = configs[CONTROL_PLANE];
  if (!controlPlane) return { findings: [`apps/${CONTROL_PLANE}/wrangler.jsonc is not among the configs read`], report };

  // Every dataset another writer binds, anywhere: a broker name equal to one in ANY environment is
  // refused, since a test name in production's setting mixes the two as surely as a shared one.
  const bound: Record<string, string> = {};
  for (const [app, config] of Object.entries(configs)) {
    for (const env of environmentsOf(config)) {
      for (const d of env.datasets) bound[`apps/${app}'s ${d.binding} binding (${env.name})`] = d.dataset;
    }
  }

  const ready = new Map<string, string>();
  for (const env of environmentsOf(controlPlane)) {
    const raw = env.vars['BROKER_ANALYTICS_DATASET'];
    if (raw !== undefined && typeof raw !== 'string') {
      findings.push(`${env.name}: BROKER_ANALYTICS_DATASET is ${JSON.stringify(raw)}, not a string`);
      continue;
    }
    // The control plane's own settings first, so a refusal names the setting a reader edits.
    const taken: Record<string, string | undefined> = {};
    for (const [setting, value] of Object.entries(controlPlaneDatasetsTaken({
      ROUTER_ANALYTICS_DATASET: asSetting(env.vars['ROUTER_ANALYTICS_DATASET']),
      CONNECTOR_ANALYTICS_DATASET: asSetting(env.vars['CONNECTOR_ANALYTICS_DATASET']),
      SCOPE_WORK_DATASET: asSetting(env.vars['SCOPE_WORK_DATASET']),
    }))) taken[`${setting} (${env.name})`] = value;
    Object.assign(taken, bound);
    const readiness = brokerDatasetReadiness(raw, taken);
    if (readiness.state === 'unset') {
      report.push(`${env.name}: not configured (no app is bound, a trace's broker source reads not-configured)`);
    } else if (readiness.state === 'refused') {
      findings.push(`${env.name}: BROKER_ANALYTICS_DATASET ${JSON.stringify(raw)} is refused: ${readiness.reason}`);
    } else {
      const other = ready.get(readiness.dataset.toLowerCase());
      if (other) findings.push(`${env.name}: BROKER_ANALYTICS_DATASET ${JSON.stringify(readiness.dataset)} is also ${other}'s, so its points would mix with that environment's`);
      ready.set(readiness.dataset.toLowerCase(), env.name);
      report.push(`${env.name}: ${readiness.dataset} (bound on every pushed app at its next upload, read by a trace)`);
    }
  }
  return { findings, report };
}

/** Read every `apps/<app>/wrangler.jsonc` under `root`. Throws on one it cannot parse. */
export function readAppConfigs(root: string): Record<string, Config> {
  const apps = join(root, 'apps');
  const configs: Record<string, Config> = {};
  for (const dir of readdirSync(apps, { withFileTypes: true })) {
    const file = join(apps, dir.name, 'wrangler.jsonc');
    if (!dir.isDirectory() || !existsSync(file)) continue;
    const parsed: unknown = parseJsonc(readFileSync(file, 'utf8'));
    if (!isRecord(parsed)) throw new Error(`apps/${dir.name}/wrangler.jsonc is not an object`);
    configs[dir.name] = parsed;
  }
  return configs;
}

export function main(root: string): number {
  let configs: Record<string, Config>;
  try {
    configs = readAppConfigs(root);
  } catch (e) {
    console.error(`broker-dataset-preflight: cannot read the wrangler configs: ${(e as Error).message}`);
    return 2;
  }
  if (!configs[CONTROL_PLANE]) {
    console.error(`broker-dataset-preflight: apps/${CONTROL_PLANE}/wrangler.jsonc is missing`);
    return 2;
  }
  const { findings, report } = brokerDatasetFindings(configs);
  for (const line of report) console.log(`  ${line}`);
  if (findings.length > 0) {
    console.error(`\n✗ broker-dataset-preflight: ${findings.length} finding(s) in apps/${CONTROL_PLANE}/wrangler.jsonc:`);
    for (const f of findings) console.error(`  - ${f}`);
    console.error('\nSee docs/architecture/observability.md, "To turn it on in an environment".');
    return 1;
  }
  console.log('✓ broker-dataset-preflight: the delivery broker\'s dataset setting is usable wherever it is set');
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(main(repoRoot(import.meta.url)));
