/**
 * K-74 (#3469) on the Durable Object: the shared broker-to-broker suite over `RelaySenderBrokerDO`
 * and `RelayReceiverBrokerDO` (test/worker.ts). The router between them is the suite's, held in the
 * isolate's state with its clock, and reaches each broker over RPC, as vertical-host's door will.
 * #3492 runs it once more with each broker's ends over real scopes.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { brokerRelayContractSuite, RELAY_RECEIVER, RELAY_SENDER, setUpRelayScopes, type RelayBrokerHandle, type RelayTestNetwork } from '@substrat-run/contract-tests';
import type { DeliveryBrokerDeadLetterRpc } from '../src/delivery-broker-do.js';
import { warmControlPlane } from './do-warmup.js';
import { brokerRelayScopesTest, brokerRelayTest, relayAppHost, relayBrokerStub, relayBrokerStubIn, type RelaySenderBrokerDO } from './worker.js';

/** The suite's handle on one app's broker, a fresh stub per call. */
const handleOf = (stubOf: (app: string) => DeliveryBrokerStub) => (app: string): RelayBrokerHandle => {
  const stub = () => stubOf(app);
  return {
    handOff: (m, options) => stub().handOff(m, options),
    request: (r) => stub().request(r),
    reply: (r) => stub().reply(r),
    waitOf: (id) => stub().waitOf(id),
    relayHops: (id) => stub().relayHops(id),
    deadLetters: () => (stub() as unknown as DeliveryBrokerDeadLetterRpc).deadLetters(),
    pass: async () =>
      void (await runInDurableObject(stub() as unknown as DurableObjectStub, (instance) => (instance as unknown as RelaySenderBrokerDO).drive())),
  };
};
type DeliveryBrokerStub = ReturnType<typeof relayBrokerStub>;

/** Construct both objects, so each has attached the router's ends before the suite's first send. */
const constructed = async (handle: (app: string) => RelayBrokerHandle) => {
  for (const app of [RELAY_SENDER, RELAY_RECEIVER]) await handle(app).relayHops('none');
};

brokerRelayContractSuite('adapter-cloudflare', async () => {
  const network = brokerRelayTest();
  const handle = handleOf((app) => relayBrokerStub(app === RELAY_SENDER ? env.RELAY_SENDER_BROKER : env.RELAY_RECEIVER_BROKER, app));
  await constructed(handle);
  return { network, broker: handle, cleanup: async () => {} };
});

/**
 * #3492: the same suite over real scopes. `RealRelaySenderBrokerDO` and `RealRelayReceiverBrokerDO`
 * relay through `relayScopeEnds` over a host of their own app, built from the script's env: the
 * relay verticals' ScopeDOs, on a directory of their own.
 */
brokerRelayContractSuite(
  'adapter-cloudflare',
  async () => {
    const network: RelayTestNetwork = brokerRelayScopesTest();
    await warmControlPlane(env.RELAY_CONTROL_PLANE);
    const scopes = await setUpRelayScopes(
      { tenantId: network.tenantId, senderScope: network.scopes[RELAY_SENDER]!, receiverScope: network.scopes[RELAY_RECEIVER]! },
      { sender: relayAppHost(env, RELAY_SENDER), receiver: relayAppHost(env, RELAY_RECEIVER) },
    );
    const handle = handleOf((app) =>
      relayBrokerStubIn(network, app === RELAY_SENDER ? env.REAL_RELAY_SENDER_BROKER : env.REAL_RELAY_RECEIVER_BROKER, app),
    );
    await constructed(handle);
    return { network, broker: handle, scopes, cleanup: async () => {} };
  },
  { scopes: true },
);
