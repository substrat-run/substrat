/**
 * GitHub App boundary — the only file that talks to api.github.com.
 *
 * This is host code (a connector-shaped adapter for the outside world, never module
 * code): it holds the App's private key, mints short-lived tokens, and lists repos.
 * The per-tenant connection stores only the `installationId` (which repos the tenant
 * granted us) — never a long-lived token. An installation access token is minted on
 * demand from the App JWT and expires in an hour, so nothing durable is a bearer
 * secret. The App private key is platform infrastructure (a worker secret), not
 * per-tenant.
 *
 * Flow: App JWT (RS256, signed with the private key) → installation access token
 * (`POST /app/installations/:id/access_tokens`) → repo list (`GET
 * /installation/repositories`). See docs/architecture/connections.md §3.5.1.
 */

import { gh, appJwt, installationToken, githubConfig, type GithubConfig } from '@substrat-run/control-plane-api';
export { githubConfig, installUrl, type GithubConfig } from '@substrat-run/control-plane-api';

/** The GitHub account (org/user login) an installation belongs to — our `externalAccountRef`. */
export async function installationAccount(cfg: GithubConfig, installationId: string): Promise<string | null> {
  const res = await gh(cfg, `/app/installations/${encodeURIComponent(installationId)}`, `Bearer ${await appJwt(cfg)}`);
  if (!res.ok) return null;
  const body = (await res.json()) as { account?: { login?: string } | null };
  return body.account?.login ?? null;
}

/** The App's OAuth client: what turns the install callback's `code` into the person's own GitHub token. */
export interface GithubUserAuth {
  clientId: string;
  clientSecret: string;
}

/** The App's OAuth client from the worker's secrets, or null while either is unset. */
export function githubUserAuth(env: { GITHUB_APP_CLIENT_ID?: string; GITHUB_APP_CLIENT_SECRET?: string }): GithubUserAuth | null {
  if (!env.GITHUB_APP_CLIENT_ID || !env.GITHUB_APP_CLIENT_SECRET) return null;
  return { clientId: env.GITHUB_APP_CLIENT_ID, clientSecret: env.GITHUB_APP_CLIENT_SECRET };
}

/** Why an install callback's installation was not confirmed as the person's own. */
export type InstallationRefusal = 'code-rejected' | 'lookup-failed' | 'not-admin' | 'too-many' | 'no-repositories' | 'no-account';

/** How many pages of an installation's repositories are read, on either side, before refusing (100 each). */
export const INSTALLATION_REPOSITORY_PAGES = 10;

/** One page-walked repository list: each repository's id and, on the person's side, whether they administer it. */
type RepositoryList = { refused: InstallationRefusal } | { total: number; repos: Map<number, boolean> };

async function readRepositories(cfg: GithubConfig, path: string, auth: string): Promise<RepositoryList> {
  const repos = new Map<number, boolean>();
  let total = 0;
  for (let page = 1; ; page++) {
    if (page > INSTALLATION_REPOSITORY_PAGES) return { refused: 'too-many' };
    let body: { total_count?: unknown; repositories?: Array<{ id?: unknown; permissions?: { admin?: unknown } }> };
    try {
      const res = await gh(cfg, `${path}?per_page=100&page=${page}`, auth);
      if (!res.ok) return { refused: res.status === 404 || res.status === 403 ? 'not-admin' : 'lookup-failed' };
      body = (await res.json()) as typeof body;
    } catch {
      return { refused: 'lookup-failed' };
    }
    if (typeof body.total_count !== 'number' || !Array.isArray(body.repositories)) return { refused: 'lookup-failed' };
    total = body.total_count;
    if (total > INSTALLATION_REPOSITORY_PAGES * 100) return { refused: 'too-many' };
    for (const r of body.repositories) {
      if (typeof r.id !== 'number') return { refused: 'lookup-failed' };
      repos.set(r.id, r.permissions?.admin === true);
    }
    if (body.repositories.length < 100 || repos.size >= total) break;
  }
  return { total, repos };
}

