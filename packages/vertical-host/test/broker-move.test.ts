/**
 * The deployment's half of a staff call on where the delivery broker lives (broker RFC §6.2, #3466):
 * `/internal/broker/move`. It passes one parsed call to the broker and its answer back, and tells the platform
 * apart what it needs to know of a refusal: nothing here can (404, 501), the broker said no (409), ask later (503).
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { BROKER_MOVE_PATH, PLATFORM_SECRET_HEADER, tenantId } from '@substrat-run/contracts';
import { BROKER_MOVE_REFUSED, BROKER_SHUT, ulid } from '@substrat-run/kernel';
import { mountPlatformSurface, type DeploymentBroker, type VerticalScopeHost } from '../src/index.js';

type Env = { PLATFORM_SECRET: string };
const ENV: Env = { PLATFORM_SECRET: 'sekret' };
const T = tenantId.parse(ulid());

const mounted = (broker: Partial<DeploymentBroker> | null) => {
  const app = new Hono<{ Bindings: Env }>();
  const asked: unknown[] = [];
  mountPlatformSurface<Env>(app, {
    platformSecret: (env) => env.PLATFORM_SECRET,
    hostFor: () => ({}) as unknown as VerticalScopeHost,
    roles: [],
    ownerRoleKey: 'admin',
    ...(broker
      ? { deliveryBroker: (_env: Env, tenant: string, environment?: string) => (asked.push([tenant, environment]), { acceptRelayed: async () => ({ outcome: 'no-broker' as const }), ...broker }) }
      : {}),
  });
  const send = (call: unknown, more: object = {}, secret = ENV.PLATFORM_SECRET) =>
    app.request(
      `http://vertical${BROKER_MOVE_PATH}`,
      { method: 'POST', headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: secret }, body: JSON.stringify({ tenantId: T, call, ...more }) },
      ENV,
    );
  return { send, asked };
};
const throwing = (message: string) => mounted({ moveCall: async () => Promise.reject(new Error(message)) }).send({ do: 'state' });

describe('/internal/broker/move', () => {
  it("passes the parsed call to the environment's broker and its answer back, null for one that says nothing", async () => {
    const calls: unknown[] = [];
    const { send, asked } = mounted({ moveCall: async (call) => (calls.push(call), call.do === 'state' ? { form: 'facet' } : undefined) });
    const read = await send({ do: 'state' }, { environment: 'staging' });
    expect([read.status, await read.json()]).toEqual([200, { form: 'facet' }]);
    const back = await send({ do: 'put-back', since: 7 });
    expect([back.status, await back.json()]).toEqual([200, null]);
    expect(asked).toEqual([[T, 'staging'], [T, undefined]]);
    expect(calls).toEqual([{ do: 'state' }, { do: 'put-back', since: 7 }]);

    expect((await send({ do: 'open' })).status).toBe(400);
    expect((await send({ do: 'state' }, {}, 'other')).status).toBe(403);
    expect(calls).toHaveLength(2);
  });

  it.each([
    ['no broker', () => mounted(null).send({ do: 'state' }), 404, /runs no delivery broker/],
    ['a broker older than the call', () => mounted({}).send({ do: 'state' }), 501, /one form only/],
    ['a broker of one form behind a stub', () => throwing("Error: this deployment's delivery broker has no 'moveCall'"), 501, /one form only/],
    ['a class without the call', () => throwing('The RPC receiver does not implement the method "moveCall".'), 501, /one form only/],
    ['a call the broker refused', () => throwing(`BrokerMoveRefused: ${BROKER_MOVE_REFUSED}this broker is not a facet`), 409, /broker move refused: this broker is not a facet/],
    ['a broker that is shut', () => throwing(`BrokerShut: ${BROKER_SHUT}`), 503, /shut until staff open it/],
  ])('%s', async (_what, ask, status, why) => {
    const res = await ask();
    expect(res.status).toBe(status);
    expect(((await res.json()) as { detail: string }).detail).toMatch(why);
  });
});
