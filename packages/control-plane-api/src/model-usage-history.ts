import type { ModelUsageEntry, ModelUsageSummary, PlatformActorId } from '@substrat-run/contracts';
import { directoryLakeWindowStart, foldModelUsage, type HostAdmin, type ModelUsageFilter, type ModelUsagePricing, type ModelUsageWindow } from '@substrat-run/kernel';
import { MODEL_USAGE_HISTORY, directoryLakeReadsFor, readDirectoryHistory, type DirectoryHistoryDeps } from './directory-lake-reads.js';

/**
 * K-70: the model ledger's sums and walks across the directory's window, so the directory may keep
 * the window alone. `GET /model-usage` reads a page through `readDirectoryHistory`; a reader that
 * needs EVERY line of a window (the summary, a team's month, a day's reconciliation) asks here for
 * the host's own two reads, answered the same way:
 *
 * - a window that starts inside the directory's, or with no lake or the switch `off`: the host's read,
 *   unchanged. That is every read of the current month, which the window of 35 days always holds;
 * - an older one, switched `on`: its lines before the window from the lake and the rest from the
 *   directory, folded by the kernel's own `foldModelUsage`, the one the host folds with;
 * - `compare`: the host answers, and the sum of the part before the window is also folded from the lake
 *   and the two compared, a difference reported. A bill is a sum, so the sum is what is compared.
 *
 * A walk is whole or it throws: a short scan is continued from where it stopped, and more lines than
 * `MODEL_USAGE_WALK_MAX` are refused, because a low bill reads exactly like a right one.
 */
export type ModelUsageReads = Required<Pick<HostAdmin, 'listModelUsage' | 'summarizeModelUsage'>>;

/** The most ledger lines one walk holds in memory. */
export const MODEL_USAGE_WALK_MAX = 50_000;
/** One page of a walk. */
const WALK_PAGE = 1_000;

export function modelUsageReads(deps: DirectoryHistoryDeps, walkPage = WALK_PAGE, walkMax = MODEL_USAGE_WALK_MAX): ModelUsageReads {
  const { admin, lake } = deps;
  const mode = directoryLakeReadsFor(deps.mode, 'model_usage');
  const windowStart = directoryLakeWindowStart('model_usage', deps.nowMs);
  /** A bound as the ledger stores an instant: both stores compare `at` as text, milliseconds included. */
  const canonical = (at: string): string => new Date(at).toISOString();
  const inDirectory = (since: string | undefined): boolean => mode === 'off' || !lake || (since !== undefined && canonical(since) >= windowStart);

  /** Lines of `filter`, up to `max` of them, or to the end; a short page with a `resume` is continued. */
  const walk = async (actor: PlatformActorId, filter: ModelUsageFilter, max: number, on: DirectoryHistoryDeps['mode']): Promise<ModelUsageEntry[]> => {
    const out: ModelUsageEntry[] = [];
    const bounds = { ...(filter.since !== undefined ? { since: canonical(filter.since) } : {}), ...(filter.until !== undefined ? { until: canonical(filter.until) } : {}) };
    let cursor = filter.cursor;
    while (out.length < max) {
      const limit = Math.min(walkPage, max - out.length);
      const page = await readDirectoryHistory(
        { ...deps, actor, mode: on },
        MODEL_USAGE_HISTORY,
        { ...filter, ...bounds, limit, ...(cursor !== undefined ? { cursor } : {}) },
        (f) => admin.listModelUsage(actor, f),
      );
      out.push(...page.entries);
      if (page.resume === null && page.entries.length < limit) return out;
      cursor = page.resume ?? page.entries[page.entries.length - 1]!.id;
    }
    return out;
  };

  const wholeWindow = async (actor: PlatformActorId, window: ModelUsageWindow): Promise<ModelUsageEntry[]> => {
    // The halves are split by time and a walk follows ids, so each is walked by itself, with its own cursor.
    const halves = canonical(window.until) <= windowStart ? [window] : [{ ...window, until: windowStart }, { ...window, since: windowStart }];
    const lines: ModelUsageEntry[] = [];
    for (const half of halves) {
      lines.push(...(await walk(actor, { ...half, order: 'asc' }, walkMax + 1 - lines.length, 'on')));
      if (lines.length > walkMax) {
        throw new RangeError(`the window ${window.since} to ${window.until} holds more than ${walkMax} model usage lines; a sum over part of them is refused`);
      }
    }
    return lines;
  };

  return {
    listModelUsage: (actor, filter) =>
      inDirectory(filter?.since) || mode === 'compare' || filter?.limit === undefined
        ? admin.listModelUsage(actor, filter)
        : walk(actor, filter, filter.limit, 'on'),

    summarizeModelUsage: async (actor, window, marginPercent, pricing): Promise<ModelUsageSummary> => {
      const fold = (lines: readonly ModelUsageEntry[], w: ModelUsageWindow, p?: ModelUsagePricing) =>
        foldModelUsage(lines, { readAt: new Date(deps.nowMs).toISOString(), ...w, marginPercent, ...p });
      if (inDirectory(window.since)) return admin.summarizeModelUsage(actor, window, marginPercent, pricing);
      if (mode === 'on') return fold(await wholeWindow(actor, window), window, pricing);

      const answer = await admin.summarizeModelUsage(actor, window, marginPercent, pricing);
      const before: ModelUsageWindow = { ...window, until: canonical(window.until) < windowStart ? window.until : windowStart };
      try {
        const directory = (await admin.summarizeModelUsage(actor, before, marginPercent, pricing)).totals;
        const held = fold(await wholeWindow(actor, before), before, pricing).totals;
        if (JSON.stringify(directory) !== JSON.stringify(held)) {
          deps.report?.({ compare: 'model_usage', sum: true, directory, lake: held, since: before.since, until: before.until });
        }
      } catch (err) {
        deps.report?.({ compare: 'model_usage', sum: true, error: (err as Error).message });
      }
      return answer;
    },
  };
}
