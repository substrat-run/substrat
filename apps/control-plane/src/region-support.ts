import { fleetRegionBuild, regionUnsupportedOf, type FleetRegionBuild } from '@substrat-run/contracts';

export interface RegionReads {
  /** `null` for a release or version the registry does not hold. */
  manifestOf(vertical: string, release: string): Promise<string | null>;
}

/** The reasons a release is not for a region, or an empty list. A release the registry holds no manifest for is a reason; a read that FAILS throws, so a pass stops instead of judging. */
export async function regionUnsupportedOfRelease(reads: RegionReads, vertical: string, release: string, runs: readonly string[] = []): Promise<string[]> {
  return regionUnsupportedOf(await reads.manifestOf(vertical, release), runs);
}

/** An answer older than this says nothing about what the region runs now: it counts as running nothing, for NEW support only. */
export const REGION_BUILD_FRESH_MS = 15 * 60_000;

/** What a region last said about itself: the build (null when it never answered) and when. */
export async function regionStatusOf(db: D1Database, regionId: string): Promise<{ build: FleetRegionBuild | null; answeredAt: string | null; acceptedPassAt: string | null }> {
  const row = await db.prepare('SELECT build, answered_at, accepted_pass_at FROM fleet_region_status WHERE region_id = ?').bind(regionId)
    .first<{ build: string | null; answered_at: string | null; accepted_pass_at: string | null }>();
  const parsed = row?.build ? fleetRegionBuild.safeParse(JSON.parse(row.build)) : undefined;
  return { build: parsed?.success ? parsed.data : null, answeredAt: row?.answered_at ?? null, acceptedPassAt: row?.accepted_pass_at ?? null };
}

/** The nodes the control plane expects the region to have, and how the nodes that registered differ: a region is only as capable as ALL its nodes. */
export function regionNodeDifference(expected: readonly string[], registered: readonly string[]): { missing: string[]; unexpected: string[] } {
  return { missing: expected.filter((n) => !registered.includes(n)).sort(), unexpected: registered.filter((n) => !expected.includes(n)).sort() };
}

/**
 * What the region runs, for judging a NEW release: what it said within the last quarter hour, and a name only when EVERY node expected for the
 * region (`fleet_region_nodes`) is among the nodes that said they run it. A node that has said nothing (an older build, or one with no request
 * yet) is in no list, so it takes every name away; a node recorded but not expected is ignored, so a removed node's stale record neither helps
 * nor holds back. A region with no expected nodes cannot be checked. What a scope already serves is never judged by this.
 */
export async function regionRunsOf(db: D1Database, regionId: string, now: number = Date.now()): Promise<string[]> {
  const { build, answeredAt } = await regionStatusOf(db, regionId);
  if (!build || !answeredAt || now - Date.parse(answeredAt) > REGION_BUILD_FRESH_MS) return [];
  const expected = (await db.prepare('SELECT node_id FROM fleet_region_nodes WHERE region_id = ?').bind(regionId).all<{ node_id: string }>()).results.map((r) => r.node_id);
  if (expected.length === 0) return [];
  // A claim naming who runs what but not who is registered cannot be judged (a clipped one claims nothing).
  if (build.registered.length === 0 && Object.keys(build.runsBy).length > 0) return [];
  // Every expected node must run a name, and so must every recorded node that is not expected yet (or any longer): one that lacks it takes it away, one that has it never helps.
  const unexpected = build.registered.filter((node) => !expected.includes(node));
  return Object.entries(build.runsBy).filter(([, nodes]) => [...expected, ...unexpected].every((node) => nodes.includes(node))).map(([name]) => name).sort();
}

/** The platform's own read of a version's stored manifest, the way `versionImports` is: unaudited, since it is code metadata read every pass. */
export function regionManifestReader(env: { CONTROL_PLANE: DurableObjectNamespace }): RegionReads['manifestOf'] {
  return async (vertical, release) => {
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as { readVersion(id: string): Promise<{ vertical_slug: string; manifest_json: string | null } | undefined> };
    const version = await stub.readVersion(release);
    return version && version.vertical_slug === vertical ? version.manifest_json : null;
  };
}
