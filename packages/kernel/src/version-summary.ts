import type { SwitchSql } from './system-switch.js';

/** Keep the history in storage. Only the count and the newest git repository cross the host boundary. */
export function versionSummary(db: SwitchSql, slug: string): { versionsTotal: number; gitRepo: string | null } {
  const rows = db.all(
    `SELECT count(*) AS versionsTotal,
            (SELECT json_extract(origin_json, '$.gitRepo') FROM vertical_versions
              WHERE vertical_slug = ? AND json_extract(origin_json, '$.source') = 'git'
                AND json_extract(origin_json, '$.gitRepo') IS NOT NULL
              ORDER BY id DESC LIMIT 1) AS gitRepo
       FROM vertical_versions WHERE vertical_slug = ?`,
    slug, slug,
  );
  const row = rows[0]!;
  return { versionsTotal: Number(row.versionsTotal), gitRepo: typeof row.gitRepo === 'string' ? row.gitRepo : null };
}
