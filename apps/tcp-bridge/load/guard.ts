/**
 * What keeps a load run from hurting the machine it runs on, as pure functions over text, so a test
 * can feed them faked readings. Every one throws on what it cannot read or understand: a brake that
 * reads "nothing" as zero is a brake that is off, and the run must stop instead.
 */

export class GuardError extends Error {}

// ---- options ---------------------------------------------------------------------------------

export type OptionSpec =
  | { kind: 'int'; min: number; max: number; def: number }
  | { kind: 'ints'; min: number; max: number; def: number[] }
  | { kind: 'enum'; values: readonly string[]; def: string };

export type OptionValue = number | number[] | string;

function strictInt(name: string, raw: string, min: number, max: number): number {
  if (!/^\d{1,9}$/.test(raw)) throw new GuardError(`--${name} must be a whole number, not ${JSON.stringify(raw)}`);
  const n = Number(raw);
  if (n < min || n > max) throw new GuardError(`--${name} must be between ${min} and ${max}, not ${n}`);
  return n;
}

/**
 * `args` is what follows the scenario name: `--name value` pairs and nothing else. An unknown
 * name, a name given twice, a missing value or a value out of range refuses to start.
 */
export function parseOptions(args: string[], spec: Record<string, OptionSpec>): Record<string, OptionValue> {
  const out: Record<string, OptionValue> = {};
  const seen = new Set<string>();
  for (const [k, s] of Object.entries(spec)) out[k] = s.def;
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]!;
    const name = flag.startsWith('--') ? flag.slice(2) : '';
    const s = spec[name];
    if (!s) throw new GuardError(`unknown option ${JSON.stringify(flag)}`);
    if (seen.has(name)) throw new GuardError(`--${name} given twice`);
    seen.add(name);
    const raw = args[i + 1];
    if (raw === undefined || raw.startsWith('--')) throw new GuardError(`--${name} needs a value`);
    if (s.kind === 'int') out[name] = strictInt(name, raw, s.min, s.max);
    else if (s.kind === 'ints') out[name] = raw.split(',').map((p) => strictInt(name, p, s.min, s.max));
    else if (s.values.includes(raw)) out[name] = raw;
    else throw new GuardError(`--${name} must be one of ${s.values.join(', ')}, not ${JSON.stringify(raw)}`);
  }
  return out;
}

/**
 * A reading that can come back empty while the machine is under load is taken again before it counts as
 * unreadable: `tries` attempts, `wait` between them. The last failure is the one thrown.
 */
export function retried<T>(attempt: () => T, tries = 3, wait: () => void = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)): T {
  for (let i = 1; ; i++) {
    try {
      return attempt();
    } catch (e) {
      if (i >= tries) throw e;
      wait();
    }
  }
}

// ---- TIME_WAIT -------------------------------------------------------------------------------

/** Linux: /proc/net/tcp or tcp6 (whose header says `remote_address`, the other's `rem_address`). State `06` is TIME_WAIT. Every row must parse; the error names `file`. */
export function countTimeWaitProc(text: string, file = '/proc/net/tcp'): number {
  const rows = text.split('\n').filter((l) => l.trim() !== '');
  if (!/^\s*sl\s+local_address\s+rem(?:ote)?_address\s+st\b/.test(rows[0] ?? '')) throw new GuardError(`unreadable ${file}: no header`);
  let n = 0;
  for (const row of rows.slice(1)) {
    const st = row.trim().split(/\s+/)[3];
    if (!st || !/^[0-9A-F]{2}$/i.test(st)) throw new GuardError(`unreadable ${file} row: ${row.slice(0, 60)}`);
    if (st.toUpperCase() === '06') n++;
  }
  return n;
}

/** macOS: `netstat -an -p tcp`. Its first lines name the columns; no such line means it is not netstat's answer. */
export function countTimeWaitNetstat(text: string): number {
  if (!/^Proto\s+Recv-Q\s+Send-Q/m.test(text)) throw new GuardError('unreadable netstat output: no header');
  return text.split('\n').filter((l) => /^tcp/.test(l) && /\sTIME_WAIT\s*$/.test(l)).length;
}

// ---- memory ----------------------------------------------------------------------------------

export function freePctLinux(meminfo: string): number {
  const avail = /^MemAvailable:\s+(\d+) kB$/m.exec(meminfo)?.[1];
  const total = /^MemTotal:\s+(\d+) kB$/m.exec(meminfo)?.[1];
  if (!avail || !total || Number(total) === 0) throw new GuardError('unreadable /proc/meminfo');
  return (Number(avail) * 100) / Number(total);
}

export function freePctMac(memoryPressureOutput: string): number {
  const m = /free percentage:\s*(\d{1,3})%/.exec(memoryPressureOutput)?.[1];
  if (m === undefined) throw new GuardError('unreadable memory_pressure output');
  return Number(m);
}

export function pressureMac(sysctlOutput: string): boolean {
  const t = sysctlOutput.trim();
  if (!/^\d+$/.test(t)) throw new GuardError(`unreadable memory pressure level: ${JSON.stringify(t.slice(0, 20))}`);
  return Number(t) > 1;
}
