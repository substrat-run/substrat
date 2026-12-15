import { utf8Length, versionOrigin, type ProjectRepositoryStatus, type TenantId, type VersionOrigin } from '@substrat-run/contracts';
import type { SwitchSql } from './system-switch.js';
import { deriveVersionMigrationDigest } from './version-migrations.js';
import { versionSummary } from './version-summary.js';

export interface DeploymentSnapshot {
  repository?: ProjectRepositoryStatus;
  slug: string;
  ownerTenant: TenantId;
  name: string;
  source: string;
  listed: boolean;
  versionsTotal: number;
  gitRepo: string | null;
  channels: { channel: string; versionId: string; servingVersionId: string | null }[];
  versions: {
    id: string;
    version: string;
    migrationDigest: string;
    previousDigest: string | null;
    admission: string;
    admissionNote: string | null;
    deploymentRef: string | null;
    createdAt: string;
    retiresAt: string | null;
    origin: VersionOrigin | null;
  }[];
}

export interface DeploymentPage {
  entries: DeploymentSnapshot[];
  nextCursor: string | null;
}

type RecordRead = (
  method: 'listVerticals' | 'listVersions' | 'getVersion' | 'listChannels',
  params: { verticalSlug?: string; versionId?: string; ownerTenant?: TenantId },
  count: number,
) => void;

// One directory trip. Fixed-size statements (at most three binds), no manifest or history
// in the answer. Leave room for the envelope, and fall back to ordinary reads if even
// one app won't fit. Never advance the cursor past an omitted app.
export async function deploymentPage(
  db: SwitchSql, ownerTenant: TenantId, cursor: string, limit: number, record: RecordRead,
  repositories?: ReadonlyMap<string, ProjectRepositoryStatus>,
): Promise<DeploymentPage | null> {
  const size = Math.min(50, limit);
  const apps = db.all(
    `SELECT slug, name, source, listed, serving_version_id, built_for_scope FROM verticals
      WHERE owner_tenant = ? AND slug > ? ORDER BY slug LIMIT ?`,
    ownerTenant, cursor, size + 1,
  );
  record('listVerticals', { ownerTenant }, apps.length);
  const entries: DeploymentSnapshot[] = [];
  let entriesBytes = 0;
  for (const app of apps.slice(0, size)) {
    const slug = String(app.slug);
    const params = { verticalSlug: slug };
    const channels = db.all(
      "SELECT version_id FROM vertical_channels WHERE vertical_slug = ? AND channel = 'prod'", slug,
    ).map((r) => ({
      channel: 'prod', versionId: String(r.version_id), servingVersionId: app.serving_version_id as string | null,
    }));
    record('listChannels', params, channels.length);
    const summary = versionSummary(db, slug);
    record('listVersions', params, 1);
    const versions: DeploymentSnapshot['versions'] = [];
    // The channel may have moved while its serving script still runs another version.
    const ids = new Set(channels.flatMap((c) => [c.versionId, c.servingVersionId]));
    const columns = `SELECT id, version, migration_digest, migration_digest_derived, admission,
      admission_note, deployment_ref, origin_json, retires_at, created_at
      FROM vertical_versions WHERE vertical_slug = ?`;
    const latest = db.all(columns + ' ORDER BY id DESC LIMIT 1', slug);
    record('listVersions', params, latest.length);
    const selected = [...latest];
    for (const versionId of ids) {
      if (!versionId || versionId === latest[0]?.id) continue;
      const served = db.all(columns + ' AND id = ?', slug, versionId);
      record('getVersion', { ...params, versionId }, served.length);
      selected.push(...served);
    }
    for (const v of selected) {
      const id = String(v.id);
      const previous = db.all(
        `SELECT id, migration_digest, migration_digest_derived FROM vertical_versions
          WHERE vertical_slug = ? AND id < ? ORDER BY id DESC LIMIT 1`, slug, id,
      );
      record('listVersions', params, previous.length);
      const digest = async (row: Record<string, unknown>) => row.migration_digest_derived === null
        ? (await deriveVersionMigrationDigest(db, String(row.id))) ?? String(row.migration_digest)
        : String(row.migration_digest);
      versions.push({
        id, version: String(v.version), admission: String(v.admission),
        migrationDigest: await digest(v), previousDigest: previous[0] ? await digest(previous[0]) : null,
        admissionNote: v.admission_note as string | null, deploymentRef: v.deployment_ref as string | null,
        createdAt: String(v.created_at), retiresAt: v.retires_at as string | null,
        origin: v.origin_json ? versionOrigin.parse(JSON.parse(String(v.origin_json))) : null,
      });
    }
    const row: DeploymentSnapshot = {
      ...(repositories && !app.built_for_scope && { repository: repositories.get(slug) ?? { state: 'none' } }),
      slug, ownerTenant, name: String(app.name), source: String(app.source), listed: !!app.listed,
      ...summary, channels, versions,
    };
    entriesBytes += utf8Length(JSON.stringify(row)) + (entries.length ? 1 : 0);
    // Only the candidate last row supplies the cursor. Count it in the wire
    // envelope, not in the running total carried into the next iteration.
    const nextCursor = entries.length + 1 < apps.length ? slug : null;
    const envelopeBytes = utf8Length(JSON.stringify({ entries: [], nextCursor, deployments: true }));
    if (entriesBytes + envelopeBytes > 1024 * 1024) {
      if (!entries.length) return null;
      break;
    }
    entries.push(row);
  }
  return { entries, nextCursor: entries.length < apps.length ? entries.at(-1)!.slug : null };
}
