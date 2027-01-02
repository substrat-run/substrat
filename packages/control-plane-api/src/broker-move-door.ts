/**
 * Track B, step B (broker RFC §6.2, #3466): staff's calls on where one delivery broker lives, as the platform
 * makes them. The broker decides what a call does and when it is refused (adapter-cloudflare's
 * `broker-mover.ts`). The platform keeps everyone else off the script meanwhile (`broker-script-hold.ts`),
 * writes each call down before it is made and again with how it ended, and reads for the broker what no person
 * may be asked to name: the recovery points, the numbering, and every erasure.
 *
 * **What the broker says of itself is the only answer believed.** A call with none may have been taken, so its
 * hold stays; and a hold is dropped only on the broker's own word that nothing is left to protect.
 *
 * **What `shut` read stands in the admin log**, as numbers and as the ids of erased people the directory does
 * not know; never as a list of people. A broker is not put back without that row, and one that was put back does
 * not answer again without it: what the facet erased since the switch is known from nowhere else.
 */
import {
  BROKER_COUNTS_KEPT,
  BROKER_TAKEN_KEPT,
  brokerMoveAudit,
  brokerMoveState,
  brokerScopesAnswer,
  brokerShutAnswer,
  brokerShutRow,
  opsFailureFingerprint,
  scopeId as scopeIdSchema,
  type BrokerCountRef,
  type BrokerErasureRef,
  type BrokerMoveAsk,
  type BrokerMoveAudit,
  type BrokerMoveCall,
  type BrokerMoveStanding,
  type BrokerMoveStep,
  type BrokerMoveView,
  type BrokerPutBackAsk,
  type BrokerShutAnswer,
  type BrokerShutRow,
  type PlatformActorId,
  type Scope,
  type ScopeId,
  type TenantId,
  brokerMoveAsk,
} from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { brokerName, ulid, type HostAdmin } from '@substrat-run/kernel';
import {
  BROKER_MOVE_HOLD_MS,
  BROKER_MOVE_LAST_MOMENT_MS,
  BROKER_SCRIPT_HOLD_MS,
  BROKER_SHUT_HOLD_MS,
  BROKER_SHUT_LOCK_MS,
  brokerMoveHolder,
  brokerScriptHoldKey,
  brokerShutHolder,
  brokerShutLockKey,
} from './broker-script-hold.js';
import type { VerticalClient } from './vertical-client.js';

/** The staff issue a shut broker is, one per broker. */
export const BROKER_SHUT_OPERATION = 'broker.shut';

/** After a call that restarts the object: how often its state is asked for, and how many times. */
const ASK_AGAIN_MS = 1_000;
/** How long Cloudflare can put an object back to a point. */
const RECOVERY_POINT_KEPT_MS = 30 * 86_400_000;
const ASK_AGAIN_TIMES = 10;

const COPIES_PER_READ = 100;

export interface BrokerMoveDeps {
  readonly admin: HostAdmin;
  readonly actor: PlatformActorId;
  readonly tenantId: TenantId;
  /** The instance staff asked through. */
  readonly scopeId: ScopeId;
  readonly app: string;
  readonly environment?: string;
  /** The script the broker runs on, and `client` that script's. */
  readonly script: string;
  readonly client: Pick<VerticalClient, 'brokerMove'>;
  /** Why no move, and no stop for putting one back, may begin on this script; null where one may. */
  readonly refusal: () => Promise<string | null>;
  /** Whether the app's queued peer calls are the broker's to deliver, which it cannot see itself. */
  readonly peerCalls: boolean;
  readonly askAgainMs?: number;
}

/** One call, as its rows in the admin log say. */
interface Kept {
  readonly step: BrokerMoveAudit['step'];
  readonly call: string;
  readonly at: number;
  readonly outcome: BrokerMoveAudit['outcome'];
  readonly lastMoment?: number;
  /** Of a `shut` that is done; null where the row does not read. */
  readonly report?: BrokerShutRow | null;
}

interface Look {
  readonly state: BrokerMoveStanding;
  readonly calls: readonly Kept[];
  /** Whether the hold of a broker being put back stands. */
  readonly lasting: boolean;
  readonly moveHeld: boolean;
}

