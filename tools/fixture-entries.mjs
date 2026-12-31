#!/usr/bin/env node
/**
 * The committed worker entry of each fixture under `examples/`, held to its declarations.
 *
 *   pnpm lint:fixture-entries [<fixture directory> …]
 *
 * A fixture that declares `substrat.entry` commits the `src/worker.generated.ts` that the
 * `@substrat-run/model-emit` in its lockfile renders. It is no workspace member and installs from npm,
 * so `lint:entry` does not judge it, and must not: this checkout's emitter runs ahead of the release a
 * fixture pins and would render another file. So each is held by its own pinned CLI and emitter: its
 * tracked files are copied outside the workspace, installed there as its lockfile says, and
 * `substrat entry --check` is run in the copy. The fixture itself is never written.
 *
 * CI's `fixture-entries` job runs it on a PR that changed a file under `examples/`, this tool or the
 * workflow, and in the nightly run. Not on a push to main: it needs npm, and main does not wait for that.
 *
 * Exit codes are `substrat entry`'s: 0 clean, 1 an entry drifted, 2 cannot run. An npm that does not
 * answer is a 2 said in its own words, so nobody reads it as a drifted entry.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const only = process.argv.slice(2).map((d) => d.replace(/\/+$/, ''));
const tracked = (path) =>
  execFileSync('git', ['ls-files', '-z', '--', path], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((f) => f && existsSync(join(ROOT, f)));

const fixtures = tracked('examples')
  .filter((f) => f.endsWith('/package.json'))
  .filter((f) => JSON.parse(readFileSync(join(ROOT, f), 'utf8')).substrat?.entry !== undefined)
  .map((f) => dirname(f))
  .filter((dir) => only.length === 0 || only.includes(dir));
if (fixtures.length === 0) {
  console.error(`fixture-entries: no fixture ${only.length ? `at ${only.join(', ')}` : 'under examples/'} declares \`substrat.entry\`; a check of nothing is not a pass`);
  process.exit(2);
}

// What pnpm and node print when the registry was not reached or answered 429 or 5xx, never for a lockfile it refuses.
const NPM_UNREACHABLE =
  /\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|ERR_SOCKET_TIMEOUT|UND_ERR_\w+|ERR_PNPM_META_FETCH_FAIL|ERR_PNPM_FETCH_(429|5\d\d))\b/;

let worst = 0;
let drifted = false;
for (const [at, dir] of fixtures.entries()) {
  const copy = mkdtempSync(join(tmpdir(), 'substrat-fixture-'));
  try {
    for (const file of tracked(dir)) {
      const to = join(copy, file.slice(dir.length + 1));
      mkdirSync(dirname(to), { recursive: true });
      cpSync(join(ROOT, file), to);
    }
    const install = spawnSync('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts', '--reporter=append-only'], { cwd: copy, encoding: 'utf8' });
    if (install.status !== 0) {
      const output = `${install.stdout ?? ''}${install.stderr ?? ''}${install.error?.message ?? ''}`;
      worst = 2;
      if (NPM_UNREACHABLE.test(output)) {
        // The next fixture would wait out the same retries, so the run ends here.
        console.error(`${output}\nfixture-entries: npm did not answer, so these were NOT checked: ${fixtures.slice(at).join(', ')}. This says nothing about their entries; run it again.`);
        break;
      }
      console.error(`fixture-entries: ${dir}: its lockfile does not install\n${output}`);
      continue;
    }
    const check = spawnSync(join(copy, 'node_modules', '.bin', 'substrat'), ['entry', '--check'], { cwd: copy, encoding: 'utf8' });
    const code = check.status ?? 2;
    // Its stderr carries node's own warnings on a clean run, so only a red one prints it.
    const said = `${check.stdout ?? ''}${code === 0 ? '' : (check.stderr ?? '')}`.trim() || check.error?.message;
    (code === 0 ? console.log : console.error)(`fixture-entries: ${dir}: ${said}`);
    worst = Math.max(worst, code);
    drifted ||= code === 1;
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}
if (drifted) console.error('fixture-entries: an entry differs from its declarations. Run `pnpm entry` in the fixture, with its own dependencies installed, and commit the diff.');
process.exit(worst);
