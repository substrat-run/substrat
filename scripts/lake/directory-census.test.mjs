import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  CENSUS_PROBE_AFTER, censusComplete, censusReport, censusStateMismatch, newCensusState, runCensus,
} from './directory-census.mjs';

const CUT = '2026-11-23T10:00:00.000Z';

/** A control plane answering each data set's census from `rows`: `[{ key, missing?, unproven? }]`. */
function planeOf(rows, { cuts = {}, fail = () => null, off = [] } = {}) {
  const asked = [];
  const fetchPage = async (query) => {
    asked.push(query);
    const failed = fail(query, asked.length);
    if (failed) return failed;
    const all = rows[query.dataset] ?? [];
    const page = all.slice(query.after, query.after + query.limit);
    return {
      status: 200,
      body: {
        dataset: query.dataset,
        verdict: off.includes(query.dataset)
          ? { cut: cuts[query.dataset] ?? CUT, capturing: false, backfilledAt: null, refused: 'not-capturing' }
          : { cut: cuts[query.dataset] ?? CUT, capturing: true, backfilledAt: CUT, refused: null },
        checked: page.length,
        missing: page.filter((r) => r.missing).map((r) => ({ rowKey: r.key, at: CUT })),
        ...(query.dataset === 'admin_log'
          ? { unarchived: page.filter((r) => r.unproven).map((r) => ({ rowKey: r.key, at: CUT, reason: r.unproven })) }
          : {}),
        next: page.length ? query.after + page.length : null,
        done: page.length < query.limit,
      },
    };
  };
  return { fetchPage, asked };
}

const run = (state, datasets, plane, extra = {}) =>
  runCensus({ state, datasets, fetchPage: plane.fetchPage, save: () => {}, sleep: async () => {}, ...extra });

const keys = (n, extra = () => ({})) => Array.from({ length: n }, (_, i) => ({ key: `KEY-${i}`, ...extra(i) }));

test('every data set is walked to done at one cut, counted, and no key is kept or printed', async () => {
  const plane = planeOf(
    {
      access_log: keys(5, (i) => ({ missing: i === 1 || i === 4 })),
      admin_log: keys(3, (i) => (i ? { unproven: 'no-archive' } : {})),
    },
    { cuts: { cost_days: '2026-11-23' } },
  );
  const datasets = ['admin_log', 'access_log', 'cost_days'];
  const state = newCensusState('http://plane', null);
  await run(state, datasets, plane, { limit: 2 });

  assert.equal(censusComplete(state, datasets), true);
  assert.deepEqual([state.datasets.access_log.checked, state.datasets.access_log.missing], [5, 2]);
  assert.deepEqual(state.datasets.admin_log.unproven, { 'no-archive': 2 });
  // The probe takes the plane's window start and every page of rows is pinned to it.
  const access = plane.asked.filter((q) => q.dataset === 'access_log');
  assert.deepEqual(access.map((q) => [q.before, q.after]), [[undefined, CENSUS_PROBE_AFTER], [CUT, 0], [CUT, 2], [CUT, 4]]);
  assert.equal(state.datasets.access_log.lakeQueries, 3);
  assert.equal(state.datasets.cost_days.cut, '2026-11-23T00:00:00.000Z');
  const printed = `${censusReport(state, datasets)}\n${JSON.stringify(state)}`;
  assert.doesNotMatch(printed, /KEY-/);
  assert.match(printed, /access_log +done +yes +yes +allows +5 +2 +- +3/);
  assert.match(printed, /cost_days +done, no rows +yes +yes +allows +0 +0 +- +0/);
  assert.match(printed, /lake queries answered: 5\./);
  assert.ok(printed.includes(`counted since ${state.startedAt}`));
});

