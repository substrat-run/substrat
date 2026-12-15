import { afterEach, beforeEach, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, realpathSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = new URL('../dist/cli.js', import.meta.url).href;
const remote = 'https://test.artifacts.cloudflare.net/project';
const token = 'fixture-source-access';
const teamId = '01JZ00000000000000000000SV';
let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'clone-')));
  mkdirSync(join(root, '.substrat'));
  writeFileSync(join(root, '.substrat/config.json'), JSON.stringify({
    controlPlaneUrl: 'https://console.substrat.net', bearerToken: 'login', defaultTenant: teamId,
  }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// Interpose only to redirect the provider URL to a local fixture. Git still writes the entire clone.
function run(status: object, fail: boolean | 'checkout' = false, extra: string[] = []) {
  const result = spawnSync(process.execPath, ['--input-type=module'], {
    cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root, USERPROFILE: root },
    input: `
      import child from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      import { appendFileSync } from 'node:fs';
      process.argv = ['node', 'substrat', 'clone', 'todo', '--json', ...${JSON.stringify(extra)}];
      const original = child.execFileSync;
      child.execFileSync = (file, args, options) => {
        if (file !== 'git') return original(file, args, options);
        const env = options.env;
        appendFileSync('calls', JSON.stringify({ args, header: env.GIT_CONFIG_VALUE_3 === 'Authorization: Bearer ${token}',
          prompt: env.GIT_TERMINAL_PROMPT, helper: env.GIT_CONFIG_VALUE_0 }) + '\\n');
        const out = original(file, args.map(a => a === '${remote}' ? './source' : a), options);
        if (${fail === 'checkout'} && args.includes('reset')) throw new Error('checkout failed');
        if (${fail === true} && args[0] === 'clone') throw new Error(env.GIT_CONFIG_VALUE_3);
        return out;
      };
      syncBuiltinESMExports();
      globalThis.fetch = async (url, init) => {
        appendFileSync('network', url + '\\n');
        const status = ${JSON.stringify(status)};
        return Response.json({ slug: 'acme/todo', status, access: { remote: '${remote}', authorization: 'Bearer ${token}' } });
      };
      await import(${JSON.stringify(cli)});
    `,
  });
  expect(result.stdout + result.stderr).not.toContain(token);
  const json = JSON.parse(result.stdout);
  expect(JSON.stringify(json)).not.toContain(token);
  return { code: result.status, json };
}

it.each([false, true, 'checkout'] as const)('keeps credentials out of Git metadata and output (failure=%s)', (fail) => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main', 'source');
  git('-C', 'source', 'checkout', '-qb', 'published');
  for (const text of ['first', 'tip']) {
    writeFileSync(join(root, 'source/file'), text);
    git('-C', 'source', 'add', 'file');
    git('-C', 'source', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.test', 'commit', '-qm', text);
  }
  const revision = git('-C', 'source', 'rev-parse', 'HEAD');
  git('-C', 'source', 'checkout', '-qb', 'other', 'HEAD~1');
  const { code, json } = run({ state: 'artifacts', branch: 'published', projectId: 'one' }, fail);
  const dir = join(root, 'todo');
  expect(code).toBe(fail ? 1 : 0);
  if (fail === 'checkout') {
    expect(json.error).toContain(dir);
    expect(json.error).toContain('partial clone');
  } else if (fail) expect(json.error).toContain('Could not clone');
  else {
    expect(json).toEqual({ slug: 'acme/todo', dir, repository: { kind: 'artifacts', branch: 'published' }, revision });
    expect(readFileSync(join(dir, 'file'), 'utf8')).toBe('tip');
  }
  const calls = readFileSync(join(root, 'calls'), 'utf8');
  expect(calls).not.toContain(token);
  const invocations = calls.trim().split('\n').map((line) => JSON.parse(line));
  expect(invocations[0]).toMatchObject({ header: true, prompt: '0', helper: '' });
  expect(invocations.filter((c) => c.header)).toHaveLength(1);
  const metadata = join(dir, '.git');
  expect(readFileSync(join(metadata, 'config'), 'utf8')).not.toContain(token);
  for (const entry of readdirSync(metadata, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) expect(readFileSync(join(entry.parentPath, entry.name)).includes(token)).toBe(false);
  }
}, 30000);

it('never defaults to a different workspace when --tenant is incomplete', () => {
  expect(run({}, false, ['--tenant']).json.error).toContain('Usage');
  expect(existsSync(join(root, 'network'))).toBe(false);
});

it('checks the destination before resolving a workspace', () => {
  mkdirSync(join(root, 'todo'));
  writeFileSync(join(root, 'todo/.hidden'), '');
  expect(run({}, false, ['--tenant', 'acme']).json.error).toContain('not empty');
  expect(existsSync(join(root, 'network'))).toBe(false);
});

it.each([
  { state: 'github', projectId: 'one', owner: 'acme', repo: 'todo', branch: 'release', directory: 'app' },
  { state: 'none' },
])('reports $state without running Git', (status) => {
  const { code, json } = run(status);
  expect(code).toBe(1);
  expect(json.repository.kind).toBe(status.state);
  expect(json.error).toContain(status.state === 'github' ? 'github.com/acme/todo, branch release, directory app' : 'no source');
  expect(existsSync(join(root, 'calls'))).toBe(false);
});
