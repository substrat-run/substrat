import { WorkerEntrypoint } from 'cloudflare:workers';
import { handleBrokerRelay, type BrokerRelayOutcome, type Env } from './worker.js';

/**
 * The broker relay's entrypoint (K-74, #3469): how one app's delivery broker hands a message to
 * another app's broker. Shaped like `PeerCalls`: the caller is the dispatch parameters the egress
 * worker read, never the request, and everything it decides is `handleBrokerRelay`, which the node
 * tests reach without the workers runtime. Nothing binds it yet: how a broker's pass reaches it
 * under its own app's dispatch is the hosted half still to build.
 */
export class BrokerRelayCalls extends WorkerEntrypoint<Env> {
  relay(caller: unknown, handoff: unknown): Promise<BrokerRelayOutcome> {
    return handleBrokerRelay(this.env, caller, handoff, this.ctx);
  }
}
