/**
 * A5 (#3471) on the pure host: the shared shadow-and-switch suite over `InProcessDeliveryBroker`
 * wired as the platform wires the hosted one — the recorder, the live receiver for intents reading
 * the scope's own state — and a host that hands off by mode, as a hosted scope does. One broker per
 * `brokerName` (#3639): the host resolves a named environment's by the environment it decides.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { brokerShadowContractSuite, contractTestBareOps, type DriveHandler } from '@substrat-run/contract-tests';
import { brokerName, liveIntentReceiver, webCryptoSecretBox } from '@substrat-run/kernel';
import { InProcessDeliveryBroker, SqliteScopeHost } from '../src/index.js';

brokerShadowContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-shadow-'));
  let drive: DriveHandler = async () => 'not-live';
  const brokers = new Map<string, InProcessDeliveryBroker>();
  // eslint-disable-next-line prefer-const -- the brokers reach the host, and the host its brokers.
  let host: SqliteScopeHost;
  const fileOf = (tenant: string, environment?: string) => join(dir, `broker-${brokerName(tenant, 'broker-vertical', environment).replace(/[/@]/g, '_')}.sqlite`);
  const brokerOf = (tenant: string, environment?: string) => {
    const name = brokerName(tenant, 'broker-vertical', environment);
    let b = brokers.get(name);
    if (!b) {
      b = new InProcessDeliveryBroker({
        file: fileOf(tenant, environment),
        shadow: true,
        live: {
          receiver: liveIntentReceiver({
            state: (m) => host.intentDeliveryState(tenantId.parse(m.tenantId), scopeId.parse(m.scopeId), m.id),
            drive: (m) => drive({ tenantId: m.tenantId, scopeId: m.scopeId, intentId: m.id }),
            settleWaitsMs: [0],
            sleep: async () => {},
          }),
        },
        witness: (scope, before, limit, since) =>
          host.deliveryWitness(tenantId.parse(scope.tenantId), scopeId.parse(scope.scopeId), scope.start, before, limit, since),
        ids: { tenantId: tenant, app: 'broker-vertical', ...(environment ? { environment } : {}) },
      });
      brokers.set(name, b);
    }
    return b;
  };
  host = new SqliteScopeHost({
    dir,
    deliveryBroker: ({ tenantId: t, environment }) => brokerOf(t, environment),
    deliveryHandoff: 'by-mode',
    // B18: the suite holds the lifted cap on a live scope and the kept one everywhere else.
    intentCaps: 'broker',
    // #3639: the environment's erasure case destroys a subject's key, which a host seals under its SecretBox.
    secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(5)),
  });
  for (const [name, handler] of Object.entries(contractTestBareOps)) host.defineOperation(name, handler);
  return {
    host,
    applyMode: (t, s, mode) => host.applyDeliveryMode(t, s, mode),
    deliverDue: async (t: TenantId, environment) => void (await brokerOf(t, environment).deliverDue()),
    setDrive: (handler) => void (drive = handler),
    recorded: async (t, environment) => {
      brokerOf(t, environment);
      const db = new Database(fileOf(t, environment), { readonly: true });
      try {
        return (db.prepare('SELECT message_id FROM broker_shadow_records ORDER BY message_id').all() as { message_id: string }[]).map(
          (r) => r.message_id,
        );
      } finally {
        db.close();
      }
    },
    stored: async (t, environment) => {
      brokerOf(t, environment);
      const db = new Database(fileOf(t, environment), { readonly: true });
      try {
        return (db.prepare('SELECT scope_id, body FROM broker_messages ORDER BY id').all() as { scope_id: string; body: string }[]).map((r) => ({
          scopeId: r.scope_id,
          body: r.body,
        }));
      } finally {
        db.close();
      }
    },
    comparison: (t, filter) => brokerOf(t).deliveryComparison({ graceMs: 0, ...filter }),
    cleanup: async () => {
      await host.close();
      for (const b of brokers.values()) b.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
