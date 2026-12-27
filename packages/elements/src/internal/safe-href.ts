/**
 * The one rule for a link whose address came from data: a hash, a path, an http(s) address, or a
 * mail (`mailto:`) or phone (`tel:`) address is a link; anything else (`javascript:`, `data:`,
 * padded or mixed-case spellings of them) is not, and it is drawn without a `href`. Read with `URL` against a base, so a relative
 * address passes and the parser, not a pattern, decides what a scheme is.
 */
export function safeHref(href: string): string | undefined {
  try {
    const { protocol } = new URL(href, 'https://base.invalid/');
    return protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:' || protocol === 'tel:' ? href : undefined;
  } catch {
    return undefined;
  }
}
