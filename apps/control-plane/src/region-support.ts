import { regionUnsupportedOf } from '@substrat-run/contracts';

export interface RegionReads {
  /** `null` for a release or version the registry does not hold. */
  manifestOf(vertical: string, release: string): Promise<string | null>;
}

/** The reasons a release is not for a region, or an empty list. A release the registry holds no manifest for is a reason; a read that FAILS throws, so a pass stops instead of judging. */
export async function regionUnsupportedOfRelease(reads: RegionReads, vertical: string, release: string): Promise<string[]> {
  return regionUnsupportedOf(await reads.manifestOf(vertical, release));
}


/** The platform's own read of a version's stored manifest, the way `versionImports` is: unaudited, since it is code metadata read every pass. */
export function regionManifestReader(env: { CONTROL_PLANE: DurableObjectNamespace }): RegionReads['manifestOf'] {
  return async (vertical, release) => {
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as { readVersion(id: string): Promise<{ vertical_slug: string; manifest_json: string | null } | undefined> };
    const version = await stub.readVersion(release);
    return version && version.vertical_slug === vertical ? version.manifest_json : null;
  };
}
