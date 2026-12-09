/**
 * The book's language editions: English at `/book/`, Swedish at `/sv/bok/`.
 *
 * One record per edition, read by everything that differs between them — the EPUB
 * (`epub.mts`: title page, identifier, language, file name), the `_headers` rule that
 * names its download (`headers.mts`), and the language switch on the book's pages
 * (`theme/book-locale.mts`, fed the translated slugs through `themeConfig`).
 *
 * The chapter list is NOT here. English chapters are `bookChapters()` and Swedish ones
 * are `svBookChapters()`, both in sidebar.mts, so the nav and every edition of the book
 * read one list per language.
 *
 * This module imports nothing, on purpose: headers.mts reads it, and it should not
 * pull the markdown renderer in to name a file.
 */

export interface Edition {
  /** `en` or `sv` — the EPUB's `xml:lang` and `dc:language`. */
  lang: string;
  /** Where the chapters are served: `/book/` or `/sv/bok/`. A chapter's slug follows it. */
  base: string;
  /** Where the EPUB is served, relative to the site root. */
  epub: string;
  /** The name the download is saved under (`Content-Disposition`). ASCII only. */
  download: string;
  /**
   * The book's identity, as readers use it. A stable URN per edition: a reader keyed
   * on it treats a changed one as a different book, and the two languages ARE two
   * books, each with its own reading position.
   */
  id: string;
  title: string;
  /** The title as the title page sets it, already XHTML: one line break, no more. */
  titleHtml: string;
  subtitle: string;
  /** `dc:description` in the package document. */
  description: string;
  /** The contents page heading and its landmark. */
  contents: string;
  /** The landmark that points at the first chapter. */
  startOfContent: string;
  /** The cover asset, relative to the docs root. */
  cover: string;
}

export const ENGLISH: Edition = {
  lang: 'en',
  base: '/book/',
  epub: 'book.epub',
  download: 'substrat-end-to-end.epub',
  id: 'urn:uuid:5f3b9c62-8a4e-4d17-9f21-7c6e0b2a4d83',
  title: 'Substrat, end to end',
  titleHtml: 'Substrat,<br/>end to end',
  subtitle: 'How the pieces join — fifteen chapters, front to back.',
  description:
    'How Substrat works, end to end: the path of one request, the life of one event, the two clocks, and everything a reference page cannot say about how the pieces join.',
  contents: 'Contents',
  startOfContent: 'Start of content',
  cover: 'assets/book-cover.png',
};

export const SWEDISH: Edition = {
  lang: 'sv',
  base: '/sv/bok/',
  epub: 'sv/bok.epub',
  download: 'substrat-fran-borjan-till-slut.epub',
  id: 'urn:uuid:9c41e7d0-3b6a-4f85-a2d9-6e0f18c4b357',
  title: 'Substrat från början till slut',
  titleHtml: 'Substrat<br/>från början till slut',
  subtitle: 'Hur delarna hänger ihop – femton kapitel, från pärm till pärm.',
  description:
    'Hur Substrat fungerar från början till slut: vägen för ett anrop, livet för en händelse, de två klockorna och allt som en referenssida inte kan säga om hur delarna hänger ihop.',
  contents: 'Innehåll',
  startOfContent: 'Början av innehållet',
  cover: 'assets/book-cover-sv.png',
};

export const EDITIONS: readonly Edition[] = [ENGLISH, SWEDISH];
