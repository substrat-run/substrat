import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COMMANDS, normalizeArgv, unknownFlag } from '../src/args.js';

const cli = new URL('../dist/cli.js', import.meta.url).href;
const src = (file: string): string => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');

// Two stored environments; A is the saved current one. A command that names B must never touch A.
const A = 'https://a.example.test';
const B = 'https://b.example.test';
const TENANT_ID = '01HZZZZZZZZZZZZZZZZZZZZZZZ';

let home: string;
let project: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'args-home-'));
  project = mkdtempSync(join(tmpdir(), 'args-project-'));
  mkdirSync(join(home, '.substrat'));
  writeFileSync(join(home, '.substrat/config.json'), JSON.stringify({
    current: A,
    environments: {
      [A]: { controlPlaneUrl: `${A}/api`, bearerToken: 'session-a', defaultTenant: 'tenant-a' },
      [B]: { controlPlaneUrl: `${B}/api`, bearerToken: 'session-b', defaultTenant: 'tenant-b' },
    },
  }));
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'todo', version: '1.0.0', substrat: { slug: 'todo' } }));
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

interface Seen { method: string; origin: string; path: string; tenant: string | null }

/** Run the built CLI against a recording fake `fetch`, in a temporary HOME — never the real config. */
function run(args: string[]): { status: number | null; stdout: string; stderr: string; seen: Seen[] } {
  const env = { ...process.env };
  delete env.SUBSTRAT_TENANT;
  const r = spawnSync(process.execPath, ['--input-type=module'], {
    encoding: 'utf8',
    cwd: project,
    timeout: 20_000,
    env: { ...env, HOME: home, USERPROFILE: home, SUBSTRAT_CP_URL: '', SUBSTRAT_SERVICE_TOKEN: '', SUBSTRAT_DASHBOARD_URL: '' },
    input: `
      process.argv = [process.execPath, 'cli', ...${JSON.stringify(args)}];
      globalThis.fetch = async (input, init) => {
        const u = new URL(input instanceof Request ? input.url : String(input));
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        console.error('SEEN ' + JSON.stringify({ method: init?.method ?? 'GET', origin: u.origin, path: u.pathname, tenant: headers.get('x-substrat-tenant') }));
        if (u.pathname.endsWith('/whoami')) return Response.json({ user: { id: 'u' }, tenants: [{ id: '${TENANT_ID}', slug: 'tenx', name: 'X' }] });
        return Response.json({ entries: [], nextCursor: null });
      };
      await import(${JSON.stringify(cli)});
    `,
  });
  const seen = r.stderr.split('\n').filter((l) => l.startsWith('SEEN ')).map((l) => JSON.parse(l.slice(5)) as Seen);
  return { status: r.status, stdout: r.stdout, stderr: r.stderr.split('\n').filter((l) => !l.startsWith('SEEN ')).join('\n'), seen };
}

