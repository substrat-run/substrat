import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APPLICATION_MAX_PAGES,
  BUILT_VERSION_WINDOW,
  PASSES_BINDING,
  PASS_APPLICATION_PREFIX,
  classifyPassApplications,
  deletePassApplications,
  readPassApplicationInventory,
  restorePassApplications,
  retiredPassApplications,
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

/** A version recorded well past the age guard, and one inside it at `NOW`. */
const NOW = Date.parse('2026-12-07T12:00:00Z');
// Old against any clock this runs under: the tool reads the real one.
const OLD = '2020-01-01T00:00:00.000Z';
const NEW = new Date(NOW - 60_000).toISOString();
/** Ten versions newer than OLD and older than a week, with no script that binds an application. */
const PADDING = Array.from({ length: BUILT_VERSION_WINDOW }, (_, i) => ({ id: `ver-z${i}`, deploymentRef: `p-${i}`, createdAt: `2021-01-0${1 + (i % 9)}T00:00:0${i}.000Z` }));

/**
 * Run tools/cleanup-orphans.mjs against a synthetic control plane and Cloudflare: `v-1` binds
 * `ns-live` and is an old version's archive script no scope lives in, so it is retired; `ns-gone` is
 * apparently orphaned; `stray` is a dispatch script with no recorded version.
 */
