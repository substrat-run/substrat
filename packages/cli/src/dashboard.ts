/**
 * `substrat dashboard <path>` — one of the dashboard's team reads, answered as JSON, with the
 * browser login `substrat login` stored. The dashboard's pages read the same routes, as the same
 * person, so what this prints is what that person's dashboard shows: an app's members, its
 * traffic, its settings. The Substrat pane in Claude reads it this way.
 *
 * Reads only: the dashboard refuses any other method with this login, and the command sends none.
 * A change is made signed in to the dashboard itself.
 *
 * The request goes through the CLI's one transport (#971), pointed at the dashboard rather than
 * the control plane: its `request` applies the base URL and the headers and hands back the
 * answer, which this module reads in the dashboard's own terms.
 */
import { ControlPlaneTransport } from '@substrat-run/control-plane-client';
import { failureMessage } from './problem.js';

/**
 * The dashboard that pairs with a control plane: `console[-env].substrat.net` serves its API and
 * `app[-env].substrat.net` the dashboard. Undefined for any other host (a local plane, say),
 * where `--dashboard` or SUBSTRAT_DASHBOARD_URL names it instead.
 */
export function dashboardUrlFor(controlPlaneUrl: string): string | undefined {
  let url: URL;
  try {
    url = new URL(controlPlaneUrl);
  } catch {
    return undefined;
  }
  const m = /^console(-[a-z0-9]+)?\.substrat\.net$/.exec(url.hostname);
  return m ? `${url.protocol}//app${m[1] ?? ''}.substrat.net` : undefined;
}

/**
 * The route a path names, under the team: `apps`, `/apps/<id>/members?limit=5`. The path is
 * always put after the team on the dashboard's own origin; one that climbs out of the team (`..`,
 * spelled plainly or percent-encoded), names a URL of its own, or is empty is refused, so the
 * command reaches the team routes and nothing else.
 */
export function teamRoute(teamId: string, path: string): string {
  const trimmed = path.trim().replace(/^\/+/, '');
  if (trimmed === '' || /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    throw new Error(`not a dashboard path: '${path}' — name a team route such as \`apps\` or \`apps/<appId>/members\``);
  }
  const [pathname, ...query] = trimmed.split('?');
  // A URL parser reads `%2e%2e` as `..` too, so a segment is judged as it decodes.
  if (pathname!.split(/\/|\\/).some((seg) => /^(\.|%2e){1,2}$/i.test(seg))) {
    throw new Error(`not a dashboard path: '${path}' — it may not leave the team's routes`);
  }
  return `/api/teams/${encodeURIComponent(teamId)}/${pathname}${query.length ? `?${query.join('?')}` : ''}`;
}

export type Fetch = typeof globalThis.fetch;

// The account read has one fixed path. Arbitrary paths always stay under a team.
export async function readDashboard(opts: {
  dashboardUrl: string;
  /** The browser login, as `substrat login` stored it. */
  bearerToken: string;
  signal?: AbortSignal;
  fetch?: Fetch;
} & ({ teamId: string; path: string } | { allWorkspaces: true })): Promise<unknown> {
  const route = 'allWorkspaces' in opts ? '/api/workspaces/deployments' : teamRoute(opts.teamId, opts.path);
  const dashboard = new ControlPlaneTransport({
    baseUrl: opts.dashboardUrl.replace(/\/+$/, ''),
    actor: null,
    // A read carries no body, so no content type.
    contentType: null,
    headers: { authorization: `Bearer ${opts.bearerToken}`, accept: 'application/json' },
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
  const url = dashboard.urlFor(route);
  const res = await dashboard.request(route, { method: 'GET', ...(opts.signal ? { signal: opts.signal } : {}) });
  const body = await res.text();
  if (!res.ok) {
    const hint =
      res.status === 401
        ? '\nThe dashboard did not accept the stored login: run `substrat login` again.'
        : res.status === 404
          ? '\nNo such route, or a team or app this login is not a member of.'
          : '';
    throw new Error(failureMessage('dashboard read failed', res.status, body) + hint);
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error(
      /^\s*</.test(body)
        ? `got HTML, not JSON, from ${url} — is ${opts.dashboardUrl} the dashboard (pass --dashboard or set SUBSTRAT_DASHBOARD_URL)?`
        : `got a non-JSON answer from ${url}: ${body.slice(0, 200)}`,
    );
  }
}

/**
 * Each workspace's dashboard address (#4599): the dashboard's origin and the team segment its
 * pages are addressed by (`https://app.substrat.net/<team>`), read from the team's own `about`
 * route. The segment is the dashboard's, not the workspace slug the control plane answers, so
 * it is read rather than derived. A team the dashboard does not answer for (none there yet, or
 * a read that failed) maps to null; the reads run side by side.
 */
export async function dashboardTeams(opts: {
  dashboardUrl: string;
  bearerToken: string;
  teamIds: readonly string[];
  fetch?: Fetch;
}): Promise<Map<string, string | null>> {
  const origin = opts.dashboardUrl.replace(/\/+$/, '');
  const read = async (teamId: string): Promise<[string, string | null]> => {
    try {
      const team = (await readDashboard({ ...opts, teamId, path: 'about', signal: AbortSignal.timeout(3000) })) as { slug?: unknown };
      return [teamId, typeof team?.slug === 'string' && team.slug ? `${origin}/${encodeURIComponent(team.slug)}` : null];
    } catch {
      return [teamId, null];
    }
  };
  return new Map(await Promise.all(opts.teamIds.map(read)));
}
