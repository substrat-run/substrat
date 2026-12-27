/**
 * The memory-rounds rule can fail: figures over the limit, a steady rise, a level that does not return,
 * and a run that cannot read its scope. And it does not fail on noise at the small limit.
 */
import { describe, expect, it } from 'vitest';
import { days, judge, parseStat, slope, type RoundFigures, type Scope } from '../load/rounds.js';

const scope = (over: Partial<Scope> = {}): Scope => ({ peakMB: 150, currentMB: 120, maxMB: 256, highMB: 200, others: 0, anonMB: 110, sockMB: 5, kernelMB: 20, ...over });
const rounds = (anon: (round: number) => number, over: Partial<Scope> = {}, extra: (round: number) => Partial<RoundFigures> = () => ({})): RoundFigures[] =>
  Array.from({ length: 8 }, (_, i) => ({ round: i + 1, wave: scope(over), closed: scope({ ...over, anonMB: anon(i + 1) }), open: 20, keptOpen: 20, ...extra(i + 1) }));
const READERS = 1000;

describe('the memory-rounds verdict', () => {
  it('passes a level run, and noise at the small limit that a two-point rule would fail', () => {
    expect(judge(rounds(() => 110), READERS)).toEqual([]);
    // +-2.6 MB at round 4 and round 8 and no leak: comparing those two points would call it a rise.
    expect(judge(rounds((r) => 110 + (r === 4 ? -2.6 : r === 8 ? 2.6 : 0)), READERS)).toEqual([]);
    expect(judge(rounds((r) => 110 + (r % 2 ? 1.5 : -1.5)), READERS)).toEqual([]);
  });

  it('fails a steady leak, also when rounds 4 and 8 happen to read level', () => {
    const leak = judge(rounds((r) => 110 + 2 * r), READERS); // 2 MB a round over 1,000 readers: 2 KB each
    expect(leak).toEqual([expect.stringContaining('bytes per reader per round')]);
    expect(leak[0]).toMatch(/days/);
    // An 8 MB-a-round leak with round 4 reading high and round 8 low is still a slope.
    expect(judge(rounds((r) => 110 + 8 * r + (r === 4 ? 12 : r === 8 ? -12 : 0)), READERS)).toHaveLength(1);
  });

  it('fails a peak over MemoryHigh, not only over MemoryMax', () => {
    expect(judge(rounds(() => 110, { peakMB: 200 }), READERS)).toEqual([]);
    expect(judge(rounds(() => 110, { peakMB: 201 }), READERS)).toEqual([expect.stringContaining('over MemoryHigh 200 MB')]);
  });

  it('fails socket and kernel memory that does not return, and connections left open', () => {
    expect(judge(rounds(() => 110, {}, (r) => ({ closed: scope({ sockMB: r > 4 ? 12 : 5 }) })), READERS)).toEqual(expect.arrayContaining([expect.stringContaining('settled sock memory in round 5')]));
    // A node that did not answer /health after the close is no evidence it was clean: the round is a problem, not a pass.
    expect(judge(rounds(() => 110, {}, (r) => ({ open: r === 6 ? undefined : 20 })), READERS)).toEqual([expect.stringContaining('open count missing in round 6')]);
    expect(judge(rounds(() => 110, {}, (r) => ({ open: r === 6 ? 25 : 20 })), READERS)).toEqual([expect.stringContaining('25 connections open after the close in round 6')]);
  });

  it('cannot pass without a readable scope, its limits, eight rounds, or a scope holding the bridge alone', () => {
    expect(judge(rounds(() => 110, { maxMB: null }), READERS)).toEqual([expect.stringContaining('no MemoryMax or no MemoryHigh')]);
    expect(judge(rounds(() => 110, { highMB: null }), READERS)).toEqual([expect.stringContaining('no MemoryMax or no MemoryHigh')]);
    expect(judge(rounds(() => 110).slice(0, 5), READERS)).toEqual([expect.stringContaining('cannot judge')]);
    expect(judge(rounds(() => 110).map((r, i) => (i === 3 ? { ...r, closed: undefined } : r)), READERS)).toEqual([expect.stringContaining('cannot judge')]);
    expect(judge(rounds(() => 110, { others: 3 }), READERS)).toEqual([expect.stringContaining('holds processes other than workerd')]);
  });

  it('reads memory.stat, fits a slope, and says what a slope means in days', () => {
    expect(parseStat('anon 1048576\nfile 5\nsock 2097152\nkernel 3145728\nbad line\n')).toMatchObject({ anon: 1048576, sock: 2097152, kernel: 3145728 });
    expect(slope([1, 2, 3, 4], [10, 12, 14, 16])).toBeCloseTo(2);
    expect(days(0, 50)).toBe(Infinity);
    expect(days(1024, 50)).toBeCloseTo((50 * 1048576) / (1024 * 100_000));
  });
});
