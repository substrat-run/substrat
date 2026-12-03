#!/usr/bin/env tsx
/**
 * #3472: the delivery broker's delivery-events stream setting, held in the repo before an environment
 * turns it on.
 *
 *   pnpm lint:broker-delivery-lake
 *
 * `BROKER_DELIVERY_LAKE_STREAM` in `apps/control-plane/wrangler.jsonc` names the Pipelines stream the
 * uploader binds on every pushed app as `SUBSTRAT_BROKER_DELIVERY_LAKE`, as `<stream id>@<schema
 * identity>`. The control plane refuses a bad value at run time (`brokerDeliveryLakeReadiness`, the
 * rule this imports) by binding nothing, which nobody sees until they look for rows in the lake. This
 * finds it in the PR that sets the var, or in the PR that changes the broker's table and so the
 * identity this build ships (`lint:lake-schema` regenerates it), for each environment the config
 * declares:
 *
 * - production's value is a stream id and the identity of the schema this build ships. The id is
 *   normally `${CF_PIPELINE_BROKER_DELIVERY_STREAM_ID}`, which `tools/wrangler-config.mjs` resolves
 *   at deploy from the repository variable, refusing to deploy when it is unset;
 * - no other environment sets it at all. There is one lake and no test twin
 *   (`scripts/lake-provision.mjs`), and a test plane must not write the Tier-2 stream
 *   (the deploy-only bindings note in wrangler.jsonc), so a test value is refused whatever it names.
 *
 * Unset is a pass and is reported as `not configured`: that is every environment today. Exit 0 =
 * every configured environment is usable, 1 = a finding, 2 = the tool cannot read a config. Nothing is
 * deployed or written.
 */
import { pathToFileURL } from 'node:url';
import { BROKER_DELIVERY_LAKE_APPS_SETTING, brokerDeliveryLakeApps, brokerDeliveryLakeReadiness } from '../packages/control-plane-api/src/broker-delivery-lake.ts';
import { CONTROL_PLANE, environmentsOf, readAppConfigs } from './broker-dataset-preflight.mts';
import { repoRoot } from './repo-path.mjs';

export const SETTING = 'BROKER_DELIVERY_LAKE_STREAM';

/**
 * The id half as the committed config writes it: the repository variable `tools/wrangler-config.mjs`
 * splices in at deploy (the lake's `idVar` in `scripts/lake/lakes.mjs`), so the public config names
 * the identity, which a reviewer reads, and not the account's stream. A literal id is accepted too.
 */
export const STREAM_ID_PLACEHOLDER = '${CF_PIPELINE_BROKER_DELIVERY_STREAM_ID}';
/** What the placeholder is judged as: any well-formed id, since the variable's value is not in the repo. */
const SPLICED_STAND_IN = 'f'.repeat(32);

type Config = Record<string, unknown>;

/** The findings for the control plane's config, and one report line per environment. */
export function brokerDeliveryLakeFindings(controlPlane: Config, expected?: string): { findings: string[]; report: string[] } {
  const findings: string[] = [];
  const report: string[] = [];
  for (const env of environmentsOf(controlPlane)) {
    const raw = env.vars[SETTING];
    const apps = brokerDeliveryLakeApps(env.vars[BROKER_DELIVERY_LAKE_APPS_SETTING]);
    if (apps.state === 'refused') {
      findings.push(`${env.name}: ${BROKER_DELIVERY_LAKE_APPS_SETTING} is refused: ${apps.reason}`);
      continue;
    }
    if (apps.state === 'selected' && (env.name !== 'production' || typeof raw !== 'string' || !raw.trim())) {
      findings.push(`${env.name}: ${BROKER_DELIVERY_LAKE_APPS_SETTING} requires ${SETTING} in production`);
      continue;
    }
    if (raw !== undefined && typeof raw !== 'string') {
      findings.push(`${env.name}: ${SETTING} is ${JSON.stringify(raw)}, not a string`);
      continue;
    }
    if (!raw?.trim()) {
      report.push(`${env.name}: not configured (no app is bound, every broker records none of its delivery events)`);
      continue;
    }
    if (env.name !== 'production') {
      findings.push(
        `${env.name}: ${SETTING} is set, and only production may set it: the lake has no test twin, so a pushed app here would write production's lake`,
      );
      continue;
    }
    const spliced = raw.trim().startsWith(`${STREAM_ID_PLACEHOLDER}@`);
    const judged = spliced ? SPLICED_STAND_IN + raw.trim().slice(STREAM_ID_PLACEHOLDER.length) : raw;
    const readiness = brokerDeliveryLakeReadiness(judged, ...(expected === undefined ? [] : [expected]));
    if (readiness.state === 'refused') {
      findings.push(`${env.name}: ${SETTING} ${JSON.stringify(raw)} is refused: ${readiness.reason}`);
    } else if (readiness.state === 'ready') {
      const recipients = apps.state === 'selected' ? [...apps.apps].join(', ') : 'every app';
      report.push(`${env.name}: stream ${spliced ? STREAM_ID_PLACEHOLDER : readiness.stream}, schema ${readiness.schema} (bound for ${recipients} at next upload)`);
    }
  }
  return { findings, report };
}

export function main(root: string): number {
  let configs: Record<string, Config>;
  try {
    configs = readAppConfigs(root);
  } catch (e) {
    console.error(`broker-delivery-lake-preflight: cannot read the wrangler configs: ${(e as Error).message}`);
    return 2;
  }
  const controlPlane = configs[CONTROL_PLANE];
  if (!controlPlane) {
    console.error(`broker-delivery-lake-preflight: apps/${CONTROL_PLANE}/wrangler.jsonc is missing`);
    return 2;
  }
  const { findings, report } = brokerDeliveryLakeFindings(controlPlane);
  for (const line of report) console.log(`  ${line}`);
  if (findings.length > 0) {
    console.error(`\n✗ broker-delivery-lake-preflight: ${findings.length} finding(s) in apps/${CONTROL_PLANE}/wrangler.jsonc:`);
    for (const f of findings) console.error(`  - ${f}`);
    console.error('\nSee docs/architecture/observability.md §4, the delivery broker\'s own deliveries.');
    return 1;
  }
  console.log("✓ broker-delivery-lake-preflight: the delivery-events stream setting is usable wherever it is set");
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(main(repoRoot(import.meta.url)));
