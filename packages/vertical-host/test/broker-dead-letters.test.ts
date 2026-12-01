/**
 * The deployment's half of the broker's dead-letter view (K-74, #3474): `/internal/broker/dead-letters`
 * and its resend and discard doors. The control plane decides whether a read carries content; asked
 * without it, the door leaves the message's body and the receiver's error text behind, so they never
 * leave the app's script for a staff read. Every row is the asking tenant's. The plane's half is
 * control-plane-api's `broker-dead-letters.test.ts`.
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

const row = (tenant: string) => ({
  messageId: ulid(),
  receiver: 'default',
  kind: 'event' as const,
  type: 'order.placed',
  tenantId: tenant,
  scopeId: ulid(),
  committedAt: '2026-11-28T10:00:00.000Z',
  key: null,
  attempts: 5,
  lastError: 'bad address for Ada',
  lastStatus: 500,
  deadAt: Date.parse('2026-11-28T10:05:00.000Z'),
  expiresAt: Date.parse('2026-12-12T10:05:00.000Z'),
  resends: 0,
  traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
  invocationId: null,
  body: '{"payload":"Ada"}',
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
  return (path: string, body: unknown) =>
    app.request(
      `http://vertical${path}`,
      { method: 'POST', headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: SECRET }, body: JSON.stringify(body) },
      ENV,
    );
};

describe('/internal/broker/dead-letters (#3474)', () => {
  it("lists the tenant's dead letters, with content only when asked, and never another tenant's", async () => {
    const mine = row(T);
    const asked: unknown[] = [];
    const send = mounted({
      deadLetters: async (opts) => {
        asked.push(opts);
        return [mine, row(ulid())];
      },
    });
    const withContent = await send('/internal/broker/dead-letters', { tenantId: T, content: true });
    expect(withContent.status).toBe(200);
    expect(await withContent.json()).toEqual({
      content: true,
      entries: [
        {
          messageId: mine.messageId, receiver: 'default', kind: 'event', type: 'order.placed', scopeId: mine.scopeId,
          committedAt: mine.committedAt, key: null, attempts: 5, lastStatus: 500, resends: 0,
          traceId: '4bf92f3577b34da6a3ce929d0e0e4736', invocationId: null,
          deadAt: '2026-11-28T10:05:00.000Z', expiresAt: '2026-12-12T10:05:00.000Z',
          lastError: 'bad address for Ada', body: '{"payload":"Ada"}',
        },
      ],
    });
    const without = await (await send('/internal/broker/dead-letters', { tenantId: T, content: false, limit: 10 })).json();
    expect(without).toMatchObject({ content: false, entries: [{ messageId: mine.messageId }] });
    expect(JSON.stringify(without)).not.toContain('Ada');
    expect(asked).toEqual([{ content: true }, { content: false, limit: 10 }]);
  });

  it('resends and discards through the broker and answers how many moved', async () => {
    const calls: string[] = [];
    const send = mounted({
      resend: async (id, receiver) => (calls.push(`resend ${id} ${receiver ?? '*'}`), 1),
      discard: async (id, receiver) => (calls.push(`discard ${id} ${receiver ?? '*'}`), 0),
    });
    expect(await (await send('/internal/broker/dead-letters/resend', { tenantId: T, messageId: 'm1' })).json()).toEqual({ moved: 1 });
    expect(await (await send('/internal/broker/dead-letters/discard', { tenantId: T, messageId: 'm2', receiver: 'lake' })).json()).toEqual({ moved: 0 });
    expect(calls).toEqual(['resend m1 *', 'discard m2 lake']);
  });

  it('answers 404 with no broker and 501 for a broker built before the dead-letter methods', async () => {
    expect((await mounted(null)('/internal/broker/dead-letters', { tenantId: T, content: false })).status).toBe(404);
    const old = mounted({});
    expect((await old('/internal/broker/dead-letters', { tenantId: T, content: false })).status).toBe(501);
    expect((await old('/internal/broker/dead-letters/resend', { tenantId: T, messageId: 'm1' })).status).toBe(501);
  });

  it('refuses a body that does not say whether content is wanted', async () => {
    const send = mounted({ deadLetters: async () => [] });
    expect((await send('/internal/broker/dead-letters', { tenantId: T })).status).toBe(400);
  });
});

describe('/internal/broker/dead-letters on the broker the upload supplies (#3474, A5)', () => {
  it("reaches the tenant's broker through SUBSTRAT_DELIVERY_BROKER when the deployment names none", async () => {
    const names: string[] = [];
    const mine = row(T);
    const ns = {
      idFromName: (n: string) => (names.push(n), n),
      get: () => ({ deadLetters: async () => [mine], resend: async () => 1 }),
    };
    const app = new Hono<{ Bindings: Env & { SUBSTRAT_DELIVERY_BROKER: unknown; SUBSTRAT_VERTICAL: string } }>();
    mountPlatformSurface(app, {
      platformSecret: (env) => env.PLATFORM_SECRET,
      hostFor: () => ({}) as unknown as VerticalScopeHost,
      roles: [],
      ownerRoleKey: 'admin',
    });
    const env = { ...ENV, SUBSTRAT_DELIVERY_BROKER: ns, SUBSTRAT_VERTICAL: 'shop' };
    const send = (path: string, body: unknown) =>
      app.request(`http://vertical${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: SECRET },
        body: JSON.stringify(body),
      }, env);
    expect(await (await send('/internal/broker/dead-letters', { tenantId: T, content: false })).json()).toMatchObject({
      content: false,
      entries: [{ messageId: mine.messageId }],
    });
    expect(await (await send('/internal/broker/dead-letters/resend', { tenantId: T, messageId: mine.messageId })).json()).toEqual({ moved: 1 });
    expect(names).toEqual([`${T}/shop`, `${T}/shop`]);

    // #3639: a named environment's broker, by its own name; production is named by absence, never `prod`.
    names.length = 0;
    expect((await send('/internal/broker/dead-letters', { tenantId: T, environment: 'staging', content: false })).status).toBe(200);
    expect((await send('/internal/broker/dead-letters/resend', { tenantId: T, environment: 'staging', messageId: mine.messageId })).status).toBe(200);
    expect(names).toEqual([`${T}/shop@staging`, `${T}/shop@staging`]);
    expect((await send('/internal/broker/dead-letters', { tenantId: T, environment: 'prod', content: false })).status).toBe(400);
  });
});
