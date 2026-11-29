/** `substrat dev`'s declared outbound hosts (#3379), loaded on demand by `dev.ts`. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEV_CONNECTORS_ENV, DEV_OUTBOUND_ENV, outboundHost, z, type DevConnectorMode } from '@substrat-run/contracts';

/**
 * The declared outbound surface (package.json `substrat.outbound`, #303), as a push sends it: `[]`
 * when undeclared. A local run of a connector is held to it. A declaration a push would refuse is
 * not handed over, so the run holds the connector to nothing, and says why.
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

/**
 * Hand `env` the declared hosts, or none and one warning when they would not push; and the
 * connector mode `--connectors` names (record or replay), when it names one.
 */
export function applyDevOutbound(project: string, env: NodeJS.ProcessEnv, log: (line: string) => void, connectors?: DevConnectorMode): void {
  if (connectors) env[DEV_CONNECTORS_ENV] = connectors;
  const outbound = devOutbound(project);
  if ('hosts' in outbound) {
    env[DEV_OUTBOUND_ENV] = JSON.stringify(outbound.hosts);
    return;
  }
  delete env[DEV_OUTBOUND_ENV];
  log(`warning: ${outbound.problem}; a local connector call is refused every host`);
}
