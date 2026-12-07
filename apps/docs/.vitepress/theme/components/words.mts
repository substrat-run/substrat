/**
 * The words a figure is drawn in.
 *
 * The site says D-75's words: app, published module, driver. A book edition keeps the
 * words it was written in, and its figures are these same components (on the site, in
 * the printable edition and in the EPUB), so a figure the book draws must read the way
 * the chapter around it does. A book page passes `words="edition"`; every other page
 * passes nothing and gets D-75's words.
 *
 * Each content module that changed its words keeps a frozen copy of the old ones as an
 * `EDITION` table: pairs of the text it renders now and the text the edition printed.
 * A pair whose `now` holds no space replaces only a whole string (a band's name, a
 * title), so a short word cannot rewrite a sentence it happens to appear in. Longer
 * pairs replace text inside a string, longest first. `test/figure-words.test.mts` holds
 * every pair to text its module still renders, so a table cannot outlive its words.
 */

/** `d75` on the site; `edition` on a book page. */
export type Words = 'd75' | 'edition';

/** Pairs of [the text a module renders now, the text the book's edition printed]. */
export type Edition = readonly (readonly [now: string, then: string])[];

/** The words a component's props ask for. */
export const wordsOf = (props?: { readonly words?: unknown }): Words =>
  props?.words === 'edition' ? 'edition' : 'd75';

const whole = (now: string) => !/\s/.test(now);

/** One string in the edition's words. */
export function inEdition(text: string, edition: Edition): string {
  for (const [now, then] of edition) if (whole(now) && text === now) return then;
  let out = text;
  const within = edition.filter(([now]) => !whole(now)).sort((a, b) => b[0].length - a[0].length);
  for (const [now, then] of within) out = out.split(now).join(then);
  return out;
}

/** A component's content, every string in it in the words asked for. */
export function inWords<T>(value: T, words: Words, edition: Edition): T {
  if (words !== 'edition') return value;
  const walk = (v: unknown): unknown =>
    typeof v === 'string'
      ? inEdition(v, edition)
      : Array.isArray(v)
        ? v.map(walk)
        : v !== null && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
          : v;
  return walk(value) as T;
}