test('a bounded run goes on where it stopped, and asks nothing of a data set already done', async () => {
  const plane = planeOf({ access_log: keys(1), ops_failures: keys(5) });
  const datasets = ['access_log', 'ops_failures'];
  let kept = '';
  const state = newCensusState('http://plane', null);
  const first = await run(state, datasets, plane, { limit: 2, maxPages: 2, save: () => { kept = JSON.stringify(state); } });
  assert.equal(first.bounded, true);
  assert.equal(censusComplete(state, datasets), false);

  const resumed = JSON.parse(kept);
  const again = planeOf({ access_log: keys(1), ops_failures: keys(5) });
  await run(resumed, datasets, again, { limit: 2 });
  assert.deepEqual(again.asked.map((q) => [q.dataset, q.after, q.before]), [['ops_failures', 2, CUT], ['ops_failures', 4, CUT]]);
  assert.equal(resumed.datasets.ops_failures.lakeQueries, 3);
  assert.equal(resumed.datasets.ops_failures.checked, 5);
  assert.equal(censusComplete(resumed, datasets), true);
});

test('a data set that captures nothing is asked once, without a lake query, and counted once it captures', async () => {
  const off = planeOf({ ops_failures: keys(3, () => ({ missing: true })), access_log: keys(1) }, { off: ['ops_failures'] });
  const datasets = ['ops_failures', 'access_log'];
  const state = newCensusState('http://plane', null);
  await run(state, datasets, off);
  assert.deepEqual(off.asked.filter((q) => q.dataset === 'ops_failures').map((q) => q.after), [CENSUS_PROBE_AFTER]);
  assert.match(censusReport(state, datasets), /ops_failures +not capturing +NO +NO +not-capturing +- +- +- +0\n/);
  assert.equal(censusComplete(state, datasets), true);

  await run(state, datasets, planeOf({ ops_failures: keys(3, () => ({ missing: true })) }));
  assert.equal(state.datasets.ops_failures.missing, 3);
});

test('a capture switched off during a walk drops what was counted of it', async () => {
  const rows = { ops_failures: keys(4, () => ({ missing: true })) };
  const state = newCensusState('http://plane', null);
  await run(state, ['ops_failures'], planeOf(rows), { limit: 2, maxPages: 1 });
  assert.equal(state.datasets.ops_failures.missing, 2);
  await run(state, ['ops_failures'], planeOf(rows, { off: ['ops_failures'] }), { limit: 2 });
  assert.deepEqual([state.datasets.ops_failures.capturing, state.datasets.ops_failures.missing, state.datasets.ops_failures.pages], [false, 0, 0]);
});

test('a refused page is halved until the row at fault, that data set stops, and the next is walked', async () => {
  // The fourth row (index 3) cannot be asked for, so no page holding it is answered.
  const plane = planeOf(
    { ops_failures: keys(8), sweep_runs: keys(1) },
    {
      fail: (q) => (q.dataset === 'ops_failures' && q.after <= 3 && q.after + q.limit > 3
        ? { status: 400, body: { detail: 'a key outside the alphabet' } }
        : null),
    },
  );
  const state = newCensusState('http://plane', null);
  await run(state, ['ops_failures', 'sweep_runs'], plane, { limit: 8 });
  assert.equal(state.datasets.ops_failures.checked, 3);
  assert.match(state.datasets.ops_failures.stopped, /HTTP 400: a key outside the alphabet \(after row 3\)/);
  assert.equal(state.datasets.sweep_runs.done, true);
  assert.match(censusReport(state, ['ops_failures']), /STOPPED/);
});

test('a transient failure is asked again; one that lasts stops the data set, and the next run tries it', async () => {
  const flaky = planeOf({ access_log: keys(1) }, { fail: (_q, n) => (n < 3 ? { status: 503, body: null } : null) });
  const state = newCensusState('http://plane', null);
  await run(state, ['access_log'], flaky);
  assert.equal(state.datasets.access_log.done, true);
  // The probe three times over, then the page.
  assert.equal(flaky.asked.length, 4);

  const down = planeOf({}, { fail: () => ({ status: null, body: null }) });
  const stopped = newCensusState('http://plane', null);
  await run(stopped, ['access_log'], down, { retryDelaysMs: [1] });
  assert.match(stopped.datasets.access_log.stopped, /no answer/);
  assert.equal(down.asked.length, 2);
  await run(stopped, ['access_log'], planeOf({ access_log: keys(1) }));
  assert.equal(stopped.datasets.access_log.stopped, null);
  assert.equal(stopped.datasets.access_log.done, true);
});

