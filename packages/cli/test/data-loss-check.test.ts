import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sourceDataLossCheck } from '@substrat-run/contracts';
import {
  checkMigrationDataLoss,
  dataLossCheckRequired,
  formatDataLossCheck,
  lostObjectWarnings,
  MIGRATION_TIMEOUT_MS,
  replayInChild,
  type ReplayInputs,
} from '../src/data-loss-check.js';

/**
 * #2321 — the data-loss check a push makes before upload, on its own: the vertical's kernel
 * reached as a value and a URL (here the workspace kernel's build, which is what a fixture
 * vertical links), the replay run in the BUILT child process, as it ships. The push-level half,
 * through the real `push()`, is in push-data-loss.test.ts.
 */
const kernelDist = join(fileURLToPath(new URL('../../kernel', import.meta.url)), 'dist', 'index.js');
const childPath = fileURLToPath(new URL('../dist/data-loss-replay-child.js', import.meta.url));
const ready = existsSync(kernelDist) && existsSync(childPath);
const kernel = ready ? ((await import(pathToFileURL(kernelDist).href)) as Record<string, unknown>) : null;
const kernelUrl = pathToFileURL(kernelDist).href;

type Migration = { version: string; sql: string; moves?: Record<string, string>; discards?: Record<string, string> };
const INIT: Migration = { version: '0001', sql: 'CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT);' };
const inputs = (migrations: Migration[], over: Partial<ReplayInputs> = {}): ReplayInputs => ({
  kernel,
  kernelUrl,
  modules: [{ manifest: { id: 'notes' }, migrations }],
  spineDdl: async () => undefined,
  ...over,
});
const run = async (i: ReplayInputs, opts: Parameters<typeof checkMigrationDataLoss>[1] = {}) => {
  const log: string[] = [];
  const warn: string[] = [];
  const result = checkMigrationDataLoss(i, { log: (m) => log.push(m), warn: (m) => warn.push(m), childPath, ...opts });
  return { result, log, warn };
};

/** A stand-in replay process that sends progress and an optional answer to the parent. */
const fakeChild = (message: unknown | unknown[], stayAlive = false): string => {
  const path = join(mkdtempSync(join(tmpdir(), 'substrat-replay-child-')), 'child.mjs');
  const messages = Array.isArray(message) ? message : [message];
  writeFileSync(
    path,
    `process.stdin.resume(); process.stdin.on('end', () => { for (const message of ${JSON.stringify(messages)}) process.stdout.write(JSON.stringify(message) + '\\n'); ${stayAlive ? 'setInterval(() => {}, 60_000);' : ''} });\n`,
  );
  return path;
};

/** Only the parent's timer moves; the replay process still sends real progress lines. */
const fakeTimer = () => {
  let now = 0;
  const delays: number[] = [];
  const pending = new Map<NodeJS.Timeout, { at: number; fire: () => void }>();
  const advance = (ms: number) => {
    now += ms;
    for (const [handle, alarm] of pending) {
      if (alarm.at <= now) {
        pending.delete(handle);
        alarm.fire();
      }
    }
  };
  const timer = {
    start(fire: () => void, ms: number): NodeJS.Timeout {
      delays.push(ms);
      const handle = {} as NodeJS.Timeout;
      pending.set(handle, { at: now + ms, fire });
      return handle;
    },
    clear(handle: NodeJS.Timeout | undefined): void {
      if (handle) pending.delete(handle);
    },
  };
  return { timer, advance, delays, elapsed: () => now };
};

/**
 * The real replay child, behind a wrapper that writes the child's pid to a file, and — by
 * listening on the child's own progress lines — each migration as it starts: the process to
 * watch, by pid, on any platform, and the moment it is really running a given migration rather
 * than still reading its request. Liveness is `process.kill(pid, 0)` — ESRCH is gone; any other
 * error is not an answer, and throws.
 */
