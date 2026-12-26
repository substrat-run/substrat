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
  /** memory.max, MB; null when the scope has no limit. */
  maxMB: number | null;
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
    const st = parseStat(readFileSync(`${dir}/memory.stat`, 'utf8'));
    const r = (n: number | undefined) => Math.round(((n ?? NaN) / MB) * 10) / 10;
    const s: Scope = { peakMB: r(num('memory.peak')), currentMB: r(num('memory.current')), maxMB: max === 'max' ? null : r(Number(max)), anonMB: r(st.anon), sockMB: r(st.sock), kernelMB: r(st.kernel) };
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
}

/** How close to MemoryMax the peak may come, and how much the settled memory may rise from round 4 to round 8. */
export const RULE = {
  /** The peak must stay at or under this part of MemoryMax: room for what the node also needs. */
  peakOfMax: 0.85,
  /** Allowed rise of settled anonymous memory, round 4 to round 8, as a part of MemoryMax. About 5 MB a round was seen between rounds with 100 readers; a leak of 16 KB a reader is 16 MB a round at 1,000. */
  riseOfMax: 0.02,
  /** From and to. */
  from: 4,
  to: 8,
};

/** What is wrong with a run, one line each; empty is a pass. */
export function judge(rounds: RoundFigures[]): string[] {
  const out: string[] = [];
  const scopes = rounds.flatMap((r) => [r.wave, r.closed]);
  if (rounds.length < RULE.to || scopes.some((s) => !s)) return [`cannot judge: ${rounds.length} rounds with every scope reading needed (at least ${RULE.to}), and the bridge run in a scope with a memory.max (systemd-run --scope -p MemoryMax=…)`];
  const max = scopes[0]!.maxMB;
  if (max === null) return ['cannot judge: the scope has no MemoryMax'];
  const peak = Math.max(...scopes.map((s) => s!.peakMB));
  if (peak > max * RULE.peakOfMax) out.push(`memory.peak ${peak} MB is over ${Math.round(RULE.peakOfMax * 100)} % of MemoryMax ${max} MB`);
  const at = (n: number) => rounds.find((r) => r.round === n)?.closed;
  const a = at(RULE.from);
  const b = at(RULE.to);
  if (!a || !b) return [...out, `cannot judge: rounds ${RULE.from} and ${RULE.to} not both present`];
  const rise = Math.round((b.anonMB - a.anonMB) * 10) / 10;
  if (rise > max * RULE.riseOfMax) out.push(`settled anonymous memory rose ${rise} MB from round ${RULE.from} to ${RULE.to} (allowed ${Math.round(max * RULE.riseOfMax * 10) / 10} MB)`);
  return out;
}
