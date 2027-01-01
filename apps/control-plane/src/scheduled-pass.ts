/**
 * One scheduled pass at a time, and each cron slot once (#4189).
 *
 * A cron slot can be delivered again after its pass finished, together with a later slot: in ten days
 * of prod, eleven slots started two passes at once. Two passes read the same pending work and both do
 * it, and not all of it is safe to do twice: mail is sent before its intent is settled.
 *
 * The claim is one key in one instance of the drain object's class, so it needs no table and no class
 * of its own. It goes with the pass, which K-69 removes.
 */

import type { PlatformActorId } from '@substrat-run/contracts';
import type { AccessSummaryKeeper, HostAdmin, KeptAccessSummary } from '@substrat-run/kernel';

/**
 * How long a claim holds without being released. A pass that exhausts its isolate never releases, so
 * this has to end before the next slot, fifteen minutes on, with room for a slot that starts late.
 * The longest pass seen ran under eleven minutes.
 */
export const SCHEDULED_PASS_CLAIM_MS = 13 * 60_000;

/**
 * Whether this is the pass scheduled in the first quarter of an hour, for work an hourly look is enough
 * for. A pass whose time is unknown counts as one, so such work is never left out by a missing time.
 */
export function firstPassOfHour(scheduledTime: number | undefined): boolean {
  return typeof scheduledTime !== 'number' || !Number.isFinite(scheduledTime) || new Date(scheduledTime).getUTCMinutes() < 15;
}

/** The instance that holds the claim, which no scope's drain object can be named. */
export const SCHEDULED_PASS_OBJECT = 'scheduled-pass';

/** K-73: a running pass's access summary, one key per pass, in the instance that holds the claim. */
export const PASS_SUMMARY_PREFIX = 'access-summary:';

/**
 * How old an open summary's start is before its pass counts as dead. Cloudflare ends a cron invocation
 * after fifteen minutes, so past this no pass can still be running and about to write its own row.
 * A pass that died early is therefore found by the second pass after it, not always the first.
 */
export const PASS_SUMMARY_DEAD_MS = 16 * 60_000;

/** How many dead passes one pass writes the row of. */
const PASS_SUMMARY_UNFINISHED_MAX = 20;

/** The claim object's half of a pass's kept summary (`PlatformDrainKickDO`). */
export interface PassSummaryStore {
  keepPassSummary(summary: KeptAccessSummary): Promise<void>;
  dropPassSummary(id: string): Promise<void>;
  listPassSummaries(): Promise<KeptAccessSummary[]>;
}

/** The kept summaries whose pass is dead at `now`, oldest first. */
export function deadPassSummaries(kept: readonly KeptAccessSummary[], now: number): KeptAccessSummary[] {
  return kept
    .filter((k) => now - Date.parse(k.since) >= PASS_SUMMARY_DEAD_MS)
    .sort((a, b) => a.since.localeCompare(b.since))
    .slice(0, PASS_SUMMARY_UNFINISHED_MAX);
}

/** Keeps a pass's summary in the claim object. A stub per call, never held. */
export function passSummaryKeeper(store: () => PassSummaryStore): AccessSummaryKeeper {
  return {
    keep: async (summary) => store().keepPassSummary(summary),
    drop: async (id) => store().dropPassSummary(id),
    unfinished: async () => deadPassSummaries(await store().listPassSummaries(), Date.now()),
  };
}

export interface ScheduledPassState {
  /** The newest slot a pass was started for, epoch ms. Null until a claim names one. */
  slot: number | null;
  /**
   * The pass running now, and when its claim stops holding. Null when none is. `startedAt` is absent in
   * a value stored before it was kept: the claim's length gives it back.
   */
  running: { holder: string; until: number; startedAt?: number } | null;
  /**
   * Passes that started, were never released and whose claim ran out, while one may still be running: a
   * pass can start late and Cloudflare ends a cron invocation after fifteen minutes, so the next slot can
   * arrive beside it. Each keeps its holder, so that pass's own release, when it does end, clears it.
   * Oldest first, a few at most. Absent when there is none.
   */
  unclosed?: { holder: string; startedAt: number }[];
}

