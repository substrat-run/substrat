/**
 * Track B, step B (broker RFC §6.2, #3466): one delivery broker moved between its two forms, inside its
 * own object, and back. Each broker of an app that keeps both forms is opened through this class
 * (`registerSupervisedDeliveryBroker` with `keepObjectBrokers`); it answers through the form the object's
 * storage chose and, asked to, moves the broker to the other.
 *
 * **Only staff ask**, through the platform (`moveCall`, control-plane-api's `broker-move-door.ts`), which holds
 * the script for as long as a move runs, and names the last moment a copy may run to, inside that hold. A
 * version from before this one, put on the script in the middle, serves the whole side and knows nothing of
 * the half copy on the other: an erasure would miss it.
 *
 * The rows are in two databases, so "copied" and "switched" cannot be one transaction. The supervisor's
 * marker in the object decides who serves, and:
 *
 * - **Asked**, the old form goes on answering until the move's own alarm runs. The runtime runs one alarm at
 *   a time, so a delivery pass inside ends first.
 * - **From there nobody answers**: every call, a read and an erasure included, throws {@link BrokerMoving}.
 *   A scope keeps its messages and hands them off again. Staff and an erasure get `unavailable`
 *   (`brokerErrorOf`): the platform holds an erasure as owed before it tries, and tries again; where nothing
 *   keeps it, whoever asked has to. The calls inside end before a row is read.
 * - **The copy** is `copyBroker`'s, one attempt by its id. A stop in the middle leaves the source whole: the
 *   next wake throws the half copy away and begins another attempt, until the deadline, then gives up.
 * - **The switch** starts once the two ends compared equal and the target's own writes are confirmed
 *   (`BrokerEnd.finish`). It is one transaction in the object: the marker, the alarm, the mark of this move cleared,
 *   and the object's own rows deleted. No second copy is kept, so an erasure needs to know of none.
 * - **Then the object restarts itself**, after its writes are confirmed. The instance in memory is still the
 *   old form; the next call opens the new one.
 *
 * Back, the facet's rows are still there when the object's transaction commits. The mark stays until they
 * are deleted, which happens before the object form answers its first call.
 *
 * **A facet that is not the form is deleted again**, at every opening of an object that ever moved, and once more
 * a while after the move ended. Whether a facet's deletion is durable before the object's own record of it is not
 * documented, and a copy left there would hold messages no erasure reaches.
 *
 * **The object can open shut.** The way back for a move into the facet that turned out wrong is a point-in-time
 * recovery of the object, which brings back rows erased since. So the switch into the facet reads the object's
 * bookmark after writing a note into the move's mark: whatever recovers to that bookmark comes back with the note.
 * An object opens shut on that note past the move's deadline, on any mark of a move into the facet long past it,
 * and on staff's own note. Shut, it answers nobody, its alarm does nothing, and nothing is written or deleted,
 * until staff put it back, open it again or cancel (`shut` and the calls after it; `broker-door.ts`).
 */
import type { BrokerMoveCall } from '@substrat-run/contracts';
import { BROKER_MOVING, BROKER_SHUT, ulid, type BrokerCountDay, type BrokerErasureTarget } from '@substrat-run/kernel';
import { armAlarmNoLaterThan, runAlarm, setAlarmAfterRunning } from '@substrat-run/kernel/alarm';
import { facetLeaves, readyRows, scopesNamed, type BrokerReopening, type BrokerScopeRef, type BrokerShutReport } from './broker-door.js';
import { BROKER_FACET, brokerRpcMethods } from './broker-facet-seam.js';
import {
  BROKER_LAST_MOVE_KEY,
  BROKER_MOVING_KEY,
  BROKER_SHUT_KEY,
  BrokerEnd,
  BrokerMoveDiffers,
  BrokerMoveRefused,
  brokerMoveRefusals,
  copyBroker,
  type BrokerCopyReport,
  type BrokerMoveAsked,
  type BrokerSource,
  type BrokerTarget,
} from './broker-move.js';
import { BROKER_FAILED_PASSES_KEY } from './delivery-broker-do.js';
import { pitrOf } from './directory-object-rewind.js';
import { servedBySupervisor, SUPERVISOR_MARKER_TABLE } from './scope-facets.js';

export type BrokerForm = 'object' | 'facet';

/** What every call gets while a broker moves. Nothing was taken, and nothing refused for good. */
export class BrokerMoving extends Error {
  override readonly name = 'BrokerMoving';
  constructor() {
    super(`BrokerMoving: ${BROKER_MOVING}`);
  }
}

