/**
 * The words for how many platform addresses a team keeps (#5796): what a delete would release, said before it is
 * confirmed, and what it did release, which may differ when another app was archived in between.
 */
export interface KeptAddressForecast {
  kept: number;
  limit: number;
  releases: string[];
}

/** Said above the names a delete or a retire would release; null when it would release none. */
export function releasesWords({ kept, limit, releases }: KeptAddressForecast): string | null {
  if (releases.length === 0) return null;
  const which = releases.length === 1 ? 'the address kept longest is' : `the ${releases.length} addresses kept longest are`;
  return `Your team keeps ${kept} address${kept === 1 ? '' : 'es'} of archived apps and may keep ${limit}, so ${which} released. Another team can then take ${releases.length === 1 ? 'it' : 'them'}:`;
}

/** Appended to the answer of a delete or a retire. Empty when nothing was released. */
export function releasedWords(released: readonly string[] | undefined): string {
  if (!released?.length) return '';
  return ` To stay within your team's limit, ${released.join(', ')} ${released.length === 1 ? 'is' : 'are'} no longer kept for it.`;
}
