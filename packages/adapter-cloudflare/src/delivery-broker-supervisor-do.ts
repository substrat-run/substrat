/**
 * Track B (broker RFC §6.2, #3466): the delivery broker's supervisor — the class a script would
 * execute for its brokers when a broker runs as a facet. Platform code only. Switched: nothing on
 * `main` exports it from a deployed script, and the uploader supplies the broker as an object, so
 * every broker still runs as it did (`docs/architecture/scope-facets.md` §8).
 *
 * One object per broker, `brokerName(tenant, app, environment)`, as today, in two layers:
 *
 * - **This supervisor** receives every call, holds the alarm, holds the platform's bindings (the
 *   `SCOPE` namespace, the control plane's origin, the platform secret), and keeps one table of its
 *   own, `_substrat_supervisor`, in the object's storage: the rollback fence's marker, the wake the
 *   facet asked for, and the scopes whose handoffs it carried. Its SQL names that table literally.
 * - **The facet** holds the broker: the kernel's `BrokerStore` over a SQLite database of its own,
 *   its retries, pauses, lanes and dead letter. Its code arrives inert (`code`, the
 *   `defineDeliveryBrokerFacet` class bundled as text), and is loaded through the Worker Loader with
 *   `globalOutbound: null` and an empty env.
 *
 * **The pins** come from the object's own name, which the platform chose when it addressed the
 * broker (`idFromName(brokerName(…))`), never from the facet. An object with no name, or named for
 * another app than this script's, refuses every call. The isolate id is the whole name under the
 * release, so two tenants, two apps or two environments never share an isolate, and the name can be
 * compiled into the facet's entry as a constant: the loader caches an isolate's code under its id.
 *
 * **The alarm** is armed before every call into the facet but a read (`BROKER_READ_METHODS`) and `sync()`ed, as the scope supervisor's
 * is (`spikes/scope-facet-wakeups`): a message the facet accepts lives in the facet's database and
 * the alarm in this object's, so no single commit holds both, and the pre-arm is what keeps an
 * accepted message from ever being left without a wake. After the call, the facet's answer carries
 * the broker's next wake, read from its store, and the alarm moves to it once no call is in flight.
 * A call that fails leaves a wake `prearmMs` out; the alarm arms again before it forwards, so a pass
 * that dies halfway runs again from this alarm.
 *
 * **What reaches out** goes through a handle made per call (`BrokerPlatformHandle`): a scope read, a
 * drain, a lake ship or a queued peer call's delivery (D-90). Each is pinned to this broker's tenant, and a scope is reachable
 * only once a handoff from it has passed through this supervisor (`#admit`), so a facet can never
 * read a scope of another tenant that shares the app's `SCOPE` namespace.
 *
 * **What is observed** goes through the same handle (#3474, #3472): with the telemetry dataset, the
 * counts' lake stream or the delivery events' stream bound on this script, the facet is told which
 * (`BROKER_CARRIED_KEY`, a constant beside its name) and hands what it would have written to the
 * handle, which writes it here. Every point, row and event must be this broker's: a count row is
 * rebuilt from the pins and must match, and anything naming another tenant, app or environment
 * refuses the whole batch. Unbound, nothing is carried and the facet's broker runs as one whose
 * script binds none.
 */
import { DurableObject, RpcTarget } from 'cloudflare:workers';
import {
  PEER_INVOKE_KIND,
  PLATFORM_BROKER_FACET_KEY,
  PLATFORM_BROKER_TWO_FORMS_KEY,
  PLATFORM_DELIVERY_BROKER_KEY,
  PRODUCTION_ENVIRONMENT,
  RELAY_IMPORTS_BINDING,
  type RelayEnvelope,
  type RelayHandoff,
} from '@substrat-run/contracts';
import {
  brokerDataPoint,
  brokerIdsOf,
  brokerLakeRows,
  DeliveryFailure,
  type BrokerDeliveryEventRecord,
  type BrokerLakeRow,
  type BrokerMessage,
  type BrokerPoint,
  type BrokerStateReport,
  type BrokerRelayOptions,
  type DriveAnswer,
  type EventLakeState,
  type HandoffMarks,
  type HandOffOptions,
  type IntentState,
  type LakeShipAnswer,
} from '@substrat-run/kernel';
import {
  BROKER_ATTEMPT_KEY,
  BROKER_CARRIED_KEY,
  BROKER_FACET,
  BROKER_FACET_CLASS,
  BROKER_READ_METHODS,
  BROKER_SCOPE_READS,
  BrokerFacetFenced,
  brokerRpcMethods,
  holdsBrokerData,
  type BrokerAsk,
  type BrokerCarried,
  type BrokerIntentRef,
  type BrokerPlatformHandle,
  type BrokerScopeRead,
  type BrokerSupervisedReply,
} from './broker-facet-seam.js';
import { brokerDeliveryLakeStream, brokerLakeStream, pipelineBrokerDeliveryEventSink, pipelineBrokerLakeSink } from './broker-lake.js';
import { brokerTelemetryDataset } from './broker-telemetry.js';
import {
  askControlPlaneToDrain,
  askControlPlaneToShip,
  platformBrokerRelay,
  platformPeerReceiver,
  type PlatformBrokerEnv,
  type PlatformBrokerRelayHost,
  type ScopeDeliveryRpc,
} from './delivery-broker-platform.js';
import { MovableBroker, type BrokerMoveTiming } from './broker-mover.js';
import { BrokerMoveRefused, type BrokerSource, type BrokerTarget } from './broker-move.js';
import { servingScopeStub } from './scope-facet-move.js';
import { servedBySupervisor } from './scope-facets.js';
import { armAlarmNoLaterThan, runAlarm, setAlarmAfterRunning } from '@substrat-run/kernel/alarm';

