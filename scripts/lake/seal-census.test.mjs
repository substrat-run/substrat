// #3464 (K-74): the rules the lake seal census is judged by (`seal-census.mjs`). Synthetic rows only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LAKE_VISIBLE_AFTER_MS } from './pilot-judge.mjs';
import { CENSUS_FORMAT, SHAPE_PREDICATE, calibrationOf, calibrationQuery, censusOf, censusQueries, judgeCensus, sha256 } from './seal-census.mjs';

const since = '2026-12-01T00:00:00.000Z';
const cutover = '2026-12-02T00:00:00.000Z';
const until = '2026-12-03T00:00:00.000Z';
const ranAt = '2026-12-03T01:00:00.000Z';
const window = { since, cutover, until };
const sealed = { __sealed: { keyId: 'subject:s1', ciphertext: 'zz' } };
const clear = { email: 'a@example.test' };

let n = 0;
const row = (at, payload, { pii = 'contact', subject = 's1', id, tenant = 'tenant-a' } = {}) => ({
  id: id ?? `ev-${String(++n).padStart(3, '0')}`,
  tenantId: tenant,
  scopeId: 'scope-a',
  occurredAt: at,
  piiClass: pii,
  subjectId: subject,
  payload,
});
const BEFORE = '2026-12-01T12:00:00.000Z';
const AFTER = '2026-12-02T12:00:00.000Z';

/** A census of the after cohort sealed: the run every case below changes one thing of. */
const world = () => [
  row(BEFORE, clear, { id: 'ev-legacy' }), // shipped before the switch: counted, never judged
  row(BEFORE, sealed, { id: 'ev-legacy' }), // …and its redrained copy beside it
  row(AFTER, sealed),
  row(AFTER, null, { subject: null }), // classified with no subject: ships null
  row(AFTER, clear, { pii: 'none', subject: null }), // unclassified: never sealed
];

const goodCalibration = () => calibrationOf({
  method: 'fixture',
  expected: { 'fx-sealed': 'sealed', 'fx-clear': 'clear', 'fx-null': 'null' },
  sqlRows: [{ id: 'fx-sealed', shape: 'sealed' }, { id: 'fx-clear', shape: 'clear' }, { id: 'fx-null', shape: 'null' }],
});

async function exportOf(rows, over = {}) {
  const q = censusQueries(window);
  const census = censusOf(rows, window);
  return {
    format: CENSUS_FORMAT,
    window: { since, until, cutover: { at: cutover, basis: 'asserted', evidence: 'the deploy record of the switch' } },
    querySha256: await sha256(q.copies),
    distinctQuerySha256: await sha256(q.distinct),
    ranAt,
    complete: true,
    distinctComplete: true,
    rows: census.rows,
    distinctRows: census.distinctRows,
    calibration: await goodCalibration(),
    ...over,
  };
}

test('passes a calibrated, complete census whose after cohort holds no clear classified copy, and says what it does not prove', async () => {
  const v = await judgeCensus(await exportOf(world()));
  assert.equal(v.outcome, 'pass');
  assert.deepEqual(v.counts.after.classified, { sealed: 1, null: 1, clear: 0, total: 2 });
  assert.equal(v.cutover.basis, 'asserted');
  assert.match(v.reasons[0], /does not prove that every event reached the lake/);
});

test('fails on a clear classified copy committed after the cutover, even on a truncated run', async () => {
  const v = await judgeCensus(await exportOf([...world(), row(AFTER, clear)], { complete: false }));
  assert.equal(v.outcome, 'fail');
  assert.equal(v.counts.after.classified.clear, 1);
});

test('reads unproven, never pass or fail, on each thing that leaves the census unable to tell', async (t) => {
  const withClear = [...world(), row(AFTER, clear)];
  const cases = [
    ['no calibration', withClear, { calibration: undefined }, /uncalibrated: no calibration/],
    [
      'a predicate that disagrees with payloadShape',
      world(),
      { calibration: await calibrationOf({ method: 'fixture', expected: { a: 'sealed', b: 'clear' }, sqlRows: [{ id: 'a', shape: 'clear' }, { id: 'b', shape: 'clear' }] }) },
      /disagreed with payloadShape on 1 of 2 rows \(sealed→clear\)/,
    ],
    [
      'a calibration with no clear row',
      world(),
      { calibration: await calibrationOf({ method: 'one-event-tool', expected: { a: 'sealed' }, sqlRows: [{ id: 'a', shape: 'sealed' }] }) },
      /at least one sealed and one clear/,
    ],
    ['a calibration of another predicate', world(), { calibration: { ...(await goodCalibration()), predicateSha256: '0'.repeat(64) } }, /different shape predicate/],
    ['an empty after cohort', world().filter((r) => r.occurredAt === BEFORE), {}, /empty cohort proves nothing/],
    ['a copies query not marked complete', world(), { complete: false }, /copies query is not marked complete/],
    ['a window ending inside the visibility lag', world(), { ranAt: new Date(Date.parse(until) + LAKE_VISIBLE_AFTER_MS - 1).toISOString() }, /visibility lag/],
    ['counts from another query', world(), { querySha256: '0'.repeat(64) }, /not known to come from it/],
    ['a duplicated cell', world(), {}, /appears twice/, (doc) => ({ ...doc, rows: [...doc.rows, doc.rows[0]] })],
    ['a row the census cannot produce', world(), {}, /cannot have produced/, (doc) => ({ ...doc, rows: [...doc.rows, { cohort: 'after', pii: 'classified', subject: 'present', shape: 'sealed', copies: -1 }] })],
  ];
  for (const [name, rows, over, says, edit = (d) => d] of cases) {
    await t.test(name, async () => {
      const v = await judgeCensus(edit(await exportOf(rows, over)));
      assert.equal(v.outcome, 'unproven');
      assert.ok(v.reasons.some((r) => says.test(r)), v.reasons.join('\n'));
    });
  }
});

