#!/usr/bin/env node
/**
 * Turborepo's remote cache, set up end to end: the R2 bucket and its expiry, the worker in front of
 * it (scripts/turbo-cache/worker.mjs) on its own hostname, the worker's two tokens, the repository's
 * Actions secrets and variables CI reads, and the read-only client settings for this machine.
 *
 *   node scripts/turbo-cache.mjs setup             # all of the below, in order; safe to re-run
 *   node scripts/turbo-cache.mjs cloudflare        # bucket + lifecycle rule + deploy + worker secrets
 *   node scripts/turbo-cache.mjs github            # TURBO_TOKEN, TURBO_READ_TOKEN, TURBO_REMOTE_CACHE_SIGNATURE_KEY (secrets),
 *                                                  # TURBO_API, TURBO_TEAM (variables)
 *   node scripts/turbo-cache.mjs local             # ~/.config/substrat/turbo.env: read token, remote:r
 *   node scripts/turbo-cache.mjs check             # the endpoint answers, the read token cannot write,
 *                                                  # GitHub and this machine are configured (no values)
 *   node scripts/turbo-cache.mjs env               # `export …` lines of the client settings, for direnv
 *                                                  # or a shell running `turbo` directly
 *
 *   --file <path>        the values (default secrets/turbo.env, gitignored; keep it in the password
 *                        manager). Created on first run, with every token generated.
 *   --rotate             generate new tokens and signing key, then set them everywhere they live
 *   --domain <host>      default turbo-cache.substrat.net
 *   --team <slug>        default substrat
 *   --retention-days <n> default 14, the same as ci-scope's "Passed units"
 *   --account-id <id>    else CLOUDFLARE_ACCOUNT_ID from the environment or the file
 *   --repo <owner/name>  else the GitHub CLI's default for this checkout
 *   --dry-run            say what would be done; change nothing
 *
 * Cloudflare is reached through the workspace's wrangler (`wrangler login`, or CLOUDFLARE_API_TOKEN),
 * GitHub through `gh`. No value is ever printed, except by `env`, which exists to print the client's.
 *
 * Two tokens and a key. One token may read and write, the other may only read, and the client
 * settings `local` writes carry the read-only one. The key signs and verifies artifacts; the worker
 * stores each artifact's tag and does not judge it.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clientEnvFile, parseEnvFile } from '../tools/turbo-run.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKER_SOURCE = join(ROOT, 'scripts', 'turbo-cache', 'worker.mjs');
const WRANGLER = join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler');
const NAME = 'substrat-turbo-cache'; // the worker and the bucket
const LIFECYCLE_RULE = 'turbo-artifact-expiry';
const GENERATED = ['TURBO_TOKEN', 'TURBO_READ_TOKEN', 'TURBO_REMOTE_CACHE_SIGNATURE_KEY'];

const USAGE = 'usage: node scripts/turbo-cache.mjs <setup|cloudflare|github|local|check|env> [--file …] [--rotate] [--dry-run] …';

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {
    command,
    file: join(ROOT, 'secrets', 'turbo.env'),
    domain: 'turbo-cache.substrat.net',
    team: 'substrat',
    retentionDays: 14,
    accountId: undefined,
    repo: undefined,
    rotate: false,
    dryRun: false,
  };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const value = () => {
      const v = rest[++i];
      if (v === undefined) fail(`${a} needs a value`);
      return v;
    };
    if (a === '--file') opts.file = resolve(value());
    else if (a === '--domain') opts.domain = value();
    else if (a === '--team') opts.team = value();
    else if (a === '--retention-days') opts.retentionDays = Number(value());
    else if (a === '--account-id') opts.accountId = value();
    else if (a === '--repo') opts.repo = value();
    else if (a === '--rotate') opts.rotate = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else fail(`unknown argument ${a}\n${USAGE}`);
  }
  if (opts.rotate && command !== 'setup') fail('--rotate goes with `setup`, which sets the new values everywhere at once');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(opts.team)) fail('--team: letters, digits, - and _ only');
  if (!Number.isInteger(opts.retentionDays) || opts.retentionDays < 1) fail('--retention-days: a whole number of days');
  return opts;
}

function fail(message) {
  console.error(`turbo-cache: ${message}`);
  process.exit(1);
}

function randomHex(bytes = 32) {
  const b = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** The values file, created or completed (and with --rotate, regenerated) as needed. */
