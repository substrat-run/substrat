/**
 * VitePress's `useLangs`, replaced (config.mts aliases `../composables/langs` here).
 *
 * Every language menu the default theme draws — the flyout in the nav bar, the group
 * in the "…" menu on a narrow screen, and the list in the mobile nav — reads its links
 * from this one composable. Replacing it, rather than the three components, keeps the
 * theme's own markup and styling and changes only the links: on a book page, the same
 * chapter in the other language (`bookCounterpart`); anywhere else, none, so no menu
 * renders. `currentLang` is the theme's own, unchanged — the title link and the 404
 * page read it.
 *
 * The signature is the theme's (`{ correspondingLink }`), and the argument is accepted
 * and ignored: this switch always follows the page, because it only exists where it can.
 */
import { computed } from 'vue';
import { useData } from 'vitepress';
import { bookCounterpart, type BookSlugs } from './book-locale.mjs';

export function useLangs(_options: { correspondingLink?: boolean } = {}) {
  const { site, localeIndex, page, theme } = useData();

  const currentLang = computed(() => ({
    label: site.value.locales[localeIndex.value]?.label,
    link:
      site.value.locales[localeIndex.value]?.link ||
      (localeIndex.value === 'root' ? '/' : `/${localeIndex.value}/`),
  }));

  const localeLinks = computed(() => {
    const slugs = (theme.value as { bookSlugs?: BookSlugs }).bookSlugs;
    const other = slugs && bookCounterpart(page.value.relativePath, slugs);
    if (!other) return [];
    const label = site.value.locales[other.locale]?.label;
    if (!label) return [];
    // The theme adds `.html` itself only on its own links; without clean URLs a
    // chapter route needs it, and a directory route (`/sv/bok/`) does not.
    const ext = !site.value.cleanUrls && !other.link.endsWith('/') ? '.html' : '';
    return [{ text: label, link: `${other.link}${ext}` }];
  });

  return { localeLinks, currentLang };
}
