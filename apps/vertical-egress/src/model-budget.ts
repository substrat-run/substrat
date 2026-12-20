/**
 * D-101: the model gate's daily budget per `(tenant, app)`, with the checks that come before it. One
 * Durable Object per pair (`idFromName('<tenant>/<app>')`) answers, before a call reaches the provider,
 * in this order:
 *
 * 1. the scope on record as the app's, active, in an active tenant (`ModelGateCalls.scope`, kept
 *    `SCOPE_RECHECK_MS`, D-77's five minutes; a refusal is kept `REFUSAL_RECHECK_MS`);
 * 2. its jurisdiction served by the model (K-84: `eu` and `us` are refused until a row serves them);
 * 3. its payer's serving hold (D-88: a held team's apps make no model call);
 * 4. the day's bytes: what was spent and what calls still running reserved, against the day's figure
 *    (`ModelGateCalls.budget`, kept at most 5 minutes and never past a raise's end; the standing
 *    figure read beside the raise after it; the exit's default when none was ever read, never no
 *    limit).
 *
 * An admitted call reserves its bytes, which are exactly what it is counted and priced in, and gets a
 * hold and its line's price. The price is the bytes' exact cost added to what the pair's earlier lines of
 * the model left uncharged (`listCostCarried`), in whole millionths of a dollar rounded down, and the
 * rest is carried in this object to the next line, so the lines D-88's ceiling and the bill sum cost
 * what their bytes cost together, however small each is. Its settle turns the reserve into what it
 * spent and gives back the rest, once; a call that spent nothing gives back its price too
 * (`uncarriedListCost`), since its line is never recorded. A hold not
 * settled within `HOLD_TTL_MS` (a gate isolate that died) returns its reserve at the next admit, not
 * by an alarm (D-79). A new UTC day starts from zero and drops the last day's holds. All
 * time is the object's own clock, never the caller's, and the day never moves backwards.
 *
 * The day's counters are read and written in one serialized step per call, with no outbound call
 * inside it, so parallel calls cannot both pass the last byte; each step asks for all its writes in
 * one turn, which the object commits together.
 *
 * A settle may carry the call's ledger line when the gate could not record it. The object keeps it
 * under its request id (so a line sent twice is kept once), at most `OUTBOX_MAX` lines, and offers up
 * to `FLUSH_BATCH` of them to the control plane at each admit, beside its answer: a line recorded or
 * refused leaves, one that fails or takes longer than `RECORD_TIMEOUT_MS` stays. A line it has no
 * room for is logged whole. A kept line is due work in D-79's sense (a call that is not billed until
 * traffic that may never come), so while any is kept the object holds one alarm, which flushes too: first
 * `ALARM_FIRST_MS` after the outbox fills, then doubling while the control plane takes nothing, up
 * to `ALARM_MAX_MS`, and back to the first after a flush that recorded something. The alarm is
 * cleared when the outbox empties, so a pair at rest has none and costs nothing.
 *
 * Addressed by `fetch`, not RPC, so this file imports nothing from `cloudflare:workers` and the node
 * suites reach it.
 */
import {
  modelGateDailyBytes,
  modelBudgetFigure,
  modelGateRecordAnswer,
  modelGateScope,
  PROBLEM_CONTENT_TYPE,
  problemForStatus,
  type EmbedRefusal,
  type ModelBudgetFigure,
  type ModelGateCallsBinding,
  type ModelGateScope,
  type ModelUsageLine,
} from '@substrat-run/contracts';
import {
  listCostCarried,
  servesJurisdiction,
  uncarriedListCost,
  type CarriedLineCost,
  type EmbeddingCatalogEntry,
  type UnitCostCarry,
  type UnitRate,
} from '@substrat-run/model-providers';
import { secondsToUtcMidnight, utcDay } from './public-read-budget.js';