test('takes the cutover only as a person’s assertion naming its evidence', async () => {
  const doc = await exportOf(world());
  for (const cut of [{ at: cutover, basis: 'verified', evidence: 'x' }, { at: cutover, basis: 'asserted', evidence: ' ' }]) {
    const v = await judgeCensus({ ...doc, window: { ...doc.window, cutover: cut } });
    assert.equal(v.outcome, 'unproven');
    assert.match(v.reasons[0], /assert/);
  }
});

test('reports legacy plaintext as copies, and distinct events apart, with no id anywhere in the verdict', async () => {
  const rows = [...world(), row(BEFORE, clear, { id: 'ev-twice', subject: null }), row(BEFORE, clear, { id: 'ev-twice', subject: null })];
  const v = await judgeCensus(await exportOf(rows));
  assert.equal(v.outcome, 'pass'); // a clear copy committed before the cutover is never judged
  assert.deepEqual(
    { copies: v.legacyPlaintext.copies, withSubject: v.legacyPlaintext.copiesWithSubject, distinct: v.legacyPlaintext.distinctEvents },
    { copies: 3, withSubject: 1, distinct: 2 },
  );
  const out = JSON.stringify(v);
  for (const r of rows) assert.ok(!out.includes(r.id) && !out.includes(r.tenantId), `the verdict carries ${r.id}`);
  assert.ok(!out.includes('a@example.test'));
});

test('a refused, cut or foreign distinct answer drops only the distinct count, never the copies verdict', async (t) => {
  const { distinctRows, ...withoutDistinct } = await exportOf(world());
  const cases = [
    ['refused at scale, its rows removed', { ...withoutDistinct, distinctComplete: false }, /no distinctRows/],
    ['answered but not marked complete', { ...withoutDistinct, distinctRows, distinctComplete: false }, /not marked distinctComplete/],
    ['from another query', { ...withoutDistinct, distinctRows, distinctQuerySha256: '0'.repeat(64) }, /not the hash of this window’s distinct query/],
  ];
  for (const [name, doc, says] of cases) {
    await t.test(name, async () => {
      const v = await judgeCensus(doc);
      assert.equal(v.outcome, 'pass');
      assert.equal(v.legacyPlaintext.distinctEvents, null);
      assert.ok(v.notes.some((note) => says.test(note)), v.notes.join('\n'));
    });
  }
});

test('a census of one named tenant echoes that tenant and no other row’s', async () => {
  const scoped = { ...window, tenantId: 'tenant-a' };
  const rows = [...world(), row(AFTER, clear, { tenant: 'tenant-b', id: 'ev-other' })];
  const q = censusQueries(scoped);
  const census = censusOf(rows, scoped);
  const doc = {
    ...(await exportOf(world())),
    window: { since, until, tenantId: 'tenant-a', cutover: { at: cutover, basis: 'asserted', evidence: 'the deploy record' } },
    querySha256: await sha256(q.copies),
    distinctQuerySha256: await sha256(q.distinct),
    rows: census.rows,
    distinctRows: census.distinctRows,
  };
  const v = await judgeCensus(doc);
  assert.equal(v.outcome, 'pass'); // tenant-b's clear copy is outside the census asked for
  assert.equal(v.window.tenantId, 'tenant-a'); // the tenant the person named, not one a row supplied
  const out = JSON.stringify(v);
  assert.ok(!out.includes('tenant-b') && !out.includes('ev-other'));
});