/** What the inert broker bundle is: modules as text, and the export `defineDeliveryBrokerFacet` produced. */
export interface BrokerFacetCode {
  /** The module the bundle's facet class is exported from. */
  readonly mainModule: string;
  /** Every module of the bundle, as source text. */
  readonly modules: Readonly<Record<string, string>>;
  /** The export naming the `defineDeliveryBrokerFacet` class. Default `BrokerFacet`. */
  readonly className?: string;
  readonly compatibilityDate: string;
  readonly compatibilityFlags?: readonly string[];
}

/** The bindings a broker supervisor reads. The facet gets none of them. */
export interface DeliveryBrokerSupervisorEnv extends PlatformBrokerEnv {
  /** The Worker Loader the facet's code is loaded through: the one a supervised scope uses. */
  SCOPE_LOADER: WorkerLoader;
  /** The release this script serves: the first part of the isolate id. */
  SUBSTRAT_VERSION_ID?: string;
  /** The app's slug. A broker named for another app is refused. */
  SUBSTRAT_VERTICAL?: string;
  /**
   * #3466: the packaged broker facet, as text (`bundleBrokerFacet` in `@substrat-run/cli`), which
   * `brokerFacetCodeFrom` reads. A local run binds it; an upload carries it as a Text module instead.
   */
  SUBSTRAT_BROKER_FACET?: string;
}

export interface DeliveryBrokerSupervisorOptions {
  /** The facet's code, or how to read it from the env. */
  readonly code: BrokerFacetCode | ((env: DeliveryBrokerSupervisorEnv) => BrokerFacetCode);
  /** The app's slug when the env names none. */
  readonly app: string;
  /**
   * How far ahead the alarm is armed before each call into the facet: the longest an accepted
   * message can wait for its wake when the object resets between the facet's commit and the
   * supervisor reading its wake back. Default `DEFAULT_BROKER_PREARM_MS`.
   */
  readonly prearmMs?: number;
  /** Limits the Worker Loader applies to the facet's isolate. */
  readonly limits?: { readonly cpuMs?: number; readonly subRequests?: number };
  /** Methods beyond the broker's RPC surface to forward: a fixture's probe. Never read from the bundle. */
  readonly forward?: readonly string[];
  /**
   * #3469: the app's modules and permissions, which the relay's scope ends run over in this supervisor,
   * as `defineScopeDO` hands them to the object form's broker. With them, and with the relay's transport
   * bound on the script (`SUPERVISOR_RELAY_BINDING`), the facet's broker relays through the handle;
   * without either it relays nothing and answers a relayed message `no-broker`, as before.
   */
  readonly relayHost?: PlatformBrokerRelayHost;
}

/** See `DeliveryBrokerSupervisorOptions.prearmMs`. */
export const DEFAULT_BROKER_PREARM_MS = 30_000;

/** The module a packaged broker facet is loaded as: never the supervisor's own (`FACET_ENTRY_MODULE`). */
export const BROKER_FACET_MODULE = 'broker-facet.js';
/** The class a packaged broker facet exports: `definePlatformDeliveryBrokerFacet()`'s, as `bundleBrokerFacet` names it. */
export const BROKER_FACET_EXPORT = 'BrokerFacet';
/**
 * The `Symbol.for` key a script publishes the packaged broker facet's text under when it carries it
 * as a Text module rather than the `SUBSTRAT_BROKER_FACET` var, as the platform entry does for a
 * scope facet (`PLATFORM_SCOPE_FACET_KEY`): contracts' `PLATFORM_BROKER_FACET_KEY`.
 */
export const BROKER_FACET_KEY = PLATFORM_BROKER_FACET_KEY;

/**
 * #3466: the packaged broker facet's code, for `defineDeliveryBrokerSupervisorDO`'s `code`: the text
 * `bundleBrokerFacet` wrote, from two places in this order, as `scopeFacetCodeFrom` reads a scope's:
 *
 * - the `SUBSTRAT_BROKER_FACET` var, which a local run binds (`substrat serve`);
 * - the text a script published under `Symbol.for(BROKER_FACET_KEY)`, imported from a Text module.
 *   A deployed var holds 5 KB, and the facet carries the kernel.
 *
 * Bundled from the vertical's own
 * pinned adapter and kernel, so the broker runs the kernel its scopes run, as the platform's supplied
 * broker does by forwarding to the class the vertical's kernel registered.
 *
 * An upload carries it as a Text module only behind the control plane's `BROKER_FACETS` switch. A
 * supervisor with no packaged facet fails the call that needed it, loudly, rather than serving a broker
 * of another kernel.
 */
export function brokerFacetCodeFrom(env: DeliveryBrokerSupervisorEnv): BrokerFacetCode {
  const fromEnv = env.SUBSTRAT_BROKER_FACET;
  const published = (globalThis as Record<symbol, unknown>)[Symbol.for(BROKER_FACET_KEY)];
  const text = typeof fromEnv === 'string' && fromEnv.length > 0 ? fromEnv : published;
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error(
      'broker bundle: neither SUBSTRAT_BROKER_FACET nor a published Text module holds a packaged broker facet (docs/architecture/scope-facets.md §8)',
    );
  }
  return {
    mainModule: BROKER_FACET_MODULE,
    modules: { [BROKER_FACET_MODULE]: text },
    className: BROKER_FACET_EXPORT,
    // The scope facet's date and flags (`SCOPE_FACET_COMPATIBILITY_DATE`): one bundle of the same packages.
    compatibilityDate: '2026-07-01',
    compatibilityFlags: ['nodejs_compat'],
  };
}

