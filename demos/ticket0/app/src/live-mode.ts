/**
 * Which path keeps the desk's pages current, for the day after they moved (#4361 row 8).
 *
 * `reads`, the default: a page names its reads with `useLive`, and `@substrat-run/app-client` asks
 * for them together over `POST /api/reads` and asks again when the scope signals that one changed.
 * `feed`: the pages run as they did before, each polling at its own pace and nudged by `/api/live`
 * (`views/legacy/`). `?live=feed` picks the old path and keeps it for this browser; `?live=reads`
 * goes back. Both go, with `views/legacy/`, `live.ts` and `feed.ts`, once the move has held a day.
 */
export type LiveMode = 'reads' | 'feed';

const KEY = 'ticket0.live';

type Kept = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function liveModeOf(search: string, kept: Kept | undefined): LiveMode {
  const asked = new URLSearchParams(search).get('live');
  try {
    if (asked === 'feed') kept?.setItem(KEY, 'feed');
    if (asked === 'reads') kept?.removeItem(KEY);
    if (asked === 'feed' || asked === 'reads') return asked;
    return kept?.getItem(KEY) === 'feed' ? 'feed' : 'reads';
  } catch {
    // Storage refused (a private window, say): the address alone decides.
    return asked === 'feed' ? 'feed' : 'reads';
  }
}

function storage(): Kept | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** Read once, before the first page is drawn: a page never changes path while it is open. */
export const LIVE_MODE: LiveMode =
  typeof location === 'undefined' ? 'reads' : liveModeOf(location.search, storage());