test('the census queries select counts and buckets only, from literals only, in the window asked', () => {
  const q = censusQueries({ ...window, tenantId: 'tenant-a' });
  const selectList = q.copies.slice(0, q.copies.indexOf(' FROM kernel.events'));
  for (const column of ['payload', 'subject_id', 'tenant_id', ' id']) {
    assert.ok(!selectList.replace(SHAPE_PREDICATE, '').replaceAll(`CASE WHEN subject_id IS NULL`, '').includes(column), column);
  }
  assert.ok(!q.distinct.startsWith('SELECT tenant_id') && q.distinct.startsWith('SELECT cohort, pii, subject, any_clear, COUNT(*)'));
  assert.match(q.copies, /occurred_at >= '2026-12-01T00:00:00.000Z' AND occurred_at < '2026-12-03T00:00:00.000Z' AND tenant_id = 'tenant-a'/);
  // The lake's own pattern limit is 50 bytes (lint:like-pattern); both of the predicate's fit.
  for (const p of SHAPE_PREDICATE.match(/LIKE '[^']*'/g)) assert.ok(new TextEncoder().encode(p.slice(6, -1)).length <= 50, p);
  assert.equal(JSON.stringify({ __sealed: { keyId: 'subject:s-1', ciphertext: 'q+/9=' } }).split('"').length - 1, 10);
  assert.throws(() => censusQueries({ ...window, tenantId: "a' OR 1=1 --" }), /not a lake literal/);
  assert.throws(() => censusQueries({ ...window, cutover: until }), /since <= cutover < until/);
  assert.throws(() => censusQueries({ ...window, since: '2026-12-01' }), /with a zone/);
  assert.throws(() => calibrationQuery({ ids: ['a'], since, until }), /needs the tenant/);
  assert.throws(() => calibrationQuery({ tenantId: 'tenant-a', ids: Array.from({ length: 13 }, (_, i) => `x${i}`), since, until }), /1 to 12/);
  assert.match(calibrationQuery({ tenantId: 'tenant-a', ids: ['fx-1'], since, until }), /^SELECT id, CASE .* AND id IN \('fx-1'\) LIMIT 48$/);
});

// The SQL is checked on SQLite, which is a stand-in and not R2 SQL: this proves the queries compute
// the reference census on an engine that renders JSON as written, and nothing about the lake's.
let sqlite;
try {
  sqlite = await import('node:sqlite');
} catch {
  sqlite = undefined;
}
test('on a SQLite stand-in, the census and calibration queries compute what the reference census does', { skip: sqlite ? false : 'node:sqlite is not available' }, () => {
  const db = new sqlite.DatabaseSync(':memory:');
  db.exec(`ATTACH ':memory:' AS kernel`);
  db.exec('CREATE TABLE kernel.events (id TEXT, tenant_id TEXT, scope_id TEXT, occurred_at TEXT, pii_class TEXT, subject_id TEXT, payload TEXT)');
  const rows = [
    ...world(),
    row(AFTER, { __sealed: { ciphertext: 'zz', keyId: 'subject:s1' } }, { id: 'fx-reordered' }),
    row(AFTER, null, { id: 'fx-json-null' }),
    row(AFTER, { __sealed: { keyId: 'k', ciphertext: 'c' }, extra: 1 }, { id: 'fx-not-sealed' }),
    row(AFTER, { __sealed: { keyId: 'k', ciphertext: 'c' }, extra: { a: 'b' } }, { id: 'fx-starts-sealed' }),
    row(AFTER, { __sealed: { keyId: 'k', ciphertext: 'c', clear: 'exposes the original value' } }, { id: 'fx-inner-extra' }),
    row(AFTER, { __sealed: { keyId: '', ciphertext: 'c' } }, { id: 'fx-empty-key' }),
    row(AFTER, { __sealed: { keyId: 'k', ciphertext: '' } }, { id: 'fx-empty-ciphertext' }),
    row(AFTER, { __sealed: { ciphertext: 'c', keyId: '' } }, { id: 'fx-empty-reordered' }),
    row(BEFORE, clear, { tenant: 'tenant-b' }),
    row('2026-11-30T00:00:00.000Z', clear), // outside the window
  ];
  const insert = db.prepare('INSERT INTO kernel.events VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const r of rows) {
    // A JSON null is stored once as SQL NULL and once as the text `null`, the two forms an engine may hold.
    const payload = r.payload === null ? (r.id === 'fx-json-null' ? 'null' : null) : JSON.stringify(r.payload);
    insert.run(r.id, r.tenantId, r.scopeId, r.occurredAt, r.piiClass, r.subjectId, payload);
  }
  const sorted = (cells) => cells.map((c) => JSON.stringify(Object.fromEntries(Object.entries(c).sort()))).sort();
  for (const input of [window, { ...window, tenantId: 'tenant-a' }]) {
    const q = censusQueries(input);
    const ref = censusOf(rows, input);
    assert.deepEqual(sorted(db.prepare(q.copies).all().map((r) => ({ ...r }))), sorted(ref.rows));
    assert.deepEqual(sorted(db.prepare(q.distinct).all().map((r) => ({ ...r }))), sorted(ref.distinctRows));
  }
  const got = db.prepare(calibrationQuery({ tenantId: 'tenant-a', ids: ['fx-reordered', 'fx-json-null', 'fx-not-sealed', 'fx-starts-sealed'], since, until })).all();
  assert.deepEqual(Object.fromEntries(got.map((r) => [r.id, r.shape])), {
    'fx-reordered': 'sealed',
    'fx-json-null': 'null',
    'fx-not-sealed': 'clear',
    'fx-starts-sealed': 'clear', // ends `"}}` like a sealed cell, and only the quote bound tells them apart
  });
});
