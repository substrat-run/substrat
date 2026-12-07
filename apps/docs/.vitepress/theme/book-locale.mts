/**
 * Where the language switch on a book page goes.
 *
 * The site has two locales (config.mts) but only one translated section: the book,
 * English at `/book/` and Swedish at `/sv/bok/`. VitePress's own switch would offer
 * Swedish on every page and build the link by swapping the locale prefix, so
 * `/guide/faq` would offer `/sv/guide/faq` and `/book/03-one-request` would offer
 * `/sv/book/03-one-request` — neither exists. This is the rule instead: on a book page,
 * the same chapter in the other language when it exists there, and that edition's
 * front page when it does not. Anywhere else, no switch at all.
 *
 * Pure, and free of Vue and `node:*`, so `langs.ts` can run it in the browser and a
 * test can run it in node. The slugs each edition has come in through `themeConfig`
 * (`bookSlugs` in config.mts), because the browser cannot list a directory.
 */

export interface BookSlugs {
  /** English chapter slugs: `index`, `01-why-a-substrate`, … */
  en: string[];
  /** Swedish slugs translated so far, plus the Swedish-only `ordlista`. */
  sv: string[];
}

export interface Counterpart {
  /** The locale key the link belongs to: `root` (English) or `sv`. */
  locale: 'root' | 'sv';
  /** Site-absolute route, without an extension. */
  link: string;
}

const route = (base: string, slug: string): string => (slug === 'index' ? base : `${base}${slug}`);

/**
 * The other edition's page for `relativePath` (VitePress's `page.relativePath`, such as
 * `book/05-one-event.md` or `sv/bok/index.md`), or `undefined` off the book.
 */
export function bookCounterpart(relativePath: string, slugs: BookSlugs): Counterpart | undefined {
  const en = /^book\/([^/]+)\.md$/.exec(relativePath);
  if (en) {
    const slug = en[1]!;
    return { locale: 'sv', link: route('/sv/bok/', slugs.sv.includes(slug) ? slug : 'index') };
  }
  const sv = /^sv\/bok\/([^/]+)\.md$/.exec(relativePath);
  if (sv) {
    const slug = sv[1]!;
    return { locale: 'root', link: route('/book/', slugs.en.includes(slug) ? slug : 'index') };
  }
  return undefined;
}
