/**
 * A5 (#3471), K-74 on the pure host: the shared mode suite over `InProcessDeliveryBroker` wired as
 * the platform wires the hosted one — the live receiver for intents reading the scope's own state,
 * and a lake receiver that records what it is handed — and a host that hands off by mode, as a
 * hosted scope does. One broker per `brokerName` (#3639): the host resolves a named environment's by
 * the environment it decides.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { brokerModeContractSuite, contractTestBareOps, type DriveHandler } from '@substrat-run/contract-tests';
import { brokerName, liveIntentReceiver, webCryptoSecretBox } from '@substrat-run/kernel';
import { InProcessDeliveryBroker, SqliteScopeHost } from '../src/index.js';

brokerModeContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-modes-'));
  /** What each tenant's lake receiver was handed, by event id. */
  const lake: { tenantId: string; id: string }[] = [];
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
        live: {
          receiver: liveIntentReceiver({
            state: (m) => host.intentDeliveryState(tenantId.parse(m.tenantId), scopeId.parse(m.scopeId), m.id),
            drive: (m) => drive({ tenantId: m.tenantId, scopeId: m.scopeId, intentId: m.id }),
            settleWaitsMs: [0],
            sleep: async () => {},
          }),
        },
        lakeEvents: { receiver: { deliver: async (m) => void lake.push({ tenantId: m.tenantId, id: m.id }) } },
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
    applyMode: (t, s, mode, _environment, lakeOn) => host.applyDeliveryMode(t, s, mode, lakeOn),
    deliverDue: async (t: TenantId, environment) => void (await brokerOf(t, environment).deliverDue()),
    setDrive: (handler) => void (drive = handler),
    stored: async (t, environment) => {
      brokerOf(t, environment);
      const db = new Database(fileOf(t, environment), { readonly: true });
      try {
        return (db.prepare('SELECT id, scope_id, body FROM broker_messages ORDER BY id').all() as { id: string; scope_id: string; body: string }[]).map((r) => ({
          id: r.id,
          scopeId: r.scope_id,
          body: r.body,
        }));
      } finally {
        db.close();
      }
    },
    lakeDelivered: async (t) => lake.filter((d) => d.tenantId === t).map((d) => d.id),
    cleanup: async () => {
      await host.close();
      for (const b of brokers.values()) b.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
