/**
 * An app outside this repository emits, checks and serves its generated entry with the tooling it
 * pins (#3525).
 *
 * Everything else that runs a generated entry in CI is inside the workspace: `lint:entry` renders
 * each opted-in vertical with the repo's own tool, and the demos' `substrat serve` resolves the
 * CLI, model-emit and wrangler through workspace links. An app built anywhere else has only what
 * its own package.json pins, found from its own directory, and that is the path this suite runs.
 *
 * The app is a real scaffold: `create-substrat`'s `index.js` writes it into a temporary directory
 * outside the workspace, so nothing above it resolves `@substrat-run/*`. Its `node_modules` holds a
 * link for each package its package.json names, and nothing else: one copy each of the CLI, the
 * model-emit that renders its entry, the wrangler that serves it and the packages its worker
 * imports. The CLI runs as its own process from inside the project, as `npx substrat` would.
 *
 * What this does not prove, and where that is held: that those versions install from npm and
 * compile there is `scaffold.yml`'s question, asked after a release (the copies linked here are
 * this checkout's, so a template running ahead of npm is a pass here and a red there).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CHECK = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(CHECK, '../..');
const ENTRY = 'src/worker.generated.ts';

/** The packages the entry is rendered, checked and served with: a scaffold that pins none of them is broken. */
const REQUIRED = [
  '@substrat-run/cli',
  '@substrat-run/model-emit',
  'wrangler',
  '@substrat-run/kernel',
  '@substrat-run/contracts',
  '@substrat-run/adapter-cloudflare',
  '@substrat-run/vertical-host',
  '@substrat-run/attachment-extractors',
  '@substrat-run/engine-workorder',
  '@substrat-run/engine-invoicing',
  'hono',
];

let parent: string;
let app: string;
let cli: string;
let pinnedModelEmit: string;
const children: ChildProcess[] = [];

/** `substrat <args>` from inside the app, as its own process. */
const substrat = (...args: string[]) => {
  const r = spawnSync(process.execPath, [cli, ...args], { cwd: app, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};

const freePort = () =>
  new Promise<number>((done, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => done(port));
    });
  });

beforeAll(() => {
  parent = realpathSync(mkdtempSync(join(tmpdir(), 'substrat-outside-')));
  app = join(parent, 'outside-desk');
  const scaffold = spawnSync(process.execPath, [join(REPO, 'packages/create-substrat/index.js'), app], { encoding: 'utf8' });
  expect(scaffold.status, scaffold.stderr).toBe(0);
  // Nothing above the app may resolve a package: the scaffold must be found from its own directory.
  for (let dir = parent; dirname(dir) !== dir; dir = dirname(dir)) {
    expect(existsSync(join(dir, 'node_modules', '@substrat-run')), `${dir} would resolve @substrat-run/*`).toBe(false);
  }

  const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
  const names = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
  for (const name of REQUIRED) expect(names, `the scaffold pins ${name}`).toContain(name);
  for (const name of names) {
    const from = join(CHECK, 'node_modules', name);
    // Type packages, the test runner and the issuer play no part in rendering or serving the entry.
    if (!existsSync(from)) continue;
    const to = join(app, 'node_modules', name);
    mkdirSync(dirname(to), { recursive: true });
    symlinkSync(realpathSync(from), to, 'dir');
  }
  for (const name of REQUIRED) expect(existsSync(join(app, 'node_modules', name)), `${name} is linked`).toBe(true);

  const cliPkg = join(app, 'node_modules/@substrat-run/cli');
  cli = join(cliPkg, (JSON.parse(readFileSync(join(cliPkg, 'package.json'), 'utf8')) as { bin: { substrat: string } }).bin.substrat);
  expect(existsSync(cli), `${cli} is built`).toBe(true);
  pinnedModelEmit = (JSON.parse(readFileSync(join(app, 'node_modules/@substrat-run/model-emit/package.json'), 'utf8')) as { version: string }).version;
});

afterAll(() => {
  for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
  if (parent) rmSync(parent, { recursive: true, force: true });
});

/**
 * `substrat serve --port <port>` from inside the app, as its own process, resolved once it says it
 * serves; throws with its output when it exits first. `stop()` signals it and waits for it to go.
 */
