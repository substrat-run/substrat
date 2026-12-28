/**
 * The memory-rounds rule can fail: figures over the limit, a steady rise, a level that does not return,
 * and a run that cannot read its scope. And it does not fail on noise at the small limit.
 */
import { describe, expect, it } from 'vitest';
import { days, idleSentence, judge, parseStat, slope, stoppedReport, stretchSlopes, type RoundFigures, type Scope } from '../load/rounds.js';
import { parseOptions, type OptionSpec } from '../load/guard.js';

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

describe('a long run', () => {
  const long = (anon: (round: number) => number, n = 32): RoundFigures[] =>
    Array.from({ length: n }, (_, i) => ({ round: i + 1, wave: scope(), closed: scope({ anonMB: anon(i + 1) }), open: 20, keptOpen: 20 }));

  it('gives each stretch its own slope, in bytes per reader per round, and only once it has three rounds', () => {
    // Flat to round 8, then 2 MB a round over 1,000 readers (2 KB each), then flat again.
    const f = long((r) => 110 + (r <= 8 ? 0 : r <= 16 ? 2 * (r - 8) : 16));
    expect(stretchSlopes(f, READERS)).toEqual([
      { from: 2, to: 8, bytesPerReaderPerRound: 0 },
      { from: 9, to: 16, bytesPerReaderPerRound: expect.closeTo(2097, -1) },
      { from: 17, to: 32, bytesPerReaderPerRound: 0 },
    ]);
    expect(stretchSlopes(long(() => 110, 8), READERS).map((x) => [x.from, x.to])).toEqual([[2, 8]]);
    expect(stretchSlopes(long(() => 110, 18), READERS).map((x) => [x.from, x.to])).toEqual([[2, 8], [9, 16]]); // 17 and 18 are two points
  });

  it('judges rounds 2-8, the whole run and the last stretch, and prints the stretch between without judging it', () => {
    // 8 MB a round over 1,000 readers (8 KB each) in rounds 9-16 alone and level again: the whole run still rises, and says so; 9-16 is not named.
    const mid = judge(long((r) => 110 + (r <= 8 ? 0 : r <= 16 ? 8 * (r - 8) : 64)), READERS);
    expect(mid).toEqual([expect.stringMatching(/over rounds 2 to 32 \(allowed 1024\); at 100000 closes a day/)]);
    // Flat early and climbing from round 17: the last stretch and the whole run both fail, and the days belong to the highest.
    const late = judge(long((r) => 110 + (r <= 16 ? 0 : 3 * (r - 16))), READERS);
    expect(late).toEqual([expect.stringMatching(/over rounds 2 to 32 \(allowed 1024\)$/), expect.stringMatching(/over rounds 17 to 32 \(allowed 1024\); at 100000 closes a day.*highest judged slope/)]);
    // With under three rounds in the last stretch (17 and 18 of 18) it is not judged; a 9-to-18 round run is judged over 2 to 18 all the same.
    expect(judge(long((r) => 110 + (r > 16 ? 50 * r : 0), 18), READERS)).toEqual([expect.stringMatching(/over rounds 2 to 18/)]);
    expect(judge(long((r) => 110 + (r > 8 ? 4 * (r - 8) : 0), 12), READERS)).toEqual([expect.stringMatching(/over rounds 2 to 12/)]);
  });

  it('judges a 32-round series that rises in every stretch: three problems, the days from the highest, a middle stretch under the limit unnamed', () => {
    // Synthetic: steps up in rounds 2-8, flat but for small noise in 9-16, a steeper climb from round 17. 500 readers.
    const anon = Array.from({ length: 32 }, (_, i) => {
      const r = i + 1;
      return 100 + (r <= 8 ? 0.6 * r : 4.8) + (r <= 16 ? 0 : 1.6 * (r - 16)) + (r > 8 && r <= 16 ? 0.02 * (r - 8) : 0);
    });
    const run = anon.map((a, i) => ({ round: i + 1, wave: scope({ peakMB: 280, maxMB: 768, highMB: 700 }), closed: scope({ peakMB: 280, maxMB: 768, highMB: 700, anonMB: a }), open: 20, keptOpen: 20 }));
    const got = judge(run, 500);
    expect(got).toHaveLength(3);
    expect(got[0]).toMatch(/over rounds 2 to 8 \(allowed 1024\)$/);
    expect(got[1]).toMatch(/over rounds 2 to 32 \(allowed 1024\)$/);
    expect(got[2]).toMatch(/over rounds 17 to 32 \(allowed 1024\); at 100000 closes a day.*would last \d+\.\d days at this, the highest judged slope/);
    // The stretch between is printed and under the limit, so no problem names it.
    expect(stretchSlopes(run, 500).find((x) => x.from === 9)!.bytesPerReaderPerRound).toBeLessThan(1024);
    expect(got.join('\n')).not.toMatch(/rounds 9 to/);
  });

  it('prints the rounds of a stopped run with their slopes, as stopped and never as a pass', () => {
    const r = stoppedReport(long((i) => 100 + i, 11), READERS, 'memory: 9% free');
    expect(r).toMatchObject({ verdict: 'stopped', why: 'memory: 9% free', roundsMeasured: 11 });
    expect(r.anonAfterCloseMB).toHaveLength(11);
    expect(r.settledAnonSlopes).toEqual([expect.stringContaining('rounds 2-8:'), expect.stringContaining('rounds 9-11:')]);
    expect(r.verdict).not.toBe('pass');
    expect(stoppedReport([], READERS, 'x').settledAnonSlopes).toEqual([]);
  });

  it('judges what must hold in every settled round, not only the first eight', () => {
    const at = (round: number, fix: (r: RoundFigures) => RoundFigures) => long(() => 110).map((r) => (r.round === round ? fix(r) : r));
    expect(judge(at(20, (r) => ({ ...r, open: 23 })), READERS)).toEqual([expect.stringContaining('23 connections open after the close in round 20')]);
    expect(judge(at(20, (r) => ({ ...r, open: undefined })), READERS)).toEqual([expect.stringContaining('open count missing in round 20')]);
    expect(judge(at(25, (r) => ({ ...r, closed: scope({ sockMB: 45 }) })), READERS)).toEqual([expect.stringContaining('settled sock memory in round 25')]);
    expect(judge(at(30, (r) => ({ ...r, closed: scope({ kernelMB: 60 }) })), READERS)).toEqual([expect.stringContaining('settled kernel memory in round 30')]);
  });

  it('takes 32 rounds and an idle time up to 600 s, and refuses beyond them', () => {
    const spec: Record<string, OptionSpec> = { rounds: { kind: 'int', min: 1, max: 32, def: 1 }, 'idle-after': { kind: 'int', min: 0, max: 600, def: 0 } };
    expect(parseOptions(['--rounds', '32', '--idle-after', '600'], spec)).toEqual({ rounds: 32, 'idle-after': 600 });
    expect(parseOptions([], spec)).toEqual({ rounds: 1, 'idle-after': 0 });
    expect(() => parseOptions(['--rounds', '33'], spec)).toThrow();
    expect(() => parseOptions(['--idle-after', '601'], spec)).toThrow();
  });

  it('says what an idle bridge held, as a report, and says so when it cannot read', () => {
    const line = idleSentence(300, scope({ anonMB: 180 }), scope({ anonMB: 178.5, sockMB: 5 }), 20, 20);
    expect(line).toContain('300 s');
    expect(line).toContain('anonymous memory -1.5 MB');
    expect(line).toContain('does not change the verdict');
    expect(idleSentence(300, undefined, scope(), 20, 20)).toContain('could not be read');
  });
});