function loadValues(opts, { create }) {
  const have = existsSync(opts.file) ? parseEnvFile(readFileSync(opts.file, 'utf8')) : null;
  if (!have && !create) fail(`${opts.file} does not exist; \`setup\` creates it`);
  // Only the steps that also set the worker's tokens may mint new ones: a value set in GitHub or on
  // this machine and nowhere else would be a token the worker refuses.
  if (!create && (opts.rotate || GENERATED.some((k) => !have[k]))) {
    fail(`${opts.rotate ? '--rotate' : `${opts.file} is missing a token`}: run \`setup${opts.rotate ? ' --rotate' : ''}\`, which sets the worker, GitHub and this machine together`);
  }
  const values = { ...(have ?? {}) };
  values.TURBO_API = `https://${opts.domain}`;
  values.TURBO_TEAM = opts.team;
  const generated = [];
  for (const key of GENERATED) {
    if (opts.rotate || !values[key]) {
      values[key] = randomHex();
      generated.push(key);
    }
  }
  const changed = !have || generated.length > 0 || have.TURBO_API !== values.TURBO_API || have.TURBO_TEAM !== values.TURBO_TEAM;
  if (changed && create) {
    if (opts.dryRun) {
      console.log(`[dry-run] would write ${opts.file}${generated.length ? ` (generating ${generated.join(', ')})` : ''}`);
    } else {
      mkdirSync(dirname(opts.file), { recursive: true });
      writeFileSync(opts.file, renderValues(values), { mode: 0o600 });
      console.log(`wrote ${opts.file}${generated.length ? ` (generated ${generated.join(', ')})` : ''}`);
      console.log('  keep a copy in the password manager: the worker never gives a secret back.');
    }
  }
  values.CLOUDFLARE_ACCOUNT_ID = opts.accountId ?? process.env.CLOUDFLARE_ACCOUNT_ID ?? values.CLOUDFLARE_ACCOUNT_ID;
  return values;
}

function renderValues(v) {
  return [
    '# Turborepo remote cache — written by scripts/turbo-cache.mjs. Never commit (secrets/*.env is gitignored).',
    '# TURBO_TOKEN may read and write; TURBO_READ_TOKEN may only read.',
    `TURBO_API=${v.TURBO_API}`,
    `TURBO_TEAM=${v.TURBO_TEAM}`,
    `TURBO_TOKEN=${v.TURBO_TOKEN}`,
    `TURBO_READ_TOKEN=${v.TURBO_READ_TOKEN}`,
    `TURBO_REMOTE_CACHE_SIGNATURE_KEY=${v.TURBO_REMOTE_CACHE_SIGNATURE_KEY}`,
    ...(v.CLOUDFLARE_ACCOUNT_ID ? [`CLOUDFLARE_ACCOUNT_ID=${v.CLOUDFLARE_ACCOUNT_ID}`] : []),
    '',
  ].join('\n');
}

/** The settings every non-CI checkout on this machine reads (tools/turbo-run.mjs). */
function clientValues(v) {
  return {
    TURBO_API: v.TURBO_API,
    TURBO_TEAM: v.TURBO_TEAM,
    TURBO_TOKEN: v.TURBO_READ_TOKEN,
    TURBO_REMOTE_CACHE_SIGNATURE_KEY: v.TURBO_REMOTE_CACHE_SIGNATURE_KEY,
    TURBO_CACHE: 'local:rw,remote:r',
    TURBO_TELEMETRY_DISABLED: '1',
  };
}

function run(cmd, args, { input, env, dryRun, describe, allowFail = false, capture = false } = {}) {
  if (dryRun) {
    console.log(`[dry-run] ${describe ?? [cmd, ...args].join(' ')}`);
    return { status: 0, stdout: '' };
  }
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    input,
    encoding: 'utf8',
    stdio: [input === undefined ? 'inherit' : 'pipe', capture ? 'pipe' : 'inherit', capture ? 'pipe' : 'inherit'],
    shell: process.platform === 'win32',
  });
  if (res.error) fail(`${cmd}: ${res.error.message}`);
  if (res.status !== 0 && !allowFail) {
    if (capture) process.stderr.write(res.stderr ?? '');
    fail(`${describe ?? `${cmd} ${args[0]}`} failed (exit ${res.status})`);
  }
  return res;
}

