import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatRepoAccess, gitCredential, repoAccess, setupGit, undoSetupGit, type GitRunner } from '../src/repo-access.js';

const SECRET = 'art_v1_fixturesecret';
const EXPIRES = 1765552200;
const TOKEN = `${SECRET}?expires=${EXPIRES}`;
const PROJECT = '01JZ00000000000000000000PA';
const TEAM = '01JZ00000000000000000000SV';
const HOST = 'acct.artifacts.cloudflare.net';
const REMOTE = `https://${HOST}/git/ns/project-${PROJECT.toLowerCase()}.git`;

const artifacts = { state: 'artifacts', projectId: PROJECT, branch: 'main' };
const github = { state: 'github', projectId: PROJECT, owner: 'acme', repo: 'apps', branch: 'main', directory: 'todo' };

function answer(status: object, access: object | null = { remote: REMOTE, authorization: `Bearer ${TOKEN}` }, code = 200) {
  return async () => code === 200 ? Response.json({ slug: 'acme/todo', status, ...(access ? { access } : {}) }) : new Response('{}', { status: code });
}

describe('substrat repo access', () => {
  it('answers a hosted project with the token, its Basic-auth secret and its expiry', async () => {
    const result = await repoAccess('todo', answer(artifacts));
    expect(result).toEqual({
      slug: 'acme/todo', kind: 'artifacts', remote: REMOTE, branch: 'main', directory: '.',
      token: TOKEN, basicAuth: { username: 'x', password: SECRET }, expiresAt: new Date(EXPIRES * 1000).toISOString(),
    });
    const text = formatRepoAccess(result);
    expect(text).toContain(REMOTE);
    expect(text).not.toContain(SECRET);
  });

  it('answers a GitHub project with its location and leaves the credential to the caller', async () => {
    const result = await repoAccess('todo', answer(github, null));
    expect(result).toEqual({
      slug: 'acme/todo', kind: 'github', remote: 'https://github.com/acme/apps.git', branch: 'main', directory: 'todo', credential: 'github',
    });
  });

  it.each([
    ['no project', answer({ state: 'none' }, null), 'holds no source'],
    ['a caller who may not manage apps', answer(artifacts, null, 403), 'manage apps'],
    ['another workspace’s or an unknown app', answer(artifacts, null, 404), 'No such app'],
    ['a remote carrying userinfo', answer(artifacts, { remote: REMOTE.replace('https://', 'https://u:p@'), authorization: `Bearer ${TOKEN}` }), 'Could not'],
    ['a remote off the Artifacts host', answer(artifacts, { remote: 'https://example.com/x.git', authorization: `Bearer ${TOKEN}` }), 'Could not'],
    ['a hosted project answered without access', answer(artifacts, null), 'Could not'],
  ])('refuses %s without a token', async (_, request, sentence) => {
    const result = await repoAccess('todo', request);
    expect('error' in result && result.error).toContain(sentence);
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('refuses a malformed slug before any request', async () => {
    let asked = false;
    const result = await repoAccess('../x', async () => { asked = true; return new Response(); });
    expect(asked).toBe(false);
    expect('error' in result).toBe(true);
  });
});

describe('substrat git-credential', () => {
  const groups = [
    { id: 'other', name: 'Other', slug: 'other', deployments: [{ slug: 'other/app', repository: { state: 'none', kind: 'none' } }] },
    { id: TEAM, name: 'Acme', slug: 'acme', deployments: [{ slug: 'acme/todo', repository: { ...artifacts, kind: 'artifacts' } }] },
  ];
  const input = (fields: Record<string, string>) => Object.entries(fields).map(([k, v]) => `${k}=${v}`).join('\n') + '\n\n';
  const get = input({ protocol: 'https', host: HOST, path: `git/ns/project-${PROJECT.toLowerCase()}.git` });

  function deps(access = answer(artifacts)) {
    const asked: Array<[string, string]> = [];
    return {
      asked,
      deployments: async () => groups,
      access: async (teamId: string, slug: string) => { asked.push([teamId, slug]); return access(); },
    };
  }

  it('answers a fresh read token for the member’s own hosted project', async () => {
    const d = deps();
    expect(await gitCredential('get', get, d)).toBe(`username=x\npassword=${SECRET}\npassword_expiry_utc=${EXPIRES}\n`);
    expect(d.asked).toEqual([[TEAM, 'acme/todo']]);
  });

  it.each([
    ['another host', input({ protocol: 'https', host: 'github.com', path: `git/ns/project-${PROJECT.toLowerCase()}.git` })],
    ['plain http', input({ protocol: 'http', host: HOST, path: `git/ns/project-${PROJECT.toLowerCase()}.git` })],
    ['no path (credential.useHttpPath off)', input({ protocol: 'https', host: HOST })],
    ['a repository that is no project', input({ protocol: 'https', host: HOST, path: 'git/ns/snapshots-x.git' })],
    ['a project not among the member’s', input({ protocol: 'https', host: HOST, path: 'git/ns/project-01jz00000000000000000000zz.git' })],
  ])('answers nothing for %s, without asking for a token', async (_, text) => {
    const d = deps();
    expect(await gitCredential('get', text, d)).toBe('');
    expect(d.asked).toEqual([]);
  });

  it.each([
    ['a refused access', answer(artifacts, null, 403)],
    ['a token for a different repository than git asked about', answer(artifacts, { remote: `https://${HOST}/git/ns/project-other.git`, authorization: `Bearer ${TOKEN}` })],
  ])('answers nothing for %s', async (_, access) => {
    expect(await gitCredential('get', get, deps(access))).toBe('');
  });

  it('answers nothing when the login cannot be read, and says so on stderr only', async () => {
    const warned: string[] = [];
    const d = { ...deps(), deployments: async () => { throw new Error('no login'); }, warn: (line: string) => warned.push(line) };
    expect(await gitCredential('get', get, d)).toBe('');
    expect(warned).toEqual([expect.stringContaining('substrat login')]);
  });

  it.each(['store', 'erase', 'unknown'])('keeps nothing on %s', async (action) => {
    const d = deps();
    expect(await gitCredential(action, input({ protocol: 'https', host: HOST, username: 'x', password: SECRET }), d)).toBe('');
    expect(d.asked).toEqual([]);
  });
});

describe('substrat repo setup-git', () => {
  const recorder = (status: (args: readonly string[]) => number = () => 0, stdout = '') => {
    const calls: string[][] = [];
    const git: GitRunner = (args) => { calls.push([...args]); return { status: status(args), stdout }; };
    return { calls, git };
  };
  const key = `credential.https://${HOST}`;

  it('passes the empty helper to git as an argument of its own, then this helper, then useHttpPath', () => {
    const { calls, git } = recorder();
    const said = setupGit(HOST, git);
    expect(calls).toEqual([
      ['config', '--global', '--replace-all', `${key}.helper`, ''],
      ['config', '--global', '--add', `${key}.helper`, '!substrat git-credential'],
      ['config', '--global', `${key}.useHttpPath`, 'true'],
    ]);
    expect(said).toHaveLength(3);
    expect(said[0]).toContain('empty');
  });

  it('refuses a host that is no hosted repository’s, before running git', () => {
    const { calls, git } = recorder();
    expect(() => setupGit('github.com', git)).toThrow();
    expect(() => setupGit(`evil.com/x.${HOST}`, git)).toThrow();
    expect(calls).toEqual([]);
  });

  it('stops at the first failed step and names the undo', () => {
    const { calls, git } = recorder((args) => args.includes('--add') ? 1 : 0);
    expect(() => setupGit(HOST, git)).toThrow('substrat repo setup-git --undo');
    expect(calls).toHaveLength(2);
  });

  it('undoes only the hosts set up for substrat git-credential', () => {
    const other = 'other.artifacts.cloudflare.net';
    const listed = [
      `credential.https://${HOST}.helper `, `credential.https://${HOST}.helper !substrat git-credential`,
      `credential.https://${other}.helper osxkeychain`,
      'credential.https://github.com.helper !substrat git-credential',
      'credential.helper osxkeychain',
    ].join('\n');
    const { calls, git } = recorder((args) => args.includes('--unset-all') && args[3]!.endsWith('useHttpPath') ? 5 : 0, listed);
    expect(undoSetupGit(git)).toEqual([HOST]);
    expect(calls.slice(1)).toEqual([
      ['config', '--global', '--unset-all', `${key}.helper`],
      ['config', '--global', '--unset-all', `${key}.useHttpPath`],
    ]);
  });

  it('has nothing to undo in a config with no helpers', () => {
    expect(undoSetupGit(recorder(() => 1).git)).toEqual([]);
  });

  it('points a person to setup-git rather than printing shell lines', async () => {
    const text = formatRepoAccess(await repoAccess('todo', answer(artifacts)));
    expect(text).toContain('substrat repo setup-git acme/todo');
    expect(text).not.toContain('git config');
  });

  // Real git, run the way the CLI runs it (no shell), after a helper the person already had (as
  // Apple's git lists osxkeychain): git asks every listed helper to store a credential that worked.
  // No system config is read, so the machine's own keychain is never asked. The fixture's helpers
  // are sh scripts on a POSIX PATH, which Git for Windows does not run from a drive-letter path.
  const posix = process.platform !== 'win32';

  function realGit(skip?: (args: readonly string[]) => boolean) {
    const root = mkdtempSync(join(tmpdir(), 'git-credential-'));
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'bin/substrat'), `#!/bin/sh\ncat >/dev/null\n[ "$2" = get ] && printf 'username=x\\npassword=${SECRET}\\n'\nexit 0\n`);
    writeFileSync(join(root, 'keychain'), `#!/bin/sh\ncat >> "${join(root, 'stored')}"\n`);
    writeFileSync(join(root, 'stored'), '');
    chmodSync(join(root, 'bin/substrat'), 0o755);
    chmodSync(join(root, 'keychain'), 0o755);
    const env = {
      PATH: `${join(root, 'bin')}:${process.env.PATH}`, HOME: root, GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_GLOBAL: join(root, 'global'), GIT_CONFIG_NOSYSTEM: '1',
    };
    const git: GitRunner = (args) => {
      if (skip?.(args)) return { status: 0, stdout: '' };
      const r = spawnSync('git', [...args], { env, encoding: 'utf8', shell: false });
      return { status: r.status, stdout: r.stdout };
    };
    git(['config', '--global', 'credential.helper', join(root, 'keychain')]);
    const use = () => {
      const asked = `protocol=https\nhost=${HOST}\npath=git/ns/project-x.git\n\n`;
      const filled = execFileSync('git', ['credential', 'fill'], { env, input: asked, encoding: 'utf8' });
      execFileSync('git', ['credential', 'approve'], { env, input: filled });
      return { answered: filled.includes(`password=${SECRET}`), stored: readFileSync(join(root, 'stored'), 'utf8') };
    };
    const helpers = (k: string) => git(['config', '--global', '--get-all', k]).stdout.split('\n').filter((l, i, a) => i < a.length - 1);
    return { git, use, helpers, done: () => rmSync(root, { recursive: true, force: true }) };
  }

  it.runIf(posix)('keeps the token out of every other helper, is the same list when run twice, and undoes cleanly', () => {
    const g = realGit();
    try {
      setupGit(HOST, g.git);
      setupGit(HOST, g.git);
      expect(g.helpers(`${key}.helper`)).toEqual(['', '!substrat git-credential']);
      const { answered, stored } = g.use();
      expect(answered).toBe(true);
      expect(stored).not.toContain(SECRET);
      expect(undoSetupGit(g.git)).toEqual([HOST]);
      expect(g.helpers(`${key}.helper`)).toEqual([]);
      expect(g.helpers('credential.helper')).toHaveLength(1);
    } finally {
      g.done();
    }
  });

  it.runIf(posix)('would hand the token to the other helper without the empty helper', () => {
    const g = realGit((args) => args.includes('--replace-all'));
    try {
      setupGit(HOST, g.git);
      expect(g.use().stored).toContain(SECRET);
    } finally {
      g.done();
    }
  });
});
