/**
 * Track B (broker RFC §6.2, #3466): what the delivery broker's supervisor and the broker class in
 * facet mode share, and the two fences between a broker as it runs today and a broker as a facet.
 *
 * Imports nothing from `delivery-broker-do.ts`, so the broker class can call the rollback fence
 * without a cycle, and the supervisor can read the same names. The scope's half of the same seam is
 * `scope-facets.ts`; the marker table is the one the scope supervisor writes, since a broker object
 * and a scope object never share storage.
 *
 * **Nothing here moves data.** A facet's SQLite is separate from the storage a broker object holds
 * today, so an existing broker's rows stay where they are, and the fences make that safe both ways:
 *
 * - **Forward fence.** A broker supervisor woken on an object whose own storage holds a broker's rows
 *   (it ran as a broker before facets) refuses every call. Serving it from an empty facet would lose
 *   every message it holds, and its marks would send each scope's backlog again.
 * - **Rollback fence.** A broker supervisor writes `SUPERVISOR_MARKER_TABLE` into its object's own
 *   storage before its first call into the facet, and the broker class as an object refuses to
 *   construct on storage carrying it. Rolling back would otherwise start an empty broker beside the
 *   facet's rows, and the scopes would hand off their whole outbox to it again.
 */
import type { RelayAnswer, RelayEnvelope, RelayHandoff } from '@substrat-run/contracts';
import type {
  BrokerDeliveryEventRecord,
  BrokerLakeRow,
  BrokerPoint,
  BrokerStateReport,
  DriveAnswer,
  EventLakeState,
  ExportOutcome,
  HandoffMarks,
  IntentState,
  LakeShipAnswer,
  RelayExports,
  RelayResume,
  RelayRouter,
  RelaySubscription,
} from '@substrat-run/kernel';
import { servedBySupervisor } from './scope-facets.js';
import { SubstratDeliveryBrokerDO } from './supplied-delivery-broker.js';

/** What the forward fence answers with. A class, so a caller can tell it from the broker's own errors. */
export class BrokerFacetFenced extends Error {
  override readonly name = 'BrokerFacetFenced';
}

/** What the rollback fence throws from the broker class's constructor. */
export class BrokerSupervisedFenced extends Error {
  override readonly name = 'BrokerSupervisedFenced';
}

/** The narrow storage read both fences need: synchronous SQL over the object's own database. */
interface FenceStorage {
  readonly sql: { exec(query: string, ...params: unknown[]): { toArray(): unknown[] } };
}

/**
 * Does this object's own storage hold a broker's rows (the forward fence's question)? Any row in a
 * `broker_*` table but `broker_schema`, which a broker writes when it wakes whether or not it was
 * ever handed anything. Or a counter such a table left behind: its numbers go on being part of the lake's
 * key (`broker_delivery_events.seq`) after its rows are shipped and pruned, so a broker that started again
 * at 1 would use a number twice.
 */
export function holdsBrokerData(storage: FenceStorage): boolean {
  const tables = storage.sql
    .exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'broker\\_%' ESCAPE '\\' AND name <> 'broker_schema'`)
    .toArray() as { name: string }[];
  if (tables.some(({ name }) => storage.sql.exec(`SELECT 1 FROM "${name.replaceAll('"', '""')}" LIMIT 1`).toArray().length > 0)) return true;
  // SQLite keeps `sqlite_sequence` from the first AUTOINCREMENT table on, with a row per table that ever numbered one.
  return (
    storage.sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'`).toArray().length > 0 &&
    storage.sql.exec(`SELECT 1 FROM sqlite_sequence WHERE name LIKE 'broker\\_%' ESCAPE '\\' LIMIT 1`).toArray().length > 0
  );
}

/**
 * The rollback fence, run by the broker class as an object before it creates any table of its own.
 * Read-only: one `sqlite_master` lookup per wake, and on an object no supervisor ever served it
 * finds nothing and changes nothing.
 */
export function assertBrokerNotSupervised(storage: FenceStorage): void {
  if (servedBySupervisor(storage)) {
    throw new BrokerSupervisedFenced(
      'this delivery broker runs as a facet: its rows are in the facet, not in this object. The broker ' +
        'class will not serve it as an object, which would start empty and take every scope\'s backlog ' +
        'again. Serve it through the broker supervisor again; moving a broker out of its facet is not built',
    );
  }
}

