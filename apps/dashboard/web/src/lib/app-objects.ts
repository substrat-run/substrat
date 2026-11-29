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
 * The environments an app has. Production always, and it is what runs today: the `prod`
 * channel, the serving script, the installs and their hostnames (D-83). Named environments
 * beside it are step 3 of #3530 and do not exist yet, so the switcher lists this one.
 */
export interface AppEnvironment {
  /** The identifier a command or a route names; `prod` is production's, as the channel is. */
  id: string;
  label: string;
}
export const PRODUCTION: AppEnvironment = { id: 'prod', label: 'Production' };
export const APP_ENVIRONMENTS: readonly AppEnvironment[] = [PRODUCTION];