const runCleanup = (args, after = {}, before = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'pass-apps-'));
  const log = join(dir, 'requests.log');
  const scenario = {
    'http://cp.test/api/tenants?limit=200': { entries: [], nextCursor: null },
    'http://cp.test/api/scopes?limit=200': { entries: [], nextCursor: null },
    'http://cp.test/api/hostnames?limit=200': { entries: [], nextCursor: null },
    'http://cp.test/api/verticals?limit=200': { entries: [{ slug: 'v' }], nextCursor: null },
    'http://cp.test/api/verticals/v/versions?limit=200': {
      // Ten newer versions put `ver-1` outside the window the studio's Run reuses from.
      entries: [{ id: 'ver-1', deploymentRef: 'v-1', createdAt: OLD }, { id: 'ver-2', deploymentRef: 'v-2', createdAt: OLD }, ...PADDING],
      nextCursor: null,
    },
    'http://cp.test/api/verticals/v/channels?limit=200': { entries: [{ channel: 'prod', versionId: 'ver-z0', servingVersionId: 'ver-z0' }], nextCursor: null },
    // Read by the dispatch-script phase (#4206): unanswered, it would delete no script at all.
    'http://cp.test/api/verticals/v/environments': [],
    ...Object.fromEntries(Object.entries(whole).map(([p, b]) => [`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${p}`, b])),
    // One genuinely orphaned dispatch script, so --apply has something of its own to delete.
    [`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${BINDINGS}?per_page=1000`]: ok([{ id: 'v-1' }, { id: 'v-2' }, { id: 'stray' }]),
    [`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${BINDINGS}/stray/bindings`]: ok([]),
    [`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${BINDINGS}/stray?force=true`]: ok(null),
    [`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/containers/applications/app-ns-gone`]: ok(null),
    [`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/containers/applications/app-ns-live`]: ok(null),
    ...before,
  };
  const stub = join(dir, 'fetch-stub.mjs');
  writeFileSync(stub, `
import { appendFileSync } from 'node:fs';
const scenario = ${JSON.stringify(scenario)};
const after = ${JSON.stringify(after)};
globalThis.fetch = async (url, init = {}) => {
  appendFileSync(${JSON.stringify(log)}, (init.method ?? 'GET') + ' ' + url + '\\n');
  // A write that changes what later reads answer: what happened elsewhere while the tool ran.
  Object.assign(scenario, after[(init.method ?? 'GET') + ' ' + url] ?? {});
  const body = scenario[url];
  return body === undefined ? new Response('not found', { status: 404 }) : Response.json(body);
};
`);
  const out = execFileSync(process.execPath, ['--import', stub, join(root, 'tools/cleanup-orphans.mjs'), ...args, '--cp', 'http://cp.test'], {
    env: { PATH: process.env.PATH, HOME: dir, SUBSTRAT_SERVICE_TOKEN: 'svc', CLOUDFLARE_API_TOKEN: 'cf', CLOUDFLARE_ACCOUNT_ID: ACCOUNT },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const writes = readFileSync(log, 'utf8').trim().split('\n').filter((l) => !l.startsWith('GET '));
  return { out, writes };
};
const CF = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}`;
const SCRIPT_DELETE = `DELETE ${CF}${BINDINGS}/stray?force=true`;

test('cleanup-orphans --apply deletes no pass-box application and counts none, apparently orphaned, retired or not', () => {
  const { out, writes } = runCleanup(['--apply', '--pass-applications']);
  assert.match(out, /REPORT ONLY/);
  assert.match(out, /apparently orphaned[^\n]*: 1\n {2}- substrat-passes-ns-gone/);
  assert.match(out, /retired \(only retired version scripts bind it\): 1\n {2}- substrat-passes-ns-live/);
  assert.match(out, /deleted script stray/);
  assert.deepEqual(writes, [SCRIPT_DELETE]);
});

test('--reap-pass-applications lets --apply reap up to its level, and without --apply deletes nothing', () => {
  assert.deepEqual(runCleanup(['--reap-pass-applications', 'retired']).writes, []);
  assert.deepEqual(runCleanup(['--apply', '--reap-pass-applications', 'orphaned']).writes, [SCRIPT_DELETE, `DELETE ${CF}/containers/applications/app-ns-gone`]);
  assert.deepEqual(runCleanup(['--apply', '--reap-pass-applications', 'retired']).writes, [
    SCRIPT_DELETE,
    `DELETE ${CF}/containers/applications/app-ns-gone`,
    `DELETE ${CF}/containers/applications/app-ns-live`,
  ]);
  assert.throws(() => runCleanup(['--apply', '--reap-pass-applications', 'everything']), /takes one of orphaned, retired/);
});

test('the cleanup restores a retired application it deleted once a scope has taken its version meanwhile (#4107)', () => {
  // A preview bound `ver-1` after the cleanup read the scopes: its next read of them finds it.
  const bound = { entries: [{ id: 's-1', tenantId: 't-1', status: 'active', forkedFrom: null, expiresAt: null, servingRef: null, verticalVersionId: 'ver-1' }], nextCursor: null };
  const { out, writes } = runCleanup(['--apply', '--reap-pass-applications', 'retired'], {
    [`DELETE ${CF}/containers/applications/app-ns-live`]: { 'http://cp.test/api/scopes?limit=200': bound, [`${CF}/containers/applications`]: { success: true } },
  });
  assert.deepEqual(writes, [
    SCRIPT_DELETE,
    `DELETE ${CF}/containers/applications/app-ns-gone`,
    `DELETE ${CF}/containers/applications/app-ns-live`,
    `POST ${CF}/containers/applications`,
  ]);
  assert.match(out, /restored pass-box application substrat-passes-ns-live: a scope took its version while this ran/);
});

test("an application is retired only when every script binding it is an old version archive script no scope lives in and the studio's Run cannot reuse", () => {
  const NS = 'substrat-verticals';
  const active = (name, ...boundBy) => ({ name, id: `app-${name}`, namespaceId: `ns-${name}`, boundBy: boundBy.map((b) => (typeof b === 'string' ? { namespace: NS, script: b } : b)) });
  const input = {
    classified: {
      complete: true,
      active: [
        active('old', 'v-old'),
        active('reaped-only', 'v-reaped'),
        active('preview', 'v-preview'),
        active('served', 'v-served'),
        active('young', 'v-young'),
        active('undated', 'v-undated'),
        active('stable', 'todo'),
        active('major', 'todo_m2'),
        active('unrecorded', 'stray'),
        active('elsewhere', { namespace: 'other-env', script: 'v-old' }),
        active('mixed', 'v-old', 'v-preview'),
        active('run-serving', 'v-rs'),
        active('run-major', 'v-rm'),
        active('run-channel', 'v-rc'),
        active('run-window', 'v-rw'),
        active('run-id-window', 'v-zz'),
      ],
    },
    namespace: NS,
    verticals: [
      { slug: 'todo', servingRef: 'todo', earlierMajors: [{ ref: 'todo_m2' }] },
      { slug: 'app', servingRef: 'app', servingVersionId: 'ver-rs', earlierMajors: [{ ref: 'app_m1', versionId: 'ver-rm' }] },
    ],
    // A promote whose serve has not landed yet: the channel names a version the serving script does not run.
    channels: [{ verticalSlug: 'app', channel: 'prod', versionId: 'ver-rc', servingVersionId: 'ver-rs' }],
    versions: [
      ...[
        { id: 'ver-old', deploymentRef: 'v-old', createdAt: OLD },
        { id: 'ver-reaped', deploymentRef: 'v-reaped', createdAt: OLD },
        { id: 'ver-preview', deploymentRef: 'v-preview', createdAt: OLD },
        { id: 'ver-served', deploymentRef: 'v-served', createdAt: OLD },
        { id: 'ver-young', deploymentRef: 'v-young', createdAt: NEW },
        { id: 'ver-undated', deploymentRef: 'v-undated', createdAt: 'not a time' },
        { id: 'ver-rs', deploymentRef: 'v-rs', createdAt: OLD },
        { id: 'ver-rm', deploymentRef: 'v-rm', createdAt: OLD },
        { id: 'ver-rc', deploymentRef: 'v-rc', createdAt: OLD },
        // Recorded long before the padding, and still the newest by id, which is the order Run reads.
        { id: 'ver-zz', deploymentRef: 'v-zz', createdAt: OLD },
        ...PADDING,
      ].map((v) => ({ ...v, verticalSlug: 'app' })),
      { id: 'ver-todo', verticalSlug: 'todo', deploymentRef: 'todo', createdAt: OLD },
      // Old, and still among its vertical's newest ten.
      { id: 'ver-rw', verticalSlug: 'small', deploymentRef: 'v-rw', createdAt: OLD },
    ],
    scopes: [
      { id: 's-reaped', status: 'reaped', servingRef: null, verticalVersionId: 'ver-reaped' },
      { id: 's-preview', status: 'active', servingRef: null, verticalVersionId: 'ver-preview' },
      { id: 's-served', status: 'archived', servingRef: 'v-served', verticalVersionId: 'ver-other' },
      // Served in place: its bound version's archive script is not where it lives.
      { id: 's-todo', status: 'active', servingRef: 'todo', verticalVersionId: 'ver-old' },
    ],
    now: NOW,
  };
  const r = retiredPassApplications(input);
  assert.deepEqual(names(r.retired), ['old', 'reaped-only']);
  const why = Object.fromEntries(r.kept.map((k) => [k.name, k.reason]));
  assert.deepEqual(Object.keys(why), [
    'preview', 'served', 'young', 'undated', 'stable', 'major', 'unrecorded', 'elsewhere', 'mixed',
    'run-serving', 'run-major', 'run-channel', 'run-window', 'run-id-window',
  ]);
  assert.match(why.preview, /s-preview \(active\) runs its version ver-preview on per-version dispatch/);
  assert.match(why.served, /s-served \(archived\) is served from it/);
  assert.match(why.young, /recorded less than 168 h ago/);
  assert.match(why.undated, /carries no time it was recorded/);
  assert.match(why.stable, /is a serving script/);
  assert.match(why.major, /is a serving script/);
  assert.match(why.unrecorded, /no recorded version's archive script/);
  assert.match(why.elsewhere, /'other-env' is not the dispatch namespace this directory describes/);
  assert.match(why.mixed, /v-preview/);
  // The studio's Run binds a preview to these versions' own scripts and uploads nothing (`versionBuiltFrom`).
  assert.match(why['run-serving'], /ver-rs is app's serving version, which the studio's Run may bind a preview to/);
  assert.match(why['run-major'], /ver-rm is an earlier major's version of app/);
  assert.match(why['run-channel'], /ver-rc is the version app's prod channel names/);
  assert.match(why['run-window'], /ver-rw is one of small's newest 10 versions by id/);
  assert.match(why['run-id-window'], /ver-zz is one of app's newest 10 versions by id/);

  // A partial inventory may have missed a live binder, so it retires nothing.
  const partial = retiredPassApplications({ ...input, classified: { ...input.classified, complete: false } });
  assert.deepEqual(partial.retired, []);
  assert.match(partial.kept.find((k) => k.name === 'old').reason, /inventory is incomplete/);
  // So does a failed channel read: the versions the studio's Run may reuse are not known.
  const unread = retiredPassApplications({ ...input, channels: [], channelsGap: 'answered 503' });
  assert.deepEqual(unread.retired, []);
  assert.match(unread.kept.find((k) => k.name === 'old').reason, /channels were not read \(answered 503\)/);
});

test('the delete deletes exactly what it is handed, counts one already gone, and reports a refusal', async () => {
  const cf = cloudflare({ '/containers/applications/a-1': ok(null), '/containers/applications/a-2': 404, '/containers/applications/a-3': 500 });
  const r = await deletePassApplications({
    fetch: cf.fetch,
    account: ACCOUNT,
    token: 't',
    applications: [{ name: 'one', id: 'a-1' }, { name: 'two', id: 'a-2' }, { name: 'three', id: 'a-3' }, { name: 'four', id: null }],
  });
  assert.deepEqual(cf.calls, ['DELETE /containers/applications/a-1', 'DELETE /containers/applications/a-2', 'DELETE /containers/applications/a-3']);
  assert.deepEqual(r.map((x) => [x.name, x.ok, x.gone ?? false]), [['one', true, false], ['two', true, true], ['three', false, false], ['four', false, false]]);
  assert.match(r[2].error, /answered 500/);
  assert.match(r[3].error, /no application id/);
});

test("the window of reusable versions is the control plane's own (BUILT_VERSION_WINDOW)", () => {
  const source = readFileSync(join(root, 'packages/control-plane-api/src/built-version.ts'), 'utf8');
  assert.equal(Number(/export const BUILT_VERSION_WINDOW = (\d+);/.exec(source)?.[1]), BUILT_VERSION_WINDOW);
});

test('a later run restores an application missing while a live scope needs it, and leaves a retired one deleted (#4107)', () => {
  // An earlier run deleted `app-ns-live`; a preview bound `ver-1` and neither restore went through.
  const gone = { [`${CF}/containers/applications?page=1&per_page=100`]: ok([app('ns-gone')]), [`${CF}/containers/applications`]: ok(null) };
  const bound = { entries: [{ id: 's-1', tenantId: 't-1', status: 'active', forkedFrom: null, expiresAt: null, servingRef: null, verticalVersionId: 'ver-1' }], nextCursor: null };
  const needed = { ...gone, 'http://cp.test/api/scopes?limit=200': bound };
  const dry = runCleanup(['--reap-pass-applications', 'retired'], {}, needed);
  assert.deepEqual(dry.writes, []);
  assert.match(dry.out, /missing while a live scope needs it \(--apply restores it\): 1\n {2}- substrat-passes-ns-live — 'v-1' binds its namespace, and the scope s-1/);
  const { out, writes } = runCleanup(['--apply', '--reap-pass-applications', 'retired'], {}, needed);
  assert.deepEqual(writes, [SCRIPT_DELETE, `POST ${CF}/containers/applications`, `DELETE ${CF}/containers/applications/app-ns-gone`]);
  assert.match(out, /restored pass-box application substrat-passes-ns-live/);
  // No scope needs it: the reap stands, and no run puts it back.
  assert.deepEqual(runCleanup(['--apply', '--reap-pass-applications', 'retired'], {}, gone).writes, [SCRIPT_DELETE, `DELETE ${CF}/containers/applications/app-ns-gone`]);
});

test('a restore that conflicts counts only when the application holding the name is assigned to the namespace asked for', async () => {
  const want = { name: `${PASS_APPLICATION_PREFIX}ns-live`, namespaceId: 'ns-live' };
  const cases = [
    [[app('ns-live')], { ok: true, held: true }],
    [[{ ...app('ns-live'), durable_objects: { namespace_id: 'ns-other' } }], { ok: false, error: /assigned to namespace ns-other, not ns-live/ }],
    [[{ ...app('ns-live'), durable_objects: {} }], { ok: false, error: /assigned to no namespace/ }],
    [[app('ns-gone')], { ok: false, error: /no application of that name was found/ }],
  ];
  for (const [listed, expected] of cases) {
    const cf = cloudflare({ '/containers/applications': 409, '/containers/applications?page=1&per_page=100': ok(listed) });
    const [r] = await restorePassApplications({ fetch: cf.fetch, account: ACCOUNT, token: 't', applications: [want] });
    assert.equal(r.ok, expected.ok, JSON.stringify(listed));
    if (expected.held) assert.equal(r.held, true);
    if (expected.error) assert.match(r.error, expected.error);
  }
});
