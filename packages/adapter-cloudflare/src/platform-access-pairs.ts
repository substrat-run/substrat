/**
 * Who writes the control plane's access-log rows (K-24), counted per (who, method) beside the method meter
 * (`platform-object-work.ts`), on the same dataset: the method meter says how many `recordAccess` calls the
 * directory takes, and this says whose reads they record.
 *
 * - **Who is a code, never an id.** A platform actor from the closed list below is its code; any other
 *   platform actor (the `01JZ000…` form) is `other`; every other actor (a staff member, a person) is
 *   `person`. No tenant, scope, principal, parameter or id is ever counted or written. The method is the
 *   access log's own closed list (`AccessLogMethod`); a method outside it is counted as `other`.
 * - **Counted in memory, written per window.** Each access row adds one to its pair in the object's memory.
 *   The first row after a window has ended writes one point per pair the window saw, with its count, and
 *   starts the next. It adds no row and no point per read. A window not yet written when the object is
 *   evicted is lost: at most one window's counts.
 * - **Bounded by what one invocation may write.** Analytics Engine takes at most 250 data points per
 *   invocation and drops the rest without a word, and one window is written in one invocation, beside the
 *   method meter's own point. So a window writes at most {@link ACCESS_PAIRS_MAX} points (200): the first
 *   199 pairs it sees, each its own point, and every row of any further pair counted under `over`/`over`, so
 *   the window's counts still sum to its access rows. Every possible pair (14 whos × 147 methods) is far
 *   more than 199, but a window sees the few that are busy.
 * - **Every access row counts**, whichever way it is written: a host's `recordAccess` call, a summary's row,
 *   and the rows the directory object writes itself inside another method (`identityTenantPage`).
 *
 * A point has the scope-work layout, with origin `access`: `blob1` the class, `blob3` the object, `blob5`
 * `platform`, `blob6` `access`, `blob7` the access log's method, `blob8` who, and `double4` the rows counted.
 * `double1`–`double3` are 0, so a sum of rows over the method meter's points is unchanged by these.
 */
import { ACCESS_LOG_METHODS } from '@substrat-run/contracts';
import type { AnalyticsEngineDatasetLike } from './connector-calls.js';
import { PLATFORM_OBJECT_KIND, PLATFORM_OBJECT_WORK_BINDING } from './platform-object-work.js';

/** The origin (`blob6`) of an access-pair point, apart from the method meter's `platform` and `wake`. */
export const ACCESS_PAIRS_ORIGIN = 'access';

/** How long a window counts before its pairs are written. */
export const ACCESS_PAIRS_WINDOW_MS = 60_000;

/** The environment value a test shortens the window with; absent, {@link ACCESS_PAIRS_WINDOW_MS}. */
export const ACCESS_PAIRS_WINDOW_VAR = 'PLATFORM_ACCESS_PAIRS_WINDOW_MS';


/**
 * The platform's own actors whose reads are told apart, by the code their id ends in. Both reconciles
 * (the tenant alarm's and the one on wake) are `reconcile`.
 */
export const ACCESS_ACTOR_CODES: Readonly<Record<string, string>> = Object.freeze(Object.assign(Object.create(null) as Record<string, string>, {
  SW: 'SW',
  CR: 'CR',
  CJ: 'CJ',
  CB: 'CB',
  SV: 'SV',
  PN: 'PN',
  BDR1: 'BDR1',
  CN: 'CN',
  CD: 'CD',
  WR: 'WR',
  MN: 'MN',
  RA: 'reconcile',
  RW: 'reconcile',
}));

/**
 * The most points one window writes, `over`/`over` included: well under Analytics Engine's 250 data points
 * per invocation, which the method meter's point in the same invocation shares. A pair seen after the first
 * `ACCESS_PAIRS_MAX - 1` is counted under `over`/`over`.
 */
export const ACCESS_PAIRS_MAX = 200;

/** The pair every row past {@link ACCESS_PAIRS_MAX} is counted under: who and method both `over`. */
export const ACCESS_PAIRS_OVER = 'over';

const METHODS: ReadonlySet<string> = new Set(ACCESS_LOG_METHODS);

/** A platform actor's id: `01JZ`, zeros, then its code of two to four characters, 26 in all. */
const PLATFORM_ACTOR = /^01JZ0+([1-9A-Z][0-9A-Z]{1,3})$/;

/** Who an access row's actor is, as a code: one of {@link ACCESS_ACTOR_CODES}' codes, `other` or `person`. */
export function accessActorCode(actor: string): string {
  const platform = actor.length === 26 ? PLATFORM_ACTOR.exec(actor) : null;
  if (!platform) return 'person';
  const code = platform[1]!;
  return Object.hasOwn(ACCESS_ACTOR_CODES, code) ? ACCESS_ACTOR_CODES[code]! : 'other';
}

const OVER = `${ACCESS_PAIRS_OVER}\u0000${ACCESS_PAIRS_OVER}`;

/** The counts of one object's access rows per (who, method), written per window. */
export class AccessPairs {
  #counts = new Map<string, number>();
  #windowStart: number;

  constructor(
    private readonly dataset: AnalyticsEngineDatasetLike,
    private readonly at: { className: string; objectId: string },
    private readonly windowMs: number = ACCESS_PAIRS_WINDOW_MS,
    private readonly now: () => number = Date.now,
  ) {
    this.#windowStart = now();
  }

  /** Count one access row. Never throws. */
  note(actor: string, method: string): void {
    try {
      const at = this.now();
      if (at - this.#windowStart >= this.windowMs) {
        this.#write();
        this.#windowStart = at;
      }
      let key = `${accessActorCode(actor)}\u0000${METHODS.has(method) ? method : 'other'}`;
      // One place is held for `over`/`over`, so the window never writes more than ACCESS_PAIRS_MAX points.
      const kept = this.#counts.size - (this.#counts.has(OVER) ? 1 : 0);
      if (!this.#counts.has(key) && kept >= ACCESS_PAIRS_MAX - 1) key = OVER;
      this.#counts.set(key, (this.#counts.get(key) ?? 0) + 1);
    } catch {
      // Counting never fails the write it counts.
    }
  }

  /** One point per pair the window saw; a dataset that refuses drops the rest of the window. */
  #write(): void {
    const counts = this.#counts;
    this.#counts = new Map();
    try {
      for (const [key, rows] of counts) {
        const [who, method] = key.split('\u0000') as [string, string];
        this.dataset.writeDataPoint({
          indexes: [''],
          blobs: [this.at.className, '', this.at.objectId, '', PLATFORM_OBJECT_KIND, ACCESS_PAIRS_ORIGIN, method, who],
          doubles: [0, 0, 0, rows],
        });
      }
    } catch {
      // As the method meter: a dataset that throws drops the point.
    }
  }
}

/** The access-pair counter of one object, or `undefined` where its environment binds no dataset. */
export function platformAccessPairs(ctx: DurableObjectState, env: unknown, className: string): AccessPairs | undefined {
  try {
    const dataset = env === null || typeof env !== 'object' ? undefined : (Reflect.get(env, PLATFORM_OBJECT_WORK_BINDING) as AnalyticsEngineDatasetLike | undefined);
    if (!dataset || typeof dataset.writeDataPoint !== 'function') return undefined;
    const raw = Number(Reflect.get(env as object, ACCESS_PAIRS_WINDOW_VAR));
    const windowMs = Number.isFinite(raw) && raw > 0 ? raw : ACCESS_PAIRS_WINDOW_MS;
    return new AccessPairs(dataset, { className, objectId: ctx.id.toString() }, windowMs);
  } catch {
    return undefined;
  }
}
