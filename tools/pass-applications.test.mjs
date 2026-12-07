import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APPLICATION_MAX_PAGES,
  PASSES_BINDING,
  PASS_APPLICATION_PREFIX,
  classifyPassApplications,
  readPassApplicationInventory,
} from './pass-applications.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ACCOUNT = 'acct-test';
const app = (namespaceId, extra = {}) => ({ id: `app-${namespaceId}`, name: `${PASS_APPLICATION_PREFIX}${namespaceId}`, durable_objects: { namespace_id: namespaceId }, ...extra });

/** One dispatch namespace, two scripts: `v-1` binds `ns-live`, `v-2` binds nothing. */
const world = (over = {}) => ({
  account: ACCOUNT,
  applications: { complete: true, entries: [app('ns-live'), app('ns-gone'), { id: 'x', name: 'someone-elses-app', durable_objects: { namespace_id: 'ns-x' } }] },
  dispatchNamespaces: { complete: true, entries: ['substrat-verticals'] },
  scripts: [{ namespace: 'substrat-verticals', complete: true, scripts: ['v-1', 'v-2'] }],
  bindings: [
    { namespace: 'substrat-verticals', script: 'v-1', ok: true, passesNamespaceId: 'ns-live' },
    { namespace: 'substrat-verticals', script: 'v-2', ok: true, passesNamespaceId: null },
  ],
  ...over,
});
const names = (rows) => rows.map((r) => r.name);

test('a bound application is active, an unbound one with every inventory whole is apparently orphaned, another name is ignored', () => {
  const r = classifyPassApplications(world());
  assert.equal(r.complete, true);
  assert.deepEqual(r.active.map((a) => [a.name, a.boundBy]), [['substrat-passes-ns-live', [{ namespace: 'substrat-verticals', script: 'v-1' }]]]);
  assert.deepEqual(names(r.orphaned), ['substrat-passes-ns-gone']);
  assert.deepEqual(r.unknown, []);
});

test('no gap in any inventory is ever read as an absence', () => {
  const cases = {
    'a partial application list': { applications: { ...world().applications, complete: false, gap: 'still going' } },
    'a partial dispatch namespace list': { dispatchNamespaces: { complete: false, gap: 'partial', entries: ['substrat-verticals'] } },
    'a dispatch namespace whose scripts were not read': { dispatchNamespaces: { complete: true, entries: ['substrat-verticals', 'other-env'] } },
    'a partial script list': { scripts: [{ namespace: 'substrat-verticals', complete: false, gap: 'partial', scripts: ['v-1', 'v-2'] }] },
    'a script whose bindings failed': { bindings: [world().bindings[0], { namespace: 'substrat-verticals', script: 'v-2', ok: false, gap: 'answered 500' }] },
    'a script whose bindings were never read': { bindings: [world().bindings[0]] },
  };
  for (const [what, over] of Object.entries(cases)) {
    const r = classifyPassApplications(world(over));
    assert.equal(r.complete, false, what);
    assert.deepEqual(r.orphaned, [], what);
    assert.deepEqual(names(r.unknown), ['substrat-passes-ns-gone'], what);
    // What was read still decides what is bound.
    assert.deepEqual(names(r.active), ['substrat-passes-ns-live'], what);
  }
});

test('ownership not established by namespace ID and account is unknown, even with every inventory whole', () => {
  const r = classifyPassApplications(world({
    applications: {
      complete: true,
      entries: [
        { id: 'a', name: 'substrat-passes-ns-a', durable_objects: { namespace_id: 'ns-other' } },
        { id: 'b', name: 'substrat-passes-ns-b' },
        app('ns-c', { account_id: 'acct-elsewhere' }),
      ],
    },
  }));
  assert.equal(r.complete, true);
  assert.deepEqual(r.orphaned, []);
  assert.deepEqual(r.unknown.map((u) => [u.name, u.reason]), [
    ['substrat-passes-ns-a', 'its name is not the one the uploader gives namespace ns-other, so it may not be the platform\'s'],
    ['substrat-passes-ns-b', 'it names no Durable Object namespace'],
    ['substrat-passes-ns-c', `it carries account acct-elsewhere, not the account read (${ACCOUNT})`],
  ]);
});