const pidRecordingChild = (): { path: string; pid: () => number | undefined; started: () => string } => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-replay-pid-'));
  const pidFile = join(dir, 'pid');
  const startedFile = join(dir, 'started');
  const path = join(dir, 'child.mjs');
  writeFileSync(
    path,
    [
      "import fs from 'node:fs';",
      "import { syncBuiltinESMExports } from 'node:module';",
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
      'const write = fs.writeSync;',
      // The child's progress goes to fd 1 through writeSync; copy each `started` key aside.
      `fs.writeSync = (fd, data, ...rest) => { if (fd === 1) { try { const m = JSON.parse(String(data)); if (m.type === 'started') fs.appendFileSync(${JSON.stringify(startedFile)}, m.key + '\\n'); } catch {} } return write(fd, data, ...rest); };`,
      'syncBuiltinESMExports();',
      `await import(${JSON.stringify(pathToFileURL(childPath).href)});`,
    ].join('\n'),
  );
  return {
    path,
    pid: () => (existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : undefined),
    started: () => (existsSync(startedFile) ? readFileSync(startedFile, 'utf8') : ''),
  };
};
/**
 * The real clock, except the alarm the parent arms at spawn — before the replay process has read
 * its request, loaded `node:sqlite` and imported the kernel — which waits as long as the machine
 * needs to start a process. The limit under test is per migration, so it starts when the replay
 * reaches its first one; a short limit spent on a slow process start reports `the replay`
 * instead of the migration that never ends.
 */
const fromFirstMigration = (): NonNullable<NonNullable<Parameters<typeof checkMigrationDataLoss>[1]>['timer']> => {
  let armed = 0;
  return {
    start: (fire, ms) => setTimeout(fire, armed++ === 0 ? 20_000 : ms),
    clear: (handle) => clearTimeout(handle),
  };
};
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw e;
  }
};
const until = async (what: () => boolean, ms: number): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (what()) return true;
  return what();
};

