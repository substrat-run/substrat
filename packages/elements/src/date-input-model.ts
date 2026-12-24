/**
 * What `<sub-date-input>` decides, with no DOM in it: the calendar's days, which key moves
 * where, how a typed date is read in the page's language, and how a range is picked. Dates are
 * `YYYY-MM-DD` text and calendar arithmetic is done on that, in UTC, so a zone or a clock change
 * never moves a day (a calendar date has no zone: the platform's `calendarDate`).
 *
 * Imports nothing, so a helper costs no element.
 *
 *   - a typed date is read in the language's own order (`3/4/2026` is 4 March in `en-US`, 3 April
 *     in `en-GB`), and always when it is ISO (`2026-04-03`);
 *   - a range is `start/end`, the ISO 8601 interval, and the second pick before the first swaps them;
 *   - a datetime is a wall-clock `YYYY-MM-DDTHH:mm`; `instantOf` makes it the UTC instant an API
 *     takes, in the browser's zone (seconds kept; a skipped hour is null, a repeated one the earlier), and
 *     `wallOf` goes back. A value that already is an instant stays that instant (`toInstant`).
 */

/** A calendar date, `YYYY-MM-DD`. */
export type IsoDate = string;

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

export function isoOf(year: number, month: number, day: number): IsoDate {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

/** The parts of a date, or null when the text is not a real calendar date (`2026-02-30`). */
export function partsOf(iso: string): { year: number; month: number; day: number } | null {
  const m = ISO.exec(iso);
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month) ? { year, month, day } : null;
}

export const isDate = (iso: string): boolean => partsOf(iso) !== null;

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 0 is Sunday. */
export function weekdayOf(iso: IsoDate): number {
  const p = partsOf(iso)!;
  return new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
}

