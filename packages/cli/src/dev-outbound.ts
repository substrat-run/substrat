/** `substrat dev`'s declared outbound hosts (#3379), loaded on demand by `dev.ts`. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEV_CONNECTORS_ENV, DEV_OUTBOUND_ENV, outboundHost, publicReadDeclarationOf, z, type DevConnectorMode } from '@substrat-run/contracts';
import { ANY_OUTBOUND_ENV, DEV_EGRESS_ENV } from './dev-env.js';
import type { LocalOutbound } from './local-egress.js';

/** The `substrat` block of a project's package.json, empty when there is none to read. */
function declaredBlock(project: string): { slug?: unknown; outbound?: unknown; publicRead?: unknown } {
  try {
    return (JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')) as { substrat?: Record<string, unknown> }).substrat ?? {};
  } catch {
    return {};
  }
}

/**
 * The declared outbound surface (package.json `substrat.outbound`, #303), as a push sends it: `[]`
 * when undeclared. A local run of a connector is held to it. A declaration a push would refuse is
 * not handed over, so the run holds the connector to nothing, and says why.
 */
export function devOutbound(project: string): { hosts: string[] } | { problem: string } {
  const raw = declaredBlock(project).outbound;
  if (raw === undefined) return { hosts: [] };
  const parsed = z.array(outboundHost).max(32).safeParse(raw);
  if (parsed.success) return { hosts: parsed.data };
  const issue = parsed.error.issues[0];
  return { problem: `package.json substrat.outbound is not a list of hosts a push accepts (${issue?.path.join('.') || 'outbound'}: ${issue?.message ?? 'invalid'})` };
}

/**
 * What an app's own `fetch` is held to in a local run (D-93 Q1), and the problem with the declaration
 * when a push would refuse it: then the run is held to no host, as a connector's is.
 */
export function localOutboundOf(project: string): { outbound: LocalOutbound; problem?: string } {
  const { slug, publicRead } = declaredBlock(project);
  const declared = devOutbound(project);
  let read = false;
  let problem = 'problem' in declared ? declared.problem : undefined;
  try {
    read = publicReadDeclarationOf(publicRead, 'package.json substrat') !== undefined;
  } catch (error) {
    problem ??= error instanceof Error ? error.message : String(error);
  }
  return {
    outbound: { slug: typeof slug === 'string' ? slug : null, hosts: 'hosts' in declared ? declared.hosts : [], publicRead: read },
    ...(problem === undefined ? {} : { problem }),
  };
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
  log(`warning: ${outbound.problem}; outbound calls are refused every host`);
}

/**
 * Hold the app's own `fetch` to the same hosts (D-93 Q1), through a preload in the dev script's
 * processes; with `any` (`--any-outbound`, or the variable a surrounding run set) it is left alone.
 * A preload that cannot load is one warning and no hold: it must not stop the dev script.
 */
export function applyDevEgress(project: string, env: NodeJS.ProcessEnv, any: boolean): void {
  if (any || env[ANY_OUTBOUND_ENV] === '1') {
    env[ANY_OUTBOUND_ENV] = '1';
    delete env[DEV_EGRESS_ENV];
    return;
  }
  env[DEV_EGRESS_ENV] = JSON.stringify({ project, outbound: localOutboundOf(project).outbound });
  const preload = new URL('./dev-egress-preload.js', import.meta.url).href;
  // Unset on a failure, so the processes below this one neither try again nor repeat the warning.
  const name = JSON.stringify(DEV_EGRESS_ENV);
  const source = `if(process.env[${name}]){try{await import(${JSON.stringify(preload)})}catch(error){delete process.env[${name}];process.stderr.write("warning: this run's outbound calls are not held to the declared hosts: "+String(error)+"\\n")}}`;
  env.NODE_OPTIONS = [env.NODE_OPTIONS, `--import=data:text/javascript;base64,${Buffer.from(source).toString('base64')}`].filter(Boolean).join(' ');
}