function cloudflare(opts, v) {
  if (!existsSync(WRANGLER)) fail('wrangler is not installed in this checkout; run `pnpm install`');
  const env = v.CLOUDFLARE_ACCOUNT_ID ? { CLOUDFLARE_ACCOUNT_ID: v.CLOUDFLARE_ACCOUNT_ID } : {};
  const dryRun = opts.dryRun;
  console.log(`\nCloudflare${v.CLOUDFLARE_ACCOUNT_ID ? ` (account ${v.CLOUDFLARE_ACCOUNT_ID})` : ''}`);

  // 1. The bucket.
  const info = run(WRANGLER, ['r2', 'bucket', 'info', NAME], { env, capture: true, allowFail: true, dryRun });
  if (info.status === 0 && !dryRun) console.log(`  bucket ${NAME}: exists`);
  else run(WRANGLER, ['r2', 'bucket', 'create', NAME], { env, dryRun, describe: `wrangler r2 bucket create ${NAME}` });

  // 2. Expiry. Each artifact is deleted N days after it was written, hit or not; CI writes it again
  //    the next time it builds those inputs. Added once, by name, so a re-run does not stack rules.
  const rules = run(WRANGLER, ['r2', 'bucket', 'lifecycle', 'list', NAME], { env, capture: true, allowFail: true, dryRun });
  if (!dryRun && rules.status === 0 && rules.stdout.includes(LIFECYCLE_RULE)) {
    console.log(`  lifecycle rule ${LIFECYCLE_RULE}: exists (to change it: wrangler r2 bucket lifecycle remove ${NAME} --name ${LIFECYCLE_RULE}, then re-run)`);
  } else {
    run(WRANGLER, ['r2', 'bucket', 'lifecycle', 'add', NAME, LIFECYCLE_RULE, '', '--expire-days', String(opts.retentionDays), '--force'], {
      env, dryRun, describe: `wrangler r2 bucket lifecycle add ${NAME} ${LIFECYCLE_RULE} --expire-days ${opts.retentionDays}`,
    });
  }

  // 3. The worker, on its own hostname (a Custom Domain: Cloudflare creates the DNS record and the
  //    certificate). Its config is written here rather than committed, so the one place the account,
  //    the hostname and the bucket are named is this script's arguments.
  const dir = mkdtempSync(join(tmpdir(), 'turbo-cache-'));
  try {
    const config = join(dir, 'wrangler.json');
    writeFileSync(config, JSON.stringify({
      name: NAME,
      main: WORKER_SOURCE,
      compatibility_date: '2026-12-01',
      workers_dev: false,
      routes: [{ pattern: opts.domain, custom_domain: true }],
      r2_buckets: [{ binding: 'CACHE', bucket_name: NAME }],
      observability: { enabled: true },
      ...(v.CLOUDFLARE_ACCOUNT_ID ? { account_id: v.CLOUDFLARE_ACCOUNT_ID } : {}),
    }, null, 2));
    run(WRANGLER, ['deploy', '--config', config], { env, dryRun, describe: `wrangler deploy ${NAME} → https://${opts.domain}` });

    // 4. Its tokens, both at once, through stdin: never on a command line or in a file.
    run(WRANGLER, ['secret', 'bulk', '--name', NAME, '--config', config], {
      env,
      dryRun,
      input: JSON.stringify({ TURBO_WRITE_TOKEN: v.TURBO_TOKEN, TURBO_READ_TOKEN: v.TURBO_READ_TOKEN }),
      describe: `wrangler secret bulk --name ${NAME} (TURBO_WRITE_TOKEN, TURBO_READ_TOKEN)`,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function github(opts, v) {
  console.log('\nGitHub Actions');
  const repo = opts.repo ? ['--repo', opts.repo] : [];
  // The read-only token too: the workflow hands it, not the read-write one, to a pull request.
  for (const key of ['TURBO_TOKEN', 'TURBO_READ_TOKEN', 'TURBO_REMOTE_CACHE_SIGNATURE_KEY']) {
    run('gh', ['secret', 'set', key, ...repo], { input: v[key], dryRun: opts.dryRun, describe: `gh secret set ${key}` });
  }
  for (const key of ['TURBO_API', 'TURBO_TEAM']) {
    run('gh', ['variable', 'set', key, '--body', v[key], ...repo], { dryRun: opts.dryRun, describe: `gh variable set ${key}=${v[key]}` });
  }
}

function local(opts, v) {
  const file = clientEnvFile();
  const values = clientValues(v);
  console.log(`\nThis machine: ${file}`);
  if (opts.dryRun) return console.log(`[dry-run] would write ${Object.keys(values).join(', ')} (TURBO_TOKEN = the read token)`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, [
    '# Turborepo remote cache, read-only, for every substrat checkout on this machine.',
    '# Written by scripts/turbo-cache.mjs local; read by tools/turbo-run.mjs (`pnpm build`, `pnpm typecheck`).',
    ...Object.entries(values).map(([k, val]) => `${k}=${val}`),
    '',
  ].join('\n'), { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* not on every filesystem */ }
  console.log('  written. `pnpm build` in any checkout now reads the shared cache.');
}

async function check(opts, v) {
  let bad = 0;
  const say = (ok, line) => { if (!ok) bad++; console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${line}`); };
  const api = v.TURBO_API;
  const team = `slug=${encodeURIComponent(v.TURBO_TEAM)}`;
  const call = (method, path, token) => fetch(`${api}${path}`, {
    method, headers: { authorization: `Bearer ${token}` }, ...(method === 'PUT' ? { body: 'probe' } : {}),
  }).then((r) => r.status, (e) => `unreachable (${e.cause?.code ?? e.message})`);

  console.log(`\nEndpoint ${api}`);
  say((await call('GET', '/v8/artifacts/status', v.TURBO_READ_TOKEN)) === 200, 'answers the read token');
  say((await call('GET', '/v8/artifacts/status', v.TURBO_TOKEN)) === 200, 'answers the write token');
  const refused = await call('PUT', `/v8/artifacts/turbocachereadprobe?${team}`, v.TURBO_READ_TOKEN);
  say(refused === 403, `refuses a write with the read token (got ${refused})`);
  say((await call('GET', '/v8/artifacts/status', 'not-a-token')) === 401, 'refuses an unknown token');

  console.log('\nGitHub Actions');
  const repo = opts.repo ? ['--repo', opts.repo] : [];
  const secrets = spawnSync('gh', ['secret', 'list', '--json', 'name', ...repo], { encoding: 'utf8' });
  const vars = spawnSync('gh', ['variable', 'list', '--json', 'name,value', ...repo], { encoding: 'utf8' });
  if (secrets.status !== 0 || vars.status !== 0) say(false, 'could not list secrets and variables (is `gh` logged in?)');
  else {
    const names = new Set(JSON.parse(secrets.stdout).map((s) => s.name));
    const values = Object.fromEntries(JSON.parse(vars.stdout).map((x) => [x.name, x.value]));
    for (const key of ['TURBO_TOKEN', 'TURBO_READ_TOKEN', 'TURBO_REMOTE_CACHE_SIGNATURE_KEY']) say(names.has(key), `secret ${key} is set (its value cannot be read back)`);
    for (const key of ['TURBO_API', 'TURBO_TEAM']) say(values[key] === v[key], `variable ${key} = ${values[key] ?? '(unset)'}`);
  }

  console.log('\nThis machine');
  const file = clientEnvFile();
  const have = existsSync(file) ? parseEnvFile(readFileSync(file, 'utf8')) : null;
  const want = clientValues(v);
  say(!!have, `${file} exists`);
  if (have) say(Object.entries(want).every(([k, val]) => have[k] === val), 'matches the values file (read token, remote:r)');

  if (bad) fail(`${bad} check(s) failed`);
  console.log('\nall good');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  switch (opts.command) {
    case 'setup': {
      const v = loadValues(opts, { create: true });
      cloudflare(opts, v);
      github(opts, v);
      local(opts, v);
      if (!opts.dryRun) {
        // Secrets reach the worker as a new version, which takes some seconds to answer.
        for (let i = 0; i < 12; i++) {
          const status = await fetch(`${v.TURBO_API}/v8/artifacts/status`, { headers: { authorization: `Bearer ${v.TURBO_READ_TOKEN}` } })
            .then((r) => r.status, () => 0);
          if (status === 200) break;
          await new Promise((r) => setTimeout(r, 5000));
        }
        await check(opts, v);
      }
      break;
    }
    case 'cloudflare': return cloudflare(opts, loadValues(opts, { create: true }));
    case 'github': return github(opts, loadValues(opts, { create: false }));
    case 'local': return local(opts, loadValues(opts, { create: false }));
    case 'check': return check(opts, loadValues(opts, { create: false }));
    case 'env': {
      const v = loadValues(opts, { create: false });
      for (const [k, val] of Object.entries(clientValues(v))) console.log(`export ${k}=${val}`);
      break;
    }
    default:
      fail(USAGE);
  }
}

await main();
