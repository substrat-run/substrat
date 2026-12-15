// `env-provision.mjs --only-lake-read` (#3464): the lake's read token, minted alone. Every
// Cloudflare call goes to a stub that records it; the env file is a temp copy (`--file`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LAKES } from '../scripts/lake/lakes.mjs';

const SCRIPT = new URL('../scripts/env-provision.mjs', import.meta.url).href;
const BASE = '/client/v4/accounts/acct/tokens';
const BUCKET = LAKES.events.bucket;
const READ_GROUPS = ['Workers R2 SQL Read', 'Workers R2 Data Catalog Read', 'Workers R2 Storage Bucket Item Read'];
// The whole catalog the account offers, write groups included, so a pick of the wrong one shows.
const GROUPS = [
  ...READ_GROUPS,
  'Workers R2 Data Catalog Write', 'Workers R2 Storage Bucket Item Write', 'Workers R2 Storage Write',
  'Pipelines Write', 'Workers Scripts Write', 'D1 Write', 'Account API Tokens Write',
].map((name, i) => ({ id: `g${i}`, name, scopes: ['com.cloudflare.api.account'] }));
const SQL_POLICIES = [
  {
    effect: 'allow',
    permission_groups: READ_GROUPS.map((n) => ({ id: GROUPS.find((g) => g.name === n).id })),
    resources: { [`com.cloudflare.edge.r2.bucket.acct_default_${BUCKET}`]: '*' },
  },
];
const MINTED = 'minted-value-never-printed';

/** The script in a child, on a stubbed fetch. `verifies` maps a token value to the id it authenticates as. */
function provision({ dry, tokens = [], file, verifies = {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'env-provision-'));
  const envFile = join(dir, 'platform.prod.env');
  const callsFile = join(dir, 'calls.json');
  writeFileSync(envFile, file);
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { writeFileSync } from 'node:fs';
    const { tokens, groups, verifies, minted, callsFile } = JSON.parse(process.env.STUB);
    const calls = [];
    process.on('exit', () => writeFileSync(callsFile, JSON.stringify(calls)));
    const answer = (result, status = 200) => Response.json({ success: status < 400, result }, { status });
    globalThis.fetch = async (input, init = {}) => {
      const url = new URL(input);
      const method = init.method ?? 'GET';
      calls.push({ method, path: url.pathname, body: init.body ? JSON.parse(init.body) : undefined });
      const bearer = init.headers.Authorization.slice('Bearer '.length);
      if (url.pathname === ${JSON.stringify(BASE)} + '/verify') {
        const id = bearer === 'bootstrap' ? 'boot' : verifies[bearer];
        return id ? answer({ id, status: 'active' }) : answer(null, 401);
      }
      if (url.pathname === ${JSON.stringify(BASE)} + '/permission_groups') return answer(groups);
      if (url.pathname === ${JSON.stringify(BASE)} && method === 'GET') return answer(tokens);
      if (url.pathname === ${JSON.stringify(BASE)} && method === 'POST') {
        verifies[minted] = 'minted-id';
        return answer({ id: 'minted-id', value: minted });
      }
      return answer(null, 404);
    };
    process.argv.push('env-provision.mjs', '--env', 'prod', '--confirm-prod', '--only-lake-read', '--file', ${JSON.stringify(envFile)}${dry ? ", '--dry-run'" : ''});
    await import(${JSON.stringify(SCRIPT)});
  `], {
    encoding: 'utf8',
    env: {
      ...process.env,
      CLOUDFLARE_BOOTSTRAP_TOKEN: 'bootstrap',
      STUB: JSON.stringify({ tokens, groups: GROUPS, verifies, minted: MINTED, callsFile }),
    },
    timeout: 10_000,
  });
  const calls = JSON.parse(readFileSync(callsFile, 'utf8'));
  const out = `${child.stdout}${child.stderr}`;
  // The value is the one thing no line of output may carry, whatever the outcome.
  assert.ok(!out.includes(MINTED), 'a token value was printed');
  return { status: child.status, out, calls, writes: calls.filter((c) => c.method !== 'GET'), file: readFileSync(envFile, 'utf8') };
}

const FILE = 'CF_ACCOUNT_ID=acct\nOTHER_KEY=kept\n';

test('a dry run names the one token, its read groups and its bucket, and writes nothing', () => {
  const r = provision({ dry: true, file: FILE });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.writes, []);
  assert.equal(r.file, FILE);
  assert.match(r.out, new RegExp(`substrat-prod-lake-sql → R2_LAKE_SQL_TOKEN: ${READ_GROUPS.join(', ')} — on bucket ${BUCKET} \\(jurisdiction default\\) alone`));
  assert.equal(r.out.match(/→ would/g).length, 1, r.out);
  assert.match(r.out, /→ would create token substrat-prod-lake-sql /);
  assert.doesNotMatch(r.out, /lake-catalog|-deploy|control-plane|probe/);
});

test('a real run creates that token alone, with those groups on that bucket, and writes only its key', () => {
  const r = provision({ dry: false, file: FILE });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.writes, [{ method: 'POST', path: BASE, body: { name: 'substrat-prod-lake-sql', policies: SQL_POLICIES } }]);
  assert.equal(r.file, `${FILE}R2_LAKE_SQL_TOKEN=${MINTED}\n`);
});

test('an existing token whose value the file holds is reported and left alone', () => {
  const file = `${FILE}R2_LAKE_SQL_TOKEN=held\n`;
  const existing = { id: 'sql-id', name: 'substrat-prod-lake-sql', status: 'active', policies: SQL_POLICIES };
  const r = provision({ dry: false, file, tokens: [existing], verifies: { held: 'sql-id' } });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.writes, []);
  assert.equal(r.file, file);
  assert.match(r.out, /R2_LAKE_SQL_TOKEN in .* is substrat-prod-lake-sql's value — left as it is/);
  assert.match(r.out, /nothing to change\./);
});

test('an existing token the file holds no value for is refused, not rolled', () => {
  // Drifted policies too: neither is mended in this mode.
  const existing = { id: 'sql-id', name: 'substrat-prod-lake-sql', status: 'active', policies: [] };
  const r = provision({ dry: false, file: FILE, tokens: [existing] });
  assert.equal(r.status, 1, r.out);
  assert.deepEqual(r.writes, []);
  assert.equal(r.file, FILE);
  assert.match(r.out, /differ from the declaration — left as it is/);
  assert.match(r.out, /substrat-prod-lake-sql exists, but .* holds no value for it\. It is not rolled here/);
});
