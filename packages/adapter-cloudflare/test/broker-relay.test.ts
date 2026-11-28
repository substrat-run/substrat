/**
 * K-74 (#3469) on the Durable Object: the shared broker-to-broker suite over `RelaySenderBrokerDO`
 * and `RelayReceiverBrokerDO` (test/worker.ts). The router between them is the suite's, held in the
 * isolate's state with its clock, and reaches each broker over RPC, as vertical-host's door will.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { brokerRelayContractSuite, RELAY_RECEIVER, RELAY_SENDER, type RelayBrokerHandle } from '@substrat-run/contract-tests';
import { brokerRelayTest, relayBrokerStub, type RelaySenderBrokerDO } from './worker.js';

brokerRelayContractSuite('adapter-cloudflare', async () => {
  const network = brokerRelayTest();
  const handle = (app: string): RelayBrokerHandle => {
    const ns = app === RELAY_SENDER ? env.RELAY_SENDER_BROKER : env.RELAY_RECEIVER_BROKER;
    const stub = () => relayBrokerStub(ns, app);
    return {
      handOff: (m) => stub().handOff(m),
      request: (r) => stub().request(r),
      reply: (r) => stub().reply(r),
      waitOf: (id) => stub().waitOf(id),
      relayHops: (id) => stub().relayHops(id),
      pass: async () =>
        void (await runInDurableObject(stub() as unknown as DurableObjectStub, (instance) => (instance as unknown as RelaySenderBrokerDO).drive())),
    };
  };
  // Construct both objects, so each has attached the router's ends before the suite's first send.
  for (const app of [RELAY_SENDER, RELAY_RECEIVER]) await handle(app).relayHops('none');
  return { network, broker: handle, cleanup: async () => {} };
});
