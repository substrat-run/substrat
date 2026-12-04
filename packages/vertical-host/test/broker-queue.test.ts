/**
 * The deployment's half of the broker's queue view (K-74, #3877): `/internal/broker/queue`. As the
 * dead letter's door: the control plane decides whether the read carries content, and asked without
 * it the door leaves each waiting message's body and the receiver's error text behind; every
 * delivery shown is the asking tenant's; the broker's epoch times leave as instants. The plane's half
 * is control-plane-api's `broker-queue.test.ts`, the broker's own read the delivery-policy suite.
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { PLATFORM_SECRET_HEADER, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { mountPlatformSurface, type DeploymentBroker, type VerticalScopeHost } from '../src/index.js';

type Env = { PLATFORM_SECRET: string };
const SECRET = 'sekret';
const ENV: Env = { PLATFORM_SECRET: SECRET };
const T = tenantId.parse(ulid());
const AT = Date.parse('2026-11-28T10:00:00.000Z');

const delivery = (tenant: string) => ({
  messageId: ulid(),
  receiver: 'default',
  kind: 'event' as const,
  type: 'order.placed',
  tenantId: tenant,
  scopeId: ulid(),
  committedAt: '2026-11-28T10:00:00.000Z',
  key: '17',
  attempts: 2,
  receivedAt: AT,
  wait: 'retry' as const,
  nextAt: AT + 4_000,
  lastStatus: 503,
  traceId: null,
  invocationId: null,
  ttlEndsAt: null,
  repeatSafe: true,
  lastError: 'no mailbox for Ada',
  body: '{"payload":"Ada"}',
});

const read = (deliveries: ReturnType<typeof delivery>[]) => ({
  stats: { depth: deliveries.length, oldestAt: AT, pausedReceivers: 0, deadLetters: 0 },
  held: 0,
  receivers: [{ receiver: 'default', pending: deliveries.length, retrying: 1, dead: 0, oldestAt: AT, state: 'slowed' as const, blockedUntil: AT + 2_000, failures: 1 }],
  deliveries,
});

const mounted = (broker: Partial<DeploymentBroker> | null) => {
  const app = new Hono<{ Bindings: Env }>();
  mountPlatformSurface<Env>(app, {
    platformSecret: (env) => env.PLATFORM_SECRET,
    hostFor: () => ({}) as unknown as VerticalScopeHost,
    roles: [],
    ownerRoleKey: 'admin',
    ...(broker ? { deliveryBroker: () => ({ acceptRelayed: async () => ({ outcome: 'no-broker' as const }), ...broker }) } : {}),
  });
  return (body: unknown) =>
    app.request(
      'http://vertical/internal/broker/queue',
      { method: 'POST', headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: SECRET }, body: JSON.stringify(body) },
      ENV,
    );
};

describe('/internal/broker/queue (#3877)', () => {
  it("answers the tenant's queue with instants, content only when asked, and never another tenant's delivery", async () => {
    const mine = delivery(T);
    const asked: unknown[] = [];
    const send = mounted({
      deliveryQueue: async (opts) => (asked.push(opts), read([mine, delivery(tenantId.parse(ulid()))])),
    });

    const withContent = await (await send({ tenantId: T, content: true, receiver: 'default', limit: 10 })).json();
    expect(withContent).toEqual({
      content: true,
      totals: { depth: 2, oldestAt: '2026-11-28T10:00:00.000Z', pausedReceivers: 0, deadLetters: 0 },
      held: 0,
      receivers: [
        { receiver: 'default', pending: 2, retrying: 1, dead: 0, oldestAt: '2026-11-28T10:00:00.000Z', state: 'slowed', blockedUntil: '2026-11-28T10:00:02.000Z', failures: 1 },
      ],
      deliveries: [
        {
          messageId: mine.messageId, receiver: 'default', kind: 'event', type: 'order.placed', scopeId: mine.scopeId,
          committedAt: mine.committedAt, key: '17', attempts: 2, receivedAt: '2026-11-28T10:00:00.000Z', wait: 'retry',
          nextAt: '2026-11-28T10:00:04.000Z', lastStatus: 503, traceId: null, invocationId: null, ttlEndsAt: null, repeatSafe: true,
          lastError: 'no mailbox for Ada', body: '{"payload":"Ada"}',
        },
      ],
    });

    const without = await (await send({ tenantId: T, content: false })).json();
    expect(JSON.stringify(without)).not.toContain('Ada');
    expect(without).toMatchObject({ content: false, deliveries: [{ messageId: mine.messageId, wait: 'retry' }] });
    expect(asked).toEqual([{ receiver: 'default', limit: 10, content: true }, { content: false }]);
  });

  it('answers 404 with no broker, 501 for a broker built before the queue, and 400 for a body that does not say about content', async () => {
    expect((await mounted(null)({ tenantId: T, content: false })).status).toBe(404);
    expect((await mounted({})({ tenantId: T, content: false })).status).toBe(501);
    expect((await mounted({ deliveryQueue: async () => read([]) })({ tenantId: T })).status).toBe(400);
  });

  it('resumes a receiver and sends a message now on the tenant\'s broker, answering what moved, and 501 for a broker built before (part 2)', async () => {
    const calls: string[] = [];
    const app = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(app, {
      platformSecret: (env) => env.PLATFORM_SECRET,
      hostFor: () => ({}) as unknown as VerticalScopeHost,
      roles: [],
      ownerRoleKey: 'admin',
      deliveryBroker: () => ({
        acceptRelayed: async () => ({ outcome: 'no-broker' as const }),
        resumeReceiver: async (r) => (calls.push(`resume ${r}`), r === 'webhook'),
        sendNow: async (id, r) => (calls.push(`send-now ${id} ${r ?? '*'}`), 2),
      }),
    });
    const send = (path: string, body: unknown) =>
      app.request(`http://vertical${path}`, { method: 'POST', headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: SECRET }, body: JSON.stringify(body) }, ENV);
    expect(await (await send('/internal/broker/queue/resume', { tenantId: T, receiver: 'webhook' })).json()).toEqual({ moved: 1 });
    expect(await (await send('/internal/broker/queue/resume', { tenantId: T, receiver: 'default' })).json()).toEqual({ moved: 0 });
    expect(await (await send('/internal/broker/queue/send-now', { tenantId: T, messageId: 'm1' })).json()).toEqual({ moved: 2 });
    expect(calls).toEqual(['resume webhook', 'resume default', 'send-now m1 *']);
    expect((await send('/internal/broker/queue/resume', { tenantId: T })).status).toBe(400);

    const before = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(before, {
      platformSecret: (env) => env.PLATFORM_SECRET,
      hostFor: () => ({}) as unknown as VerticalScopeHost,
      roles: [],
      ownerRoleKey: 'admin',
      deliveryBroker: () => ({ acceptRelayed: async () => ({ outcome: 'no-broker' as const }) }),
    });
    for (const [path, body] of [['/internal/broker/queue/resume', { tenantId: T, receiver: 'webhook' }], ['/internal/broker/queue/send-now', { tenantId: T, messageId: 'm1' }]] as const) {
      const res = await before.request(`http://vertical${path}`, { method: 'POST', headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: SECRET }, body: JSON.stringify(body) }, ENV);
      expect(res.status, path).toBe(501);
    }
  });
});
