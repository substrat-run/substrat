import { recordedStoreClasses, type HostAdmin, type ReviewedVersion } from '@substrat-run/kernel';
import type { VerticalVersion } from '@substrat-run/contracts';

/**
 * One version as a promote or rebind review reads it: its row, its stored migrations and the
 * Durable Object classes its manifest records. The one composer of what a review binding covers, so
 * no door can compute a binding over less than another shows. Refuses a version of another vertical.
 */
export async function reviewedVersionOf(
  admin: Pick<HostAdmin, 'versionMigrations' | 'versionManifest'>,
  actor: Parameters<HostAdmin['versionManifest']>[0],
  vertical: string,
  version: VerticalVersion,
): Promise<ReviewedVersion> {
  const [migrations, manifestJson] = await Promise.all([
    admin.versionMigrations(actor, vertical, version.id),
    admin.versionManifest(actor, vertical, version.id),
  ]);
  return { ...version, migrations, doClasses: recordedStoreClasses(manifestJson) };
}