/** The generated module the supervisor puts in front of the bundle, so the env stays empty. */
const FACET_ENTRY_MODULE = 'substrat-broker-facet.js';

/** The marker table's keys; a vouched scope is `scope:<id>`. */
const KEY_SERVED_SINCE = 'served_since';
const KEY_WANT_AT = 'want_at';
const SCOPE_KEY = 'scope:';

/**
 * The module the facet is loaded through: the bundle's class, constructed with the broker's name as a
 * constant compiled into code, so the Worker Loader's env stays `{}` and no binding or secret reaches
 * the facet. The name is safe as a constant because the isolate id carries all of it. Exported for
 * the test that reads it. With an attempt among the constants (step B) it is constructed as an end of a
 * move instead, by the class's own `importing()`.
 */
export function brokerFacetEntrySource(mainModule: string, className: string, constants: Record<string, string>): string {
  return [
    `import * as bundle from ${JSON.stringify(`./${mainModule}`)};`,
    `const constants = Object.freeze(${JSON.stringify(constants)});`,
    `const Facet = bundle[${JSON.stringify(className)}];`,
    `if (typeof Facet !== 'function') throw new Error(${JSON.stringify(`broker bundle: no export '${className}'`)});`,
    `export class ${BROKER_FACET_CLASS} extends ${BROKER_ATTEMPT_KEY in constants ? 'Facet.importing()' : 'Facet'} {`,
    `  constructor(ctx, env) { super(ctx, { ...constants }); }`,
    `}`,
  ].join('\n');
}

/** The stub the supervisor holds for its facet. */
interface FacetStub {
  supervisedCall(method: string, args: unknown[], handle?: BrokerPlatformHandle): Promise<BrokerSupervisedReply>;
}

/** Who this supervisor serves, from its object's name. */
interface BrokerPins {
  readonly name: string;
  readonly tenantId: string;
  readonly app: string;
  readonly environment?: string;
}

/** Whom an object named `named` serves in the script of `app`, or why it serves nobody. */
function brokerPinsOf(named: string | undefined, app: string): BrokerPins | { readonly refused: string } {
  const ids = brokerIdsOf(named);
  if (named === undefined || ids.tenantId === '' || ids.app === '') {
    return { refused: 'broker supervisor: this object has no broker name (tenant/app[@environment]) to pin its facet to' };
  }
  if (ids.app !== app) return { refused: `broker supervisor: this object is named for app '${ids.app}', and this script serves '${app}'` };
  return { name: named, tenantId: ids.tenantId, app: ids.app, ...(ids.environment ? { environment: ids.environment } : {}) };
}

/** The constants a facet's entry compiles in besides its name, each also in the isolate id. */
function brokerConstantsOf(env: DeliveryBrokerSupervisorEnv, relays: boolean): { carried: BrokerCarried[]; imports: string | null } {
  const carried = brokerCarriedBy(env, relays);
  const declared = (env as unknown as Record<string, unknown>)[RELAY_IMPORTS_BINDING];
  return { carried, imports: carried.includes('relay') && typeof declared === 'string' ? declared : null };
}

/** A delivery failure as plain values, since its detail does not survive the RPC hop (`BrokerAsk`). */
function askFailed(err: unknown, message = err instanceof Error ? err.message : String(err)): BrokerAsk<never> {
  if (!(err instanceof DeliveryFailure)) return { ok: false, message };
  return {
    ok: false,
    message,
    ...(err.status !== undefined ? { status: err.status } : {}),
    ...(err.retryAfterMs !== undefined ? { retryAfterMs: err.retryAfterMs } : {}),
    ...(err.permanent !== undefined ? { permanent: err.permanent } : {}),
    ...(err.waitMs !== undefined ? { waitMs: err.waitMs } : {}),
  };
}

/** All a facet is told of a peer call that was not delivered. */
const PEER_CALL_NOT_DELIVERED = "the queued peer call was not delivered; its intent in the scope says where it stands";

/**
 * What this script binds for a broker to be observed by, and whether it relays, and so what its facet is
 * told is carried. `relays` is the supervisor's own answer: the transport bound and the app's modules given.
 */
export function brokerCarriedBy(env: unknown, relays = false): BrokerCarried[] {
  return [
    ...(brokerTelemetryDataset(env) ? (['telemetry'] as const) : []),
    ...(brokerLakeStream(env) ? (['counts'] as const) : []),
    ...(brokerDeliveryLakeStream(env) ? (['delivery-events'] as const) : []),
    ...(relays ? (['relay'] as const) : []),
  ];
}

/** The relay's router and scope ends as this supervisor runs them (`platformBrokerRelay`), or none. */
type SupervisorRelay = Pick<BrokerRelayOptions, 'router' | 'exports' | 'local' | 'resume'>;

/**
 * A short, stable digest of a constant compiled into the facet's entry, for the isolate id: the loader
 * caches an isolate's code under its id, so every constant must be in it. FNV-1a, 32 bits; it names a
 * value within one release, never anything secret.
 */
function digestOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** What a broker's facet is opened with, besides the object it lives in. */
export interface BrokerFacetOpening {
  readonly env: DeliveryBrokerSupervisorEnv;
  readonly options: Pick<DeliveryBrokerSupervisorOptions, 'code' | 'limits'>;
  /** The broker's whole name, `brokerName(tenant, app, environment)`. */
  readonly name: string;
  readonly carried: readonly BrokerCarried[];
  /** K-74: the imports the version declares, when the relay is carried. */
  readonly imports: string | null;
  /** Step B: the attempt the facet is opened for as an end of a move (`brokerMoveFacet`). Absent: it serves. */
  readonly attempt?: string;
}

