/**
 * The broker-facet suite's script (`vitest.broker-facet.config.ts`): platform code only, never part
 * of an upload. Its broker class is the platform's supervisor reading its facet's code with
 * `brokerFacetCodeFrom`, from the `SUBSTRAT_BROKER_FACET` var the config fills with
 * `bundleBrokerFacet` over Todo: the packaged module, not a fixture built another way.
 *
 * `FakeScopeDO`, bound as `SCOPE`, stands in for Todo's scopes: it answers the three reads a broker's
 * receivers make, and counts them. Every intent it is asked about is absent from it, which the live
 * receiver delivers at once, so no control plane is asked for anything.
 */
import { DurableObject } from 'cloudflare:workers';
import type { DeliveryWitness, IntentState } from '@substrat-run/kernel';
import { brokerFacetCodeFrom, defineDeliveryBrokerSupervisorDO } from '@substrat-run/adapter-cloudflare';

export class BrokerDO extends defineDeliveryBrokerSupervisorDO({ code: brokerFacetCodeFrom, app: 'todo' }) {}

export class FakeScopeDO extends DurableObject {
  async intentDeliveryState(_id: string): Promise<IntentState> {
    await this.#count();
    return 'absent';
  }
  async eventLakeState(_id: string): Promise<'absent'> {
    await this.#count();
    return 'absent';
  }
  async deliveryWitness(): Promise<DeliveryWitness[]> {
    await this.#count();
    return [];
  }
  async reads(): Promise<number> {
    return (await this.ctx.storage.get<number>('reads')) ?? 0;
  }
  async #count(): Promise<void> {
    await this.ctx.storage.put('reads', ((await this.ctx.storage.get<number>('reads')) ?? 0) + 1);
  }
}

export default {
  fetch: () => new Response('todo broker-facet suite'),
} satisfies ExportedHandler;
