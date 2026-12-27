import { DurableObject } from 'cloudflare:workers';
import { fleetRegionBuild, type FleetRegionBuild } from '@substrat-run/contracts';
import { nodeAddressesIncomplete, type EgressEnv } from './region-egress.js';

/**
 * What this build runs, by name. A region says it to the control plane (`fleetRegionBuild`), which holds a release back from a region
 * that does not run what the release declares. Empty until the work behind a name is built into the region: add the name in the change
 * that makes it run, never before.
 */
declare const __REGION_RUNS_TEST__: string | undefined;
/** A test builds a second, newer bundle with a define; nothing else sets it. */
export const REGION_BUILD_RUNS: readonly string[] = typeof __REGION_RUNS_TEST__ === 'undefined' ? [] : JSON.parse(__REGION_RUNS_TEST__);

declare const __REGION_VERSION__: string | undefined;
export const REGION_VERSION = typeof __REGION_VERSION__ === 'undefined' ? 'dev' : __REGION_VERSION__;

export interface BuildEnv {
  /** This node's own name, set by its boot. Without it a node cannot be told from another, so it claims to run nothing. */
  REGION_NODE_ID?: string;
  BUILDS?: DurableObjectNamespace<RegionBuilds>;
  /** Milliseconds the answering node keeps the claim; unset means the default. A test sets 0 so a poll reads the record, not a kept claim. */
  REGION_BUILD_KEEP_MS?: string;
}

interface NodeBuild { node: string; version: string; runs: string[] }

/**
 * One object for the whole cluster: each node writes its own record here when it boots, keyed by its name and overwriting its earlier one.
 * A record only ever restricts: a node that crashed keeps its record until its machine is replaced or provisioning forgets it, which can
 * hold a region back and never claims something a live node lacks.
 */
export class RegionBuilds extends DurableObject {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    ctx.storage.sql.exec('create table if not exists builds (node text primary key, version text not null, runs text not null)');
  }

  register(node: string, version: string, runs: string[]): void {
    this.ctx.storage.sql.exec('insert or replace into builds (node, version, runs) values (?, ?, ?)', node, version, JSON.stringify(runs));
  }

  forget(node: string): void {
    this.ctx.storage.sql.exec('delete from builds where node = ?', node);
  }

  summary(): { nodes: number; runs: string[]; runsBy: Record<string, string[]>; registered: string[]; held: NodeBuild[] } {
    const records = this.ctx.storage.sql.exec('select node, version, runs from builds order by node').toArray()
      .map((r) => ({ node: String(r.node), version: String(r.version), runs: JSON.parse(String(r.runs)) as string[] }));
    const union = new Set(records.flatMap((r) => r.runs));
    const runs = [...union].filter((name) => records.every((r) => r.runs.includes(name))).sort();
    const runsBy = Object.fromEntries([...union].sort().map((name) => [name, records.filter((r) => r.runs.includes(name)).map((r) => r.node)]));
    return { nodes: records.length, runs, runsBy, registered: records.map((r) => r.node), held: records.filter((r) => [...union].some((name) => !r.runs.includes(name))).slice(0, 3) };
  }
}

let registered = false;
let cached: { at: number; value: FleetRegionBuild } | undefined;
/** The intersection is kept this long by the node that answers, so a probe does not wake the cluster-wide object each time. */
export const REGION_BUILD_KEEP_MS = 60_000;

/**
 * Say what this node runs, once for the isolate; a request that finds it not done tries again. A node is only known once it has been
 * asked something: its boot makes one request to its own port before it reports ready, so it is registered before the probe could rely on it.
 */
export async function registerNode(env: BuildEnv & EgressEnv & { REGION_EGRESS?: string }): Promise<void> {
  if (registered || !env.REGION_NODE_ID || !env.BUILDS) return;
  // A node that needs the region's addresses and lacks them is credited with nothing: its apps have no way out, so it must not
  // let the region claim what it runs. It registers when it is started again with the list (the environment is read at start).
  if (nodeAddressesIncomplete(env)) return;
  await env.BUILDS.getByName('region').register(env.REGION_NODE_ID, REGION_VERSION, [...REGION_BUILD_RUNS]);
  registered = true;
}

/** The longest version the claim's schema takes. A longer one is never cut (a cut label could name another build): it is reported as unknown. */
const VERSION_MAX_CHARS = 64;
const UNKNOWN_VERSION = 'unknown';

/** The longest claim the region sends: a reply the control plane would refuse for its size turns the region's health into 'unreachable'. */
const CLAIM_MAX_CHARS = 2500;

/**
 * A claim that fits the schema and the size, or the nearest one that does with less in it: without the nodes that hold the region back, then
 * saying nothing about who runs what (which credits nothing). Never more than was asked.
 */
export function clipped(claim: FleetRegionBuild): FleetRegionBuild {
  const none: FleetRegionBuild = { version: claim.version.length <= VERSION_MAX_CHARS ? claim.version : UNKNOWN_VERSION, runs: [], runsBy: {}, nodes: 0, registered: [], held: [] };
  for (const attempt of [claim, { ...claim, held: [] }, none]) {
    const parsed = fleetRegionBuild.safeParse(attempt);
    if (parsed.success && JSON.stringify(parsed.data).length <= CLAIM_MAX_CHARS) return parsed.data;
  }
  return none;
}

/** What the region's build runs, for a probe's answer: nothing, whenever the node cannot say who it is or reach the record. */
export async function regionBuild(env: BuildEnv & EgressEnv & { REGION_EGRESS?: string }): Promise<FleetRegionBuild> {
  const none: FleetRegionBuild = { version: REGION_VERSION.length <= VERSION_MAX_CHARS ? REGION_VERSION : UNKNOWN_VERSION, runs: [], runsBy: {}, nodes: 0, registered: [], held: [] };
  if (!env.REGION_NODE_ID || !env.BUILDS) return none;
  const now = Date.now();
  const keep = env.REGION_BUILD_KEEP_MS === undefined ? REGION_BUILD_KEEP_MS : Number(env.REGION_BUILD_KEEP_MS) || 0;
  if (cached && now - cached.at < keep) return cached.value;
  try {
    await registerNode(env);
    const summary = await env.BUILDS.getByName('region').summary();
    cached = { at: now, value: clipped({ version: REGION_VERSION, ...summary }) };
    return cached.value;
  } catch {
    return none;
  }
}

/** Test seam: forget this isolate's registration and kept answer. */
export function resetRegionBuild(): void {
  registered = false;
  cached = undefined;
}
