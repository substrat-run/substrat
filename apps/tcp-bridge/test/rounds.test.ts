/**
 * The memory-rounds rule can fail: figures over the limit, a steady rise, and a run that cannot read its scope.
 */
import { describe, expect, it } from 'vitest';
import { judge, parseStat, type RoundFigures, type Scope } from '../load/rounds.js';

const scope = (over: Partial<Scope> = {}): Scope => ({ peakMB: 500, currentMB: 400, maxMB: 768, anonMB: 380, sockMB: 5, kernelMB: 20, ...over });
const rounds = (anon: (round: number) => number, over: Partial<Scope> = {}): RoundFigures[] =>
  Array.from({ length: 8 }, (_, i) => ({ round: i + 1, wave: scope(over), closed: scope({ ...over, anonMB: anon(i + 1) }) }));

describe('the memory-rounds verdict', () => {
  it('passes a level run well under MemoryMax', () => {
    expect(judge(rounds(() => 380))).toEqual([]);
    expect(judge(rounds((r) => 380 + (r % 2)))).toEqual([]); // noise of a megabyte
  });

  it('fails a peak over 85 % of MemoryMax, at the edge and past it', () => {
    expect(judge(rounds(() => 380, { peakMB: 652 }))).toEqual([]); // 85 % of 768 is 652.8
    expect(judge(rounds(() => 380, { peakMB: 660 }))).toEqual([expect.stringContaining('memory.peak 660 MB')]);
    expect(judge(rounds(() => 380, { peakMB: 800 }))).toHaveLength(1);
  });

  it('fails a steady rise from round 4 to round 8, and not a level that is merely high', () => {
    expect(judge(rounds((r) => 380 + 6 * r))).toEqual([expect.stringContaining('rose 24 MB')]);
    expect(judge(rounds((r) => 380 + 3 * r))).toEqual([]); // 12 MB over four rounds, under 2 % of 768
    expect(judge(rounds(() => 600))).toEqual([]); // high but level: the peak rule is what judges it
  });

  it('cannot pass without a readable scope, a MemoryMax, or eight rounds', () => {
    expect(judge(rounds(() => 380, { maxMB: null }))).toEqual([expect.stringContaining('no MemoryMax')]);
    expect(judge(rounds(() => 380).slice(0, 5))).toEqual([expect.stringContaining('cannot judge')]);
    expect(judge(rounds(() => 380).map((r, i) => (i === 3 ? { ...r, closed: undefined } : r)))).toEqual([expect.stringContaining('cannot judge')]);
  });

  it('reads memory.stat', () => {
    expect(parseStat('anon 1048576\nfile 5\nsock 2097152\nkernel 3145728\nbad line\n')).toMatchObject({ anon: 1048576, sock: 2097152, kernel: 3145728 });
  });
});
