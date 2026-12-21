import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { tenantOwnerOf, ulid } from '@substrat-run/kernel';
import { tenantDirectoryStub, type TenantDirectoryDO } from '../src/directory-objects.js';
import { exportedTables } from '../src/directory-object-export.js';
import {
  connectionsLakeConfigOf,
  ensureConnectionsLake,
  readConnectionsLakeState,
  CONNECTIONS_LAKE_TABLES,
  type ConnectionsLakeConfig,
} from '../src/directory-connections-lake.js';

/**
 * K-68 step 3f, part B3: a tenant's directory object sends the connections it changed to the lake from
 * its alarm, an allow-listed projection each. The test environment does not switch it on, so these inject.
 */
const MINUTE = 60_000;

function crossingOf(tenantId: string): Parameters<TenantDirectoryDO['recordCrossing']>[2] {
  return { crossingId: ulid(), kind: 'connections-lake-test', namespace: 'hostname', key: `${ulid().toLowerCase()}.example`, holder: tenantOwnerOf(tenantId) };
}

function insertConnection(sql: SqlStorage, id: string, tenantId: string, provider: string): void {
  sql.exec(
    `INSERT INTO _substrat_connections (id, tenant_id, vertical, provider, label, status, external_account_ref, scopes, last_ok_at, last_error, last_error_at, created_by, created_at, owner_scope_id, release_digest)
     VALUES (?, ?, 'crm', ?, 'Anna''s account', 'active', 'acct-4711', '["read"]', '2026-12-20T10:00:00.000Z', 'token for anna@example.com refused', '2026-12-19T10:00:00.000Z', 'P1', '2026-12-01T00:00:00.000Z', 'S1', 'sha256:x')`,
    id, tenantId, provider,
  );
}

type Sent = Record<string, unknown> & { row: Record<string, unknown> };

/** A tenant object with the send on, recording each batch; `during` runs inside a send, as a write beside it would. */
function withLake(instance: TenantDirectoryDO, sql: SqlStorage, intervalMs: number) {
  ensureConnectionsLake(sql);
  const sent: Sent[] = [];
  const hooks: { during?: () => void; fail?: string } = {};
  const send: ConnectionsLakeConfig['send'] = async (records) => {
    if (hooks.fail) throw new Error(hooks.fail);
    sent.push(...(records as Sent[]));
    hooks.during?.();
  };
  const set = (ms: number) => Object.assign(instance, { connectionsLakeConfig: { send, intervalMs: ms, retryMs: MINUTE } satisfies ConnectionsLakeConfig });
  set(intervalMs);
  return { sent, hooks, setInterval: set };
}

describe('connections to the lake (K-68 step 3f, part B3)', () => {
  it('is on only with the switch on and the stream bound; off, a write records and arms nothing', async () => {
    const stream = { send: async () => {} };
    expect(connectionsLakeConfigOf({ DIRECTORY_LAKE_STREAM: stream })).toBeNull();
    expect(connectionsLakeConfigOf({ DIRECTORY_CONNECTIONS_LAKE: 'on' })).toBeNull();
    expect(connectionsLakeConfigOf({ DIRECTORY_CONNECTIONS_LAKE: 'on', DIRECTORY_LAKE_STREAM: stream })).toMatchObject({ intervalMs: 4 * MINUTE });

    const tenantId = `t-${ulid()}`;
    await runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global'), async (instance, state) => {
      const sql = state.storage.sql;
      insertConnection(sql, ulid(), tenantId, 'scrive');
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      expect(readConnectionsLakeState(sql)).toBeNull();
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });

  it('sends what was there once, then each change, allow-listed, a removal as a tombstone, at most once an interval', async () => {
    const tenantId = `t-${ulid()}`;
    const [c1, c2] = [ulid(), ulid()].sort();
    await runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global'), async (instance, state) => {
      const sql = state.storage.sql;
      // A connection from before the switch, then the switch on: it is sent once with the next.
      insertConnection(sql, c1!, tenantId, 'scrive');
      const { sent, hooks, setInterval } = withLake(instance, sql, 4 * MINUTE);
      insertConnection(sql, c2!, tenantId, 'fortnox');
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      expect(await state.storage.getAlarm()).not.toBeNull();

      await instance.alarm();
      expect(sent.map((r) => r.row_key)).toEqual([c1, c2]);
      for (const r of sent) {
        expect(Object.keys(r.row).sort()).toEqual([
          'created_at', 'expires_at', 'id', 'last_error_at', 'last_ok_at', 'owner_scope_id', 'provider', 'revoked_at', 'status', 'tenant_id', 'vertical',
        ]);
        expect(JSON.stringify(r)).not.toMatch(/anna|acct-4711|sha256/i);
      }
      expect(sent[1]).toMatchObject({
        seq: null, dataset: 'connections', tenant_id: tenantId, scope_id: 'S1', kind: 'upsert', actor: null,
        at: expect.any(Number), captured_at: expect.any(Number), bytes: expect.any(Number),
        row: { id: c2, provider: 'fortnox', status: 'active', last_ok_at: '2026-12-20T10:00:00.000Z', revoked_at: null },
      });
      const after = readConnectionsLakeState(sql)!;
      expect(after).toMatchObject({ pending: 0, failures: 0, lastError: null, dueAt: null });
      for (const t of CONNECTIONS_LAKE_TABLES) expect(exportedTables(sql)).not.toContain(t);

      // Nothing changed: nothing is sent.
      sent.length = 0;
      await instance.alarm();
      expect(sent).toEqual([]);

      // A change waits out the interval from the last send; a failed send backs off.
      sql.exec(`UPDATE _substrat_connections SET status = 'expired' WHERE id = ?`, c2);
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      expect(Date.parse(readConnectionsLakeState(sql)!.dueAt!)).toBe(Date.parse(after.sentAt!) + 4 * MINUTE);
      await instance.alarm();
      expect(sent).toEqual([]);
      setInterval(0);
      hooks.fail = 'stream unavailable';
      await instance.alarm();
      expect(readConnectionsLakeState(sql)).toMatchObject({ pending: 1, failures: 1, lastError: 'send failed: stream unavailable', dueAt: expect.any(String) });
      delete hooks.fail;

      // A write beside the send leaves its connection due for the next.
      hooks.during = () => sql.exec(`UPDATE _substrat_connections SET last_ok_at = '2026-12-21T09:00:00.000Z' WHERE id = ?`, c2);
      await instance.alarm();
      delete hooks.during;
      expect(sent.map((r) => [r.row_key, r.row.status])).toEqual([[c2, 'expired']]);
      expect(readConnectionsLakeState(sql)).toMatchObject({ pending: 1, failures: 0 });
      await instance.alarm();
      expect(sent[1]).toMatchObject({ row_key: c2, row: { last_ok_at: '2026-12-21T09:00:00.000Z' } });

      // A removed connection is sent as a tombstone under the same key.
      sent.length = 0;
      sql.exec(`DELETE FROM _substrat_connections WHERE id = ?`, c1);
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      await instance.alarm();
      expect(sent).toEqual([expect.objectContaining({ row_key: c1, kind: 'delete', scope_id: null, row: { id: c1, tenant_id: tenantId, deleted: true } })]);
    });
  });
});
