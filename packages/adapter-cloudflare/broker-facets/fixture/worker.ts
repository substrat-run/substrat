/**
 * The fixture script: platform code only. Its broker class is the supervisor, and the broker's code
 * (`facet.ts`, bundled by the suite's config) arrives as a var holding text, never imported here.
 *
 * `FakeScopeDO` stands in for the app's scopes: it answers the reads a broker's receivers
 * make, records what a queued peer call was settled with, and settles its intents when the suite's control plane says the drain ran. `ScratchDO` is a
 * plain object whose storage the fence tests fill by hand.
 *
 * `ObservedBrokerDO` is the same supervisor with the three observability bindings an upload may add
 * (#3474, #3472): a telemetry dataset and the two lake streams, each a recorder the suite reads
 * (`carriedSink`). `BrokerDO` binds none of them, as a script that binds none.
 *
 * `RelayBrokerDO` is the supervisor of a script that carries the relay (#3469): the relay's transport
 * bound, a recorder standing in for the router's `SupervisorRelayCalls` (`relaySink`), the version's
 * declared imports in their var, and the app's modules handed to the supervisor (none, here).
 *
 * `TwoFormBrokerDO` is the platform's supplied broker class in a script whose entry declares
 * `scopes: "new-supervised"` beside the broker: the object broker registered first, as `defineScopeDO`
 * registers it, then the supervisor with `keepObjectBrokers`, as the rendered entry calls it. Nothing
 * else in this script registers a broker, so the isolate's slot is this class's alone.
 */
import { DurableObject } from 'cloudflare:workers';
import { PEER_INVOKE_KIND, PLATFORM_DELIVERY_BROKER_KEY, RELAY_IMPORTS_BINDING, SUPERVISOR_RELAY_BINDING } from '@substrat-run/contracts';
import {
  BROKER_DELIVERY_LAKE_BINDING,
  BROKER_LAKE_BINDING,
  BROKER_TELEMETRY_BINDING,
  type BrokerErasureTarget,
  type IntentState,
  type PlatformRequestRawRow,
} from '@substrat-run/kernel';
import { registerPlatformDeliveryBroker } from '../../src/delivery-broker-platform.js';
import {
  defineDeliveryBrokerSupervisorDO,
  registerSupervisedDeliveryBroker,
  type BrokerSupervisorMoves,
  type DeliveryBrokerSupervisorEnv,
} from '../../src/delivery-broker-supervisor-do.js';
import { MovableBroker, type BrokerForm, type BrokerMoveTiming } from '../../src/broker-mover.js';
import type { BrokerMoveAsked } from '../../src/broker-move.js';
import type { BrokerReopening } from '../../src/broker-door.js';
import { SubstratDeliveryBrokerDO } from '../../src/supplied-delivery-broker.js';
import type { ScopeClass, ServedCall } from '../../src/scope-facet-move.js';
import { withRecovery } from './recovery.js';
import { FIXTURE_APP, FIXTURE_CONTROL_PLANE_URL, FIXTURE_PREARM_MS, FIXTURE_SECRET } from './constants.js';

export interface FixtureEnv extends DeliveryBrokerSupervisorEnv {
  /** The inert facet bundle (`facet.ts`, bundled), as text. */
  BROKER_FACET_BUNDLE: string;
  BROKER: DurableObjectNamespace;
  OBSERVED_BROKER: DurableObjectNamespace;
  FAKE_SCOPE: DurableObjectNamespace;
  /** The supervisor class of an app that runs both (`SCOPE_SUPERVISED`): where a moved scope's rows are. */
  FAKE_SUPERVISED_SCOPE: DurableObjectNamespace;
  SCRATCH: DurableObjectNamespace;
  RELAY_BROKER: DurableObjectNamespace;
  TWO_FORM_BROKER: DurableObjectNamespace;
  MOVING_BROKER: DurableObjectNamespace;
}

const supervisorOptions = {
  code: (env: DeliveryBrokerSupervisorEnv) => ({
    mainModule: 'facet.js',
    modules: { 'facet.js': (env as FixtureEnv).BROKER_FACET_BUNDLE },
    compatibilityDate: '2026-07-01',
    compatibilityFlags: ['nodejs_compat'],
  }),
  app: FIXTURE_APP,
  prearmMs: FIXTURE_PREARM_MS,
  forward: ['probe', 'misuse', 'advance', 'failures', 'misuseCarried', 'relayProbe'],
};
/** For the move's suite, which opens the facet itself. A function: an entry module exports no constant. */
export const fixtureSupervisorOptions = () => supervisorOptions;
const Supervisor = defineDeliveryBrokerSupervisorDO(supervisorOptions);
const RelaySupervisor = defineDeliveryBrokerSupervisorDO({ ...supervisorOptions, relayHost: { modules: [] } });