/**
 * The answer to an ask that can fail as a delivery fails: plain values, since an error crossing RPC
 * keeps its message and loses the `DeliveryFailure` detail (status, retry-after, permanent) the
 * broker's policy reads. The facet throws it again as a `DeliveryFailure`.
 */
export type BrokerAsk<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly message: string;
      readonly status?: number;
      readonly retryAfterMs?: number;
      readonly permanent?: boolean;
      /** Not a failure: the receiver has it and asks for this long (`DeliveryFailure`'s `waitMs`). */
      readonly waitMs?: number;
    };

/** One intent of one scope, as a facet names it to its supervisor. */
export interface BrokerIntentRef {
  readonly tenantId: string;
  readonly scopeId: string;
  readonly id?: string;
}

/** The scope reads a broker's receivers make, and nothing else of the scope's surface. */
export const BROKER_SCOPE_READS = ['intentDeliveryState', 'eventLakeState'] as const;
export type BrokerScopeRead = (typeof BROKER_SCOPE_READS)[number];

/**
 * What a broker facet may ask its supervisor for, during a call (broker RFC §6.2: "only references
 * the supervisor passes with the call"). Every method is pinned by the supervisor to the broker it
 * serves: the tenant its object is named for, and a scope only once a handoff from that scope has
 * passed through the supervisor. The control plane's origin, the platform secret and the `SCOPE`
 * namespace stay in the supervisor; the facet gets answers.
 */
export interface BrokerPlatformHandle {
  /** A5, A6: one primary-key read of a scope's intent or event state, for a receiver. */
  scopeState(scopeId: string, read: BrokerScopeRead, id: string): Promise<IntentState | EventLakeState>;
  /**
   * A5: ask the control plane to drain one scope's intents now (`askControlPlaneToDrain`). The intent's
   * id and type go with it: a drain that leaves an app's queued peer calls to the broker runs the one named.
   */
  drain(message: BrokerIntentRef & { type?: string }): Promise<BrokerAsk<DriveAnswer>>;
  /**
   * D-90 (§5): deliver one queued peer call now. The supervisor runs the whole of it, as the object form's
   * broker does (`platformPeerReceiver`): it reads the call from its scope, has the control plane deliver
   * it, and settles the answer in the scope. The facet names the call and never its outcome, and of a
   * failure it gets the status, the wait and one fixed text. `not-owned` is the way back: the call is the drain's.
   */
  peerCall(message: BrokerIntentRef & { id: string }): Promise<BrokerAsk<'delivered' | 'not-owned'>>;
  /** A6: ask the control plane to ship one scope's events to the lake now (`askControlPlaneToShip`). */
  ship(message: { tenantId: string; scopeId: string }): Promise<BrokerAsk<LakeShipAnswer>>;
  /**
   * #3474: the points and state reports the call made, written into the telemetry dataset the
   * supervisor's script binds. Each must name this broker's tenant, app and environment.
   */
  telemetry(records: (BrokerPoint | BrokerStateReport)[]): Promise<void>;
  /**
   * #3474: one batch of count rows, sent to the counts' lake stream the supervisor's script binds.
   * Resolves once the stream has them, which is what marks them shipped. Each row must be the one
   * this broker's pins would build for its count.
   */
  shipCounts(rows: BrokerLakeRow[]): Promise<void>;
  /**
   * #3472: one batch of delivery events, sent to the delivery events' lake stream the supervisor's
   * script binds. Resolves once the stream has them. Each must name this broker's tenant, app and environment.
   */
  shipDeliveryEvents(records: BrokerDeliveryEventRecord[]): Promise<void>;
  /**
   * #3469, #3491: the relay's router, which the supervisor's script reaches through the binding the
   * uploader gives it (`SUPERVISOR_RELAY_BINDING`). Pinned to this broker's tenant; the router holds the
   * sending scope to its directory. Only where the facet is told the relay is carried.
   */
  relaySubscribers(input: Parameters<RelayRouter['subscribers']>[0]): Promise<BrokerAsk<readonly RelaySubscription[]>>;
  /** #3469: carry one message to one app's broker, through the router. Pinned to this broker's tenant. */
  relayForward(tenantId: string, handoff: RelayHandoff): Promise<BrokerAsk<RelayAnswer>>;
  /**
   * #3469: the relay's scope ends, run in the supervisor on the app's own host over its scopes, the
   * doors the object form's relay goes through: the producer's export read, the delivery into this app's
   * scope, and a request's outcome handed to its waiting scope. Each pinned to this broker's tenant; the
   * host's door holds the scope to the tenant.
   */
  relayExportOne(input: Parameters<RelayExports['exportOne']>[0]): Promise<BrokerAsk<ExportOutcome>>;
  relayDeliver(envelope: RelayEnvelope): Promise<BrokerAsk<null>>;
  relayResume(input: Parameters<RelayResume['resume']>[0]): Promise<BrokerAsk<null>>;
}

