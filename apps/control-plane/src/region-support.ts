import { connectionLandingsOfManifestJson, exportsOfManifestJson, importsOfManifestJson } from '@substrat-run/contracts';

/**
 * What a region does not support yet, read from a stored manifest. An app that declares any of it would run half in a region
 * (its work due later, its events and its connections, have no path there yet), so a release that declares it is neither placed
 * nor published. Empty is the only pass: a manifest that is missing, is not JSON or has a field that does not parse is a
 * refusal with its own sentence, never "declares nothing".
 */
export function regionUnsupportedOf(manifestJson: string | null | undefined): string[] {
  const unreadable = ['the release’s manifest cannot be read'];
  if (!manifestJson) return unreadable;
  let manifest: unknown;
  try { manifest = JSON.parse(manifestJson); } catch { return unreadable; }
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) return unreadable;
  const m = manifest as { schedules?: unknown; requires?: unknown };
  const reasons: string[] = [];
  // Absent is what a push with none declared writes; a list, or nothing, is the only readable value.
  if (m.schedules !== undefined) {
    if (!Array.isArray(m.schedules)) reasons.push('its declared schedules cannot be read');
    else if (m.schedules.length > 0) reasons.push('it declares schedules (including a purge of binned rows)');
  }
  if (m.requires !== undefined) {
    if (!Array.isArray(m.requires)) reasons.push('its required capabilities cannot be read');
    else if (m.requires.length > 0) reasons.push('it requires a capability the platform wires (a connector or an issuer)');
  }
  const consumes = importsOfManifestJson(manifestJson);
  if (consumes.kind !== 'none') reasons.push(consumes.kind === 'imports' ? 'it consumes events from other apps' : 'its event imports cannot be read');
  const sends = exportsOfManifestJson(manifestJson);
  if (sends.kind !== 'none') reasons.push(sends.kind === 'exports' ? 'it sends events to other apps' : 'its event exports cannot be read');
  const connections = connectionLandingsOfManifestJson(manifestJson);
  if (connections.kind !== 'none') reasons.push(connections.kind === 'landings' ? 'it lands connections' : 'its connection landings cannot be read');
  return reasons;
}

/** The sentence a staff member reads: a feature not supported in regions yet, and which. */
export const regionUnsupportedSentence = (reasons: string[]) =>
  `Not supported in regions yet: ${reasons.join('; ')}.`;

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
