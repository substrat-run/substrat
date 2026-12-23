import { WFP_SCRIPT_USD_PER_MONTH, mulDivDecimal, type PlatformActorId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';

/**
 * The daily reconciliation of the dispatch namespace's scripts (the owner's rule of 2026-12-21). The
 * script fee is priced on Cloudflare's list; the platform's own catalog (`wfp_catalog_script_days`) is
 * held against it, so a catalog that has lost track is found. When the namespace holds scripts the catalog does not know of, or
 * the catalog names scripts the namespace does not hold, by more than {@link scriptDriftThreshold}, the
 * difference is filed as a `cost.script-drift` ops-failure row, which the staff failure digest mails
 * (`failure-alerts.ts`) the way a cost jump (`cost-alerts.ts`) is.
 *
 * Once a day, and only by a pass that read a new closed day into the cost rollup (so Cloudflare's list
 * is asked once a day, not once a pass). Without a token or a namespace nothing is asked and nothing is
 * filed. Counts and dollars only, never a script name: a script's name is its app's.
 */
export const SCRIPT_DRIFT_OPERATION = 'cost.script-drift';

/** The smallest difference that is a finding, and the share of Cloudflare's count that scales it up. */
export const SCRIPT_DRIFT_MIN_SCRIPTS = 50;
export const SCRIPT_DRIFT_MIN_SHARE_PERCENT = 5;

/** The difference, in scripts, a namespace of `namespaceScripts` may hold against the catalog before it is reported. */
export function scriptDriftThreshold(namespaceScripts: number): number {
  // Not rounded: a difference is compared strictly against it, so rounding up would let one script over 5 % go unreported.
  return Math.max(SCRIPT_DRIFT_MIN_SCRIPTS, (namespaceScripts * SCRIPT_DRIFT_MIN_SHARE_PERCENT) / 100);
}

export interface ScriptDrift {
  /** Scripts the namespace holds and the catalog does not name. */
  readonly unknownToCatalog: number;
  /** Scripts the catalog names and the namespace does not hold. */
  readonly missingFromNamespace: number;
  readonly namespace: number;
  readonly catalog: number;
  readonly threshold: number;
}

/** Compares the two lists by name. Pure. */
export function scriptDriftOf(namespace: readonly string[], catalog: readonly string[]): ScriptDrift {
  const held = new Set(namespace);
  const known = new Set(catalog);
  let unknownToCatalog = 0;
  for (const s of held) if (!known.has(s)) unknownToCatalog += 1;
  let missingFromNamespace = 0;
  for (const s of known) if (!held.has(s)) missingFromNamespace += 1;
  return { unknownToCatalog, missingFromNamespace, namespace: held.size, catalog: known.size, threshold: scriptDriftThreshold(held.size) };
}

/** Whether either side of the difference is over its threshold. */
export const isScriptDrift = (d: ScriptDrift): boolean => Math.max(d.unknownToCatalog, d.missingFromNamespace) > d.threshold;

/** The alert's text for `day`: counts and list-price dollars. */
export function scriptDriftMessageOf(d: ScriptDrift, day: string): string {
  const monthly = `$${Number(mulDivDecimal(String(d.unknownToCatalog), WFP_SCRIPT_USD_PER_MONTH, 1)).toFixed(2)}`;
  const parts: string[] = [];
  if (d.unknownToCatalog > d.threshold) parts.push(`the dispatch namespace holds ${d.unknownToCatalog} scripts the catalog does not know of (${monthly} a month at list price if all are billed)`);
  if (d.missingFromNamespace > d.threshold) parts.push(`the catalog names ${d.missingFromNamespace} scripts the namespace does not hold`);
  return `${day}: ${parts.join('; ')}. The namespace holds ${d.namespace}, the catalog ${d.catalog}; reported over ${Math.floor(d.threshold)} scripts. See Script count in the cost view.`;
}

export interface ScriptDriftAlertOptions {
  admin: Pick<HostAdmin, 'listOpsFailures' | 'recordOpsFailure'>;
  actor: PlatformActorId;
  /** The closed day the pass read: yesterday, UTC. */
  day: string;
  /** Cloudflare's list of the namespace's scripts, or null when it is not configured (no token or no namespace). */
  namespaceScripts: (() => Promise<string[]>) | null;
  /** The scripts the catalog holds now. */
  catalogScripts: () => Promise<string[]>;
}

export type ScriptDriftAlertOutcome =
  | { status: 'skipped'; reason: 'not-configured' | 'already-filed' | 'within-threshold' }
  | { status: 'filed'; message: string; drift: ScriptDrift };

/** Reconciles the namespace against the catalog and files one `cost.script-drift` row for `day` when they part by more than the threshold. */
export async function fileScriptDriftAlert(opts: ScriptDriftAlertOptions): Promise<ScriptDriftAlertOutcome> {
  if (!opts.namespaceScripts) return { status: 'skipped', reason: 'not-configured' };
  const filed = await opts.admin.listOpsFailures(opts.actor, { operation: SCRIPT_DRIFT_OPERATION, since: `${opts.day}T00:00:00.000Z`, limit: 100 });
  if (filed.some((f) => f.message.startsWith(`${opts.day}:`))) return { status: 'skipped', reason: 'already-filed' };
  const drift = scriptDriftOf(await opts.namespaceScripts(), await opts.catalogScripts());
  if (!isScriptDrift(drift)) return { status: 'skipped', reason: 'within-threshold' };
  const message = scriptDriftMessageOf(drift, opts.day).slice(0, 1500);
  await opts.admin.recordOpsFailure({ actor: opts.actor, operation: SCRIPT_DRIFT_OPERATION, code: null, message });
  return { status: 'filed', message, drift };
}
