/**
 * The load tool's brakes (`load/guard.ts`), against faked readings. The tool itself is opt-in and
 * never run here; what is held is that a brake it cannot read, or an option it cannot parse, stops
 * the run instead of reading as zero.
 */
import { describe, expect, it } from 'vitest';
import { GuardError, countTimeWaitNetstat, countTimeWaitProc, freePctLinux, freePctMac, parseOptions, pressureMac, type OptionSpec } from '../load/guard.js';

const spec: Record<string, OptionSpec> = {
  'churn-cap': { kind: 'int', min: 1, max: 50_000, def: 12_000 },
  'min-free': { kind: 'int', min: 1, max: 99, def: 25 },
  steps: { kind: 'ints', min: 1, max: 4000, def: [1000] },
  mode: { kind: 'enum', values: ['planned', 'hard'], def: 'planned' },
};

describe('options', () => {
  it('takes defaults and strict values', () => {
    expect(parseOptions([], spec)).toEqual({ 'churn-cap': 12_000, 'min-free': 25, steps: [1000], mode: 'planned' });
    expect(parseOptions(['--churn-cap', '30', '--steps', '10,20', '--mode', 'hard'], spec)).toMatchObject({ 'churn-cap': 30, steps: [10, 20], mode: 'hard' });
  });

  it.each([
    [['--churn-cap', '30x']],
    [['--churn-cap', '']],
    [['--churn-cap', '1e3']],
    [['--churn-cap', '-1']],
    [['--churn-cap', '0']],
    [['--churn-cap', '50001']],
    [['--min-free', '25x']],
    [['--min-free', '100']],
    [['--steps', '10,,20']],
    [['--steps', '10,5000']],
    [['--mode', 'soft']],
    [['--churn-cap']],
    [['--churn-cap', '--min-free']],
    [['--churn-cap', '5', '--churn-cap', '6']],
    [['--nonsense', '1']],
    [['30']],
  ])('refuses %j', (args) => {
    expect(() => parseOptions(args, spec)).toThrow(GuardError);
  });
});

const proc = (...states: string[]) =>
  [
    '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
    ...states.map((st, i) => `   ${i}: 0100007F:1F90 0100007F:C350 ${st} 00000000:00000000 00:00000000 00000000     0        0 12345 1 0000000000000000 100 0 0 10 0`),
  ].join('\n');

describe('TIME_WAIT', () => {
  it('counts state 06 in /proc/net/tcp, and none is zero', () => {
    expect(countTimeWaitProc(proc('06', '01', '06', '0A'))).toBe(2);
    expect(countTimeWaitProc(proc())).toBe(0);
  });

  it('refuses what is not a /proc/net/tcp', () => {
    expect(() => countTimeWaitProc('')).toThrow(GuardError);
    expect(() => countTimeWaitProc('sh: netstat: command not found')).toThrow(GuardError);
    expect(() => countTimeWaitProc(proc('ZZ'))).toThrow(GuardError);
  });

  it('counts TIME_WAIT lines of netstat, and refuses output that is not its', () => {
    const out = [
      'Active Internet connections (including servers)',
      'Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)',
      'tcp4       0      0  127.0.0.1.8787         127.0.0.1.50322        TIME_WAIT',
      'tcp6       0      0  ::1.8787               ::1.50323              TIME_WAIT',
      'tcp4       0      0  127.0.0.1.8787         127.0.0.1.50324        ESTABLISHED',
    ].join('\n');
    expect(countTimeWaitNetstat(out)).toBe(2);
    expect(() => countTimeWaitNetstat('')).toThrow(GuardError);
    expect(() => countTimeWaitNetstat('netstat: command not found')).toThrow(GuardError);
  });
});

describe('memory', () => {
  it('reads Linux free memory, and refuses a meminfo without it', () => {
    expect(freePctLinux('MemTotal:       2048000 kB\nMemFree: 1 kB\nMemAvailable:   512000 kB\n')).toBe(25);
    expect(() => freePctLinux('MemTotal:       2048000 kB\n')).toThrow(GuardError);
    expect(() => freePctLinux('')).toThrow(GuardError);
  });

  it('reads macOS free memory and pressure, and refuses what it cannot', () => {
    expect(freePctMac('The system has 17179869184 (1048576 pages)\nSystem-wide memory free percentage: 78%\n')).toBe(78);
    expect(() => freePctMac('')).toThrow(GuardError);
    expect(pressureMac('1\n')).toBe(false);
    expect(pressureMac('4\n')).toBe(true);
    expect(() => pressureMac('')).toThrow(GuardError);
    expect(() => pressureMac('sysctl: unknown oid')).toThrow(GuardError);
  });
});