describe.runIf(ready)("the push's data-loss check, through the vertical's own kernel", () => {
  it('refuses an undeclared destructive migration with the fence message and the remedy', async () => {
    const { result } = await run(inputs([INIT, { version: '0002', sql: 'DROP TABLE notes;' }]));
    await expect(result).rejects.toThrow(/data-loss check: REFUSED — migration notes@0002 would lose data/);
    await expect(result).rejects.toThrow(/discards: \{ 'notes': '<why this data may go>' \}/);
  });

  it('passes the declared version, printing each declaration with its reason', async () => {
    const { result, log, warn } = await run(inputs([INIT, { version: '0002', sql: 'DROP TABLE notes;', discards: { notes: 'retired' } }]));
    await expect(result).resolves.toEqual({ status: 'passed', authored: 2 });
    expect(log).toEqual([
      'declared  notes@0002 discards notes: retired',
      'data-loss check: PASSED (2 authored migration(s) replayed against a populated scope)',
    ]);
    expect(warn).toEqual([]);
  });

  it('passes an additive migration', async () => {
    const { result } = await run(inputs([INIT, { version: '0002', sql: 'ALTER TABLE notes ADD COLUMN title TEXT;' }]));
    await expect(result).resolves.toEqual({ status: 'passed', authored: 2 });
  });

  it('a refusal is a refusal under --require-data-loss-check too', async () => {
    const drop = inputs([INIT, { version: '0002', sql: 'DROP TABLE notes;' }]);
    await expect((await run(drop, { require: true })).result).rejects.toThrow(/REFUSED/);
  });

  it('an ATTACH is refused, and writes no file on the machine running the push', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'substrat-attach-')), 'leak.db');
    const { result } = await run(
      inputs([INIT, { version: '0002', sql: `ATTACH DATABASE '${file}' AS x; CREATE TABLE x.leak (a TEXT); INSERT INTO x.leak VALUES ('hi');` }]),
    );
    await expect(result).rejects.toThrow(/REFUSED — migration notes@0002: it attaches or detaches a database/);
    expect(existsSync(file)).toBe(false);
  });

  const EXTRACT: Migration = { version: '0002', sql: "UPDATE notes SET body = json_extract(body, '$.text');" };

  it('INCOMPLETE names the one migration that was skipped, and says the rest were replayed', async () => {
    const { result, warn } = await run(inputs([INIT, EXTRACT, { version: '0003', sql: 'ALTER TABLE notes ADD COLUMN title TEXT;' }]));
    await expect(result).resolves.toMatchObject({ status: 'incomplete', authored: 3, notReplayed: 1, key: 'notes@0002', skipped: [{ key: 'notes@0002' }] });
    expect(warn[0]).toMatch(/^⚠ notes@0002 could not be replayed on synthetic data: .*json/i);
    expect(warn.at(-1)).toBe(
      '⚠ data-loss check: INCOMPLETE (1 of 3 authored migration(s) were not replayed: notes@0002 skipped) — the fence still refuses at promote',
    );
  });

  it('a loss after a skipped migration is still a refusal', async () => {
    await expect((await run(inputs([INIT, EXTRACT, { version: '0003', sql: 'DROP TABLE notes;' }]))).result).rejects.toThrow(/REFUSED — migration notes@0003/);
  });

  it('INCOMPLETE tells a migration the replay stopped at from one it skipped', async () => {
    const { result, warn } = await run(
      inputs([INIT, EXTRACT, { version: '0003', sql: 'INSERT INTO notes (id) SELECT id FROM _substrat_things;' }, { version: '0004', sql: 'DROP TABLE notes;' }]),
    );
    await expect(result).resolves.toMatchObject({ status: 'incomplete', notReplayed: 3, key: 'notes@0003' });
    expect(warn.at(-1)).toContain('(3 of 4 authored migration(s) were not replayed after notes@0003 failed, with notes@0002 skipped)');
  });

  it("a hosted build's check reads the same after the platform's schema, and without `skipped` from an older platform", () => {
    const check = { status: 'incomplete', authored: 7, notReplayed: 1, key: 'notes@0004', message: 'malformed JSON' } as const;
    const line = (parsed: unknown) => formatDataLossCheck(sourceDataLossCheck.parse(parsed));
    expect(line({ ...check, skipped: [{ key: 'notes@0004', message: 'malformed JSON' }] })).toContain('(1 of 7 authored migration(s) were not replayed: notes@0004 skipped)');
    expect(line(check)).toContain('(1 of 7 authored migration(s) were not replayed after notes@0004 failed)');
  });

  it('warns of an index a rebuild loses, without refusing the push, and the list survives the platform schema', async () => {
    const indexed = { ...INIT, sql: `${INIT.sql} CREATE UNIQUE INDEX notes_body ON notes (body);` };
    const rebuild: Migration = {
      version: '0002',
      sql: 'CREATE TABLE n (id TEXT PRIMARY KEY, body TEXT); INSERT INTO n SELECT * FROM notes; DROP TABLE notes; ALTER TABLE n RENAME TO notes;',
    };
    const { result, warn } = await run(inputs([indexed, rebuild]), { require: true });
    const check = await result;
    expect(check).toEqual({
      status: 'passed',
      authored: 2,
      lostObjects: [{ key: 'notes@0002', type: 'index', unique: true, name: 'notes_body', table: 'notes' }],
    });
    expect(warn).toEqual([expect.stringMatching(/^⚠ notes@0002 loses the unique index notes_body on notes, .*DROP INDEX IF EXISTS notes_body.*scopes may hold duplicates/)]);
    expect(lostObjectWarnings(sourceDataLossCheck.parse(check))).toEqual(warn);
    // A list this platform cannot read costs the warning, never the release.
    expect(sourceDataLossCheck.parse({ status: 'passed', authored: 2, lostObjects: [{ type: 'view' }] })).toEqual({ status: 'passed', authored: 2 });
  });

  it("reads an older kernel's answer, which stops at the first failure and names no skipped one", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-old-kernel-'));
    const old = join(dir, 'kernel.mjs');
    writeFileSync(old, "export const replayMigrations = () => ({ authored: 3, passed: 1, failed: { key: 'notes@0002', message: 'malformed JSON' }, declared: [] });\n");
    const { result, warn } = await run({ ...inputs([INIT]), kernelUrl: pathToFileURL(old).href });
    await expect(result).resolves.toMatchObject({ status: 'incomplete', authored: 3, notReplayed: 2, skipped: [] });
    expect(warn.at(-1)).toContain('(2 of 3 authored migration(s) were not replayed after notes@0002 failed)');
  });

  it.each([
    ['holds a kind of object it does not know', "[{ key: 'notes@0002', type: 'view', unique: false, name: 'v', table: 'notes' }, LOST]", 1],
    ['is no list', "'none'", 0],
  ])("a later kernel's lost objects cost only what cannot be read, never a refusal, when the answer %s", async (_, lostObjects, kept) => {
    const lost = { key: 'notes@0002', type: 'index', unique: false, name: 'notes_body', table: 'notes' };
    const kernel = async (answer: string) => {
      const later = join(mkdtempSync(join(tmpdir(), 'substrat-later-kernel-')), 'kernel.mjs');
      writeFileSync(later, `const LOST = ${JSON.stringify(lost)};\nexport const replayMigrations = () => ({ authored: 2, declared: [], ${answer}, lostObjects: ${lostObjects} });\n`);
      return (await run({ ...inputs([INIT]), kernelUrl: pathToFileURL(later).href }, { require: true })).result;
    };
    await expect(kernel("passed: 1, refused: { key: 'notes@0002', reason: 'data_loss', message: 'it would lose notes' }")).rejects.toThrow(/it would lose notes/);
    expect(await kernel('passed: 2')).toEqual({ status: 'passed', authored: 2, ...(kept ? { lostObjects: [lost] } : {}) });
  });

  it('INCOMPLETE refuses under --require-data-loss-check', async () => {
    const i = inputs([INIT, { version: '0002', sql: "UPDATE notes SET body = json_extract(body, '$.x');" }]);
    await expect((await run(i, { require: true })).result).rejects.toThrow(/INCOMPLETE.*\n--require-data-loss-check/);
  });

  it('a migration that never ends is stopped at the time limit: INCOMPLETE, naming it, and its process is gone', async () => {
    const forever: Migration = { version: '0002', sql: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c;' };
    const child = pidRecordingChild();
    const started = Date.now();
    // One skipped before it: a skipped migration is not counted as checked when the time runs out.
    const skipped = { ...EXTRACT, version: '0001b' };
    const { result, warn } = await run(inputs([INIT, skipped, forever, { version: '0003', sql: 'DROP TABLE notes;' }]), {
      timeoutMs: 1500,
      childPath: child.path,
      timer: fromFirstMigration(),
    });
    await expect(result).resolves.toMatchObject({ status: 'incomplete', authored: 4, notReplayed: 3, key: 'notes@0002', skipped: [{ key: 'notes@0001b' }] });
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(warn[1]).toMatch(/notes@0002 could not be replayed on synthetic data: it did not finish within 1\.5 s and was stopped/);
    // Killed, not abandoned: the answer comes once the replay process is gone.
    const pid = child.pid();
    expect(pid).toBeGreaterThan(0);
    expect(alive(pid!)).toBe(false);
  }, 30_000);

  it('builds the spine it is handed first; without it a spine read is INCOMPLETE and names the remedy', async () => {
    const reads: Migration = { version: '0002', sql: 'INSERT INTO notes (id, body) SELECT id, kind FROM _substrat_things;' };
    const spine = 'CREATE TABLE _substrat_things (id TEXT, kind TEXT);';
    await expect((await run(inputs([INIT, reads], { spineDdl: async () => spine }))).result).resolves.toMatchObject({ status: 'passed' });
    const without = await run(inputs([INIT, reads]));
    await expect(without.result).resolves.toMatchObject({ status: 'incomplete' });
    expect(without.warn.join('\n')).toContain('add @substrat-run/adapter-sqlite as a devDependency');
  });

  it('the replay process sees none of the environment', async () => {
    process.env.SUBSTRAT_REPLAY_PROBE = 'visible';
    try {
      // The child is started with an empty environment; a probe child would print what it sees.
      const probe = join(mkdtempSync(join(tmpdir(), 'substrat-replay-env-')), 'probe.mjs');
      writeFileSync(
        probe,
        `process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(JSON.stringify({ type: 'done', result: { kind: 'error', message: JSON.stringify(Object.keys(process.env)) } }) + '\\n'));\n`,
      );
      const r = await replayInChild({ kernelUrl, modules: [], deadlineMs: 60_000 }, { childPath: probe });
      expect(r).toMatchObject({ kind: 'error' });
      expect(JSON.parse((r as { message: string }).message)).not.toContain('SUBSTRAT_REPLAY_PROBE');
    } finally {
      delete process.env.SUBSTRAT_REPLAY_PROBE;
    }
  });
});

