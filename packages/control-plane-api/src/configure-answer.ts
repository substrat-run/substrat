/**
 * What an instance answers to a configure: the features it says it enforces (#4395). Only short
 * names are kept, so an answer cannot carry anything else back to the dashboard.
 */
export interface ConfigureAnswer {
  enforces: string[];
  /**
   * The settings the instance confirms it removed, present when a removal was asked. Only keys that
   * were asked: an instance that names none, as every release before removals does, removed none.
   */
  removed?: string[];
}

const ENFORCED_NAME = /^[a-z][a-z0-9-]{0,63}$/;

/** The `enforces` of an instance's answer, as names; anything else in it is dropped. */
export function enforcesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v): v is string => typeof v === 'string' && ENFORCED_NAME.test(v)))].slice(0, 32);
}

/** The keys an instance's answer names removed, kept only where they were asked to be removed. */
export function removedOf(value: unknown, asked: readonly string[]): string[] {
  if (!Array.isArray(value)) return [];
  return asked.filter((key) => value.includes(key));
}
