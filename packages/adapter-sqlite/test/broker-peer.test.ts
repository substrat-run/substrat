/**
 * D-90 (§5), K-74 on the pure host: the shared peer suite over `InProcessDeliveryBroker` wired as the
 * platform wires the hosted one — the peer receiver reading and settling in the scope, falling back to
 * the live receiver — and a host that hands off by mode. The live receiver's ask is recorded and answered
 * after the pass, as on the Durable Object, so the two hosts meet the drain at the same moment.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { platformRequestId, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { brokerPeerContractSuite, contractTestBareOps, type DriveHandler, type PeerDeliverHandler } from '@substrat-run/contract-tests';
import { liveIntentReceiver, peerIntentReceiver } from '@substrat-run/kernel';
import { InProcessDeliveryBroker, SqliteScopeHost } from '../src/index.js';

brokerPeerContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-peer-'));
  let drive: DriveHandler = async () => 'not-live';
  let peer: PeerDeliverHandler = async () => ({ owned: false });
  const asks: Parameters<DriveHandler>[0][] = [];
  /** The brokers' clock: each pass moves it an hour on, so every retry is due and no pause holds. */
  let clock = Date.now();
  const brokers = new Map<string, InProcessDeliveryBroker>();
  // eslint-disable-next-line prefer-const -- the brokers reach the host, and the host its brokers.
  let host: SqliteScopeHost;
  const ids = (m: { tenantId: string; scopeId: string }) => ({ t: tenantId.parse(m.tenantId), s: scopeId.parse(m.scopeId) });
  const brokerOf = (tenant: string) => {
    let b = brokers.get(tenant);
    if (!b) {
      const live = liveIntentReceiver({
        state: (m) => host.intentDeliveryState(ids(m).t, ids(m).s, m.id),
        drive: async (m) => {
          asks.push({ tenantId: m.tenantId, scopeId: m.scopeId, intentId: m.id });
          return 'driven';
        },
        settleWaitsMs: [0],
        sleep: async () => {},
      });
      b = new InProcessDeliveryBroker({
        file: join(dir, `broker-${tenant}.sqlite`),
        now: () => clock,
        live: { receiver: live },
        peer: {
          receiver: peerIntentReceiver({
            read: async (m) => host.getPendingPlatformRequest(ids(m).t, ids(m).s, m.id),
            deliver: (m, request) => peer({ tenantId: m.tenantId, scopeId: m.scopeId, request }),
            settle: (m, outcome) => host.settlePlatformRequest(ids(m).t, ids(m).s, platformRequestId.parse(m.id), outcome),
            fallback: live,
          }),
        },
      });
      brokers.set(tenant, b);
    }
    return b;
  };
  host = new SqliteScopeHost({
    dir,
    deliveryBroker: ({ tenantId: t }) => brokerOf(t),
    deliveryHandoff: 'by-mode',
  });
  for (const [name, handler] of Object.entries(contractTestBareOps)) host.defineOperation(name, handler);
  return {
    host,
    applyMode: (t, s, on) => host.applyDeliveryMode(t, s, 'live', false, false, on),
    handOff: async (t, messages, options) => void (await brokerOf(t).handOff(messages, options)),
    deliverDue: async (t: TenantId) => {
      clock += 60 * 60_000;
      await brokerOf(t).deliverDue();
      for (const ask of asks.splice(0)) await drive(ask);
    },
    setDrive: (handler) => void (drive = handler),
    setPeer: (handler) => void (peer = handler),
    cleanup: async () => {
      await host.close();
      for (const b of brokers.values()) b.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