/** Revoke a user token the callback has finished with. Best effort: it expires on its own regardless. */
async function revokeUserToken(cfg: GithubConfig, auth: GithubUserAuth, token: string): Promise<void> {
  try {
    await gh(cfg, `/applications/${encodeURIComponent(auth.clientId)}/token`, `Basic ${btoa(`${auth.clientId}:${auth.clientSecret}`)}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ access_token: token }),
    });
  } catch {
    // Nothing to do: the token was never stored and expires within hours.
  }
}

/**
 * Confirm the installation an install callback names with the person's own GitHub account. The
 * callback's `code` is exchanged for their user token, and the installation is accepted only if
 * they administer every repository it covers: the repositories their token sees in it
 * (`GET /user/installations/{id}/repositories`, each with their `permissions`) must be exactly the
 * installation's own (`GET /installation/repositories`), by id and by total count, every one with
 * `admin`. Every page is read; a list longer than the cap, an empty one, or any failed read
 * refuses. The token is used for these reads alone, revoked after, and never stored or logged.
 *
 * Answers the installation's account login (the connection's `externalAccountRef`), or why not.
 */
export async function confirmUserInstallation(
  cfg: GithubConfig,
  auth: GithubUserAuth,
  code: string,
  installationId: string,
): Promise<{ account: string } | { refused: InstallationRefusal }> {
  let token: string;
  try {
    const res = await cfg.fetchImpl('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'substrat-dashboard' },
      body: JSON.stringify({ client_id: auth.clientId, client_secret: auth.clientSecret, code }),
    });
    if (!res.ok) return { refused: 'lookup-failed' };
    // A bad, used or expired code answers 200 with an `error` field and no token.
    const body = (await res.json()) as { access_token?: unknown };
    if (typeof body.access_token !== 'string' || body.access_token === '') return { refused: 'code-rejected' };
    token = body.access_token;
  } catch {
    return { refused: 'lookup-failed' };
  }
  try {
    const id = encodeURIComponent(installationId);
    const theirs = await readRepositories(cfg, `/user/installations/${id}/repositories`, `Bearer ${token}`);
    if ('refused' in theirs) return theirs;
    let installationAuth: string;
    try {
      installationAuth = `token ${await installationToken(cfg, installationId)}`;
    } catch {
      return { refused: 'lookup-failed' };
    }
    const all = await readRepositories(cfg, '/installation/repositories', installationAuth);
    if ('refused' in all) return all;
    if (all.total === 0 || all.repos.size === 0) return { refused: 'no-repositories' };
    const same = theirs.total === all.total && theirs.repos.size === all.repos.size && all.repos.size === all.total
      && [...all.repos.keys()].every((r) => theirs.repos.has(r));
    if (!same || [...theirs.repos.values()].some((admin) => !admin)) return { refused: 'not-admin' };
    const account = await installationAccount(cfg, installationId).catch(() => null);
    return account ? { account } : { refused: 'no-account' };
  } finally {
    await revokeUserToken(cfg, auth, token);
  }
}

/** One repository, trimmed to what the import UI needs. */
export interface GithubRepo {
  fullName: string;
  defaultBranch: string;
  private: boolean;
  updatedAt: string;
}

/** One branch of a repo, as the import UI's branch picker needs it. */
export interface GithubBranch {
  name: string;
}

/** List a repo's branches with the installation's token (paginates to a sane cap). */
export async function listRepoBranches(
  cfg: GithubConfig,
  installationId: string,
  repoFullName: string,
): Promise<GithubBranch[]> {
  const token = await installationToken(cfg, installationId);
  const repo = encodeRepo(repoFullName);
  const branches: GithubBranch[] = [];
  for (let page = 1; page <= 5; page++) {
    const res = await gh(cfg, `/repos/${repo}/branches?per_page=100&page=${page}`, `token ${token}`);
    if (!res.ok) throw new Error(`github: list branches failed (${res.status})`);
    const body = (await res.json()) as Array<{ name: string }>;
    for (const b of body) branches.push({ name: b.name });
    if (body.length < 100) break;
  }
  return branches;
}

/**
 * Whether `directory` on a branch holds a `package.json`: what a build of the app starts from. GitHub
 * answers 404 for a repository, a branch or a file the installation cannot see, so all read as false.
 */
export async function hasPackageJson(
  cfg: GithubConfig,
  installationId: string,
  repoFullName: string,
  branch: string,
  directory: string | null,
): Promise<boolean> {
  const token = await installationToken(cfg, installationId);
  const path = [...(directory ? directory.split('/') : []), 'package.json'].map(encodeURIComponent).join('/');
  const res = await gh(cfg, `/repos/${encodeRepo(repoFullName)}/contents/${path}?ref=${encodeURIComponent(branch)}`, `token ${token}`);
  if (res.status === 404) return false;
  if (!res.ok) throw new Error(`github: read package.json failed (${res.status})`);
  return true;
}

/** `owner/name` → path segments, each encoded (a repo name can't contain `/` beyond the one). */
const encodeRepo = (fullName: string): string =>
  fullName.split('/').map(encodeURIComponent).join('/');

export interface SetupRepoCiInput {
  repoFullName: string;
  branch: string;
  /** The bare app slug the deploy workflow pushes. */
  slug: string;
  /** e.g. `.github/workflows/substrat-deploy.yml` */
  workflowPath: string;
  /** The file to commit. */
  workflowContent: string;
  /** e.g. `SUBSTRAT_SERVICE_TOKEN` */
  secretName: string;
  secretValue: string;
  /** Seals `secretValue` to the repo's Actions public key (github-seal.ts, injected for testability). */
  seal: (message: string, recipientPublicKeyB64: string) => string;
}

/** Only update a generated workflow whose push steps all deploy the requested app. */
function workflowDeploys(blob: { type?: string; encoding?: string; content?: string }, slug: string): boolean {
  if (blob.type !== 'file' || blob.encoding !== 'base64' || typeof blob.content !== 'string') return false;
  let yaml: string;
  try {
    yaml = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(Uint8Array.from(atob(blob.content), (c) => c.charCodeAt(0)));
  } catch {
    return false;
  }
  const lines = yaml.split(/\r?\n/);
  if (!lines.some((line) => line.startsWith('# Generated by Substrat (substrat init --ci github).'))) return false;
  const pushes = lines.map((line) => line.trim()).filter((line) => line.startsWith('npx @substrat-run/cli push '));
  return pushes.length > 0 && pushes.every((line) => {
    const targets = [...line.matchAll(/ --slug (\S+)/g)];
    return targets.length === 1 && targets[0]?.[1] === slug;
  });
}

/**
 * One-click CI setup on a customer repo: write the push credential as an Actions
 * secret, then commit the deploy workflow to the chosen branch. Both writes need the
 * App's WIDENED permissions (contents: write, workflows, secrets) — a 403/404 from
 * GitHub on an app installed before the widening surfaces as `needsPermissions`, so
 * the UI can say "re-approve the App". Read the file before writing the secret: an
 * existing, different workflow leaves both untouched. When setup proceeds, the secret
 * still goes before the commit so the first CI run can find its credential.
 */
export async function setupRepoCi(
  cfg: GithubConfig,
  installationId: string,
  input: SetupRepoCiInput,
): Promise<{ workflowUpdated: boolean } | { needsPermissions: true } | { workflowConflict: true }> {
  const token = await installationToken(cfg, installationId);
  const repo = encodeRepo(input.repoFullName);
  const contents = `/repos/${repo}/contents`;
  const path = input.workflowPath.split('/').map(encodeURIComponent).join('/');
  const ref = `?ref=${encodeURIComponent(input.branch)}`;
  const existing = await gh(cfg, `${contents}/${path}${ref}`, `token ${token}`);
  let sha: string | undefined;
  if (existing.ok) {
    const blob = (await existing.json()) as { sha?: string; type?: string; encoding?: string; content?: string } | null;
    if (typeof blob?.sha !== 'string' || blob.sha.length === 0 || !workflowDeploys(blob, input.slug)) return { workflowConflict: true };
    sha = blob.sha;
  } else if (existing.status === 404) {
    // GitHub also returns 404 for inaccessible contents. Confirm we can read this branch's
    // root before treating the file as absent and writing the shared repository secret.
    const root = await gh(cfg, `${contents}${ref}`, `token ${token}`);
    if (root.status === 403 || root.status === 404) return { needsPermissions: true };
    if (!root.ok) throw new Error(`github: read branch contents failed (${root.status})`);
  } else if (existing.status === 403) {
    return { needsPermissions: true };
  } else {
    throw new Error(`github: read deploy workflow failed (${existing.status})`);
  }

  // The repo's Actions public key — GitHub only accepts secrets sealed to it.
  const keyRes = await gh(cfg, `/repos/${repo}/actions/secrets/public-key`, `token ${token}`);
  if (keyRes.status === 403 || keyRes.status === 404) return { needsPermissions: true };
  if (!keyRes.ok) throw new Error(`github: actions public key failed (${keyRes.status})`);
  const { key, key_id } = (await keyRes.json()) as { key: string; key_id: string };

  const secretRes = await gh(
    cfg,
    `/repos/${repo}/actions/secrets/${encodeURIComponent(input.secretName)}`,
    `token ${token}`,
    {
      method: 'PUT',
      body: JSON.stringify({ encrypted_value: input.seal(input.secretValue, key), key_id }),
      headers: { 'content-type': 'application/json' },
    },
  );
  if (secretRes.status === 403) return { needsPermissions: true };
  if (!secretRes.ok) throw new Error(`github: set actions secret failed (${secretRes.status})`);

  // GitHub requires the blob SHA for an update. A concurrent file edit fails that commit.
  const bytes = new TextEncoder().encode(input.workflowContent);
  const put = await gh(cfg, `${contents}/${path}`, `token ${token}`, {
    method: 'PUT',
    body: JSON.stringify({
      message: sha ? 'Update Substrat deploy workflow' : 'Add Substrat deploy workflow',
      content: btoa(String.fromCharCode(...bytes)),
      branch: input.branch,
      ...(sha ? { sha } : {}),
    }),
    headers: { 'content-type': 'application/json' },
  });
  // Committing under .github/workflows without the `workflows` permission is a 403
  // (and on some paths a 404) — the re-approve case again, not a hard error.
  if (put.status === 403 || put.status === 404) return { needsPermissions: true };
  if (!put.ok) throw new Error(`github: commit workflow failed (${put.status})`);
  return { workflowUpdated: Boolean(sha) };
}

/**
 * The workflow one-click setup commits. The generator itself lives in
 * `@substrat-run/contracts` (`ci.ts`) because there are three writers of this one file —
 * this path, `substrat init --ci github`, and the manual copy-paste path
 * (`GET /api/teams/:teamId/github/workflow-preview`) — and a builder must get the same workflow
 * whichever they use. Re-exported so the worker keeps importing it from here.
 *
 * The dashboard commits the `trunk` release mode: a private vertical's push lands
 * admitted and its prod channel is self-serve, so merging IS the deploy. Rollback is the
 * dashboard's go-live history. A listed app's pending version is left for staff
 * admission. A version that changes the permission/migration surface can still
 * fail the promote (promote from the dashboard, which shows the diff to
 * acknowledge). A builder who wants the release-train shape instead runs
 * `substrat init --ci github --release changesets`.
 */
export { deployWorkflowYaml, normalizeWorkflowDir } from '@substrat-run/contracts';

/**
 * Create-or-update the sticky preview comment on a PR (the platform half of the
 * per-PR preview loop — the webhook DO calls this once CI's `preview create`
 * lands, and again with the reaped body on close). Finds the comment by its
 * leading marker — the SAME convention as the generated workflow's comment step,
 * so whichever writer runs first, the other updates in place. PR comments ride
 * the issues API; writing them needs the App's `pull_requests: write` permission,
 * and a 403/404 from an installation approved before that widening surfaces as
 * `needsPermissions` (retrying cannot fix it — the caller should stop, not loop).
 */
export async function upsertPrComment(
  cfg: GithubConfig,
  installationId: string,
  repoFullName: string,
  prNumber: number,
  marker: string,
  body: string,
): Promise<{ ok: true } | { needsPermissions: true }> {
  const token = await installationToken(cfg, installationId);
  const repo = encodeRepo(repoFullName);
  let existingId: number | undefined;
  for (let page = 1; page <= 3 && existingId === undefined; page++) {
    const res = await gh(cfg, `/repos/${repo}/issues/${prNumber}/comments?per_page=100&page=${page}`, `token ${token}`);
    if (res.status === 403 || res.status === 404) return { needsPermissions: true };
    if (!res.ok) throw new Error(`github: list PR comments failed (${res.status})`);
    const comments = (await res.json()) as Array<{ id: number; body?: string }>;
    existingId = comments.find((x) => x.body?.startsWith(marker))?.id;
    if (comments.length < 100) break;
  }
  const res = await gh(
    cfg,
    existingId !== undefined ? `/repos/${repo}/issues/comments/${existingId}` : `/repos/${repo}/issues/${prNumber}/comments`,
    `token ${token}`,
    { method: existingId !== undefined ? 'PATCH' : 'POST', body: JSON.stringify({ body }), headers: { 'content-type': 'application/json' } },
  );
  if (res.status === 403 || res.status === 404) return { needsPermissions: true };
  if (!res.ok) throw new Error(`github: write PR comment failed (${res.status})`);
  return { ok: true };
}

/** List the repos the tenant granted this installation (paginates to a sane cap). */
export async function listInstallationRepos(cfg: GithubConfig, installationId: string): Promise<GithubRepo[]> {
  const token = await installationToken(cfg, installationId);
  const repos: GithubRepo[] = [];
  for (let page = 1; page <= 5; page++) {
    const res = await gh(cfg, `/installation/repositories?per_page=100&page=${page}`, `token ${token}`);
    if (!res.ok) throw new Error(`github: list repositories failed (${res.status})`);
    const body = (await res.json()) as {
      repositories: Array<{ full_name: string; default_branch: string; private: boolean; updated_at: string }>;
    };
    for (const r of body.repositories) {
      repos.push({ fullName: r.full_name, defaultBranch: r.default_branch, private: r.private, updatedAt: r.updated_at });
    }
    if (body.repositories.length < 100) break;
  }
  return repos;
}

/** One pull request, trimmed to what the Build preview page shows. */
export interface GithubPullRequest {
  number: number;
  title: string;
  htmlUrl: string;
  state: 'open' | 'closed';
  labels: string[];
}

/** Read one PR with the installation's token; null when GitHub answers 404 (no such PR, or not granted). */
export async function getPullRequest(
  cfg: GithubConfig,
  installationId: string,
  repoFullName: string,
  prNumber: number,
): Promise<GithubPullRequest | null> {
  const token = await installationToken(cfg, installationId);
  const res = await gh(cfg, `/repos/${encodeRepo(repoFullName)}/pulls/${prNumber}`, `token ${token}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`github: read pull request failed (${res.status})`);
  const pr = (await res.json()) as { number: number; title: string; html_url: string; state: string; labels?: Array<{ name: string }> };
  return {
    number: pr.number,
    title: pr.title,
    htmlUrl: pr.html_url,
    state: pr.state === 'open' ? 'open' : 'closed',
    labels: (pr.labels ?? []).map((l) => l.name),
  };
}

/**
 * Put `label` on a PR, creating the label in the repo first when it has none by that name.
 * Labels ride the issues API, and both writes are allowed by the App's `pull_requests: write`
 * — the permission the preview comment already needs — so no new permission is asked for.
 * Creating first, rather than relying on GitHub to create a missing label on add, gives the
 * label its colour and description; a 422 there means it already exists, which is the
 * common case. A 403/404 from the add is an installation approved before that permission:
 * `needsPermissions`, which re-approving the App fixes and a retry cannot.
 *
 * Labelled by the App, the `pull_request` `labeled` event DOES start workflows (only the
 * workflow's own GITHUB_TOKEN is barred from doing that), which is the whole point.
 */
export async function labelPullRequest(
  cfg: GithubConfig,
  installationId: string,
  repoFullName: string,
  prNumber: number,
  label: { name: string; color: string; description: string },
): Promise<{ ok: true } | { needsPermissions: true }> {
  const token = await installationToken(cfg, installationId);
  const repo = encodeRepo(repoFullName);
  const json = { 'content-type': 'application/json' };
  const create = await gh(cfg, `/repos/${repo}/labels`, `token ${token}`, { method: 'POST', body: JSON.stringify(label), headers: json });
  // A refused create is not the verdict: adding a label the repo lacks creates it too (in
  // GitHub's default colour), and the add below is the call whose refusal means the App may
  // not label this repo.
  if (!create.ok && ![403, 404, 422].includes(create.status)) throw new Error(`github: create label failed (${create.status})`);
  const add = await gh(cfg, `/repos/${repo}/issues/${prNumber}/labels`, `token ${token}`, {
    method: 'POST',
    body: JSON.stringify({ labels: [label.name] }),
    headers: json,
  });
  if (add.status === 403 || add.status === 404) return { needsPermissions: true };
  if (!add.ok) throw new Error(`github: add label failed (${add.status})`);
  return { ok: true };
}

/**
 * The paths a PR changes (renames name both sides). GitHub serves at most 3000 files for a
 * PR, 100 a page; the caller only asks whether ANY of them is in a set, so it may stop early.
 */
export async function listPullRequestFiles(
  cfg: GithubConfig,
  installationId: string,
  repoFullName: string,
  prNumber: number,
): Promise<string[]> {
  const token = await installationToken(cfg, installationId);
  const repo = encodeRepo(repoFullName);
  const files: string[] = [];
  for (let page = 1; page <= 30; page++) {
    const res = await gh(cfg, `/repos/${repo}/pulls/${prNumber}/files?per_page=100&page=${page}`, `token ${token}`);
    if (!res.ok) throw new Error(`github: list pull request files failed (${res.status})`);
    const body = (await res.json()) as Array<{ filename: string; previous_filename?: string }>;
    for (const f of body) files.push(f.filename, ...(f.previous_filename ? [f.previous_filename] : []));
    if (body.length < 100) break;
  }
  return files;
}
