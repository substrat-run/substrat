/**
 * The one rule for a link whose address came from data: a hash, a path or an http(s) address is a
 * link, anything else (`javascript:`, `data:`, `mailto:`, padded or mixed-case spellings of them)
 * is not, and the item is drawn without a `href`. Read with `URL` against a base, so a relative
 * address passes and the parser, not a pattern, decides what a scheme is.
 */
export function safeHref(href: string): string | undefined {
  try {
    const { protocol } = new URL(href, 'https://base.invalid/');
    return protocol === 'http:' || protocol === 'https:' ? href : undefined;
  } catch {
    return undefined;
  }
}