/** What every call gets while the broker is shut. Nothing was taken here either. */
export class BrokerShut extends Error {
  override readonly name = 'BrokerShut';
  constructor() {
    super(`BrokerShut: ${BROKER_SHUT}`);
  }
}

/** Past its deadline, or no longer the attempt that may write. */
class BrokerMoveEnded extends Error {}

/** Whether trying again would end the same. A refusal from inside the facet crosses RPC as its message only. */
const isFinal = (err: unknown) =>
  err instanceof BrokerMoveRefused || err instanceof BrokerMoveDiffers || err instanceof BrokerMoveEnded || String(err).includes(new BrokerMoveRefused([]).message);

/** The mark of a move, in the object's key-value storage, from the ask until nothing of it is left. */
interface Moving {
  readonly to: BrokerForm;
  readonly asked: BrokerMoveAsked;
  readonly askedAt: number;
  readonly deadline: number;
  /** When calls stopped being answered. */
  readonly stoppedAt?: number;
  readonly attempts: number;
  /** The copy that may write, by its id. */
  readonly attempt?: string;
  /** On the way back, switched: only the facet's rows are left to delete. */
  readonly switched?: Pick<BrokerCopyReport, 'rows' | 'bytes'>;
  /** On the way there: the bookmark is being read, or was. Found past the deadline, the object may have been recovered to it. */
  readonly pointRead?: true;
}

/** Staff's note, in a key of its own: the broker is being put back. */
interface PuttingBack {
  readonly at: number;
  /** The facet is being deleted: nothing can be undone from here, only finished. */
  readonly deleting?: true;
}

/** Where the object can be put back to: its rows whole, just before they were deleted in the switch to the facet. */
export interface BrokerPoint {
  readonly bookmark: string;
  /** The move's own. Its mark comes back with the recovery, and opens shut only past it. */
  readonly deadline: number;
  readonly switchedAt: number;
}

/** How the last move ended. No message, no scope and no person in it. */
export interface BrokerLastMove {
  readonly to: BrokerForm;
  readonly result: 'moved' | 'given up' | 'put back';
  readonly why: string | null;
  readonly rows: number;
  readonly bytes: number;
  readonly attempts: number;
  readonly askedAt: number;
  readonly endedAt: number;
  /** For how long no call was answered. */
  readonly stoppedMs: number;
  /** Of the last move into the facet, for as long as the broker is one. Absent where none could be read. */
  readonly point?: BrokerPoint;
}

export interface BrokerShutState {
  readonly why: 'it is being put back' | 'a move into the facet stopped at its switch' | 'a move into the facet was never ended';
  readonly since: number;
  /** The calls that go on from here. */
  readonly next: 'put back, or cancel' | 'open again';
}

export interface BrokerMoveState {
  readonly form: BrokerForm;
  readonly moving: { readonly to: BrokerForm; readonly deadline: number; readonly attempts: number } | null;
  readonly last: BrokerLastMove | null;
  /** Nobody is answered until staff end it. */
  readonly shut: BrokerShutState | null;
}

export interface BrokerMoveTiming {
  /** From the ask: a move not switched by then is given up. Shorter than any hold on the script. */
  readonly deadlineMs: number;
  /** After an attempt that failed for no reason of the move's own. */
  readonly retryMs: number;
  /** For how long the new form is asked what it would be, before anything stops. */
  readonly checkMs: number;
  /** A move with less than this left before the asker's last moment is not begun. */
  readonly leastMs: number;
  /** After a move ended, when a facet that is not the form is deleted once more. */
  readonly againMs: number;
  /** A mark of a move into the facet this long past its deadline opens shut: an ordinary stop is woken long before. */
  readonly oldMs: number;
}
export const BROKER_MOVE_TIMING: BrokerMoveTiming = {
  deadlineMs: 60_000,
  retryMs: 1_000,
  checkMs: 10_000,
  leastMs: 10_000,
  againMs: 60_000,
  oldMs: 600_000,
};

/** A staff call answers before the object restarts, and its wake comes after. */
const ANSWER_FIRST_MS = 100;
const WAKE_AFTER_MS = 1_000;

/**
 * The most a move copies where whoever asks names no other limit. The object's rows are deleted inside the
 * stop, and how long that takes on a deployed object is not measured, so this is low on purpose.
 */
export const BROKER_MOVE_LIMIT = { rows: 1_000, bytes: 1_000_000 } as const;

type Broker = Record<string, (...args: unknown[]) => Promise<unknown>>;