/** How long the directory's word on a scope is kept: D-77's five minutes, the bound on a hold or a suspension reaching the gate. */
export const SCOPE_RECHECK_MS = 5 * 60_000;
/** How long a refusal is kept: short, so a scope just made is admitted soon, and long enough that a refused caller is not a directory read a call. */
export const REFUSAL_RECHECK_MS = 60_000;
/** How long a kept answer still serves when the directory cannot be read again; past it, a call is `unavailable`. */
export const SCOPE_STALE_MS = 2 * SCOPE_RECHECK_MS;
/** How long a daily figure is kept (D-77's five-minute propagation bound). */
export const FIGURE_RECHECK_MS = 5 * 60_000;
/** How long an admitted call holds its reserve without a settle before the reserve returns. */
export const HOLD_TTL_MS = 5 * 60_000;
/** The most lines the object keeps for the control plane. */
export const OUTBOX_MAX = 1_000;
/** The most kept lines offered to the control plane at one admit. */
export const FLUSH_BATCH = 20;
/** How long a record may take before it counts as failed: well inside the ~30 s `waitUntil` gives the gate's work after its answer. */
export const RECORD_TIMEOUT_MS = 10_000;
/** When the alarm first flushes a filled outbox, and the most it waits between flushes that record nothing. */
export const ALARM_FIRST_MS = 60_000;
export const ALARM_MAX_MS = 60 * 60_000;

/** What the gate asks before one call. */
export interface AdmitAsk {
  readonly tenantId: string;
  readonly app: string;
  readonly scopeId: string;
  readonly model: EmbeddingCatalogEntry;
  /** The rate the call is priced at, the one `embeddingModel` resolved for `model`. */
  readonly rate: UnitRate;
  readonly reserve: number;
}

/** A ledger line the gate could not record, under the call's request id. */
export interface UnrecordedLine {
  readonly requestId: string;
  readonly line: ModelUsageLine;
}

type BudgetRefusalCode = 'not-on-record' | 'jurisdiction' | 'held' | 'budget' | 'unavailable';
/** Admitted with a hold and the price of the call's line, or refused. */
export type AdmitVerdict =
  | { readonly ok: true; readonly hold: string; readonly day: string; readonly listUsd: string }
  | Extract<EmbedRefusal, { code: BudgetRefusalCode }>;

export interface ModelBudgetEnv {
  MODEL_GATE_CALLS?: ModelGateCallsBinding;
  /** The bytes a `(tenant, app)` may send a day when the directory holds no figure (`modelGateDailyBytes`, which the control plane reads too). */
  MODEL_GATE_DAILY_BYTES?: string;
}

interface Day {
  readonly day: string;
  readonly spent: number;
  readonly reserved: number;
}
interface Hold {
  readonly day: string;
  readonly reserve: number;
  readonly at: number;
  /** The model the call was priced for, and its line's price, which a settle of nothing takes back. */
  readonly model: string;
  readonly priced: CarriedLineCost;
}
interface Kept<T> {
  readonly value: T;
  readonly at: number;
}

const DAY = 'day';
const HOLD = 'hold:';
const SCOPE = 'scope:';
const FIGURE = 'figure';
/** What the pair's lines of one model have not charged yet (`UnitCostCarry`), under `CARRY` and the model's id. */
const CARRY = 'carry:';
const LINE = 'line:';
/** How many lines are kept under `LINE`, so a settle checks the bound without listing them. */
const OUTBOX = 'outbox';
/** How long the alarm last waited, while one is set for kept lines. */
const RETRY = 'retry';
/** The longest request id a kept line may carry, as the control plane takes it. */
const REQUEST_ID_MAX = 128;

const unavailable = (detail: string): AdmitVerdict => ({ ok: false, status: 503, code: 'unavailable', detail });

const log = (event: string, detail: Record<string, unknown>): void => {
  console.error(JSON.stringify({ event, ...detail }));
};

/** The day's figure at `at`: a raise before its end, else the standing figure, else `fallback`. */
const limitOf = (figure: ModelBudgetFigure | undefined, at: string, fallback: number): number =>
  figure?.raise && figure.raise.until > at ? figure.raise.bytesPerDay : (figure?.standingBytes ?? fallback);

