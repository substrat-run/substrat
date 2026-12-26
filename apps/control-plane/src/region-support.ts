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

/** What the region runs, for judging a NEW release: what it said within the last quarter hour, else nothing. What a scope already serves is never judged by this. */
export async function regionRunsOf(db: D1Database, regionId: string, now: number = Date.now()): Promise<string[]> {
  const { build, answeredAt } = await regionStatusOf(db, regionId);
  return build && answeredAt && now - Date.parse(answeredAt) <= REGION_BUILD_FRESH_MS ? build.runs : [];
}


/** The platform's own read of a version's stored manifest, the way `versionImports` is: unaudited, since it is code metadata read every pass. */
export function regionManifestReader(env: { CONTROL_PLANE: DurableObjectNamespace }): RegionReads['manifestOf'] {
  return async (vertical, release) => {
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as { readVersion(id: string): Promise<{ vertical_slug: string; manifest_json: string | null } | undefined> };
    const version = await stub.readVersion(release);
    return version && version.vertical_slug === vertical ? version.manifest_json : null;
  };
}