/**
 * The broker's facet of one object. A facet already running under the name is what the runtime answers
 * with, whatever is asked here: to open it in the other mode, end it first (`ctx.facets.abort`, or
 * `delete`, which takes its rows).
 */
export function openBrokerFacet(ctx: DurableObjectState, o: BrokerFacetOpening): unknown {
  const release = o.env.SUBSTRAT_VERSION_ID ?? 'unversioned';
  // Every constant the entry compiles in is in the id, since the loader caches an isolate's code
  // under it: the name, what is carried when anything is, the relay's imports when it relays, and the attempt.
  const id =
    `${release}:broker:${o.name}${o.carried.length ? `:${o.carried.join(',')}` : ''}` +
    (o.imports !== null ? `:imports-${digestOf(o.imports)}` : '') +
    (o.attempt !== undefined ? `:attempt-${o.attempt}` : '');
  return ctx.facets.get(BROKER_FACET, () => {
    const worker = o.env.SCOPE_LOADER.get(id, () => brokerFacetCode(o));
    return { class: worker.getDurableObjectClass(BROKER_FACET_CLASS) };
  });
}

function brokerFacetCode(o: BrokerFacetOpening): WorkerLoaderWorkerCode {
  const code = typeof o.options.code === 'function' ? o.options.code(o.env) : o.options.code;
  if (FACET_ENTRY_MODULE in code.modules) throw new Error(`broker bundle: '${FACET_ENTRY_MODULE}' is the supervisor's`);
  return {
    compatibilityDate: code.compatibilityDate,
    ...(code.compatibilityFlags ? { compatibilityFlags: [...code.compatibilityFlags] } : {}),
    mainModule: FACET_ENTRY_MODULE,
    modules: {
      ...code.modules,
      [FACET_ENTRY_MODULE]: brokerFacetEntrySource(code.mainModule, code.className ?? BROKER_FACET_CLASS, {
        SUBSTRAT_BROKER_NAME: o.name,
        ...(o.carried.length ? { [BROKER_CARRIED_KEY]: o.carried.join(',') } : {}),
        // K-74: the imports the version declares, read by the relay as a script reads the uploader's var.
        ...(o.imports !== null ? { [RELAY_IMPORTS_BINDING]: o.imports } : {}),
        ...(o.attempt !== undefined ? { [BROKER_ATTEMPT_KEY]: o.attempt } : {}),
      }),
    },
    env: {},
    globalOutbound: null,
    ...(o.options.limits ? { limits: { ...o.options.limits } } : {}),
  };
}

/** An environment as every record spells production's: none. */
const namedEnvironment = (environment: unknown): unknown =>
  environment === undefined || environment === null || environment === PRODUCTION_ENVIRONMENT ? null : environment;

/**
 * What a broker facet may ask its supervisor for during one call (`BrokerPlatformHandle`). Built per
 * call and passed with it. Every request is pinned to this broker's tenant and to a scope whose
 * handoff passed through this supervisor; the secret and the bindings are read here and never handed on.
 */
class BrokerPlatform extends RpcTarget implements BrokerPlatformHandle {
  readonly #pins: BrokerPins;
  readonly #env: DeliveryBrokerSupervisorEnv;
  readonly #vouched: (scopeId: string) => boolean;
  readonly #relay: SupervisorRelay | null;

  constructor(pins: BrokerPins, env: DeliveryBrokerSupervisorEnv, vouched: (scopeId: string) => boolean, relay: SupervisorRelay | null) {
    super();
    this.#pins = pins;
    this.#env = env;
    this.#vouched = vouched;
    this.#relay = relay;
  }

  #scope(what: string, scopeId: unknown): ScopeDeliveryRpc {
    if (typeof scopeId !== 'string' || !this.#vouched(scopeId)) {
      throw new Error(`broker supervisor: ${what} refused: no handoff from that scope has reached this broker`);
    }
    const ns = this.#env.SCOPE;
    if (!ns) throw new Error(`broker supervisor: ${what} refused: no scope namespace is bound`);
    return servingScopeStub<ScopeDeliveryRpc>(ns, scopeId, this.#env.SCOPE_SUPERVISED);
  }

