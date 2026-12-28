import { HOME_SCOPE_TYPE, z, type PlatformActorId, type Scope } from '@substrat-run/contracts';
import { ControlPlaneError, type ScopeMigrationStatus } from '@substrat-run/control-plane-client';
import type { HostAdmin } from '@substrat-run/kernel';
import { runningVersionOf } from './platform-scope-stores.js';
import type { ScopeDeployment } from './scope-deployment.js';

/** How long the app has to answer its journal before the scope's migrations are unknown. */
export const MIGRATION_STATUS_DEADLINE_MS = 5_000;

const typedManifest = z.object({
  registry: z.object({ scopeTypes: z.array(z.object({ name: z.string(), modules: z.array(z.string()) })) }),
});

/**
 * The modules a scope of `type` runs under a version's manifest (#2993), or null where the manifest
 * names no such type — every module, which can only over-report what is missing.
 */
function modulesOfType(manifestJson: string | null, type: string): ReadonlySet<string> | null {
  let json: unknown;
  try {
    json = JSON.parse(manifestJson ?? 'null');
  } catch {
    return null;
  }
  const declared = typedManifest.safeParse(json).data?.registry.scopeTypes.find((t) => t.name === type);
  return declared ? new Set(declared.modules) : null;
}

type MigrationScope = Pick<Scope, 'id' | 'vertical' | 'verticalVersionId' | 'servingRef' | 'scopeType'>;

/** The migrations the version a scope runs has for it, from the stored list alone, or why they are not known. The app is not asked. */
async function owedMigrations(
  admin: Pick<HostAdmin, 'verticalServing' | 'versionMigrations' | 'versionManifest'>,
  actor: PlatformActorId,
  scope: MigrationScope,
  deployment: ScopeDeployment | undefined,
): Promise<{ reason: Extract<ScopeMigrationStatus, { known: false }>['reason'] } | { vertical: string; versionId: string; owed: { moduleId: string; version: string }[] }> {
  if (!scope.vertical || !deployment) return { reason: 'no-deployment' };
  const versionId =
    deployment.via === 'serving-script' ? (await runningVersionOf(admin, actor, scope)).versionId
    : deployment.via === 'bound-version' ? scope.verticalVersionId
    : null;
  if (!versionId) return { reason: 'version-unnamed' };
  const declared = await admin.versionMigrations(actor, scope.vertical, versionId);
  if (!declared) return { reason: 'no-migration-list' };
  // A scope runs only its type's modules, so the rest of the version's list is not owed to it.
  const runs = modulesOfType(
    await admin.versionManifest(actor, scope.vertical, versionId),
    scope.scopeType ?? HOME_SCOPE_TYPE,
  );
  return { vertical: scope.vertical, versionId, owed: runs ? declared.filter((m) => runs.has(m.moduleId)) : declared };
}

/** Whether the version a scope runs is known to have no migration for it, so an empty ledger is all it ever had. */
export async function hasNoMigrations(...of: Parameters<typeof owedMigrations>): Promise<boolean> {
  const list = await owedMigrations(...of);
  return 'owed' in list && list.owed.length === 0;
}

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
  admin: Pick<HostAdmin, 'verticalServing' | 'versionMigrations' | 'versionManifest' | 'getVersion'>,
  actor: PlatformActorId,
  scope: MigrationScope,
  deployment: ScopeDeployment | undefined,
  deadlineMs: number = MIGRATION_STATUS_DEADLINE_MS,
): Promise<ScopeMigrationStatus> {
  if (!deployment) return { known: false, reason: 'no-deployment' };
  const list = await owedMigrations(admin, actor, scope, deployment);
  if (!('owed' in list)) return { known: false, reason: list.reason };
  const { vertical, versionId, owed } = list;

  let journal: { moduleId: string; version: string }[];
  try {
    journal = await deployment.client.appliedMigrations(scope.id, { deadlineMs });
  } catch (e) {
    if (!(e instanceof ControlPlaneError)) throw e;
    const silent = !e.malformed && (e.status === 502 || e.status === 503 || e.status === 504);
    return { known: false, reason: silent ? 'app-no-answer' : 'app-refused' };
  }

  const key = (m: { moduleId: string; version: string }) => JSON.stringify([m.moduleId, m.version]);
  const recorded = new Set(journal.map(key));
  const missing = owed
    .filter((m) => !recorded.has(key(m)))
    .map((m) => ({ moduleId: m.moduleId, version: m.version }));
  const version = await admin.getVersion(actor, versionId, vertical);
  return {
    known: true,
    versionId,
    version: version?.version ?? null,
    applied: owed.length - missing.length,
    total: owed.length,
    missing,
  };
}