/** Whether a call that threw was refused for good: nobody has taken it, and nobody will. */
const refusedForGood = (e: unknown): e is ControlPlaneError =>
  e instanceof ControlPlaneError && (e.status === 501 || (e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429));

const refusal = (text: string) => new ControlPlaneError(409, text);
const textOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const person = (e: { scopeId: string; subjectId: string }) => `${e.scopeId}/${e.subjectId}`;

/**
 * What the calls since the broker last opened say, `calls` newest first. `report`: what `shut` read, where the
 * facet cannot have answered anybody since. `least`: the same, also where it may have, which is still the least a
 * facet that lost nothing has, since its numbers and its erased people only grow. `back`: it was asked to go to a
 * recovery point, so the facet's own rows may be older than either. `shut`: staff asked for it to be shut.
 */
function standing(calls: readonly Kept[]): { report: BrokerShutRow | null; least: BrokerShutRow | null; back: boolean; shut: boolean } {
  let [report, least]: (BrokerShutRow | null)[] = [null, null];
  let [back, opened, shut] = [false, false, false];
  for (const c of calls) {
    if (c.outcome === 'refused') continue;
    if (c.step === 'move' || (c.outcome === 'done' && (c.step === 'open' || c.step === 'cancel'))) break;
    // Nobody knows whether it answered again after this one.
    if (c.step === 'cancel') opened = true;
    if (c.step === 'put-back' || c.step === 'undo') back = true;
    if (c.step === 'shut') shut = true;
    if (c.step !== 'shut' || c.outcome !== 'done') continue;
    least ??= c.report ?? null;
    if (!opened) report ??= c.report ?? null;
  }
  return { report: report ?? null, least: least ?? null, back, shut };
}

/** Two reads of one facet's daily counts, the higher number of each, the newest days first and no more than a row keeps. */
function countsOf(a: readonly BrokerCountRef[], b: readonly BrokerCountRef[]): BrokerCountRef[] {
  const all = new Map<string, BrokerCountRef>();
  for (const c of [...a, ...b]) {
    const key = JSON.stringify([c.day, c.tenantId, c.scopeId, c.channel, c.receiver, c.outcome]);
    const was = all.get(key);
    all.set(key, was ? { ...c, n: Math.max(was.n, c.n), shipped: Math.max(was.shipped, c.shipped) } : c);
  }
  return [...all.values()].sort((x, y) => (x.day < y.day ? 1 : x.day > y.day ? -1 : 0));
}

/** The higher of two reads of one facet: a second one may be of rows a recovery took back. */
function together(a: BrokerShutRow | null, b: BrokerShutRow): BrokerShutRow {
  if (!a) return b;
  const seqs = new Map(a.counters.map((c) => [c.name, c.seq]));
  for (const c of b.counters) seqs.set(c.name, Math.max(c.seq, seqs.get(c.name) ?? 0));
  const most = a.taken > b.taken ? a : b;
  const counts = countsOf(a.counts ?? [], b.counts ?? []);
  const left = Math.max(a.countsLeft ?? 0, b.countsLeft ?? 0, counts.length - BROKER_COUNTS_KEPT);
  return {
    since: b.since,
    bookmark: b.bookmark,
    undo: b.undo,
    counters: [...seqs].map(([name, seq]) => ({ name, seq })),
    erased: Math.max(a.erased, b.erased),
    missing: [...new Map([...a.missing, ...b.missing].map((e) => [person(e), e])).values()],
    taken: most.taken,
    takenIds: most.takenIds,
    ...(a.counts || b.counts ? { counts: counts.slice(0, BROKER_COUNTS_KEPT) } : {}),
    ...(left > 0 ? { countsLeft: left } : {}),
  };
}

/** What a facet read now has less of than `report`, in words; empty where it lost nothing. */
function lowerThan(report: BrokerShutRow, now: BrokerShutAnswer): string[] {
  const seqs = new Map(now.counters.map((c) => [c.name, c.seq]));
  const erased = new Set(now.erased.map(person));
  return [
    ...report.counters.filter((c) => (seqs.get(c.name) ?? 0) < c.seq).map((c) => `${c.name} counts ${seqs.get(c.name) ?? 0}, not ${c.seq}`),
    ...(now.erased.length < report.erased ? [`it knows ${now.erased.length} erased people, not ${report.erased}`] : []),
    ...(report.missing.some((e) => !erased.has(person(e))) ? ['it does not know every erased person the directory does not'] : []),
  ];
}

