/**
 * The provider's hold around an outside connector release (#2614, outside-connectors.md §3), in the
 * directory: the DDL both adapters build and the statements both run, so the two cannot part.
 *
 * - **A start** is a lease row, written before a call reads the release's approval. A revoke written
 *   first is then read, and the call is refused; a revoke written after waits for the row to end or run
 *   out (`outsideConnectorStartsPendingIn`). The row is gone when the call returns, and a row whose
 *   lease ran out is cleared by a later start, of any release, so the table holds the calls in flight
 *   and never grows with time.
 * - **A delivery's stamp** is the release its first start ran. Every later start of the delivery runs
 *   that release, whatever its connection has moved to, and a normal revoke of it is refused until the
 *   delivery settles (`outsideReleaseHoldersIn`). Settled stamps are deleted, so the table holds the
 *   deliveries still owed. A stamp moves with a delivery whose connection was replaced, and one older
 *   than the drain could still be retrying (`OUTSIDE_CONNECTOR_DELIVERY_HOLD_MS`) holds nothing, and is
 *   cleared by a later start or by a revoke of its release.
 *
 * Both tables are platform-wide, beside the release approvals they guard: a revoke reads them across
 * every tenant, as it reads the connections that select a release.
 */
import { OUTSIDE_CONNECTOR_START_LEASE_MS, type ConnectionId, type OutsideConnectorStart, type OutsideConnectorStartAsk, type OutsideReleaseHolders } from '@substrat-run/contracts';
import type { SwitchSql } from './system-switch.js';

export const OUTSIDE_CONNECTOR_HOLD_DDL = `
  CREATE TABLE IF NOT EXISTS outside_connector_starts (
    start_id          TEXT PRIMARY KEY,
    provider          TEXT NOT NULL,
    digest            TEXT NOT NULL,
    connection_id     TEXT NOT NULL,
    lease_expires_at  TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS outside_connector_starts_release
    ON outside_connector_starts (provider, digest, lease_expires_at);
  CREATE INDEX IF NOT EXISTS outside_connector_starts_lease
    ON outside_connector_starts (lease_expires_at);
  CREATE TABLE IF NOT EXISTS outside_connector_deliveries (
    delivery_key   TEXT PRIMARY KEY,
    tenant_id      TEXT NOT NULL,
    provider       TEXT NOT NULL,
    digest         TEXT NOT NULL,
    connection_id  TEXT NOT NULL,
    stamped_at     TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS outside_connector_deliveries_release
    ON outside_connector_deliveries (provider, digest);
  CREATE INDEX IF NOT EXISTS outside_connector_deliveries_stamped
    ON outside_connector_deliveries (stamped_at);
`;


/** How many run-out starts, and how many stamps past their horizon, one start clears at most. */
export const OUTSIDE_CONNECTOR_HOLD_SWEEP = 50;

/**
 * Write a start (the shared hold). One unit with the caller's transaction: a delivery's stamp is written
 * if it has none and read back, and the lease row names the release the stamp holds. Expired leases of
 * the same release are cleared first.
 */
