/**
 * The sending broker's end of the relay's hosted transport (#3491, owner decision 2026-12-08, broker
 * RFC §4.3): the kernel's `RelayRouter` over the service binding the uploader gives a script that
 * carries the platform's delivery broker (`SUPERVISOR_RELAY_BINDING`, `SUBSTRAT_BROKER_RELAY`), to the
 * router's `SupervisorRelayCalls`.
 *
 * The calling app is the binding's `props`, which only the uploader writes; nothing here names it.
 * What this end sends is the supervisor's claim of who is sending, the tenant and the message's scope
 * (`supervisorRelaySender`), which the router holds to its directory before it reads or carries
 * anything (`handleSupervisorRelay`, `handleSupervisorSubscribers`).
 *
 * Every failure the router answers is one the sender retries: the router says so for both methods
 * (a refused caller included, whose standing can change). So a failure is thrown as a
 * `DeliveryFailure` that keeps the router's status only when it is a server error, and never a 4xx
 * the store would read as final. An answer the router gives is parsed here, on this side of the
 * binding; one that does not parse is the platform's mistake, and is thrown, so it is retried too.
 *
 * Held, as the router is today (RFC §6.4), every call fails and is retried, and nothing is carried.
 */
import { relayAnswer, relayOfferedTypes, relaySubscribedTypes, relaySubscriber, type RelayAnswer, type RelayHandoff, type SupervisorRelaySender } from '@substrat-run/contracts';
import { DeliveryFailure, type RelayRouter } from '@substrat-run/kernel';

/** The router's entrypoint, as the binding reaches it. The answers are read as unknown and parsed. */
export interface SupervisorRelayBinding {
  relay(sender: SupervisorRelaySender, handoff: RelayHandoff): Promise<unknown>;
  subscribers(sender: SupervisorRelaySender, query: { type: string }): Promise<unknown>;
}

/** A failure answer, read loosely: anything that is not `{ ok: true, … }`. */
function failureOf(what: string, outcome: unknown): DeliveryFailure {
  const o = (outcome ?? {}) as { status?: unknown; message?: unknown };
  const status = typeof o.status === 'number' ? o.status : undefined;
  const message = typeof o.message === 'string' ? o.message : 'no reason given';
  return new DeliveryFailure(`the router answered ${status ?? 'without a status'} to the broker's ${what}: ${message}`, {
    // A 4xx here is retried, as the router documents it, so only a server error keeps its status.
    ...(status !== undefined && status >= 500 ? { status } : {}),
  });
}

const isOk = (outcome: unknown): outcome is { ok: true } & Record<string, unknown> =>
  typeof outcome === 'object' && outcome !== null && (outcome as { ok?: unknown }).ok === true;

/** The kernel's `RelayRouter` over the router's supervisor relay entrypoint. */
export function supervisorRelayRouter(binding: SupervisorRelayBinding): RelayRouter {
  return {
    async subscribers({ tenantId, scopeId, type }) {
      // The router names the caller from the sending scope; with none, there is nothing to hold it to.
      if (scopeId === undefined) throw new DeliveryFailure('the supervisor relay asks for subscribers only on behalf of one scope');
      const outcome = await binding.subscribers({ tenantId, scopeId } as SupervisorRelaySender, { type });
      if (!isOk(outcome)) throw failureOf('subscribers', outcome);
      const listed = relaySubscriber.array().safeParse(outcome.subscribers);
      if (!listed.success) throw new DeliveryFailure("the router's subscribers answer did not parse", { status: 502 });
      const types = relaySubscribedTypes.safeParse(outcome.types);
      // D-89: absent from a router built before it, and then none is taken as a contract's member.
      const offered = relayOfferedTypes.safeParse(outcome.offered);
      return listed.data.map((s) => ({
        app: s.app,
        ...(types.success && types.data[s.app] ? { types: types.data[s.app]! } : {}),
        ...(offered.success && offered.data[s.app]?.length ? { offered: offered.data[s.app]! } : {}),
      }));
    },
    async forward(tenantId, handoff): Promise<RelayAnswer> {
      const outcome = await binding.relay({ tenantId, scopeId: handoff.message.scopeId } as SupervisorRelaySender, handoff);
      if (!isOk(outcome)) throw failureOf('relay', outcome);
      const answer = relayAnswer.safeParse(outcome.answer);
      if (!answer.success) throw new DeliveryFailure("the router's relay answer did not parse", { status: 502 });
      return answer.data;
    },
  };
}