/** The two forms, as the script registered them. */
export interface BrokerForms {
  choose(storage: DurableObjectStorage): 'object' | 'supervisor';
  object(ctx: DurableObjectState): object;
  supervisor(ctx: DurableObjectState): object;
  /** The object form for a copy's `view` alone (`BrokerEndOptions.open`). */
  view(ctx: DurableObjectState): object;
  /** The object's name as a supervisor pins it, or why it would refuse the object. */
  pin(ctx: DurableObjectState): { tenantId: string } | { refused: string };
  /** The facet as an end of a move, for one attempt. The facet that serves must have been ended. */
  end(ctx: DurableObjectState, attempt: string): BrokerSource & BrokerTarget;
}

/** Why an object with these notes opens shut, or null. Only a move into the facet can: a recovery brings back no other. */
function shutBy(note: PuttingBack | undefined, m: Moving | null, facet: boolean, oldMs: number): BrokerShutState | null {
  if (note) return { why: 'it is being put back', since: note.at, next: facet && !note.deleting ? 'put back, or cancel' : 'open again' };
  if (!m || m.to !== 'facet' || Date.now() < m.deadline) return null;
  if (m.pointRead) return { why: 'a move into the facet stopped at its switch', since: m.deadline, next: 'open again' };
  return Date.now() < m.deadline + oldMs ? null : { why: 'a move into the facet was never ended', since: m.deadline, next: 'open again' };
}

export class MovableBroker {
  readonly #ctx: DurableObjectState;
  readonly #forms: BrokerForms;
  readonly #timing: BrokerMoveTiming;
  readonly #form: BrokerForm;
  /** Absent in an object that opened shut: a form writes as it opens. */
  readonly #broker: Broker | null;
  #moving: Moving | null;
  /** `open`: the form answers. `stopped`: the move has the rows. `left`: the storage is another instance's now. */
  #door: 'open' | 'stopped' | 'left' = 'open';
  /** Set, nobody is answered, whatever the door says. */
  #shut: BrokerShutState | null;
  #inside = 0;
  #emptied: (() => void) | null = null;
  #asking = false;
  /** When the facet a move left behind is deleted once more, or null where none can be. */
  #again: number | null = null;

