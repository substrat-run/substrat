/**
 * `ctx.atomic` — the engine-seam sub-transaction (#770,
 * docs/architecture/sub-transactions.md).
 *
 * A vertical composes engine in-scope functions inside ONE scope transaction,
 * and the adapter rolls back only if the whole handler throws. So a vertical
 * that catches an engine error is sitting on that engine's partial writes and
 * commits them. `ctx.atomic(fn)` is the boundary that was missing: if `fn`
 * throws, everything it wrote is discarded and the original error is rethrown;
 * the caller's own writes survive and the operation still commits once.
 *
 * **Every semantic lives here, not in the adapters** (§3 of the design note).
 * A scope host supplies exactly one method — `runSub(depth, fn)` — and the
 * kernel owns the depth stack, the restore of the two in-memory tallies below,
 * the interleaving guard, and the unwrapped rethrow. Duplicating that per host
 * is what rots when someone writes a third adapter over Postgres or Kubernetes
 * (#123), and §4.1's failure mode is silent: a well-formed event carrying an
 * authorization for work that was discarded.
 *
 * `runSub` is CLOSURE-shaped on purpose. The obvious `enter`/`rollback`/
 * `release` triple cannot work: the Durable Object primitive IS a closure
 * (`storage.transaction(async () => …)`) and decomposing it would mean holding
 * a manually-resolved promise open across the runtime's I/O gates. A closure
 * wraps savepoints trivially; the reverse is not true.
 */
import type { EventAuthorization } from '@substrat-run/contracts';
import type { ProcessAnswerTally } from './process.js';
import type { TransitionTally } from './transition-notes.js';

/**
 * The one thing a scope host supplies. `depth` is 1-based and increases with
 * nesting — a SQL host names its savepoint from it; the DO host ignores it,
 * because the runtime owns that stack itself.
 *
 * Contract: run `fn` inside a nested transaction. On success its writes join the
 * enclosing transaction (still provisional — an outer failure discards them
 * too). On a throw, discard everything `fn` wrote and rethrow **the original
 * error, unwrapped**.
 */
export type RunSub = <T>(depth: number, fn: () => Promise<T>) => Promise<T>;

/**
 * Per-invoke state that lives in JavaScript rather than in the database, and so
 * does not roll back with the storage transaction. Both are append-only during
 * an operation, which is why a mark/restore is enough.
 */
export interface AtomicMarks {
  /**
   * The K-34 accumulator of checks that passed in this operation; `ctx.emit`
   * snapshots it onto every event's `authorization`. Without the restore, a
   * check that passed inside a rolled-back sub-transaction would still appear
   * on a LATER event — the audit spine attributing a permission check to an
   * event whose operation discarded the thing it authorized.
   */
  passed: EventAuthorization[];
  /**
   * The #458 per-invoke `ctx.requestPlatform` tally behind `onPlatformRequests`
   * (the router's immediate-drain kick, #381). Absent for consumer dispatch.
   * `ScopeStubOptions` promises it never fires for a rolled-back operation; the
   * restore is what keeps that true at this boundary too. #2762: it also holds the moves
   * `ctx.noteTransition` noted, so a rolled-back sub-transaction's moves are not reported.
   */
  signals?: { platformRequests: number } & TransitionTally;
  /**
   * The invocation's changed-row tally (`ProcessAnswerTally`), and the connection's `total_changes()`.
   * A rollback does not take back a row `total_changes()` counted, so a rolled-back sub-transaction adds
   * the rows it changed to `tally.discarded`, and restores the answer rows it counted: a held entity's
   * watch then sees only the writes the operation kept (`survivingChanges`). Absent where nothing
   * watches (consumer dispatch).
   */
  changes?: { tally: ProcessAnswerTally; total(): number };
  /**
   * D-90: the process runs this invocation has heard start (`onProcessStarted`), read when the
   * sub-transaction begins. A rolled-back one's starts are gone with its rows, so the list is cut back
   * to where it stood: a route declared to wait would otherwise follow a run that never existed, and a
   * keyed call record it. Null or absent = nobody is listening.
   */
  started?: () => unknown[] | null | undefined;
}

/**
 * Build the `atomic` verb for one operation context. Called by the adapter while
 * assembling `OperationContext`, with its own `runSub` and that invoke's marks.
 */
export function createAtomic(
  runSub: RunSub,
  marks: AtomicMarks,
): <T>(fn: () => T | Promise<T>) => Promise<T> {
  // The nesting stack. Tokens rather than a counter so an INTERLEAVED pair (two
  // atomics started concurrently, e.g. via Promise.all) is detectable: correct
  // nesting always unwinds in reverse order, interleaving does not. Interleaved
  // sub-transactions would share or cross savepoint frames and silently discard
  // a sibling's writes, so this fails loudly instead.
  const stack: object[] = [];

  const unwind = (token: object): void => {
    const top = stack.pop();
    if (top !== token) {
      stack.length = 0;
      throw new Error(
        'ctx.atomic(…) calls overlapped — sub-transactions must nest, not interleave. ' +
          'Do not start two atomics concurrently (Promise.all); await each one.',
      );
    }
  };

  return async <T>(fn: () => T | Promise<T>): Promise<T> => {
    const passedMark = marks.passed.length;
    const platformRequestMark = marks.signals?.platformRequests ?? 0;
    const transitionMark = marks.signals?.transitions?.length ?? 0;
    const changes = marks.changes;
    const totalMark = changes?.total();
    const discardedMark = changes?.tally.discarded ?? 0;
    const answeredMark = changes?.tally.rows ?? 0;
    const started = marks.started?.();
    const startedMark = started?.length ?? 0;
    const token = {};
    stack.push(token);
    const depth = stack.length;

    let result: T;
    try {
      result = await runSub(depth, async () => await fn());
    } catch (err) {
      // The storage rolled back; restore what it could not reach.
      marks.passed.length = passedMark;
      if (marks.signals) marks.signals.platformRequests = platformRequestMark;
      if (marks.signals?.transitions) marks.signals.transitions.length = transitionMark;
      if (started) started.length = startedMark;
      if (changes && totalMark !== undefined) {
        // Set, not added: a nested sub-transaction that rolled back first is inside this span already.
        try {
          changes.tally.discarded = discardedMark + (changes.total() - totalMark);
        } catch {
          /* the transaction itself is gone, and the operation with it; the original error is the useful one */
        }
        changes.tally.rows = answeredMark;
      }
      unwind(token);
      throw err;
    }
    unwind(token);
    return result;
  };
}
