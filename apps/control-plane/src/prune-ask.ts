/**
 * K-74: the control plane's answer to a scope's ask for its own outbox prune, which arrives over the app's door
 * (`ScopePrompts`) and nowhere else. The tenant, the scope and the version are read off the directory's record, never
 * the ask; the ask says only what the scope reports (`cannot`, or the version it runs and what its last run deleted).
 * A refusal or a `cannot` puts the scope in the day's behind set, where the pass visits it as it did before, unless the pass
 * would have left it out anyway ("not selected", "not owned"): those leave no trace.
 */
import type { Scope } from '@substrat-run/contracts';
import { lakePassNetOf } from '@substrat-run/control-plane-api';

export interface PruneAskDeps {
  /** Whether `LAKE_PASS_NET=on` selects this scope's app (and the date holds). */
  selected(rec: Scope): boolean;
  /** Whether the broker owns this scope's lake: the census verdict of its running version. */
  lakeOwned(rec: Scope): Promise<boolean>;
  /** The running version's id when it was recorded at push as one whose scopes ask once their alarm has judged; false otherwise. Throws where it cannot be read. */
  askMark(rec: Scope): Promise<{ versionId: string } | false>;
  /** The admin row for what the scope deleted; `refused` writes nothing. */
  recordReport(rec: Scope, report: PruneReport): Promise<'written' | 'repeat' | 'refused'>;
  /** Puts the scope in today's behind set. */
  behind(rec: Scope): Promise<void>;
  /** The retention the pass itself cuts with. */
  readonly retentionDays: number;
}

export interface PruneReport {
  readonly count: number;
  readonly through: string;
  readonly at: string;
  readonly upTo: number;
}

export type PruneHandOffAnswer =
  | { granted: { versionId: string; retentionDays: number; acknowledged?: { at: string; upTo: number } } }
  | { refused: string };

const reportOf = (v: unknown): PruneReport | null | undefined => {
  if (v === undefined) return undefined;
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  return typeof r.through === 'string' && typeof r.at === 'string' && Number.isInteger(r.count) && Number.isInteger(r.upTo)
    ? { count: r.count as number, through: r.through, at: r.at, upTo: r.upTo as number }
    : null;
};

export async function answerPruneAsk(deps: PruneAskDeps, rec: Scope, raw: unknown): Promise<PruneHandOffAnswer> {
  const refuse = async (why: string): Promise<PruneHandOffAnswer> => {
    await deps.behind(rec).catch(() => undefined);
    return { refused: why };
  };
  if (rec.status !== 'active' || !rec.vertical || !deps.selected(rec)) return { refused: 'not selected' };
  const ask = typeof raw === 'object' && raw !== null ? (raw as { cannot?: unknown; versionId?: unknown; report?: unknown }) : {};
  // Only a scope the pass would otherwise have LEFT goes in the behind set (the set holds a fixed number, and one more makes it
  // full: plain visits for every owned scope that day). One the switch does not select, or whose lake is not the broker's, the pass
  // never left, so its ask is refused without a trace.
  if (!(await deps.lakeOwned(rec))) return { refused: 'not owned' };
  // Nor one whose version is not marked (an older bundle that asks): the pass visits all of its scopes as it is.
  const mark = await deps.askMark(rec).catch(() => null);
  if (mark === false) return { refused: 'its version is not marked for this' };
  if (typeof ask.cannot === 'string') return refuse('the scope cannot delete under a hand-over');
  if (typeof ask.versionId !== 'string') return refuse('no version named');
  if (!mark || mark.versionId !== ask.versionId) return refuse('the version is not the one running');
  const report = reportOf(ask.report);
  // A refused report never holds back the grant: it is only not acknowledged, and the scope keeps it.
  const written = report ? await deps.recordReport(rec, report).catch((): 'refused' => 'refused') : 'refused';
  return {
    granted: {
      versionId: mark.versionId,
      retentionDays: deps.retentionDays,
      ...(report && written !== 'refused' ? { acknowledged: { at: report.at, upTo: report.upTo } } : {}),
    },
  };
}

/**
 * Why no scope's ask for its prune can be granted by the setting alone, or null where one can: only `LAKE_PASS_NET=on`
 * (with its compared-since day) selects a scope, and unset, `compare`, an `on` still reading as compare, or a refused value
 * select none. The answer is the one `answerPruneAsk` gives a scope that is not selected.
 */
export function pruneAskRefusal(setting: unknown, comparedSince: unknown): string | null {
  const net = lakePassNetOf(setting, comparedSince);
  return net.state === 'selected' && net.mode === 'on' ? null : 'not selected';
}
