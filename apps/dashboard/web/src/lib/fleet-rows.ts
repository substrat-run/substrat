import { compareNamed } from './name-order';
import type { AppHealthRow, AppMetricsView, AppRow } from './api';

/**
 * The Apps table's rows (#1767): every app the team has, alphabetically, each with its
 * health verdict, the sentence behind it, and its traffic.
 *
 * The verdict is the fleet-health read's (#1238). An app that is not running yet, or
 * whose install failed, is judged by its install state instead: a sweep verdict on an
 * app with nothing deployed would read "silent" and send the reader looking for a
 * schedule problem that is really an install.
 */
export type FleetVerdict = 'delete-unfinished' | 'install-failed' | 'needs-setup' | 'failing' | 'stale' | 'silent' | 'unknown' | 'installing' | 'ok';

export const VERDICTS: Record<FleetVerdict, { label: string; status: 'danger' | 'warning' | 'neutral' | 'info' | 'success'; rank: number }> = {
  'delete-unfinished': { label: 'Deletion not finished', status: 'danger', rank: 0 },
  'install-failed': { label: 'Install failed', status: 'danger', rank: 0 },
  'needs-setup': { label: 'Needs setup', status: 'danger', rank: 1 },
  failing: { label: 'Failing', status: 'danger', rank: 2 },
  stale: { label: 'Stale', status: 'warning', rank: 3 },
  silent: { label: 'Silent', status: 'warning', rank: 4 },
  unknown: { label: 'Unknown', status: 'neutral', rank: 5 },
  installing: { label: 'Installing', status: 'info', rank: 6 },
  ok: { label: 'OK', status: 'success', rank: 7 },
};

export interface FleetRow {
  scopeId: string;
  name: string;
  vertical: string;
  verdict: FleetVerdict;
  why: string;
  /** Null when traffic could not be read at all — rendered "—", never "0". */
  requests: number | null;
  errors: number | null;
  p95: number | null;
  /** Why this row's traffic reads "—" when the rest of the table's does not; else null. */
  unread: string | null;
  /** The app this one is a plugin of, by name, when that app is in the list too (D-84); else null. */
  pluginOf: string | null;
}

export function fleetRows(input: { apps: AppRow[]; health: AppHealthRow[] | null; metrics: AppMetricsView | null }): FleetRow[] {
  const health = new Map((input.health ?? []).map((h) => [h.scopeId, h]));
  const traffic = input.metrics?.available ? new Map(input.metrics.rows.map((m) => [m.scopeId, m])) : null;
  const rows = input.apps.map((a): FleetRow => {
    const h = health.get(a.app_scope_id);
    const t = traffic?.get(a.app_scope_id);
    const { verdict, why } = appVerdict(a, h);
    return {
      scopeId: a.app_scope_id,
      name: a.name,
      vertical: a.vertical_slug,
      verdict,
      why,
      requests: traffic ? (t ? t.requests : 0) : null,
      errors: traffic ? (t ? t.errors : 0) : null,
      p95: t?.p95 ?? null,
      // The read stops at the busiest `cap` apps; one past it was not read, and may be busy.
      unread: traffic && t && t.requests === null ? unreadWhy(input.metrics!.cap) : null,
      pluginOf: input.apps.find((x) => x.app_scope_id === h?.hostScopeId)?.name ?? null,
    };
  });
  // Health and traffic arrive independently; neither should move an app's row. Only a plugin moves,
  // once, when the health read says which app it belongs to.
  return underHosts(rows.sort(compareNamed), (r) => health.get(r.scopeId)?.hostScopeId ?? null);
}

/**
 * Each plugin right after the app it belongs to, both in the order given (D-84). One whose host is not
 * in the list keeps its own place, and so does one whose host is a plugin itself: a binding refuses a
 * plugin as a host, but a host can become a plugin in a later version, and one level is all that is drawn.
 */
export function underHosts<T extends { scopeId: string }>(rows: readonly T[], hostOf: (row: T) => string | null): T[] {
  const byId = new Map(rows.map((r) => [r.scopeId, r]));
  const listedHost = (r: T) => {
    const id = hostOf(r);
    return id !== null && byId.has(id) ? id : null;
  };
  const host = (r: T) => {
    const id = listedHost(r);
    return id !== null && listedHost(byId.get(id)!) === null ? id : null;
  };
  return rows.filter((r) => host(r) === null).flatMap((r) => [r, ...rows.filter((p) => host(p) === r.scopeId)]);
}

/**
 * One app's verdict and the sentence behind it — the Apps table's rule, also the app
 * page header's (#1767), so the two can never disagree about the same app.
 */
/** `provision_result` of an app whose deletion began and did not finish (the dashboard's `DELETE_UNFINISHED`). */
export const DELETE_UNFINISHED = 'delete_unfinished';
export const deleteUnfinished = (app: Pick<AppRow, 'status' | 'provision_result'>): boolean =>
  app.status === 'failed' && app.provision_result === DELETE_UNFINISHED;

export function appVerdict(app: Pick<AppRow, 'status' | 'provision_result'>, health: AppHealthRow | undefined): { verdict: FleetVerdict; why: string } {
  if (deleteUnfinished(app)) return { verdict: 'delete-unfinished', why: 'The app is offline and its deletion did not finish. Open it and press Delete to finish.' };
  if (app.status === 'failed') return { verdict: 'install-failed', why: 'Provisioning failed before the app could run.' };
  if (app.status === 'provisioning') return { verdict: 'installing', why: 'Installing — assigning a hostname.' };
  // Before the sweep's verdict (#3462): an app nobody can sign in to is not OK however its
  // schedules run, and its pages answering is what made it look healthy.
  if (health?.setup) return { verdict: 'needs-setup', why: `${health.setup.reason} ${health.setup.remedy}` };
  return health ? { verdict: health.state, why: health.reason } : { verdict: 'unknown', why: 'Health could not be read for this app.' };
}

export function unreadWhy(cap: number | null): string {
  return cap === null ? 'Traffic was not read for this app.' : `Not in the top ${cap} apps by traffic — this app's traffic was not read.`;
}

/** 412 → "412", 3344 → "3.3k", 1_100_000 → "1.1M". */
export function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${+(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${+(n / 1_000_000).toFixed(1)}M`;
}

/** An error rate as the table prints it, or null when there were no requests to rate. */
export function errorRate(errors: number, requests: number): string | null {
  if (requests === 0) return null;
  const pct = (errors / requests) * 100;
  return `${pct === 0 ? '0' : pct < 0.1 ? '<0.1' : pct.toFixed(1)}%`;
}

/** 310 → "310 ms", 1240 → "1.2 s" (the design renders ≥ 1000 ms as seconds). */
export function duration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}
