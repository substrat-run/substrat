/**
 * A6 (#3472) on the pure host: the shared lake-subscriber suite over `InProcessDeliveryBroker` wired
 * as the platform wires the hosted one — the recorder, the live receiver and the lake receiver, each
 * reading the scope's own state — and a host that hands off by mode, as a hosted scope does.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { brokerLakeContractSuite, contractTestBareOps, type LakeShipHandler } from '@substrat-run/contract-tests';
import { brokerName, lakeEventReceiver, liveIntentReceiver, webCryptoSecretBox } from '@substrat-run/kernel';
import { InProcessDeliveryBroker, SqliteScopeHost } from '../src/index.js';

brokerLakeContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-lake-'));
  let platform: LakeShipHandler = { answer: () => 'not-owned', ship: async () => {} };
  const brokers = new Map<string, InProcessDeliveryBroker>();
  // eslint-disable-next-line prefer-const -- the brokers reach the host, and the host its brokers.
  let host: SqliteScopeHost;
  const fileOf = (tenant: string) => join(dir, `broker-${brokerName(tenant, 'broker-vertical').replace(/[/@]/g, '_')}.sqlite`);
  const brokerOf = (tenant: string) => {
    let b = brokers.get(tenant);
    if (!b) {
      b = new InProcessDeliveryBroker({
        file: fileOf(tenant),
        shadow: true,
        live: {
          receiver: liveIntentReceiver({
            state: (m) => host.intentDeliveryState(tenantId.parse(m.tenantId), scopeId.parse(m.scopeId), m.id),
            drive: async () => 'not-live',
            settleWaitsMs: [0],
            sleep: async () => {},
          }),
        },
        lakeEvents: {
          receiver: lakeEventReceiver({
            state: (m) => host.eventLakeState(tenantId.parse(m.tenantId), scopeId.parse(m.scopeId), m.id),
            // The control plane's ask and its ship, inline: one process, nothing between them.
            ship: async (m) => {
              const ask = { tenantId: m.tenantId, scopeId: m.scopeId, eventId: m.id };
              const answer = platform.answer(ask);
              if (answer === 'shipping') await platform.ship(ask);
              return answer;
            },
            settleWaitsMs: [0],
            sleep: async () => {},
          }),
        },
        ids: { tenantId: tenant, app: 'broker-vertical' },
      });
      brokers.set(tenant, b);
    }
    return b;
  };
  host = new SqliteScopeHost({
    dir,
    deliveryBroker: ({ tenantId: t }) => brokerOf(t),
    deliveryHandoff: 'by-mode',
    // The lake's payloads are sealed under a subject's key, which a host seals under its SecretBox.
    secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(6)),
  });
  for (const [name, handler] of Object.entries(contractTestBareOps)) host.defineOperation(name, handler);
  /** One read of the tenant's broker file, beside the broker that holds it open. */
  const read = async <R>(t: TenantId, fn: (db: Database.Database) => R): Promise<R> => {
    brokerOf(t);
    const db = new Database(fileOf(t), { readonly: true });
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  return {
    host,
    applyMode: (t, s, mode, lake, relay) => host.applyDeliveryMode(t, s, mode, lake, relay),
    deliverDue: async (t: TenantId) => void (await brokerOf(t).deliverDue()),
    setShip: (handler) => void (platform = handler),
    owed: (t, messageId) =>
      read(t, (db) =>
        (db.prepare('SELECT receiver FROM broker_deliveries WHERE message_id = ? ORDER BY receiver').all(messageId) as { receiver: string }[]).map(
          (r) => r.receiver,
        ),
      ),
    handoffMode: (t, messageId) =>
      read(t, (db) => (db.prepare('SELECT handoff_mode FROM broker_messages WHERE id = ?').get(messageId) as { handoff_mode: string | null } | undefined)?.handoff_mode ?? null),
    cleanup: async () => {
      await host.close();
      for (const b of brokers.values()) b.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
