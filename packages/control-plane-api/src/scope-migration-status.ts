import type { PlatformActorId, Scope } from '@substrat-run/contracts';
import { ControlPlaneError, type ScopeMigrationStatus } from '@substrat-run/control-plane-client';
import type { HostAdmin } from '@substrat-run/kernel';
import { runningVersionOf } from './platform-scope-stores.js';
import type { ScopeDeployment } from './scope-deployment.js';

/** How long the app has to answer its journal before the scope's migrations are unknown. */
export const MIGRATION_STATUS_DEADLINE_MS = 5_000;

/**
 * One scope's migrations, measured now: the app's journal against the list stored for the version
 * the scope runs. Nothing is stored, and nothing here runs a migration — the journal read reaches
 * the scope's object without the migration pass an operation would start.
 *
 * Every step that cannot be established answers `known: false`. In particular the version is only
 * named when the deployment that answers is known to run it: a serving script the pointer does not
 * name, or a deployment reached by slug alone, runs a version the platform cannot state. The app
 * is not asked at all when there is no list to compare with.
 */
export async function scopeMigrationStatus(
  admin: Pick<HostAdmin, 'verticalServing' | 'versionMigrations' | 'getVersion'>,
  actor: PlatformActorId,
  scope: Pick<Scope, 'id' | 'vertical' | 'verticalVersionId' | 'servingRef'>,
  deployment: ScopeDeployment | undefined,
  deadlineMs: number = MIGRATION_STATUS_DEADLINE_MS,
): Promise<ScopeMigrationStatus> {
  if (!scope.vertical || !deployment) return { known: false, reason: 'no-deployment' };
  const versionId =
    deployment.via === 'serving-script' ? (await runningVersionOf(admin, actor, scope)).versionId
    : deployment.via === 'bound-version' ? scope.verticalVersionId
    : null;
  if (!versionId) return { known: false, reason: 'version-unnamed' };
  const declared = await admin.versionMigrations(actor, scope.vertical, versionId);
  if (!declared) return { known: false, reason: 'no-migration-list' };

  let journal: { moduleId: string; version: string }[];
  try {
    journal = await deployment.client.appliedMigrations(scope.id, { deadlineMs });
  } catch (e) {
    if (!(e instanceof ControlPlaneError)) throw e;
    const silent = e.status === 502 || e.status === 503 || e.status === 504;
    return { known: false, reason: silent ? 'app-no-answer' : 'app-refused' };
  }

  const key = (m: { moduleId: string; version: string }) => JSON.stringify([m.moduleId, m.version]);
  const recorded = new Set(journal.map(key));
  const missing = declared
    .filter((m) => !recorded.has(key(m)))
    .map((m) => ({ moduleId: m.moduleId, version: m.version }));
  const version = await admin.getVersion(actor, versionId, scope.vertical);
  return {
    known: true,
    versionId,
    version: version?.version ?? null,
    applied: declared.length - missing.length,
    total: declared.length,
    missing,
  };
}