/** A whole number of bytes from a call's body, or 0. */
const wholeBytes = (raw: unknown): number => (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : 0);

/** Whether `kept` was written in the `ttl` before `now`: never one written after it, by a clock that has since gone back. */
const within = (kept: Kept<unknown> | undefined, now: number, ttl: number): kept is Kept<never> =>
  kept !== undefined && now >= kept.at && now - kept.at < ttl;

/**
 * Offer one line to the control plane, failing after `RECORD_TIMEOUT_MS`. A record that lands after
 * the timeout is harmless: the ledger writes a request id once.
 */
export function recordWithin(calls: ModelGateCallsBinding, line: ModelUsageLine, requestId: string): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the control plane did not answer within ${RECORD_TIMEOUT_MS} ms`)), RECORD_TIMEOUT_MS);
  });
  // Called on the stub itself: any property of a service binding's method, `bind` included, is another remote name.
  return Promise.race([calls.record(line, requestId), late]).finally(() => clearTimeout(timer));
}

/** A line a settle carries, or undefined. */
function unrecordedOf(raw: unknown): UnrecordedLine | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { requestId, line } = raw as Record<string, unknown>;
  if (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > REQUEST_ID_MAX) return undefined;
  if (typeof line !== 'object' || line === null) return undefined;
  return { requestId, line: line as ModelUsageLine };
}

export class ModelBudget {
  /** The tail of the serialized steps: each waits for the one before it. */
  private tail: Promise<unknown> = Promise.resolve();
  /** Whether kept lines are being offered to the control plane now. */
  private flushing = false;

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: ModelBudgetEnv,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (request.method === 'POST' && body !== null && path === '/admit') return Response.json(await this.admit(body as unknown as AdmitAsk));
    if (request.method === 'POST' && body !== null && path === '/settle') {
      await this.serial(() => this.settle(body['hold'], wholeBytes(body['spent']), unrecordedOf(body['unrecorded'])));
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify(problemForStatus(404, 'a model budget answers POST /admit and POST /settle')), {
      status: 404,
      headers: { 'content-type': PROBLEM_CONTENT_TYPE },
    });
  }

  /** Run `step` after every step before it, whether that one succeeded or not. */
  private serial<T>(step: () => Promise<T>): Promise<T> {
    const run = this.tail.then(step, step);
    this.tail = run.catch(() => undefined);
    return run;
  }

  private async admit(ask: AdmitAsk): Promise<AdmitVerdict> {
    const calls = this.env.MODEL_GATE_CALLS;
    if (!calls) return unavailable('the gate cannot ask the control plane about the scope, so no call is made (D-101)');
    // Kept lines go to the control plane beside the answer.
    this.state.waitUntil(this.flush(calls));
    const now = Date.now();
    const at = new Date(now).toISOString();
    const scope = await this.scopeOf(calls, ask, now);
    if (scope === null) return unavailable('the scope could not be checked with the control plane, so no call is made; try again (D-101)');
    if (!scope.ok) return { ok: false, status: 403, code: 'not-on-record', detail: scope.detail };
    const served = servesJurisdiction(ask.model, scope.jurisdiction);
    if (!served.ok) return { ok: false, status: 403, code: 'jurisdiction', detail: served.detail };
    if (scope.heldUntil !== null && scope.heldUntil > at) {
      return {
        ok: false,
        status: 403,
        code: 'held',
        detail: `the team's apps are held from serving until ${scope.heldUntil}, so they make no model call (D-88)`,
      };
    }
    const limit = limitOf(await this.figureOf(calls, ask, now, at), at, modelGateDailyBytes(this.env));
    const reserve = wholeBytes(ask.reserve);
    return this.serial(() => this.reserve(ask, reserve, limit));
  }

  /**
   * The directory's word on the scope: an answer kept `SCOPE_RECHECK_MS`, a refusal `REFUSAL_RECHECK_MS`;
   * when it cannot be read again, what was kept serves until `SCOPE_STALE_MS`; null past that, or when never read.
   */
  private async scopeOf(calls: ModelGateCallsBinding, ask: AdmitAsk, now: number): Promise<ModelGateScope | null> {
    const key = `${SCOPE}${ask.scopeId}`;
    const kept = await this.state.storage.get<Kept<ModelGateScope>>(key);
    if (kept && within(kept, now, kept.value.ok ? SCOPE_RECHECK_MS : REFUSAL_RECHECK_MS)) return kept.value;
    try {
      const value = modelGateScope.parse(await calls.scope({ tenantId: ask.tenantId, scopeId: ask.scopeId, app: ask.app } as never));
      await this.state.storage.put(key, { value, at: now } satisfies Kept<ModelGateScope>);
      return value;
    } catch {
      return within(kept, now, SCOPE_STALE_MS) ? kept.value : null;
    }
  }

  /**
   * The day's figures: kept 5 minutes, and read again at once when they carry a raise that has ended.
   * A failed read keeps what was read last, whose raise `limitOf` never applies past its end.
   */
  private async figureOf(calls: ModelGateCallsBinding, ask: AdmitAsk, now: number, at: string): Promise<ModelBudgetFigure | undefined> {
    const kept = await this.state.storage.get<Kept<ModelBudgetFigure>>(FIGURE);
    const ended = kept?.value.raise != null && kept.value.raise.until <= at;
    if (kept && !ended && within(kept, now, FIGURE_RECHECK_MS)) return kept.value;
    try {
      const value = modelBudgetFigure.parse(await calls.budget(ask.tenantId as never, ask.app));
      await this.state.storage.put(FIGURE, { value, at: now } satisfies Kept<ModelBudgetFigure>);
      return value;
    } catch {
      return kept?.value;
    }
  }

  /**
   * Reserve `reserve` bytes of today's `limit` and price them, carrying what is under a millionth of a
   * dollar, or refuse. One serialized step: no outbound call in it.
   */
  private async reserve(ask: AdmitAsk, reserve: number, limit: number): Promise<AdmitVerdict> {
    const { app } = ask;
    const now = Date.now();
    const stored = await this.state.storage.get<Day>(DAY);
    const holds = await this.state.storage.list<Hold>({ prefix: HOLD });
    // The day never moves backwards: a clock behind the stored day counts on that day.
    const clockDay = utcDay(new Date(now));
    const today = stored !== undefined && stored.day > clockDay ? stored.day : clockDay;
    let reserved = stored?.day === today ? stored.reserved : 0;
    const spent = stored?.day === today ? stored.spent : 0;
    // The last day's holds go with its counts, and a hold past its time returns its reserve.
    const gone: string[] = [];
    for (const [key, hold] of holds) {
      if (hold.day !== today) gone.push(key);
      else if (now - hold.at >= HOLD_TTL_MS) {
        gone.push(key);
        reserved = Math.max(0, reserved - hold.reserve);
      }
    }
    const drop = () => (gone.length > 0 ? this.state.storage.delete(gone) : undefined);
    if (spent + reserved + reserve > limit) {
      if (gone.length > 0 || stored?.day !== today) await Promise.all([drop(), this.state.storage.put({ [DAY]: { day: today, spent, reserved } satisfies Day })]);
      const retryAfter = secondsToUtcMidnight(new Date(now));
      return {
        ok: false,
        status: 429,
        code: 'budget',
        detail:
          `the embeddings of '${app}' for this tenant have used today's budget: ${spent + reserved} of ${limit} bytes ` +
          `(calls still running count at what they reserved), and this call sends ${reserve}. It opens again at 00:00 UTC, ` +
          `in ${retryAfter} seconds (D-101).`,
        retryAfter,
      };
    }
    const hold = crypto.randomUUID();
    const carryKey = `${CARRY}${ask.model.id}`;
    const priced = listCostCarried(ask.rate, reserve, await this.state.storage.get<UnitCostCarry>(carryKey));
    await Promise.all([
      drop(),
      this.state.storage.put({
        [DAY]: { day: today, spent, reserved: reserved + reserve } satisfies Day,
        [`${HOLD}${hold}`]: { day: today, reserve, at: now, model: ask.model.id, priced: priced.line } satisfies Hold,
        [carryKey]: priced.carried,
      }),
    ]);
    return { ok: true, hold, day: today, listUsd: priced.line.listUsd };
  }

  /**
   * Settle a hold this object handed out, once: the reserve leaves, and what was spent of it stays.
   * A line the gate could not record is kept whether or not its hold is still here: the call happened.
   */
  private async settle(hold: unknown, spent: number, unrecorded: UnrecordedLine | undefined): Promise<void> {
    const holdKey = typeof hold === 'string' ? `${HOLD}${hold}` : undefined;
    const held = holdKey === undefined ? undefined : await this.state.storage.get<Hold>(holdKey);
    const day = held === undefined ? undefined : await this.state.storage.get<Day>(DAY);
    // A call that spent nothing records no line, so the price it took from the carry goes back.
    const carryKey = held !== undefined && spent === 0 ? `${CARRY}${held.model}` : undefined;
    const carried = carryKey === undefined ? undefined : await this.state.storage.get<UnitCostCarry>(carryKey);
    const lineKey = unrecorded === undefined ? undefined : `${LINE}${unrecorded.requestId}`;
    const known = lineKey === undefined ? false : (await this.state.storage.get(lineKey)) !== undefined;
    const kept = lineKey === undefined || known ? 0 : ((await this.state.storage.get<number>(OUTBOX)) ?? 0);
    const alarm = lineKey === undefined || known ? null : await this.state.storage.getAlarm();

    const puts: Record<string, unknown> = {};
    if (held !== undefined && day?.day === held.day) {
      puts[DAY] = { day: day.day, spent: day.spent + Math.min(spent, held.reserve), reserved: Math.max(0, day.reserved - held.reserve) } satisfies Day;
    }
    if (carryKey !== undefined && held !== undefined) puts[carryKey] = uncarriedListCost(held.priced, carried);
    let due = false;
    if (lineKey !== undefined && unrecorded !== undefined && !known) {
      if (kept >= OUTBOX_MAX) log('model-budget.outbox-full', { requestId: unrecorded.requestId, line: unrecorded.line });
      else {
        puts[lineKey] = unrecorded;
        puts[OUTBOX] = kept + 1;
        if (alarm === null) {
          puts[RETRY] = ALARM_FIRST_MS;
          due = true;
        }
      }
    }
    // One turn: the hold leaves with the counts it settles, the line it brought and the alarm that line makes due.
    await Promise.all([
      held !== undefined && holdKey !== undefined ? this.state.storage.delete(holdKey) : undefined,
      Object.keys(puts).length > 0 ? this.state.storage.put(puts) : undefined,
      due ? this.state.storage.setAlarm(Date.now() + ALARM_FIRST_MS) : undefined,
    ]);
  }

  /** D-79: the kept lines' due work. Flush, then wait again only while lines are kept. Never throws. */
  async alarm(): Promise<void> {
    const calls = this.env.MODEL_GATE_CALLS;
    const flushed = calls ? await this.flush(calls) : 'idle';
    await this.serial(async () => {
      const kept = (await this.state.storage.get<number>(OUTBOX)) ?? 0;
      if (kept === 0) {
        await Promise.all([this.state.storage.delete(RETRY), this.state.storage.deleteAlarm()]);
        return;
      }
      const last = (await this.state.storage.get<number>(RETRY)) ?? ALARM_FIRST_MS;
      const wait = flushed === 'recorded' ? ALARM_FIRST_MS : Math.min(2 * last, ALARM_MAX_MS);
      await Promise.all([this.state.storage.put({ [RETRY]: wait }), this.state.storage.setAlarm(Date.now() + wait)]);
    }).catch((e: unknown) => log('model-budget.alarm-failed', { error: e instanceof Error ? e.message : String(e) }));
  }

  /**
   * Offer up to `FLUSH_BATCH` kept lines to the control plane; drop those it recorded or refused, and
   * the alarm with the last of them. Says whether it took any line off, took none, or was already running.
   * Never throws.
   */
  private async flush(calls: ModelGateCallsBinding): Promise<'recorded' | 'idle' | 'running'> {
    if (this.flushing) return 'running';
    this.flushing = true;
    try {
      if (!((await this.state.storage.get<number>(OUTBOX)) ?? 0)) return 'idle';
      const pending = await this.state.storage.list<UnrecordedLine>({ prefix: LINE, limit: FLUSH_BATCH });
      const done: string[] = [];
      for (const [key, { requestId, line }] of pending) {
        let answer;
        try {
          answer = modelGateRecordAnswer.parse(await recordWithin(calls, line, requestId));
        } catch {
          // The control plane is not taking lines now: the rest wait for the next admit or the alarm.
          break;
        }
        if (!answer.ok) log('model-budget.record-refused', { requestId, detail: answer.detail, line });
        done.push(key);
      }
      if (done.length === 0) return 'idle';
      await this.serial(async () => {
        const left = Math.max(0, ((await this.state.storage.get<number>(OUTBOX)) ?? 0) - done.length);
        // An empty outbox leaves no alarm and no wait behind it: a pair at rest costs nothing.
        await Promise.all([
          this.state.storage.delete(left === 0 ? [...done, RETRY] : done),
          this.state.storage.put({ [OUTBOX]: left }),
          left === 0 ? this.state.storage.deleteAlarm() : undefined,
        ]);
      });
      return 'recorded';
    } catch (e) {
      log('model-budget.flush-failed', { error: e instanceof Error ? e.message : String(e) });
      return 'idle';
    } finally {
      this.flushing = false;
    }
  }
}

