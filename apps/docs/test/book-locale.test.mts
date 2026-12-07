/**
 * The book's language switch (theme/book-locale.mts) and the Swedish chapter list it
 * reads. The switch exists only on book pages and follows the chapter, falling back to
 * the other edition's front page where the chapter is not translated yet.
 */
import { describe, expect, it } from 'vitest';
import { bookCounterpart } from '../.vitepress/theme/book-locale.mjs';
import { bookChapters, chapterSlug, svBookChapters } from '../.vitepress/sidebar.mjs';

const slugs = { en: ['index', '01-why-a-substrate', '05-one-event'], sv: ['index', '05-one-event', 'ordlista'] };

describe('the language switch', () => {
  it.each([
    ['book/index.md', { locale: 'sv', link: '/sv/bok/' }],
    ['book/05-one-event.md', { locale: 'sv', link: '/sv/bok/05-one-event' }],
    ['book/01-why-a-substrate.md', { locale: 'sv', link: '/sv/bok/' }],
    ['sv/bok/05-one-event.md', { locale: 'root', link: '/book/05-one-event' }],
    ['sv/bok/index.md', { locale: 'root', link: '/book/' }],
    ['sv/bok/ordlista.md', { locale: 'root', link: '/book/' }],
  ])('%s → the other edition', (path, expected) => {
    expect(bookCounterpart(path, slugs)).toEqual(expected);
  });

  it.each(['guide/faq.md', 'index.md', 'changelog/2026-w46.md', 'sv/index.md'])(
    'offers nothing off the book (%s)',
    (path) => {
      expect(bookCounterpart(path, slugs)).toBeUndefined();
    },
  );
});

describe('the Swedish chapters', () => {
  it('follow the English order, translated chapters only', () => {
    const english = bookChapters().map((c) => chapterSlug(c.link));
    const swedish = svBookChapters().map((c) => chapterSlug(c.link, '/sv/bok/'));
    expect(swedish[0]).toBe('index');
    expect(english.filter((s) => swedish.includes(s))).toEqual(swedish);
  });
});
