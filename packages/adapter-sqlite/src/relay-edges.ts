/**
 * K-74's receiver's half, applied on the pure host: one store subscription per subscribing app and
 * type (an EDGE), under the receiver policy that app declares on its `events.consumes[].delivery`.
 *
 * The relay (`BrokerRelay`) carries an event to every subscribing app under ONE subscription and one
 * policy. Given edges, `InProcessDeliveryBroker` registers each as its own subscription instead,
 * owed only events of its type (`eventTypes`, so no other message holds its lanes or fills its dead
 * letters), and the kernel's `BrokerStore` applies that app's attempts, backoff, jitter, ordered
 * lanes and dead letter exactly as it does for any receiver; the relay keeps every app no edge covers, through a
 * router that leaves the covered ones out, so no event is carried twice.
 *
 * An edge's receiver does what the relay does for one hop: it asks the router whether the app
 * subscribes in the message's tenant (an edge names no tenant), then the producer scope's export
 * read, then the router's `forward`. `accepted`, `no-broker`, `unexported` and a refusal are final (a refusal is
 * logged, as the relay logs one); a paused export or a failure is the store's to retry under the
 * edge's policy, until it dead-letters.
 *
 * Stated limits (dev and test only, where this broker runs):
 * - Edges are fixed when the broker is built. An app that starts subscribing later is carried by the
 *   relay, under the relay's policy.
 * - Edges are given to an in-memory broker only. A broker over a `file` outlives the edges it was
 *   built with: reopened with an edge added, a message it already owed the relay would go to neither
 *   (the store owes a new subscription only what it owes nobody, and the relay leaves the covered app
 *   out); reopened with one dropped, what it owed that edge would stay pending. So it is refused.
 * - The relay's hop view (`relayHops`) does not list an edge's app. Its state is the store's:
 *   `queue()` and `deadLetters()`, under the edge's subscription name.
 * - Eligibility is judged before the prune as well (`InProcessDeliveryBroker`'s pass): a tenant the
 *   app does not subscribe in settles, one whose answer is unknown is held (not sent, not expired)
 *   until it is known, and an edge's lanes are per (tenant, key), so neither stops another tenant's
 *   key. Whether the producer exports the event is still read per message, here: an `unexported` one
 *   past its time to live goes to dead letter first and stops its own tenant's key until discarded.
 *
 * Not the hosted path: a Durable Object broker is given no edges, and nothing here is read there.
 */
import type { ReceiverDelivery, RelayMessage } from '@substrat-run/contracts';
import { screenRelayError, type BrokerRelayOptions, type BrokerSql, type DeliveryReceiver, type RelayRouter } from '@substrat-run/kernel';

/** One subscribing app's subscription to one type, with the receiver policy it declares. */
export interface RelayEdge {
  app: string;
  type: string;
  delivery?: ReceiverDelivery;
}

/** The store subscription an edge is registered as. */
export const relayEdgeSubscription = (edge: Pick<RelayEdge, 'app' | 'type'>): string => `relay:${edge.app}:${edge.type}`;

/** Refuse two edges for one (app, type): one subscription is one policy. */
export function assertDistinctEdges(edges: readonly RelayEdge[]): void {
  const seen = new Set<string>();
  for (const e of edges) {
    const name = relayEdgeSubscription(e);
    if (seen.has(name)) throw new Error(`relay: '${e.app}' subscribes to '${e.type}' twice — one edge is one subscription under one policy`);
    seen.add(name);
  }
}

/** Refuse edges on a broker over a file: it outlives them (the limit above). */
export function assertEdgesInMemory(file: string | undefined, edges: readonly RelayEdge[] | undefined): void {
  if (file !== undefined && edges !== undefined && edges.length > 0) {
    throw new Error('relay: edges are fixed for a broker’s life, and a broker over a file outlives them — give edges to an in-memory broker');
  }
}

/** The relay's router, with the apps an edge covers left out of `subscribers`. `forward` is the router's own. */
export function routerWithout(router: RelayRouter, edges: readonly RelayEdge[]): RelayRouter {
  if (edges.length === 0) return router;
  const covered = new Set(edges.map(relayEdgeSubscription));
  return {
    subscribers: async (input) => (await router.subscribers(input)).filter(({ app }) => !covered.has(relayEdgeSubscription({ app, type: input.type }))),
    forward: (tenantId, handoff) => router.forward(tenantId, handoff),
  };
}

/** The receiver registered under {@link relayEdgeSubscription}: one hop of the relay, for one app and one type. */
export function relayEdgeReceiver(
  edge: RelayEdge,
  seams: Pick<BrokerRelayOptions, 'router' | 'exports' | 'log'>,
  sql: BrokerSql,
): DeliveryReceiver {
  const log = seams.log ?? ((line: Record<string, unknown>) => console.log(JSON.stringify({ broker: 'relay', ...line })));
  return {
    deliver: async (message) => {
      // The store owes an edge only its type's events (`eventTypes`); held here too, defensively.
      if (message.kind !== 'event' || message.type !== edge.type) return;
      try {
        // Asked per message, as the relay asks (`subscribers`): an edge names no tenant, so an app
        // with no live install in this message's tenant, or one that stopped importing the type, is
        // owed nothing here, where the relay would open no hop. The router is the unfiltered one.
        const apps = await seams.router.subscribers({ tenantId: message.tenantId, scopeId: message.scopeId, type: edge.type });
        const subscription = apps.find((s) => s.app === edge.app);
        if (!subscription) return;
        const exported = await seams.exports.exportOne({
          tenantId: message.tenantId,
          scopeId: message.scopeId,
          consumer: edge.app,
          message,
          ...(subscription.types ? { due: subscription.types } : {}),
          ...(subscription.offered && subscription.offered.length > 0 ? { offered: subscription.offered } : {}),
        });
        if (exported.outcome === 'unexported') return;
        if (exported.outcome === 'paused') throw new Error(`paused: '${edge.app}' lacks ${exported.missing.join(', ')}`);
        const body = exported.outcome === 'released' ? { event: exported.event } : { withheld: exported.withheld };
        const answer = await seams.router.forward(message.tenantId, {
          to: edge.app,
          message: {
            id: message.id,
            kind: 'event',
            scopeId: message.scopeId as RelayMessage['scopeId'],
            type: message.type,
            body,
            committedAt: message.committedAt,
          },
        });
        if (answer.outcome === 'refused') {
          log({ event: 'relay-refused', reason: answer.reason, messageId: message.id, to: edge.app, tenantId: message.tenantId });
        }
      } catch (err) {
        // Screened as the relay screens its own: an erasure that landed while the call was out must
        // not come back through the text of its failure.
        throw new Error(screenRelayError(sql, message.tenantId, message.scopeId, err instanceof Error ? err.message : String(err)));
      }
    },
  };
}
