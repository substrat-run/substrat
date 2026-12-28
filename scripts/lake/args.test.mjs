import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseLakeArgs } from './args.mjs';
// The census's suite runs with this one: `test:lake-seal` names its files in the root package.json,
// and a change to that file deploys every demo that watches it.
import './directory-census.test.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const SPEC = { flags: ['apply', 'help'], values: ['lake'] };

test('the line is held to its closed list', () => {
  const ok = parseLakeArgs(['--', '--apply', '--lake', 'events'], SPEC);
  assert.deepEqual([[...ok.on], ok.value], [['apply'], { lake: 'events' }]);
  assert.deepEqual(parseLakeArgs(['--lake=events'], SPEC).value, { lake: 'events' });
  assert.equal(parseLakeArgs(['-h'], SPEC).on.has('help'), true);
  for (const [argv, why] of [
    [['--aply'], /--aply is not something/],
    [['apply'], /apply is not something/],
    [['--apply=no'], /takes no value/],
    [['--lake'], /needs a value/],
    [['--lake', '--apply'], /needs a value/],
    [['--lake='], /needs a value/],
    [['--lake', 'a', '--lake=b'], /given twice/],
  ]) assert.match(parseLakeArgs(argv, SPEC).error, why, argv.join(' '));
});

// `--file` names a file that does not exist, so a run that got past its command line says so.
const run = (script, ...args) => spawnSync('node', [join('scripts', script), '--file=no-such.env', ...args], { cwd: ROOT, encoding: 'utf8' });

test('help and an unknown flag stop both scripts before they read their credentials', () => {
  for (const script of ['lake-provision.mjs', 'lake-redrain.mjs']) {
    const help = run(script, '--help');
    assert.deepEqual([help.status, help.stderr], [0, ''], script);
    const typo = run(script, '--dryrun');
    assert.equal(typo.status, 2, script);
    assert.match(typo.stderr, /--dryrun is not something this script takes\. Nothing was read or changed/);
    assert.match(run(script, ...(script === 'lake-redrain.mjs' ? ['--drained-before=2026-01-01T00:00:00Z'] : [])).stderr, /file not found/);
  }
});

test('a check is never a real refill, and apply is never a dry run', () => {
  assert.match(run('lake-redrain.mjs', '--expect-none', '--drained-before=2026-01-01T00:00:00Z').stderr, /give it with --dry-run/);
  assert.match(run('lake-provision.mjs', '--apply', '--dry-run').stderr, /contradict/);
});

// Both scripts run whole, against a stubbed network: a `pnpm` that answers a login, and a `fetch` that
// answers from `answer(method, path, body)` and writes down each call.
function runStubbed(script, args, answer) {
  const dir = mkdtempSync(join(tmpdir(), 'lake-args-'));
  try {
    writeFileSync(join(dir, 'pnpm'), '#!/bin/sh\necho \'{"type":"oauth","token":"login"}\'\n', { mode: 0o755 });
    writeFileSync(join(dir, 'prod.env'), 'CF_ACCOUNT_ID=acct\nR2_LAKE_CATALOG_TOKEN=catalog\nSERVICE_TOKEN=service\n');
    writeFileSync(
      join(dir, 'stub.mjs'),
      `import { appendFileSync } from 'node:fs';
const answer = ${answer};
globalThis.fetch = async (url, init = {}) => {
  const method = init.method ?? 'GET', path = new URL(url).pathname;
  appendFileSync(${JSON.stringify(join(dir, 'calls'))}, method + ' ' + path + '\\n');
  const { status = 200, body = {} } = answer(method, path, init.body ? JSON.parse(init.body) : undefined);
  return new Response(JSON.stringify(body), { status });
};`,
    );
    const r = spawnSync('node', ['--import', join(dir, 'stub.mjs'), join('scripts', script), `--file=${join(dir, 'prod.env')}`, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { PATH: `${dir}:${dirname(process.execPath)}:/usr/bin:/bin` },
    });
    return { ...r, calls: readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a provisioning run writes only with --apply, and the one caller says it', () => {
  // An account with nothing in it, so there is everything to create.
  const empty = (method, path) =>
    path.endsWith('/config')
      ? { body: { overrides: { prefix: 'p' } } }
      : path.includes('/tables/')
        ? { body: { metadata: {} } }
        : method === 'GET' && path.includes('/pipelines/v1/')
          ? { body: { success: true, result: [] } }
          : method === 'GET'
            ? { status: 404, body: { success: false, errors: [{ code: 10006 }] } }
            : { body: { success: true, result: { id: 'new' } } };
  for (const args of [[], ['--dry-run'], ['--recreate']]) {
    const plan = runStubbed('lake-provision.mjs', args, empty);
    assert.equal(plan.status, 0, plan.stderr);
    assert.deepEqual(plan.calls.filter((c) => !c.startsWith('GET ')), [], args.join(' ') || 'no flag');
  }
  const applied = runStubbed('lake-provision.mjs', ['--apply'], empty);
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(applied.calls.filter((c) => c.startsWith('POST ')).length, 5);
  assert.match(applied.stdout, /NOT RECREATED UNTIL STEP 5 PASSES/);
  assert.match(readFileSync(join(ROOT, 'scripts/env-provision.mjs'), 'utf8'), /'scripts\/lake-provision\.mjs',.*'--apply'\]/);
});

test('the refill check is red while a scope holds history the table never got', () => {
  const fleet = (counts) =>
    `(method, path) => path.endsWith('/scopes') ? { body: { entries: ${JSON.stringify(Object.keys(counts).map((id) => ({ id, tenantId: 't' })))} } } : (${JSON.stringify(counts)})[path.split('/').at(-2)]`;
  const check = (counts) => runStubbed('lake-redrain.mjs', ['--dry-run', '--expect-none', '--drained-before=2026-01-01T00:00:00Z'], fleet(counts));
  const held = { body: { redrainable: 7 } };
  const none = { body: { redrainable: 0 } };
  const old = { status: 501, body: { error: 'no such verb' } };
  assert.deepEqual([{ a: none, b: none }, { a: none, b: old }, { a: held, b: old }].map((c) => check(c).status), [0, 2, 1]);
  const red = check({ a: none, b: held });
  assert.match(red.stderr, /1 scope\(s\) hold 7 event\(s\)/);
  assert.equal(red.calls.some((c) => c.endsWith('/redrain-events')), false);
});
