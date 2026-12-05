#!/usr/bin/env node
// Runs independent CI commands side by side and fails if any of them failed.
//
//   node tools/ci-parallel.mjs [--jobs N] <<'COMMANDS'
//   # a comment, kept beside the command it explains
//   pnpm lint:permissions --check
//   pnpm lint:model --check
//   COMMANDS
//
// One command per line, run by `bash -c`; blank lines and lines starting with `#` are skipped, so
// a workflow keeps the reason for each gate written beside it. Every command runs whatever the
// others did: one red lint does not hide a second. Each one's output is held until it ends and
// then printed whole, in a collapsible group headed by its verdict and duration, so two commands'
// lines never interleave. The failures are printed again at the end, ungrouped, and the exit code
// is 1 if any failed.
//
// Why the `checks` job uses it: its gates read the built workspace and nothing else, and ran one
// step after another, ~90 of them, for four to five minutes of a 4-vCPU runner mostly idle.
//
// What may go in: a command that reads the tree and writes nothing another command reads. A
// command that rebuilds a package (`pnpm --filter … build`) rewrites `dist/` while the others
// import it, so it stays a step of its own, ahead of this one. tools/template-sync.mjs, which
// many of the gates call, leaves an up-to-date copy untouched for the same reason.
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { pathToFileURL } from 'node:url';

/** The commands in a heredoc body: one per line, comments and blank lines dropped. */
export function parseCommands(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

function runOne(command) {
  return new Promise((resolve) => {
    const started = Date.now();
    const chunks = [];
    const child = spawn('bash', ['-c', command], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => chunks.push(c));
    child.on('error', (error) => {
      chunks.push(Buffer.from(`ci-parallel: could not start: ${error.message}\n`));
    });
    child.on('close', (code, signal) => {
      resolve({ command, code: code ?? 1, signal, ms: Date.now() - started, output: Buffer.concat(chunks).toString() });
    });
  });
}

/** Runs `commands` at most `jobs` at a time; `onDone` sees each result as it ends. */
export async function runAll(commands, { jobs, onDone = () => {} }) {
  const results = new Array(commands.length);
  let next = 0;
  async function lane() {
    while (next < commands.length) {
      const i = next++;
      results[i] = await runOne(commands[i]);
      onDone(results[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, commands.length)) }, lane));
  return results;
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;
const verdict = (r) => (r.code === 0 ? 'ok' : r.signal ? `killed (${r.signal})` : `FAILED (exit ${r.code})`);

async function main(argv) {
  const at = argv.indexOf('--jobs');
  const jobs = at === -1 ? availableParallelism() : Number(argv[at + 1]);
  if (!Number.isInteger(jobs) || jobs < 1) {
    console.error('ci-parallel: --jobs takes a positive integer');
    process.exitCode = 2;
    return;
  }
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const commands = parseCommands(input);
  if (commands.length === 0) {
    // An empty list is a broken heredoc, not a pass.
    console.error('ci-parallel: no commands on stdin');
    process.exitCode = 2;
    return;
  }
  console.log(`ci-parallel: ${commands.length} commands, ${jobs} at a time`);
  const started = Date.now();
  const results = await runAll(commands, {
    jobs,
    onDone: (r) => {
      console.log(`::group::${verdict(r)} ${seconds(r.ms)}  ${r.command}`);
      process.stdout.write(r.output.endsWith('\n') || r.output === '' ? r.output : `${r.output}\n`);
      console.log('::endgroup::');
    },
  });
  const failed = results.filter((r) => r.code !== 0);
  console.log(`\nci-parallel: ${commands.length - failed.length}/${commands.length} passed in ${seconds(Date.now() - started)}; slowest:`);
  for (const r of [...results].sort((a, b) => b.ms - a.ms).slice(0, 8)) console.log(`  ${seconds(r.ms).padStart(7)}  ${r.command}`);
  for (const r of failed) {
    console.log(`\n── ${verdict(r)}: ${r.command}\n${r.output}`);
    console.log(`::error title=ci-parallel::${r.command} failed (exit ${r.code})`);
  }
  // Not process.exit(): on a pipe, stdout writes can still be queued, and exiting drops them,
  // which would be the failures' output. Node exits on its own once they are written.
  process.exitCode = failed.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
