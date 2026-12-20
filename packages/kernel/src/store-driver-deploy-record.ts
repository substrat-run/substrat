/**
 * The two facts a store driver's first-rollout gate reads (approval RFC §5 step 5), as records of their
 * own (K-70): the newest attestation, per driver and registration digest, that the control-plane deploy
 * registering it has finished (`rebuildStoreDriver` with `deployFinished`), and, per rollout of a driver
 * that ended good, the admin row it ended on and the registration digest it was moved under. The gate
 * (`control-plane-api`'s `storeDriverDeployVerdict`) read both from the admin log, which may keep only a
 * window (K-70): a good rollout older than the window would then read as not found, and the attestation
 * it was judged against as none.
 *
 * The admin rows stay what is written. The two catch-ups below are the only writers: each takes the
 * newest row of its kind per key and replaces a record only with a NEWER one (admin ids are ULIDs in
 * write order), so neither moves a record back. Both adapters run them after every row of their actions,
 * in the unit that writes it (`adminRecordCatchUpsOf`), on every start of the directory, and after a
 * restore. A driver's records grow with its rollouts and the deploys that changed its basis, which are
 * a person's steps, platform-wide: no tenant adds to them.
 */
import type { SwitchSql } from './system-switch.js';

export const STORE_DRIVER_DEPLOY_RECORDS_DDL = `
  CREATE TABLE IF NOT EXISTS store_driver_attestations (
    driver               TEXT NOT NULL,
    registration_digest  TEXT NOT NULL,
    admin_id             TEXT NOT NULL,
    actor                TEXT NOT NULL,
    at                   TEXT NOT NULL,
    PRIMARY KEY (driver, registration_digest)
  );
  CREATE TABLE IF NOT EXISTS store_driver_good_rollouts (
    driver               TEXT NOT NULL,
    seq                  INTEGER NOT NULL,
    admin_id             TEXT NOT NULL,
    registration_digest  TEXT,
    PRIMARY KEY (driver, seq)
  );
`;

/** The admin action an attestation is written as (`substrat store-driver rebuild --deploy-finished`). */
export const STORE_DRIVER_ATTESTATION_ACTION = 'rebuildStoreDriver';
/** The admin actions a rollout's end is written as. */
export const STORE_DRIVER_ROLLOUT_ACTIONS = ['rollOutStoreDriver', 'rollBackStoreDriver'] as const;

export const STORE_DRIVER_ATTESTATION_CATCH_UP = `
  INSERT INTO store_driver_attestations (driver, registration_digest, admin_id, actor, at)
  SELECT driver, digest, id, actor, at FROM (
    SELECT json_extract(after, '$.driver') AS driver, json_extract(after, '$.registrationDigest') AS digest, id, actor, at,
           ROW_NUMBER() OVER (PARTITION BY json_extract(after, '$.driver'), json_extract(after, '$.registrationDigest') ORDER BY id DESC) AS n
      FROM _substrat_admin_log
     WHERE action = '${STORE_DRIVER_ATTESTATION_ACTION}' AND json_type(after, '$.deployFinished') = 'true'
  )
   WHERE n = 1 AND typeof(driver) = 'text' AND typeof(digest) = 'text'
  ON CONFLICT (driver, registration_digest) DO UPDATE SET admin_id = excluded.admin_id, actor = excluded.actor, at = excluded.at
   WHERE excluded.admin_id > store_driver_attestations.admin_id
`;

export const STORE_DRIVER_GOOD_ROLLOUT_CATCH_UP = `
  INSERT INTO store_driver_good_rollouts (driver, seq, admin_id, registration_digest)
  SELECT driver, seq, id, digest FROM (
    SELECT json_extract(after, '$.driver') AS driver, json_extract(after, '$.seq') AS seq, id,
           CASE json_type(after, '$.registrationDigest') WHEN 'text' THEN json_extract(after, '$.registrationDigest') END AS digest,
           ROW_NUMBER() OVER (PARTITION BY json_extract(after, '$.driver'), json_extract(after, '$.seq') ORDER BY id DESC) AS n
      FROM _substrat_admin_log
     WHERE action IN (${STORE_DRIVER_ROLLOUT_ACTIONS.map((a) => `'${a}'`).join(', ')})
       AND json_extract(after, '$.state') = 'good' AND json_type(after, '$.seq') = 'integer'
  )
   WHERE n = 1 AND typeof(driver) = 'text'
  ON CONFLICT (driver, seq) DO UPDATE SET admin_id = excluded.admin_id, registration_digest = excluded.registration_digest
   WHERE excluded.admin_id > store_driver_good_rollouts.admin_id
`;

/** A driver's newest attestation under one registration digest. */
export interface StoreDriverAttestationRecord {
  /** The `rebuildStoreDriver` row it was taken from. */
  readonly adminId: string;
  readonly actor: string;
  readonly at: string;
}

/** The row a rollout ended good on, and the registration digest it was moved under (null: none recorded). */
export interface StoreDriverGoodRolloutRecord {
  readonly adminId: string;
  readonly registrationDigest: string | null;
}

/** The newest attestation of `driver` under `registrationDigest`, or null. */
export function readStoreDriverAttestation(db: SwitchSql, driver: string, registrationDigest: string): StoreDriverAttestationRecord | null {
  const [r] = db.all('SELECT admin_id, actor, at FROM store_driver_attestations WHERE driver = ? AND registration_digest = ?', driver, registrationDigest);
  return r ? { adminId: String(r['admin_id']), actor: String(r['actor']), at: String(r['at']) } : null;
}

/** The row rollout `seq` of `driver` ended good on, or null when it did not (or no record holds it). */
export function readStoreDriverGoodRollout(db: SwitchSql, driver: string, seq: number): StoreDriverGoodRolloutRecord | null {
  const [r] = db.all('SELECT admin_id, registration_digest FROM store_driver_good_rollouts WHERE driver = ? AND seq = ?', driver, seq);
  if (!r) return null;
  const digest = r['registration_digest'];
  return { adminId: String(r['admin_id']), registrationDigest: typeof digest === 'string' ? digest : null };
}