export function brokerMoveDoor(d: BrokerMoveDeps) {
  const { admin, actor, tenantId, script } = d;
  const broker = brokerName(tenantId, d.app, d.environment);
  const driver = brokerScriptHoldKey(script);
  const lastingHolder = brokerShutHolder(broker);
  const issue = { operation: BROKER_SHUT_OPERATION, stage: `${broker} on ${script}`, code: null };

  // -- what is asked, held and written ------------------------------------------------------

  const ask = async (call: BrokerMoveCall): Promise<unknown> => {
    const answered = await d.client.brokerMove(tenantId, call, d.environment);
    if (!answered) throw new ControlPlaneError(404, 'this app runs no delivery broker here, so there is none to move');
    return answered.answer;
  };
  const read = <T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } }, answer: unknown): T => {
    const parsed = schema.safeParse(answer);
    if (!parsed.success) throw new ControlPlaneError(502, "the delivery broker's answer does not read");
    return parsed.data;
  };

  const hold = (holder: string, ttlMs: number, renew?: true) =>
    admin.holdStoreDriver(actor, { driver, holder, mode: 'exclusive', ttlMs, ...(renew ? { renew } : {}) });
  const drop = (holder: string) => admin.releaseStoreDriverHold(actor, { driver, holder });
  const taken = () => refusal(`the script '${script}' is being uploaded or deleted, or another broker on it is being moved or put back. Nothing was asked; try again`);
  /** The hold of a broker being put back, taken again where 30 days have ended it. */
  const keepHold = async () => {
    if (!(await hold(lastingHolder, BROKER_SHUT_HOLD_MS))) throw taken();
  };
  const pause = () => new Promise((resolve) => setTimeout(resolve, d.askAgainMs ?? ASK_AGAIN_MS));
  /**
   * That hold is one per broker, whoever takes it. So a `shut` taking it and a read letting go of it run one at a
   * time, or the read drops the hold of a `shut` it never saw. False where another call has not ended.
   */
  const alone = async (run: () => Promise<void>): Promise<boolean> => {
    const lock = { driver: brokerShutLockKey(script), holder: ulid() };
    for (let i = 1; !(await admin.holdStoreDriver(actor, { ...lock, mode: 'exclusive', ttlMs: BROKER_SHUT_LOCK_MS })); i += 1) {
      if (i >= ASK_AGAIN_TIMES) return false;
      await pause();
    }
    try {
      await run();
      return true;
    } finally {
      await admin.releaseStoreDriverHold(actor, lock).catch(() => undefined);
    }
  };

  const write = async (step: Kept['step'], call: string, outcome: Kept['outcome'], more: Partial<BrokerMoveAudit> = {}): Promise<void> => {
    if (!admin.recordBrokerMove) throw new ControlPlaneError(501, 'this host keeps no record of a broker move, so it makes none');
    await admin.recordBrokerMove(actor, {
      tenantId, scopeId: d.scopeId, app: d.app, ...(d.environment ? { environment: d.environment } : {}), script, call, step, outcome, ...more,
    });
  };
  /** How a call that threw ended. That it threw is what is answered, whether or not this can be written. */
  const failed = async (step: Kept['step'], call: string, e: unknown, outcome: 'refused' | 'unanswered' = refusedForGood(e) ? 'refused' : 'unanswered'): Promise<void> => {
    await write(step, call, outcome, { reason: textOf(e).slice(0, 500) }).catch((err) =>
      console.error('substrat: how a call on a delivery broker ended could not be written', err),
    );
  };

  const history = async (): Promise<Kept[]> => {
    const rows = await admin.auditLog(actor, { tenantId, action: 'moveDeliveryBroker', order: 'desc' });
    const ends = new Map<string, { outcome: Kept['outcome']; report: BrokerShutRow | null }>();
    const calls: Kept[] = [];
    for (const entry of rows) {
      const raw = (entry.after ?? {}) as Partial<BrokerMoveAudit>;
      if (raw.app !== d.app || raw.script !== script || (raw.environment ?? undefined) !== (d.environment ?? undefined)) continue;
      const row = brokerMoveAudit.pick({ step: true, call: true, outcome: true, lastMoment: true }).safeParse({ step: raw.step, call: raw.call, outcome: raw.outcome, lastMoment: raw.lastMoment });
      if (!row.success) throw new ControlPlaneError(500, 'a row of an earlier call on this delivery broker does not read; nothing was asked');
      const { step, call, outcome, lastMoment } = row.data;
      if (outcome === 'asked') {
        const end = ends.get(call);
        calls.push({ step, call, at: Date.parse(entry.at), outcome: end?.outcome ?? 'asked', ...(lastMoment === undefined ? {} : { lastMoment }), ...(step === 'shut' && end ? { report: end.report } : {}) });
      } else if (!ends.has(call)) {
        const report = brokerShutRow.safeParse(raw.report);
        ends.set(call, { outcome, report: report.success ? report.data : null });
      }
    }
    return calls;
  };

  // -- the erasures -------------------------------------------------------------------------

  /**
   * Whether the directory had an instance of another app on this script: it still runs there, or a move between
   * scripts named it, which the copy ledger keeps for good. A broker goes on naming one that has left the app.
   */
  const wasHere = async (scope: Pick<Scope, 'id' | 'servingRef'>): Promise<boolean> => {
    if (scope.servingRef === script) return true;
    for (let after: { scriptRef: string; moveId: string } | undefined; ; ) {
      const page = await admin.listScopeScriptCopies(actor, { tenantId, scopeId: scope.id, limit: COPIES_PER_READ, ...(after ? { after } : {}) });
      if (page.some((c) => c.scriptRef === script)) return true;
      const last = page.at(-1);
      if (!last || page.length < COPIES_PER_READ) return false;
      after = { scriptRef: last.scriptRef, moveId: last.moveId };
    }
  };
  /**
   * Every erasure the directory knows of at `scopes`, done or owed, a dependent app's owed ones with them. Whole or
   * not at all: a page that does not read throws, and the broker stays shut. The scopes are the deployment's
   * word, so one the directory never had on this script is refused, never looked up for it.
   */
  const erasuresOf = async (scopes: readonly { tenantId: string; scopeId: string }[]): Promise<BrokerErasureRef[]> => {
    if (scopes.length === 0) return [];
    if (!admin.owedErasures) throw new ControlPlaneError(501, 'this host keeps no list of owed erasures; the delivery broker stays as it is');
    const found = new Map<string, BrokerErasureRef>();
    const at = new Date().toISOString();
    const add = (scopeId: string, subjectId: string) => found.set(person({ scopeId, subjectId }), { tenantId, scopeId, subjectId, at });
    const { dependents } = await admin.owedErasures(actor, tenantId);
    for (const id of new Set(scopes.map((s) => (s.tenantId === tenantId ? s.scopeId : '')))) {
      const scope = scopeIdSchema.safeParse(id);
      const record = scope.success ? await admin.getScopeRecord(actor, tenantId, scope.data) : undefined;
      if (!scope.success || (record && record.vertical !== d.app && !(await wasHere(record)))) {
        throw new ControlPlaneError(502, `the delivery broker names an instance that is not this app's and never was on its script: ${scope.success ? scope.data : 'one of another tenant'}. It stays as it is`);
      }
      for (let cursor: string | undefined; ; ) {
        const page = await admin.listShreddedSubjects(actor, tenantId, scope.data, cursor, { owed: true });
        for (const subject of page.subjects) add(id, subject);
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      for (const owed of dependents) if (owed.scopeId === id) add(id, owed.subjectId);
    }
    return [...found.values()];
  };
  const withMissing = (erasures: readonly BrokerErasureRef[], report: BrokerShutRow | null) => [
    ...new Map([...erasures, ...(report?.missing ?? [])].map((e) => [person(e), e])).values(),
  ];

  // -- the issue a shut broker is ------------------------------------------------------------

  const openIssue = async () =>
    (await admin.listIssues(actor, { operation: issue.operation })).find((i) => i.fingerprint === opsFailureFingerprint(issue) && (i.status === 'new' || i.status === 'regressed'));
  /** Never throws, as every teller: what it tells of stands either way. */
  const tell = async (since: number, lasting: boolean, asked = lasting): Promise<void> => {
    try {
      if (await openIssue()) return;
      await admin.recordOpsFailure({
        ...issue, actor, tenantId: null, scopeId: null, vertical: d.app, status: null,
        message:
          `the delivery broker of ${d.app} for tenant ${tenantId}${d.environment ? `, environment ${d.environment},` : ''} is shut since ${new Date(since).toISOString()}: it takes and delivers nothing. ` +
          (lasting
            ? `Every upload to the script '${script}' is refused until it is open, a security fix too. That hold ends ${new Date(Date.now() + BROKER_SHUT_HOLD_MS).toISOString()} unless its state is read again.`
            : asked
              ? `Another call has the script '${script}', so no upload to it is refused yet. Read its state again.`
              : `Probably a stop in the middle of a move. 'open' opens it.`),
      });
    } catch (e) {
      console.error('substrat: that a delivery broker is shut could not be recorded', e);
    }
  };
  const settled = async (): Promise<void> => {
    try {
      const open = await openIssue();
      if (open) await admin.setIssueStatus(actor, open.fingerprint, 'resolved');
    } catch (e) {
      console.error('substrat: that a delivery broker is open again could not be recorded', e);
    }
  };

  // -- the state ----------------------------------------------------------------------------

  /** Whether a broker that says it is open is one whose lasting hold is over. */
  const holdIsOver = (calls: readonly Kept[], state: BrokerMoveStanding): boolean => {
    if (state.shut || state.moving) return false;
    const last = calls.find((c) => c.step !== 'move' && c.outcome !== 'refused');
    if (!last || last.step === 'open' || last.step === 'cancel') return true;
    // It may still be on its way to the broker.
    return last.step === 'shut' && last.outcome !== 'done' && Date.now() - last.at > BROKER_SCRIPT_HOLD_MS;
  };

  /**
   * The broker as it stands, and what follows from it: a hold nothing needs any more dropped, and staff told of a shut
   * one. `compare` is false for `shut` alone, which reads the facet anew: it is the way out where there is no row to
   * compare with.
   */
  const look = async (given?: BrokerMoveStanding, compare = true): Promise<Look> => {
    let state = given ?? read(brokerMoveState, await ask({ do: 'state' }));
    let calls = await history();
    let lasting = await hold(lastingHolder, BROKER_SHUT_HOLD_MS, true);
    if (compare && !state.shut && !state.moving && state.form === 'facet' && standing(calls).back) {
      // Asked to go to a recovery point, and answering as the facet: its rows may be from before an erasure.
      await comparedAndCancelled(calls);
      state = await stateAfter();
      calls = await history();
    }
    const move = calls.find((c) => c.step === 'move' && c.outcome !== 'refused');
    let moveHeld = move?.lastMoment !== undefined && Date.now() < move.lastMoment - BROKER_MOVE_LAST_MOMENT_MS + BROKER_MOVE_HOLD_MS;
    if (moveHeld && !state.moving && (move!.outcome === 'done' || Date.now() > move!.lastMoment!)) {
      await drop(brokerMoveHolder(move!.call));
      moveHeld = false;
    }
    // Let go of where it is over, and taken again where thirty days unread ended it with the broker still shut by staff.
    if (lasting ? holdIsOver(calls, state) : state.shut && standing(calls).shut) {
      await alone(async () => {
        // On what stands now: another call may have shut or opened the broker since the reads above.
        state = read(brokerMoveState, await ask({ do: 'state' }));
        calls = await history();
        if (holdIsOver(calls, state)) {
          await drop(lastingHolder);
          lasting = false;
        } else if (state.shut && standing(calls).shut) lasting = await hold(lastingHolder, BROKER_SHUT_HOLD_MS);
      });
    }
    if (state.shut) await tell(state.shut.since, lasting, standing(calls).shut);
    else if (!lasting && calls.some((c) => c.step !== 'move')) await settled();
    return { state, calls, lasting, moveHeld };
  };

  /** Asked until it answers: the object restarts after the call before. `first` is what that one threw, if it did. */
  const untilAnswered = async <T>(run: () => Promise<T>, first?: unknown): Promise<T> => {
    let last = first;
    for (let i = 0; i < ASK_AGAIN_TIMES; i += 1) {
      await pause();
      try {
        return await run();
      } catch (e) {
        if (refusedForGood(e)) throw e;
        last = e;
      }
    }
    throw new ControlPlaneError(503, `the delivery broker did not say how it stands: ${textOf(last)}. Nobody knows whether the call was taken; read its state again`);
  };
  const stateAfter = () => untilAnswered(async () => read(brokerMoveState, await ask({ do: 'state' })));

  /** One call on a shut broker, written down around it. An answer that never came is not one: the state says. */
  const made = async (step: BrokerMoveStep, call: BrokerMoveCall, more: Partial<BrokerMoveAudit> = {}): Promise<unknown> => {
    const id = ulid();
    await write(step, id, 'asked', more);
    try {
      await ask(call);
    } catch (e) {
      await failed(step, id, e);
      if (refusedForGood(e)) throw e;
      return e;
    }
    await write(step, id, 'done');
    return undefined;
  };

  /**
   * `shut`, written down around it, and what it read kept with it. With `compared`, refused where the facet has
   * less than `least`, and every erasure at the app's instances is read too.
   */
  const madeShut = async (least: BrokerShutRow | null, compared: boolean): Promise<BrokerErasureRef[]> => {
    const call = ulid();
    const begun = await alone(async () => {
      await write('shut', call, 'asked');
      await keepHold().catch(async (e) => {
        await failed('shut', call, e);
        throw e;
      });
    });
    if (!begun) throw taken();
    let sent = false;
    try {
      await tell(Date.now(), true);
      sent = true;
      const answer = read(brokerShutAnswer, await ask({ do: 'shut' }));
      const lower = compared && least ? lowerThan(least, answer) : [];
      if (lower.length > 0) throw refusal(`the facet's own rows went back too: ${lower.join('; ')}. It stays shut; put it back, then open it`);
      const scopes = compared ? await admin.listScopes(actor, { tenantId, vertical: d.app }) : [];
      const erasures = await erasuresOf([...answer.erased, ...scopes.map((s) => ({ tenantId: s.tenantId, scopeId: s.id }))]);
      const known = new Set(erasures.map(person));
      const report = brokerShutRow.parse({
        since: answer.since,
        bookmark: answer.bookmark,
        undo: answer.undo,
        counters: answer.counters,
        erased: answer.erased.length,
        missing: answer.erased.filter((e) => !known.has(person(e))),
        taken: answer.taken.length,
        takenIds: answer.taken.slice(0, BROKER_TAKEN_KEPT),
        ...(answer.counts ? { counts: countsOf([], answer.counts).slice(0, BROKER_COUNTS_KEPT) } : {}),
        ...((answer.counts?.length ?? 0) > BROKER_COUNTS_KEPT ? { countsLeft: answer.counts!.length - BROKER_COUNTS_KEPT } : {}),
      });
      await write('shut', call, 'done', { report: together(least, report) });
      return erasures;
    } catch (e) {
      // It may have shut and refused after that: only its own word that it is open makes the call one nothing came of.
      const open = sent && refusedForGood(e) && (await ask({ do: 'state' }).then((a) => read(brokerMoveState, a).shut === null, () => false));
      await failed('shut', call, e, sent && !open ? 'unanswered' : undefined);
      throw e;
    }
  };

  /**
   * The facet answers again after the object was asked to go to a recovery point: only where it has everything
   * `shut` read, and after every erasure has run in it. It is shut for as long as that takes, and stays shut
   * where its rows are older.
   */
  const comparedAndCancelled = async (calls: readonly Kept[]): Promise<void> => {
    // Before it is stopped: without this there is nothing to compare with.
    const { least } = standing(calls);
    if (!least) throw refusal("what 'shut' read of this delivery broker is not in the admin log, so whether its facet lost rows cannot be told. Nothing was asked; ask 'shut' again");
    const erasures = await madeShut(least, true);
    await made('cancel', { do: 'cancel', erasures: withMissing(erasures, least) });
  };

  // -- what staff read ------------------------------------------------------------------------

  const view = ({ state, calls, lasting, moveHeld }: Look): BrokerMoveView => {
    const { report, shut: asked } = standing(calls);
    const { shut, form, moving } = state;
    const notes: string[] = [];
    if (moving) notes.push('A move was asked for. Nobody is answered while the rows are copied; read this again for how it ended.');
    else if (moveHeld) notes.push('Nobody knows yet whether the last move was taken. Uploads to the script wait at most five minutes for it.');
    if (shut) notes.push('Nobody is answered, an erasure included: that stays owed. Senders keep their messages.');
    if (lasting) {
      notes.push(`Every upload to the script is refused, a security fix too, until the broker is open. That hold ends ${new Date(Date.now() + BROKER_SHUT_HOLD_MS).toISOString()}, and each read of this renews it.`);
    }
    if (shut && lasting && !report) notes.push("What 'shut' read is not in the admin log, so nothing is put back or opened on it. While the broker is a facet, 'shut' can be asked again, and 'cancel' opens it.");
    if (shut && !lasting && asked) notes.push('Another call has the script, so no upload to it is refused yet. Read this again.');
    if (shut && !lasting && !asked && form === 'object') notes.push("Nobody asked for this: probably a stop in the middle of a move. 'open' opens it.");
    if (shut && report) {
      notes.push(`${report.taken} of the messages taken since the move are still kept, and nobody puts them back: the admin log has the ids of ${report.taken > report.takenIds.length ? `${report.takenIds.length} of them, not of all` : 'all of them'}. What was waiting at the move and delivered since is offered again, and dropped by its receiver. 'put-back' is refused unless it says { losesTaken: ${report.taken} }; 'cancel' and a move to 'object' lose nothing.`);
      if (!report.counts || report.countsLeft) notes.push(`${report.countsLeft ? `${report.countsLeft} of the daily counts since the move are` : 'The daily counts since the move are'} not carried over by 'open'. What was counted since and not yet sent to the lake is lost, and on a day more was sent, new counts are not seen there until they pass that number.`);
      notes.push("What a recovery of the object does to the facet's own rows is not shown on TEST, so do not rely on 'undo'.");
    }
    if (!shut && !moving && lasting) {
      notes.push(
        standing(calls).back
          ? 'It was asked to go to a recovery point and answers as an object by itself, with no erasure run again. Ask the platform.'
          : "It is open, and the last 'shut' may still be on its way. 'cancel' a quarter of an hour after it was asked ends this.",
      );
    }
    const { point, ...last } = state.last ?? {};
    return {
      app: d.app, environment: d.environment ?? null, script, form, moving,
      last: state.last ? (last as BrokerMoveView['last']) : null,
      recoveryPoint: point !== undefined && Date.now() < point.switchedAt + RECOVERY_POINT_KEPT_MS,
      shut,
      held: moving || moveHeld ? 'move' : lasting ? 'shut' : 'no',
      read: report && shut ? { erased: report.erased, missingInDirectory: report.missing.length, taken: report.taken } : null,
      notes,
    };
  };
  const viewAfter = (threw: unknown) => untilAnswered(async () => view(await look()), threw);

  const mayBegin = async () => {
    const why = await d.refusal();
    if (why !== null) throw refusal(`${why}. Nothing was asked`);
  };

  return {
    state: async (): Promise<BrokerMoveView> => view(await look()),

    async move(asked: BrokerMoveAsk): Promise<BrokerMoveView> {
      const { to, limit } = brokerMoveAsk.parse(asked);
      await mayBegin();
      // Nothing is written of a move a shut broker's hold keeps off: its row would end what `shut` read (`standing`).
      if ((await look()).state.shut) throw refusal("this delivery broker is shut: 'open' it, or 'cancel', before it is moved. Nothing was asked");
      const call = ulid();
      // Counted from before the hold is taken, so it is over well inside it.
      const lastMoment = Date.now() + BROKER_MOVE_LAST_MOMENT_MS;
      const holder = brokerMoveHolder(call);
      if (!(await hold(holder, BROKER_MOVE_HOLD_MS))) throw taken();
      await write('move', call, 'asked', { to, limit, lastMoment }).catch(async (e) => {
        await drop(holder);
        throw e;
      });
      let state: BrokerMoveStanding;
      try {
        state = read(brokerMoveState, await ask({ do: 'ask', to, peerCalls: d.peerCalls, limit, lastMoment }));
      } catch (e) {
        await failed('move', call, e);
        if (refusedForGood(e)) await drop(holder);
        throw e;
      }
      await write('move', call, 'done');
      return view(await look(state));
    },

    /** Shut the facet and read what a recovery would lose. Asked again, it reads again. */
    async shut(): Promise<BrokerMoveView> {
      const before = await look(undefined, false);
      if (before.state.form !== 'facet') throw refusal('this delivery broker is an object: there is nothing to put back');
      if (!before.lasting) await mayBegin();
      try {
        await madeShut(standing(before.calls).least, false);
      } catch (e) {
        // Refused, and open as before: nothing is left to hold. Refused on its way, it says so itself.
        if (refusedForGood(e)) await look().catch(() => undefined);
        throw e;
      }
      return view(await look());
    },

    /**
     * `accepted`: what whoever asks said it loses, judged on what `shut` recorded: shut, the facet
     * takes nothing more. A move back to `object` loses nothing.
     */
    async putBack(accepted: BrokerPutBackAsk | null): Promise<BrokerMoveView> {
      const { report } = standing(await history());
      if (!report) throw refusal("nothing 'shut' read of this delivery broker stands in the admin log: ask 'shut' first");
      if (accepted?.losesTaken !== report.taken) {
        throw refusal(
          `putting this delivery broker back restores none of the messages it took since the move, ${report.taken} by what 'shut' read. ` +
            `Nothing was asked. 'cancel', and then a move to 'object', takes every row along; where that cannot be done, ask with { losesTaken: ${report.taken} }`,
        );
      }
      await keepHold();
      return viewAfter(await made('put-back', { do: 'put-back', since: report.since }, { accepted }));
    },

    /** The object as `shut` left it. */
    async undo(): Promise<BrokerMoveView> {
      const { least } = standing(await history());
      if (!least) throw refusal("nothing 'shut' read of this delivery broker stands in the admin log, so there is no point to go back to");
      await keepHold();
      return viewAfter(await made('undo', { do: 'undo', bookmark: least.undo }));
    },

    /**
     * The facet again, as before `shut`. What `shut` read is needed only where a recovery was asked for since: else
     * the facet's rows are the newest there are, so no failure inside `shut` leaves a broker nothing opens.
     */
    async cancel(): Promise<BrokerMoveView> {
      const now = await look();
      if (!now.state.shut) {
        if (now.lasting) throw refusal(view(now).notes.at(-1)!);
        return view(now);
      }
      // Never asked of an object, which would refuse: a lost answer would read as a facet that may have answered since.
      if (now.state.form === 'object') throw refusal("this delivery broker is an object now: 'open' opens it");
      if (standing(now.calls).back) {
        await comparedAndCancelled(now.calls);
        return viewAfter(undefined);
      }
      return viewAfter(await made('cancel', { do: 'cancel', erasures: [] }));
    },

    /** The object answers again, after every erasure has run over its rows. */
    async open(): Promise<BrokerMoveView> {
      const now = await look();
      if (!now.state.shut) return view(now);
      if (now.state.form === 'facet') throw refusal('this delivery broker is still a facet: put it back, or cancel');
      const { report, back } = standing(now.calls);
      // The lasting hold says `shut` was made: then what it read is needed. Without either it was a stop in the middle of a move.
      if (!report && (now.lasting || back)) {
        throw refusal("this delivery broker was put back, and what 'shut' read of it is not in the admin log, or may be older than what its facet took. It stays shut: 'undo', and then 'cancel'");
      }
      if (report) await keepHold();
      const named = read(brokerScopesAnswer, await ask({ do: 'scopes' }));
      const erasures = withMissing(await erasuresOf(named), report);
      return viewAfter(await made('open', { do: 'open', erasures, counters: report?.counters ?? [], ...(report?.counts ? { counts: report.counts } : {}) }));
    },
  };
}
