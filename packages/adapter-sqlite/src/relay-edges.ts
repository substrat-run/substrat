/**
 * K-74's receiver's half, applied on the pure host: one store subscription per subscribing app and
 * type (an EDGE), under the receiver policy that app declares on its `events.consumes[].delivery`.
 *
 * The relay (`BrokerRelay`) carries an event to every subscribing app under ONE subscription and one
 * policy. Given edges, `InProcessDeliveryBroker` registers each as its own subscription instead, so
 * the kernel's `BrokerStore` applies that app's attempts, backoff, jitter, ordered lanes and dead
 * letter exactly as it does for any receiver; the relay keeps every app no edge covers, through a
 * router that leaves the covered ones out, so no event is carried twice.
 *
 * An edge's receiver does what the relay does for one hop: the producer scope's export read, then
 * the router's `forward`. `accepted`, `no-broker`, `unexported` and a refusal are final (a refusal is
 * logged, as the relay logs one); a paused export or a failure is the store's to retry under the
 * edge's policy, until it dead-letters.
 *
 * Stated limits (dev and test only, where this broker runs):
 * - Edges are fixed when the broker is built. An app that starts subscribing later is carried by the
 *   relay, under the relay's policy.
 * - A broker over a `file` reopened with a different set of edges leaves what it owed a dropped edge
 *   pending: the store skips a receiver it was not given.
 * - The relay's hop view (`relayHops`) does not list an edge's app. Its state is the store's:
 *   `queue()` and `deadLetters()`, under the edge's subscription name.
 *
 * Not the hosted path: a Durable Object broker is given no edges, and nothing here is read there.
 */
import type { ReceiverDelivery, RelayMessage } from '@substrat-run/contracts';
import { REDACTED_FAILURE_NOTE, type BrokerRelayOptions, type BrokerSql, type DeliveryReceiver, type RelayRouter } from '@substrat-run/kernel';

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

/** The relay's router, with the apps an edge covers left out of `subscribers`. `forward` is the router's own. */
export function routerWithout(router: RelayRouter, edges: readonly RelayEdge[]): RelayRouter {
  if (edges.length === 0) return router;
  const covered = new Set(edges.map(relayEdgeSubscription));
  return {
    subscribers: async (input) => (await router.subscribers(input)).filter((app) => !covered.has(relayEdgeSubscription({ app, type: input.type }))),
    forward: (tenantId, handoff) => router.forward(tenantId, handoff),
  };
}

/**
 * A failure's text, screened against the scope's erasure tombstones as the relay screens its own
 * (`screenRelayError` in the kernel's `broker-relay-erasure.ts`): an erasure that landed while the
 * call was out must not come back through the text of its failure. A local copy until the kernel
 * exports it; switching is replacing this function with that import.
 */
function screenRelayError(sql: BrokerSql, tenantId: string, scopeId: string, text: string): string {
  for (const t of sql.all<{ subject_id: string }>(
    'SELECT subject_id FROM broker_erased_subjects WHERE tenant_id = ? AND scope_id = ?',
    tenantId,
    scopeId,
  )) {
    if (text.includes(t.subject_id)) return REDACTED_FAILURE_NOTE;
  }
  return text;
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
      // Every message is owed every subscription; an edge carries its own type's events alone.
      if (message.kind !== 'event' || message.type !== edge.type) return;
      try {
        const exported = await seams.exports.exportOne({ tenantId: message.tenantId, scopeId: message.scopeId, consumer: edge.app, message });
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
        throw new Error(screenRelayError(sql, message.tenantId, message.scopeId, err instanceof Error ? err.message : String(err)));
      }
    },
  };
}
