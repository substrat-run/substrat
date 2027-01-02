#!/usr/bin/env node
/**
 * Change one switch of the control plane's `SWITCHES` line (`apps/control-plane/src/switch-line.ts`) and
 * leave every other as it is.
 *
 *   node scripts/switch.mjs --env test                              # show the switches, change nothing
 *   node scripts/switch.mjs --env test BROKER_FACETS=acme/todo      # set one
 *   node scripts/switch.mjs --env test --unset BROKER_FACETS        # take one out of the line
 *   node scripts/switch.mjs --env test --clean                      # take out what the running release reads nothing from
 *
 * Cloudflare never gives a secret back, so the line in force is read from the control plane, as staff: run
 * `substrat login --cp <url>` for that environment first, and `wrangler login`. The change is shown and asked
 * about; the line is read once more right before it is put, and nothing is put if somebody changed it
 * meanwhile; then it is read back, and the command that undoes the change is printed.
 *
 * Never `wrangler secret put SWITCHES` by hand: it replaces the whole line, and every switch left out of what
 * was typed is off at once.
 *
 * Exit 0 done or nothing to do, 1 refused or not done, 2 put but not seen in force.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { LINE_SWITCHES, parseSwitchLine, withSwitch } from '../apps/control-plane/src/switch-line.ts';

const PLANES = {
  prod: { origin: 'https://console.substrat.net', flags: [] },
  test: { origin: 'https://console-test.substrat.net', flags: ['--env', 'test'] },
};

const fail = (message, code = 1) => {
  console.error(`✗ ${message}`);
  process.exit(code);
};

let args;
try {
  args = parseArgs({ allowPositionals: true, options: { env: { type: 'string' }, unset: { type: 'string' }, clean: { type: 'boolean' } } });
} catch (err) {
  fail(err.message);
}
const { env, unset, clean = false } = args.values;
const plane = Object.hasOwn(PLANES, env ?? '') ? PLANES[env] : fail('--env is prod or test');
if (args.positionals.length + (unset === undefined ? 0 : 1) + (clean ? 1 : 0) > 1) fail('one change at a time');

/** The staff login `substrat login` stored for this environment. Read, never printed. */
function bearer() {
  let file;
  try {
    file = JSON.parse(readFileSync(join(homedir(), '.substrat', 'config.json'), 'utf8'));
  } catch {
    file = {};
  }
  const logins = [file, ...Object.values(file.environments ?? {})];
  const login = logins.find((l) => l?.bearerToken && URL.canParse(l.controlPlaneUrl) && new URL(l.controlPlaneUrl).origin === plane.origin);
  return login?.bearerToken ?? fail(`no staff login for ${plane.origin}: run \`substrat login --cp ${plane.origin}/api\``);
}
const token = bearer();

async function inForce() {
  const res = await fetch(`${plane.origin}/api/switches`, { headers: { authorization: `Bearer ${token}` }, redirect: 'manual' });
  if (!res.ok) throw new Error(`${plane.origin}/api/switches answered ${res.status}${res.status === 404 ? ': this release has no switch line yet' : res.status === 401 || res.status === 403 ? ': sign in as staff' : ''}`);
  return res.json();
}

function show(read) {
  for (const s of read.switches) {
    console.log(`  ${s.setting} = ${s.value ?? '(unset)'}   ${s.from}${s.lineSays ? `, and the line says ${s.lineSays}` : ''}`);
  }
  for (const name of read.unknown) console.log(`  ! ${name} is in the line, and the release running now reads nothing from it: no longer used, or a switch of a NEWER release if this one was stepped back to`);
  for (const p of read.problems) console.log(`  ! ${p}`);
}

const before = await inForce().catch((err) => fail(err.message));
console.log(`${env}, in force:`);
show(before);

const asked = args.positionals[0];
if (asked === undefined && unset === undefined && !clean) process.exit(0);
const dirty = before.unknown.length + before.problems.length > 0;
let next, undo;
if (clean) {
  if (!dirty) {
    console.log('\nThe line holds nothing else. Nothing to do.');
    process.exit(0);
  }
  next = before.line;
  if (before.unknown.length) {
    console.log(`\n  STOP if ${env} was stepped back to an older release. Then ${before.unknown.join(', ')} may be a good switch of the newer one:\n  it does nothing now, it is read again when that release is back, and --clean loses it. Leave the line as it is.`);
  }
  console.log(`\n  The line is put again with only the switches this release reads. What is marked ! above is gone for good:\n  its values are not shown, so this has no undo.`);
} else {
  const eq = (asked ?? '').indexOf('=');
  if (asked !== undefined && eq < 1) fail('a change is NAME=value, or --unset NAME');
  const name = unset ?? asked.slice(0, eq);
  try {
    next = withSwitch(before, name, unset === undefined ? asked.slice(eq + 1) : null);
  } catch (err) {
    fail(err.message);
  }
  const was = parseSwitchLine(before.line).values;
  const is = parseSwitchLine(next).values;
  const old = was.get(name);
  if (old === is.get(name)) {
    console.log('\nThe line says that already. Nothing to do.');
    process.exit(0);
  }
  undo = old === undefined ? `--unset ${name}` : `'${name}=${old}'`;
  const stay = was.size - (old === undefined ? 0 : 1);
  console.log(`\n  ${name}: ${old ?? '(not in the line)'}  →  ${is.get(name) ?? '(not in the line)'}`);
  console.log(`  ${LINE_SWITCHES[name]}`);
  console.log(`  1 changes, ${stay} ${stay === 1 ? 'stays' : 'stay'}.`);
  const reads = before.switches.find((s) => s.setting === name);
  if (!reads) console.log(`  ! the release on ${env} does not read ${name} yet: this changes nothing until one that does is deployed.`);
  if (reads?.from === 'own setting') {
    console.log(`  ! ${name} is also a setting of its own, which wins: this changes nothing until that one is deleted.`);
  }
}

if (!process.stdin.isTTY) fail('a change is asked about: run this in a terminal');
const prompt = createInterface({ input: process.stdin, output: process.stdout });
const answer = await prompt.question(`\nPut it on ${env.toUpperCase()}? Type ${env} to go on: `);
prompt.close();
if (answer.trim() !== env) fail('not put');

const again = await inForce().catch((err) => fail(err.message));
if (JSON.stringify(again) !== JSON.stringify(before)) fail('the line was changed meanwhile, and nothing is put. Run this again.');

// On stdin, so the line is in no process list. An empty line is no setting at all: wrangler asks before it deletes one.
const wrangler = (command, input) =>
  spawnSync('pnpm', ['exec', 'wrangler', 'secret', command, 'SWITCHES', ...plane.flags], {
    cwd: join(dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'control-plane'),
    ...(input === undefined ? { stdio: 'inherit' } : { input, stdio: ['pipe', 'inherit', 'inherit'] }),
  });
const put = next === '' ? wrangler('delete') : wrangler('put', next);
if (put.status !== 0) fail('wrangler did not put the line');

if (undo) console.log(`\nTo undo:  node scripts/switch.mjs --env ${env} ${undo}`);
// A put is a new version of the Worker, which takes a moment to answer everywhere.
for (let i = 0; i < 10; i++) {
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  const now = await inForce().catch(() => undefined);
  if (now?.line === next && now.unknown.length + now.problems.length === 0) {
    console.log(`\n${env}, in force now:`);
    show(now);
    process.exit(0);
  }
}
fail('put, but the control plane does not answer with it yet. Look again: node scripts/switch.mjs --env ' + env, 2);
