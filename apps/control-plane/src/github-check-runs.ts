/**
 * A platform build's check runs, written to one commit of a tenant's connected GitHub repository
 * (#2957) — injected into the control-plane API as its `githubCheckRuns` option. The builder maps
 * the build's record to one report per stage (apps/builder/src/check-runs.ts); this writes them.
 *
 * - **One token, for that repository, with `checks: write` and nothing else that writes.** An
 *   installation approved before the App asked for checks refuses a token naming them; that is
 *   `needs-permission`, which the tenant fixes by re-approving the App and a retry does not. Only
 *   GitHub's refusal is that (`REFUSED`, and not a rate limit): a 5xx, a rate limit, a network error
 *   or a key that does not sign is a 502, which the builder sends again.
 * - **An upsert by external id.** Each report names `<buildId>:<stage>`. The commit's runs of that
 *   name are read first and one carrying the id is updated, so a report repeated after a lost
 *   answer never adds a second run.
 * - **Output only where the repository is private.** A report's `logTail` is what the build's code
 *   printed. On a public repository anyone can read a check, so it becomes `output.text` only when
 *   GitHub says the repository is private; a summary is the platform's own sentence either way.
 */
import { ControlPlaneError, gh, GithubAppError, installationToken, rateLimited, type ControlPlaneApiOptions, type GithubConfig } from '@substrat-run/control-plane-api';
import { buildPagePath, CHECK_RUN_TEXT_MAX, checkRunName, parseCheckRunExternalId, type GithubCheckRunReport } from '@substrat-run/contracts';

type Write = NonNullable<ControlPlaneApiOptions['githubCheckRuns']>;

/** What writing check runs needs, and nothing else that writes. */
export const CHECKS_WRITE = { metadata: 'read', checks: 'write' } as const;

/**
 * What GitHub answers when it declines a token: 422 for a permission or repository the
 * installation does not grant, 403 or 404 for one suspended or removed.
 */
const REFUSED = new Set([403, 404, 422]);

/** The most runs of one name on one commit read when looking for a report's earlier run. */
const PAGE = 100;

type Run = { id: number; external_id: string | null };

/** The body GitHub is sent for one report: `output.text` only for a private repository. */
export function checkRunBody(report: GithubCheckRunReport, headSha: string, isPrivate: boolean, detailsUrl?: string): Record<string, unknown> {
  const text = isPrivate && report.logTail ? report.logTail.slice(-CHECK_RUN_TEXT_MAX) : undefined;
  return {
    name: checkRunName(report.stage),
    head_sha: headSha,
    external_id: report.externalId,
    ...(detailsUrl ? { details_url: detailsUrl } : {}),
    status: report.status,
    ...(report.conclusion ? { conclusion: report.conclusion } : {}),
    ...(report.startedAt ? { started_at: report.startedAt } : {}),
    ...(report.completedAt ? { completed_at: report.completedAt } : {}),
    output: {
      title: report.title,
      summary: report.summary,
      ...(text ? { text } : {}),
    },
  };
}

/**
 * `dashboardOrigin` is where the build's page is (`buildPagePath`), which each run links to. The page
 * asks for a sign-in and a seat in the team, so the link tells a stranger no more than the summary does.
 */
export async function writeGithubCheckRuns(cfg: GithubConfig, input: Parameters<Write>[0], dashboardOrigin?: string): ReturnType<Write> {
  const repository = `${input.owner}/${input.repo}`;
  let token: string;
  try {
    token = await installationToken(cfg, input.installationId, { name: input.repo, write: true, permissions: CHECKS_WRITE });
  } catch (error) {
    if (error instanceof GithubAppError && REFUSED.has(error.status) && !error.rateLimited) {
      return { outcome: 'needs-permission', detail: `the GitHub connection cannot write checks to ${repository}: grant the App that repository and approve its Checks write permission` };
    }
    const why = error instanceof GithubAppError ? `GitHub answered ${error.status}${error.rateLimited ? ', rate limited' : ''}` : 'no answer from GitHub';
    throw new ControlPlaneError(502, `a token to write checks to ${repository} could not be minted (${why})`);
  }
  const base = `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}`;
  const call = (path: string, init?: RequestInit) => gh(cfg, `${base}${path}`, `token ${token}`, init);
  const repo = await call('');
  if (!repo.ok) throw new ControlPlaneError(502, `GitHub answered ${repo.status} reading ${repository}`);
  // Anything but an explicit `private: true` is treated as public: output is left out.
  const isPrivate = ((await repo.json()) as { private?: unknown }).private === true;

  const runs: Array<{ stage: GithubCheckRunReport['stage']; id: number; action: 'created' | 'updated' }> = [];
  for (const report of input.runs) {
    const name = checkRunName(report.stage);
    const listed = await call(`/commits/${input.headSha}/check-runs?check_name=${encodeURIComponent(name)}&filter=all&per_page=${PAGE}`);
    if (!listed.ok) throw new ControlPlaneError(502, `GitHub answered ${listed.status} reading the checks of ${repository}`);
    const earlier = ((await listed.json()) as { check_runs?: Run[] }).check_runs?.find((r) => r.external_id === report.externalId);
    const buildId = parseCheckRunExternalId(report.externalId)?.buildId;
    const detailsUrl = dashboardOrigin && buildId ? new URL(buildPagePath(input.tenantId, buildId), dashboardOrigin).href : undefined;
    const body = checkRunBody(report, input.headSha, isPrivate, detailsUrl);
    const json = { 'content-type': 'application/json' };
    const written = earlier
      ? await call(`/check-runs/${earlier.id}`, { method: 'PATCH', headers: json, body: JSON.stringify({ ...body, head_sha: undefined }) })
      : await call('/check-runs', { method: 'POST', headers: json, body: JSON.stringify(body) });
    if (written.status === 403 || written.status === 429) {
      // A 403 is also GitHub's secondary rate limit: that one is tried again, not given up.
      if (rateLimited(written, await written.clone().text().catch(() => ''))) {
        throw new ControlPlaneError(502, `GitHub rate-limited writing the ${name} check of ${repository}`);
      }
      return { outcome: 'needs-permission', detail: `GitHub refused writing checks to ${repository}: approve the App's Checks write permission` };
    }
    if (!written.ok) throw new ControlPlaneError(502, `GitHub answered ${written.status} writing the ${name} check of ${repository}`);
    const id = ((await written.json()) as { id: number }).id;
    runs.push({ stage: report.stage, id, action: earlier ? 'updated' : 'created' });
  }
  return { outcome: 'reported', runs };
}
