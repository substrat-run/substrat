import { armAlarmNoLaterThan, runAlarm, setAlarmAfterRunning } from '@substrat-run/kernel/alarm';
import { DurableObject } from 'cloudflare:workers';
import type { ScopeId, TenantId } from '@substrat-run/contracts';

/**
 * How long one producer's cross-vertical kicks coalesce (#1705 PR 2): after a pass STARTS, the
 * next may start no sooner than this. A burst inside the window costs the pass that started it
 * plus one trailing pass at the window's end, fleet-wide. It is not per isolate, because one
 * Durable Object per producer holds the bit.
 */
export const CROSS_VERTICAL_KICK_WINDOW_MS = 5_000;

/**
 * The longest a failed pass's ask waits before it is tried again. A pass that throws keeps what it
 * was asked for, and each failure in a row doubles the window before the next one, up to this, so a
 * producer whose pass keeps failing costs one pass per this long rather than one per window.
 */
export const KICK_FAILED_PASS_MAX_MS = 15 * 60_000;

/**
 * What one kick did: started a pass, joined the one running, or left it for the window's end. `rested` is
 * `deferred` by a kick that ended a rest: the last pass found the producer held (`KickPassOutcome.rest`).
 */
export type KickOutcome = 'ran' | 'coalesced' | 'deferred' | 'rested';

/** The producer a kick names: the scope the router resolved, and its tenant. Nothing else. */
export interface KickProducer {
  tenantId: TenantId;
  scopeId: ScopeId;
}

/**
 * What the pass is asked to do, as the kicks since the last pass named it (K-69): `null` is
 * everything, which is what a kick naming nothing asks for, as every kick did before kicks could
 * name anything. Otherwise the union of the names the kicks gave.
 */
export type KickWants = ReadonlySet<string> | null;

/** The RPC surface a `defineKickCoalescerDO` class exposes over its stub. */
export interface KickCoalescerDo {
  /**
   * `wants` (K-69): what this kick asks the pass for. Absent, everything. A pass is handed the union
   * of what the kicks it covers asked for, so one kind of work never runs because another was asked.
   */
  kick(tenantId: TenantId, scopeId: ScopeId, wants?: readonly string[]): Promise<KickOutcome>;
}

/**
 * What a pass reports: `more`, the work it had left (#3365, K-69); `later: false`, nothing for its
 * return to come back for (K-74); `keep`, names its return must ask for as well, which only the pass
 * learned (D-90 §5: a call it started that the return must follow). `keep` joins a stored return only.
 * `drop`, names the return need not ask for any more (a call that settled), taken out of a stored return before `keep` joins it.
 *
 * `gone`: the producer no longer exists and never will again, so its object ends here. Its alarm and all
 * it stores are deleted, a subclass's own keys, a stored return and a kick made during the pass included.
 * Only for a producer the pass has read as gone: one it could not read is a pass that throws, which keeps
 * the ask.
 *
 * `rest`: the producer is held (it may come back), so nothing can be done for it now. What `wants` names,
 * and what a stored return would ask for, stays asked, and is tried again `ms` after this pass started, or
 * at the window's end once anything kicks: whoever brings the producer back kicks it. Said alone.
 */
export interface KickPassOutcome {
  more?: boolean | readonly string[];
  later?: false;
  keep?: readonly string[];
  drop?: readonly string[];
  gone?: true;
  rest?: { ms: number; wants: readonly string[] };
}