  constructor(ctx: DurableObjectState, forms: BrokerForms, timing: Partial<BrokerMoveTiming> = {}) {
    this.#ctx = ctx;
    this.#forms = forms;
    this.#timing = { ...BROKER_MOVE_TIMING, ...timing };
    this.#moving = ctx.storage.kv.get<Moving>(BROKER_MOVING_KEY) ?? null;
    const m = this.#moving;
    const facet = servedBySupervisor(ctx.storage);
    this.#shut = shutBy(ctx.storage.kv.get<PuttingBack>(BROKER_SHUT_KEY), m, facet, this.#timing.oldMs);
    if (this.#shut) {
      this.#form = facet ? 'facet' : 'object';
      this.#broker = null;
      console.error(`substrat: this delivery broker is shut: ${this.#shut.why}. What opens it: ${this.#shut.next}`);
      return;
    }
    // Before either form opens: what a move that was stopped has left, and that no later wake may come for.
    if (m?.switched) this.#finishBack(m, m.switched);
    else if (m && Date.now() >= m.deadline) this.#giveUp(m, 'its deadline passed');
    else if (m) this.#door = 'stopped';
    // No marker after a move means the object serves, and one without a row would be chosen for the facet again.
    const last = facet ? undefined : ctx.storage.kv.get<BrokerLastMove>(BROKER_LAST_MOVE_KEY);
    const settled = last !== undefined;
    if (last && !this.#moving) this.#noFacet(last.endedAt);
    this.#form = settled || forms.choose(ctx.storage) === 'object' ? 'object' : 'facet';
    this.#broker = (this.#form === 'object' ? forms.object(ctx) : forms.supervisor(ctx)) as Broker;
  }

  // -- the broker's calls -------------------------------------------------------------------

  async call(method: string, args: unknown[]): Promise<unknown> {
    if (this.#shut && this.#door !== 'left') throw new BrokerShut();
    if (this.#door !== 'open') {
      // An older version may have used the move's alarm up, or set it for a wake of its own, far past the
      // deadline. Not after the switch, whose alarm is the new form's.
      if (this.#door === 'stopped') await armAlarmNoLaterThan(this.#ctx.storage, Date.now() + this.#timing.retryMs);
      throw new BrokerMoving();
    }
    return this.#counted(() => this.#broker![method]!(...args));
  }

  async #counted<T>(run: () => Promise<T>): Promise<T> {
    this.#inside += 1;
    try {
      return await run();
    } finally {
      this.#inside -= 1;
      // The form arms for its own wake as a call ends, and a supervisor may clear the alarm.
      if (this.#moving && this.#door === 'open') await this.#wake();
      else if (this.#again !== null && this.#door === 'open') await armAlarmNoLaterThan(this.#ctx.storage, this.#again);
      if (this.#inside === 0) this.#emptied?.();
    }
  }

  async #wake(at = Date.now()): Promise<void> {
    await setAlarmAfterRunning(this.#ctx.storage, at);
  }

  async alarm(info?: AlarmInvocationInfo): Promise<void> {
    if (this.#shut || this.#door === 'left') return;
    if (this.#moving) return runAlarm(this.#ctx.storage, info, () => this.#move());
    // While a move is asked for, the facet there is the one being checked.
    if (this.#again !== null && this.#asking) this.#again += this.#timing.againMs;
    else if (this.#again !== null && Date.now() >= this.#again) this.#noFacet();
    await this.#counted(() => this.#broker!.alarm!(info));
  }

  // -- the move -----------------------------------------------------------------------------

  moveState(): BrokerMoveState {
    if (this.#left()) throw new BrokerMoving();
    const m = this.#moving;
    return {
      form: this.#form,
      moving: m && { to: m.to, deadline: m.deadline, attempts: m.attempts },
      last: this.#last(),
      shut: this.#shut,
    };
  }

  #last(): BrokerLastMove | null {
    return this.#ctx.storage.kv.get<BrokerLastMove>(BROKER_LAST_MOVE_KEY) ?? null;
  }

  /** One of the asks of a move and of the door at a time. */
  async #alone<T>(run: () => Promise<T>): Promise<T> {
    if (this.#left()) throw new BrokerMoving();
    if (this.#asking) throw new BrokerMoveRefused(['another call of this kind is running']);
    this.#asking = true;
    try {
      return await run();
    } finally {
      this.#asking = false;
    }
  }

  /**
   * Ask for this broker to be moved. Refused before anything stops where that can be known: the way there
   * asks the facet what it would be. On the way back the facet is serving, so the same check is the copy's
   * first step. The answer says only that the move will run; `moveState` says how it went.
   *
   * `lastMoment` is the asker's, in epoch milliseconds: nothing is copied after it, however late the ask
   * arrived. What is left after a switch, the facet's rows on the way back, has no deadline.
   */
  async askMove(to: BrokerForm, asked: BrokerMoveAsked, lastMoment: number): Promise<BrokerMoveState> {
    return this.#alone(async () => {
      if (this.#shut) throw new BrokerMoveRefused([BROKER_SHUT]);
      if (this.#moving) throw new BrokerMoveRefused(['a move of this broker is running']);
      if (to === this.#form) throw new BrokerMoveRefused([`this broker already runs as ${to === 'facet' ? 'a facet' : 'an object'}`]);
      const limited = { ...asked, limit: asked.limit ?? BROKER_MOVE_LIMIT };
      if (to === 'facet') await this.#check(limited);
      // After the check, which may have taken what was left.
      const askedAt = this.#inTime(lastMoment);
      const moving: Moving = { to, asked: limited, askedAt, deadline: Math.min(askedAt + this.#timing.deadlineMs, lastMoment), attempts: 0 };
      await this.#ctx.storage.transaction(async () => {
        this.#ctx.storage.kv.put(BROKER_MOVING_KEY, moving);
        await this.#wake();
      });
      this.#moving = moving;
      return this.moveState();
    });
  }

  /** Now, where enough is left before the last moment. Whatever is not a time is refused, not read as no limit. */
  #inTime(lastMoment: number): number {
    const now = Date.now();
    if (!(lastMoment - now >= this.#timing.leastMs)) throw new BrokerMoveRefused(['too little time is left before the last moment it was given']);
    return now;
  }

  /** The move's own reasons, then the two ends', over a facet opened for this and thrown away. */
  async #check(asked: BrokerMoveAsked): Promise<void> {
    this.#refuseStrangers();
    const attempt = ulid();
    try {
      const source = this.#object();
      const before = { facts: await source.facts(), view: await source.view() };
      const target = this.#forms.end(this.#ctx, attempt).begin(attempt);
      const late = () => new BrokerMoveRefused(['the new form did not answer']);
      const reasons = brokerMoveRefusals(before, await this.#before(Date.now() + this.#timing.checkMs, target, late), asked);
      if (reasons.length > 0) throw new BrokerMoveRefused(reasons);
    } finally {
      this.#ctx.facets.delete(BROKER_FACET);
    }
  }

  /**
   * What a supervisor would refuse for good, which the object form never asks. Returns the
   * scopes it may reach: those that handed off here, each with a mark. A relayed message names its sender's scope.
   */
  #refuseStrangers(): { tenantId: string; scopes: string[] } {
    const pin = this.#forms.pin(this.#ctx);
    if ('refused' in pin) throw new BrokerMoveRefused([pin.refused]);
    const { sql } = this.#ctx.storage;
    const tenants = sql.exec('SELECT tenant_id FROM broker_marks UNION SELECT tenant_id FROM broker_messages').toArray();
    if (tenants.some((r) => r.tenant_id !== pin.tenantId)) throw new BrokerMoveRefused(['it holds messages of another tenant than its name says']);
    return { tenantId: pin.tenantId, scopes: sql.exec('SELECT DISTINCT scope_id FROM broker_marks').toArray().map((r) => String(r.scope_id)) };
  }

  /** The object's own storage as an end; for an attempt, the end the way back writes. */
  #object(attempt?: string): BrokerEnd {
    const over = { open: () => this.#forms.view(this.#ctx) };
    return new BrokerEnd(this.#ctx.storage, attempt === undefined ? over : { ...over, attempt: () => attempt, clears: true });
  }

  /** One attempt, from the move's alarm. */
  async #move(): Promise<void> {
    this.#door = 'stopped';
    let m = this.#moving!;
    try {
      // Whatever becomes of this instance, the move is woken again.
      await this.#wake(Date.now() + this.#timing.retryMs);
      const attempt = ulid();
      // Without the note an attempt before this one may have left: with it, an ordinary stop would open shut.
      const { pointRead: _, ...unread } = m;
      m = { ...unread, attempt, attempts: m.attempts + 1, stoppedAt: m.stoppedAt ?? Date.now() };
      this.#moving = m;
      this.#ctx.storage.kv.put(BROKER_MOVING_KEY, m);
      const copied = await this.#before(m.deadline, this.#copy(m, attempt));
      if (m.to === 'facet') await this.#switchThere(m, attempt, copied, await this.#point(m, attempt));
      else await this.#switchBack(m, attempt, copied);
    } catch (err) {
      if (this.#left()) throw err;
      if (isFinal(err) || Date.now() >= m.deadline) {
        this.#giveUp(m, err instanceof Error ? err.message : String(err));
        this.#door = 'open';
      } else {
        console.error('substrat: an attempt to move this delivery broker failed; another follows', err);
        await this.#wake(Date.now() + this.#timing.retryMs);
      }
    }
  }

  /** Read afresh: the switch shuts the door inside the call it is asked after. */
  #left(): boolean {
    return this.#door === 'left';
  }

  async #copy(m: Moving, attempt: string): Promise<BrokerCopyReport> {
    if (this.#inside > 0) await new Promise<void>((resolve) => (this.#emptied = resolve));
    this.#still(attempt);
    if (m.to === 'facet') {
      this.#refuseStrangers();
      // Whatever an attempt before this one left.
      this.#ctx.facets.delete(BROKER_FACET);
      return copyBroker(this.#object(), this.#held(this.#forms.end(this.#ctx, attempt), attempt), attempt, m.asked);
    }
    this.#endFacet();
    return copyBroker(this.#forms.end(this.#ctx, attempt), this.#held(this.#object(attempt), attempt), attempt, m.asked);
  }

  /** The target, for as long as this attempt is the one that may write. */
  #held(end: BrokerTarget, attempt: string): BrokerTarget {
    return {
      begin: (a) => (this.#still(attempt), end.begin(a)),
      take: (a, page) => (this.#still(attempt), end.take(a, page)),
      finish: (a, tail) => (this.#still(attempt), end.finish(a, tail)),
    };
  }

  #still(attempt: string): void {
    const m = this.#ctx.storage.kv.get<Moving>(BROKER_MOVING_KEY);
    if (m?.attempt !== attempt) throw new BrokerMoveEnded('another attempt took its place');
    if (Date.now() >= m.deadline) throw new BrokerMoveEnded('its deadline passed');
  }

  /** `work`, or the deadline: a call that never ends, inside the broker or in its facet, holds no move past it. */
  async #before<T>(deadline: number, work: Promise<T>, ended: () => Error = () => new BrokerMoveEnded('its deadline passed')): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(ended()), Math.max(0, deadline - Date.now()));
    });
    // The loser's own failure, later, is nobody's.
    work.catch(() => undefined);
    try {
      return await Promise.race([work, late]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** The object is the form: no facet may hold rows. `endedAt` of a move not long ago asks for one deletion more. */
  #noFacet(endedAt?: number): void {
    this.#ctx.facets.delete(BROKER_FACET);
    const again = endedAt === undefined ? 0 : endedAt + this.#timing.againMs;
    this.#again = again > Date.now() ? again : null;
  }

  /** The facet's instance only: its rows stay. */
  #endFacet(): void {
    this.#ctx.facets.abort(BROKER_FACET, new Error('this delivery broker is being moved'));
  }

  /**
   * The object's bookmark with its rows whole and the note among them: a recovery to it opens shut. A move goes on
   * without one, where the runtime has none or does not answer, and then cannot be put back.
   */
  async #point(m: Moving, attempt: string): Promise<string | null> {
    const { storage } = this.#ctx;
    this.#still(attempt);
    storage.kv.put<Moving>(BROKER_MOVING_KEY, { ...m, pointRead: true });
    const bookmark = await this.#bookmark(m.deadline);
    this.#still(attempt);
    if (bookmark === null) storage.kv.put<Moving>(BROKER_MOVING_KEY, m);
    return bookmark;
  }

  /** The object's own, its writes confirmed first; null where none is read by then. */
  async #bookmark(deadline: number): Promise<string | null> {
    const { storage } = this.#ctx;
    try {
      return (await this.#before(deadline, storage.sync().then(() => pitrOf(storage).getCurrentBookmark?.()))) || null;
    } catch (err) {
      console.error('substrat: this delivery broker could not read its recovery point', err);
      return null;
    }
  }

  async #switchThere(m: Moving, attempt: string, copied: BrokerCopyReport, bookmark: string | null): Promise<void> {
    const { storage } = this.#ctx;
    const { tenantId, scopes } = this.#refuseStrangers();
    await storage.transaction(async () => {
      this.#still(attempt);
      this.#object().clear();
      storage.kv.delete(BROKER_FAILED_PASSES_KEY);
      storage.sql.exec(`CREATE TABLE ${SUPERVISOR_MARKER_TABLE} (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
      const put = (key: string, value: string) =>
        storage.sql.exec('INSERT OR IGNORE INTO _substrat_supervisor (key, value) VALUES (?, ?)', key, value);
      put('served_since', new Date().toISOString());
      for (const scopeId of scopes) put(`scope:${scopeId}`, tenantId);
      if (copied.wakeAt !== null) put('want_at', String(copied.wakeAt));
      this.#record(m, 'moved', null, copied, bookmark === null ? undefined : { bookmark, deadline: m.deadline, switchedAt: Date.now() });
      // One is armed whatever the broker is waiting for: the new form's first alarm settles it.
      await this.#wake();
    });
    await this.#restart();
  }

  async #switchBack(m: Moving, attempt: string, copied: BrokerCopyReport): Promise<void> {
    const { storage } = this.#ctx;
    const switched = { rows: copied.rows, bytes: copied.bytes };
    await storage.transaction(async () => {
      this.#still(attempt);
      storage.sql.exec(`DROP TABLE ${SUPERVISOR_MARKER_TABLE}`);
      storage.kv.put<Moving>(BROKER_MOVING_KEY, { ...m, switched });
      await this.#wake();
    });
    await this.#restart(() => this.#finishBack(m, switched));
  }

  /**
   * The facet's rows, and then the mark: in that order, so a stop between leaves the mark to come back for them.
   * The wake the switch armed is the next opening's.
   */
  #finishBack(m: Moving, copied: Pick<BrokerCopyReport, 'rows' | 'bytes'>): void {
    this.#ctx.facets.delete(BROKER_FACET);
    this.#ctx.storage.transactionSync(() => this.#record(m, 'moved', null, copied));
    this.#moving = null;
  }

  /** Confirmed first: an abort can lose a write that is not. Where that fails, the next opening reads what is there. */
  async #restart(confirmed?: () => void): Promise<void> {
    this.#door = 'left';
    try {
      await this.#ctx.storage.sync();
      confirmed?.();
      if (confirmed) await this.#ctx.storage.sync();
    } finally {
      this.#ctx.abort('this delivery broker moved to its other form');
    }
  }

  /** The half copy goes, and the source, whole, is the broker again. */
  #giveUp(m: Moving, why: string): void {
    const { storage, facets } = this.#ctx;
    if (m.to === 'facet') facets.delete(BROKER_FACET);
    else this.#endFacet();
    storage.transactionSync(() => {
      if (m.to === 'object') this.#object().clear();
      // The form stays, and with it where it can be put back to.
      this.#record(m, 'given up', why, { rows: 0, bytes: 0 }, this.#last()?.point);
      // For the broker's own work, which the move held up; and with the record, so that whatever ends this
      // instance the object opens again and deletes the half copy.
      void this.#wake();
    });
    this.#moving = null;
    if (m.to === 'facet') this.#again = Date.now() + this.#timing.againMs;
    console.error(`substrat: a delivery broker was not moved: ${why}`);
  }

  /** How a move ended, in place of its mark. */
  #record(
    m: Pick<Moving, 'to' | 'attempts' | 'askedAt' | 'stoppedAt'>,
    result: BrokerLastMove['result'],
    why: string | null,
    copied: Pick<BrokerCopyReport, 'rows' | 'bytes'>,
    point?: BrokerPoint,
  ): void {
    const now = Date.now();
    this.#ctx.storage.kv.delete(BROKER_MOVING_KEY);
    this.#ctx.storage.kv.put<BrokerLastMove>(BROKER_LAST_MOVE_KEY, {
      to: m.to, result, why, rows: copied.rows, bytes: copied.bytes, attempts: m.attempts, askedAt: m.askedAt, endedAt: now,
      stoppedMs: m.stoppedAt === undefined ? 0 : now - m.stoppedAt,
      ...(point === undefined ? {} : { point }),
    });
  }

  /** The one call the platform's supplied class forwards, for a move and for the door. `call` was parsed at the deployment's own door. */
  async moveCall(call: BrokerMoveCall): Promise<unknown> {
    switch (call.do) {
      case 'state': return this.moveState();
      case 'ask': return this.askMove(call.to, { peerCalls: call.peerCalls, limit: call.limit }, call.lastMoment);
      case 'scopes': return this.scopesHeld();
      case 'shut': return this.shut();
      case 'put-back': return this.putBack(call.since);
      case 'undo': return this.undoPutBack(call.bookmark);
      case 'cancel': return this.cancelShut(call.erasures);
      case 'open': return this.openAgain({ erasures: call.erasures, counters: call.counters, ...(call.counts ? { counts: call.counts as BrokerCountDay[] } : {}) });
    }
  }

  // -- the door: staff's calls -------------------------------------------------------------

  /** The scopes this object's own rows name, whose erasures the platform collects before `openAgain`. */
  scopesHeld(): BrokerScopeRef[] {
    if (this.#left()) throw new BrokerMoving();
    return scopesNamed(this.#ctx.storage.sql);
  }

  /**
   * Shut the facet, and only then read what a recovery of the object would not bring along: a message taken or an
   * erasure answered after the read would be in nobody's list. Asked again, it reads again. The platform holds the
   * script before it asks, since a version without this code knows nothing of the note.
   */
  async shut(): Promise<BrokerShutReport> {
    return this.#alone(async () => {
      const { storage } = this.#ctx;
      const point = this.#last()?.point;
      const note = storage.kv.get<PuttingBack>(BROKER_SHUT_KEY);
      if (this.#moving) throw new BrokerMoveRefused(['a move of this broker is running, or was stopped']);
      if (this.#form !== 'facet' || note?.deleting) throw new BrokerMoveRefused(['this broker is not a facet']);
      if (!point) throw new BrokerMoveRefused(['there is no recovery point of the move that made this broker a facet']);
      if (Date.now() < point.deadline + this.#timing.oldMs) throw new BrokerMoveRefused(['the move that made this broker a facet is too recent']);
      const read = () => this.#bookmark(Date.now() + this.#timing.checkMs);
      // Before anything is shut: whether this runtime has recovery points at all.
      if ((await read()) === null) throw new BrokerMoveRefused(['no recovery point can be read here']);
      const shut = note ?? { at: Date.now() };
      storage.kv.put<PuttingBack>(BROKER_SHUT_KEY, shut);
      this.#shut = shutBy(shut, null, true, this.#timing.oldMs);
      // What is inside ends by itself, or with the facet: then it was never answered.
      if (this.#inside > 0) {
        const emptied = new Promise<void>((resolve) => (this.#emptied = resolve));
        await this.#before(Date.now() + this.#timing.checkMs, emptied).catch(() => undefined);
      }
      this.#endFacet();
      const undo = await read();
      if (undo === null) throw new BrokerMoveRefused(['no recovery point could be read for undoing this; it stays shut']);
      const leaves = await this.#before(Date.now() + this.#timing.deadlineMs, facetLeaves(this.#forms.end(this.#ctx, ulid()), point.switchedAt), () =>
        new BrokerMoveRefused(['the facet did not answer; it stays shut']),
      );
      this.#endFacet();
      return { since: shut.at, bookmark: point.bookmark, undo, ...leaves };
    });
  }

  /** Recover the object to where its rows were whole. It comes back shut, by the move's own mark. `since`: of the `shut` whose loss was accepted. */
  async putBack(since: number): Promise<void> {
    await this.#alone(async () => {
      const point = this.#last()?.point;
      if (this.#shut?.next !== 'put back, or cancel' || !point) throw new BrokerMoveRefused(['this broker is not shut to be put back']);
      if (this.#shut.since !== since) throw new BrokerMoveRefused(["it answered and was shut again since what was accepted was read: read its state again"]);
      await this.#recoverTo(point.bookmark);
    });
  }

  /** Back to the facet, still shut: `undo` is the platform's, from what `shut` answered. */
  async undoPutBack(undo: string): Promise<void> {
    await this.#alone(async () => {
      if (!this.#shut || this.#form !== 'object') throw new BrokerMoveRefused(['this broker was not put back']);
      if (this.#ctx.storage.kv.get<PuttingBack>(BROKER_SHUT_KEY)?.deleting) throw new BrokerMoveRefused(['its facet is being deleted: it can only be opened again']);
      await this.#recoverTo(undo);
    });
  }

  /**
   * The facet answers again, as before `shut`, after `erasures`, which the platform names where the facet may have
   * missed one. They run through the form itself, which nobody else reaches while this is shut.
   */
  async cancelShut(erasures: readonly BrokerErasureTarget[] = []): Promise<void> {
    await this.#alone(async () => {
      if (this.#shut?.next !== 'put back, or cancel') throw new BrokerMoveRefused(['this broker is not shut to be put back']);
      const facet = erasures.length > 0 ? (this.#forms.supervisor(this.#ctx) as Broker) : null;
      for (const target of erasures) await facet!.eraseSubject!(target);
      await this.#reopen(() => undefined);
    });
  }

  /**
   * The object answers again: every erasure runs first, over its own rows, then the facet goes, then the notes. A stop
   * anywhere leaves it shut, and the same call finishes. `given` is the platform's, and whole: where it could not
   * read every list, it does not ask.
   */
  async openAgain(given: BrokerReopening): Promise<void> {
    await this.#alone(async () => {
      const shut = this.#shut;
      const { storage } = this.#ctx;
      if (!shut) throw new BrokerMoveRefused(['this broker is not shut']);
      if (this.#form !== 'object') throw new BrokerMoveRefused(['this broker is still a facet: put it back, or cancel']);
      readyRows(storage, given);
      storage.kv.put<PuttingBack>(BROKER_SHUT_KEY, { at: shut.since, deleting: true });
      await storage.sync();
      this.#ctx.facets.delete(BROKER_FACET);
      await storage.sync();
      const m = this.#moving ?? { attempts: 0, askedAt: shut.since };
      await this.#reopen(() => this.#record({ ...m, to: 'object', stoppedAt: shut.since }, 'put back', shut.why, { rows: 0, bytes: 0 }));
    });
  }

  /** The notes gone and a wake armed, in one; then a new instance, which opens the form. */
  async #reopen(also: () => void): Promise<void> {
    const { storage } = this.#ctx;
    await storage.transaction(async () => {
      storage.kv.delete(BROKER_SHUT_KEY);
      also();
      await this.#wake(Date.now() + WAKE_AFTER_MS);
    });
    await storage.sync();
    this.#restartAfterAnswer();
  }

  /** A failed ask may have been taken all the same, and then this instance's writes are discarded: it ends either way. */
  async #recoverTo(bookmark: string): Promise<void> {
    const recover = pitrOf(this.#ctx.storage);
    if (typeof recover.onNextSessionRestoreBookmark !== 'function') throw new BrokerMoveRefused(['this runtime has no recovery points']);
    try {
      await recover.onNextSessionRestoreBookmark(bookmark);
    } finally {
      this.#restartAfterAnswer();
    }
  }

  #restartAfterAnswer(): void {
    this.#door = 'left';
    setTimeout(() => this.#ctx.abort('this delivery broker opens again'), ANSWER_FIRST_MS);
  }
}

// The broker's RPC surface, as the platform's supplied class forwards it.
for (const name of brokerRpcMethods()) {
  Object.defineProperty(MovableBroker.prototype, name, {
    value: function (this: MovableBroker, ...args: unknown[]) {
      return this.call(name, args);
    },
    writable: true,
    configurable: true,
  });
}
