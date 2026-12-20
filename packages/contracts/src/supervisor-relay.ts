import { z } from 'zod';
import { scopeId, tenantId, verticalSlug } from './ids.js';
import { eventType } from './events.js';
import { receiverDelivery } from './manifest.js';
import { offeredMember } from './vertical-events.js';

// The broker relay's hosted transport under Track B (#3491, rfc/broker-and-tenant-isolation.md §6):
// how a delivery broker's pass, run by the platform supervisor that owns the broker's alarm,
// reaches the router.
//
// A Durable Object's outbound call is not intercepted by the egress worker (D-58, D-61), so it
// carries no dispatch parameters, and the router's existing relay entrypoint (`BrokerRelayCalls`)
// takes its caller from exactly those. This transport needs no egress and no shared credential:
// the uploader gives a pushed script a SERVICE BINDING to the router's `SupervisorRelayCalls`
// entrypoint, and writes the calling app into that binding's `props`. The runtime delivers
// `props` to the entrypoint as `ctx.props`, and only someone who may upload the script can set
// them, so the app cannot name another app through it, whatever its code passes as arguments.
//
// `props` prove the APP. They cannot prove the tenant or the sending scope: one upload serves
// every tenant that installed the app. The supervisor names those from its own object (its name is
// the tenant and app it serves, and a message names the scope that handed it off), and the router
// holds them to its directory: the scope must be a live primary instance of `props.app` in that
// tenant, as a peer call's caller is (gates 3 and 4). The router then writes the K-66 caller lines
// itself. Until RFC §6.4 holds, code the app wrote shares the script's isolate with the supervisor,
// so it could call the binding naming another tenant's scope of the SAME app. That is why the
// router admits nothing over this transport until the owner decides (#3491).

/** The name the uploader binds the router's supervisor relay entrypoint under, in a pushed script. */
export const SUPERVISOR_RELAY_BINDING = 'SUBSTRAT_BROKER_RELAY';

/** The router's entrypoint the binding names. */
export const SUPERVISOR_RELAY_ENTRYPOINT = 'SupervisorRelayCalls';

/**
 * What the uploader writes into the binding's `props`, from the version it uploads. Strict: a
 * field the router does not read is a mistake in the uploader, not something to carry.
 */
export const supervisorRelayProps = z
  .object({
    /** The app the script is a version of: the K-66 caller app, as a dispatch would name it. */
    app: verticalSlug,
    /**
     * The version's admitted `substrat.calls`: what a request it relays may target (#1706). Always
     * a list. Unlike a dispatch parameter there is no version that predates it, so nothing here is
     * left unenforced.
     */
    calls: z.array(verticalSlug),
  })
  .strict();
export type SupervisorRelayProps = z.infer<typeof supervisorRelayProps>;

/**
 * Who the supervisor says is sending: the tenant it serves and the scope the message came from. A
 * claim, never written into the envelope as given. The router reads it only to look the scope up in
 * its directory, and refuses a scope that is not a live primary instance of `props.app` in that tenant.
 */
export const supervisorRelaySender = z.object({ tenantId, scopeId }).strict();
export type SupervisorRelaySender = z.infer<typeof supervisorRelaySender>;

/**
 * What a sending broker asks the router over the same binding (K-74, the relay's `subscribers`): which
 * apps of its tenant subscribe to one event type from the calling app. The calling app is the binding's
 * `props`, and the tenant and scope are the supervisor's `sender`, held to the directory as for `relay`.
 */
export const relaySubscribersQuery = z.object({ type: eventType }).strict();
export type RelaySubscribersQuery = z.infer<typeof relaySubscribersQuery>;

/**
 * One app that subscribes, as the router answers it. `delivery` is the receiver policy its running
 * version declares for this import (`importDelivery` on its pushed manifest), absent when it declares
 * none: the platform's policy then applies. `unreadable` marks an install whose running version's
 * manifest could not be read: it is answered as a subscriber under the platform's policy rather than
 * left out, because leaving out an app that does subscribe loses its events with no trace, where
 * including one that does not costs one refused hop (#1705's rule).
 */
export const relaySubscriber = z
  .object({
    app: verticalSlug,
    delivery: receiverDelivery.optional(),
    unreadable: z.literal(true).optional(),
  })
  .strict();
export type RelaySubscriber = z.infer<typeof relaySubscriber>;

/**
 * Every type each listed app imports from the calling app, by app: the answer's `types`, beside the
 * list. Absent from a router built before it, and read as "not known" (`ExportReadInput.due`).
 */
export const relaySubscribedTypes = z.record(z.string(), z.array(eventType));

/**
 * D-89 (row 14 step 2): the types each listed app takes as a member of a contract it is bound to the
 * calling app for, by app: the answer's `offered`, beside the list as `types` is, which an older
 * broker ignores. The sending broker hands it to the producer's export read
 * (`ExportReadInput.offered`), which releases such a type to the bound app without the export's key.
 */
export const relayOfferedTypes = z.record(z.string(), z.array(offeredMember));
