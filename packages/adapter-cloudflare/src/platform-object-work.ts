/**
 * The rows the control plane's own Durable Objects read and write, per RPC method — the same meter the
 * scope objects have (`scope-work.ts`, #3316), pointed at the same Analytics Engine dataset.
 *
 * Cloudflare reports rows per object class; it cannot say which method of a class did them. This
 * counts what each object ran from the runtime's own cursors (`rowsRead`, `rowsWritten`), per ENTRY:
 * each RPC method the class has, its alarm, and the constructor's work at a cold start (`wake`).
 * Entries are found by walking the class, so a method added later is metered without a list to keep.
 *
 * - **No row, nothing awaited, never a failure.** A count leaves as one `writeDataPoint` when the entry
 *   ends; no SQL is written and nothing waits on it. A dataset that throws drops the point.
 * - **Calls are kept apart.** Each entry runs in an `AsyncLocalStorage` context of its own, so two calls
 *   interleaved across an await are not booked on each other; a method called by another method is part
 *   of the outer one. Where the runtime gives no `AsyncLocalStorage`, everything is `unattributed`.
 * - **Cold starts are booked apart.** A construction writes one point of entry `cold-start` (no rows), so
 *   their count is the points of that entry; the rows its constructor ran are the `wake` entry's, its
 *   `blockConcurrencyWhile` work included.
 * - **Key-value rows** (`get`, `put`, `delete`, `list` on the object's storage) are billed as rows and
 *   return no cursor: counted here by their keys (one row per key; a `list` by the entries it returned).
 *   Alarms are not counted.
 * - **No binding, no meter.** The dataset is the object's `PLATFORM_OBJECT_WORK` binding; without it
 *   nothing is wrapped and nothing is counted.
 * - **Cost.** One point per call that touched a row (a call of no rows writes none), so at most one per
 *   call: about as many points as the class has calls that read or wrote.
 *
 * A point carries the scope-work layout (`SCOPE_WORK_DATA_POINT_LAYOUT`): `substrat.vertical` is the
 * class name, `durable_object.id` the object, `substrat.deployment.kind` is `platform`,
 * `substrat.scope_work.origin` is `platform` and `substrat.scope_work.entry` the method. No tenant:
 * `substrat.tenant.id` is empty, so an object is joined to a tenant by its id when that is needed.
 */
import { asyncLocalStorageClass, scopeWorkDataPoint, scopeWorkRecordOf, ScopeWorkMeter } from './scope-work.js';
import type { AnalyticsEngineDatasetLike } from './connector-calls.js';

/** The binding an object's dataset is read from. Absent: the object is not metered. */
export const PLATFORM_OBJECT_WORK_BINDING = 'PLATFORM_OBJECT_WORK';

/** The `substrat.deployment.kind` of a platform object's point: the dataset reader leaves these out of a tenant's work. */
export const PLATFORM_OBJECT_KIND = 'platform';

/** An object's meter and the SQL handle to run its statements on, or none. */
export interface PlatformObjectWork {
  readonly meter: ScopeWorkMeter;
  /** True until the constructor has returned: a method it calls is the cold start's, not an entry of its own. */
  readonly constructing: boolean;
  /** `ctx.storage.sql` under the meter. */
  readonly sql: SqlStorage;
}

/** A dataset binding, or undefined when the environment has none (or something that is not one). */
function datasetOf(env: unknown, binding: string): AnalyticsEngineDatasetLike | undefined {
  const dataset = env === null || typeof env !== 'object' ? undefined : (Reflect.get(env, binding) as unknown);
  return dataset !== null && typeof dataset === 'object' && typeof (dataset as { writeDataPoint?: unknown }).writeDataPoint === 'function'
    ? (dataset as AnalyticsEngineDatasetLike)
    : undefined;
}

/**
 * Meter one object, or `undefined` where its environment names no dataset. Call it first in the
 * constructor, so the work every wake runs is counted under `wake`; use `.sql` where the object takes
 * `ctx.storage.sql`, and the key-value methods of `ctx.storage` are counted from here on.
 */