test('a refused credential or a plane with no lake stops every data set, and a page that is no census stops one', async () => {
  for (const status of [401, 501]) {
    const plane = planeOf({}, { fail: () => ({ status, body: null }) });
    const result = await run(newCensusState('http://plane', null), ['access_log', 'ops_failures'], plane);
    assert.match(result.fatal, new RegExp(`HTTP ${status}`));
    assert.equal(plane.asked.length, 1);
  }
  // A single-page app's fallback answers 200 to any path.
  const html = planeOf({}, { fail: () => ({ status: 200, body: null }) });
  const state = newCensusState('http://plane', null);
  await run(state, ['access_log'], html);
  assert.match(state.datasets.access_log.stopped, /not a census page/);
});

test('progress is resumed only against the same plane and cut', () => {
  const state = newCensusState('http://plane', null);
  assert.equal(censusStateMismatch(state, 'http://plane', null), null);
  assert.match(censusStateMismatch(state, 'http://other', null), /not http:\/\/other/);
  assert.match(censusStateMismatch(state, 'http://plane', CUT), /cuts at/);
});

test('the command sends only GETs with the env file token, keeps progress, and refuses half an environment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lake-census-'));
  const plane = planeOf({ access_log: keys(2) });
  const seen = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    seen.push([req.method, url.pathname, req.headers['x-service-token']]);
    const q = Object.fromEntries(url.searchParams);
    // A plane that quotes the request back at its caller.
    if (q.dataset === 'ops_failures') {
      res.writeHead(400).end(JSON.stringify({ detail: `bad header ${req.headers['x-service-token']}` }));
      return;
    }
    const { status, body } = await plane.fetchPage({ ...q, after: Number(q.after), limit: Number(q.limit) });
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  try {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const env = join(dir, 'x.env');
    writeFileSync(env, 'SERVICE_TOKEN="not-a-real-token"\n');
    const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'directory-lake-census.mjs');
    const cli = (...args) => promisify(execFile)(process.execPath, [script, ...args]);
    const args = ['--file', env, '--cp', `http://127.0.0.1:${server.address().port}`, '--state', join(dir, 'p.json'), '--dataset', 'access_log'];

    const first = await cli(...args);
    assert.match(first.stdout, /access_log +done +yes +yes +allows +2 +0/);
    assert.doesNotMatch(first.stdout, /not-a-real-token|KEY-/);
    const get = ['GET', '/api/directory-lake/census', 'not-a-real-token'];
    assert.deepEqual(seen, [get, get]);
    // Run again: the kept progress answers, and nothing is asked.
    await cli(...args);
    assert.equal(seen.length, 2);

    await assert.rejects(cli('--cp', 'http://127.0.0.1:1'), (e) => e.code === 2 && /together or not at all/.test(e.stderr));
    await assert.rejects(cli(...args, '--before', '2026-01-01T00:00:00.000Z'), (e) => e.code === 2 && /cuts at/.test(e.stderr));
    await assert.rejects(cli(...args, '--before', new Date().toISOString()), (e) => e.code === 2 && /an hour ago/.test(e.stderr));
    assert.equal(seen.length, 2);
    await assert.rejects(cli(...args.slice(0, 4), '--state', join(dir, 'q.json'), '--dataset', 'ops_failures'),
      (e) => e.code === 1 && /bad header \[credential\]/.test(e.stdout) && !/not-a-real-token/.test(e.stdout + e.stderr));
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
