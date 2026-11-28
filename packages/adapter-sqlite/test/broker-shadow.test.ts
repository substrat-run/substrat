/**
 * A5 (#3471) on the pure host: the shared shadow-and-switch suite over `InProcessDeliveryBroker`
 * wired as the platform wires the hosted one — the recorder, the live receiver for intents reading
 * the scope's own state — and a host that hands off by mode, as a hosted scope does.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { brokerShadowContractSuite, contractTestBareOps, type DriveHandler } from '@substrat-run/contract-tests';
import { liveIntentReceiver } from '@substrat-run/kernel';
import { InProcessDeliveryBroker, SqliteScopeHost } from '../src/index.js';

brokerShadowContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-shadow-'));
  let drive: DriveHandler = async () => 'not-live';
  const brokers = new Map<string, InProcessDeliveryBroker>();
  // eslint-disable-next-line prefer-const -- the brokers reach the host, and the host its brokers.
  let host: SqliteScopeHost;
  const brokerOf = (tenant: string) => {
    let b = brokers.get(tenant);
    if (!b) {
      b = new InProcessDeliveryBroker({
        file: join(dir, `broker-${tenant}.sqlite`),
        shadow: true,
        live: {
          receiver: liveIntentReceiver({
            state: (m) => host.intentDeliveryState(tenantId.parse(m.tenantId), scopeId.parse(m.scopeId), m.id),
            drive: (m) => drive({ tenantId: m.tenantId, scopeId: m.scopeId, intentId: m.id }),
            settleWaitsMs: [0],
            sleep: async () => {},
          }),
        },
        witness: (scope, before, limit) =>
          host.deliveryWitness(tenantId.parse(scope.tenantId), scopeId.parse(scope.scopeId), scope.start, before, limit),
        ids: { tenantId: tenant, app: 'broker-vertical' },
      });
      brokers.set(tenant, b);
    }
    return b;
  };
  host = new SqliteScopeHost({ dir, deliveryBroker: ({ tenantId: t }) => brokerOf(t), deliveryHandoff: 'by-mode' });
  for (const [name, handler] of Object.entries(contractTestBareOps)) host.defineOperation(name, handler);
  return {
    host,
    applyMode: (t, s, mode) => host.applyDeliveryMode(t, s, mode),
    deliverDue: async (t: TenantId) => void (await brokerOf(t).deliverDue()),
    setDrive: (handler) => void (drive = handler),
    recorded: async (t) => {
      brokerOf(t);
      const db = new Database(join(dir, `broker-${t}.sqlite`), { readonly: true });
      try {
        return (db.prepare('SELECT message_id FROM broker_shadow_records ORDER BY message_id').all() as { message_id: string }[]).map(
          (r) => r.message_id,
        );
      } finally {
        db.close();
      }
    },
    comparison: (t) => brokerOf(t).deliveryComparison({ graceMs: 0 }),
    cleanup: async () => {
      await host.close();
      for (const b of brokers.values()) b.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
