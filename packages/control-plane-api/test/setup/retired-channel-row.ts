import Database from 'better-sqlite3';
import { join } from 'node:path';
import { ulid } from '@substrat-run/kernel';

/**
 * A promotion on a channel that has since been retired, as a directory from before still holds it.
 * Written by SQL: nothing can promote onto such a channel today.
 */
export function plantRetiredChannelMove(dir: string, slug: string, versionId: string, fromVersionId: string | null): void {
  const db = new Database(join(dir, '_directory.sqlite'));
  try {
    db.prepare(
      `INSERT INTO vertical_channel_history (id, vertical_slug, channel, version_id, from_version_id, actor, at)
       VALUES (?, ?, 'dev', ?, ?, ?, ?)`,
    ).run(ulid(), slug, versionId, fromVersionId, ulid(), '2026-07-01T00:00:00.000Z');
  } finally {
    db.close();
  }
}
