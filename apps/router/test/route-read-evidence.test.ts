/**
 * #3707: the route read model's mode and edge share, judged from the router's own datapoints over
 * a bounded window, with every reason a window cannot establish `on` kept visible.
 */
import { describe, expect, it } from 'vitest';
import {
  ROUTE_READ_EVIDENCE_GROUPS,
  routeReadEvidence,
  routeReadEvidenceQuery,
  type RouteReadEvidenceRow,
} from '../src/route-read-evidence.js';

const row = (mode: string, source: string, requests: number | string, maxInterval: number | string = 1): RouteReadEvidenceRow => ({
  mode,
  source,
  requests,
  maxInterval,
});

/** An `on` window: 60 from isolate memory, 30 from KV, 10 answered by the directory. */
const ON = [row('on', 'memory', 60), row('on', 'kv', 30), row('on', 'directory', 10)];

describe('route read evidence (#3707)', () => {
  it('establishes `on` from a window whose every routed request recorded it, with the edge and directory shares', () => {
    expect(routeReadEvidence(ON)).toEqual({
      requests: 100,
      estimated: false,
      byMode: { off: 0, compare: 0, on: 100 },
      unrecorded: 0,
      unrecognised: 0,
      recordedShare: 1,
      mode: 'on',
      on: { memory: 60, kv: 30, directory: 10, edgeShare: 0.9, directoryShare: 0.1 },
      gaps: [],
      established: true,
    });
  });

  it.each([
    ['no traffic', [], { mode: null, gaps: ['no-traffic'], recordedShare: null }],
    // A router built before #3744 still serving part of the window: `on` is what was recorded, not all there was.
    ['datapoints without a resolution', [...ON, row('', '', 25)], { mode: 'on', gaps: ['unrecorded'], recordedShare: 0.8, unrecorded: 25 }],
    ['only datapoints without a resolution', [row('', '', 40)], { mode: null, gaps: ['unrecorded'], recordedShare: 0 }],
    // `off` is answered by the directory alone, one field without the other is never written, and a mode outside the vocabulary is not one.
    [
      'pairs the router never writes',
      [...ON, row('off', 'kv', 1), row('on', '', 1), row('ON', 'kv', 1)],
      { mode: 'on', gaps: ['unrecognised'], unrecognised: 3 },
    ],
    ['a window that ran two modes', [row('off', 'directory', 50), ...ON], { mode: 'mixed', gaps: [], recordedShare: 1 }],
    ['`compare`, which the directory answers', [row('compare', 'directory', 70)], { mode: 'compare', gaps: [] }],
    [
      'an answer cut at the cap',
      [...ON, ...Array.from({ length: ROUTE_READ_EVIDENCE_GROUPS - ON.length + 1 }, (_, i) => row(`x${i}`, 'kv', 1))],
      { mode: 'on', gaps: ['unrecognised', 'saturated'] },
    ],
  ] as const)('does not establish `on` from %s', (_, rows, expected) => {
    const evidence = routeReadEvidence(rows);
    expect(evidence).toMatchObject(expected);
    expect(evidence.established).toBe(false);
  });

  it('reads counts Analytics Engine sends as strings, says a sampled window is estimated, and refuses a count that is not one', () => {
    const evidence = routeReadEvidence([row('on', 'kv', '120', '4'), row('on', 'memory', '0', '1')]);
    expect(evidence).toMatchObject({ requests: 120, estimated: true, established: true, on: { kv: 120, edgeShare: 1 } });
    expect(() => routeReadEvidence([row('on', 'kv', 'many')])).toThrow(/not a count/);
    expect(() => routeReadEvidence([row('on', 'kv', 1, null as never)])).toThrow(/not a count/);
  });

  it('writes one window bounded at both ends, at the published ordinals, with a row cap one past what it reads', () => {
    const from = new Date('2026-12-03T10:00:00Z');
    const to = new Date('2026-12-03T11:00:00Z');
    const sql = routeReadEvidenceQuery({ dataset: 'substrat_router', from, to });
    expect(sql).toContain('blob13 AS mode');
    expect(sql).toContain('blob14 AS source');
    expect(sql).toContain('sum(_sample_interval) AS requests');
    expect(sql).toContain(`timestamp >= toDateTime(${from.getTime() / 1000})`);
    expect(sql).toContain(`timestamp < toDateTime(${to.getTime() / 1000})`);
    expect(sql).toContain(`LIMIT ${ROUTE_READ_EVIDENCE_GROUPS + 1}`);

    const day = new Date('2026-12-04T10:00:00Z');
    expect(() => routeReadEvidenceQuery({ dataset: 'substrat_router', from, to: day })).not.toThrow();
    expect(() => routeReadEvidenceQuery({ dataset: 'substrat_router', from, to: new Date(day.getTime() + 1000) })).toThrow(/longer than/);
    expect(() => routeReadEvidenceQuery({ dataset: 'substrat_router', from: to, to: from })).toThrow(/end after/);
    expect(() => routeReadEvidenceQuery({ dataset: 'substrat_router', from, to: new Date(to.getTime() + 500) })).toThrow(/whole seconds/);
    expect(() => routeReadEvidenceQuery({ dataset: 'substrat_router; DROP', from, to })).toThrow(/dataset/);
  });
});
