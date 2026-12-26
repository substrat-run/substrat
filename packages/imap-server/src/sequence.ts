import { ImapSyntaxError } from './errors.js';
import type { Meter } from './glob.js';

/** A sequence set's parts, `*` kept as itself until the mailbox says what it stands for. */
export type SequenceSet = { from: number | '*'; to: number | '*' }[];

export const MAX_SEQUENCE_PARTS = 1000;
const MAX_NUMBER = 4294967295;
const PART = /^(\d{1,10}|\*)(?::(\d{1,10}|\*))?$/;

export function parseSequenceSet(text: string, meter?: Meter): SequenceSet {
  const parts = text.split(',');
  if (meter) meter.steps += text.length;
  if (parts.length > MAX_SEQUENCE_PARTS) throw new ImapSyntaxError('too many parts in a sequence set');
  return parts.map((p) => {
    const m = PART.exec(p);
    if (!m) throw new ImapSyntaxError('invalid sequence set');
    const num = (s: string): number | '*' => {
      if (s === '*') return '*';
      const n = Number(s);
      if (n < 1 || n > MAX_NUMBER) throw new ImapSyntaxError('invalid sequence set');
      return n;
    };
    const from = num(m[1]!);
    return { from, to: m[2] === undefined ? from : num(m[2]) };
  });
}

/**
 * The ranges of numbers a set names that can exist, given the highest number in use: `*` is that
 * number, a range read backwards is the same range, what lies above `max` is cut, and overlapping or
 * touching ranges are one. Never expands a range, so `1:4294967295` costs what `1:2` does.
 */
export function resolveSequenceSet(set: SequenceSet, max: number): [number, number][] {
  if (max < 1) return [];
  const ranges: [number, number][] = [];
  for (const { from, to } of set) {
    const a = from === '*' ? max : from;
    const b = to === '*' ? max : to;
    const lo = Math.min(a, b);
    const hi = Math.min(Math.max(a, b), max);
    if (lo <= hi) ranges.push([lo, hi]);
  }
  ranges.sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const r of ranges) {
    const last = out.at(-1);
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}