describe('what the replay process answers', () => {
  it('no node:sqlite is SKIPPED — loud on stderr, never silent, and not a refusal by default', async () => {
    const childPath = fakeChild({ type: 'done', result: { kind: 'no-sqlite' } });
    const i = inputs([INIT], { kernel: { MIGRATION_REPLAY_API: 1, replayMigrations: () => ({}) } });
    const { result, warn, log } = await run(i, { childPath });
    await expect(result).resolves.toMatchObject({ status: 'skipped' });
    expect(warn).toEqual([`⚠ data-loss check: SKIPPED (node:sqlite unavailable on Node ${process.versions.node}; it needs 22.13 or later) — the fence still refuses at promote`]);
    expect(log).toEqual([]);
    await expect((await run(i, { childPath, require: true })).result).rejects.toThrow(/SKIPPED \(node:sqlite unavailable/);
  });

  it('a process that ends without an answer is SKIPPED, with what it said', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'substrat-replay-crash-')), 'child.mjs');
    writeFileSync(path, "console.error('boom'); process.exit(3);\n");
    const i = inputs([INIT], { kernel: { MIGRATION_REPLAY_API: 1, replayMigrations: () => ({}) } });
    const { result, warn } = await run(i, { childPath: path });
    await expect(result).resolves.toMatchObject({ status: 'skipped' });
    expect(warn.join('\n')).toMatch(/the replay itself failed: the replay process ended \(exit 3\) without an answer: boom/);
  });

  it('nothing authored starts no replay at all', async () => {
    const { result } = await run(inputs([]), { childPath: '/nonexistent/child.js', require: true });
    await expect(result).resolves.toEqual({ status: 'passed', authored: 0 });
  });
});

