/**
 * The signal socket's session (#4361 rows 6 and 7, RFC live-client §4, §5 and §8), apart from any
 * runtime. A host holds the sockets and runs the reads. Everything a socket's messages and a pass
 * decide is here, so every host that opens a signal socket answers it the same way
 * (`readSignalsContractSuite` in contract-tests holds both adapters to that).
 *
 * **What is kept with a socket survives sleep**, and is all a pass has after one: per watch the read
 * and its input, the token the page holds, the mark, the revision it was checked at and, for a read
 * that uses the time, the clock of the answer. The tables a read used and the answers just given are
 * in memory only, and a sleep forgets them. Then a moved revision makes a watch suspect.
 *
 * A host gives the session a `ReadSignalHost`: whether signals are on, the scope's refusal, the code's
 * version, the limits, the read tables it kept, a recorded run of reads as a person (rolled back), the
 * write notes' judgement, and the sockets it holds. The transport stays the host's: how a socket is
 * accepted, kept over sleep and closed.
 */
import { toWireFailure, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { moduleLog, type ModuleLog } from './module-log.js';
import type { OperationContext } from './scope-host.js';
import { answerToken, type TogetherAnswer, type TogetherRead } from './read-together.js';
import {
  EVERY_TABLE,
  OutsideStopped,
  emptyRecord,
  isRefusalCode,
  markOf,
  refusalText,
  type AnswerKind,
  type CheckedAt,
  type LiveMark,
  type ReadRecord,
  type TableSet,
} from './read-filter.js';
import {
  READ_SIGNAL_CLOSE,
  READ_SIGNAL_LIMITS,
  READ_SIGNALS_VERSION,
  pageSignalSchema,
  shapeReadInput,
  type PageSignal,
  type ReadSignalLimits,
  type ReadTable,
  type ScopeSignal,
} from './read-signals.js';

/** The runtime's timers and console, called bare (workerd throws `Illegal invocation` on `obj.setTimeout(…)`). */
declare function setTimeout(fn: () => void, ms: number): unknown;
declare function clearTimeout(handle: unknown): void;
declare const console: { error(message: string, detail?: unknown): void };
declare const TextEncoder: new () => { encode(input: string): Uint8Array };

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
  /** The code that last judged its watches. Other code makes every watch suspect. */
  version: string | null;
  /** The read table it was opened with, by its hash. */
  readonly table: string;
  watches: WatchState[];
}

/** A socket's state, or null for a value that is not one (another kind of socket's, or garbage). */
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

/** What a person's own asks have cost this minute (RFC §8): rows shown and rows the scope looked at, each against its own ceiling. */
export class Allowance {
  private readonly spent = new Map<string, { from: number; shown: number; read: number }>();

  constructor(
    private readonly shownPerMinute: () => number,
    private readonly readPerMinute: () => number,
  ) {}

  /** Whether `principal` may still ask at `now`. */
  open(principal: string, now: number): boolean {
    const held = this.spent.get(principal);
    return held === undefined || now - held.from >= 60_000 || (held.shown < this.shownPerMinute() && held.read < this.readPerMinute());
  }

