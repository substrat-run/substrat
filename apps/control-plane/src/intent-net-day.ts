/**
 * K-69 (#3540): the scheduled pass's side of `INTENT_DRAIN_NET`'s daily limits. The counts, the limits and the mark of an
 * incomplete index are the tenant due index's (`scope-due-day.ts` in adapter-cloudflare, which says what they hold);
 * this asks it before the walk and answers it after. Nothing here runs with the setting unset.
 */
import type { ScopeDueNoteRef, TenantDueIndexDo } from '@substrat-run/adapter-cloudflare';
import type { Scope } from '@substrat-run/contracts';
import { intentDrainNetSelects, SCOPE_DUE_UNSETTLEABLE_AT, scopeScriptKey, type IntentDrainNet, type ScopeDueWalked } from '@substrat-run/control-plane-api';
import { INTENT_DRAIN_NET_UNKNOWN, STORAGE_GAUGE_BATCH } from './constants.js';

/** Why `on` walked every scope this pass. `uncounted`: the day's count could not be read or recorded. */
export type IntentNetFellBack = 'unread' | 'capped' | 'calls-limit' | 'incomplete' | 'uncounted';

export interface IntentNetDay {
  fellBack?: IntentNetFellBack;
  /** The index is incomplete and this pass, which walks every scope, may make it complete. */
  claim?: number;
  /** The scopes of `on` apps the pass asks because the index lists them, added as the walk meets them. */
  asked: Set<string>;
  /**
   * Whether the pass may make `calls` calls to scopes' drain objects to bring the index's rows up to date, counted on its
   * day first. Only the net makes these, in `compare` too. False, at the limit or where it cannot be counted: none is
   * made, and the rows stand as they are, which at worst has a scope asked again.
   */
  mayCorrect(calls: number): Promise<boolean>;
  /** Corrects the reservation to what the pass made: `asked`, and the canary's scopes. Nothing where nothing was reserved. */
  end(canary: number | undefined): Promise<void>;
}

/**
 * Before the walk, and after the index's overdue rows were read (`rows`, null when that failed): a note refused after
 * that read is then seen here. Reserves the most the net can ask this pass: every row, and a whole canary batch.
 * `at` is the pass's start, and names the day for the reservation and its correction alike.
 */
export async function beginIntentNetDay(
  index: Pick<TenantDueIndexDo, 'beginScopeDuePass' | 'reserveScopeDueCalls' | 'endScopeDuePass'>,
  pass: { at: number; on: boolean; read: { rows: number; capped: boolean } | null },
): Promise<IntentNetDay> {
  const asked = new Set<string>();
  const idle = async () => {};
  const mayCorrect = async (calls: number) =>
    calls === 0 || index.reserveScopeDueCalls({ at: pass.at, calls }).catch((err: unknown) => {
      console.error('intent drain net: the calls that correct its rows could not be counted; none is made', err);
      return false;
    });
  if (!pass.read) return { ...(pass.on ? { fellBack: 'unread' as const } : {}), asked, mayCorrect, end: idle };
  const reserved = pass.on && !pass.read.capped ? pass.read.rows + STORAGE_GAUGE_BATCH : 0;
  let answer;
  try {
    answer = await index.beginScopeDuePass({ at: pass.at, calls: reserved, on: pass.on });
  } catch (err) {
    console.error('intent drain net: the day could not be read or counted', err);
    return { ...(pass.on ? { fellBack: 'uncounted' as const } : {}), asked, mayCorrect, end: idle };
  }
  const fellBack = !pass.on ? undefined : answer.state !== 'trusted' ? answer.state : pass.read.capped ? 'capped' as const : undefined;
  return {
    ...(fellBack ? { fellBack } : {}),
    ...(answer.claim !== undefined ? { claim: answer.claim } : {}),
    asked,
    mayCorrect,
    end: answer.state !== 'trusted' || reserved === 0 ? idle : async (canary) => {
      // A canary that was not taken (`undefined`) is a pass that walked every scope: none of its calls is the net's.
      const made = canary === undefined ? 0 : asked.size + canary;
      await index.endScopeDuePass({ at: pass.at, reserved, made }).catch((err: unknown) =>
        // The reservation stands, so the day counts too much, never too little.
        console.error(JSON.stringify({ substrat: 'intent-drain-net', uncorrected: { reserved, made }, error: String(err) })));
    },
  };
}

/**
 * After a whole walk of an incomplete index: every active scope of a selected app is noted again, through its own drain
 * object, and only then is the index trusted again. A scope the walk found empty needs no note. One whose intents it
 * could not tell (no answer, a failed migration, a read that stopped early) is noted as due since ever, so the next
 * passes ask it until it answers; more than `INTENT_DRAIN_NET_UNKNOWN` of those is an outage, and the walk goes on.
 * Every note is sent whatever the drain object remembers. One that is not taken ends it: the next pass walks too.
 */
export async function renoteIncompleteIndex(input: {
  claim: number;
  net: IntentDrainNet;
  walk: ReadonlyMap<string, ScopeDueWalked>;
  /** Read after the walk, so a scope that became active during it is among them. `unreadable`: rows that do not read as a scope. */
  listActive: () => Promise<{ scopes: readonly Scope[]; unreadable: number }>;
  note: (ref: ScopeDueNoteRef, oldestAt: number) => Promise<string | undefined>;
  index: Pick<TenantDueIndexDo, 'completeScopeDue'>;
  mayCorrect: IntentNetDay['mayCorrect'];
}): Promise<{ complete: boolean; noted: number; unknown: number; unreadable: number }> {
  const { scopes, unreadable } = await input.listActive();
  const notes: { ref: ScopeDueNoteRef; oldestAt: number }[] = [];
  let unknown = 0;
  for (const s of scopes) {
    if (!intentDrainNetSelects(input.net, s.vertical)) continue;
    const seen = input.walk.get(s.id);
    if (seen?.due === null) continue;
    if (seen?.due === undefined) unknown += 1;
    notes.push({
      ref: { tenantId: s.tenantId, scopeId: s.id, script: seen?.script ?? scopeScriptKey(s) },
      oldestAt: seen?.due ?? SCOPE_DUE_UNSETTLEABLE_AT,
    });
  }
  let noted = 0;
  if (unreadable > 0 || unknown > INTENT_DRAIN_NET_UNKNOWN) return { complete: false, noted, unknown, unreadable };
  if (!(await input.mayCorrect(notes.length))) return { complete: false, noted, unknown, unreadable };
  for (const { ref, oldestAt } of notes) {
    if ((await input.note(ref, oldestAt)) !== 'noted') return { complete: false, noted, unknown, unreadable };
    noted += 1;
  }
  return { complete: await input.index.completeScopeDue(input.claim), noted, unknown, unreadable };
}
