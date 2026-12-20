/**
 * The arithmetic behind an app's model-budget control (D-101): gigabytes a day as the team types
 * them, and the days a raise may run through.
 *
 * A raise ends at a time at most seven days ahead. The page asks for the last day it runs through
 * (in UTC) and sends the start of the next day as its end, so every day it offers is one the plane
 * accepts: today ends tomorrow at midnight, which is ahead of now, and the sixth day from today ends
 * at midnight seven days from today, which is not past seven days from now.
 */

/** A gigabyte as the budget counts it: 10^9 bytes, as the platform's default of 4 GB is 4 000 000 000. */
export const BYTES_PER_GB = 1_000_000_000;
const BYTES_PER_MB = 1_000_000;

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` of the UTC day `days` after the one `now` falls in. */
function utcDay(now: Date, days: number): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The first and the last day a raise made at `now` may run through: today, and six days on. */
export function raiseDays(now: Date): { first: string; last: string } {
  return { first: utcDay(now, 0), last: utcDay(now, 6) };
}

/** The end a raise running through `day` (`YYYY-MM-DD`) is sent with: the start of the next UTC day. */
export function untilOfLastDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + DAY_MS).toISOString();
}

/**
 * Why `day` cannot be the last day of a raise made at `now`, as a sentence, or null when it can.
 * The plane judges the end again with its own clock, and its sentence is shown when it refuses.
 */
export function lastDayProblem(day: string, now: Date): string | null {
  const { first, last } = raiseDays(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00.000Z`))) return 'Choose the last day the raise runs through.';
  if (day < first || day > last) return `A raise runs for at most 7 days: choose a day from ${first} to ${last}.`;
  return null;
}

/** The whole bytes a day `text` (gigabytes, a dot for decimals) asks for, or null when it is not a positive amount. */
export function bytesOfGb(text: string): number | null {
  if (!/^\d+(\.\d+)?$/.test(text.trim())) return null;
  const bytes = Math.round(Number(text.trim()) * BYTES_PER_GB);
  return bytes > 0 && Number.isSafeInteger(bytes) ? bytes : null;
}

/**
 * `bytes` a day as the card shows them, to at most two decimals: gigabytes from one up (`4 GB`,
 * `12.5 GB`), megabytes below that (`250 MB`), and bytes below a megabyte, so a small figure staff
 * set never reads as `0 GB`.
 */
export function sizeOf(bytes: number): string {
  if (bytes >= BYTES_PER_GB) return `${Number((bytes / BYTES_PER_GB).toFixed(2))} GB`;
  if (bytes >= BYTES_PER_MB) return `${Number((bytes / BYTES_PER_MB).toFixed(2))} MB`;
  return `${bytes} bytes`;
}

/** When a raise ends, in UTC to the minute, as the card's "(UTC)" day picker counts days: `Dec 14, 00:00 UTC`. */
export function endOf(iso: string): string {
  return `${new Date(iso).toLocaleString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })} UTC`;
}
