import { WorkerEntrypoint } from 'cloudflare:workers';
import { handleSupervisorRelay, handleSupervisorSubscribers, supervisorRelayAdmission, type SupervisorSubscribersOutcome } from './supervisor-relay.js';
import type { BrokerRelayOutcome, Env } from './worker.js';

/**
 * The supervisor's relay entrypoint (#3491): the router end of the service binding the uploader
 * gives a pushed script (`SUPERVISOR_RELAY_BINDING`). The calling app is `this.ctx.props`, which only
 * the binding's configuration sets, never an argument. Everything it decides is
 * `handleSupervisorRelay`, which the node tests reach without the workers runtime. It admits an app
 * only while `SUPERVISOR_RELAY_FIRST_PARTY_APPS` names it (`supervisorRelayAdmission`, #3491): code the
 * platform writes, until RFC §6.4 holds for the rest.
 */
export class SupervisorRelayCalls extends WorkerEntrypoint<Env> {
  relay(sender: unknown, handoff: unknown): Promise<BrokerRelayOutcome> {
    return handleSupervisorRelay(this.env, this.ctx.props, sender, handoff, supervisorRelayAdmission(this.env.SUPERVISOR_RELAY_FIRST_PARTY_APPS, this.ctx.props));
  }

  /** Which apps of the tenant subscribe to one type from the calling app, each with its declared receiver policy (K-74). Admitted as `relay` is. */
  subscribers(sender: unknown, query: unknown): Promise<SupervisorSubscribersOutcome> {
    return handleSupervisorSubscribers(this.env, this.ctx.props, sender, query, supervisorRelayAdmission(this.env.SUPERVISOR_RELAY_FIRST_PARTY_APPS, this.ctx.props));
  }
}
