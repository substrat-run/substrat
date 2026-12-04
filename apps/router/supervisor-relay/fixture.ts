/**
 * The stand-in for a pushed script's broker supervisor (#3491): a Durable Object that, from its
 * ALARM, hands one message to the router through a service binding. No request is in flight when
 * the alarm runs, so no dispatch parameters exist, which is the case the transport is for.
 */
import { DurableObject } from 'cloudflare:workers';

type Relay = { relay(sender: unknown, handoff: unknown): Promise<unknown> };

interface FixtureEnv {
  SUBSTRAT_BROKER_RELAY: Relay;
  UNWRITTEN_RELAY: Relay;
}

interface Pending {
  binding: keyof FixtureEnv;
  sender: unknown;
  handoff: unknown;
}

export class RelayingBroker extends DurableObject<FixtureEnv> {
  /** Keep what the alarm will send, and arm it. */
  async arm(pending: Pending): Promise<void> {
    await this.ctx.storage.put('pending', pending);
    await this.ctx.storage.setAlarm(Date.now() + 60_000);
  }

  async alarm(): Promise<void> {
    const pending = (await this.ctx.storage.get<Pending>('pending'))!;
    const answer = await this.env[pending.binding].relay(pending.sender, pending.handoff);
    await this.ctx.storage.put('answer', answer);
  }

  /** What the router answered the alarm's call. */
  async answer(): Promise<unknown> {
    return this.ctx.storage.get('answer');
  }
}

export default {
  // A worker needs a fetch handler; the suite drives the object, never this.
  fetch: () => new Response('supervisor relay workerd suite'),
};