describe('a kernel this CLI cannot call is SKIPPED, by feature detection', () => {
  const skipped = async (over: Partial<ReplayInputs>) => {
    const { result, warn } = await run(inputs([INIT], over), { childPath: fakeChild({ type: 'done', result: { kind: 'outcome', outcome: { ok: true } } }) });
    await expect(result).resolves.toMatchObject({ status: 'skipped' });
    return warn.join('\n');
  };
  it('no kernel resolves', async () => {
    expect(await skipped({ kernel: null })).toContain('no @substrat-run/kernel resolves from the app');
    expect(await skipped({ kernel: { MIGRATION_REPLAY_API: 1, replayMigrations: () => ({}) }, kernelUrl: null })).toContain(
      'no @substrat-run/kernel resolves from the app',
    );
  });
  it('a kernel from before the replay', async () => {
    expect(await skipped({ kernel: { moduleMigrations: () => [] } })).toContain('has no migration replay (upgrade it)');
  });
  it('a kernel with a replay API this CLI does not know', async () => {
    expect(await skipped({ kernel: { MIGRATION_REPLAY_API: 2, replayMigrations: () => ({}) } })).toContain(
      'replay API 2, this CLI calls 1 (upgrade the CLI)',
    );
  });
  it('a kernel whose replay returns an outcome of another shape', async () => {
    expect(await skipped({ kernel: { MIGRATION_REPLAY_API: 1, replayMigrations: () => ({}) } })).toContain(
      'returned a replay outcome this CLI does not recognise',
    );
  });
});

describe('the strict switch', () => {
  it('is the flag, or SUBSTRAT_REQUIRE_DATA_LOSS_CHECK set to 1, true or yes in any case', () => {
    const warned: string[] = [];
    const required = (env: NodeJS.ProcessEnv, argv = ['push']) => dataLossCheckRequired(argv, env, (m) => warned.push(m));
    expect(required({}, ['push', '--require-data-loss-check'])).toBe(true);
    for (const yes of ['1', 'true', 'TRUE', 'Yes', ' yes ']) expect(required({ SUBSTRAT_REQUIRE_DATA_LOSS_CHECK: yes })).toBe(true);
    for (const no of ['', '0', 'false', 'No']) expect(required({ SUBSTRAT_REQUIRE_DATA_LOSS_CHECK: no })).toBe(false);
    expect(required({})).toBe(false);
    expect(warned).toEqual([]);
  });

  it('an unrecognised value is read as no, out loud', () => {
    const warned: string[] = [];
    expect(dataLossCheckRequired(['push'], { SUBSTRAT_REQUIRE_DATA_LOSS_CHECK: 'on' }, (m) => warned.push(m))).toBe(false);
    expect(warned).toEqual([
      '⚠ SUBSTRAT_REQUIRE_DATA_LOSS_CHECK=on is not one of 1/true/yes or 0/false/no — read as no, so the data-loss check stays optional',
    ]);
  });

  it('formats every outcome as one summary line', () => {
    expect(formatDataLossCheck({ status: 'passed', authored: 3 })).toBe(
      'data-loss check: PASSED (3 authored migration(s) replayed against a populated scope)',
    );
    expect(formatDataLossCheck({ status: 'skipped', why: 'x' })).toBe('data-loss check: SKIPPED (x) — the fence still refuses at promote');
  });
});