describe('--cp and --tenant, in either spelling, name where a command acts', () => {
  // Every command that talks to a control plane, with the smallest line that makes it ask. A command
  // here must send EVERY request to B with the workspace named; `reaches` is what it is known to ask.
  // `exempt` is a command whose target is not a request a fake fetch can observe, and says why.
  const CASES: Record<string, { args: string[]; reaches: boolean }> = {
    whoami: { args: [], reaches: true },
    workspaces: { args: [], reaches: true },
    versions: { args: ['todo'], reaches: true },
    review: { args: ['list'], reaches: true },
    installs: { args: ['todo'], reaches: true },
    install: { args: ['todo', '--name', 'n'], reaches: true },
    update: { args: ['todo'], reaches: true },
    push: { args: [], reaches: false },
    promote: { args: ['todo', '--version', 'v1'], reaches: true },
    status: { args: [], reaches: true },
    changes: { args: [], reaches: true },
    clone: { args: ['todo'], reaches: false },
    repo: { args: ['access', 'todo'], reaches: false },
    'git-credential': { args: ['get'], reaches: false },
    dashboard: { args: ['apps'], reaches: false },
    publish: { args: ['todo'], reaches: true },
    unpublish: { args: ['todo'], reaches: true },
    'store-driver': { args: ['status', '--driver', 'd'], reaches: true },
    connection: { args: ['bindings', 'c1'], reaches: true },
    scope: { args: ['status', 'S1'], reaches: true },
    hostnames: { args: ['todo'], reaches: true },
    entitlements: { args: ['list'], reaches: true },
    billing: { args: ['not-billable', 'show'], reaches: true },
    preview: { args: ['ls', '--slug', 'todo'], reaches: true },
    environment: { args: ['ls', '--slug', 'todo'], reaches: true },
    env: { args: ['ls', '--slug', 'todo'], reaches: true },
  };
  // login picks and stores an environment (logout, which only forgets one, takes --cp and is not here); dev and serve run a server and reach the
  // control plane only for the model relay, which `dev-models.test.ts`-style runs cannot drive here.
  const EXEMPT = ['login', 'dev', 'serve'];

  it('lists every command that talks to a control plane, so a new one cannot be added unchecked', () => {
    const talking = Object.entries(COMMANDS).filter(([, c]) => c.environment).map(([name]) => name).sort();
    expect(talking).toEqual([...Object.keys(CASES), ...EXEMPT].sort());
  });

  it('refuses nothing else: no command that takes no --cp is in the table with one', () => {
    for (const [name, c] of Object.entries(COMMANDS)) {
      const takes = ['cp', 'tenant', 'token'].filter((f) => c.flags.includes(f));
      if (!c.environment) expect(takes.filter((f) => f !== 'cp' && f !== 'tenant'), name).toEqual([]);
      if (!c.environment && name !== 'logout' && name !== 'init') expect(takes, name).toEqual([]);
    }
  });

  it.each(Object.entries(CASES))('%s sends every request to the named environment and workspace', (name, c) => {
    const eq = run([name, ...c.args, `--cp=${B}/api`, '--tenant=tenx']);
    for (const s of eq.seen) {
      expect(s.origin, `${name}: ${s.method} ${s.path}`).toBe(B);
      expect(s.tenant, `${name}: ${s.method} ${s.path}`).toBe('tenx');
    }
    expect(eq.stderr).not.toContain('unknown option');
    if (c.reaches) expect(eq.seen.length, `${name}: ${eq.stderr}`).toBeGreaterThan(0);
    // The separated spelling is the same line.
    const sep = run([name, ...c.args, '--cp', `${B}/api`, '--tenant', 'tenx']);
    expect(sep.seen.map((s) => `${s.origin}${s.path}`)).toEqual(eq.seen.map((s) => `${s.origin}${s.path}`));
  });

  it('a command that changes something says which control plane it acts on, before it acts', () => {
    for (const args of [
      ['install', 'todo', '--name', 'n'], ['update', 'todo'], ['hostnames', 'bind', 'todo', '--surface', 's'],
      ['connection', 'unbind', 'c1', '--scope', 'S1'], ['publish', 'todo'], ['unpublish', 'todo'],
    ]) {
      const r = run([...args, `--cp=${B}/api`, '--tenant=tenx']);
      expect(r.stdout + r.stderr, args.join(' ')).toContain(`at ${B}/api`);
    }
  });
});

