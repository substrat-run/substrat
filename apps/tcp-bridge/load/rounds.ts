/**
 * What a memory-rounds run on a node is judged by: the figures of the bridge's own cgroup (the scope
 * it was started in), each round, and a rule that can fail. The reading is Linux cgroup v2 only; on a
 * machine without it the run records `unreadable` and can never pass (a brake never reads as off).
 */
import { readFileSync } from 'node:fs';

const MB = 1048576;

export interface Scope {
  /** memory.peak since the scope started, MB. */
  peakMB: number;
  currentMB: number;
  /** memory.max and memory.high, MB; null when the scope has none. */
  maxMB: number | null;
  highMB: number | null;
  /** The processes in the scope that are not workerd: the scope must hold the bridge alone. */
  others: number;
  anonMB: number;
  sockMB: number;
  kernelMB: number;
}

/** The numbers of a cgroup v2 `memory.stat` file, by key. */
export function parseStat(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of text.split('\n')) {
    const m = /^(\w+) (\d+)$/.exec(l.trim());
    if (m) out[m[1]!] = Number(m[2]);
  }
  return out;
}

/** The cgroup directory of a process under cgroup v2, or undefined. */
export function scopeDir(pid: number): string | undefined {
  try {
    const m = /^0::(.*)$/m.exec(readFileSync(`/proc/${pid}/cgroup`, 'utf8'));
    return m ? `/sys/fs/cgroup${m[1]}` : undefined;
  } catch {
    return undefined;
  }
}

/** The scope's memory figures, or undefined if any cannot be read: memory.peak needs Linux 5.19. */
export function readScope(pid: number): Scope | undefined {
  const dir = scopeDir(pid);
  if (!dir) return undefined;
  try {
    const num = (f: string) => Number(readFileSync(`${dir}/${f}`, 'utf8').trim());
    const max = readFileSync(`${dir}/memory.max`, 'utf8').trim();
    const high = readFileSync(`${dir}/memory.high`, 'utf8').trim();
    const others = readFileSync(`${dir}/cgroup.procs`, 'utf8')
      .split('\n')
      .filter(Boolean)
      .filter((p) => {
        try {
          return readFileSync(`/proc/${p}/comm`, 'utf8').trim() !== 'workerd';
        } catch {
          return false; // gone since it was listed
        }
      }).length;
    const st = parseStat(readFileSync(`${dir}/memory.stat`, 'utf8'));
    const r = (n: number | undefined) => Math.round(((n ?? NaN) / MB) * 10) / 10;
    const s: Scope = { peakMB: r(num('memory.peak')), currentMB: r(num('memory.current')), maxMB: max === 'max' ? null : r(Number(max)), highMB: high === 'max' ? null : r(Number(high)), others, anonMB: r(st.anon), sockMB: r(st.sock), kernelMB: r(st.kernel) };
    return Object.values(s).some((v) => typeof v === 'number' && Number.isNaN(v)) ? undefined : s;
  } catch {
    return undefined;
  }
}

export interface RoundFigures {
  round: number;
  /** After the wave: the peak so far, and the memory held with the readers open. */
  wave?: Scope;
  /** After everything is closed and the node has settled. */
  closed?: Scope;
  /** Connections the bridge counts open after the close (undefined: /health did not answer, which `judge` reports), and how many the run keeps open on purpose. */
  open?: number;
  keptOpen?: number;
}

export const RULE = {
  /** The first and last round of the slope: round 1 is the allocator warming up. */
  from: 2,
  to: 8,
  /** Allowed rise of settled anonymous memory, bytes per reader per round. A leak of one kilobyte a connection is what one closed connection must not keep. */
  bytesPerReaderPerRound: 1024,
  /** Settled socket and kernel memory may differ from round 2 by this much, MB: allocator and buffer noise, not a connection kept. */
  settledMB: 4,
  /** Closed connections a day expected on a node, for what a slope means in days (an assumption, stated where it is printed). */
  closesPerDay: 100_000,
};

/** Least-squares slope of y over x. */
export function slope(xs: number[], ys: number[]): number {
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i]! - mx) * (ys[i]! - my);
    den += (xs[i]! - mx) ** 2;
  }
  return den === 0 ? 0 : num / den;
}

/** The last stretch of a long run starts here: `judge` holds it to the limit beside rounds 2 to 8 and the whole run. */
export const LAST_STRETCH_FROM = 17;

/** The stretches of a long run whose settled-memory slopes are printed (`stretchSlopes`). `judge` holds rounds 2-8 and the last one to the limit, and the whole run besides; 9-16 is printed only. */
export const STRETCHES: ReadonlyArray<readonly [number, number]> = [[2, 8], [9, 16], [17, Infinity]];

/** A stretch is listed once it holds at least three settled readings: two points are not a slope. */
export function stretchSlopes(rounds: RoundFigures[], readers: number): { from: number; to: number; bytesPerReaderPerRound: number }[] {
  const out: { from: number; to: number; bytesPerReaderPerRound: number }[] = [];
  for (const [a, b] of STRETCHES) {
    const used = rounds.filter((r) => r.round >= a && r.round <= b && r.closed);
    if (used.length < 3) continue;
    const perRound = slope(used.map((r) => r.round), used.map((r) => r.closed!.anonMB)) * MB;
    out.push({ from: used[0]!.round, to: used[used.length - 1]!.round, bytesPerReaderPerRound: Math.round(perRound / Math.max(readers, 1)) });
  }
  return out;
}

/**
 * What a run that was stopped (a guard, a signal) prints for the rounds it measured: the settled memory of each,
 * the slope of each stretch that has three, and that it is stopped. It is never a pass: nothing was judged.
 */
