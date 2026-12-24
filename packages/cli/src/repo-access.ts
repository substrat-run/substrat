/**
 * `substrat repo access` and `substrat git-credential` (#4607): read access to a project's own
 * repository for a tool other than `substrat clone`.
 *
 * Both ask the route `substrat clone` asks (`GET /api/clone/:teamId`, #4680), so the rules are
 * that route's and nothing here adds to them: the dashboard checks the person's current role in
 * the workspace (managing apps, as opening the project in Studio does), the control plane records
 * the access in the workspace's activity before the builder mints a token, and the token is a
 * ten-minute **read** token on that one hosted repository. Nothing here writes a token to disk:
 * `repo access` prints it only with `--json`, for the tool that asked, and the credential helper
 * hands git a fresh one on every `get` and keeps none on `store`.
 */
import { verticalSlug, type z } from '@substrat-run/contracts';
import { cloneReply, hostedRemote } from './clone.js';

type Status = z.infer<typeof cloneReply>['status'];

export type RepoAccess =
  | {
      slug: string; kind: 'artifacts'; remote: string; branch: string; directory: '.';
      /** As Artifacts returns it, `?expires=` included: send it as `Authorization: Bearer <token>`. */
      token: string;
      /** The token's secret, for a client that speaks only username and password. */
      basicAuth: { username: 'x'; password: string };
      expiresAt: string | null;
    }
  | { slug: string; kind: 'github'; remote: string; branch: string; directory: string; credential: 'github' }
  | { error: string; repository: { kind: Status['state'] } };

/** A hosted repository's token, split as Artifacts' Git protocol takes it. Null when it is not one. */
function tokenParts(authorization: string): { token: string; secret: string; expires: number | null } | null {
  const m = /^Bearer (\S+)$/.exec(authorization);
  if (!m) return null;
  const token = m[1]!;
  const [secret = ''] = token.split('?');
  const expires = /[?&]expires=(\d+)(?:&|$)/.exec(token);
  return secret ? { token, secret, expires: expires ? Number(expires[1]) : null } : null;
}

/** Read access to `slug`'s repository, with `request` asking the dashboard for it. */
export async function repoAccess(slug: string | undefined, request: (slug: string) => Promise<Response>): Promise<RepoAccess> {
  const none = { kind: 'none' } as const;
  if (!slug || !verticalSlug.safeParse(slug).success) {
    return { error: 'Usage: substrat repo access <slug> [--tenant <workspace>] [--json]', repository: none };
  }
  let data: z.infer<typeof cloneReply>;
  try {
    const response = await request(slug);
    if (response.status === 403) return { error: 'Only people who can manage apps in this workspace may read its source.', repository: none };
    if (response.status === 404) return { error: 'No such app in this workspace.', repository: none };
    if (!response.ok) throw new Error();
    data = cloneReply.parse(await response.json());
  } catch {
    return { error: 'Could not read the project. Check your login and workspace and try again.', repository: none };
  }
  const { status, access } = data;
  if (status.state === 'none') return { error: 'Substrat holds no source for this app.', repository: none };
  if (status.state === 'github') {
    const { owner, repo, branch, directory } = status;
    return { slug: data.slug, kind: 'github', remote: `https://github.com/${owner}/${repo}.git`, branch, directory, credential: 'github' };
  }
  const parts = access && hostedRemote(access) ? tokenParts(access.authorization) : null;
  if (!access || !parts) return { error: 'Could not get read access to the project. Try again.', repository: { kind: status.state } };
  return {
    slug: data.slug, kind: 'artifacts', remote: access.remote, branch: status.branch, directory: '.',
    token: parts.token, basicAuth: { username: 'x', password: parts.secret },
    expiresAt: parts.expires === null ? null : new Date(parts.expires * 1000).toISOString(),
  };
}

/** The answer for a person: where the source is, never the token. */
export function formatRepoAccess(result: RepoAccess): string {
  if ('error' in result) return result.error;
  const where = `${result.remote}, branch ${result.branch}${result.directory === '.' ? '' : `, directory ${result.directory}`}`;
  if (result.kind === 'github') return `${result.slug} builds from ${where}. Use your own GitHub access to read it.`;
  return [
    `${result.slug} is hosted at ${where}.`,
    `A read token${result.expiresAt ? ` until ${result.expiresAt}` : ''} was issued; it is printed only with --json.`,
    `For plain git, run \`substrat repo setup-git ${result.slug}\` once: it makes \`substrat git-credential\` git's helper for this host.`,
  ].join('\n');
}

/** Runs `git` with these arguments, as one argument each and through no shell. */
export type GitRunner = (args: readonly string[]) => { status: number | null; stdout: string };

export const HELPER = '!substrat git-credential';
const ARTIFACTS_HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.artifacts\.cloudflare\.net$/;

/**
 * Make `substrat git-credential` the one helper git uses for `host`, in the global git config, and
 * say what was set. The empty helper comes first: it clears the helpers git collected before it (a
 * system `osxkeychain`, Git for Windows' Credential Manager), which git would otherwise ask to
 * `store` the token once it worked, so the token would be kept on disk and an expired copy handed
 * back later. The CLI sets it itself, with every value one argument to `git` and no shell between:
 * cmd.exe reads `''` as two characters and Windows PowerShell 5.1 drops an empty argument, so a
 * printed line would reset nothing there. `--replace-all` makes a second run leave the same list.
 * A helper configured later in the same file is still added after it; that one is the person's own.
 */
