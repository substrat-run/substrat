import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { projectRepositoryStatus, verticalSlug, z } from '@substrat-run/contracts';
import { ControlPlaneTransport } from '@substrat-run/control-plane-client';

/** What the dashboard's source-access route answers (`GET /api/clone/:teamId`). */
export const cloneReply = z.object({
  slug: verticalSlug,
  status: projectRepositoryStatus,
  access: z.object({ remote: z.string().url(), authorization: z.string().regex(/^Bearer \S+$/) }).optional(),
});

export async function requestClone(login: { dashboardUrl: string; bearerToken: string; teamId: string }, slug: string) {
  const dashboard = new ControlPlaneTransport({
    baseUrl: login.dashboardUrl, actor: null, contentType: null,
    headers: { authorization: `Bearer ${login.bearerToken}`, accept: 'application/vnd.substrat.clone+json' },
  });
  return dashboard.request(`/api/clone/${encodeURIComponent(login.teamId)}?slug=${encodeURIComponent(slug)}`, {
    method: 'GET', redirect: 'error',
  });
}

/**
 * The remote a hosted project answers, when it is one: `https` on the Artifacts host, with no
 * credential, query or fragment in it and the token nowhere in the URL. Null otherwise.
 */
export function hostedRemote(access: { remote: string; authorization: string }): URL | null {
  try {
    const url = new URL(access.remote);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.artifacts.cloudflare.net') ||
        url.username || url.password || url.search || url.hash || access.remote.includes(access.authorization.slice(7))) return null;
    return url;
  } catch {
    return null;
  }
}

/** Use no ambient configuration, templates, trace files, credential helpers or filter drivers. */
function cloneBranch(dir: string, branch: string, remote: string, authorization: string): string | null {
  const env = {
    PATH: process.env.PATH,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '/bin/false',
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: 'core.hooksPath', GIT_CONFIG_VALUE_1: '/dev/null',
  };
  const git = (args: string[], extra = {}) => execFileSync('git', args, {
    env: { ...env, ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  git(['clone', '--template=', '--no-checkout', '--single-branch', '--branch', branch, '--', remote, dir], {
    GIT_CONFIG_COUNT: '4',
    GIT_CONFIG_KEY_2: 'http.followRedirects', GIT_CONFIG_VALUE_2: 'false',
    GIT_CONFIG_KEY_3: 'http.extraHeader', GIT_CONFIG_VALUE_3: `Authorization: ${authorization}`,
  });
  try {
    git(['-C', dir, 'reset', '--hard', 'HEAD']);
    return git(['-C', dir, 'rev-parse', 'HEAD']);
  } catch {
    return null;
  }
}

export async function cloneProject(
  slug: string | undefined, destination: string | undefined, request: (slug: string) => Promise<Response>,
) {
  const none = { kind: 'none' } as const;
  if (!slug || !verticalSlug.safeParse(slug).success) {
    return { error: 'Usage: substrat clone <slug> [dir] [--tenant <workspace>] [--json]', repository: none };
  }
  const dir = resolve(destination ?? slug);
  try {
    if (readdirSync(dir).length) return { error: 'The destination directory is not empty.', repository: none };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { error: 'Cannot use the destination directory.', repository: none };
  }

  let data: z.infer<typeof cloneReply>;
  try {
    const response = await request(slug);
    if (response.status === 403) return { error: 'Only people who can manage apps in this workspace may clone source.', repository: none };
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
    return {
      error: `Source is on github.com/${owner}/${repo}, branch ${branch}, directory ${directory}. Clone it with your GitHub access.`,
      repository: { kind: status.state, owner, repo, branch, directory },
    };
  }
  const repository = { kind: status.state, branch: status.branch };
  try {
    if (!access) throw new Error();
    if (!hostedRemote(access)) throw new Error();
    const revision = cloneBranch(dir, status.branch, access.remote, access.authorization);
    if (!revision) return {
      error: `Git fetched the source but could not finish checkout in ${dir}. Inspect the partial clone before retrying in an empty directory.`,
      repository,
    };
    if (/^[0-9a-f]{40}$/.test(revision)) return { slug: data.slug, dir, repository, revision };
  } catch {
    // Neither Git diagnostics nor the response body are safe to print.
  }
  return { error: 'Could not clone the project branch. Check Git and try again.', repository };
}