  charge(principal: string, shown: number, read: number, now: number): void {
    const held = this.spent.get(principal);
    if (held === undefined || now - held.from >= 60_000) this.spent.set(principal, { from: now, shown, read });
    else {
      held.shown += shown;
      held.read += read;
    }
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

/** One watched read, checked. `tables` and `checkedAt` never leave the scope. */
export interface WatchedCheck {
  readonly id: string;
  readonly kind: AnswerKind | 'later';
  /** The answer's token, a refusal's included; null where the read gave no answer to compare. */
  readonly token: string | null;
  /** The answer is not the one the page holds: what makes a pass send `stale`. */
  readonly changed: boolean;
  /** Null for a read that did not run (`later`): it taught nothing. */
  readonly mark: LiveMark | null;
  readonly tables: TableSet;
  readonly checkedAt: CheckedAt;
  /** `ctx.now()` the run held. */
  readonly at: string;
  /** It used the time, or a grant that expires later. */
  readonly clock: boolean;
  /** It reached outside the scope. */
  readonly outside: boolean;
  /** Rows it read. Past a turn a commit does not run it, and its mark is `poll`. */
  readonly rows: number;
  /**
   * Rows the answer shows (#4580): what the person's shown-rows allowance is charged (`rows` is charged to the other), so a list that counts its
   * `total` costs what a page holds and not the size of the list. Never below one for a read that ran.
   */
  readonly shown: number;
}

/** The rows an answer puts in front of a person: a page's entries (a walk's rows, or one page object), else one. A read that did not run shows none. */
export function rowsShown(answer: { readonly result?: unknown } | { readonly later: true } | object): number {
  if ('later' in answer) return 0;
  const result = (answer as { result?: unknown }).result;
  const rows = Array.isArray(result) ? result : (result as { entries?: unknown } | null)?.entries;
  return Array.isArray(rows) ? Math.max(1, rows.length) : 1;
}

const MARK_ORDER: readonly LiveMark[] = ['full', 'partly', 'poll'];

/**
 * #4361 row 7: one person's answer to a read run once for many (RFC live-client §8), from the run and
 * that person's own check. It read what both read, used the clock or the outside if either did, and its
 * mark is the worse of the two. It counts as checked where the person's check was, which ran first, so a
 * write between the two makes it suspect again rather than clean.
 */
export function sharedAnswer(answer: WatchedCheck, own: WatchedCheck, watch: { readonly have: string | null }): WatchedCheck {
  const tables: TableSet =
    answer.tables === EVERY_TABLE || own.tables === EVERY_TABLE ? EVERY_TABLE : new Set([...answer.tables, ...own.tables]);
  const mark = MARK_ORDER[Math.max(MARK_ORDER.indexOf(answer.mark!), MARK_ORDER.indexOf(own.mark!))]!;
  return {
    ...answer,
    id: own.id,
    changed: answer.token !== null && answer.token !== watch.have,
    mark,
    tables,
    checkedAt: own.checkedAt,
    at: own.at,
    clock: answer.clock || own.clock,
    outside: answer.outside || own.outside,
  };
}

/**
 * What each answer of a recorded run says for the live filter (#4361 row 6): its kind, its token (a
 * refusal's made here), whether it is not the one the page holds, and the mark it earned. A read that
 * cost more than a turn is `poll`: a commit never runs it (RFC live-client §8). `expiresAfter` says
 * whether something a read used (a grant) expires after `at`, which makes it a read of the clock.
 */
export async function judgeReadAnswers(
  reads: readonly TogetherRead[],
  answers: readonly TogetherAnswer[],
  records: ReadonlyMap<string, ReadRecord>,
  rows: ReadonlyMap<string, number>,
  at: string,
  checkedAt: CheckedAt,
  judge: { readonly turnRows: number; expiresAfter(tables: TableSet, at: string): boolean },
): Promise<WatchedCheck[]> {
  const have = new Map(reads.map((r) => [r.id, r.have]));
  const checked: WatchedCheck[] = [];
  for (const answer of answers) {
    const record = records.get(answer.id) ?? emptyRecord();
    const cost = rows.get(answer.id) ?? 0;
    const base = { id: answer.id, tables: record.tables, checkedAt, at, rows: cost, shown: rowsShown(answer) };
    if ('later' in answer) {
      checked.push({ ...base, kind: 'later', token: null, changed: false, mark: null, clock: false, outside: false });
      continue;
    }
    let kind: AnswerKind;
    let token: string | null = null;
    if ('alone' in answer) kind = 'alone';
    else if ('error' in answer) {
      const failure = toWireFailure(answer.error);
      if (answer.error instanceof OutsideStopped) kind = 'stopped';
      else if (isRefusalCode(failure.code)) {
        kind = 'refusal';
        token = await answerToken(refusalText(failure.code!, failure.message));
      } else kind = 'failure';
    } else {
      kind = 'answer';
      token = answer.token;
    }
    if ((kind === 'answer' || kind === 'refusal') && !record.clock && judge.expiresAfter(record.tables, at)) record.clock = true;
    const mark = cost > judge.turnRows ? 'poll' : markOf(kind, record);
    checked.push({
      ...base,
      kind,
      token,
      changed: token !== null && token !== have.get(answer.id),
      mark,
      clock: record.clock,
      outside: record.outside || kind === 'stopped',
    });
  }
  return checked;
}

/**
 * A signal socket as a message and a pass see it: a host's own socket, or one another part of the host
 * holds (a facet's supervisor), whose frames, state and close go back to it.
 */
export interface SignalSocket {
  /** Its state, or null when it holds none (the caller then closes it). */
  state(): SocketState | null;
  /** Which tables each watch's last run read. In memory: a sleep forgets it. */
  tables(): Map<string, TableSet>;
  /** Send frames, then keep the state: a pass cut off before this is done again. */
  send(frames: readonly ScopeSignal[], state: SocketState): void;
  close(code: number, reason: string): void;
}

/** How a watched read is run: rolled back, recorded, as its socket's person. */
export interface ReadSignalRun {
  /** Stop a read before it reaches outside the scope, as a pass on a commit does. */
  readonly stopOutside: boolean;
  /** Hold `ctx.now()` at the clock of the answer the page holds. */
  readonly clock?: string;
  /** Run each read's check alone, not the read (row 7). */
  readonly checkOnly?: boolean;
}

/** What a host gives a `ReadSignalSession`. */
export interface ReadSignalHost {
  /** Whether signals for reads are on here now. */
  on(): boolean;
  /** The scope refuses to be reached (it is not active): its sockets close, and pages poll. */
  refused(): boolean;
  /** The code now judging watches. A socket's watches judged by other code are all suspect. */
  version(): string | null;
  limits(): ReadSignalLimits;
  /** A read table a socket was opened with, by its hash; null when the host forgot it. */
  tableOf(hash: string): Promise<ReadTable | null>;
  /**
   * Run `reads` as `state`'s person, in one transaction rolled back and recorded for the live filter,
   * and judge each answer (`judgeReadAnswers`). Null when the run failed as a whole.
   */
  check(state: SocketState, reads: TogetherRead[], entitlements: Record<string, string>, run: ReadSignalRun): Promise<WatchedCheck[] | null>;
  /** Whether a read checked at `at` that read `tables` still holds without a run (`stillClean`). */
  clean(at: CheckedAt | null, tables: TableSet): boolean;
  /** Whether a read's answer depends on the person only through its declared check (row 7). */
  sharesAnswer(operation: string): boolean;
  /** The sockets the host holds itself: the ones a pass on a write, and an ask over HTTP, look at. */
  sockets(): SignalSocket[];
}

/** Reads one turn of a pass runs together, and what a turn is taken to cost (RFC §8: about 20 ms). */
const PASS_TURN_READS = 8;
const PASS_TURN_MS = 20;

/** Passes in a row whose runs failed as a whole before a session closes the sockets they were for with `poll`. */
const READ_PASS_FAILURES = 3;

/**
 * The signal sockets of one scope: a page's messages, the pass a write queues, and what an ask over
 * HTTP teaches them. One per scope, held by its host for as long as the host lives.
 */
export class ReadSignalSession {
  /** The answers just given over HTTP, so a `have` naming one costs no run. */
  readonly givenAnswers = new GivenAnswers();
  /** Rows each person's own asks cost this minute. */
  private readonly allowance = new Allowance(() => this.host.limits().personRowsPerMinute, () => this.host.limits().personRowsReadPerMinute);
  /** Commit to signal, over the last passes. */
  private readonly latency = new Latency();
  /** The shadow phase's counts (RFC §7): changes a poll found that no signal announced, and wrong notes. */
  private readonly shadow = { missed: 0, defects: 0 };
  /** The queued pass, or null. */
  private passTimer: unknown = null;
  /** When the first write no pass has looked at yet happened, in ms. */
  private firstUnsignalled: number | null = null;
  /** The rest after a costly pass, so passes take a tenth of the scope (RFC §8). */
  private passRest = 0;
  /**
   * Passes in a row in which a run failed as a whole. A pass whose runs all ran clears it; a close does not,
   * so a socket reopened on a scope still failing is closed after its first failed pass.
   */
  private failedPasses = 0;
  /** Messages and passes, one at a time: each reads a socket's state and writes it back. */
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly host: ReadSignalHost) {}

  /**
   * Every write the scope commits lands here, its own and the platform's: a role, a projected grant, an
   * erasure. A pass is queued behind it, so the writer never waits.
   */
  noteWrite(): void {
    if (!this.host.on()) return;
    if (this.passTimer !== null) {
      this.firstUnsignalled ??= Date.now();
      return;
    }
    if (this.host.sockets().length === 0) return;
    this.firstUnsignalled ??= Date.now();
    this.schedulePass(this.passDelay());
  }

  /** The wait before the next pass. */
  passDelay(): number {
    return Math.max(this.host.limits().passEveryMs, this.passRest);
  }

  /** Queue one pass, unless one is queued. Commits before it share it. */
  schedulePass(delay: number): void {
    if (this.passTimer !== null) return;
    this.passTimer = setTimeout(() => {
      this.passTimer = null;
      this.work(() => this.pass()).catch((err) => console.error('substrat: read signals pass failed', err));
    }, delay);
  }

  /** Drop a queued pass: the host is going away. */
  stop(): void {
    if (this.passTimer !== null) clearTimeout(this.passTimer);
    this.passTimer = null;
  }

  /** Run `fn` after every message and pass before it. */
  work(fn: () => Promise<void>): Promise<void> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** May `principal` still ask this minute (their own asks: new watches, and a `have` that needs a run)? */
  mayAsk(principal: PrincipalId): boolean {
    return this.allowance.open(principal, Date.now());
  }

  /** Charge an ask to its person: the rows its answers show, and the rows the host counted the runs looking at. */
  charge(principal: PrincipalId, shown: number, read: number): void {
    this.allowance.charge(principal, shown, read, Date.now());
  }

  /** A message on a socket the host holds itself: read it, apply it, and queue a pass when one is due. */
  async message(sock: SignalSocket, message: string | ArrayBuffer): Promise<void> {
    const signal = this.read(message);
    if ('code' in signal) return sock.close(signal.code, signal.reason);
    await this.work(async () => {
      if (await this.apply(sock, signal)) this.schedulePass(this.passDelay());
    });
  }

  /** A signal message read, or the close it earns. */
  read(message: string | ArrayBuffer): PageSignal | { code: number; reason: string } {
    if (typeof message !== 'string' || message.length > this.host.limits().messageBytes) {
      return { code: 1009, reason: 'a signal message is JSON text of at most 32 kB' };
    }
    let signal: PageSignal;
    try {
      signal = pageSignalSchema.parse(JSON.parse(message));
    } catch {
      return { code: 1007, reason: 'an unreadable signal message' };
    }
    if (signal.v !== READ_SIGNALS_VERSION) {
      return { code: READ_SIGNAL_CLOSE.reload, reason: `this app speaks v${READ_SIGNALS_VERSION}; reload when you can` };
    }
    return signal;
  }

  /** Apply a page's message to its socket. Answers whether a pass is due. */
  async apply(sock: SignalSocket, signal: PageSignal): Promise<boolean> {
    const state = sock.state();
    if (!state) return (sock.close(READ_SIGNAL_CLOSE.again, 'this socket holds no state; open another'), false);
    if (!this.host.on()) return (sock.close(READ_SIGNAL_CLOSE.poll, 'signals for reads are off on this scope; poll instead'), false);
    if (this.host.refused()) return (sock.close(READ_SIGNAL_CLOSE.poll, 'this scope is not active; poll instead'), false);
    if (Date.now() - state.opened >= this.host.limits().lifeMs) return (await this.closeAtEnd(sock, state), false);
    const table = await this.host.tableOf(state.table);
    if (!table) return (sock.close(READ_SIGNAL_CLOSE.again, 'this socket’s reads are forgotten; open another'), false);
    const tables = sock.tables();
    for (const id of [...(signal.unwatch ?? []), ...(signal.watch ?? []).map((w) => w.id)]) tables.delete(id);
    const { run, polled } = applyWatches(state, signal, table, this.host.limits());
    const out = { watching: polled.map((id) => ({ id, live: 'poll' as LiveMark })), stale: [] as string[] };
    let pass = false;

    // A new watch is run now, as if the page had asked, with the clock as it is: an outside reach is allowed.
    if (run.length > 0 && this.allowance.open(state.principal, Date.now())) {
      const checked = await this.runWatches(state, table, run, { stopOutside: false });
      for (const check of checked ?? []) {
        this.allowance.charge(state.principal, check.shown, check.rows, Date.now());
        this.applyCheck(run[Number(check.id)]!, check, tables, out);
      }
    }
    if (run.some((w) => w.at === null)) pass = true;

    for (const named of signal.have ?? []) {
      const watch = state.watches.find((w) => w.id === named.id);
      if (!watch) continue;
      watch.have = named.token;
      delete watch.owed;
      const given = this.givenAnswers.recall(state.principal, named.token, readKeyOf(watch.operation, watch.input, watch.pages));
      if (given) {
        const before = watch.mark;
        watch.seen = named.token;
        watch.mark = given.mark;
        watch.at = given.checkedAt;
        watch.clock = given.clock;
        watch.outside = given.outside;
        watch.usesClock = given.usesClock;
        tables.set(watch.id, given.tables);
        if (given.mark !== before) out.watching.push({ id: watch.id, live: given.mark });
        if (commitMayRun(watch, false) && !this.watchClean(watch, tables)) pass = true;
      } else if (watch.seen !== named.token) {
        // Not an answer the scope remembers: checked at none, so the next pass runs it.
        watch.at = null;
        pass = true;
      } else if (commitMayRun(watch, false) && !this.watchClean(watch, tables)) {
        // The answer the scope last saw, with a commit since that no pass ran while the page owed
        // the read (#4577): run it now, or the page holds an old answer until the next commit.
        pass = true;
      }
    }
    sock.send(framesOf(out.watching, out.stale), state);
    return pass;
  }

  /** Whether a watch still holds without a run: the notes, or after a sleep an unmoved revision. */
  private watchClean(watch: WatchState, tables: ReadonlyMap<string, TableSet>): boolean {
    return this.host.clean(watch.at, tables.get(watch.id) ?? EVERY_TABLE);
  }

  /** Run watches as the socket's person, rolled back. Null when the run failed as a whole. */
  async runWatches(state: SocketState, table: ReadTable, watches: readonly WatchState[], watch: ReadSignalRun): Promise<WatchedCheck[] | null> {
    // A check is made once, whatever the pages. Its refusal is compared with the one the page holds.
    const reads: TogetherRead[] = watches.map((w, i) => ({
      id: String(i),
      operation: w.operation,
      ...(w.input === undefined ? {} : { input: w.input }),
      ...(w.pages === undefined || watch.checkOnly ? {} : { pages: w.pages }),
      ...(w.have === null ? {} : { have: w.have }),
    }));
    const entitlements: Record<string, string> = {};
    for (const w of watches) {
      const key = table[w.operation]?.entitlement;
      if (key !== undefined) entitlements[w.operation] = key;
    }
    return this.host.check(state, reads, entitlements, watch);
  }

  /** Take one run into its watch: the mark, where it was checked, and the frames it owes the page. */
  private applyCheck(
    watch: WatchState,
    check: WatchedCheck,
    tables: Map<string, TableSet>,
    out: { watching: { id: string; live: LiveMark }[]; stale: string[] },
  ): void {
    if (check.kind === 'later' || check.mark === null) {
      watch.at = null;
      return;
    }
    const before = watch.mark;
    watch.mark = check.mark;
    watch.at = check.checkedAt;
    watch.seen = check.token;
    watch.outside = check.outside;
    watch.usesClock = check.clock;
    // The clock of the answer the page holds is known only when this run gave that answer.
    watch.clock = check.clock && !check.changed ? check.at : null;
    tables.set(watch.id, check.tables);
    if (check.mark !== before) out.watching.push({ id: watch.id, live: check.mark });
    // A `poll` read is asked for on the interval anyway: a signal would only add a request. A page that
    // has named no answer yet has an ask on its way, and says `have` when it comes. A page already told
    // owes the read, and is not told again until it names an answer (#4577).
    if (check.changed && check.mark !== 'poll' && watch.have !== null && !watch.owed) {
      out.stale.push(watch.id);
      watch.owed = true;
    }
  }

  /**
   * One pass (RFC §4, step 3) over the host's own sockets: the lifecycle first, then every watch a
   * commit may have changed, run as its person in turns of a few reads, the clock held where the page's
   * answer stood. A changed answer sends `stale`, a changed mark `watching`. One log line counts it.
   */
  async pass(): Promise<void> {
    const since = this.firstUnsignalled;
    this.firstUnsignalled = null;
    const sockets = this.host.sockets();
    if (sockets.length === 0) return;
    if (await this.passOver(sockets, since)) this.schedulePass(this.passDelay());
  }

  /**
   * The pass itself, over the host's sockets or the ones another part of it holds (#4361 row 9).
   * `since` is when the first write it looks at happened. Answers whether another pass is due.
   */
  async passOver(sockets: readonly SignalSocket[], since: number | null): Promise<boolean> {
    if (sockets.length === 0 || !this.host.on()) return false;
    if (this.host.refused()) {
      for (const sock of sockets) sock.close(READ_SIGNAL_CLOSE.poll, 'this scope is not active; poll instead');
      return false;
    }
    const limits = this.host.limits();
    const now = Date.now();
    const version = this.host.version();
    const count = {
      sockets: sockets.length, watches: 0, suspect: 0, ran: 0, shared: 0, stale: 0, watching: 0, later: 0, failed: 0, rows: 0,
    };
    type Item = { ws: SignalSocket; watch: WatchState; tables: Map<string, TableSet>; state: SocketState; table: ReadTable; clock?: string };
    type Out = { state: SocketState; watching: { id: string; live: LiveMark }[]; stale: string[] };
    const suspect: Item[] = [];
    const touched = new Map<SignalSocket, Out>();
    for (const ws of sockets) {
      const state = ws.state();
      if (!state) {
        ws.close(READ_SIGNAL_CLOSE.again, 'this socket holds no state; open another');
        continue;
      }
      if (now - state.opened >= limits.lifeMs) {
        await this.closeAtEnd(ws, state);
        continue;
      }
      const table = await this.host.tableOf(state.table);
      if (!table) {
        ws.close(READ_SIGNAL_CLOSE.again, 'this socket’s reads are forgotten; open another');
        continue;
      }
      const out: Out = { state, watching: [], stale: [] };
      // Other code makes every watch suspect, its mark included (RFC §4).
      const codeMoved = state.version !== version;
      if (codeMoved) {
        state.version = version;
        touched.set(ws, out);
      }
      const tables = ws.tables();
      for (const watch of state.watches) {
        count.watches++;
        if (!commitMayRun(watch, codeMoved)) continue;
        // Told `stale` and not re-read: a run would only say it again (#4577). New code still runs
        // it, for the mark.
        if (!codeMoved && (watch.owed || this.watchClean(watch, tables))) continue;
        count.suspect++;
        const clock = watch.usesClock && watch.clock !== null ? watch.clock : undefined;
        suspect.push({ ws, watch, tables, state, table, ...(clock === undefined ? {} : { clock }) });
        touched.set(ws, out);
      }
    }
    let again = false;
    const settle = (item: Item, check: WatchedCheck): void => {
      count.ran++;
      if (check.kind === 'later') {
        count.later++;
        again = true;
      }
      this.applyCheck(item.watch, check, item.tables, touched.get(item.ws)!);
    };
    /** Run items as their people, a few reads a turn, grouped by person and held clock. */
    const asTheirPeople = async (items: readonly Item[], checkOnly: boolean, each: (item: Item, check: WatchedCheck) => void) => {
      const groups = new Map<string, Item[]>();
      for (const item of items) {
        const key = [item.state.principal, item.state.table, item.state.email ?? '', item.clock ?? ''].join('\u0000');
        let group = groups.get(key);
        if (!group) groups.set(key, (group = []));
        group.push(item);
      }
      for (const group of groups.values()) {
        const { state, table, clock } = group[0]!;
        for (let i = 0; i < group.length; i += PASS_TURN_READS) {
          const turn = group.slice(i, i + PASS_TURN_READS);
          const checked = await this.runWatches(state, table, turn.map((item) => item.watch), {
            stopOutside: true,
            ...(clock === undefined ? {} : { clock }),
            ...(checkOnly ? { checkOnly } : {}),
          });
          if (!checked) {
            count.failed += turn.length;
            for (const item of turn) item.watch.at = null;
            again = true;
            continue;
          }
          for (const check of checked) {
            count.rows += check.rows;
            each(turn[Number(check.id)]!, check);
          }
        }
      }
    };
    // #4361 row 7 (RFC §8): a read whose answer depends on the person only through its declared check,
    // watched by two people or more with the same input and clock, is run once. Each person's check
    // is run alone, and every person it admits is given that one answer.
    const shares = new Map<string, Item[]>();
    for (const item of suspect) {
      const operation = item.watch.operation;
      if (!this.host.sharesAnswer(operation)) continue;
      const key = [readKeyOf(operation, item.watch.input, item.watch.pages), item.clock ?? ''].join('\u0000');
      let share = shares.get(key);
      if (!share) shares.set(key, (share = []));
      share.push(item);
    }
    const sharing = new Set<Item>();
    for (const [key, share] of shares) {
      if (new Set(share.map((item) => item.state.principal)).size < 2) shares.delete(key);
      else for (const item of share) sharing.add(item);
    }
    await asTheirPeople(suspect.filter((item) => !sharing.has(item)), false, settle);
    const admitted = new Map<Item, WatchedCheck>();
    await asTheirPeople([...sharing], true, (item, check) => {
      if (check.kind === 'answer') admitted.set(item, check);
      else settle(item, check);
    });
    for (const share of shares.values()) {
      const allowed = share.filter((item) => admitted.has(item));
      const first = allowed[0];
      if (first === undefined) continue;
      const [answer] = (await this.runWatches(first.state, first.table, [first.watch], {
        stopOutside: true,
        ...(first.clock === undefined ? {} : { clock: first.clock }),
      })) ?? [];
      if (answer === undefined) {
        count.failed += allowed.length;
        for (const item of allowed) item.watch.at = null;
        again = true;
        continue;
      }
      count.rows += answer.rows;
      // Only an answer is shared. A refusal may be this person's alone (a grant withdrawn since the
      // checks ran), so the others are run as themselves.
      if (answer.kind !== 'answer') {
        settle(first, answer);
        await asTheirPeople(allowed.slice(1), false, settle);
        continue;
      }
      for (const item of allowed) {
        if (item !== first) count.shared++;
        settle(item, sharedAnswer(answer, admitted.get(item)!, item.watch));
      }
    }
    for (const [ws, out] of touched) {
      ws.send(framesOf(out.watching, out.stale), out.state);
      count.stale += out.stale.length;
      count.watching += out.watching.length;
    }
    if (since !== null && count.stale > 0) this.latency.add(Date.now() - since);
    // A tenth of the scope (RFC §8): nine turns of rest for every turn this pass took.
    this.passRest = Math.ceil(count.rows / limits.turnRows) * PASS_TURN_MS * 9;
    // A failed run was a suspect one, so a line written has a socket to stamp it with.
    if (count.suspect > 0 || count.failed > 0) {
      const ms = this.latency.percentiles();
      signalLog(suspect[0]!.state, null).info(
        'substrat: read signals pass: {stale} stale of {suspect} suspect, {missed} missed, {defects} defects',
        {
          ...count, ...this.shadow,
          commitToSignalMsP50: ms?.p50 ?? null, commitToSignalMsP95: ms?.p95 ?? null, commitToSignalMsP99: ms?.p99 ?? null,
        },
      );
    }
    // A scope whose runs keep failing (its migrations failing closed) would pass every `passDelay` for as long
    // as a page stays open, and a socket closed at the end of its life is opened again at once: its pages poll.
    if (count.failed > 0) {
      if (++this.failedPasses >= READ_PASS_FAILURES) {
        for (const ws of touched.keys()) ws.close(READ_SIGNAL_CLOSE.poll, 'this scope could not check its reads; poll instead');
        return false;
      }
    } else if (count.ran > 0) this.failedPasses = 0;
    return again;
  }

  /**
   * A socket whose time is up (RFC §5, "a `full` read is checked too"): its reads the notes call
   * clean are run once more, and one that changed anyway is a defect in the notes, logged and counted.
   * Then it closes, and the page opens another.
   */
  private async closeAtEnd(ws: SignalSocket, state: SocketState): Promise<void> {
    const table = await this.host.tableOf(state.table);
    const tables = ws.tables();
    const clean = table ? state.watches.filter((w) => w.mark === 'full' && w.seen !== null && this.watchClean(w, tables)) : [];
    if (table && clean.length > 0) {
      for (const check of (await this.runWatches(state, table, clean, { stopOutside: true })) ?? []) {
        const watch = clean[Number(check.id)]!;
        if (check.token !== null && check.token !== watch.seen) {
          this.shadow.defects++;
          signalLog(state, watch.operation).error('substrat: read signals defect: a read the notes called clean changed', { ...this.shadow });
        }
      }
    }
    ws.close(READ_SIGNAL_CLOSE.again, 'this socket’s time is up; open another');
  }

  /**
   * After a person's own ask over HTTP: remember each answer for a `have`, and count a change the ask
   * found that a socket's notes called clean. That is the shadow phase's one number (RFC §7).
   */
  rememberGiven(principal: PrincipalId, reads: readonly TogetherRead[], checked: readonly WatchedCheck[]): void {
    const byId = new Map(reads.map((r) => [r.id, r]));
    const keys = new Map<string, string>();
    for (const check of checked) {
      const read = byId.get(check.id);
      if (!read || check.token === null || check.mark === null) continue;
      const key = readKeyOf(read.operation, read.input, read.pages);
      keys.set(key, check.token);
      this.givenAnswers.remember(principal, check.token, {
        key, mark: check.mark, checkedAt: check.checkedAt, clock: check.clock ? check.at : null,
        outside: check.outside, usesClock: check.clock, tables: check.tables,
      });
    }
    if (keys.size === 0) return;
    // After the passes and messages before it, so none writes an older state over it. Not awaited:
    // a pass waits on the host's queue for its runs.
    this.work(async () => this.clearOwed(principal, new Set(keys.keys()))).catch((err) => console.error('substrat: read signals could not clear an owed read', err));
    for (const sock of this.host.sockets()) {
      const state = sock.state();
      if (state?.principal !== principal) continue;
      const tables = sock.tables();
      for (const watch of state.watches) {
        const token = keys.get(readKeyOf(watch.operation, watch.input, watch.pages));
        if (token === undefined || watch.mark !== 'full' || watch.seen === null || token === watch.seen) continue;
        if (!this.watchClean(watch, tables)) continue;
        this.shadow.missed++;
        signalLog(state, watch.operation).error('substrat: read signals missed a change an ask found', { ...this.shadow });
      }
    }
  }

  /**
   * The person asked again for reads a socket of theirs owes (#4577): those watches are owed no more,
   * so the next commit runs them. A page names a changed answer with `have`, but an app on an older
   * client names none when the answer came back the same (a change undone before the re-read), and the
   * watch would stay silent until the socket's end. Another tab of the same person asking clears it
   * too, which costs at most one more `stale`. The host's own sockets only: one another part of the
   * host holds is cleared by the `have` the client sends.
   */
  private clearOwed(principal: PrincipalId, keys: ReadonlySet<string>): void {
    for (const sock of this.host.sockets()) {
      const state = sock.state();
      if (state?.principal !== principal) continue;
      let cleared = false;
      for (const watch of state.watches) {
        if (!watch.owed || !keys.has(readKeyOf(watch.operation, watch.input, watch.pages))) continue;
        delete watch.owed;
        cleared = true;
      }
      if (cleared) sock.send([], state);
    }
  }
}

/**
 * #4575: where a read-signal line goes. It is a `ctx.log` line (`ModuleLogLine`), stamped with the
 * tenant and scope the socket's state holds, which the scope set from the verified request that opened
 * it, never from anything the page says. It runs for no invocation and no person: the platform wrote it.
 */
function signalLog(state: Pick<SocketState, 'tenantId' | 'scopeId'>, operation: string | null): ModuleLog {
  return moduleLog({ tenantId: state.tenantId, scopeId: state.scopeId, operation, invocationId: () => null, principalKind: 'system' });
}

/** A read being recorded for the live filter (#4361 row 6): its record, and whether an outside reach stops it. */
export interface ReadRecorder {
  readonly record: ReadRecord;
  readonly stop: boolean;
}

/** What a recorded run's context calls where a value comes from outside the scope: marked, and in a pass stopped. */
export function outsideGate(recorder: ReadRecorder): (what: string) => void {
  return (what) => {
    recorder.record.outside = true;
    if (recorder.stop) throw new OutsideStopped(what);
  };
}

/**
 * The context members whose value can come from outside the scope's database (RFC live-client §5): a
 * store proof, a sealed secret, a job and an attachment's stored bytes, and `canAssign` when roles are
 * read from somewhere the host does not see written (`directory`). Each is marked as it is called. The
 * check and the entitlements are marked deeper by a host that reads them from outside, since the same
 * call reads the scope's own tables elsewhere.
 */
export function markOutsideMembers(ctx: OperationContext, outside: (what: string) => void, directory: () => boolean): void {
  const wrap = <F extends (...args: never[]) => unknown>(fn: F, what: string): F =>
    ((...args: Parameters<F>) => {
      outside(what);
      return fn(...args);
    }) as F;
  const mutable = ctx as { -readonly [K in keyof OperationContext]: OperationContext[K] };
  mutable.storeProof = wrap(ctx.storeProof, 'a store proof');
  mutable.sealToConnection = wrap(ctx.sealToConnection, 'a sealed secret');
  const canAssign = ctx.canAssign;
  mutable.canAssign = (roleKey) => {
    if (directory()) outside('the directory');
    return canAssign(roleKey);
  };
  for (const [key, what] of [['jobs', 'a job'], ['attachments', 'an attachment']] as const) {
    const verbs = ctx[key] as unknown as Record<string, unknown>;
    const gated: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(verbs)) {
      gated[name] = typeof value === 'function' ? wrap(value as (...args: never[]) => unknown, what) : value;
    }
    (mutable as Record<string, unknown>)[key] = gated;
  }
}

/**
 * The page's end of a signal socket, as a runtime with no socket object of its own hands it over (the
 * node host, #4591): text out, and a close with its code.
 */
export interface ReadSignalPeer {
  send(text: string): void;
  close(code: number, reason: string): void;
}

/** The host's end, for the runtime to feed: each message the page sends, and the page going away. */
export interface ReadSignalChannel {
  message(text: string): void;
  closed(): void;
}

/**
 * A signal socket a host accepted where the runtime upgrades the connection itself (`watchReads` on the
 * node host): the runtime completes the upgrade and attaches the page's end. A refusal is a `Response`,
 * as on every host.
 */
export interface AcceptedReadSignals {
  readonly accepted: 'read-signals';
  attach(peer: ReadSignalPeer): ReadSignalChannel;
}

export function isAcceptedReadSignals(value: unknown): value is AcceptedReadSignals {
  return value !== null && typeof value === 'object' && (value as { accepted?: unknown }).accepted === 'read-signals' &&
    typeof (value as { attach?: unknown }).attach === 'function';
}