export function setupGit(host: string, git: GitRunner): string[] {
  if (!ARTIFACTS_HOST.test(host)) throw new Error(`not a hosted repository's host: ${host}`);
  const key = `credential.https://${host}`;
  const steps: Array<[readonly string[], string]> = [
    [['config', '--global', '--replace-all', `${key}.helper`, ''], `${key}.helper = (empty: clears git's other helpers for this host)`],
    [['config', '--global', '--add', `${key}.helper`, HELPER], `${key}.helper = ${HELPER}`],
    [['config', '--global', `${key}.useHttpPath`, 'true'], `${key}.useHttpPath = true`],
  ];
  const set: string[] = [];
  for (const [args, said] of steps) {
    if (git(args).status !== 0) throw new Error(`git config failed after setting ${set.length} of 3 values; undo with \`substrat repo setup-git --undo\``);
    set.push(said);
  }
  return set;
}

/**
 * Undo `setupGit` for every hosted-repository host it was run for: the hosts whose helper list in
 * the global git config names `substrat git-credential`. Only those keys are unset. Needs no login,
 * so it works after access is gone. Answers the hosts it cleared.
 */
export function undoSetupGit(git: GitRunner): string[] {
  const listed = git(['config', '--global', '--get-regexp', '^credential\\..*\\.helper$']);
  // 1: no such key at all, which is nothing to undo.
  if (listed.status === 1) return [];
  if (listed.status !== 0) throw new Error('could not read the global git config');
  const hosts = new Set<string>();
  for (const line of listed.stdout.split(/\r?\n/)) {
    const m = /^credential\.https:\/\/([^ ]+)\.helper (.*)$/i.exec(line);
    if (m && m[2] === HELPER && ARTIFACTS_HOST.test(m[1]!)) hosts.add(m[1]!);
  }
  for (const host of hosts) {
    const key = `credential.https://${host}`;
    // 5: the key is not set, which leaves it as undone as it should be.
    for (const args of [['config', '--global', '--unset-all', `${key}.helper`], ['config', '--global', '--unset-all', `${key}.useHttpPath`]]) {
      const { status } = git(args);
      if (status !== 0 && status !== 5) throw new Error(`could not unset ${args[3]} in the global git config`);
    }
  }
  return [...hosts];
}

/** The repository name the builder gives a project (`project-<id>`), from the path git asks about. */
const PROJECT_PATH = /(?:^|\/)project-([0-9a-hjkmnp-tv-z]{26})(?:\.git)?$/i;

const bare = (path: string) => path.replace(/^\/+/, '').replace(/\.git$/, '');

/**
 * One run of git's credential-helper protocol (gitcredentials(7)): `action` is `get`, `store` or
 * `erase`, `input` the `key=value` lines git wrote. The answer is what to print, and empty when
 * the helper has nothing to say, so git goes on to its other helpers: a host other than Artifacts,
 * no `path` (git sends one only with `credential.useHttpPath`), a repository that is no project of
 * a workspace this login reads, or any failure on the way. `store` and `erase` keep nothing.
 */
export async function gitCredential(action: string, input: string, deps: {
  /** The login's deployments across its workspaces (`/api/workspaces/deployments`). */
  deployments: () => Promise<unknown>;
  /** The source-access route, for one workspace's app. */
  access: (teamId: string, slug: string) => Promise<Response>;
  /** One line for the person at the terminal (stderr): never a credential. */
  warn?: (line: string) => void;
}): Promise<string> {
  if (action !== 'get') return '';
  const fields = new Map<string, string>();
  for (const line of input.split('\n')) {
    if (!line) break;
    const at = line.indexOf('=');
    if (at > 0) fields.set(line.slice(0, at), line.slice(at + 1));
  }
  const host = fields.get('host')?.toLowerCase();
  const path = fields.get('path');
  const id = path ? PROJECT_PATH.exec(path)?.[1]?.toUpperCase() : undefined;
  if (fields.get('protocol') !== 'https' || !host?.endsWith('.artifacts.cloudflare.net') || !path || !id) return '';
  try {
    let groups: unknown;
    try {
      groups = await deps.deployments();
    } catch {
      deps.warn?.('substrat: could not read your apps for this repository — run `substrat login` and try again');
      return '';
    }
    if (!Array.isArray(groups)) return '';
    let found: { teamId: string; slug: string } | undefined;
    for (const g of groups as Array<{ id?: unknown; deployments?: unknown }>) {
      if (typeof g?.id !== 'string' || !Array.isArray(g.deployments)) continue;
      for (const d of g.deployments as Array<{ slug?: unknown; repository?: { state?: unknown; projectId?: unknown } }>) {
        const r = d?.repository;
        if (typeof d?.slug === 'string' && r?.state === 'artifacts' && typeof r.projectId === 'string' && r.projectId.toUpperCase() === id) {
          found = { teamId: g.id, slug: d.slug };
        }
      }
    }
    if (!found) return '';
    const result = await repoAccess(found.slug, () => deps.access(found.teamId, found.slug));
    if (!('kind' in result) || result.kind !== 'artifacts') return '';
    // Only a token for the very repository git asked about.
    const remote = new URL(result.remote);
    if (remote.host.toLowerCase() !== host || bare(remote.pathname) !== bare(path)) return '';
    const expiry = result.expiresAt ? `password_expiry_utc=${Math.floor(Date.parse(result.expiresAt) / 1000)}\n` : '';
    return `username=${result.basicAuth.username}\npassword=${result.basicAuth.password}\n${expiry}`;
  } catch {
    return '';
  }
}