async function served(port: number): Promise<{ out: () => string; stop: () => Promise<void> }> {
  const child = spawn(process.execPath, [cli, 'serve', '--port', String(port), '--no-models'], {
    cwd: app,
    env: { ...process.env, NO_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let out = '';
  child.stdout!.on('data', (d: Buffer) => (out += d.toString()));
  child.stderr!.on('data', (d: Buffer) => (out += d.toString()));
  const exited = new Promise<number | null>((done) => child.once('exit', (code) => done(code)));
  const ready = await Promise.race([
    new Promise<true>((done) => {
      const poll = setInterval(() => {
        if (/entry on :\d+, in workerd/.test(out)) {
          clearInterval(poll);
          done(true);
        }
      }, 100);
      void exited.then(() => clearInterval(poll));
    }),
    exited.then((code) => new Error(`substrat serve exited (${code}) before serving:\n${out}`)),
  ]);
  if (ready !== true) throw ready;
  // It stops on a signal, workerd with it. The code is not asserted: the wrangler loaded into the
  // process handles SIGTERM too, and may exit 143 before `substrat serve`'s own handler returns 0.
  return {
    out: () => out,
    stop: async () => {
      child.kill('SIGTERM');
      await exited;
    },
  };
}

/**
 * Each CLI run is a process of its own that bundles the app's modules with esbuild to read them,
 * about 2 s, and a test makes three: 7 to 10 s on a laptop, over the 1 s a node test is budgeted.
 * That is the cost of running the CLI as the app runs it rather than importing it.
 */
const CLI_RUNS_MS = 60_000;

describe('an app outside the repository, on the tooling it pins (#3525)', () => {
  it('finds a fresh scaffold\'s entry current, rendered by its own model-emit, and re-emits it byte for byte', () => {
    const scaffolded = readFileSync(join(app, ENTRY), 'utf8');
    const check = substrat('entry', '--check');
    expect(check.out).toContain(`${ENTRY} matches its declarations (rendered by @substrat-run/model-emit ${pinnedModelEmit})`);
    expect(check.code).toBe(0);

    unlinkSync(join(app, ENTRY));
    const missing = substrat('entry', '--check');
    expect(missing.code).toBe(2);
    expect(missing.out).toMatch(/does not exist[^]*run `substrat entry`/);

    const emit = substrat('entry');
    expect(emit.code).toBe(0);
    expect(emit.out).toContain(`wrote ${ENTRY} (rendered by @substrat-run/model-emit ${pinnedModelEmit})`);
    expect(readFileSync(join(app, ENTRY), 'utf8')).toBe(scaffolded);
  }, CLI_RUNS_MS);

  it('refuses to push or serve an entry its declarations no longer render, before building anything', () => {
    const file = join(app, ENTRY);
    const current = readFileSync(file, 'utf8');
    writeFileSync(file, `${current}// a hand edit\n`);
    try {
      const push = substrat('push', '--check');
      expect(push.code).not.toBe(0);
      expect(push.out).toMatch(/substrat push refused[^]*run `substrat entry`, commit the diff, then `substrat push` again/);
      const serve = substrat('serve', '--port', '1', '--no-models');
      expect(serve.code).toBe(1);
      expect(serve.out).toMatch(/substrat serve refused[^]*run `substrat entry`/);
      // Refused before wrangler was asked for anything: no local state was laid down.
      expect(existsSync(join(app, '.data', 'serve'))).toBe(false);
    } finally {
      writeFileSync(file, current);
    }
  }, CLI_RUNS_MS);

  // The platform build's half (D-76): the build runner imports the CLI it carries and judges the
  // committed revision. Here it is the CLI the app links, called in this process as the runner calls
  // it, the entry rendered by the model-emit the app pins. Each judgement bundles the app's modules.
  it("is judged by the platform build's check: the committed entry, by the app's own model-emit", async () => {
    const cliDist = (f: string) => pathToFileURL(join(app, 'node_modules/@substrat-run/cli/dist', f)).href;
    const { entryVerdict } = (await import(cliDist('entry.js'))) as typeof import('@substrat-run/cli/dist/entry.js');
    const { committedRevision } = (await import(cliDist('surface.js'))) as typeof import('@substrat-run/cli/dist/surface.js');
    const git = (...args: string[]) => {
      const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: app, encoding: 'utf8' });
      expect(r.status, r.stderr).toBe(0);
    };
    const file = join(app, ENTRY);
    const current = readFileSync(file, 'utf8');
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'scaffold');
    try {
      expect(await entryVerdict(app, committedRevision(app))).toEqual({
        line: `entry (D-76): held\n  ✓ ${ENTRY} matches its declarations (rendered by @substrat-run/model-emit ${pinnedModelEmit})`,
        refusal: null,
      });
      writeFileSync(file, `${current}// a hand edit\n`);
      git('commit', '-qam', 'a hand edit');
      // The current file written back after the revision, as a build step might: the revision is what ships.
      writeFileSync(file, current);
      const refusal = (await entryVerdict(app, committedRevision(app)))?.refusal;
      expect(refusal).toContain(`${ENTRY} is not what @substrat-run/model-emit ${pinnedModelEmit} renders from substrat.entry, first at line `);
      expect(refusal).toContain('the revision has "// a hand edit"');
    } finally {
      writeFileSync(file, current);
      rmSync(join(app, '.git'), { recursive: true, force: true });
    }
  }, CLI_RUNS_MS);

  // One workerd start of the whole scaffold (its engines and the door) plus the build wrangler runs
  // first: seconds, not the 2 s a workerd test is budgeted. It is the one test here that serves, and
  // the timeout is the ready timeout `substrat serve` itself allows an entry, with room to stop.
  it('serves the generated entry in workerd: scope provisioned, world seated, the door answering', async () => {
    const port = await freePort();
    const run = await served(port);
    const out = run.out();
    expect(out).toContain(`${ENTRY} matches its declarations (rendered by @substrat-run/model-emit ${pinnedModelEmit})`);
    // Seated by the entry's own /internal/seed-world, after /internal/provision answered.
    expect(out).toMatch(new RegExp(`entry on :${port}, in workerd — seated [1-9]\\d* persona\\(s\\)`));

    const me = await fetch(`http://127.0.0.1:${port}/api/me`);
    // Nobody signed in: the door's session read, 200 when the owner seat is still open, 401 when not.
    expect([200, 401]).toContain(me.status);
    const unknown = await fetch(`http://127.0.0.1:${port}/api/no-such-route`);
    expect(unknown.status).toBe(404);
    expect(await unknown.text()).toContain('unknown route: /api/no-such-route');
    // The platform's verbs are the serving process's alone, as the router keeps them.
    expect((await fetch(`http://127.0.0.1:${port}/internal/provision`, { method: 'POST' })).status).not.toBe(200);

    await run.stop();
  }, 150_000);

  // Track B (#3466): the same scaffold opted in to supervised scopes. Its entry exports the platform's
  // supervisor, and `substrat serve` binds what a push cannot carry yet: the facet, packaged from the
  // app's own pins, and the Worker Loader it is loaded through. The scope is then provisioned and the
  // world seated through the supervisor, in the facet, which is the only scope class the entry has.
  // Same budget as the serve above, plus one CLI run to re-emit and one to check a push.
  it('serves a supervised entry in workerd, its scope a facet packaged from the app\'s own pins, and a push check of it passes with a note', async () => {
    const pkgFile = join(app, 'package.json');
    const entryFile = join(app, ENTRY);
    const pkg = readFileSync(pkgFile, 'utf8');
    const entry = readFileSync(entryFile, 'utf8');
    const lockfile = join(app, 'pnpm-lock.yaml');
    const decl = JSON.parse(pkg) as { substrat: { slug?: string; entry: Record<string, unknown> } };
    decl.substrat.slug = 'outside-desk';
    decl.substrat.entry.scopes = 'supervised';
    writeFileSync(pkgFile, `${JSON.stringify(decl, null, 2)}\n`);
    // The object-form run above left a scope in this storage, which the forward fence would refuse.
    rmSync(join(app, '.data'), { recursive: true, force: true });
    try {
      expect(substrat('entry').code).toBe(0);
      expect(readFileSync(entryFile, 'utf8')).toContain('export const ScopeDO = defineScopeSupervisorDO({ code: scopeFacetCodeFrom');
      // `--check` asks no control plane, so it says the push will ask whether the platform ships the facet.
      // Its other checks run too: the source has to hold a pnpm lockfile, which this app, installed by npm, has not.
      writeFileSync(lockfile, '');
      const push = substrat('push', '--check');
      expect(push.code, push.out).toBe(0);
      expect(push.out).toMatch(/note: substrat\.entry\.scopes is "supervised"[^\n]*asked at the push/);

      const port = await freePort();
      const run = await served(port);
      expect(run.out()).toContain('outside-desk: scopes served through the supervisor, the facet packaged once');
      expect(run.out()).toMatch(new RegExp(`entry on :${port}, in workerd — seated [1-9]\\d* persona\\(s\\)`));
      const me = await fetch(`http://127.0.0.1:${port}/api/me`);
      expect([200, 401]).toContain(me.status);
      await run.stop();
    } finally {
      writeFileSync(pkgFile, pkg);
      writeFileSync(entryFile, entry);
      rmSync(lockfile, { force: true });
    }
  }, 180_000);
});