  #message(what: string, m: { tenantId?: unknown; scopeId?: unknown } | undefined): { tenantId: string; scopeId: string } {
    if (m?.tenantId !== this.#pins.tenantId) throw new Error(`broker supervisor: ${what} refused: it names another tenant than this broker's`);
    this.#scope(what, m.scopeId);
    return { tenantId: this.#pins.tenantId, scopeId: m.scopeId as string };
  }

  async scopeState(scopeId: string, read: BrokerScopeRead, id: string): Promise<IntentState | EventLakeState> {
    if (!(BROKER_SCOPE_READS as readonly string[]).includes(read)) {
      throw new Error(`broker supervisor: a scope read refused: '${String(read)}' is not a broker's`);
    }
    return this.#scope('a scope read', scopeId)[read](id);
  }

  async drain(message: BrokerIntentRef & { type?: string }): Promise<BrokerAsk<DriveAnswer>> {
    const m = this.#message('a drain ask', message);
    // The scope is the one pinned above; the intent is named inside it.
    const named = typeof message.id === 'string' && typeof message.type === 'string' ? { id: message.id, type: message.type } : {};
    try {
      return { ok: true, value: await askControlPlaneToDrain(this.#env, { ...m, ...named }) };
    } catch (err) {
      return askFailed(err);
    }
  }

  async peerCall(message: BrokerIntentRef & { id: string }): Promise<BrokerAsk<'delivered' | 'not-owned'>> {
    const m = this.#message('a peer call', message);
    let value: 'delivered' | 'not-owned' = 'delivered';
    const fallback = { deliver: async () => void (value = 'not-owned') };
    // Whatever kind the facet says it is, it is read as a peer call: the control plane judges the row itself.
    const call: BrokerMessage = { ...m, id: String(message.id), kind: 'intent', type: PEER_INVOKE_KIND, body: '{}', committedAt: '' };
    try {
      await platformPeerReceiver(this.#env, { fallback }).deliver(call);
      return { ok: true, value };
    } catch (err) {
      // When to ask again crosses, and never the reason: it can carry what the called app answered.
      return askFailed(err, PEER_CALL_NOT_DELIVERED);
    }
  }

  async ship(message: { tenantId: string; scopeId: string }): Promise<BrokerAsk<LakeShipAnswer>> {
    const m = this.#message('a lake ship', message);
    try {
      return { ok: true, value: await askControlPlaneToShip(this.#env, m) };
    } catch (err) {
      return askFailed(err);
    }
  }

  /** Refuse `what` unless it names this broker's tenant, app and environment. */
  #own(what: string, r: { tenantId?: unknown; app?: unknown; environment?: unknown } | undefined): void {
    if (!r || r.tenantId !== this.#pins.tenantId) throw new Error(`broker supervisor: ${what} refused: it names another tenant than this broker's`);
    if (r.app !== this.#pins.app) throw new Error(`broker supervisor: ${what} refused: it names another app than this broker's`);
    if (namedEnvironment(r.environment) !== namedEnvironment(this.#pins.environment)) {
      throw new Error(`broker supervisor: ${what} refused: it names another environment than this broker's`);
    }
  }

  async telemetry(records: (BrokerPoint | BrokerStateReport)[]): Promise<void> {
    const dataset = brokerTelemetryDataset(this.#env);
    if (!dataset) throw new Error('broker supervisor: telemetry refused: this script binds no telemetry dataset');
    const all = Array.isArray(records) ? records : [];
    // Every record first: a batch naming anything else writes nothing.
    for (const r of all) this.#own('telemetry', r);
    for (const r of all) dataset.writeDataPoint(brokerDataPoint(r));
  }

  async shipCounts(rows: BrokerLakeRow[]): Promise<void> {
    const stream = brokerLakeStream(this.#env);
    if (!stream) throw new Error('broker supervisor: a count ship refused: this script binds no counts stream');
    const all = Array.isArray(rows) ? rows : [];
    for (const r of all) {
      // The row as this broker's pins build it from its own count, or the batch is refused: its key
      // and its row both name the tenant, app and environment, and the lake keeps the latest per key.
      const c = JSON.parse(typeof r?.row === 'string' ? r.row : 'null') as Record<string, unknown> | null;
      if (c?.tenant_id !== this.#pins.tenantId) throw new Error('broker supervisor: a count ship refused: it names another tenant than this broker\'s');
      const [rebuilt] = brokerLakeRows(
        [{ day: c.day, tenantId: c.tenant_id, scopeId: c.scope_id, channel: c.channel, receiver: c.receiver, outcome: c.outcome, n: c.n, shipped: 0 } as Parameters<typeof brokerLakeRows>[0][number]],
        this.#pins.app,
        r.capturedAt,
        this.#pins.environment,
      );
      if (JSON.stringify(rebuilt) !== JSON.stringify(r)) {
        throw new Error('broker supervisor: a count ship refused: a row is not the one this broker builds for its count');
      }
    }
    await pipelineBrokerLakeSink(stream).ship(all);
  }

  async shipDeliveryEvents(records: BrokerDeliveryEventRecord[]): Promise<void> {
    const stream = brokerDeliveryLakeStream(this.#env);
    if (!stream) throw new Error('broker supervisor: a delivery event ship refused: this script binds no delivery events stream');
    const all = Array.isArray(records) ? records : [];
    for (const r of all) this.#own('a delivery event ship', { tenantId: r?.tenant_id, app: r?.app, environment: r?.environment });
    await pipelineBrokerDeliveryEventSink(stream).ship(all);
  }

  // -- #3469: the relay -------------------------------------------------------------------
  //
  // Each is pinned to this broker's tenant here; the scope is held to that tenant where it is reached:
  // by the router against its directory (`handleSupervisorRelay`), and by the app's host at its door
  // (K-3's pair check). A refusal throws, as an unpinned scope read does; a failure past the pins comes
  // back as values, so the relay's policy reads its status and retry-after as the object form's does.

  #relayOrRefuse(what: string, tenantId: unknown): SupervisorRelay {
    if (!this.#relay) throw new Error(`broker supervisor: ${what} refused: this script carries no relay`);
    if (tenantId !== this.#pins.tenantId) throw new Error(`broker supervisor: ${what} refused: it names another tenant than this broker's`);
    return this.#relay;
  }

  async #asked<T>(run: () => Promise<T>): Promise<BrokerAsk<T>> {
    try {
      return { ok: true, value: await run() };
    } catch (err) {
      return askFailed(err);
    }
  }

  async relaySubscribers(input: Parameters<SupervisorRelay['router']['subscribers']>[0]) {
    const relay = this.#relayOrRefuse('a relay subscribers ask', input?.tenantId);
    return this.#asked(() => relay.router.subscribers(input));
  }

  async relayForward(tenantId: string, handoff: RelayHandoff) {
    const relay = this.#relayOrRefuse('a relay hop', tenantId);
    return this.#asked(() => relay.router.forward(tenantId, handoff));
  }

  async relayExportOne(input: Parameters<SupervisorRelay['exports']['exportOne']>[0]) {
    const relay = this.#relayOrRefuse('a relay export read', input?.tenantId);
    return this.#asked(() => relay.exports.exportOne(input));
  }

  async relayDeliver(envelope: RelayEnvelope) {
    const relay = this.#relayOrRefuse('a relay delivery', envelope?.tenantId);
    return this.#asked(async () => {
      await relay.local.deliver(envelope);
      return null;
    });
  }

  async relayResume(input: Parameters<SupervisorRelay['resume']['resume']>[0]) {
    const relay = this.#relayOrRefuse('a relay resume', input?.tenantId);
    return this.#asked(async () => {
      await relay.resume.resume(input);
      return null;
    });
  }
}

const FORWARD: unique symbol = Symbol('broker supervisor forward');

/**
 * Step B: what a move asks of the supervisor class without an instance, since the object form may be the one
 * serving. Statics of every class `defineDeliveryBrokerSupervisorDO` returns, and not in its declared type:
 * an app's entry exports that class, and the entry's own types would have to name this.
 */
export interface BrokerSupervisorMoves {
  /** Whom a supervisor would serve on this object, or why it would refuse it. */
  movePin(ctx: DurableObjectState, env: DeliveryBrokerSupervisorEnv): BrokerPins | { readonly refused: string };
  /** The facet, carried what a serving one is, as an end of a move for one attempt. */
  moveEnd(ctx: DurableObjectState, env: DeliveryBrokerSupervisorEnv, attempt: string): BrokerSource & BrokerTarget;
}

export function defineDeliveryBrokerSupervisorDO(
  options: DeliveryBrokerSupervisorOptions,
): new (ctx: DurableObjectState, env: DeliveryBrokerSupervisorEnv) => DurableObject<DeliveryBrokerSupervisorEnv> {
  const prearmMs = options.prearmMs ?? DEFAULT_BROKER_PREARM_MS;
  if (!(prearmMs > 0)) throw new Error('broker supervisor: prearmMs must be positive');
  // The platform's own surface, whatever a bundle adds: no app code is read to decide it.
  const forwarded = new Set([...brokerRpcMethods(), ...(options.forward ?? [])]);

  class DeliveryBrokerSupervisor extends DurableObject<DeliveryBrokerSupervisorEnv> {
    static movePin(ctx: DurableObjectState, env: DeliveryBrokerSupervisorEnv): BrokerPins | { readonly refused: string } {
      return brokerPinsOf(ctx.id.name, env.SUBSTRAT_VERTICAL ?? options.app);
    }

    static moveEnd(ctx: DurableObjectState, env: DeliveryBrokerSupervisorEnv, attempt: string): BrokerSource & BrokerTarget {
      const pins = DeliveryBrokerSupervisor.movePin(ctx, env);
      if ('refused' in pins) throw new BrokerMoveRefused([pins.refused]);
      const constants = brokerConstantsOf(env, platformBrokerRelay(env, options.relayHost) !== null);
      return openBrokerFacet(ctx, { env, options, name: pins.name, ...constants, attempt }) as BrokerSource & BrokerTarget;
    }

    /** Calls into the facet that have armed and not yet settled: the pre-arm is theirs while > 0. */
    #inflight = 0;
    /** #3469: the relay this script carries, built once per object (`undefined` until asked). */
    #relayEnds: SupervisorRelay | null | undefined;
    /** Why this object refuses every call (a fence, or a name it cannot serve), or null. */
    readonly #fenced: string | null;
    readonly #pins: BrokerPins | null;

    constructor(ctx: DurableObjectState, env: DeliveryBrokerSupervisorEnv) {
      super(ctx, env);
      const storage = ctx.storage;
      const named = ctx.id.name;
      // Before anything is written: a name this supervisor cannot pin, or an existing broker's rows.
      const pins = brokerPinsOf(named, env.SUBSTRAT_VERTICAL ?? options.app);
      if ('refused' in pins) {
        this.#pins = null;
        this.#fenced = pins.refused;
        return;
      }
      this.#pins = pins;
      if (!servedBySupervisor(storage) && holdsBrokerData(storage)) {
        this.#fenced =
          'BrokerFacetFenced: this broker holds messages in its own object storage (it ran before brokers ' +
          'became facets). The broker supervisor serves new brokers only, and moving a broker into a facet ' +
          'is not built: serve this script with the broker class as an object';
        return;
      }
      this.#fenced = null;
      // The rollback fence's marker, before any call can reach the facet (`assertBrokerNotSupervised`).
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS _substrat_supervisor (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
      storage.sql.exec(
        `INSERT OR IGNORE INTO _substrat_supervisor (key, value) VALUES (?, ?)`,
        KEY_SERVED_SINCE,
        new Date().toISOString(),
      );
    }

    // -- the supervisor's own table ---------------------------------------------------------

    #read(key: string): string | null {
      const row = this.ctx.storage.sql
        .exec(`SELECT value FROM _substrat_supervisor WHERE key = ?`, key)
        .toArray()[0] as { value: string } | undefined;
      return row?.value ?? null;
    }

    #write(key: string, value: string | null): void {
      if (value === null) this.ctx.storage.sql.exec(`DELETE FROM _substrat_supervisor WHERE key = ?`, key);
      else this.ctx.storage.sql.exec(`INSERT OR REPLACE INTO _substrat_supervisor (key, value) VALUES (?, ?)`, key, value);
    }

    #wantAt(): number | null {
      const v = this.#read(KEY_WANT_AT);
      return v === null ? null : Number(v);
    }

    #want(at: number): void {
      const current = this.#wantAt();
      if (current === null || at < current) this.#write(KEY_WANT_AT, String(at));
    }

    /** Has a handoff from this scope passed through here? What the handle reaches a scope by. */
    #vouched(scopeId: string): boolean {
      return this.#read(SCOPE_KEY + scopeId) !== null;
    }

    // -- the pins ---------------------------------------------------------------------------

    #refuseIfFenced(): BrokerPins {
      if (this.#fenced !== null || this.#pins === null) throw new BrokerFacetFenced(this.#fenced ?? 'broker supervisor: unpinned');
      return this.#pins;
    }

    /**
     * What a call names, checked before it reaches the facet: every tenant a scope's call or a
     * relayed envelope names is this broker's, and each scope a handoff names is recorded as one this broker may reach.
     */
    #admit(pins: BrokerPins, method: string, args: unknown[]): void {
      const refuse = (what: string) => {
        throw new Error(`broker supervisor: '${method}' refused: it names ${what} than this broker's`);
      };
      if (method === 'handOff') {
        const messages = Array.isArray(args[0]) ? (args[0] as Partial<BrokerMessage>[]) : [];
        // A scope on a bundle from before K-74 may still name a comparison window's start, which a
        // broker of that bundle records: it is held to the same pins as the messages.
        const start = (args[1] as { start?: Partial<BrokerMessage> } | undefined)?.start;
        const scopes = new Set<string>();
        for (const m of [...messages, ...(start ? [start] : [])]) {
          if (m?.tenantId !== pins.tenantId) refuse('another tenant');
          if (typeof m.scopeId !== 'string' || m.scopeId === '') refuse('no scope');
          scopes.add(m.scopeId as string);
        }
        for (const scopeId of scopes) {
          this.ctx.storage.sql.exec(`INSERT OR IGNORE INTO _substrat_supervisor (key, value) VALUES (?, ?)`, SCOPE_KEY + scopeId, pins.tenantId);
        }
      } else if (method === 'marks') {
        if (args[0] !== pins.tenantId) refuse('another tenant');
      } else if (method === 'eraseSubject' || method === 'acceptRelayed') {
        // A subject's erasure, or a relayed envelope (#3469): its `tenantId` is the tenant it is for.
        if ((args[0] as { tenantId?: unknown } | undefined)?.tenantId !== pins.tenantId) refuse('another tenant');
      }
    }

    // -- the facet --------------------------------------------------------------------------

    /** #3469: the relay's ends over this script's binding and the app's own host, or none. */
    #relay(): SupervisorRelay | null {
      if (this.#relayEnds === undefined) this.#relayEnds = platformBrokerRelay(this.env, options.relayHost);
      return this.#relayEnds;
    }

    /** The constants the facet's entry compiles in besides its name, each also in the isolate id. */
    #constants(): { carried: BrokerCarried[]; imports: string | null } {
      return brokerConstantsOf(this.env, this.#relay() !== null);
    }

    #facet(pins: BrokerPins): FacetStub {
      return openBrokerFacet(this.ctx, { env: this.env, options, name: pins.name, ...this.#constants() }) as FacetStub;
    }

    #handle(pins: BrokerPins): BrokerPlatform {
      return new BrokerPlatform(pins, this.env, (scopeId) => this.#vouched(scopeId), this.#relay());
    }

    // -- the alarm --------------------------------------------------------------------------

    /** Arm no later than `prearmMs` from now, and wait until that is durable. */
    async #preArm(): Promise<void> {
      await armAlarmNoLaterThan(this.ctx.storage, Date.now() + prearmMs);
      await this.ctx.storage.sync();
    }

    /** What a settled call tells the supervisor: the broker's next wake, or that the call failed. */
    #note(reply: BrokerSupervisedReply | undefined): void {
      if (reply === undefined) this.#want(Date.now() + prearmMs);
      else if (reply.wakeAt !== null) this.#want(reply.wakeAt);
    }

    /** Move the alarm to the wake wanted; while a call is in flight, only ever earlier. */
    async #settleAlarm(): Promise<void> {
      const target = this.#wantAt();
      const current = await this.ctx.storage.getAlarm();
      if (this.#inflight > 0) {
        if (target !== null && (current === null || target < current)) await setAlarmAfterRunning(this.ctx.storage, target);
        return;
      }
      if (target === null) {
        if (current !== null) await this.ctx.storage.deleteAlarm();
      } else if (current !== target) {
        await setAlarmAfterRunning(this.ctx.storage, target);
      }
    }

    /** One call into the facet, under the pre-arm. */
    async [FORWARD](method: string, args: unknown[]): Promise<unknown> {
      const pins = this.#refuseIfFenced();
      if (!forwarded.has(method)) throw new Error(`broker supervisor: '${method}' is not forwarded`);
      this.#admit(pins, method, args);
      // A read accepts and moves nothing, so it needs no wake of its own: no pre-arm, no settle.
      if (BROKER_READ_METHODS.has(method)) return (await this.#facet(pins).supervisedCall(method, args, this.#handle(pins))).value;
      this.#inflight += 1;
      let reply: BrokerSupervisedReply | undefined;
      try {
        await this.#preArm();
        reply = await this.#facet(pins).supervisedCall(method, args, this.#handle(pins));
        return reply.value;
      } finally {
        this.#inflight -= 1;
        try {
          this.#note(reply);
          await this.#settleAlarm();
        } catch (err) {
          // The pre-arm stands, so a failure here costs an early alarm, never a lost one.
          console.error('substrat: broker supervisor could not settle its alarm', err);
        }
      }
    }

    /** The handler's sets know the time it runs for (`runAlarm`): a next alarm is always later than it. */
    async alarm(info?: AlarmInvocationInfo): Promise<void> {
      await runAlarm(this.ctx.storage, info, () => this.#alarm());
    }

    async #alarm(): Promise<void> {
      if (this.#fenced !== null || this.#pins === null) return;
      const pins = this.#pins;
      this.#inflight += 1;
      let reply: BrokerSupervisedReply | undefined;
      try {
        // Arm again first, so this pass is covered whatever happens below.
        await this.#preArm();
        const want = this.#wantAt();
        if (want !== null && want <= Date.now()) this.#write(KEY_WANT_AT, null);
        // alarm-info-allow: the facet never sets an alarm; this object sets it, inside its own runAlarm(info).
        reply = await this.#facet(pins).supervisedCall('alarm', [], this.#handle(pins));
      } catch (err) {
        console.error('substrat: broker facet alarm failed; armed again', err);
      } finally {
        this.#inflight -= 1;
        try {
          this.#note(reply);
          await this.#settleAlarm();
        } catch (err) {
          console.error('substrat: broker supervisor could not settle its alarm', err);
        }
      }
    }
  }

  // The broker's RPC surface, each method a call into the facet under the pre-arm.
  for (const name of forwarded) {
    if (Object.prototype.hasOwnProperty.call(DeliveryBrokerSupervisor.prototype, name)) continue;
    Object.defineProperty(DeliveryBrokerSupervisor.prototype, name, {
      value: function (this: DeliveryBrokerSupervisor, ...args: unknown[]) {
        return this[FORWARD](name, args);
      },
      writable: true,
      configurable: true,
    });
  }
  return DeliveryBrokerSupervisor;
}

/** What `registerSupervisedDeliveryBroker` may be told beside the supervisor. */
export interface SupervisedDeliveryBrokerOptions {
  /**
   * An app that runs both scope classes (`substrat.entry.scopes: "new-supervised"`): a broker object that
   * already holds rows and no supervisor ever served keeps running as an object, through the broker
   * `defineScopeDO` registered before this call; every other broker runs through the supervisor. Chosen
   * per object, once, when it is constructed (`chooseBrokerForm`). Absent: every broker through the
   * supervisor, whose forward fence refuses one holding rows, as before.
   */
  readonly keepObjectBrokers?: boolean;
  /** How long a move may take and wait (`BROKER_MOVE_TIMING`). A test's. */
  readonly moveTiming?: Partial<BrokerMoveTiming>;
}

type BrokerClass = new (ctx: DurableObjectState, env: never) => object;

/**
 * Which form one broker object runs in, read from its own storage before anything is written: the object
 * form for one that holds a broker's rows (`holdsBrokerData`) and carries no supervisor marker, the
 * supervisor for every other. The supervisor writes its marker on its first construction and the object
 * form writes broker rows, so neither choice is ever reversed by the object itself; a move reverses it
 * (`broker-mover.ts`), and one that ended decides for an object with no marker and no row. One lookup on a
 * marked object (`servedBySupervisor`), and the fence's own read on an unmarked one.
 */
export function chooseBrokerForm(storage: Parameters<typeof holdsBrokerData>[0]): 'object' | 'supervisor' {
  if (servedBySupervisor(storage)) return 'supervisor';
  return holdsBrokerData(storage) ? 'object' : 'supervisor';
}

/**
 * #3466: hand the platform's supplied broker class (`SubstratDeliveryBrokerDO`, contracts'
 * `PLATFORM_BROKER_CLASS`) this supervisor to forward to, in place of the broker object
 * `defineScopeDO` registers. A generated entry that declares `substrat.entry.broker: "supervised"` calls
 * it, so an upload that supplies the platform's broker (and its relay, lake and telemetry bindings, which
 * follow that decision) runs every broker of the script through the supervisor. It wins over an object
 * registration made before it, and one made after it is ignored (`registerPlatformDeliveryBroker`).
 *
 * With `keepObjectBrokers` (an entry declaring `scopes: "new-supervised"`) the object registration made
 * before it is kept for the brokers that already hold rows (`chooseBrokerForm`). With none made before it,
 * there is no object form to keep, and every broker runs through the supervisor.
 */
export function registerSupervisedDeliveryBroker(
  supervisor: new (ctx: DurableObjectState, env: DeliveryBrokerSupervisorEnv) => DurableObject<DeliveryBrokerSupervisorEnv>,
  opts: SupervisedDeliveryBrokerOptions = {},
): void {
  const slot = globalThis as unknown as Record<symbol, (() => BrokerClass) | undefined>;
  const key = Symbol.for(PLATFORM_DELIVERY_BROKER_KEY);
  const objectForm = opts.keepObjectBrokers ? slot[key] : undefined;
  if (!objectForm) {
    slot[key] = () => supervisor as unknown as BrokerClass;
    return;
  }
  const moves = supervisor as unknown as BrokerSupervisorMoves;
  // The supplied class forwards to whatever `new` gives it. Both forms keep their own class, fences and
  // alarms, behind the one that can move a broker between them (`broker-mover.ts`).
  class TwoFormDeliveryBroker extends MovableBroker {
    constructor(ctx: DurableObjectState, env: DeliveryBrokerSupervisorEnv) {
      super(ctx, {
        choose: chooseBrokerForm,
        object: (c) => new (objectForm!())(c, env as never),
        supervisor: (c) => new supervisor(c, env),
        // Without the dataset its rows are metered in, which would wrap the storage and count them twice.
        view: (c) => new (objectForm!())(c, { ...env, SUBSTRAT_SCOPE_WORK: undefined } as never),
        pin: (c) => moves.movePin(c, env),
        end: (c, attempt) => moves.moveEnd(c, env, attempt),
      }, opts.moveTiming);
    }
  }
  slot[key] = () => TwoFormDeliveryBroker;
  // What the push route reads from the bundle's text: this adapter keeps the broker objects.
  (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(PLATFORM_BROKER_TWO_FORMS_KEY)] = true;
}
