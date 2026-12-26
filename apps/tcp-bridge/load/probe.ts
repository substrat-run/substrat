/**
 * What a process costs, read the way the platform offers it: /proc on Linux, ps and lsof on macOS.
 * Also the guard a shared machine needs: memory pressure, so a load run stops before it hurts a
 * neighbour. Opt-in tooling, never part of the test gate.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { cpus, platform } from 'node:os';
import { countTimeWaitNetstat, countTimeWaitProc, freePctLinux, freePctMac, pressureMac } from './guard.js';

export interface Sample {
  rssMB: number;
  /** Open descriptors; -1 when not asked for (counting them is the slow part on macOS). */
  fds: number;
  /** Of those, the sockets (TCP, IPv4 or IPv6); -1 when not asked for. */
  sockets: number;
  /** CPU seconds the process has used, user + system, all threads. */
  cpuS: number;
}

const linux = platform() === 'linux';

function cpuSeconds(text: string): number {
  // ps cputime: [[H:]M:]S.cc
  return text
    .trim()
    .split(':')
    .reduce((acc, p) => acc * 60 + Number(p), 0);
}

export function sample(pid: number, withFds = false): Sample {
  if (linux) {
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    const rssKB = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0);
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // Fields after the command name, which may hold spaces: utime and stime are the 12th and 13th.
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const cpuS = (Number(f[11]) + Number(f[12])) / 100;
    let fds = -1;
    let sockets = -1;
    if (withFds) {
      const names = readdirSync(`/proc/${pid}/fd`);
      fds = names.length;
      sockets = names.filter((f) => {
        try {
          return readlinkSync(`/proc/${pid}/fd/${f}`).startsWith('socket:');
        } catch {
          return false;
        }
      }).length;
    }
    return { rssMB: rssKB / 1024, fds, sockets, cpuS };
  }
  const [rss = '0', cpu = '0'] = execFileSync('ps', ['-o', 'rss=,cputime=', '-p', String(pid)], { encoding: 'utf8' }).trim().split(/\s+/);
  let fds = -1;
  let sockets = -1;
  if (withFds) {
    const out = execFileSync('lsof', ['-n', '-P', '-p', String(pid), '-F', 'ft'], { encoding: 'utf8', maxBuffer: 256 << 20 });
    const lines = out.split('\n');
    fds = lines.filter((l) => /^t/.test(l)).length;
    sockets = lines.filter((l) => /^tIPv[46]$/.test(l)).length;
  }
  return { rssMB: Number(rss) / 1024, fds, sockets, cpuS: cpuSeconds(cpu) };
}

/** A cgroup v2 directory's memory, as a systemd unit has it: what the unit's MemoryMax judges. */
export function cgroupMemory(dir: string): { currentMB: number; peakMB: number } {
  const read = (f: string) => Number(readFileSync(`${dir}/${f}`, 'utf8').trim()) / 1048576;
  return { currentMB: read('memory.current'), peakMB: read('memory.peak') };
}

/** Free memory as a share of the machine's, and whether the OS itself says it is under pressure. Throws on what it cannot read. */
export function memoryState(): { freePct: number; pressure: boolean } {
  if (linux) return { freePct: freePctLinux(readFileSync('/proc/meminfo', 'utf8')), pressure: false };
  const level = execFileSync('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { encoding: 'utf8' });
  return { freePct: freePctMac(execFileSync('memory_pressure', { encoding: 'utf8' })), pressure: pressureMac(level) };
}

/** Sockets in TIME_WAIT on this machine. Throws on what it cannot read: a count that is missing is not zero. */
export function timeWaitCount(): number {
  if (!linux) {
    // netstat sometimes answers with nothing while the machine's network memory is exhausted (seen under
    // thousands of stuck sockets): three tries a second apart, and then it is still unreadable and stops the run.
    for (let i = 1; ; i++) {
      try {
        return countTimeWaitNetstat(execFileSync('netstat', ['-an', '-p', 'tcp'], { encoding: 'utf8', maxBuffer: 256 << 20 }));
      } catch (e) {
        if (i >= 3) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
      }
    }
  }
  let v6 = 0;
  try {
    v6 = countTimeWaitProc(readFileSync('/proc/net/tcp6', 'utf8'));
  } catch (e) {
    // A kernel without IPv6 has no such file: that is no sockets, not an unreadable count.
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  return countTimeWaitProc(readFileSync('/proc/net/tcp', 'utf8')) + v6;
}

export const cores = cpus().length;
