/**
 * The rules `tools/platform-host-builds.mts` holds the trusted host builds to (RFC §6.4): what a row is,
 * and what a change may do to the table against its base.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { appendRow, baseProblems, baseSource, bundledDigest, floorProblems, FLOORS, parseRows, recordRow, TABLE, type Row } from './platform-host-builds.mts';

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

test('a floor may rise and never fall, and is never dropped', () => {
  const at = (...v: string[]) => FLOORS.map((floor, i) => `export const ${floor} = '${v[i]}';`).join('\n');
  const now = at('0.313.0', '0.314.0');
  assert.deepEqual([floorProblems(at('0.99.0', '0.99.0'), now), floorProblems('', now)], [[], []]);
  assert.match(floorProblems(now, at('0.99.0', '0.314.0')).join('\n'), /^EGRESS_GATE_HOST_FLOOR was lowered from 0\.313\.0 to 0\.99\.0$/);
  assert.match(floorProblems(now, at('0.313.0', '0.99.0')).join('\n'), /^MOVED_APP_HOST_FLOOR was lowered from 0\.314\.0 to 0\.99\.0$/);
  assert.equal(floorProblems(now, '').length, 2);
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
  // One version is one digest, built again. That it is so on another machine too: vertical-host's pack-renderer.test.ts.
  assert.equal(await build('0.1.1'), await build('0.1.1'));
  assert.ok((await bundledDigest('0.1.1')).text.startsWith('/* @substrat-run/platform-host@0.1.1 */'));
  // Run again for a version that has its row: nothing changes.
  assert.equal(((await recordRow(second.source, '0.1.1', never)) as { source: string }).source, second.source);
  // A build that did repeat a digest is reported, never written.
  assert.match(((await recordRow(second.source, '0.1.2', async () => rows[1]!.digest)) as { problems: string[] }).problems.join('\n'), /already recorded as 0\.1\.1/);
});

test('the base is the merge-base: a row main gained after the branch left is not a row the branch removed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'phb-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.test', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (rows: Row[], message: string) => {
    mkdirSync(dirname(join(dir, TABLE)), { recursive: true });
    writeFileSync(join(dir, TABLE), table(...rows.map((r) => JSON.stringify(r))));
    git('add', '-A');
    git('commit', '-q', '-m', message);
  };
  try {
    git('init', '-q', '-b', 'main');
    commit([A], 'a');
    // A branch leaves main here, with the table as it was.
    git('branch', 'pr');
    // The release reaches main while the branch's CI runs: it adds B.
    commit([A, B], 'release');
    git('checkout', '-q', 'pr');
    const rowsAt = (ref: string) => parseRows(baseSource(ref, dir)).rows;
    // Judged against the merge-base: the branch's [A] keeps every row the base had; against main's tip it
    // would have lost B, which is what failed an unrelated PR.
    assert.deepEqual(rowsAt('main'), [A]);
    assert.deepEqual(baseProblems(rowsAt('main'), [A], '0.2.0', never), []);
    assert.match(baseProblems(parseRows(table(JSON.stringify(A), JSON.stringify(B))).rows, [A], '0.2.0', never).join('\n'), /removed or moved/, 'what the old comparison saw');
    // A branch that really removes or edits a row the merge-base had is still refused.
    assert.match(baseProblems(rowsAt('main'), [], '0.2.0', never).join('\n'), /removed or moved/);
    assert.match(baseProblems(rowsAt('main'), [{ ...A, version: '0.1.9' }], '0.2.0', never).join('\n'), /changed its version/);
    // And on a push to main, HEAD^1 is the base: the merge-base of a commit and its parent is the parent.
    git('checkout', '-q', 'main');
    assert.deepEqual(rowsAt('HEAD^1'), [A]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
