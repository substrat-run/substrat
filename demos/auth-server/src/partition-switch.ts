import { releaseClientRegistrant } from '../db/upgrade.js';
import type { SqlExec } from './introspect.js';
import { partitionOf } from './partition-route.js';

/**
 * The switch that puts a shared issuer's people in partitions (K-71, K-83): off for every issuer
 * until the platform turns it on for one, and only for one that holds no people yet.
 *
 * It is a platform entry in the issuer's delivered configuration, `substrat:partitions` = the
 * partition count, the same kind of entry as `substrat:places` (`places.ts`): the dashboard drops
 * an undeclared key, so no team member can send it. Once on, it stays on at that count. Turning it
 * off, or another count, would leave people where the issuer no longer looks: both are refused.
 * Moving an issuer that already has people into partitions is a person's step (K-71), not built.
 */

/** The delivered entry that turns the switch on. */
export const PARTITIONS_ENTRY = 'substrat:partitions';

/** The count K-71 settled on (the owner's answer of 2026-12-17). */
export const PARTITION_COUNT = 256;

/** The `config` row the switch is kept in. */
const KEY = 'partitions';

/** The tables whose rows are a person's, any one of which makes the issuer hold people. */
const PEOPLE_TABLES = ['user', 'account', 'session', 'verification', 'oauth_consent'] as const;

/** The partition count this issuer's people are in, or `undefined` while they are in its own SQLite. */
export function partitionCount(sql: SqlExec): number | undefined {
  const [row] = sql.exec('SELECT value FROM config WHERE key = ?', KEY).toArray();
  return row === undefined ? undefined : Number(row.value);
}

/** Whether any of the issuer's own person tables holds a row. */
function holdsPeople(sql: SqlExec): boolean {
  return PEOPLE_TABLES.some((table) => sql.exec(`SELECT 1 FROM "${table}" LIMIT 1`).toArray().length > 0);
}

export class PartitionSwitchRefused extends Error {
  override name = 'PartitionSwitchRefused';
}

/**
 * Turn the switch on at `value` partitions: a no-op when it is already on at that count, refused
 * when it is on at another, when the issuer already holds people, or when `value` is not a count
 * (a power of two, `partitionOf` decides). Returns whether this call turned it on.
 *
 * With it on, a client may name a person this object does not hold (`releaseClientRegistrant`),
 * and the same entry delivered again gives that to an issuer switched on before it was done here.
 * Run in a transaction.
 */
export function switchOnPartitions(sql: SqlExec, value: string): boolean {
  const count = Number(value.trim());
  if (!/^\d+$/.test(value.trim()) || count < 2) throw new PartitionSwitchRefused(`${PARTITIONS_ENTRY} must be a partition count, not '${value}'`);
  try {
    partitionOf(0, count);
  } catch {
    throw new PartitionSwitchRefused(`${PARTITIONS_ENTRY} must be a power of two, not ${count}`);
  }
  const current = partitionCount(sql);
  if (current === count) {
    releaseClientRegistrant(sql);
    return false;
  }
  if (current !== undefined) {
    throw new PartitionSwitchRefused(`this issuer's people are in ${current} partitions; re-splitting is not built`);
  }
  if (holdsPeople(sql)) {
    throw new PartitionSwitchRefused('this issuer already holds people; moving them into partitions is a person\u2019s step, not built');
  }
  releaseClientRegistrant(sql);
  sql.exec('INSERT INTO config (key, value) VALUES (?, ?)', KEY, String(count));
  return true;
}
