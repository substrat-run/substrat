/**
 * Track B (#3466): the delivery broker's facet as an upload would carry it, in local workerd. The
 * config bundles the platform broker from Todo's own packages (`bundleBrokerFacet` in the CLI) into
 * the `SUBSTRAT_BROKER_FACET` var, and the supervisor loads it inert through the Worker Loader with
 * `brokerFacetCodeFrom` (`worker.ts`). The supervisor and the broker's guarantees are held by
 * adapter-cloudflare's `broker-facets/` suite, on a fixture facet with short waits; this one holds
 * that the PACKAGED module is a broker: it takes a handoff, its alarm delivers it, and what it holds
 * survives a reload of the facet.
 *
 * Every broker is fresh: storage carries across `it`s in this pool.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { brokerName, ulid, type BrokerCountDay, type BrokerMessage, type HandoffMarks } from '@substrat-run/kernel';
import { BROKER_FACET_KEY, BROKER_FACET_MODULE, brokerFacetCodeFrom, type DeliveryBrokerSupervisorEnv } from '@substrat-run/adapter-cloudflare';
// The same packaged broker, as the Text module an upload would carry it in (`vitest.broker-facet.config.ts`).
import packagedText from '../../.workerd-uploaded/broker-facet/broker-facet.txt';

interface BrokerSuiteEnv extends DeliveryBrokerSupervisorEnv {
  BROKER: DurableObjectNamespace;
  SCOPE: DurableObjectNamespace;
  SUBSTRAT_VERTICAL: string;
  SUBSTRAT_BROKER_FACET: string;
}
interface BrokerStub {
  handOff(messages: BrokerMessage[], options?: { mode?: 'shadow' | 'live' }): Promise<unknown>;
  marks(tenantId: string, scopeId: string): Promise<HandoffMarks>;
  counts(): Promise<BrokerCountDay[]>;
  deadLetters(): Promise<unknown[]>;
}

const e = env as unknown as BrokerSuiteEnv;
const brokerOf = (t: string) => e.BROKER.get(e.BROKER.idFromName(brokerName(t, e.SUBSTRAT_VERTICAL))) as DurableObjectStub & BrokerStub;
const readsOf = (s: string) => (e.SCOPE.get(e.SCOPE.idFromName(s)) as unknown as { reads(): Promise<number> }).reads();

/** A rollout or an eviction of the facet: the supervisor stays, the broker is constructed again from the packaged text. */
const reloadFacet = (t: string) =>
  runInDurableObject(brokerOf(t), (_instance, state) => {
    state.facets.abort('broker', new Error('todo broker-facet test: reload'));
  });

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 1_500): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The day's counts at the live receiver, by outcome. */
async function live(t: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const c of await brokerOf(t).counts()) if (c.receiver === 'live') out[c.outcome] = (out[c.outcome] ?? 0) + c.n;
  return out;
}

const intent = (t: string, s: string): BrokerMessage => ({
  id: ulid(),
  kind: 'intent',
  tenantId: t,
  scopeId: s,
  type: 'notify',
  body: '{}',
  committedAt: new Date().toISOString(),
});

describe("the packaged broker facet, from Todo's packages (Track B, #3466)", () => {
  it('reads a published Text module when the var is absent, the var winning, and refuses when neither holds one', () => {
    const key = Symbol.for(BROKER_FACET_KEY);
    const published = globalThis as Record<symbol, unknown>;
    const { SUBSTRAT_BROKER_FACET: _var, ...noVar } = e;
    // The suite's env with the var as given, or without it when given none.
    const codeOf = (facet?: string) => brokerFacetCodeFrom(facet === undefined ? noVar : { ...noVar, SUBSTRAT_BROKER_FACET: facet }).modules[BROKER_FACET_MODULE];
    // The Text module carries the whole packaged broker, byte for byte what the var carries.
    expect(packagedText.length).toBeGreaterThan(500_000);
    expect(packagedText).toBe(e.SUBSTRAT_BROKER_FACET);
    try {
      published[key] = packagedText;
      expect(codeOf()).toBe(packagedText);
      expect(codeOf('')).toBe(packagedText);
      expect(codeOf('the var')).toBe('the var');
      published[key] = '';
      expect(() => codeOf()).toThrow(/neither SUBSTRAT_BROKER_FACET nor a published Text module/);
      delete published[key];
      expect(() => codeOf('')).toThrow(/neither SUBSTRAT_BROKER_FACET nor a published Text module/);
    } finally {
      delete published[key];
    }
  });

  it('takes a handoff, delivers it from the alarm, and keeps what it holds across a facet reload', async () => {
    const t = ulid();
    const s = ulid();
    const first = intent(t, s);

    // Handed off live: the supervisor's alarm is due at once, and the live receiver reads the intent
    // from its scope (absent: already run) and acks it.
    await brokerOf(t).handOff([first], { mode: 'live' });
    expect(await until(() => live(t), (c) => c.delivered === 1)).toEqual({ delivered: 1 });
    expect(await readsOf(s)).toBe(1);

    // The facet reloads. The new instance reads the same rows: the handoff's mark and the ack.
    await reloadFacet(t);
    expect((await brokerOf(t).marks(t, s)).intent).toBe(first.id);
    expect(await live(t)).toEqual({ delivered: 1 });

    // The reloaded broker takes the next handoff and delivers it, and the first is not delivered again.
    const second = intent(t, s);
    await brokerOf(t).handOff([second], { mode: 'live' });
    expect(await until(() => live(t), (c) => c.delivered === 2)).toEqual({ delivered: 2 });
    expect((await brokerOf(t).marks(t, s)).intent).toBe(second.id);
    expect(await readsOf(s)).toBe(2);
    expect(await brokerOf(t).deadLetters()).toEqual([]);
  });
});
