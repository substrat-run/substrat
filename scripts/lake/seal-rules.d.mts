/**
 * Types for `seal-rules.mjs`, for a TypeScript suite that judges a lake row's payload shape
 * (demos/todo/test/lake-seal.test.ts). Only what such a suite calls; the module is the source.
 */

export const LAKE_VISIBLE_AFTER_MS: number;
export function payloadShape(raw: unknown): 'sealed' | 'null' | 'clear';
export function exitCodeOf(outcome: string): 0 | 1 | 2;