export function beginOutsideConnectorStartIn(sql: SwitchSql, ask: OutsideConnectorStartAsk, at: { nowMs: number; startId: string }): OutsideConnectorStart {
  // A lease covers the call reaching the script, not the call, and never runs longer than the contract's:
  // a revoke waits that long at most, so a longer lease could outlive the wait.
  if (!Number.isInteger(ask.leaseMs) || ask.leaseMs <= 0 || ask.leaseMs > OUTSIDE_CONNECTOR_START_LEASE_MS) {
    throw new Error(`a start's lease is a whole number of milliseconds, 1 to ${OUTSIDE_CONNECTOR_START_LEASE_MS}`);
  }
  const now = new Date(at.nowMs).toISOString();
  // Every start clears, a bounded batch at a time, what nothing else will: a lease run out whose end
  // was never written, and a stamp past its horizon whose delivery never returned to its handler (its
  // scope reaped, its tenant ended, its settle failed). So neither table grows with time, revokes or not.
  sql.run(
    'DELETE FROM outside_connector_starts WHERE start_id IN (SELECT start_id FROM outside_connector_starts WHERE lease_expires_at <= ? LIMIT ?)',
    now, OUTSIDE_CONNECTOR_HOLD_SWEEP,
  );
  sql.run(
    'DELETE FROM outside_connector_deliveries WHERE delivery_key IN (SELECT delivery_key FROM outside_connector_deliveries WHERE stamped_at <= ? LIMIT ?)',
    new Date(at.nowMs - OUTSIDE_CONNECTOR_DELIVERY_HOLD_MS).toISOString(), OUTSIDE_CONNECTOR_HOLD_SWEEP,
  );
  let digest = ask.digest;
  if (ask.delivery) {
    sql.run(
      'INSERT OR IGNORE INTO outside_connector_deliveries (delivery_key, tenant_id, provider, digest, connection_id, stamped_at) VALUES (?, ?, ?, ?, ?, ?)',
      ask.delivery.key, ask.delivery.tenantId, ask.provider, ask.digest, ask.connectionId, now,
    );
    const stamped = sql.all('SELECT provider, digest, connection_id FROM outside_connector_deliveries WHERE delivery_key = ?', ask.delivery.key)[0] as
      | { provider: string; digest: string; connection_id: string }
      | undefined;
    if (!stamped) throw new Error(`delivery ${ask.delivery.key} carries no stamp after it was written`);
    if (stamped.provider !== ask.provider) throw new Error(`delivery ${ask.delivery.key} is stamped for another provider than this start names`);
    if (stamped.connection_id === ask.connectionId) {
      digest = stamped.digest;
    } else {
      // The tenant connected again while the delivery was owed: the stamped connection is revoked (or
      // gone), and the live one now carries the provider's deliveries. The delivery moves to it, with
      // the release it selects, so the event reaches the tenant's provider and the old release is no
      // longer held by a delivery that will not run it. A stamped connection still live is another
      // account, and moving to it would be a choice nothing made.
      const prior = sql.all('SELECT revoked_at FROM _substrat_connections WHERE id = ?', stamped.connection_id)[0] as { revoked_at: string | null } | undefined;
      if (prior && prior.revoked_at === null) {
        throw new Error(`delivery ${ask.delivery.key} is stamped for connection ${stamped.connection_id}, which is live and not the one this start names`);
      }
      sql.run(
        'UPDATE outside_connector_deliveries SET digest = ?, connection_id = ?, stamped_at = ? WHERE delivery_key = ?',
        ask.digest, ask.connectionId, now, ask.delivery.key,
      );
    }
  }
  const leaseExpiresAt = new Date(at.nowMs + ask.leaseMs).toISOString();
  sql.run(
    'INSERT INTO outside_connector_starts (start_id, provider, digest, connection_id, lease_expires_at) VALUES (?, ?, ?, ?, ?)',
    at.startId, ask.provider, digest, ask.connectionId, leaseExpiresAt,
  );
  return { startId: at.startId, digest, leaseExpiresAt };
}

/** A start's call returned: its row goes. */
export function endOutsideConnectorStartIn(sql: SwitchSql, startId: string): void {
  sql.run('DELETE FROM outside_connector_starts WHERE start_id = ?', startId);
}

/** A delivery settled: its stamp goes. */
export function settleOutsideConnectorDeliveryIn(sql: SwitchSql, key: string): void {
  sql.run('DELETE FROM outside_connector_deliveries WHERE delivery_key = ?', key);
}

/** The latest lease end among the release's starts not ended and not run out, or null. */
export function outsideConnectorStartsPendingIn(sql: SwitchSql, provider: string, digest: string, nowMs: number): string | null {
  const row = sql.all(
    'SELECT MAX(lease_expires_at) AS until FROM outside_connector_starts WHERE provider = ? AND digest = ? AND lease_expires_at > ?',
    provider, digest, new Date(nowMs).toISOString(),
  )[0] as { until: string | null } | undefined;
  return row?.until ?? null;
}

/**
 * How long a delivery's stamp holds its release against a normal revoke. Past the drain's horizon (100
 * attempts, about a day at the sweep's cadence) with room for a sweep that runs late: a delivery that
 * never returns to its handler (its scope reaped, its tenant ended, its handler gone) leaves a stamp
 * nothing else settles, and an unbounded one would refuse every normal revoke of the release for good.
 */
export const OUTSIDE_CONNECTOR_DELIVERY_HOLD_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * What holds a release against a normal revoke, at most `max` of each: the live connections that select
 * it and the deliveries stamped with it within {@link OUTSIDE_CONNECTOR_DELIVERY_HOLD_MS}. Read in the
 * unit that writes the revoke; the release's stamps older than that are cleared in it.
 */
export function outsideReleaseHoldersIn(sql: SwitchSql, provider: string, digest: string, max: number, nowMs: number): OutsideReleaseHolders {
  const connections = sql
    .all('SELECT id FROM _substrat_connections WHERE provider = ? AND release_digest = ? AND revoked_at IS NULL ORDER BY id LIMIT ?', provider, digest, max)
    .map((r) => r['id'] as ConnectionId);
  const horizon = new Date(nowMs - OUTSIDE_CONNECTOR_DELIVERY_HOLD_MS).toISOString();
  sql.run('DELETE FROM outside_connector_deliveries WHERE provider = ? AND digest = ? AND stamped_at <= ?', provider, digest, horizon);
  const deliveries = sql
    .all('SELECT delivery_key FROM outside_connector_deliveries WHERE provider = ? AND digest = ? ORDER BY delivery_key LIMIT ?', provider, digest, max)
    .map((r) => r['delivery_key'] as string);
  return { connections, deliveries };
}
