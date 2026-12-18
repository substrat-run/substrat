/**
 * An outside connector release's own record (#2614, K-70): for each `(provider, digest)`, the newest
 * upload row naming it and the newest approval or revoke row naming it. The control plane reads a
 * release's state here (`control-plane-api`'s `outside-connectors.ts`): whether an upload is a repeat,
 * a release's live approval, a provider's current release and the providers the catalog lists. It read
 * them from the admin log, which may keep only a window (K-70), and an approval older than the window
 * would then have read as none.
 *
 * The admin rows stay what is written. Two statements are the only writers of
 * this table, one per half (`UPLOAD_CATCH_UP`, `DECISION_CATCH_UP`): each takes the newest row of its kind per release and replaces the record's half only
 * with a NEWER one (admin ids are ULIDs in write order), so neither moves it back, whatever the admin
 * log still holds. Both adapters run them after every row of the three actions, in the unit that writes
 * it (`adminRecordCatchUpsOf`), on every start of the directory, and after a restore. That covers a
 * directory that predates the table, and a row written by code that predates it (a rollback).
 */
import { OUTSIDE_CONNECTOR_RELEASE_ACTIONS, type OutsideConnectorReleaseAudit } from '@substrat-run/contracts';
import type { SwitchSql } from './system-switch.js';

export const OUTSIDE_CONNECTOR_RELEASES_DDL = `
  CREATE TABLE IF NOT EXISTS outside_connector_releases (
    provider           TEXT NOT NULL,
    digest             TEXT NOT NULL,
    upload_admin_id    TEXT,
    upload_at          TEXT,
    decision           TEXT CHECK (decision IS NULL OR decision IN ('approve', 'revoke')),
    decision_admin_id  TEXT,
    decision_actor     TEXT,
    decision_at        TEXT,
    decision_entry     TEXT,
    PRIMARY KEY (provider, digest)
  );
  CREATE INDEX IF NOT EXISTS outside_connector_releases_decided
    ON outside_connector_releases (decision_admin_id);
`;

const { upload: UPLOAD, approve: APPROVE, revoke: REVOKE } = OUTSIDE_CONNECTOR_RELEASE_ACTIONS;

/** The newest upload row per release, into the record's upload half. */
const UPLOAD_CATCH_UP = `
  INSERT INTO outside_connector_releases (provider, digest, upload_admin_id, upload_at)
  SELECT provider, digest, id, at FROM (
    SELECT json_extract(after, '$.provider') AS provider, json_extract(after, '$.digest') AS digest, id, at,
           ROW_NUMBER() OVER (PARTITION BY json_extract(after, '$.provider'), json_extract(after, '$.digest') ORDER BY id DESC) AS n
      FROM _substrat_admin_log
     WHERE action = '${UPLOAD}'
  )
   WHERE n = 1 AND typeof(provider) = 'text' AND typeof(digest) = 'text'
  ON CONFLICT (provider, digest) DO UPDATE SET upload_admin_id = excluded.upload_admin_id, upload_at = excluded.upload_at
   WHERE outside_connector_releases.upload_admin_id IS NULL OR excluded.upload_admin_id > outside_connector_releases.upload_admin_id
`;

/** The newest approval or revoke row per release, into the record's decision half, its row kept whole. */
const DECISION_CATCH_UP = `
  INSERT INTO outside_connector_releases (provider, digest, decision, decision_admin_id, decision_actor, decision_at, decision_entry)
  SELECT provider, digest, decision, id, actor, at, after FROM (
    SELECT json_extract(after, '$.provider') AS provider, json_extract(after, '$.digest') AS digest,
           CASE action WHEN '${APPROVE}' THEN 'approve' ELSE 'revoke' END AS decision, id, actor, at, after,
           ROW_NUMBER() OVER (PARTITION BY json_extract(after, '$.provider'), json_extract(after, '$.digest') ORDER BY id DESC) AS n
      FROM _substrat_admin_log
     WHERE action IN ('${APPROVE}', '${REVOKE}')
  )
   WHERE n = 1 AND typeof(provider) = 'text' AND typeof(digest) = 'text'
  ON CONFLICT (provider, digest) DO UPDATE SET
         decision = excluded.decision, decision_admin_id = excluded.decision_admin_id, decision_actor = excluded.decision_actor,
         decision_at = excluded.decision_at, decision_entry = excluded.decision_entry
   WHERE outside_connector_releases.decision_admin_id IS NULL OR excluded.decision_admin_id > outside_connector_releases.decision_admin_id
`;

