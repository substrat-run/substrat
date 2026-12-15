import { isPrereleaseVersion } from '@substrat-run/contracts';
import type { AppRow, Deployment } from './api';
import { installsOf } from './app-objects';
import { relativeTime } from './format';

/**
 * The Overview's "Waiting for production" list: every app this team pushes that has a
 * version newer than the one production serves. Composed from the team's own deployments
 * — the read the shell already holds for the app list, which carries every version and
 * every channel of each app — so the Overview makes no per-app call for it.
 *
 * Three states, each only about the team's OWN apps: an install of somebody else's listed
 * app is told about its publisher's releases on its own Deployments tab, never here.
 *
 * - `ready`: an admitted release newer than prod's. A promote is all it waits for.
 * - `review`: a newer release that is still waiting for admission, with no release admitted
 *   past prod. It cannot be promoted yet; the row says so rather than offering it.
 *
 * Only a RELEASE is ever offered: production moves to releases alone, so a prerelease
 * (`0.23.1-pr-1048.2`, a PR preview's push) is never the waiting version and never counted.
 * It still counts for the schema: a promote crosses every version between prod and the
 * release, and a migration a prerelease added runs with it.
 * - `stalled`: prod was promoted, but its in-place serve failed (#321), so the installs
 *   still run an older version. The same state the app's Deployments tab surfaces.
 */
export type WaitingState = 'ready' | 'review' | 'stalled';

export interface WaitingRow {
  slug: string;
  name: string;
  state: WaitingState;
  /** The version waiting: the newest admitted (ready), the newest pending (review), or the promoted one (stalled). */
  version: string;
  /** What production serves now, or null when the app has never been promoted. */
  prodVersion: string | null;
  /** Admitted releases past prod, the waiting one included; 0 for review and stalled. */
  newer: number;
  /** Any version between prod and the waiting one changes the schema, so its promote runs migrations. */
  schemaChange: boolean;
  /** A listed app's prod is promoted by the Substrat team, not by this one. */
  listed: boolean;
  pushedAt: string;
  /** The app's Deployments tab when it has one install here, else the app's page across its installs. */
  href: string;
}

const RANK: Record<WaitingState, number> = { stalled: 0, ready: 1, review: 2 };

/** One app's waiting release, or null when production serves its newest (newer prereleases alone wait for nothing). */
export function waitingVersionOf(d: Deployment, apps: readonly AppRow[]): WaitingRow | null {
  const prod = d.channels.find((c) => c.channel === 'prod');
  const byId = (id: string | null | undefined) => (id ? d.versions.find((v) => v.id === id) : undefined);
  const prodVersion = byId(prod?.versionId);
  const installs = installsOf(d.slug, apps);
  const href = installs.length === 1 ? `/apps/${installs[0]!.app_scope_id}/deployments` : `/verticals/${encodeURIComponent(d.slug)}`;
  const base = { slug: d.slug, name: d.name, listed: d.listed, href };

  // Promoted but not served: the installs run something older than what prod names.
  if (prod?.servingVersionId && prod.servingVersionId !== prod.versionId) {
    return {
      ...base,
      state: 'stalled',
      version: prodVersion?.version ?? prod.versionId,
      prodVersion: byId(prod.servingVersionId)?.version ?? prod.servingVersionId,
      newer: 0,
      schemaChange: prodVersion?.schemaChange ?? false,
      pushedAt: prodVersion?.createdAt ?? '',
    };
  }

  // Versions arrive newest first and the list is complete, so what precedes prod's is newer.
  // A prod naming a version the list does not hold cannot be ordered: say nothing rather than guess.
  const at = prod ? d.versions.findIndex((v) => v.id === prod.versionId) : d.versions.length;
  if (at < 0) return null;
  const newer = d.versions.slice(0, at);
  const releases = newer.filter((v) => !isPrereleaseVersion(v.version));
  const admitted = releases.filter((v) => v.admission === 'admitted');
  const prodName = prodVersion?.version ?? null;
  // Every version from a target down to prod is crossed by its promote, prereleases included;
  // any schema change among them runs.
  const crossesSchema = (target: (typeof newer)[number]) => newer.slice(newer.indexOf(target)).some((v) => v.schemaChange);

  if (admitted.length > 0) {
    const target = admitted[0]!;
    return {
      ...base,
      state: 'ready',
      version: target.version,
      prodVersion: prodName,
      newer: admitted.length,
      schemaChange: crossesSchema(target),
      pushedAt: target.createdAt,
    };
  }

  const pending = releases.find((v) => v.admission === 'pending');
  if (pending) return { ...base, state: 'review', version: pending.version, prodVersion: prodName, newer: 0, schemaChange: crossesSchema(pending), pushedAt: pending.createdAt };
  return null;
}

/** Every app with a version waiting, the stalled first, then ready to promote, then in review; newest push first within each. */
export function waitingVersions(deployments: readonly Deployment[], apps: readonly AppRow[]): WaitingRow[] {
  return deployments
    .map((d) => waitingVersionOf(d, apps))
    .filter((r): r is WaitingRow => r !== null)
    .sort((a, b) => RANK[a.state] - RANK[b.state] || (a.pushedAt < b.pushedAt ? 1 : a.pushedAt > b.pushedAt ? -1 : 0));
}

/** The row's sentence: what production runs, what waits, and who moves it. */
export function waitingText(r: WaitingRow, now = Date.now()): string {
  const pushed = r.pushedAt ? `, pushed ${relativeTime(r.pushedAt, now)},` : '';
  const from = r.prodVersion ? `Production runs ${r.prodVersion}` : 'Not in production yet';
  switch (r.state) {
    case 'stalled':
      return `Promoted to ${r.version}, but its installs still run ${r.prodVersion}: the serve did not finish. Promote it again to retry.`;
    case 'review':
      return `${from}. ${r.version}${pushed} is waiting for admission before it can be promoted.`;
    default: {
      const more = r.newer > 1 ? ` (${r.newer} newer versions)` : '';
      const who = r.listed ? ' The Substrat team promotes a listed app.' : '';
      return `${from}; ${r.version}${pushed} is ready to promote${more}.${who}`;
    }
  }
}

export const WAITING_BADGE: Record<WaitingState, { label: string; status: 'danger' | 'warning' | 'neutral' | 'brand' }> = {
  stalled: { label: 'serve stalled', status: 'danger' },
  ready: { label: 'ready', status: 'brand' },
  review: { label: 'in review', status: 'neutral' },
};