export function addDays(iso: IsoDate, days: number): IsoDate {
  const p = partsOf(iso)!;
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return isoOf(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/** The same day some months on, or the month's last day when it has no such day (31 January + 1 month). */
export function addMonths(iso: IsoDate, months: number): IsoDate {
  const p = partsOf(iso)!;
  const index = p.year * 12 + (p.month - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return isoOf(year, month, Math.min(p.day, daysInMonth(year, month)));
}

export const startOfMonth = (iso: IsoDate): IsoDate => `${iso.slice(0, 7)}-01`;

/** Six weeks of seven days covering the month of `iso`, the week starting on `weekStart` (0 Sunday). Always six, so the popup never changes height. */
export function monthGrid(iso: IsoDate, weekStart: number): IsoDate[][] {
  const first = startOfMonth(iso);
  const lead = (weekdayOf(first) - weekStart + 7) % 7;
  const from = addDays(first, -lead);
  return Array.from({ length: 6 }, (_, week) => Array.from({ length: 7 }, (_, day) => addDays(from, week * 7 + day)));
}

/** The weekday numbers in the order a week is drawn. */
export const weekOrder = (weekStart: number): number[] => Array.from({ length: 7 }, (_, i) => (weekStart + i) % 7);

export function clamp(iso: IsoDate, min?: string, max?: string): IsoDate {
  if (min && isDate(min) && iso < min) return min;
  if (max && isDate(max) && iso > max) return max;
  return iso;
}

export const isDisabled = (iso: IsoDate, min?: string, max?: string): boolean =>
  Boolean((min && isDate(min) && iso < min) || (max && isDate(max) && iso > max));

/** What a key does to the focused day in the grid, or null for a key the grid does not own. */
export function moveFocus(iso: IsoDate, key: string, shift: boolean, weekStart: number): IsoDate | null {
  switch (key) {
    case 'ArrowLeft':
      return addDays(iso, -1);
    case 'ArrowRight':
      return addDays(iso, 1);
    case 'ArrowUp':
      return addDays(iso, -7);
    case 'ArrowDown':
      return addDays(iso, 7);
    case 'Home':
      return addDays(iso, -((weekdayOf(iso) - weekStart + 7) % 7));
    case 'End':
      return addDays(iso, 6 - ((weekdayOf(iso) - weekStart + 7) % 7));
    case 'PageUp':
      return addMonths(iso, shift ? -12 : -1);
    case 'PageDown':
      return addMonths(iso, shift ? 12 : 1);
    default:
      return null;
  }
}

// ----- language -----

/** The first day of the week in a language, 0 for Sunday. `Intl.Locale`'s week info where the browser has it, Monday otherwise. */
export function weekStartOf(lang: string): number {
  try {
    const locale = new Intl.Locale(lang) as Intl.Locale & { getWeekInfo?(): { firstDay: number }; weekInfo?: { firstDay: number } };
    const first = (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay;
    if (first) return first % 7;
  } catch {
    /* an unknown language falls through */
  }
  return 1;
}

type Part = 'd' | 'm' | 'y';

/** The order a language writes a numeric date in, and what stands between the parts: `en-US` is m d y with `/`. */
export function dateOrder(lang: string): { order: Part[]; separator: string } {
  const parts = new Intl.DateTimeFormat(lang, { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' }).formatToParts(
    new Date(Date.UTC(2006, 0, 2)),
  );
  const order: Part[] = [];
  let separator = '-';
  for (const p of parts) {
    if (p.type === 'day') order.push('d');
    else if (p.type === 'month') order.push('m');
    else if (p.type === 'year') order.push('y');
    else if (p.type === 'literal' && p.value.trim() && order.length === 1) separator = p.value.trim();
  }
  return { order, separator };
}

/** A date as a person writes it in the language: `2026-04-03` is `4/3/2026` in `en-US`. */
export function formatDate(iso: IsoDate, lang: string): string {
  const p = partsOf(iso);
  if (!p) return iso;
  return new Intl.DateTimeFormat(lang, { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' }).format(
    new Date(Date.UTC(p.year, p.month - 1, p.day)),
  );
}

/**
 * Read what was typed: ISO whatever the language, otherwise three numbers in the language's order
 * split by anything that is not a digit (or eight digits run together). A two-digit year is 20xx.
 * Null when it is not a real date.
 */
export function parseDate(text: string, lang: string): IsoDate | null {
  const s = text.trim();
  if (!s) return null;
  if (ISO.test(s)) return isDate(s) ? s : null;
  let nums = s.split(/\D+/).filter(Boolean);
  if (nums.length === 1 && /^\d{8}$/.test(nums[0]!)) {
    // Run together: a year first if the first four digits cannot be a day and month, else the language's order, 2-2-4.
    const n = nums[0]!;
    const { order } = dateOrder(lang);
    nums = n.slice(0, 4) > '1231' || order[0] === 'y' ? [n.slice(0, 4), n.slice(4, 6), n.slice(6)] : [n.slice(0, 2), n.slice(2, 4), n.slice(4)];
  }
  if (nums.length !== 3) return null;
  const order = nums[0]!.length === 4 ? (['y', 'm', 'd'] as Part[]) : dateOrder(lang).order;
  const got: Record<Part, number> = { d: 0, m: 0, y: 0 };
  order.forEach((part, i) => (got[part] = Number(nums[i])));
  if (got.y < 100) got.y += 2000;
  const iso = isoOf(got.y, got.m, got.d);
  return isDate(iso) ? iso : null;
}

// ----- time and datetime -----

const TIME = /^([01]?\d|2[0-3])[:.]([0-5]\d)$/;

/** `HH:mm` from `9:05`, `09.05` or `0905`, or null. */
export function parseTime(text: string): string | null {
  const s = text.trim();
  const compact = /^(\d{2})(\d{2})$/.exec(s);
  const m = TIME.exec(compact ? `${compact[1]}:${compact[2]}` : s);
  return m ? `${pad(Number(m[1]))}:${m[2]}` : null;
}

const WALL = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2}(?:\.\d+)?)?$/;
const ZONED = /(Z|[+-]\d{2}:?\d{2})$/;

/** A wall-clock datetime split into its date and `HH:mm` (seconds, if any, are left out), or null when it is not one. */
export function splitWall(wall: string): { date: IsoDate; time: string } | null {
  const m = WALL.exec(wall.trim());
  return m && isDate(m[1]!) && parseTime(m[2]!) ? { date: m[1]!, time: m[2]! } : null;
}

/**
 * The UTC instant of a wall-clock datetime in the browser's zone, seconds kept, or null when it
 * is not one or the zone has no such time (the hour a clock skips in spring: `02:30` on the day
 * it goes to 03:00). The hour a clock repeats in autumn is the earlier of its two.
 */
export function instantOf(wall: string): string | null {
  const m = WALL.exec(wall.trim());
  if (!m || !splitWall(wall)) return null;
  const d = new Date(`${m[1]}T${m[2]}${m[3] ?? ':00'}`);
  if (Number.isNaN(d.getTime())) return null;
  // A time the zone skips is moved, not refused, by Date: read it back to tell.
  return wallOf(d.toISOString())!.slice(0, 16) === `${m[1]}T${m[2]}` ? d.toISOString() : null;
}

/** The instant a datetime value names, exactly as given when it is one, else from the wall clock. Null when it is neither or does not exist. */
export function toInstant(value: string): string | null {
  if (ZONED.test(value)) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return instantOf(value);
}

/** The wall-clock datetime, in the browser's zone, of an instant (or of a wall datetime, unchanged). Null when it is neither. */
export function wallOf(value: string): string | null {
  if (splitWall(value) && !ZONED.test(value)) return value.trim().replace(' ', 'T');
  const d = new Date(value);
  if (Number.isNaN(d.getTime()) || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  return `${isoOf(d.getFullYear(), d.getMonth() + 1, d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// ----- range -----

export interface Range {
  start: IsoDate;
  end: IsoDate;
}

/** `2026-03-01/2026-03-07` as a range, `{start, ''}` for a start with no end yet, null for anything else. */
export function parseRange(value: string): Range | null {
  if (!value) return { start: '', end: '' };
  const [start = '', end = '', ...rest] = value.split('/');
  if (rest.length > 0 || !isDate(start) || (end !== '' && !isDate(end))) return null;
  return end !== '' && end < start ? { start: end, end: start } : { start, end };
}

export const formatRange = (r: Range): string => (r.start ? (r.end ? `${r.start}/${r.end}` : `${r.start}/`) : '');

/**
 * One pick in a range: the first sets the start, the second the end, and a second before the
 * first swaps them. A pick on a finished range starts a new one.
 */
export function pickInRange(range: Range, iso: IsoDate): Range {
  if (!range.start || range.end) return { start: iso, end: '' };
  return iso < range.start ? { start: iso, end: range.start } : { start: range.start, end: iso };
}

export const inRange = (iso: IsoDate, r: Range): boolean => Boolean(r.start && r.end && iso > r.start && iso < r.end);