/**
 * K-70: the records an admin row is the source of, by the row's action: the statements an adapter runs
 * after writing a row of that action, in the same unit, so the record never trails its row. Every one is
 * idempotent and moves its record only forward, which is what lets an adapter also run them all on
 * every start and after a restore ({@link ALL_ADMIN_RECORD_CATCH_UPS}).
 */
const ADMIN_RECORD_CATCH_UPS: Readonly<Record<string, readonly string[]>> = {
  [UPLOAD]: [UPLOAD_CATCH_UP],
  [APPROVE]: [DECISION_CATCH_UP],
  [REVOKE]: [DECISION_CATCH_UP],
};

/** The catch-ups a row of `action` is followed by, in its unit; none for an action no record follows. */
export const adminRecordCatchUpsOf = (action: string): readonly string[] =>
  Object.hasOwn(ADMIN_RECORD_CATCH_UPS, action) ? ADMIN_RECORD_CATCH_UPS[action]! : [];

/** Every statement {@link adminRecordCatchUpsOf} answers, once each: what a start and a restore run. */
export const ALL_ADMIN_RECORD_CATCH_UPS: readonly string[] = [...new Set(Object.values(ADMIN_RECORD_CATCH_UPS).flat())];

/** One release's record. */
export interface OutsideConnectorReleaseRecord {
  readonly provider: string;
  readonly digest: string;
  /** The newest upload row naming it, or null when none was recorded (an approval of bytes whose upload row failed). */
  readonly upload: { readonly adminId: string; readonly at: string } | null;
  /** The newest approval or revoke row naming it: the release's live approval when it is one. Null while it has neither. */
  readonly decision: {
    readonly adminId: string;
    readonly actor: string;
    readonly at: string;
    readonly entry: Extract<OutsideConnectorReleaseAudit, { action: 'approve' | 'revoke' }>;
  } | null;
}

/** Which records a read returns: one release, one provider's, or every provider's, newest decision first. */
export interface OutsideConnectorReleaseFilter {
  readonly provider?: string;
  readonly digest?: string;
  /** Only releases with an approval or a revoke. */
  readonly decided?: boolean;
  /** At most this many, at most {@link OUTSIDE_CONNECTOR_RELEASE_READ_MAX}. */
  readonly limit: number;
}

/** The most records one read returns. */
export const OUTSIDE_CONNECTOR_RELEASE_READ_MAX = 500;

/**
 * Records, newest decision first and then newest upload first. A limit outside 1 to
 * {@link OUTSIDE_CONNECTOR_RELEASE_READ_MAX} is refused, never clamped.
 */
export function readOutsideConnectorReleases(db: SwitchSql, filter: OutsideConnectorReleaseFilter): OutsideConnectorReleaseRecord[] {
  if (!Number.isInteger(filter.limit) || filter.limit < 1 || filter.limit > OUTSIDE_CONNECTOR_RELEASE_READ_MAX) {
    throw new RangeError(`an outside connector release read takes a limit of 1 to ${OUTSIDE_CONNECTOR_RELEASE_READ_MAX}`);
  }
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.provider !== undefined) {
    where.push('provider = ?');
    params.push(filter.provider);
  }
  if (filter.digest !== undefined) {
    where.push('digest = ?');
    params.push(filter.digest);
  }
  if (filter.decided) where.push('decision IS NOT NULL');
  const rows = db.all(
    `SELECT provider, digest, upload_admin_id, upload_at, decision, decision_admin_id, decision_actor, decision_at, decision_entry
       FROM outside_connector_releases ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY decision_admin_id IS NULL, decision_admin_id DESC, upload_admin_id DESC
      LIMIT ?`,
    ...params,
    filter.limit,
  );
  return rows.map((r) => ({
    provider: String(r['provider']),
    digest: String(r['digest']),
    upload: r['upload_admin_id'] == null ? null : { adminId: String(r['upload_admin_id']), at: String(r['upload_at']) },
    decision: r['decision_admin_id'] == null
      ? null
      : {
          adminId: String(r['decision_admin_id']),
          actor: String(r['decision_actor']),
          at: String(r['decision_at']),
          entry: { ...(JSON.parse(String(r['decision_entry'])) as object), action: r['decision'] } as NonNullable<OutsideConnectorReleaseRecord['decision']>['entry'],
        },
  }));
}
