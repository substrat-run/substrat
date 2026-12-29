/**
 * K-74, A5 (#3471): the delivery broker class the uploader supplies to a pushed vertical, bound as
 * `SUBSTRAT_DELIVERY_BROKER` (`withPlatformEntry`), the way it supplies the scope sweeper.
 *
 * It holds no broker of its own. It forwards every call to the class the vertical's own
 * `defineScopeDO` registered (`registerPlatformDeliveryBroker`, `delivery-broker-platform.ts`), made
 * once per object over the same state and env, so a scope and its broker always run one kernel. A
 * bundle whose kernel predates the registration has scopes that never hand off, so nothing calls
 * this; if something does, it is told why rather than handed a broker of another kernel.
 *
 * Bundled on its own by `tools/platform-entry-emit.mts` into the module the entry re-exports, so it
 * imports nothing but `cloudflare:workers`. `PLATFORM_DELIVERY_BROKER_KEY` is spelled out for that
 * reason; control-plane-api's `platform-entry.test.ts` holds the two equal.
 */
import { DurableObject } from 'cloudflare:workers';

const PLATFORM_DELIVERY_BROKER_KEY = 'substrat.delivery-broker';

type Forwarded = Record<string, (...args: unknown[]) => Promise<unknown>>;
type Factory = () => new (ctx: DurableObjectState, env: unknown) => object;

const PREDATES =
  "this deployment's kernel registers no delivery broker (it predates K-74's platform broker): " +
  'update @substrat-run/adapter-cloudflare and push again';

export class SubstratDeliveryBrokerDO extends DurableObject {
  #impl: Forwarded | null;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    const make = (globalThis as unknown as Record<symbol, Factory | undefined>)[Symbol.for(PLATFORM_DELIVERY_BROKER_KEY)];
    this.#impl = typeof make === 'function' ? (new (make())(ctx, env) as Forwarded) : null;
  }

  #call(method: string, args: unknown[]): Promise<unknown> {
    if (!this.#impl) return Promise.reject(new Error(PREDATES));
    const fn = this.#impl[method];
    if (typeof fn !== 'function') return Promise.reject(new Error(`this deployment's delivery broker has no '${method}'`));
    return fn.apply(this.#impl, args);
  }

  handOff(...args: unknown[]) { return this.#call('handOff', args); }
  marks(...args: unknown[]) { return this.#call('marks', args); }
  state(...args: unknown[]) { return this.#call('state', args); }
  eraseSubject(...args: unknown[]) { return this.#call('eraseSubject', args); }
  counts(...args: unknown[]) { return this.#call('counts', args); }
  deadLetters(...args: unknown[]) { return this.#call('deadLetters', args); }
  deliveryQueue(...args: unknown[]) { return this.#call('deliveryQueue', args); }
  resumeReceiver(...args: unknown[]) { return this.#call('resumeReceiver', args); }
  sendNow(...args: unknown[]) { return this.#call('sendNow', args); }
  resend(...args: unknown[]) { return this.#call('resend', args); }
  discard(...args: unknown[]) { return this.#call('discard', args); }
  acceptRelayed(...args: unknown[]) { return this.#call('acceptRelayed', args); }
  request(...args: unknown[]) { return this.#call('request', args); }
  reply(...args: unknown[]) { return this.#call('reply', args); }
  waitOf(...args: unknown[]) { return this.#call('waitOf', args); }
  relayHops(...args: unknown[]) { return this.#call('relayHops', args); }
  /** Every staff call on where the broker lives. A broker of one form alone has none, and says so. */
  moveCall(...args: unknown[]) { return this.#call('moveCall', args); }

  /** The wake's info goes with it, so the broker's next alarm is set after the time this one runs for. */
  async alarm(info?: AlarmInvocationInfo): Promise<void> {
    // No broker, nothing armed it: an alarm with nothing behind it is a no-op, never a retry loop.
    if (!this.#impl) return;
    await this.#call('alarm', [info]);
  }
}
