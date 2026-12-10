import { env, runDurableObjectAlarm } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

/**
 * The supervisor's relay transport (#3491, Track B), in workerd: a Durable Object's alarm reaches
 * the router's `SupervisorRelayCalls` through a service binding, and the router names the calling
 * app from the binding's props, which the script cannot write. The sender the call carries claims
 * another app and is not what names it. This router lists no first-party app the relay admits
 * (`SUPERVISOR_RELAY_FIRST_PARTY_APPS`, #3491), so every call is answered as a retry naming the app
 * the props carried: that answer is the evidence. Nothing the
 * object did went out through egress, which a Durable Object's call would bypass anyway (D-58).
 */

const handoff = {
  to: 'billing',
  message: { id: '01JZ00000000000000000MSG01', kind: 'event', scopeId: '01JZ0000000000000000SENDER', type: 'order.placed', body: {}, committedAt: '2026-11-28T10:00:00.000Z' },
};
/** What a script might pass to speak as another app: the sender has no field for one, and the router reads the app from the props. */
const forged = { app: 'admin', tenantId: '01JZ0000000000000000OTHER1', scopeId: '01JZ0000000000000000SENDER' };

async function alarmAnswer(name: string, binding: 'SUBSTRAT_BROKER_RELAY' | 'UNWRITTEN_RELAY'): Promise<unknown> {
  const broker = env.BROKER.get(env.BROKER.idFromName(name));
  await broker.arm({ binding, sender: forged, handoff });
  expect(await runDurableObjectAlarm(broker)).toBe(true);
  // The call went through the binding: nothing left the object through egress.
  expect(await (await env.EGRESS_SEEN.fetch('https://harness/seen')).json()).toEqual([]);
  return broker.answer();
}

describe('the supervisor relay transport, from an alarm (#3491)', () => {
  it('names the caller from the binding the uploader wrote, never from the call', async () => {
    expect(await alarmAnswer('propped', 'SUBSTRAT_BROKER_RELAY')).toEqual({
      ok: false,
      status: 503,
      message: "this router admits no supervisor relay for 'shop', so 'shop' relays nothing over this binding (#3491)",
    });
  });

  it('names no caller through a binding the uploader did not write', async () => {
    expect(await alarmAnswer('unwritten', 'UNWRITTEN_RELAY')).toEqual({
      ok: false,
      status: 503,
      message: 'this binding carries no app the uploader set, so the router cannot name the caller',
    });
  });
});