export interface KickCoalescerConfig<Env> {
  /** Default {@link CROSS_VERTICAL_KICK_WINDOW_MS}. */
  windowMs?: number;
  /**
   * One pass for this producer. CODE-TIME, closed over like `definePlatformSweeperDO`'s
   * `sweep`, since a Durable Object cannot receive a closure over RPC. It is where the
   * authority lives: the deployment runs `runCrossVerticalFrom` here with the same reach and
   * gates as its sweep, so this object decides only WHEN, never what or for whom.
   * `returns`: which return in a row (`later`) this pass is, or 0 when a kick asked for it.
   * `storage`: this object's own storage, for what a pass remembers about its producer between passes
   * (#3540: the due note the index last took). The keys this object keeps its own state under are
   * `state` and those of its subclass; a pass keeps to keys of its own.
   */
  run(env: Env, producer: KickProducer, wants: KickWants, returns: number, storage: DurableObjectStorage): Promise<void | KickPassOutcome>;
  /**
   * #3365: every pass runs from the alarm, never inside the kick. A kick only marks the producer
   * dirty and arms the alarm (at once when no pass started within the window), so a pass is never
   * bound by its caller's lifetime — a router's `waitUntil`, which cut a drain off at ~30 s and
   * cancelled the connector call in flight. Default false: the kick runs the pass it starts, as the
   * cross-vertical kick always has.
   */
  passesFromAlarm?: boolean;
  /**
   * K-74: work a pass may have to leave for a later one that no kick will ask for (a provider's
   * `Retry-After`, a person who has not answered yet). `of` names what to ask for then, from what a
   * pass was asked; null where that pass leaves nothing. It is stored before the pass runs, so a pass
   * cut off or one that threw is come back for too, and `run` answering `later: false` drops it. The
   * n-th return in a row waits the n-th of `waitsMs`, the last one from there on. A kick's pass starts
   * them when none is stored and leave a stored one's time as it is, so a busy producer's kicks do not
   * bring back the early ones; what they name joins it (D-90 §5), so no later pass loses a name.
   */
  later?: { waitsMs: readonly number[]; of(wants: KickWants): readonly string[] | null };
  /**
   * A pass that threw. Never rethrown, and the ask is not lost: it is stored again, and tried at the end
   * of a window that doubles with each failure in a row (up to {@link KICK_FAILED_PASS_MAX_MS}).
   */
  onError?(err: unknown, env: Env): void;
}

/** The one instance per producer: `ns.get(ns.idFromName(kickCoalescerName(tenantId, scopeId)))`. */
export function kickCoalescerName(tenantId: TenantId, scopeId: ScopeId): string {
  return `${tenantId}:${scopeId}`;
}

interface KickState {
  producer: KickProducer;
  /** When the last pass started, epoch ms. Stored, so an eviction does not reset the window. */
  lastStartedAt: number;
  /** A kick arrived that the last pass may not have covered. */
  dirty: boolean;
  /**
   * K-69: what the kicks since the last pass asked for. `null` (or absent, as in a state stored before
   * kicks could name anything) is everything; a list is the union of the names given.
   */
  wants?: string[] | null;
  /** K-74: the pass this object runs by itself (`later`): when, what it asks for, and how many in a row before it. */
  later?: { at: number; wants: readonly string[]; returns: number };
  /**
   * How many passes in a row threw. Absent after a pass that ran through, so a healthy producer stores
   * nothing more than it did; each one doubles the window before the next pass (`windowAfter`).
   */
  failures?: number;
  /** The producer was held at the last pass (`KickPassOutcome.rest`): when its kept ask is tried again without a kick, epoch ms. */
  restsUntil?: number;
}

/** Fold one kick's ask into what the next pass is asked for. Everything absorbs any list. */
function wantsUnion(prior: KickState, wants: readonly string[] | null): string[] | null {
  if (wants === null) return null;
  const known = prior.dirty ? prior.wants : [];
  if (known === null || known === undefined) return prior.dirty ? null : [...wants];
  return [...new Set([...known, ...wants])].sort();
}

/** Two lists of names as one, each once, sorted as `wantsUnion` sorts. */
function namesUnion(a: readonly string[], b: readonly string[]): string[] {
  return [...new Set([...a, ...b])].sort();
}

/**
 * `defineKickCoalescerDO` — the global bound on the router kick (#1705 PR 2).
 *
 * The kick is raised by a response header that tenant code sets, so a vertical can raise it on
 * every response it serves. Each one is a producer-scoped cross-vertical pass: a directory read,
 * registry reads, and up to `maxConsumers × (1 + 2 × sources)` `/internal` calls. The phase caps
 * one pass, not passes per unit of time. This object is that second cap, and it holds nothing
 * else: no authority and no data, only a start time and a dirty bit.
 *
 * - A kick with no pass running and none started within the window starts one, and waits for it.
 * - A kick while a pass runs marks the producer dirty and returns at once. When the pass ends,
 *   a dirty producer gets one trailing pass at the window's end, by alarm.
 * - A kick inside the window marks it dirty and returns at once. The same alarm runs the
 *   trailing pass.
 *
 * So passes for one producer start at least `windowMs` apart. A burst of N kicks costs one pass
 * plus one trailing pass, and nothing a tenant sends can raise that. The trailing pass is what
 * keeps coalescing lossless: an event committed after the first pass read its outbox is still
 * moved within one window, not left for the next sweep.
 */
