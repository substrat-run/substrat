/**
 * K-74 (A4) on the Durable Object: the shared policy suite over `PolicyDeliveryBrokerDO`
 * (test/worker.ts), whose receivers and clock are the isolate's, so the suite answers each delivery
 * and moves the time the object reads. Each case's broker is its own object, named by its tenant.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { deliveryPolicyContractSuite } from '@substrat-run/contract-tests';
import { brokerName } from '@substrat-run/kernel';
import type { DeliveryBrokerDeadLetterRpc, DeliveryBrokerRpc } from '../src/delivery-broker-do.js';
import { deliveryPolicyTest, type PolicyDeliveryBrokerDO } from './worker.js';

deliveryPolicyContractSuite('adapter-cloudflare', async (deliver) => {
  const state = deliveryPolicyTest();
  state.deliver = deliver;
  return {
    now: () => state.now,
    advance: (ms) => void (state.now += ms),
    broker: async (tenant) => {
      const ns = env.POLICY_DELIVERY_BROKER;
      const stub = ns.get(ns.idFromName(brokerName(tenant, 'policy-vertical'))) as unknown as DurableObjectStub &
        DeliveryBrokerRpc &
        DeliveryBrokerDeadLetterRpc;
      return {
        handOff: (messages) => stub.handOff(messages),
        deliverDue: () => runInDurableObject(stub, (instance) => (instance as unknown as PolicyDeliveryBrokerDO).drive()),
        deadLetters: (opts) => stub.deadLetters(opts),
        deliveryQueue: (opts) => stub.deliveryQueue(opts),
        resumeReceiver: (receiver) => stub.resumeReceiver(receiver),
        sendNow: (id, receiver) => stub.sendNow(id, receiver),
        resend: (id, receiver) => stub.resend(id, receiver),
        discard: (id, receiver) => stub.discard(id, receiver),
      };
    },
    cleanup: async () => {},
  };
});
