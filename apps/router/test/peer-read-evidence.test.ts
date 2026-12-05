/**
 * K-72 follow-up: `PEER_READ_MODEL=compare`'s lines judged for parity with the directory. The judge
 * the owner runs over production's export; the workerd suite (adapter-cloudflare's
 * `peer-read-model.test.ts`) runs it over a staged timeline.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PEER_READ_EVIDENCE_BOUND_MS,
  PEER_REVOCATION_ESTIMATE_MS,
  peerComparisonsIn,
  peerReadEvidence,
  renderPeerReadEvidence,
  type PeerReadModelComparison,
} from '@substrat-run/adapter-cloudflare/routing';

const key = { tenantId: 'T', callerScopeId: 'C', callerVertical: 'acme/board-room', vertical: 'acme/crm' };
type Decision = PeerReadModelComparison['directory'];
const dispatch = (scopeId = 'S1', depth = 1): Decision => ({
  outcome: 'dispatch', tenantId: 'T', scopeId, vertical: 'acme/crm', callerTenantSlug: 'acme', deploymentRef: 'crm',
  outboundHosts: [], calls: [], depth, environment: null,
});
const refused: Decision = { outcome: 'refused', code: 'forbidden', message: 'suspended' };
const T0 = Date.parse('2026-12-01T00:00:00.000Z');

/** One line `compare` writes, `s` seconds into the window. */
const line = (
  s: number,
  outcome: PeerReadModelComparison['outcome'],
  path: PeerReadModelComparison['path'],
  directory: PeerReadModelComparison['directory'] = dispatch(),
  readModel: PeerReadModelComparison['readModel'] = outcome === 'agree' || outcome === 'mismatch' ? dispatch() : undefined,
): PeerReadModelComparison => ({ key, outcome, path, at: new Date(T0 + s * 1000).toISOString(), directory, readModel });

const BOTH = [line(0, 'miss', 'kv'), line(1, 'agree', 'kv'), line(2, 'agree', 'memory')];