describe.runIf(ready)('the replay process does not outlive the push that started it', () => {
  const checkJs = fileURLToPath(new URL('../dist/data-loss-check.js', import.meta.url));
  const FOREVER = 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c;';

  /** A push stand-in running one endless migration in a replay child whose pid it records. */
  const parentRunningForever = () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-replay-orphan-'));
    const child = pidRecordingChild();
    const parent = join(dir, 'parent.mjs');
    writeFileSync(
      parent,
      `import { checkMigrationDataLoss } from ${JSON.stringify(pathToFileURL(checkJs).href)};
const kernel = await import(${JSON.stringify(kernelUrl)});
await checkMigrationDataLoss(
  { kernel, kernelUrl: ${JSON.stringify(kernelUrl)}, modules: [{ manifest: { id: 'notes' }, migrations: ${JSON.stringify([INIT, { version: '0002', sql: FOREVER }])} }], spineDdl: async () => undefined },
  { childPath: ${JSON.stringify(child.path)}, timeoutMs: 600000 },
);
`,
    );
    return { child, process: spawn(process.execPath, [parent], { stdio: 'ignore' }) };
  };

  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    it(`a push killed with ${signal}, the replay's pid alone, takes the replay with it`, async () => {
      const { child, process: parent } = parentRunningForever();
      try {
        // The replay is running the endless migration — not still reading its request, which a
        // dead parent would end by itself — before the push is killed.
        expect(await until(() => child.started().includes('notes@0002'), 15_000)).toBe(true);
        const pid = child.pid()!;
        expect(alive(pid)).toBe(true);
        parent.kill(signal);
        // The watchdog polls every 200 ms; a few seconds is generous under load.
        expect(await until(() => !alive(pid), 10_000)).toBe(true);
      } finally {
        parent.kill('SIGKILL');
        const pid = child.pid();
        if (pid !== undefined && alive(pid)) process.kill(pid, 'SIGKILL');
      }
    }, 40_000);
  }
});

describe.runIf(ready)('the replay process kills itself at its hard deadline', () => {
  it('whatever the parent is waiting for: the backstop behind the per-migration limit', async () => {
    const forever = { version: '0002', sql: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c;' };
    const r = await replayInChild(
      { kernelUrl, modules: [{ manifest: { id: 'notes' }, migrations: [INIT, forever] }], deadlineMs: 1500 },
      { childPath, timeoutMs: 600_000 },
    );
    expect(r).toMatchObject({ kind: 'error' });
    // The watchdog's SIGKILL; Windows has no signals, and a process killed there just exits 1.
    const how = process.platform === 'win32' ? 'exit 1' : 'SIGKILL';
    expect((r as { message: string }).message).toMatch(new RegExp(`^the replay process ended \\(${how}\\) without an answer, past its hard deadline of 1\\.5 s`));
  }, 30_000);
});

describe.runIf(ready)('the time limit is per migration', () => {
  it('four migrations at half the limit each pass although their combined time exceeds it', async () => {
    const limit = MIGRATION_TIMEOUT_MS;
    const clock = fakeTimer();
    const progress = ['0001', '0002', '0003', '0004'].map((version) => ({ type: 'started', key: `notes@${version}`, authored: true }));
    const child = fakeChild([...progress, { type: 'done', result: { kind: 'outcome', outcome: { authored: 4, passed: 4, declared: [] } } }]);
    // Time advances just before each migration ends, including the last one's done line.
    const timer = {
      ...clock.timer,
      clear(handle: NodeJS.Timeout | undefined): void {
        if (handle) clock.advance(limit / 2);
        clock.timer.clear(handle);
      },
    };
    const migrations = [INIT, ...['0002', '0003', '0004'].map((version) => ({ version, sql: 'SELECT 1;' }))];
    const { result } = await run(inputs(migrations), { childPath: child, timer });
    await expect(result).resolves.toEqual({ status: 'passed', authored: 4 });
    expect(clock.elapsed()).toBeGreaterThan(limit);
    // With no timeoutMs override, every arm uses the shipped per-migration default.
    expect(clock.delays).toEqual(Array(5).fill(MIGRATION_TIMEOUT_MS));
  });

  it('a migration that exceeds its own limit is INCOMPLETE', async () => {
    const limit = 100;
    const clock = fakeTimer();
    const child = fakeChild([
      { type: 'started', key: 'notes@0001', authored: true },
      { type: 'started', key: 'notes@0002', authored: true },
    ], true);
    const timer = {
      ...clock.timer,
      start(fire: () => void, ms: number): NodeJS.Timeout {
        const handle = clock.timer.start(fire, ms);
        if (clock.delays.length === 3) queueMicrotask(() => clock.advance(limit + 1));
        return handle;
      },
    };
    const { result } = await run(inputs([INIT, { version: '0002', sql: 'SELECT 1;' }]), { childPath: child, timeoutMs: limit, timer });
    await expect(result).resolves.toMatchObject({ status: 'incomplete', key: 'notes@0002', notReplayed: 1 });
  });
});
