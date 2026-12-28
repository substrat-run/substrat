import type { ScopeId } from '@substrat-run/contracts';
import { LAKE_REFUSED_ONLY_KEY } from './scope-wake.js';

/** What a lake run reports of the rows the lake refused (`EventDrainReport.skipped`, one scope's). */
export interface LakeRunOutcome {
  shipped: number;
  held?: number | undefined;
  skipped?: { count: number; eventIds: string[] } | undefined;
}

/**
 * #3540 (c): the scope's drain object keeps `LAKE_REFUSED_ONLY_KEY` while its last lake run found only rows the lake
 * refuses (nothing shipped, nothing held), so the scope's own ask is answered `pass` and does not come back for ever.
 * Written when such a run ends (and logged once, with the count and ids), removed by the next run that ships or holds
 * something, and by a run that throws: a failing run says nothing about what is left.
 */
export async function noteLakeRefusedOnly(storage: Pick<DurableObjectStorage, 'get' | 'put' | 'delete'>, scopeId: ScopeId, run: LakeRunOutcome | 'threw'): Promise<void> {
  const was = (await storage.get(LAKE_REFUSED_ONLY_KEY)) !== undefined;
  const only = run !== 'threw' && run.shipped === 0 && (run.held ?? 0) === 0 && (run.skipped?.count ?? 0) > 0;
  if (only && !was) {
    await storage.put(LAKE_REFUSED_ONLY_KEY, true);
    console.warn('lake drain: only rows the lake refuses are left; the scope is not asked again until something new', { scopeId, refused: run.skipped!.count, eventIds: run.skipped!.eventIds });
  } else if (!only && was) await storage.delete(LAKE_REFUSED_ONLY_KEY);
}
