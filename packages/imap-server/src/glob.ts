/** The most wildcards a LIST pattern may keep once runs of them are collapsed. */
export const MAX_WILDCARDS = 16;

/** Steps taken, for a test that holds the matcher to the size of its input. */
export interface Meter {
  steps: number;
}

/** Runs of wildcards mean one: `**` and `*%` are `*`, `%%` is `%`. */
export function collapseWildcards(p: string): string {
  return p.replace(/[*%]{2,}/g, (run) => (run.includes('*') ? '*' : '%'));
}

/**
 * LIST's pattern against a folder name: `*` matches anything, `%` anything but the hierarchy delimiter
 * `/`. A dynamic programme over the pattern and the name, so the cost is their product and no pattern
 * can make it more: a client chooses both the pattern and, by naming folders, the names.
 */
export function matchGlob(pattern: string, name: string, meter?: Meter): boolean {
  const p = collapseWildcards(pattern);
  // reach[j]: the first i characters of the name are matched by the first j of the pattern.
  let reach = new Uint8Array(p.length + 1);
  reach[0] = 1;
  for (let j = 1; j <= p.length; j++) reach[j] = reach[j - 1]! && (p[j - 1] === '*' || p[j - 1] === '%') ? 1 : 0;
  for (let i = 1; i <= name.length; i++) {
    const next = new Uint8Array(p.length + 1);
    for (let j = 1; j <= p.length; j++) {
      if (meter) meter.steps++;
      const c = p[j - 1]!;
      if (c === '*') next[j] = next[j - 1]! | reach[j]!;
      else if (c === '%') next[j] = next[j - 1]! | (name[i - 1] !== '/' ? reach[j]! : 0);
      else next[j] = reach[j - 1]! && c === name[i - 1] ? 1 : 0;
    }
    reach = next;
  }
  return reach[p.length] === 1;
}

export const wildcardCount = (p: string): number => (collapseWildcards(p).match(/[*%]/g) ?? []).length;
