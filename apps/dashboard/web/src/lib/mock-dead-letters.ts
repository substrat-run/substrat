import type { DashboardClient } from './api.generated';

/** One entry of Data › Dead letter, as the team's own read returns it (with content). */
export type BrokerDeadLetterRow = Awaited<ReturnType<DashboardClient['listAppBrokerDeadLetters']>>['entries'][number];

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();
const DAY = 86_400_000;

/**
 * The dev preview's dead letter (#3474): an event a webhook receiver refused, one whose person was
 * erased since (its payload is gone, so only the envelope shows), and a platform request that timed
 * out. The demo "Acme" tenant; no real message.
 */
export const MOCK_BROKER_DEAD_LETTERS: BrokerDeadLetterRow[] = [
  {
    messageId: '01JDMOCKMSG000000000000001',
    receiver: 'default',
    kind: 'event',
    type: 'ticket.replied',
    scopeId: '01J2Q8Z3V9K4W7X2M5N6P7APP1',
    committedAt: ago(3 * 3_600_000),
    key: 'ticket:01JDMOCKTKT00000000000001',
    attempts: 8,
    lastStatus: 422,
    deadAt: ago(2 * 3_600_000),
    expiresAt: ahead(14 * DAY - 2 * 3_600_000),
    resends: 0,
    lastError: 'webhook answered 422: field "assignee" is not a known user',
    body: JSON.stringify({
      id: '01JDMOCKMSG000000000000001',
      type: 'ticket.replied',
      entity_type: 'ticket',
      entity_id: '01JDMOCKTKT00000000000001',
      subject_id: null,
      pii_class: 'none',
      payload: JSON.stringify({ ticketId: '01JDMOCKTKT00000000000001', assignee: 'support-team-2', status: 'waiting-on-customer' }),
      occurred_at: ago(3 * 3_600_000),
    }),
  },
  {
    messageId: '01JDMOCKMSG000000000000002',
    receiver: 'default',
    kind: 'event',
    type: 'contact.updated',
    scopeId: '01J2Q8Z3V9K4W7X2M5N6P7APP1',
    committedAt: ago(4 * DAY),
    key: null,
    attempts: 8,
    lastStatus: 500,
    deadAt: ago(4 * DAY - 3_600_000),
    expiresAt: ahead(10 * DAY),
    resends: 1,
    lastError: 'receiver failed: internal error',
    body: JSON.stringify({
      id: '01JDMOCKMSG000000000000002',
      type: 'contact.updated',
      entity_type: 'contact',
      entity_id: '01JDMOCKCNT00000000000002',
      subject_id: '01JDMOCKSUB00000000000002',
      pii_class: 'personal',
      payload: null,
      occurred_at: ago(4 * DAY),
    }),
  },
  {
    messageId: '01JDMOCKMSG000000000000003',
    receiver: 'default',
    kind: 'intent',
    type: 'email:send',
    scopeId: '01J2Q8Z3V9K4W7X2M5N6P7APP1',
    committedAt: ago(26 * 3_600_000),
    key: null,
    attempts: 5,
    lastStatus: null,
    deadAt: ago(20 * 3_600_000),
    expiresAt: ahead(13 * DAY),
    resends: 0,
    lastError: 'timed out after 30 s',
    body: JSON.stringify({
      id: '01JDMOCKMSG000000000000003',
      kind: 'email:send',
      payload: JSON.stringify({ template: 'weekly-digest', to: 'team@example.com' }),
      requested_at: ago(26 * 3_600_000),
    }),
  },
];