export function stoppedReport(rounds: RoundFigures[], readers: number, why: string) {
  return {
    verdict: 'stopped' as const,
    why,
    roundsMeasured: rounds.length,
    anonAfterCloseMB: rounds.map((r) => (r.closed ? Math.round(r.closed.anonMB * 10) / 10 : null)),
    settledAnonSlopes: stretchSlopes(rounds, readers).map((x) => `rounds ${x.from}-${x.to}: ${x.bytesPerReaderPerRound} bytes per reader per round`),
    note: 'stopped before the run ended: nothing here is a verdict, and a pass is not implied',
  };
}

/** What the bridge held before and after it was left alone with its healthy clients, for the verdict line. Report only. */
export function idleSentence(seconds: number, before: Scope | undefined, after: Scope | undefined, openBefore: number | undefined, openAfter: number | undefined): string {
  if (!before || !after) return `left idle for ${seconds} s: the scope could not be read, so nothing is said of what it kept`;
  const d = (k: 'anonMB' | 'sockMB' | 'kernelMB') => Math.round((after[k] - before[k]) * 10) / 10;
  return `left idle for ${seconds} s with ${openBefore ?? '?'} then ${openAfter ?? '?'} connections open: anonymous memory ${d('anonMB') >= 0 ? '+' : ''}${d('anonMB')} MB, socket ${d('sockMB') >= 0 ? '+' : ''}${d('sockMB')} MB, kernel ${d('kernelMB') >= 0 ? '+' : ''}${d('kernelMB')} MB (a report: it does not change the verdict)`;
}

/** What a slope means: how many days the room between the peak and MemoryMax lasts at it, at the expected closes a day. */
export function days(bytesPerReaderPerRound: number, roomMB: number): number {
  const perClose = Math.max(bytesPerReaderPerRound, 0);
  return perClose === 0 ? Infinity : (roomMB * 1048576) / (perClose * RULE.closesPerDay);
}

/** What is wrong with a run, one line each; empty is a pass. `readers` is the number of stuck readers a round. */
export function judge(rounds: RoundFigures[], readers: number): string[] {
  const scopes = rounds.flatMap((r) => [r.wave, r.closed]);
  if (rounds.length < RULE.to || scopes.some((s) => !s))
    return [`cannot judge: ${rounds.length} rounds with every scope reading needed (at least ${RULE.to}), and the bridge run in a scope with memory.max and memory.high (systemd-run --scope -p MemoryHigh=… -p MemoryMax=…)`];
  const first = scopes[0]!;
  if (first.maxMB === null || first.highMB === null) return ['cannot judge: the scope has no MemoryMax or no MemoryHigh'];
  if (scopes.some((s) => s!.others > 0)) return ['cannot judge: the scope holds processes other than workerd (the load clients or the backend), so its memory is not the bridge\'s'];
  const out: string[] = [];
  const peak = Math.max(...scopes.map((s) => s!.peakMB));
  if (peak > first.highMB) out.push(`memory.peak ${peak} MB is over MemoryHigh ${first.highMB} MB (MemoryMax ${first.maxMB} MB)`);
  // The settled-memory slope is judged over rounds 2 to 8 (the stretch the limit was set for) and, in a longer run, over every settled
  // round from 2 to the last and over the last stretch: stretches differ, so one of them alone can pass where the whole run does not. The
  // days-left sentence is told of the highest of them, since that is the one the node would follow.
  const perReaderOf = (from: number, to: number) => {
    const used = rounds.filter((r) => r.round >= from && r.round <= to);
    return (slope(used.map((r) => r.round), used.map((r) => r.closed!.anonMB)) * MB) / Math.max(readers, 1);
  };
  const lastRound = Math.max(...rounds.map((r) => r.round));
  const judged: { from: number; to: number; perReader: number }[] = [{ from: RULE.from, to: RULE.to, perReader: perReaderOf(RULE.from, RULE.to) }];
  if (lastRound > RULE.to) judged.push({ from: RULE.from, to: lastRound, perReader: perReaderOf(RULE.from, lastRound) });
  const last = stretchSlopes(rounds, readers).find((x) => x.from >= LAST_STRETCH_FROM);
  if (last) judged.push({ from: last.from, to: last.to, perReader: perReaderOf(last.from, last.to) });
  const highest = Math.max(...judged.map((j) => j.perReader));
  for (const j of judged) {
    if (j.perReader <= RULE.bytesPerReaderPerRound) continue;
    const room = first.maxMB - peak;
    out.push(
      `settled anonymous memory rose ${Math.round(j.perReader)} bytes per reader per round over rounds ${j.from} to ${j.to} (allowed ${RULE.bytesPerReaderPerRound})` +
        (j.perReader === highest ? `; at ${RULE.closesPerDay} closes a day the ${Math.round(room * 10) / 10} MB between the peak and MemoryMax would last ${days(j.perReader, room).toFixed(1)} days at this, the highest judged slope` : ''),
    );
  }
  const base = rounds.find((r) => r.round === RULE.from)!.closed!;
  // What must be true of every settled round: socket and kernel memory against round 2's, and the open count.
  for (const r of rounds.filter((x) => x.round >= RULE.from)) {
    for (const k of ['sockMB', 'kernelMB'] as const)
      if (r.closed![k] - base[k] > RULE.settledMB) out.push(`settled ${k.replace('MB', '')} memory in round ${r.round} is ${Math.round((r.closed![k] - base[k]) * 10) / 10} MB over round ${RULE.from}'s (allowed ${RULE.settledMB})`);
    if (r.open === undefined) out.push(`open count missing in round ${r.round}: the bridge did not answer /health, so the round is not judged`);
    else if (r.keptOpen !== undefined && r.open !== r.keptOpen) out.push(`${r.open} connections open after the close in round ${r.round}, ${r.keptOpen} expected`);
  }
  return out;
}
