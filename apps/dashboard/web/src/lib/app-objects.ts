import type { AppRow, Deployment } from './api';

/**
 * One object, the app (D-83 step 1, #3530). The dashboard used to draw two: Verticals, the
 * software this team pushes, and Apps, the installs with data and a hostname. They are now
 * one list and one page, and these are the joins that make them one. Nothing here reads
 * anything new: an install already names its vertical (`vertical_slug`), and the team's
 * pushed verticals are the list Verticals read. The directory and the contracts are
 * unchanged, which is the whole of step 1.
 *
 * An install of a vertical this team does NOT own — a listed app somebody else publishes —
 * joins nothing here, so the page drawn for it carries nothing of the publisher's.
 */

/** The vertical this team owns that an install runs, or undefined when it is somebody else's. */
export function ownedVerticalOf(app: Pick<AppRow, 'vertical_slug'>, deployments: readonly Deployment[]): Deployment | undefined {
  return deployments.find((d) => d.slug === app.vertical_slug);
}

/** This team's installs of one of its own verticals: the app's production installs, here. */
export function installsOf(slug: string, apps: readonly AppRow[]): AppRow[] {
  return apps.filter((a) => a.vertical_slug === slug);
}

/**
 * The team's own apps that have no install in this team. They have versions and a
 * promotion history but no data here, so on the one list they are a row of their own,
 * opening the app's page across its installs. Only answerable over the WHOLE install list:
 * an install past the loaded page would otherwise read as "not installed".
 */
export function uninstalledVerticals(apps: readonly AppRow[], deployments: readonly Deployment[]): Deployment[] {
  const installed = new Set(apps.map((a) => a.vertical_slug));
  return deployments.filter((d) => !installed.has(d.slug));
}

/**
 * An app's environments (D-83, #3648): production always, which is what runs (the `prod`
 * channel, the serving script, the installs and their hostnames), and the named ones beside it
 * that the vertical's owner adds (`substrat environment add`). `prod` is production's name, as
 * the channel's; the switcher reads the rest off `listAppEnvironments`.
 */
export const PRODUCTION_ENVIRONMENT = 'prod';

/** How the page names an environment: Production, or the name a person gave it. */
export function environmentLabel(name: string): string {
  return name === PRODUCTION_ENVIRONMENT ? 'Production' : name;
}

/**
 * Which environment the page shows, given the one its address names and the app's list.
 *
 * - `production`: no environment named (every link written before #3648), or `prod`.
 * - `loading`: a named one, while the list is still being read.
 * - `named`: a named one the list holds, with the scope its views read through.
 * - `missing`: a named one the list does not hold (removed, a stale link, an install of somebody
 *   else's listed app), or the list could not be read. The page says so and offers production,
 *   rather than showing production's data under the name.
 */
export type ShownEnvironment<E> =
  | { kind: 'production' }
  | { kind: 'loading'; name: string }
  | { kind: 'named'; name: string; env: E & { scopeId: string } }
  | { kind: 'missing'; name: string };

export function shownEnvironment<E extends { name: string; production: boolean; scopeId: string | null }>(
  named: string | null,
  environments: readonly E[] | null | undefined,
): ShownEnvironment<E> {
  if (!named || named === PRODUCTION_ENVIRONMENT) return { kind: 'production' };
  if (environments === undefined) return { kind: 'loading', name: named };
  const env = environments?.find((e) => !e.production && e.name === named);
  return env && env.scopeId ? { kind: 'named', name: named, env: env as E & { scopeId: string } } : { kind: 'missing', name: named };
}
