/**
 * The inbox's reads as they were before #4361 row 8, kept for one day behind `?live=feed`
 * (`live-mode.ts`). Moved here unchanged from `views/Inbox.tsx`; removed with the switch.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type Conversation, type Paged } from '../../api.js';
import { useLiveReload } from '../../live.js';
import { PACE } from '../../pace.js';
import { SEARCH_MIN, searchRequestFor } from '../../search.js';
import { asked, askedForSearch, type DeskTag, type InboxData, type InboxQuestion, type Soon } from '../inbox-data.js';

export function useLegacyInboxData({ filters, term, tag, inbox, soonWindow, onNewList }: InboxQuestion): InboxData {
  const [vocabulary, setVocabulary] = useState<DeskTag[]>([]);
  const [page, setPage] = useState<Paged<Conversation> | null>(null);
  /**
   * How many pages deep the list is walked, kept in a ref rather than in state.
   *
   * A refresh re-walks to it, so it has to be readable inside `load` — and it must not
   * be a dependency of `load`, or appending a page would re-run the filter effect and
   * blank the very list it just grew.
   */
  const depth = useRef(1);
  /** A "Load more" in flight. Also what holds the background tick off (see below). */
  const [loadingMore, setLoadingMore] = useState(false);
  /** A page that did not arrive, said beside the button rather than over the list. */
  const [moreError, setMoreError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [soon, setSoon] = useState<Soon | null>(null);
  const [soonError, setSoonError] = useState<string | null>(null);
  const latestSoon = useRef(0);
  const told = useRef(onNewList);
  told.current = onNewList;

  /**
   * The newest request wins.
   *
   * Two filter changes in quick succession are two requests, and nothing orders their
   * responses — so the slower first one could land last and repaint the list with the
   * filter the user had already moved off. A sequence number is enough: a response
   * that is not the latest is dropped rather than applied.
   */
  const latest = useRef(0);

  const load = useCallback(
    (fromFilters = false) => {
      // A term over the ceiling asks for nothing, and the list on screen stays as it is:
      // falling through to the unfiltered read would replace the search with the whole
      // inbox, and the search itself would come back a 400. The hint says why.
      if (searchRequestFor(term) === 'none') return;
      if (fromFilters) {
        setPage(null);
        setMoreError(null);
        // A different question is a different list, so the walk starts over. Without
        // this a filter change would re-walk pages of the read it just left.
        depth.current = 1;
      }
      const seq = ++latest.current;
      const searching = term.length >= SEARCH_MIN;
      const want = depth.current;
      // A tag is its own read, and the exclusive one: picking it put the filters and
      // the box down (see `choose`), so there is nothing else to send with it.
      const first = () =>
        tag !== ''
          ? api.listConversationsByTag({ tag })
          : searching
            ? api.searchConversations(askedForSearch(filters, term))
            : api.listConversations(asked(filters));

      // Re-walk to `want`, one `follow` per page the agent had already asked for. The
      // total belongs to the read, not to the page, so the head's is the one kept —
      // and it stays `null` for the two reads that do not declare one.
      const walked = async (): Promise<Paged<Conversation>> => {
        let p = await first();
        for (let i = 1; i < want && p.next !== null; i++) {
          // Stop the moment this read is superseded. The guard below would drop the
          // result anyway; without this, a filter change mid-walk still pays for every
          // remaining page of a list nobody is going to see.
          if (seq !== latest.current) break;
          const more = await api.follow<Conversation>(p.next);
          p = { entries: [...p.entries, ...more.entries], next: more.next, total: p.total };
        }
        return p;
      };

      walked()
        .then((p) => {
          if (seq !== latest.current) return;
          setPage(p);
          // Only a deliberate filter change moves the cursor. A background refresh
          // that reset it would drag the selection back to the top mid-keystroke.
          if (fromFilters) told.current();
          // A success means whatever failed before is over; leaving the banner up
          // makes a working screen look broken.
          setError(null);
        })
        .catch((e: Error) => {
          if (seq !== latest.current) return;
          setError(e.message);
        });
    },
    [filters, term, tag],
  );

  /**
   * The page after the ones on screen, appended.
   *
   * Appended rather than swapped: an inbox is read top to bottom, and a second page
   * that replaced the first would make the walk a thing you navigate instead of a list
   * you scroll. `follow` takes the cursor the read handed back — filters, term and page
   * size all travel inside it, so there is nothing to restate and no second pagination
   * to invent.
   */
  const more = useCallback(() => {
    const cursorUrl = page?.next;
    if (cursorUrl == null || loadingMore) return;
    /*
     * An append is a read like any other, so it takes the next sequence number rather
     * than borrowing the current one.
     *
     * Two things fall out, and the second is the reason. It is still dropped if a
     * filter moves under it — those rows would belong to a list nobody is looking at.
     * And it SUPERSEDES a background tick that was already in flight when the click
     * happened: `loadingMore` holds the next tick off, but not one that had already
     * gone out, and that one would have landed a moment later carrying `depth - 1`
     * pages and quietly taken the appended page back off the screen.
     */
    const seq = ++latest.current;
    setLoadingMore(true);
    api
      .follow<Conversation>(cursorUrl)
      .then((p) => {
        if (seq !== latest.current) return;
        depth.current += 1;
        setPage((current) =>
          current === null
            ? current
            : { entries: [...current.entries, ...p.entries], next: p.next, total: current.total },
        );
        setMoreError(null);
      })
      // Its own message, not `error`: that one draws the "Could not load the inbox"
      // wall INSTEAD of the list, and a page that failed to arrive is no reason to
      // take away the pages that did.
      .catch((e: Error) => {
        if (seq !== latest.current) return;
        setMoreError(e.message);
      })
      .finally(() => setLoadingMore(false));
  }, [page, loadingMore]);

  /**
   * The vocabulary behind the tag chip. The same key as the inbox
   * (`conversation:read`), so whoever can see this screen can see its tags — and a
   * failed read leaves the chip out rather than putting a banner over a working list.
   */
  const loadTags = useCallback(() => {
    api
      .listTags()
      .then((r) => setVocabulary(r.tags))
      .catch(() => setVocabulary([]));
  }, []);

  const loadSoon = useCallback(() => {
    if (!inbox) return;
    const seq = ++latestSoon.current;
    api.breachingSoon({ withinMinutes: soonWindow })
      .then((r) => { if (seq === latestSoon.current) { setSoon(r); setSoonError(null); } })
      .catch((e: Error) => { if (seq === latestSoon.current) setSoonError(e.message); });
  }, [inbox, soonWindow]);

  // A filter change blanks the list; a background tick must not.
  useEffect(() => load(true), [load]);
  useEffect(() => { setSoon(null); setSoonError(null); loadSoon(); }, [loadSoon]);
  // The vocabulary rides the same tick as the list: a tag added in the rail is
  // pickable here on the next one, without a reload.
  useLiveReload(() => {
    // Held off mid-append: a tick bumps the sequence number, and the page in flight
    // was asked for against the read before it — so the click would be swallowed.
    // `false` says so, and a pushed refresh is retried once the append has settled.
    if (loadingMore) return false;
    load();
    loadTags();
    loadSoon();
  }, PACE.inbox);
  useEffect(() => {
    loadTags();
  }, [loadTags]);

  return {
    page: page && { entries: page.entries, hasMore: page.next != null, total: page.total },
    error,
    more,
    loadingMore,
    moreError,
    vocabulary,
    soon,
    soonError,
    after: async (write) => {
      await write();
      load();
      loadSoon();
    },
  };
}