/** The supervisor with the bindings an upload would give it: the app's scopes, in an app that runs both classes, and the control plane. */
export class BrokerDO extends Supervisor {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, {
      ...env,
      SCOPE: env.FAKE_SCOPE,
      SCOPE_SUPERVISED: env.FAKE_SUPERVISED_SCOPE,
      CONTROL_PLANE_URL: FIXTURE_CONTROL_PLANE_URL,
      PLATFORM_SECRET: FIXTURE_SECRET,
    } as FixtureEnv);
  }
}

const brokerSlot = globalThis as unknown as Record<symbol, unknown>;
const brokerKey = Symbol.for(PLATFORM_DELIVERY_BROKER_KEY);
registerPlatformDeliveryBroker();
/** The object form alone: what the platform's broker class ran on every object before step A. */
const objectFormOnly = brokerSlot[brokerKey];
registerSupervisedDeliveryBroker(Supervisor, { keepObjectBrokers: true });

/**
 * The broker names the suite wants constructed as the release before step A constructed them, so an
 * object broker can take rows before the two-form registration first reads it. The suite and the objects
 * share one isolate.
 */
export function beforeStepA(): Set<string> {
  const g = globalThis as unknown as Record<symbol, Set<string> | undefined>;
  return (g[Symbol.for('broker-facets.before-step-a')] ??= new Set());
}

/** The supplied broker class over both forms, with the bindings `BrokerDO` gets. */
export class TwoFormBrokerDO extends SubstratDeliveryBrokerDO {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    const earlier = beforeStepA().has(ctx.id.name ?? '');
    const chooser = brokerSlot[brokerKey];
    if (earlier) brokerSlot[brokerKey] = objectFormOnly;
    try {
      super(ctx, {
        ...env,
        SCOPE: env.FAKE_SCOPE,
        SCOPE_SUPERVISED: env.FAKE_SUPERVISED_SCOPE,
        CONTROL_PLANE_URL: FIXTURE_CONTROL_PLANE_URL,
        PLATFORM_SECRET: FIXTURE_SECRET,
      });
    } finally {
      brokerSlot[brokerKey] = chooser;
    }
  }
}

/** How long a move may take, per broker name, where a test says other than this. */
export function moveTimings(): Map<string, Partial<BrokerMoveTiming>> {
  const g = globalThis as unknown as Record<symbol, Map<string, Partial<BrokerMoveTiming>> | undefined>;
  return (g[Symbol.for('broker-facets.move-timings')] ??= new Map());
}
const MOVE_TIMING: Partial<BrokerMoveTiming> = { deadlineMs: 10_000, retryMs: 50 };

/** Where a test holds a broker still: a hand-off that has entered it, or a page the facet has answered with. Oldest first. */
export interface Hold { reached: boolean; open: boolean; fails?: string }
type HoldPoint = 'handOff' | 'handedOff' | 'begin' | 'page' | 'finish';
export function holdsAt(name: string, point: HoldPoint): Hold[] {
  const g = globalThis as unknown as Record<symbol, Map<string, Hold[]> | undefined>;
  const all = (g[Symbol.for('broker-facets.holds')] ??= new Map());
  const at = `${name} ${point}`;
  return all.get(at) ?? all.set(at, []).get(at)!;
}
/** Polled: a promise of the test's request is not the object's to wait for. */
async function held(name: string, point: HoldPoint): Promise<void> {
  const hold = holdsAt(name, point).find((h) => !h.reached);
  if (!hold) return;
  hold.reached = true;
  while (!hold.open) await new Promise((resolve) => setTimeout(resolve, 5));
  if (hold.fails) throw new Error(hold.fails);
}
type ObjectForm = new (c: DurableObjectState, e: unknown) => { handOff(...args: unknown[]): Promise<unknown> };
class HeldSupervisor extends Supervisor {
  async handOff(...args: unknown[]): Promise<unknown> {
    const answered = await (Supervisor.prototype as unknown as { handOff(...a: unknown[]): Promise<unknown> }).handOff.apply(this, args);
    await held(this.ctx.id.name!, 'handedOff');
    return answered;
  }
  static moveEnd(ctx: DurableObjectState, env: FixtureEnv, attempt: string) {
    const end = (Supervisor as unknown as BrokerSupervisorMoves).moveEnd(ctx, env, attempt);
    const begin = async (...args: Parameters<typeof end.begin>) => {
      await held(ctx.id.name!, 'begin');
      return end.begin(...args);
    };
    const page = async (...args: Parameters<typeof end.page>) => {
      const answered = await end.page(...args);
      await held(ctx.id.name!, 'page');
      return answered;
    };
    const finish = async (...args: Parameters<typeof end.finish>) => {
      await held(ctx.id.name!, 'finish');
      return end.finish(...args);
    };
    const holds: Record<PropertyKey, unknown> = { begin, page, finish };
    return new Proxy(end, {
      get: (t, k) => holds[k] ?? ((...args: unknown[]) => (t as unknown as Record<PropertyKey, (...a: unknown[]) => unknown>)[k]!(...args)),
    });
  }
}