export function defineKickCoalescerDO<Env>(
  config: KickCoalescerConfig<Env>,
): new (ctx: DurableObjectState, env: Env) => DurableObject<Env> & KickCoalescerDo {
  const windowMs = config.windowMs ?? CROSS_VERTICAL_KICK_WINDOW_MS;
  /** The window after a pass: `windowMs`, doubled for each pass in a row that threw, up to the cap, never below `windowMs`. */
  const windowAfter = (failures = 0): number =>
    failures === 0 ? windowMs : Math.max(windowMs, Math.min(Math.max(windowMs, 1_000) * 2 ** failures, KICK_FAILED_PASS_MAX_MS));
  return class KickCoalescerDO extends DurableObject<Env> {
    /** The in-flight pass, when one is running. */
    #running: Promise<void> | null = null;

    async kick(tenantId: TenantId, scopeId: ScopeId, wants?: readonly string[]): Promise<KickOutcome> {
      const prior = await this.ctx.storage.get<KickState>('state');
      // A kick ends a rest: what was kept is asked for with it.
      const { restsUntil: rested, ...base }: KickState = prior ?? { producer: { tenantId, scopeId }, lastStartedAt: 0, dirty: false };
      const state: KickState = { ...base, wants: wantsUnion(base, wants ?? null) };
      if (this.#running) {
        await this.#keepDirty(prior, state);
        return 'coalesced';
      }
      const now = Date.now();
      if (config.passesFromAlarm || now - state.lastStartedAt < windowAfter(state.failures)) {
        await this.#keepDirty(prior, state);
        // A kick's due window end is set for now (after a due time this object set already), so its pass runs at once; one made while this object's
        // alarm runs is set after the time that run is for.
        await this.#armFor(state.lastStartedAt, state.failures);
        return rested === undefined ? 'deferred' : 'rested';
      }
      await this.#pass(state);
      return 'ran';
    }

    /**
     * The window's end: the trailing pass if a kick arrived that no pass has covered, and
     * otherwise the end of this object. Its state is deleted, so a producer that kicked once
     * leaves nothing of the coalescer's behind. That waits for the window's end, so a kick after
     * the delete may run at once without breaking the bound. Only its own key: a subclass that
     * keeps something of its own across windows (#3461) keeps it.
     */
    /** The handler's sets know the time it runs for (`runAlarm`): a next alarm is always later than it. */
    async alarm(info?: AlarmInvocationInfo): Promise<void> {
      await runAlarm(this.ctx.storage, info, () => this.#alarm());
    }

    async #alarm(): Promise<void> {
      const state = await this.ctx.storage.get<KickState>('state');
      if (!state || this.#running) return;
      if (state.restsUntil !== undefined && state.restsUntil > Date.now()) {
        await armAlarmNoLaterThan(this.ctx.storage, state.restsUntil);
        return;
      }
      // The window holds even against an early alarm: re-arm for its end rather than act.
      if (Date.now() - state.lastStartedAt < windowAfter(state.failures)) {
        await this.#armFor(state.lastStartedAt, state.failures);
        return;
      }
      if (state.dirty) {
        // K-74: a return that is due joins the pass, so work that keeps asking for its next pass (a lake
        // backlog, one batch a run) does not keep it waiting. A pass asked for everything names nothing to join.
        const due = state.later && state.later.at <= Date.now() && state.wants ? state.later : undefined;
        if (due) await this.#pass({ ...state, wants: wantsUnion(state, due.wants) }, config.later?.of(new Set(state.wants)) === null);
        else await this.#pass(state);
        return;
      }
      if (state.later) {
        if (state.later.at <= Date.now()) await this.#pass({ ...state, wants: [...state.later.wants] }, true);
        else await setAlarmAfterRunning(this.ctx.storage, state.later.at);
        return;
      }
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.delete('state');
    }

    async #pass(state: KickState, isReturn = false): Promise<void> {
      const startedAt = Date.now();
      const wants: KickWants = state.wants === null || state.wants === undefined ? null : new Set(state.wants);
      const left = config.later?.of(wants);
      const held = state.later;
      let later = held;
      // A return that is due is done by this pass, a kick's included; one that is not keeps its time.
      if (left && (!held || held.at <= startedAt)) {
        const returns = held ? held.returns + 1 : 0;
        later = { at: startedAt + config.later!.waitsMs[Math.min(returns, config.later!.waitsMs.length - 1)]!, wants: left, returns };
      } else if (left && held) {
        // D-90 (§5): its time stays, and what this pass names joins what it asks for.
        later = { ...held, wants: namesUnion(held.wants, left) };
      }
      const { failures: failedBefore = 0, restsUntil: _rested, ...unfailed } = state;
      await this.ctx.storage.put<KickState>('state', { ...unfailed, lastStartedAt: startedAt, dirty: false, wants: [], ...(later ? { later } : {}) });
      let failures = 0;
      let gone = false;
      let restsUntil: number | undefined;
      this.#running = (async () => {
        try {
          const outcome = await config.run(this.env, state.producer, wants, isReturn ? (later?.returns ?? 0) : 0, this.ctx.storage);
          if (outcome?.gone) {
            gone = true;
            return;
          }
          if (outcome?.rest) {
            const now = await this.ctx.storage.get<KickState>('state');
            if (now) {
              const { later: returning, ...rest } = now;
              // A kick made during the pass may be the one that says the producer is back: the window's end asks again.
              if (!now.dirty) restsUntil = startedAt + outcome.rest.ms;
              await this.ctx.storage.put<KickState>('state', {
                ...rest, dirty: true, wants: wantsUnion(now, namesUnion(outcome.rest.wants, returning?.wants ?? [])),
                ...(restsUntil === undefined ? {} : { restsUntil }),
              });
            }
            return;
          }
          if (left && outcome?.later === false) {
            const now = await this.ctx.storage.get<KickState>('state');
            if (now) {
              const { later: _done, ...rest } = now;
              await this.ctx.storage.put('state', rest);
            }
          } else if (outcome?.keep?.length || outcome?.drop?.length) {
            const now = await this.ctx.storage.get<KickState>('state');
            const still = now?.later?.wants.filter((w) => !outcome.drop?.includes(w));
            if (now?.later && still) await this.ctx.storage.put('state', { ...now, later: { ...now.later, wants: namesUnion(still, outcome.keep ?? []) } });
          }
          // #3365: the pass stopped with work left (a deadline, its last round). Dirty again, so
          // the alarm at this window's end runs the next one, and so on until a pass finishes.
          // K-69: `more` may name the part that had more, and the next pass is asked for that part
          // alone (beside whatever kicks arrived meanwhile); `true` asks for everything, as before.
          const more = outcome?.more;
          if (more === true || (Array.isArray(more) && more.length > 0)) {
            const now = await this.ctx.storage.get<KickState>('state');
            if (now) await this.ctx.storage.put('state', { ...now, wants: wantsUnion(now, more === true ? null : (more as readonly string[])), dirty: true });
          }
        } catch (err) {
          // The pass's ask is not lost, a hook that throws included: dirty again with what it was asked for (beside what kicks asked
          // meanwhile), so the alarm at the end of a longer window tries it again. What a stored return
          // (`later`) already comes back for is left to it, as before.
          const kept = wants === null ? null : [...wants].filter((w) => !left?.includes(w));
          if (kept === null || kept.length > 0) {
            failures = failedBefore + 1;
            const now = await this.ctx.storage.get<KickState>('state');
            if (now) await this.ctx.storage.put('state', { ...now, wants: wantsUnion(now, kept), dirty: true, failures });
          }
          config.onError?.(err, this.env);
        }
      })();
      try {
        await this.#running;
      } finally {
        this.#running = null;
        if (gone) {
          await this.ctx.storage.deleteAlarm();
          await this.ctx.storage.deleteAll();
        } else if (restsUntil !== undefined) {
          await armAlarmNoLaterThan(this.ctx.storage, restsUntil);
        } else {
          // Always, at this window's end: the alarm runs the trailing pass if a kick arrived since
          // this one started, and clears this object's storage if none did.
          await this.#armFor(startedAt, failures);
        }
      }
    }

    /**
     * Store the kick's ask as dirty, unless the stored state already is exactly that: a kick that
     * repeats an ask already held (dirty, the same wants) writes nothing. Only the put is skipped;
     * the caller arms the window's end as before.
     */
    async #keepDirty(prior: KickState | undefined, state: KickState): Promise<void> {
      const next: KickState = { ...state, dirty: true };
      if (prior !== undefined && JSON.stringify(prior) === JSON.stringify(next)) return;
      await this.ctx.storage.put('state', next);
    }

    /** Arm the trailing pass for the end of the window that started at `startedAt`, after `failures` in a row. */
    async #armFor(startedAt: number, failures?: number): Promise<void> {
      await armAlarmNoLaterThan(this.ctx.storage, startedAt + windowAfter(failures));
    }
  };
}