describe('a flag that names no value is refused, never read as absent', () => {
  it.each([['--cp'], ['--tenant'], ['--tenant', '--json']])('hostnames todo %s', (...flags) => {
    const r = run(['hostnames', 'todo', ...flags]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('needs a value');
    expect(r.seen).toEqual([]);
  });
});

describe('a flag a command does not take is refused', () => {
  it('names the flag and what the command takes', () => {
    const r = run(['model', 'view', '--cp', `${B}/api`]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("unknown option --cp for 'substrat model'");
    expect(r.seen).toEqual([]);
  });

  it('refuses a misspelt option on a command that changes things, before any request', () => {
    const r = run(['hostnames', 'todo', '--tennant', 'tenx']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('unknown option --tennant');
    expect(r.seen).toEqual([]);
  });

  it('every command the dispatch names has a row, and every flag USAGE documents is taken', () => {
    const cli = src('cli.ts');
    const dispatch = cli.slice(cli.indexOf('async function main()'));
    const cases = [...dispatch.matchAll(/^ {4}case '([a-z-]+)':/gm)].map((m) => m[1]!);
    // store-kind is a retired spelling whose own refusal names the rename; version has no options.
    const free = new Set(['--version', '-v', 'store-kind']);
    for (const name of cases) if (!free.has(name)) expect(COMMANDS, name).toHaveProperty(name);

    const usage = cli.slice(cli.indexOf('const USAGE = `'), cli.indexOf('`;', cli.indexOf('const USAGE = `')));
    let current: string | undefined;
    for (const line of usage.split('\n')) {
      const entry = /^ {2}substrat ([a-z-]+)/.exec(line);
      if (entry) current = entry[1];
      else if (line.trim() === '' || !line.startsWith(' ')) current = undefined;
      if (!current || current === 'version') continue;
      const spec = COMMANDS[current];
      expect(spec, current).toBeDefined();
      for (const f of line.matchAll(/--([a-z][a-z0-9-]*)/g)) {
        // preview's text points at `environment rm --delete-data`; the flag is not one preview reads.
        if (current === 'preview' && f[1] === 'delete-data') continue;
        expect(spec!.flags, `substrat ${current} documents --${f[1]}`).toContain(f[1]);
      }
    }
  });
});

describe('no option the code reads is missing from the table', () => {
  it('every option read anywhere in src is taken by some command', async () => {
    const { readdirSync } = await import('node:fs');
    const taken = new Set(Object.values(COMMANDS).flatMap((c) => c.flags));
    const read = new Map<string, string>();
    for (const file of readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.ts') && f !== 'args.ts')) {
      const text = src(file);
      const patterns = [
        /(?:flag|rawFlag|optionValue|requiredOptionValue|repeatedFlag)\('([a-z][a-z0-9-]*)'\)/g,
        /argv\.includes\('--([a-z][a-z0-9-]*)'\)/g,
        /(?:_FLAG|Flag|FLAG) = '--([a-z][a-z0-9-]*)'/g,
        /tok === '--([a-z][a-z0-9-]*)'/g,
      ];
      for (const re of patterns) for (const m of text.matchAll(re)) read.set(m[1]!, file);
    }
    for (const [name, file] of read) {
      if (name === 'help') continue;
      expect(taken.has(name), `--${name} is read in ${file} but no command in COMMANDS takes it`).toBe(true);
    }
    expect(read.has('async-build')).toBe(true); // the scan reads push.ts, where the miss was
  });
});

describe('normalizeArgv and unknownFlag', () => {
  it('splits --name=value, keeps a value that holds "=", and stops at a bare --', () => {
    expect(normalizeArgv(['hostnames', 'a', '--cp=https://x/api', '--config', 'k=v', '--', '--tenant=t']))
      .toEqual(['hostnames', 'a', '--cp', 'https://x/api', '--config', 'k=v', '--', '--tenant=t']);
    expect(normalizeArgv(['push', '--name=a=b'])).toEqual(['push', '--name', 'a=b']);
  });

  it('leaves an unknown command to the dispatch and accepts what a command documents', () => {
    expect(unknownFlag(['nonsense', '--x'])).toBeUndefined();
    expect(unknownFlag(['hostnames', 'bind', 'todo', '--surface', 's', '--canonical', '--tenant', 't'])).toBeUndefined();
    expect(unknownFlag(['doctor', '--cp', 'x'])).toContain('unknown option --cp');
  });
});