/**
 * The supplied broker class over both forms, as `TwoFormBrokerDO`, with step B's calls under their own names
 * beside the one the platform's class forwards (`moveCall`).
 */
export class MovingBrokerDO extends SubstratDeliveryBrokerDO {
  readonly #mover: MovableBroker | undefined;
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    const name = ctx.id.name ?? '';
    withRecovery(ctx.storage, name);
    const kept = brokerSlot[brokerKey];
    let opened: object | undefined;
    brokerSlot[brokerKey] = () => class extends (objectFormOnly as () => ObjectForm)() {
      override async handOff(...args: unknown[]): Promise<unknown> {
        await held(name, 'handOff');
        return super.handOff(...args);
      }
    };
    if (!beforeStepA().has(name)) {
      registerSupervisedDeliveryBroker(HeldSupervisor, { keepObjectBrokers: true, moveTiming: moveTimings().get(name) ?? MOVE_TIMING });
    }
    const make = brokerSlot[brokerKey] as () => new (c: DurableObjectState, e: unknown) => object;
    brokerSlot[brokerKey] = () => function (c: DurableObjectState, e: unknown) { return (opened = new (make())(c, e)); };
    try {
      super(ctx, {
        ...env,
        SCOPE: env.FAKE_SCOPE,
        SCOPE_SUPERVISED: env.FAKE_SUPERVISED_SCOPE,
        CONTROL_PLANE_URL: FIXTURE_CONTROL_PLANE_URL,
        PLATFORM_SECRET: FIXTURE_SECRET,
      });
    } finally {
      brokerSlot[brokerKey] = kept;
    }
    this.#mover = opened instanceof MovableBroker ? opened : undefined;
  }
  async askMove(to: BrokerForm, asked: BrokerMoveAsked, lastMoment = Date.now() + 90_000) { return this.#mover!.askMove(to, asked, lastMoment); }
  async moveState() { return this.#mover!.moveState(); }
  async scopesHeld() { return this.#mover!.scopesHeld(); }
  async shut() { return this.#mover!.shut(); }
  async putBack(since: number) { return this.#mover!.putBack(since); }
  async undoPutBack(undo: string) { return this.#mover!.undoPutBack(undo); }
  async cancelShut(erasures?: BrokerErasureTarget[]) { return this.#mover!.cancelShut(erasures); }
  async openAgain(given: BrokerReopening) { return this.#mover!.openAgain(given); }
}

/** What the observed supervisor's recorders received. The suite and the objects share one isolate. */
export interface CarriedSink {
  points: { indexes: string[]; blobs: string[]; doubles: number[] }[];
  counts: Record<string, unknown>[];
  deliveryEvents: Record<string, unknown>[];
}
export function carriedSink(): CarriedSink {
  const g = globalThis as unknown as Record<symbol, CarriedSink | undefined>;
  return (g[Symbol.for('broker-facets.carried')] ??= { points: [], counts: [], deliveryEvents: [] });
}

/** The supervisor with a telemetry dataset and both lake streams bound, each a recorder. */
export class ObservedBrokerDO extends Supervisor {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    const sink = carriedSink();
    super(ctx, {
      ...env,
      SCOPE: env.FAKE_SCOPE,
      CONTROL_PLANE_URL: FIXTURE_CONTROL_PLANE_URL,
      PLATFORM_SECRET: FIXTURE_SECRET,
      [BROKER_TELEMETRY_BINDING]: { writeDataPoint: (p: CarriedSink['points'][number]) => void sink.points.push(p) },
      [BROKER_LAKE_BINDING]: { send: async (records: Record<string, unknown>[]) => void sink.counts.push(...records) },
      [BROKER_DELIVERY_LAKE_BINDING]: { send: async (records: Record<string, unknown>[]) => void sink.deliveryEvents.push(...records) },
    } as FixtureEnv);
  }
}

/** What the relay's transport was asked: each call's method, the sender the supervisor named, and its argument. */
export interface RelaySink {
  calls: { method: 'relay' | 'subscribers'; sender: unknown; arg: unknown }[];
}
export function relaySink(): RelaySink {
  const g = globalThis as unknown as Record<symbol, RelaySink | undefined>;
  return (g[Symbol.for('broker-facets.relay')] ??= { calls: [] });
}

/** The version's declared imports, as the uploader's var holds them. */
export const FIXTURE_RELAY_IMPORTS = '[]';

/** The supervisor of a script carrying the relay: its transport a recorder, and the app's modules given. */
export class RelayBrokerDO extends RelaySupervisor {
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    const sink = relaySink();
    super(ctx, {
      ...env,
      SCOPE: env.FAKE_SCOPE,
      CONTROL_PLANE_URL: FIXTURE_CONTROL_PLANE_URL,
      PLATFORM_SECRET: FIXTURE_SECRET,
      [RELAY_IMPORTS_BINDING]: FIXTURE_RELAY_IMPORTS,
      [SUPERVISOR_RELAY_BINDING]: {
        relay: async (sender: unknown, handoff: unknown) => {
          sink.calls.push({ method: 'relay', sender, arg: handoff });
          return { ok: true, answer: { outcome: 'accepted', duplicate: false } };
        },
        subscribers: async (sender: unknown, query: { type: string }) => {
          sink.calls.push({ method: 'subscribers', sender, arg: query });
          return { ok: true, subscribers: [{ app: 'billing' }], types: { billing: [query.type] } };
        },
      },
    } as FixtureEnv);
  }
}

export class FakeScopeDO extends DurableObject {
  /** The record of the class that serves this scope (`scopeClassHere` on the object form). */
  async scopeClassHere(): Promise<ScopeClass> {
    return (await this.ctx.storage.get<ScopeClass>('class')) ?? 'object';
  }
  /** A call run only where the record says the scope is served (`serveCall` on either class). */
  async serveCall(method: string, args: unknown[]): Promise<ServedCall> {
    if ((await this.scopeClassHere()) === 'supervised') return { moved: true };
    return { served: await (this as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!(...args) };
  }
  async serveFrom(to: ScopeClass): Promise<void> {
    await this.ctx.storage.put('class', to);
  }
  async intentDeliveryState(id: string): Promise<IntentState> {
    await this.#count();
    return (await this.ctx.storage.get<boolean>('drained')) ? 'settled' : (await this.ctx.storage.get<boolean>(`intent:${id}`)) ? 'pending' : 'absent';
  }
  async eventLakeState(_id: string): Promise<'absent'> {
    await this.#count();
    return 'absent';
  }
  /** A queued peer call still pending here (`ScopeDO.pendingPlatformRequestById`). */
  async pendingPlatformRequestById(id: string): Promise<PlatformRequestRawRow | null> {
    await this.#count();
    if ((await this.intentDeliveryState(id)) !== 'pending' || (await this.ctx.storage.get(`settled:${id}`))) return null;
    return {
      id, kind: PEER_INVOKE_KIND, payload: '{"vertical":"billing","operation":"doc/write"}', requested_by: '"system"', impersonation: null, status: 'pending',
      attempts: 0, last_error: null, last_failure: null, result: null, requested_at: new Date().toISOString(), settled_at: null,
    };
  }
  async settlePlatformRequestWithEvent(tenantId: string, scopeId: string, id: string, outcome: unknown): Promise<void> {
    await this.ctx.storage.put(`settled:${id}`, { tenantId, scopeId, outcome });
  }
  async settledWith(id: string): Promise<unknown> {
    return (await this.ctx.storage.get(`settled:${id}`)) ?? null;
  }
  /** An intent committed and pending in this scope. */
  async commit(id: string): Promise<void> {
    await this.ctx.storage.put(`intent:${id}`, true);
  }
  /** The drain ran: every intent of this scope is settled. */
  async drained(): Promise<void> {
    await this.ctx.storage.put('drained', true);
  }
  async reads(): Promise<number> {
    return (await this.ctx.storage.get<number>('reads')) ?? 0;
  }
  async #count(): Promise<void> {
    await this.ctx.storage.put('reads', ((await this.ctx.storage.get<number>('reads')) ?? 0) + 1);
  }
}

/** The same scope under the supervisor class. */
export class FakeSupervisedScopeDO extends FakeScopeDO {}

export class ScratchDO extends DurableObject {}

export default {
  fetch: () => new Response('broker-facets fixture'),
} satisfies ExportedHandler;
