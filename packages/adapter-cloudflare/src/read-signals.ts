/**
 * The signal socket's state and rules, apart from the scope object (#4361 row 6, RFC live-client §4,
 * §5 and §8). Everything here is pure: the object reads a socket's attachment, asks these functions
 * what to do, runs the reads and writes the attachment back.
 *
 * **What is kept with a socket survives sleep**, and is all a pass has after one: per watch the read
 * and its input, the token the page holds, the mark, the revision it was checked at and, for a read
 * that uses the time, the clock of the answer. The tables a read used and the answers just given are
 * in memory only, and a sleep forgets them. Then a moved revision makes a watch suspect.
 */
import {
  READ_SIGNALS_VERSION,
  shapeReadInput,
  type CheckedAt,
  type LiveMark,
  type PageSignal,
  type ReadSignalLimits,
  type ReadTable,
  type ScopeSignal,
  type TableSet,
} from '@substrat-run/kernel';
import type { PrincipalId, ScopeId, TenantId } from '@substrat-run/contracts';

/** The hibernation tag that tells a signal socket from a #938 live subscription. */
export const READS_TAG = 'reads';

/** One watched read, as kept with its socket. */
export interface WatchState {
  readonly id: string;
  readonly operation: string;
  readonly input?: unknown;
  readonly pages?: number;
  /** The token of the answer the page holds, or null before it holds one. */
  have: string | null;
  /** The token of the answer the scope last saw for it: a run's or a remembered answer's. */
  seen: string | null;
  /** Null until a run or a remembered answer gave one. */
  mark: LiveMark | null;
  /** Where it was last checked. Null: never, or a pass must run it. */
  at: CheckedAt | null;
  /** `ctx.now()` of the answer the page holds, for a read that uses the time; null where unknown. */
  clock: string | null;
  /** It reached outside the scope when it last ran, so a commit does not run it. */
  outside: boolean;
  /** It used the time when it last ran. */
  usesClock: boolean;
  /**
   * The page was told `stale` and has not said `have` since (#4577). It owes the read, so a commit
   * does not run it again and nothing is said twice. A `have` naming it takes this away.
   */
  owed?: true;
}

/** What is kept with one signal socket. */
export interface SocketState {
  readonly v: typeof READ_SIGNALS_VERSION;
  readonly principal: PrincipalId;
  readonly tenantId: TenantId;
  readonly scopeId: ScopeId;
  readonly email: string | null;
  /** When it opened, in ms: it lives `lifeMs`. */
  readonly opened: number;
  /** The code that last judged its watches (`SUBSTRAT_VERSION_ID`). Other code makes every watch suspect. */
  version: string | null;
  /** The read table it was opened with, by its hash. */
  readonly table: string;
  watches: WatchState[];
}

/** A socket's state, or null for an attachment that is not one (a #938 subscription, or garbage). */
export function socketStateOf(attachment: unknown): SocketState | null {
  if (attachment === null || typeof attachment !== 'object') return null;
  const s = attachment as Partial<SocketState>;
  if (s.v !== READ_SIGNALS_VERSION || typeof s.principal !== 'string' || typeof s.table !== 'string' || !Array.isArray(s.watches)) return null;
  return s as SocketState;
}

/** The key a read's identity is compared by: its operation, input and pages, with sorted keys. */
export function readKeyOf(operation: string, input: unknown, pages: number | undefined): string {
  return canonical([operation, input ?? null, pages ?? null]);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Bytes a watch grows by once it has run (`seen`, `have`, `at`, `clock`), set aside when it is added. */
const WATCH_RESERVE = 256;

const byteLength = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value) ?? '').length;

/**
 * Apply a page's `unwatch` and `watch` to a socket's list. A watch the socket cannot keep (a read not
 * in the table, an input it refuses, past a limit) is not kept, and is told `poll`. A kept watch on an
 * id the list already has replaces it. Returns the watches to run now and the `poll` answers.
 */
