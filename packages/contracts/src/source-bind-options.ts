import { z } from 'zod';
import { reviewLine } from './review-text.js';

/**
 * #4315 (A2): the options an app says it will bind a connection's folder with, sent on a credential request
 * (`connectCredentialRequest.bindOptions`) so the platform's form can ask a person, before the folder is bound,
 * whether the app may upload to it. They are the app's words, shown whole, and trusted only as "the binding the
 * person was asked about": the choice is adopted only if the binding the connector then stores is canonically
 * this value ({@link bindOptionsEqual}).
 *
 * Plain values only, so a person can read every one of them: a string, a finite number or a boolean, nested in
 * plain objects at most {@link SOURCE_BIND_OPTIONS_DEPTH_MAX} deep. A request whose options a page could not show
 * whole is refused when the app writes it, on every host alike, never shown cut off.
 */
export const SOURCE_BIND_OPTIONS_ENTRIES_MAX = 16;
export const SOURCE_BIND_OPTIONS_KEY_MAX = 64;
export const SOURCE_BIND_OPTIONS_VALUE_MAX = 200;
export const SOURCE_BIND_OPTIONS_DEPTH_MAX = 3;

/** One key: a plain identifier, so nested keys joined with a dot read one way only. */
const KEY = /^[A-Za-z0-9_-]+$/;
/** The one name an object assignment treats as the prototype rather than a key: refused, never silently dropped. */
const RESERVED_KEYS = new Set(['__proto__']);

export type SourceBindOptionValue = string | number | boolean | { [key: string]: SourceBindOptionValue };
export type SourceBindOptions = { [key: string]: SourceBindOptionValue };

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** Why `value` cannot be shown whole, or `null` when it can. */
function boundsOffence(value: unknown): string | null {
  if (!isPlainObject(value)) return 'bind options are an object';
  let entries = 0;
  const walk = (node: Record<string, unknown>, depth: number, path: string): string | null => {
    if (depth > SOURCE_BIND_OPTIONS_DEPTH_MAX) return `bind options nest at most ${SOURCE_BIND_OPTIONS_DEPTH_MAX} deep`;
    for (const [key, v] of Object.entries(node)) {
      const at = path ? `${path}.${key}` : key;
      if (RESERVED_KEYS.has(key)) return `'${key}' is not a bind option's key`;
      if (key.length === 0 || key.length > SOURCE_BIND_OPTIONS_KEY_MAX || !KEY.test(key)) {
        return `a bind option's key is 1 to ${SOURCE_BIND_OPTIONS_KEY_MAX} letters, digits, '_' or '-'`;
      }
      if (isPlainObject(v)) {
        const inner = walk(v, depth + 1, at);
        if (inner) return inner;
        continue;
      }
      entries += 1;
      if (entries > SOURCE_BIND_OPTIONS_ENTRIES_MAX) return `at most ${SOURCE_BIND_OPTIONS_ENTRIES_MAX} bind options`;
      if (typeof v === 'string') {
        if (v.length > SOURCE_BIND_OPTIONS_VALUE_MAX) return `${at}: a bind option's text is at most ${SOURCE_BIND_OPTIONS_VALUE_MAX} characters`;
        // Shown exactly as written: a character a page would have to mark is refused instead.
        if (reviewLine(v) !== v) return `${at}: a bind option's text has an invisible or control character`;
      } else if (typeof v === 'number') {
        if (!Number.isFinite(v)) return `${at}: a bind option's number is finite`;
      } else if (typeof v !== 'boolean') {
        return `${at}: a bind option is text, a number, true or false, or an object of them`;
      }
    }
    return null;
  };
  const offence = walk(value, 1, '');
  if (offence) return offence;
  return entries === 0 ? 'bind options name at least one value' : null;
}

// Judged on the value as sent, before any record is built from it, so a reserved key is refused rather than dropped.
export const sourceBindOptions = z
  .unknown()
  .superRefine((value, ctx) => {
    const offence = boundsOffence(value);
    if (offence) ctx.addIssue({ code: 'custom', message: offence });
  })
  .pipe(z.record(z.string(), z.unknown()));

/** The text a value is shown as: a string quoted (so `"1"` and `1` differ), a number or boolean as written. */
function shown(v: string | number | boolean): string {
  return typeof v === 'string' ? `"${reviewLine(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : String(v);
}

/**
 * Every value of `options`, one line each, `key: value`, nested keys joined with a dot and keys in code-unit
 * order: everything the adoption compares, shown whole. `null` for a value that is not within bounds, which a
 * page then does not ask about.
 */
export function bindOptionsLines(options: unknown): string[] | null {
  if (boundsOffence(options) !== null) return null;
  const lines: string[] = [];
  const walk = (node: Record<string, unknown>, path: string) => {
    for (const key of Object.keys(node).sort()) {
      const v = node[key];
      const at = path ? `${path}.${reviewLine(key)}` : reviewLine(key);
      if (isPlainObject(v)) walk(v, at);
      else lines.push(`${at}: ${shown(v as string | number | boolean)}`);
    }
  };
  walk(options as Record<string, unknown>, '');
  return lines;
}

/**
 * Whether two option values are the same binding, canonically: the same keys at every level (none missing, none
 * extra, order ignored), strings equal code unit for code unit (no normalisation), numbers equal as numbers,
 * booleans as booleans, and a string never equal to a number (`"1"` is not `1`). Anything that is not a plain
 * value is equal to nothing.
 */
export function bindOptionsEqual(a: unknown, b: unknown): boolean {
  if (isPlainObject(a) || isPlainObject(b)) {
    if (!isPlainObject(a) || !isPlainObject(b)) return false;
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
    return ka.every((k) => bindOptionsEqual(a[k], b[k]));
  }
  if (typeof a === 'string' || typeof a === 'boolean') return typeof b === typeof a && a === b;
  if (typeof a === 'number') return typeof b === 'number' && Number.isFinite(a) && a === b;
  return false;
}