/** A synthetic Cloudflare API: `routes` maps a path (after the account) to a body or a status. */
const cloudflare = (routes) => {
  const calls = [];
  const fetch = async (url, init) => {
    const path = url.replace(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}`, '');
    calls.push(`${init.method} ${path}`);
    const route = typeof routes === 'function' ? routes(path) : routes[path];
    if (route === undefined) return new Response('not found', { status: 404 });
    if (typeof route === 'number') return new Response('refused', { status: route });
    return Response.json(route);
  };
  return { fetch, calls };
};
const ok = (result, extra = {}) => ({ success: true, result, ...extra });
const BINDINGS = '/workers/dispatch/namespaces/substrat-verticals/scripts';
const whole = {
  '/containers/applications?page=1&per_page=100': ok([app('ns-live'), app('ns-gone')]),
  '/workers/dispatch/namespaces?per_page=1000': ok([{ namespace_name: 'substrat-verticals' }]),
  [`${BINDINGS}?per_page=1000`]: ok([{ id: 'v-1' }, { id: 'v-2' }]),
  [`${BINDINGS}/v-1/bindings`]: ok([{ name: PASSES_BINDING, type: 'durable_object_namespace', namespace_id: 'ns-live' }]),
  [`${BINDINGS}/v-2/bindings`]: ok([{ name: 'SCOPE', type: 'durable_object_namespace', namespace_id: 'ns-scope' }]),
};

test('the reader reads every inventory with GETs only, and a whole account classifies', async () => {
  const cf = cloudflare(whole);
  const r = classifyPassApplications(await readPassApplicationInventory({ fetch: cf.fetch, account: ACCOUNT, token: 't' }));
  assert.ok(cf.calls.every((c) => c.startsWith('GET ')), cf.calls.join('\n'));
  assert.equal(r.complete, true);
  assert.deepEqual(names(r.active), ['substrat-passes-ns-live']);
  assert.deepEqual(names(r.orphaned), ['substrat-passes-ns-gone']);
});

test('a refused read, a failed binding read and an endless application list are gaps, never empty answers', async () => {
  const refused = await readPassApplicationInventory({ fetch: cloudflare({ ...whole, '/containers/applications?page=1&per_page=100': 403 }).fetch, account: ACCOUNT, token: 't' });
  assert.equal(refused.applications.complete, false);
  assert.match(refused.applications.gap, /answered 403/);

  const failed = classifyPassApplications(await readPassApplicationInventory({ fetch: cloudflare({ ...whole, [`${BINDINGS}/v-2/bindings`]: 500 }).fetch, account: ACCOUNT, token: 't' }));
  assert.deepEqual(failed.orphaned, []);
  assert.deepEqual(names(failed.unknown), ['substrat-passes-ns-gone']);

  const page = Array.from({ length: 100 }, (_, i) => app(`ns-${i}`));
  const endless = cloudflare((path) => (path.startsWith('/containers/applications?') ? ok(page) : whole[path]));
  const r = await readPassApplicationInventory({ fetch: endless.fetch, account: ACCOUNT, token: 't' });
  assert.equal(r.applications.complete, false);
  assert.equal(endless.calls.filter((c) => c.includes('/containers/')).length, APPLICATION_MAX_PAGES);
});

test('the prefix and binding name are the uploader\'s and the manifest\'s', () => {
  const wfp = readFileSync(join(root, 'packages/control-plane-api/src/wfp.ts'), 'utf8');
  const manifest = readFileSync(join(root, 'packages/contracts/src/manifest.ts'), 'utf8');
  assert.ok(wfp.includes(`return \`${PASS_APPLICATION_PREFIX}\${namespaceId}\`;`), 'passBoxApplicationName moved');
  assert.ok(manifest.includes(`export const PLATFORM_PASSES_BINDING = '${PASSES_BINDING}';`), 'PLATFORM_PASSES_BINDING moved');
});

test('cleanup-orphans --apply deletes no pass-box application and counts none, apparently orphaned or not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pass-apps-'));
  const log = join(dir, 'requests.log');
  const scenario = {
    'http://cp.test/api/tenants?limit=200': { entries: [], nextCursor: null },
    'http://cp.test/api/scopes?limit=200': { entries: [], nextCursor: null },
    'http://cp.test/api/hostnames?limit=200': { entries: [], nextCursor: null },
    'http://cp.test/api/verticals?limit=200': { entries: [{ slug: 'v' }], nextCursor: null },
    'http://cp.test/api/verticals/v/versions?limit=200': { entries: [{ deploymentRef: 'v-1' }, { deploymentRef: 'v-2' }], nextCursor: null },
    ...Object.fromEntries(Object.entries(whole).map(([p, b]) => [`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${p}`, b])),
    // One genuinely orphaned dispatch script, so --apply has something of its own to delete.
    [`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${BINDINGS}?per_page=1000`]: ok([{ id: 'v-1' }, { id: 'v-2' }, { id: 'stray' }]),
    [`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${BINDINGS}/stray/bindings`]: ok([]),
    [`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${BINDINGS}/stray?force=true`]: ok(null),
  };
  const stub = join(dir, 'fetch-stub.mjs');
  writeFileSync(stub, `
import { appendFileSync } from 'node:fs';
const scenario = ${JSON.stringify(scenario)};
globalThis.fetch = async (url, init = {}) => {
  appendFileSync(${JSON.stringify(log)}, (init.method ?? 'GET') + ' ' + url + '\\n');
  const body = scenario[url];
  return body === undefined ? new Response('not found', { status: 404 }) : Response.json(body);
};
`);
  const out = execFileSync(process.execPath, ['--import', stub, join(root, 'tools/cleanup-orphans.mjs'), '--apply', '--pass-applications', '--cp', 'http://cp.test'], {
    env: { PATH: process.env.PATH, HOME: dir, SUBSTRAT_SERVICE_TOKEN: 'svc', CLOUDFLARE_API_TOKEN: 'cf', CLOUDFLARE_ACCOUNT_ID: ACCOUNT },
    encoding: 'utf8',
  });
  assert.match(out, /apparently orphaned[^\n]*: 1\n {2}- substrat-passes-ns-gone/);
  assert.match(out, /deleted script stray/);
  const writes = readFileSync(log, 'utf8').trim().split('\n').filter((l) => !l.startsWith('GET '));
  assert.deepEqual(writes, [`DELETE https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${BINDINGS}/stray?force=true`]);
});