export function applyWatches(
  state: SocketState,
  signal: PageSignal,
  table: ReadTable,
  limits: Pick<ReadSignalLimits, 'watches' | 'inputBytes' | 'listBytes'>,
): { run: WatchState[]; polled: string[] } {
  const dropped = new Set([...(signal.unwatch ?? []), ...(signal.watch ?? []).map((w) => w.id)]);
  state.watches = state.watches.filter((w) => !dropped.has(w.id));
  const run: WatchState[] = [];
  const polled: string[] = [];
  for (const asked of signal.watch ?? []) {
    const shape = table[asked.operation];
    if (!shape || state.watches.length >= limits.watches) {
      polled.push(asked.id);
      continue;
    }
    let input: unknown;
    try {
      input = shapeReadInput(shape, asked.input);
    } catch {
      polled.push(asked.id);
      continue;
    }
    if (byteLength(input) > limits.inputBytes) {
      polled.push(asked.id);
      continue;
    }
    const watch: WatchState = {
      id: asked.id,
      operation: asked.operation,
      ...(input === undefined ? {} : { input }),
      ...(shape.paged ? { pages: asked.pages ?? 1 } : {}),
      have: asked.have ?? null,
      seen: null,
      mark: null,
      at: null,
      clock: null,
      outside: false,
      usesClock: false,
    };
    state.watches.push(watch);
    // Room for what a run adds to each later: two tokens, a revision and a clock.
    if (byteLength(state.watches) + state.watches.length * WATCH_RESERVE > limits.listBytes) {
      state.watches.pop();
      polled.push(asked.id);
      continue;
    }
    run.push(watch);
  }
  return { run, polled };
}

/**
 * Whether a commit may run this watch at all (RFC §5): not one marked `poll`, nor one that reached
 * outside the scope. New code runs every watch once, its mark included.
 */
export function commitMayRun(watch: WatchState, codeMoved: boolean): boolean {
  if (codeMoved) return true;
  if (watch.mark === 'poll') return false;
  return !(watch.mark === 'partly' && watch.outside);
}

/** An answer the scope gave a person over HTTP, remembered so a `have` naming it costs no run. */
export interface GivenAnswer {
  readonly key: string;
  readonly mark: LiveMark;
  readonly checkedAt: CheckedAt;
  readonly clock: string | null;
  readonly outside: boolean;
  readonly usesClock: boolean;
  readonly tables: TableSet;
}

/** The answers just given, by person and token, oldest out first. In memory: a sleep forgets them. */
export class GivenAnswers {
  private readonly answers = new Map<string, GivenAnswer>();

  constructor(private readonly size = 2_048) {}

  remember(principal: string, token: string, given: GivenAnswer): void {
    const key = `${principal}\u0000${token}`;
    this.answers.delete(key);
    this.answers.set(key, given);
    if (this.answers.size > this.size) this.answers.delete(this.answers.keys().next().value!);
  }

  /** The answer `token` named, if it was this person's and of this read. */
  recall(principal: string, token: string, key: string): GivenAnswer | undefined {
    const given = this.answers.get(`${principal}\u0000${token}`);
    return given?.key === key ? given : undefined;
  }
}

/** Rows a person's own asks have cost this minute (RFC §8). */
export class Allowance {
  private readonly spent = new Map<string, { from: number; rows: number }>();

  constructor(private readonly perMinute: number) {}

  /** Whether `principal` may still ask at `now`. */
  open(principal: string, now: number): boolean {
    const held = this.spent.get(principal);
    return held === undefined || now - held.from >= 60_000 || held.rows < this.perMinute;
  }

  charge(principal: string, rows: number, now: number): void {
    const held = this.spent.get(principal);
    if (held === undefined || now - held.from >= 60_000) this.spent.set(principal, { from: now, rows });
    else held.rows += rows;
  }
}

/** The time from a commit to its signal, over the last samples (RFC §7: the 50th, 95th and 99th percentile). */
export class Latency {
  private readonly samples: number[] = [];

  constructor(private readonly size = 256) {}

  add(ms: number): void {
    this.samples.push(ms);
    if (this.samples.length > this.size) this.samples.shift();
  }

  percentiles(): { p50: number; p95: number; p99: number } | null {
    if (this.samples.length === 0) return null;
    const sorted = [...this.samples].sort((a, b) => a - b);
    const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
    return { p50: at(50), p95: at(95), p99: at(99) };
  }
}

/** The frames for one socket after its watches were judged: `watching` for a changed mark, `stale` for a changed answer. */
export function framesOf(watching: readonly { id: string; live: LiveMark }[], stale: readonly string[]): ScopeSignal[] {
  const frames: ScopeSignal[] = [];
  if (watching.length > 0) frames.push({ v: READ_SIGNALS_VERSION, watching });
  if (stale.length > 0) frames.push({ v: READ_SIGNALS_VERSION, stale });
  return frames;
}