describe('peer read evidence (K-72)', () => {
  it('is parity only when something was compared on both paths and nothing failed', () => {
    expect(peerReadEvidence({ comparisons: BOTH })).toMatchObject({
      comparisons: 3, keys: 1, answered: { memory: 1, kv: 1 }, gaps: [], parity: true,
    });
    const cases: Array<[PeerReadModelComparison[], string[]]> = [
      [[], ['no-comparisons', 'no-warm', 'no-cold']],
      [[line(0, 'agree', 'kv')], ['no-warm']],
      [[line(0, 'agree', 'memory')], ['no-cold']],
      // Only misses: the directory answered every call, so the read model was never exercised.
      [[line(0, 'miss', 'kv'), line(1, 'miss', 'kv')], ['no-warm', 'no-cold']],
      [[...BOTH, line(3, 'error', 'kv')], ['error']],
    ];
    for (const [comparisons, gaps] of cases) expect(peerReadEvidence({ comparisons }).gaps).toEqual(gaps);
  });

  it('a key wrong past the bound after its answer changed fails; a read-model refusal fails at any age', () => {
    const bound = PEER_READ_EVIDENCE_BOUND_MS / 1000;
    // Revoked at 10 s. A cold isolate agrees at once; a warm one stays wrong. Measured from the
    // directory's first refusal, so the cold agreement in between does not end the run.
    const revoked = (lastStale: number) => [
      ...BOTH,
      line(10, 'mismatch', 'memory', refused),
      line(11, 'agree', 'kv', refused, undefined),
      line(lastStale, 'mismatch', 'memory', refused),
      line(lastStale + 1, 'agree', 'kv', refused, undefined),
    ];
    const within = peerReadEvidence({ comparisons: revoked(10 + bound) });
    expect(within.runs).toEqual([
      expect.objectContaining({ kind: 'revocation', spanMs: PEER_READ_EVIDENCE_BOUND_MS, comparisons: 2, converged: true }),
    ]);
    expect(within.parity).toBe(true);
    expect(peerReadEvidence({ comparisons: revoked(11 + bound) }).gaps).toEqual(['persistent-mismatch']);

    const wrong = peerReadEvidence({ comparisons: [...BOTH, line(3, 'mismatch', 'kv', dispatch(), refused)] });
    expect(wrong.runs).toEqual([expect.objectContaining({ kind: 'model-refused', spanMs: 3000, converged: false })]);
    expect(wrong.gaps).toEqual(['model-refused']);
    expect(peerReadEvidence({ comparisons: [...BOTH, line(3, 'mismatch', 'memory', dispatch('S2'))] }).seen).toEqual({
      revocations: 0, changes: 1, grants: 0,
    });

    // The caller calls from its own request (depth 1) and from a peer call (depth 2) by turns. Depth
    // is the caller's, not the directory's answer, so it neither splits the run nor counts as a change.
    const promoted = (s: number, depth: number) => line(s, 'mismatch', 'memory', dispatch('S2', depth), dispatch('S1', depth));
    const alternating = peerReadEvidence({
      comparisons: [...BOTH, ...[10, 100, 200, 10 + bound + 1].map((s, i) => promoted(s, 1 + (i % 2)))],
    });
    expect(alternating.seen.changes).toBe(1);
    expect(alternating.runs).toEqual([expect.objectContaining({ kind: 'change', comparisons: 4, spanMs: (bound + 1) * 1000 })]);
    expect(alternating.gaps).toEqual(['persistent-mismatch']);
  });

  it('reads out each revocation from the first call that saw it: stale at least until its last mismatch, right on KV by its first agreeing cold read', () => {
    const estimate = PEER_REVOCATION_ESTIMATE_MS / 1000;
    const bound = PEER_READ_EVIDENCE_BOUND_MS / 1000;
    expect(estimate).toBe(240);
    // Each revocation is first seen at `at` and restored 1,000 s later, so the next one starts clean.
    const revocation = (at: number, stale: number | null, coldAgree: number | null) => [
      ...(stale === null ? [] : [line(at, 'mismatch', 'memory', refused)]),
      ...(stale !== null && stale > 0 ? [line(at + stale, 'mismatch', 'memory', refused)] : []),
      ...(coldAgree === null ? [] : [line(at + coldAgree, 'agree', 'kv', refused, undefined)]),
      line(at + 1_000, 'miss', 'kv'),
    ];
    const e = peerReadEvidence({
      comparisons: [
        ...BOTH,
        ...revocation(10, 0, 1), // the todo ↔ notes shape: one warm mismatch, the next cold read agrees
        ...revocation(2_000, 200, 230), // within the estimate
        ...revocation(4_000, 270, 280), // past the estimate, within the bound
        ...revocation(6_000, 0, 400), // wrong once, then no cold read until 400 s: right on KV not shown within the bound
        ...revocation(8_000, 310, 320), // wrong past the bound
        ...revocation(10_000, 50, null), // no cold read while it held
        // Never seen wrong: the first call after the change was already a cold read that agreed. The
        // change came at an unknown time before it, so nothing shows the delay at all.
        ...revocation(12_000, null, 0),
      ],
    });
    expect(e.seen.revocations).toBe(7);
    expect(e.revocations.map((r) => [r.at, r.staleMs / 1000, r.coldAgreeMs === null ? null : r.coldAgreeMs / 1000, r.verdict])).toEqual([
      [new Date(T0 + 10_000).toISOString(), 0, 1, 'within-estimate'],
      [new Date(T0 + 2_000_000).toISOString(), 200, 230, 'within-estimate'],
      [new Date(T0 + 4_000_000).toISOString(), 270, 280, 'within-bound'],
      [new Date(T0 + 6_000_000).toISOString(), 0, 400, 'not-established'],
      [new Date(T0 + 8_000_000).toISOString(), 310, 320, 'over-bound'],
      [new Date(T0 + 10_000_000).toISOString(), 50, null, 'not-established'],
      [new Date(T0 + 12_000_000).toISOString(), 0, 0, 'not-established'],
    ]);
    expect(e.revocations.every((r) => r.key === 'T/C/acme/board-room/acme/crm')).toBe(true);
    // The readout informs; parity is still decided by the runs (the 310 s one is over the bound).
    expect(e.gaps).toEqual(['persistent-mismatch']);
    const report = renderPeerReadEvidence(e);
    expect(report).toContain(`revocations (estimate ${estimate} s, bound ${bound} s):`);
    expect(report).toMatch(/within-estimate\s+stale ≥\s+0\.0 s, KV right by\s+1\.0 s/);
    expect(report).toMatch(/not-established\s+stale ≥\s+50\.0 s, KV right by\s+- {2}/);
  });

  it('reads the lines out of a tail export and a Workers Logs export once each, and counts the ones it cannot judge', () => {
    const [a, b] = BOTH.map((c) => ({ router: 'peer-read-model', ...c }));
    const tail = { logs: [{ message: [JSON.stringify(a)], level: 'log' }], eventTimestamp: T0 };
    // An event carrying the same line parsed and as text is one comparison.
    const workersLogs = { events: { events: [{ source: b, $metadata: { message: JSON.stringify(b) } }] } };
    const old = { router: 'peer-read-model', key, outcome: 'mismatch', directory: refused, readModel: dispatch() };
    const odd = { router: 'peer-read-model', key, outcome: 'agree', path: 'disk', at: 'x', directory: refused };
    const read = peerComparisonsIn([tail, workersLogs, old, odd, { router: 'route-read-model' }, 'peer-read-model is on']);
    expect(read).toEqual({ comparisons: [a, b], unrecorded: 1, unrecognised: 1 });
    expect(peerReadEvidence(read).gaps).toEqual(['no-warm', 'unrecorded', 'unrecognised']);
  });

  it('the script prints the report and exits 0 on parity, 1 without it, 2 on input that is not JSON', () => {
    const script = fileURLToPath(new URL('../scripts/peer-read-evidence.mjs', import.meta.url).href);
    const run = (input: string) => spawnSync(process.execPath, [script], { input, encoding: 'utf8' });
    // Pretty-printed values one after another, as a tail export writes them.
    const ok = run(BOTH.map((c) => JSON.stringify({ router: 'peer-read-model', ...c }, null, 2)).join('\n'));
    expect([ok.status, ok.stdout.split('\n')[0]]).toEqual([0, 'PEER_READ_MODEL parity: PARITY']);
    const none = run('[]');
    expect([none.status, none.stdout]).toEqual([1, expect.stringContaining('no-comparisons: nothing was compared')]);
    expect(run('not json').status).toBe(2);
  });
});
