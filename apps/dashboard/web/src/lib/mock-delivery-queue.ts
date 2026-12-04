import type { DashboardClient } from './api.generated';

/** Data › Delivery's queue, as the team's own read returns it (with content). */
export type BrokerQueueRead = Awaited<ReturnType<DashboardClient['readAppBrokerQueue']>>;
export type QueuedDeliveryRow = BrokerQueueRead['deliveries'][number];

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();
const MIN = 60_000;
const SCOPE = '01J2Q8Z3V9K4W7X2M5N6P7APP1';

const delivery = (over: Partial<QueuedDeliveryRow> & Pick<QueuedDeliveryRow, 'messageId' | 'receiver' | 'type' | 'wait'>): QueuedDeliveryRow => ({
  kind: 'event',
  scopeId: SCOPE,
  committedAt: ago(20 * MIN),
  key: null,
  attempts: 0,
  receivedAt: ago(20 * MIN),
  nextAt: null,
  lastStatus: null,
  traceId: null,
  invocationId: null,
  ttlEndsAt: null,
  repeatSafe: true,
  lastError: null,
  ...over,
});

/**
 * The dev preview's queue (#3877): the default receiver delivering, with one message on its backoff
 * and one waiting behind it on its ordering key; a webhook receiver paused after failing in a row,
 * so everything for it waits. The demo "Acme" tenant; no real message.
 */
export const MOCK_BROKER_QUEUE: BrokerQueueRead = {
  available: true,
  content: true,
  environment: 'prod',
  totals: { depth: 4, oldestAt: ago(42 * MIN), pausedReceivers: 1, deadLetters: 3 },
  held: 0,
  receivers: [
    { receiver: 'default', pending: 2, retrying: 1, dead: 2, oldestAt: ago(20 * MIN), state: 'open', blockedUntil: null, failures: 1 },
    { receiver: 'webhook', pending: 2, retrying: 2, dead: 1, oldestAt: ago(42 * MIN), state: 'paused', blockedUntil: ahead(6 * MIN), failures: 5 },
  ],
  deliveries: [
    delivery({
      messageId: '01JDMOCKQUE000000000000001',
      receiver: 'webhook',
      type: 'ticket.closed',
      wait: 'paused',
      attempts: 3,
      receivedAt: ago(42 * MIN),
      committedAt: ago(42 * MIN),
      nextAt: ahead(6 * MIN),
      lastStatus: 503,
      lastError: 'webhook answered 503: upstream unavailable',
      body: JSON.stringify({ type: 'ticket.closed', payload: JSON.stringify({ ticketId: '01JDMOCKTKT00000000000007', closedBy: 'Ada' }) }),
    }),
    delivery({
      messageId: '01JDMOCKQUE000000000000002',
      receiver: 'default',
      type: 'ticket.replied',
      wait: 'retry',
      key: 'ticket:01JDMOCKTKT00000000000003',
      attempts: 2,
      nextAt: ahead(40_000),
      lastStatus: 500,
      lastError: 'receiver threw: database is locked',
      body: JSON.stringify({ type: 'ticket.replied', payload: JSON.stringify({ ticketId: '01JDMOCKTKT00000000000003', by: 'Linus' }) }),
    }),
    delivery({
      messageId: '01JDMOCKQUE000000000000003',
      receiver: 'default',
      type: 'ticket.closed',
      wait: 'ordering',
      key: 'ticket:01JDMOCKTKT00000000000003',
      body: JSON.stringify({ type: 'ticket.closed', payload: JSON.stringify({ ticketId: '01JDMOCKTKT00000000000003' }) }),
    }),
    delivery({
      messageId: '01JDMOCKQUE000000000000002',
      receiver: 'webhook',
      type: 'ticket.replied',
      wait: 'paused',
      key: 'ticket:01JDMOCKTKT00000000000003',
      attempts: 1,
      nextAt: ahead(6 * MIN),
      lastStatus: 503,
      lastError: 'webhook answered 503: upstream unavailable',
      body: JSON.stringify({ type: 'ticket.replied', payload: JSON.stringify({ ticketId: '01JDMOCKTKT00000000000003', by: 'Linus' }) }),
    }),
  ],
};
