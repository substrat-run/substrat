/**
 * The rules `tools/platform-host-builds.mts` holds the trusted host builds to (RFC §6.4): what a row is,
 * and what a change may do to the table against its base.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendRow, baseProblems, bundledDigest, parseRows, recordRow, type Row } from './platform-host-builds.mts';

const D = (c: string) => c.repeat(64);
const table = (...lines: string[]) => ['export const X = [', '  // platform-host-builds: rows', ...lines.map((l) => `  ${l},`), '  // platform-host-builds: end', '];'].join('\n');
const A: Row = { digest: D('a'), version: '0.1.0', state: 'trusted' };
const B: Row = { digest: D('b'), version: '0.2.0', state: 'trusted' };
const REVOKED_A: Row = { ...A, state: 'revoked', revoked: { on: '2026-12-24', reason: 'a hole in the door handle' } };
const never = () => assert.fail('nothing new, so nothing is built');

test('reads the rows between the markers, and refuses a malformed or repeated one', () => {
  assert.deepEqual(parseRows(table(JSON.stringify(A), JSON.stringify(REVOKED_A).replace(D('a'), D('c')).replace('0.1.0', '0.1.1'))).problems, []);
  for (const [bad, why] of [
    ['{"digest":"ABC","version":"0.1.0","state":"trusted"}', /sha256/],
    [JSON.stringify({ ...A, state: 'maybe' }), /state/],
    [JSON.stringify({ ...A, state: 'revoked' }), /when and why/],
    [JSON.stringify({ ...A, revoked: REVOKED_A.revoked }), /trusted row carries no revoked/],
    [JSON.stringify({ ...A, extra: 1 }), /unknown keys/],
    ['not json', /not one JSON object/],
  ] as const) {
    assert.match(parseRows(table(bad)).problems.join('\n'), why, bad);
  }
  assert.match(parseRows(table(JSON.stringify(A), JSON.stringify({ ...B, digest: A.digest }))).problems.join('\n'), /digest .* in 2 rows/);
  assert.match(parseRows('no markers').problems.join('\n'), /markers/);
});

test('against the base: rows only appended, trusted may become revoked, and a revoked build stays revoked', () => {
  assert.deepEqual(baseProblems([A, B], [REVOKED_A, B], '0.2.0', never), []);
  assert.match(baseProblems([A, B], [B], '0.2.0', never).join('\n'), /removed or moved/);
  assert.match(baseProblems([A], [{ ...A, version: '0.1.9' }], '0.2.0', never).join('\n'), /changed its version/);
  assert.match(baseProblems([REVOKED_A], [A], '0.2.0', never).join('\n'), /never trusted again/);
  assert.match(baseProblems([REVOKED_A], [{ ...REVOKED_A, revoked: { on: '2026-12-25', reason: 'another reason here' } }], '0.2.0', never).join('\n'), /revocation .* changed/);
});

test("a new row is the version this tree releases, trusted, with the digest this tree builds", () => {
  assert.deepEqual(baseProblems([A], [A, B], '0.2.0', () => D('b')), []);
  assert.match(baseProblems([A], [A, B], '0.2.0', () => D('e')).join('\n'), /this tree builds/);
  assert.match(baseProblems([A], [A, B], '0.3.0', never).join('\n'), /version this tree releases \(0\.3\.0\)/);
  assert.match(baseProblems([A], [A, { ...B, state: 'revoked', revoked: REVOKED_A.revoked }], '0.2.0', () => D('b')).join('\n'), /trusted when it is added/);
  assert.match(baseProblems([], [A, B], '0.2.0', () => D('b')).join('\n'), /2 rows were added/);
});

test('appends a row the parser reads back', () => {
  const out = appendRow(table(JSON.stringify(A)), B);
  assert.deepEqual(parseRows(out), { rows: [A, B], problems: [] });
});

// Needs `packages/platform-host/dist/module.js` built, as the checks job has it: the real bundler, twice.
test('the release step runs twice over unchanged bytes: each version is its own digest, and both are recorded', async () => {
  const build = async (version: string) => (await bundledDigest(version)).digest;
  const first = await recordRow(table(), '0.1.0', build);
  assert.ok('source' in first, JSON.stringify(first));
  const second = await recordRow(first.source, '0.1.1', build);
  assert.ok('source' in second, JSON.stringify(second));
  const { rows, problems } = parseRows(second.source);
  assert.deepEqual(problems, []);
  assert.deepEqual(rows.map((r) => [r.version, r.state]), [['0.1.0', 'trusted'], ['0.1.1', 'trusted']]);
  assert.notEqual(rows[0]!.digest, rows[1]!.digest);
  assert.ok((await bundledDigest('0.1.1')).text.startsWith('/* @substrat-run/platform-host@0.1.1 */'));
  // Run again for a version that has its row: nothing changes.
  assert.equal(((await recordRow(second.source, '0.1.1', never)) as { source: string }).source, second.source);
  // A build that did repeat a digest is reported, never written.
  assert.match(((await recordRow(second.source, '0.1.2', async () => rows[1]!.digest)) as { problems: string[] }).problems.join('\n'), /already recorded as 0\.1\.1/);
});