/** `claimed`, or why not: the slot (or a newer one) already had its pass, or one is running. */
export type ScheduledPassClaim = 'claimed' | 'slot-already-ran' | 'pass-running';

/** What a claim answers: the verdict, and, on `claimed`, when a pass that never released started. */
export interface ScheduledPassAnswer {
  claim: ScheduledPassClaim;
  /** ISO time a pass started that can no longer be running and never released; named once. */
  unclosedSince: string | null;
}

/**
 * Asked with `detailed`, the claim answers the object; asked without, the string it always did. A claim
 * object still on the other version of the code, at a deploy or a rollback, answers the string either way,
 * so the caller takes both (`answerOf`).
 */
export interface ScheduledPassClaims {
  claimScheduledPass(holder: string, slot: number | null, detailed?: boolean): Promise<ScheduledPassClaim | ScheduledPassAnswer>;
  releaseScheduledPass(holder: string): Promise<void>;
}

/** Either shape of a claim's answer, as the object. */
export function answerOf(answer: ScheduledPassClaim | ScheduledPassAnswer): ScheduledPassAnswer {
  return typeof answer === 'string' ? { claim: answer, unclosedSince: null } : answer;
}

/** How many passes that never released are carried at once. */
const UNCLOSED_MAX = 4;

/**
 * What a claim is answered, and the state after it. A slot older than the newest one started counts as
 * run: the pass reads what is pending now, so the newer pass did what the older one would have.
 */
export function decideScheduledPass(
  state: ScheduledPassState | undefined,
  ask: { holder: string; slot: number | null; now: number },
): { claim: ScheduledPassClaim; state: ScheduledPassState; unclosedSince: number | null } {
  const held = state ?? { slot: null, running: null };
  if (ask.slot !== null && held.slot !== null && ask.slot <= held.slot) return { claim: 'slot-already-ran', state: held, unclosedSince: null };
  if (held.running && ask.now < held.running.until) return { claim: 'pass-running', state: held, unclosedSince: null };
  // A claim that ran out with its pass never released is a pass that did not finish: its calls or its
  // time ran out, or a deploy ended it. It is named once, when no pass of that start can still be running
  // (`PASS_SUMMARY_DEAD_MS`); until then the mark is carried, since this claim replaces the one that held it.
  const carried = Array.isArray(held.unclosed) ? held.unclosed : [];
  const marks = held.running
    ? [...carried, { holder: held.running.holder, startedAt: held.running.startedAt ?? held.running.until - SCHEDULED_PASS_CLAIM_MS }]
    : carried;
  const dead = marks.filter((m) => ask.now - m.startedAt >= PASS_SUMMARY_DEAD_MS);
  const alive = marks.filter((m) => ask.now - m.startedAt < PASS_SUMMARY_DEAD_MS).slice(-UNCLOSED_MAX);
  return {
    claim: 'claimed',
    state: {
      slot: ask.slot ?? held.slot,
      running: { holder: ask.holder, until: ask.now + SCHEDULED_PASS_CLAIM_MS, startedAt: ask.now },
      ...(alive.length ? { unclosed: alive } : {}),
    },
    unclosedSince: dead.length ? Math.min(...dead.map((m) => m.startedAt)) : null,
  };
}

/** A release by `holder`: its claim, if it still holds it, and its mark, if it was carried: it did end. */
export function releaseScheduledPassState(state: ScheduledPassState | undefined, holder: string): ScheduledPassState | undefined {
  if (!state) return state;
  const carried = Array.isArray(state.unclosed) ? state.unclosed.filter((m) => m.holder !== holder) : [];
  const { unclosed: _, ...rest } = state;
  return { ...rest, running: state.running?.holder === holder ? null : state.running, ...(carried.length ? { unclosed: carried } : {}) };
}