/** The object that holds one `(tenant, app)`'s budget: the only place its name is built. */
const budgetOf = (ns: DurableObjectNamespace, tenantId: string, app: string) => ns.get(ns.idFromName(`${tenantId}/${app}`));

/**
 * Ask a `(tenant, app)`'s budget object to admit one call. An object that cannot be reached, or
 * answers no verdict, is `unavailable`: never a spent budget, never an admission.
 */
export async function admitEmbed(ns: DurableObjectNamespace, ask: AdmitAsk): Promise<AdmitVerdict> {
  try {
    const res = await budgetOf(ns, ask.tenantId, ask.app).fetch('https://model-budget/admit', { method: 'POST', body: JSON.stringify(ask) });
    if (!res.ok) throw new Error(`the budget answered ${res.status}`);
    const verdict = (await res.json()) as AdmitVerdict;
    if (verdict.ok ? typeof verdict.hold !== 'string' || typeof verdict.listUsd !== 'string' : typeof verdict.code !== 'string') {
      throw new Error('the budget answered no verdict');
    }
    return verdict;
  } catch {
    return unavailable('the budget the call is counted against could not be reached, so no call is made; try again (D-101)');
  }
}

/**
 * Settle a hold `admitEmbed` handed out: the call spent `spent` bytes of what it reserved, and
 * `unrecorded` is its line when the gate could not record it. Never throws: true when the object took
 * the settle; a lost settle returns the reserve when the hold expires.
 */
export async function settleEmbed(
  ns: DurableObjectNamespace,
  tenantId: string,
  app: string,
  hold: string,
  spent: number,
  unrecorded?: UnrecordedLine,
): Promise<boolean> {
  try {
    const res = await budgetOf(ns, tenantId, app).fetch('https://model-budget/settle', {
      method: 'POST',
      body: JSON.stringify({ hold, spent, ...(unrecorded ? { unrecorded } : {}) }),
    });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}