export function platformObjectWork(
  ctx: DurableObjectState,
  env: unknown,
  className: string,
  /**
   * An object that lives in an app's script reads the dataset the app's scopes already write to
   * (`binding`), and names its tenant and app, so its points join theirs. Omitted: the control plane's own.
   */
  as: { binding: string; tenant: string | null; vertical: string | null } = { binding: PLATFORM_OBJECT_WORK_BINDING, tenant: null, vertical: className },
): PlatformObjectWork | undefined {
  const dataset = datasetOf(env, as.binding);
  if (!dataset) return undefined;
  try {
    const objectId = ctx.id.toString();
    const meter = new ScopeWorkMeter(dataset, {
      tenant: () => as.tenant,
      vertical: as.vertical,
      scopeId: null,
      objectId,
      versionId: null,
      kind: PLATFORM_OBJECT_KIND,
    }, asyncLocalStorageClass());
    countKeyValueRows(ctx.storage, meter);
    // The constructor's asynchronous work (`blockConcurrencyWhile`: a schema bookmark, a backfill check) is the cold
    // start's too: counted as `wake`, as its synchronous part is. Inside an entry it is that entry's, as any call is.
    const hold = ctx.blockConcurrencyWhile.bind(ctx) as <T>(fn: () => Promise<T>) => Promise<T>;
    (ctx as unknown as { blockConcurrencyWhile: typeof hold }).blockConcurrencyWhile = <T>(fn: () => Promise<T>) => hold(() => meter.run('wake', 'wake', fn));
    // One point per cold start, of no rows: its count is the cold starts, and the `wake` rows beside it are what they read and wrote.
    try {
      dataset.writeDataPoint(scopeWorkDataPoint(scopeWorkRecordOf(
        { origin: 'wake', entry: 'cold-start', trigger: null, rowsWritten: 0, rowsRead: 0, statements: 0 },
        { tenant: as.tenant, vertical: as.vertical, scopeId: null, objectId, versionId: null, kind: PLATFORM_OBJECT_KIND },
      )));
    } catch {
      // A dataset that refuses is not a reason for an object not to start.
    }
    const work = { meter, sql: meter.counting(ctx.storage.sql), constructing: true };
    // The constructor is synchronous, so by the next microtask it has returned.
    queueMicrotask(() => { work.constructing = false; });
    return work;
  } catch {
    // A meter that cannot start leaves the object as it was.
    return undefined;
  }
}

/** The keys a `get`, `put` or `delete` names: one, or each of a list or a record's. */
function keysNamed(first: unknown): number {
  if (typeof first === 'string') return 1;
  if (Array.isArray(first)) return first.length;
  if (first instanceof Map || first instanceof Set) return first.size;
  if (first !== null && typeof first === 'object') return Object.keys(first).length;
  return 0;
}

/**
 * Count the object's key-value rows on its own storage handle (own properties, so nothing shared is
 * touched). The call and its answer are the runtime's, unchanged.
 */
function countKeyValueRows(storage: DurableObjectStorage, meter: ScopeWorkMeter): void {
  const target = storage as unknown as Record<string, (...args: unknown[]) => unknown>;
  const wrap = (method: 'get' | 'put' | 'delete' | 'list', rows: (args: unknown[]) => [read: number, written: number]): void => {
    const original = target[method];
    if (typeof original !== 'function') return;
    target[method] = function counted(this: unknown, ...args: unknown[]): unknown {
      try {
        const [read, written] = rows(args);
        if (read > 0 || written > 0) meter.noteRows(read, written);
      } catch {
        // Counting never fails a call.
      }
      const answer = original.apply(storage, args);
      if (method !== 'list') return answer;
      // A list is billed by what it returned: counted when it settles, and the answer handed on as it was.
      return (answer as Promise<{ size?: number }>).then((entries) => {
        try {
          if (typeof entries?.size === 'number' && entries.size > 0) meter.noteRows(entries.size, 0);
        } catch {
          // As above.
        }
        return entries;
      });
    };
  };
  wrap('get', ([first]) => [keysNamed(first), 0]);
  wrap('put', ([first, second]) => [0, typeof first === 'string' ? 1 : keysNamed(first) || (second === undefined ? 0 : 1)]);
  wrap('delete', ([first]) => [0, keysNamed(first)]);
  wrap('list', () => [0, 0]);
}

/** Names a class's instances answer to that are not entries: the constructor and what every object has. */
const NOT_ENTRIES: ReadonlySet<string> = new Set(['constructor']);

/**
 * Wrap every method `klass` has — its own and the ones it inherits from classes below the runtime's
 * `DurableObject` — so a call runs through the instance's meter, or straight through when it has
 * none. The wrapper is set on `klass.prototype` alone, so a base class shared by several subclasses
 * is never wrapped twice, and a method that calls another is one entry (the outer).
 */
export function meterPlatformEntries(klass: { prototype: object }, workOf: (self: unknown) => PlatformObjectWork | undefined): void {
  const proto = klass.prototype as Record<string, unknown>;
  const seen = new Set<string>();
  for (let at: object | null = proto; at !== null && at !== Object.prototype; at = Object.getPrototypeOf(at) as object | null) {
    // The runtime's own base class is where the walk ends: it is not this platform's code.
    if (at !== proto && (at as { constructor?: { name?: string } }).constructor?.name === 'DurableObject') break;
    for (const name of Object.getOwnPropertyNames(at)) {
      if (seen.has(name) || NOT_ENTRIES.has(name)) continue;
      seen.add(name);
      const descriptor = Object.getOwnPropertyDescriptor(at, name);
      if (!descriptor || typeof descriptor.value !== 'function') continue;
      const original = descriptor.value as (...args: unknown[]) => unknown;
      Object.defineProperty(proto, name, {
        ...descriptor,
        value: function meteredEntry(this: unknown, ...args: unknown[]): unknown {
          const work = workOf(this);
          const meter = work && !work.constructing ? work.meter : undefined;
          return meter ? meter.run(name, 'platform', () => original.apply(this, args)) : original.apply(this, args);
        },
      });
    }
  }
}
