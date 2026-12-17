import { describe, expect, it } from 'vitest';
import type { RelaySubscribersRow } from '@substrat-run/adapter-cloudflare/routing';
import { handleSupervisorSubscribers } from '../src/supervisor-relay.js';
import type { Env } from '../src/worker.js';

/**
 * A sending broker's `subscribers` over the supervisor's transport (K-74, #3491). The calling app is
 * the binding's `props`, never an argument; the tenant and scope are the supervisor's claim, which the
 * directory holds to a live primary install of that app. Held, as `relay` is; these tests pass `open`
 * to reach the gates behind it. The directory's own answer is `relay-subscribers.test.ts`'s in
 * adapter-cloudflare.
 */

const TENANT = '01JZ0000000000000000TENANT';
const SENDER = { tenantId: TENANT, scopeId: '01JZ0000000000000000SENDER' };
const PROPS = { app: 'shop', calls: [] as string[] };
const env = { CONTROL_PLANE: {} } as unknown as Env;

function directory(state: 'ok' | 'unknown' | 'inactive' = 'ok') {
  const asked: unknown[][] = [];
  const read = async (...args: [string, string, string, string]) => {
    asked.push(args);
    return {
      caller: { state, status: state === 'inactive' ? 'suspended' : 'active' },
      subscribers: state === 'ok' ? [{ app: 'billing', delivery: { attempts: 3 } }, { app: 'crm' }] : [],
      types: { billing: ['shop.order-paid', 'shop.order-sent'] },
      offered: { billing: [{ type: 'shop.order-sent', contract: '@acme/shop.orders@1', event: 'sent' }] },
    } satisfies RelaySubscribersRow;
  };
  return { read, asked };
}

describe('the subscribers entrypoint (K-74, #3491)', () => {
  it('reads nothing while held: every call is a retry naming the binding’s app', async () => {
    const dir = directory();
    const out = await handleSupervisorSubscribers(env, PROPS, SENDER, { type: 'shop.order-paid' }, 'held', dir.read);
    expect(out).toEqual({ ok: false, status: 503, message: expect.stringContaining("'shop'") });
    expect(dir.asked).toEqual([]);
  });

  it('asks the directory for a named environment’s pairs only while relays between environments are on (D-83, #3530)', async () => {
    const asked: unknown[][] = [];
    const controlPlane = {
      idFromName: () => 'id',
      get: () => ({
        relaySubscribers: async (...args: unknown[]) => (asked.push(args), { caller: { state: 'ok', status: 'active' }, subscribers: [] }),
      }),
    };
    for (const on of [undefined, 'on']) {
      const switched = { CONTROL_PLANE: controlPlane, ...(on ? { ENVIRONMENT_BROKER_RELAY: on } : {}) } as unknown as Env;
      expect(await handleSupervisorSubscribers(switched, PROPS, SENDER, { type: 'shop.order-paid' }, 'open')).toEqual({ ok: true, subscribers: [] });
    }
    expect(asked).toEqual([
      [TENANT, SENDER.scopeId, 'shop', 'shop.order-paid'],
      [TENANT, SENDER.scopeId, 'shop', 'shop.order-paid', { environments: true }],
    ]);
  });

  it('asks the directory as the binding’s app, and answers each subscriber with its declared policy', async () => {
    const dir = directory();
    const out = await handleSupervisorSubscribers(env, PROPS, SENDER, { type: 'shop.order-paid' }, 'open', dir.read);
    expect(dir.asked).toEqual([[TENANT, SENDER.scopeId, 'shop', 'shop.order-paid']]);
    expect(out).toEqual({
      ok: true,
      subscribers: [{ app: 'billing', delivery: { attempts: 3 } }, { app: 'crm' }],
      types: { billing: ['shop.order-paid', 'shop.order-sent'] },
      // D-89: what each takes as a contract's member, carried beside the list as the directory said it.
      offered: { billing: [{ type: 'shop.order-sent', contract: '@acme/shop.orders@1', event: 'sent' }] },
    });
  });

  it.each([
    ['a binding without the props the uploader writes', {}, SENDER, 503],
    ['a sender naming no scope', PROPS, { tenantId: TENANT }, 400],
  ])('fails %s before any read', async (_, props, sender, status) => {
    const dir = directory();
    expect(await handleSupervisorSubscribers(env, props, sender, { type: 'shop.order-paid' }, 'open', dir.read)).toMatchObject({ ok: false, status });
    expect(dir.asked).toEqual([]);
  });

  it.each([
    ['unknown', "is not an instance of 'shop'"],
    ['inactive', 'not a live primary install (inactive, suspended)'],
  ] as const)('answers a caller the directory holds %s with a retried refusal and no subscribers', async (state, words) => {
    const out = await handleSupervisorSubscribers(env, PROPS, SENDER, { type: 'shop.order-paid' }, 'open', directory(state).read);
    expect(out).toEqual({ ok: false, status: 403, message: expect.stringContaining(words) });
  });
});