/**
 * What a facet's broker reaches through its handle that the supervisor's script may or may not have:
 * one per binding the script holds for the broker's observability (#3474, #3472), and the relay
 * (#3469), carried where the script binds the relay's transport and the supervisor was given the app's
 * modules to run its scope ends over. The facet's env holds none of the bindings, so the supervisor
 * tells it which it has, in `BROKER_CARRIED_KEY`, a constant compiled into the facet's entry.
 */
export const BROKER_CARRIED = ['telemetry', 'counts', 'delivery-events', 'relay'] as const;
export type BrokerCarried = (typeof BROKER_CARRIED)[number];

/** The facet's env key naming what is carried, comma-separated; absent when nothing is. */
export const BROKER_CARRIED_KEY = 'SUBSTRAT_BROKER_CARRIED';

/**
 * Step B: the facet's env key naming the attempt it takes rows for, a constant of its entry. A facet
 * loaded with it is an end of a move and no broker (`brokerMoveFacet`); without it, it serves.
 */
export const BROKER_ATTEMPT_KEY = 'SUBSTRAT_BROKER_ATTEMPT';

/** What a facet's env says is carried. Anything it does not name is not. */
export function brokerCarriedOf(env: { readonly SUBSTRAT_BROKER_CARRIED?: string } | undefined): Set<BrokerCarried> {
  const named = (env?.SUBSTRAT_BROKER_CARRIED ?? '').split(',');
  return new Set(BROKER_CARRIED.filter((c) => named.includes(c)));
}

/** What one supervised call returns besides its value: the broker's next wake, read from its store. */
export interface BrokerSupervisedReply<T = unknown> {
  readonly value: T;
  /** The instant (epoch ms) the broker next needs its alarm, or null when it holds nothing to wake for. */
  readonly wakeAt: number | null;
}

/**
 * The env a broker facet's receivers are built over. Not bindings: the broker's name and what is
 * carried, compiled into the facet's entry as constants (the isolate id carries both, so they never
 * differ between objects of one isolate), and `platform()`, the handle of the call inside, which throws when none is.
 */
export interface BrokerFacetEnv {
  readonly SUBSTRAT_BROKER_NAME?: string;
  /** What the supervisor carries for the broker (`BROKER_CARRIED_KEY`), also a constant. */
  readonly SUBSTRAT_BROKER_CARRIED?: string;
  platform(): BrokerPlatformHandle;
}

/** The facet's name inside a broker supervisor's object. One facet: the broker. */
export const BROKER_FACET = 'broker';

/** The export a broker facet bundle's entry module names the class by. */
export const BROKER_FACET_CLASS = 'BrokerFacet';

/**
 * The broker's reads: calls that never accept, move or settle a message, so a supervisor runs them
 * with no pre-arm and no `storage.sync()`, which would otherwise be a durable write per staff read.
 * A method not listed here is pre-armed, whatever it does: the safe default for one added later.
 */
export const BROKER_READ_METHODS: ReadonlySet<string> = new Set([
  'marks',
  'state',
  'counts',
  'deadLetters',
  'deliveryQueue',
  'waitOf',
  'relayHops',
]);

/**
 * The broker class's methods a supervisor answers itself, or that only it calls by name. `moveCall` is neither
 * form's: it is the object's that holds both (`broker-mover.ts`).
 */
export const BROKER_SUPERVISOR_OWNED: ReadonlySet<string> = new Set(['constructor', 'fetch', 'alarm', 'supervisedCall', 'moveCall']);

/**
 * The broker's RPC surface, which a supervisor forwards and a facet answers: exactly what the class
 * the platform supplies to a pushed vertical forwards (`SubstratDeliveryBrokerDO`), so a method added
 * there is reachable on a supervised broker too, and nothing a broker keeps internal ever is. Read
 * from the platform's own class, never from a bundle.
 */
export function brokerRpcMethods(): string[] {
  const prototype = SubstratDeliveryBrokerDO.prototype as object;
  return Object.getOwnPropertyNames(prototype).filter(
    (name) => !BROKER_SUPERVISOR_OWNED.has(name) && typeof Object.getOwnPropertyDescriptor(prototype, name)?.value === 'function',
  );
}
