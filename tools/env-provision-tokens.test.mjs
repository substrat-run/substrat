// `env-provision.mjs` and prod's deploy token: a working value the env file holds is adopted,
// never minted over; a mint needs --mint-deploy-token; `--only-token <name>` mints that one token
// and nothing else. Every Cloudflare call goes to a stub that records it, and the script runs from
// a temp copy of the files it reads, so a full run's env file is a throwaway too — never the
// checkout's secrets/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJsonc } from './jsonc.mjs';
import { kvNamespaceOf } from '../scripts/kv-title.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const COPIED = [
  'scripts/env-provision.mjs',
  'scripts/secrets.mjs',
  'scripts/kv-title.mjs',
  'scripts/lake/lakes.mjs',
  'tools/jsonc.mjs',
  'secrets/platform.prod.env.example',
  'apps/control-plane/wrangler.deploy.json',
  ...['builder', 'control-plane', 'vertical-egress', 'router', 'dashboard', 'social-relay'].map((a) => `apps/${a}/wrangler.jsonc`),
];
const ACCOUNT_BASE = '/client/v4/accounts/acct/tokens';
const USER_BASE = '/client/v4/user/tokens';
const ACCOUNT = 'com.cloudflare.api.account';
const DEPLOY_ACCOUNT = [
  'Workers Scripts Write', 'Workers R2 Storage Write', 'D1 Write', 'Workers KV Storage Write', 'Cloudflare Pages Write',
  'Containers Write', 'Pipelines Write', 'Account Settings Read', 'Workers Tail Read',
];
const DEPLOY_ZONE = ['Workers Routes Write', 'DNS Write', 'SSL and Certificates Write', 'Zone Read'];
const GROUPS = [
  ...[...DEPLOY_ACCOUNT, 'Account Analytics Read', 'Workers Observability Write'].map((name) => ({ name, scopes: [ACCOUNT] })),
  ...DEPLOY_ZONE.map((name) => ({ name, scopes: [`${ACCOUNT}.zone`] })),
].map((g, i) => ({ ...g, id: `g${i}` }));
const ids = (names, scope) => names.map((n) => ({ id: GROUPS.find((g) => g.name === n && g.scopes[0] === scope).id }));
const DEPLOY_POLICIES = [
  { effect: 'allow', permission_groups: ids(DEPLOY_ACCOUNT, ACCOUNT), resources: { [`${ACCOUNT}.acct`]: '*' } },
  {
    effect: 'allow',
    permission_groups: ids(DEPLOY_ZONE, `${ACCOUNT}.zone`),
    resources: { [`${ACCOUNT}.acct`]: { [`${ACCOUNT}.zone.*`]: '*' } },
  },
];
const MINTED = 'minted-value-never-printed';
const HELD = 'held-deploy-value';
const BOOTSTRAP = 'bootstrap-value-never-printed';
const FILE = 'CF_ACCOUNT_ID=acct\nCF_SAAS_ZONE_ID=zone-saas\n';

/**
 * The script in a child, from a temp root, on a stubbed fetch. `verifies` maps a token value to
 * `{ id, owner }` (owner `account` or `user`: Cloudflare verifies each under its owner's endpoint
 * only) or to `503`. `stop` ends the run with 42 at the first call made with that bearer, or at
 * the POST minting a token of that name: the run got that far, and what follows is not this test's.
 */
