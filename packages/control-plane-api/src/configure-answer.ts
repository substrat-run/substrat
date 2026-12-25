/**
 * What an instance answers to a configure: the features it says it enforces (#4395). Only short
 * names are kept, so an answer cannot carry anything else back to the dashboard.
 */
export interface ConfigureAnswer {
  enforces: string[];
}

const ENFORCED_NAME = /^[a-z][a-z0-9-]{0,63}$/;

/** The `enforces` of an instance's answer, as names; anything else in it is dropped. */
export function enforcesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v): v is string => typeof v === 'string' && ENFORCED_NAME.test(v)))].slice(0, 32);
}