/**
 * Claim the pass for `scheduledTime`: what releases it, or null when this delivery is to do nothing,
 * which is said in one line. Everything the platform owes rides this pass, so a claim that cannot be
 * asked for (the object unbound or unreachable) runs it, as every delivery did before.
 */
export async function claimScheduledPass(
  claims: ScheduledPassClaims | undefined,
  scheduledTime: number | undefined,
): Promise<{ release(): Promise<void>; unclosedSince: string | null } | null> {
  if (!claims) return { release: async () => {}, unclosedSince: null };
  const holder = crypto.randomUUID();
  const slot = typeof scheduledTime === 'number' && Number.isFinite(scheduledTime) ? scheduledTime : null;
  let unclosedSince: string | null = null;
  try {
    const answer = answerOf(await claims.claimScheduledPass(holder, slot, true));
    if (answer.claim !== 'claimed') {
      console.log(JSON.stringify({ scheduledPass: 'skipped', reason: answer.claim, slot: slot === null ? null : new Date(slot).toISOString() }));
      return null;
    }
    unclosedSince = answer.unclosedSince;
  } catch (err) {
    console.error('scheduled pass: the claim could not be asked for; the pass runs without it', err);
  }
  return {
    unclosedSince,
    release: () =>
      claims.releaseScheduledPass(holder).catch((err: unknown) => {
        console.error('scheduled pass: the claim was not released; it ends by itself', err);
      }),
  };
}

/** The ops-failure row a pass that did not finish is told by, and what the day's dedupe reads. */
export const PASS_UNCLOSED_OPERATION = 'platform.sweep';

/**
 * A pass that spent its calls cannot write what it could not finish, so the next one says so, first,
 * while its own calls are there: one ops-failure row and one mail, at most once a UTC day however many
 * passes in a row end that way (the day's row is what is looked for). Nothing here throws: a read, a
 * write or a mail that fails is logged, and the pass goes on. The text says a deploy can be the cause,
 * which the claim cannot tell from a cut.
 */
export async function reportUnclosedPass(opts: {
  unclosedSince: string;
  admin: Pick<HostAdmin, 'listOpsFailures' | 'recordOpsFailure'>;
  actor: PlatformActorId;
  /** Mails the digest. Answers its own outcome (it never throws); a throw counts as not sent. */
  mail: () => Promise<{ status: string }>;
  now?: () => Date;
}): Promise<{ result: 'reported' | 'already-today' | 'not-recorded'; mailed: boolean }> {
  const now = (opts.now ?? (() => new Date()))();
  const dayStart = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
  try {
    const today = await opts.admin.listOpsFailures(opts.actor, { operation: PASS_UNCLOSED_OPERATION, since: dayStart, limit: 1 });
    if (today.length > 0) return { result: 'already-today', mailed: false };
    await opts.admin.recordOpsFailure({
      actor: opts.actor,
      operation: PASS_UNCLOSED_OPERATION,
      stage: 'unclosed',
      code: null,
      message:
        `the scheduled pass started at ${opts.unclosedSince} did not report finishing: its calls or its time ran out, or a deploy ended it. ` +
        'The phases after the point it stopped did not run.',
    });
  } catch (err) {
    console.error('scheduled pass: an unfinished pass was not recorded', err instanceof Error ? err.message : String(err));
    return { result: 'not-recorded', mailed: false };
  }
  try {
    const outcome = await opts.mail();
    if (outcome.status !== 'skipped') console.log('failure-digest', outcome);
    return { result: 'reported', mailed: outcome.status === 'sent' };
  } catch (err) {
    console.error('scheduled pass: the mail about an unfinished pass failed', err instanceof Error ? err.message : String(err));
    return { result: 'reported', mailed: false };
  }
}