function provision({ args, file = FILE, tokens = [], verifies = {}, stop }) {
  const root = mkdtempSync(join(tmpdir(), 'env-provision-tokens-'));
  for (const rel of COPIED) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    cpSync(join(REPO, rel), join(root, rel));
  }
  const envFile = join(root, 'secrets/platform.prod.env');
  const callsFile = join(root, 'calls.json');
  if (file !== null) writeFileSync(envFile, file);
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { writeFileSync } from 'node:fs';
    const { tokens, groups, verifies, minted, callsFile, stop } = JSON.parse(process.env.STUB);
    const calls = [];
    process.on('exit', () => writeFileSync(callsFile, JSON.stringify(calls)));
    const answer = (result, status = 200) => Response.json({ success: status < 400, result }, { status });
    globalThis.fetch = async (input, init = {}) => {
      const url = new URL(input);
      const method = init.method ?? 'GET';
      const bearer = init.headers.Authorization.slice('Bearer '.length);
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      const verify = [${JSON.stringify(ACCOUNT_BASE)}, ${JSON.stringify(USER_BASE)}].find((b) => url.pathname === b + '/verify');
      if (!verify) calls.push({ method, path: url.pathname, body, bearer });
      if (stop && (stop.bearer === bearer && !verify || stop.mint && body?.name === stop.mint)) process.exit(42);
      if (verify) {
        const owner = verify === ${JSON.stringify(USER_BASE)} ? 'user' : 'account';
        if (bearer === ${JSON.stringify(BOOTSTRAP)}) return owner === 'account' ? answer({ id: 'boot', status: 'active' }) : answer(null, 401);
        const v = verifies[bearer];
        if (v === 503) return answer(null, 503);
        return v?.owner === owner ? answer({ id: v.id, status: v.status ?? 'active' }) : answer(null, 401);
      }
      if (url.pathname === ${JSON.stringify(ACCOUNT_BASE)} + '/permission_groups') return answer(groups);
      if (url.pathname === ${JSON.stringify(ACCOUNT_BASE)} && method === 'GET') return answer(tokens);
      if (url.pathname === ${JSON.stringify(ACCOUNT_BASE)} && method === 'POST') {
        verifies[minted] = { id: 'minted-id', owner: 'account' };
        return answer({ id: 'minted-id', value: minted });
      }
      return answer(null, 404);
    };
    process.argv.push('env-provision.mjs', ...JSON.parse(process.env.ARGS));
    await import(${JSON.stringify(new URL(`file://${join(root, 'scripts/env-provision.mjs')}`).href)});
  `], {
    encoding: 'utf8',
    env: {
      ...process.env,
      CLOUDFLARE_BOOTSTRAP_TOKEN: BOOTSTRAP,
      ARGS: JSON.stringify(['--env', 'prod', '--confirm-prod', ...args]),
      STUB: JSON.stringify({ tokens, groups: GROUPS, verifies, minted: MINTED, callsFile, stop }),
    },
    timeout: 10_000,
  });
  const calls = JSON.parse(readFileSync(callsFile, 'utf8'));
  const out = `${child.stdout}${child.stderr}`;
  // No token value may reach the output, whatever the outcome.
  for (const value of [MINTED, HELD, BOOTSTRAP]) assert.ok(!out.includes(value), `a token value was printed:\n${out}`);
  const mints = calls.filter((c) => c.method === 'POST' && c.path === ACCOUNT_BASE);
  return { status: child.status, out, calls, mints, writes: calls.filter((c) => c.method !== 'GET'), file: readFileSync(envFile, 'utf8') };
}

const USER_OWNED = { [HELD]: { id: 'hand-made', owner: 'user' } };

test('a full run adopts the user-owned deploy token the file holds, and goes on with it', () => {
  const file = `${FILE}CF_DEPLOY_TOKEN=${HELD}\n`;
  // Dry: past step 1 to the first call made with the adopted value.
  const dry = provision({ args: ['--dry-run'], file, verifies: USER_OWNED, stop: { bearer: HELD } });
  assert.equal(dry.status, 42, dry.out);
  assert.deepEqual(dry.writes, []);
  assert.match(dry.out, /CF_DEPLOY_TOKEN in secrets\/platform\.prod\.env verifies \(user-owned token 'hand-made'\) — kept as it is, nothing minted/);
  assert.doesNotMatch(dry.out, /substrat-prod-deploy  \(|stops here/);
  // Real: the preflight lets it through; the first thing minted is the features check's probe.
  const real = provision({ args: [], file, verifies: USER_OWNED, stop: { mint: 'substrat-prod-probe' } });
  assert.equal(real.status, 42, real.out);
  assert.deepEqual(real.mints.map((m) => m.body.name), ['substrat-prod-probe']);
  assert.equal(real.file, file);
});

for (const [why, file, verifies, said] of [
  ['holds none', FILE, {}, /holds no CF_DEPLOY_TOKEN\./],
  [
    'holds one that does not verify',
    `${FILE}CF_DEPLOY_TOKEN=${HELD}\n`,
    { [HELD]: { id: 'x', owner: 'user', status: 'disabled' } },
    /holds a CF_DEPLOY_TOKEN that does not verify \(refused as an account token \(401\), disabled as a user token\)\./,
  ],
]) {
  test(`a real full run whose file ${why} mints nothing without --mint-deploy-token, and stops before the features check`, () => {
    const r = provision({ args: [], file, verifies });
    assert.equal(r.status, 1, r.out);
    assert.deepEqual(r.writes, []);
    assert.equal(r.file, file);
    assert.match(r.out, /substrat-prod-deploy not minted, and nothing else was done: no token is named substrat-prod-deploy/);
    assert.match(r.out, said);
    assert.match(r.out, /Minting one creates a new broad token \(account: Workers Scripts Write, .*; every zone: Workers Routes Write, DNS Write, .*\)/);
    assert.match(r.out, /re-run with --mint-deploy-token/);
  });
}

test('--check-features is not held by the deploy-token gate: it mints only its probe', () => {
  const r = provision({ args: ['--check-features'], stop: { mint: 'substrat-prod-probe' } });
  assert.equal(r.status, 42, r.out);
  assert.deepEqual(r.mints.map((m) => m.body.name), ['substrat-prod-probe']);
  assert.doesNotMatch(r.out, /not minted/);
});

test('a dry run says a real run stops without the flag, and what the flag would mint', () => {
  const without = provision({ args: ['--dry-run'] });
  assert.equal(without.status, 0, without.out);
  assert.match(without.out, /! a real run stops here: no token is named substrat-prod-deploy, .*--mint-deploy-token/);
  assert.doesNotMatch(without.out, /→ would create token substrat-prod-deploy/);
  const withFlag = provision({ args: ['--dry-run', '--mint-deploy-token'] });
  assert.equal(withFlag.status, 0, withFlag.out);
  assert.match(withFlag.out, /→ would create token substrat-prod-deploy .* — --mint-deploy-token given; it carries account: Workers Scripts Write/);
  for (const r of [without, withFlag]) assert.deepEqual(r.writes, []);
});

test('a verify that cannot answer stops the run, even with the flag: unknown is not unusable', () => {
  const file = `${FILE}CF_DEPLOY_TOKEN=${HELD}\n`;
  const r = provision({ args: ['--only-token', 'deploy', '--mint-deploy-token'], file, verifies: { [HELD]: 503 } });
  assert.equal(r.status, 1, r.out);
  assert.deepEqual(r.writes, []);
  assert.match(r.out, /could not tell whether CF_DEPLOY_TOKEN in secrets\/platform\.prod\.env works \(.*503.*\) — nothing was minted/);
});

test('--only-token deploy adopts a working value even with the flag', () => {
  const file = `${FILE}CF_DEPLOY_TOKEN=${HELD}\n`;
  const r = provision({ args: ['--only-token', 'deploy', '--mint-deploy-token'], file, verifies: USER_OWNED });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.writes, []);
  assert.equal(r.file, file);
  assert.match(r.out, /nothing to change\./);
});

test('--only-token deploy --mint-deploy-token mints exactly that token and writes only its key', () => {
  const r = provision({ args: ['--only-token', 'deploy', '--mint-deploy-token'] });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(
    r.writes.map(({ bearer, ...c }) => c),
    [{ method: 'POST', path: ACCOUNT_BASE, body: { name: 'substrat-prod-deploy', policies: DEPLOY_POLICIES } }],
  );
  assert.equal(r.file, `${FILE}CF_DEPLOY_TOKEN=${MINTED}\n`);
});

test('--only-token control-plane mints exactly that token, on the SaaS zone the file names', () => {
  const r = provision({ args: ['--only-token', 'control-plane'] });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.mints.map((m) => m.body.name), ['substrat-prod-control-plane']);
  assert.equal(r.writes.length, 1);
  assert.deepEqual(r.mints[0].body.policies[1].resources, { [`${ACCOUNT}.zone.zone-saas`]: '*' });
  assert.equal(r.file, `${FILE}CF_API_TOKEN=${MINTED}\n`);
});

for (const [args, said] of [
  [['--only-token', 'nope'], /--only-token needs one of: deploy, control-plane, lake-catalog, lake-sql/],
  [['--only-token', 'lake-sql', '--mint-deploy-token'], /--mint-deploy-token is for the deploy token/],
  [['--only-token', 'deploy', '--deploy'], /--only-token deploy mints one token and runs nothing else: drop --deploy/],
  [['--only-token', 'deploy', '--only-lake-read'], /--only-lake-read is --only-token lake-sql/],
]) {
  test(`${args.join(' ')} is refused before any call`, () => {
    const r = provision({ args });
    assert.equal(r.status, 1, r.out);
    assert.deepEqual(r.calls, []);
    assert.match(r.out, said);
  });
}

test('every KV namespace the platform workers bind has a title and an id variable of its own, and CI waits for it', () => {
  const titles = {};
  for (const rel of COPIED.filter((f) => f.endsWith('wrangler.jsonc'))) {
    const top = parseJsonc(readFileSync(join(REPO, rel), 'utf8'));
    for (const [env, block] of [['prod', top], ...Object.entries(top.env ?? {})]) {
      for (const k of block.kv_namespaces ?? []) {
        // Two variables meeting in one title would be one namespace with two writers.
        const { title, key } = kvNamespaceOf(k, env);
        titles[title] = [...new Set([...(titles[title] ?? []), key])];
      }
    }
  }
  assert.deepEqual(titles, {
    'substrat-routes': ['CF_KV_ROUTES_ID'],
    'substrat-routes-test': ['CF_KV_ROUTES_ID_TEST'],
    'substrat-dashboard-routes': ['CF_KV_DASHBOARD_ROUTES_ID'],
    'substrat-dashboard-routes-test': ['CF_KV_DASHBOARD_ROUTES_ID_TEST'],
  });
  const script = readFileSync(join(REPO, 'scripts/env-provision.mjs'), 'utf8');
  const waited = /const CI_DEPLOY_VARIABLES = \[([^\]]*)\]/.exec(script)[1];
  for (const key of Object.values(titles).flat()) assert.ok(waited.includes(`'${key}'`), key);
});

// #4245: a mint domain the environment's router does not route is a name only another environment's
// router receives. The test environment minted under production's domain that way.
test('every environment mints platform hostnames under a domain its own router routes', () => {
  const config = (app) => parseJsonc(readFileSync(join(REPO, `apps/${app}/wrangler.jsonc`), 'utf8'));
  const blocks = (top) => [['prod', top], ...Object.entries(top.env ?? {})];
  const routers = Object.fromEntries(blocks(config('router')));
  for (const app of ['control-plane', 'dashboard']) {
    for (const [env, block] of blocks(config(app))) {
      const domain = block.vars?.PLATFORM_HOSTNAME_DOMAIN;
      assert.ok(domain, `${app} ${env} states no PLATFORM_HOSTNAME_DOMAIN`);
      const routed = (routers[env]?.routes ?? []).map((r) => r.pattern);
      assert.ok(routed.includes(`*.global.${domain}/*`), `${app} ${env} mints under global.${domain}; its router routes ${routed.join(', ')}`);
    }
  }
});
