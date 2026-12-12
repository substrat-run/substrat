/**
 * What the inbox shows, named (#4361 row 8): the list, the tag vocabulary behind the tag chip and the
 * service levels due soon. `@substrat-run/app-client` asks for them together, again when the scope
 * signals that one changed, and on its poll when it cannot hear signals. "Load more" asks for one page
 * more, and a re-read walks as deep as the list has been walked. `views/legacy/inbox-data.ts` is the
 * old path behind `?live=feed`.
 */
import { useEffect, useRef, useState } from 'react';
import { act, api, reads, useLive, type Conversation } from '../api.js';
import { SEARCH_MIN, searchRequestFor } from '../search.js';

/**
 * Each chip is one declared filter column.
 *
 * `''` means "do not send it" — the operation's inputs are optional, and an undefined
 * column is the difference between "every state" and "no state at all".
 */
export interface Filters {
  state: string;
  assignee: string;
  channel: string;
  priority: string;
  /** Not a chip — set by picking a person out of the search results (#1081). */
  contact_id: string;
}

/** Drop the empties; the rest is exactly the operation's declared input. */
export const asked = (f: Filters) =>
  Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '')) as Parameters<
    typeof api.listConversations
  >[0];

/**
 * The same narrowings, minus the one the search read does not declare.
 *
 * `contact_id` is a filter on the WALK — one person's history — and the search is
 * free text across the desk. Picking a person clears the box and typing clears the
 * person, so the two never both apply; this cast is what keeps that true at the
 * type level rather than by hoping.
 */
export const askedForSearch = (f: Filters, q: string) => {
  const { contact_id: _person, ...rest } = f;
  return { q, ...asked({ ...rest, contact_id: '' }) } as Parameters<
    typeof api.searchConversations
  >[0];
};

/** One entry of the desk's tag vocabulary, as `list-tags` hands it back. */
export type DeskTag = Awaited<ReturnType<typeof api.listTags>>['tags'][number];

export type Soon = Awaited<ReturnType<typeof api.breachingSoon>>;

/**
 * The list as the screen draws it. `total` is there ONLY where the read declares one: `hasMore` is
 * "this is not the end", `total: null` is "this read does not count", and collapsing either into the
 * entry count is how the footer came to claim "Showing 50 of 50" over a match set of 300.
 */
export interface InboxPage {
  entries: Conversation[];
  hasMore: boolean;
  total: number | null;
}

export interface InboxQuestion {
  filters: Filters;
  /** The search term, settled. */
  term: string;
  /** The tag the list is narrowed to, or `''`. */
  tag: string;
  /** Whether the caller may read the inbox at all; nothing is asked for otherwise. */
  inbox: boolean;
  soonWindow: 15 | 60 | 240;
  /** A different question was asked: the screen moves its cursor back to the top. */
  onNewList(): void;
}

export interface InboxData {
  /** `null` until the list for the question on screen has arrived. */
  page: InboxPage | null;
  /** Why the list could not be read. It replaces the list. */
  error: string | null;
  more(): void;
  loadingMore: boolean;
  /** A page or a re-read that did not arrive, said beside the button rather than over the list. */
  moreError: string | null;
  vocabulary: DeskTag[];
  soon: Soon | null;
  soonError: string | null;
  /** A write, after which everything shown is read again. Throws what the write threw. */
  after(write: () => Promise<unknown>): Promise<void>;
}

const NO_TAGS: DeskTag[] = [];

export function useInboxData({ filters, term, tag, inbox, soonWindow, onNewList }: InboxQuestion): InboxData {
  // A tag is its own read, and the exclusive one: picking it put the filters and the box down.
  const question = !inbox || searchRequestFor(term) === 'none'
    ? undefined
    : tag !== ''
      ? reads.listConversationsByTag({ tag })
      : term.length >= SEARCH_MIN
        ? reads.searchConversations(askedForSearch(filters, term))
        : reads.listConversations(asked(filters));
  // A term over the ceiling asks for nothing, and the list on screen stays as it is: falling through
  // to the unfiltered read would replace the search with the whole inbox. The hint says why.
  const kept = useRef(question);
  if (question) kept.current = question;
  const watched = inbox ? (question ?? kept.current) : undefined;
  const list = useLive(watched);
  const tags = useLive(inbox ? reads.listTags() : undefined);
  const soon = useLive(inbox ? reads.breachingSoon({ withinMinutes: soonWindow }) : undefined);

  const key = watched ? JSON.stringify([watched.operation, watched.input]) : '';
  const told = useRef(onNewList);
  told.current = onNewList;
  useEffect(() => {
    if (key !== '') told.current();
  }, [key]);

  // "Loading…" on the button for the page it asked for, not for every background re-read.
  const [askedMore, setAskedMore] = useState(false);
  const refreshing = list.status === 'ready' && list.refreshing;
  const wasRefreshing = useRef(false);
  useEffect(() => {
    if (wasRefreshing.current && !refreshing) setAskedMore(false);
    wasRefreshing.current = refreshing;
  }, [refreshing]);
  const loadingMore = askedMore && refreshing;

  return {
    page: list.status === 'ready' ? { entries: list.data, hasMore: list.hasMore, total: list.total ?? null } : null,
    error: list.status === 'refused' || list.status === 'failed' ? list.error.message : null,
    more: () => {
      if (list.status !== 'ready' || !list.hasMore || loadingMore) return;
      setAskedMore(true);
      list.more();
    },
    loadingMore,
    moreError: list.status === 'ready' ? (list.error?.message ?? null) : null,
    // A failed read leaves the chip out rather than putting a banner over a working list.
    vocabulary: tags.status === 'ready' ? tags.data.tags : NO_TAGS,
    soon: soon.status === 'ready' ? soon.data : null,
    soonError: soon.error?.message ?? null,
    after: async (write) => {
      await act(write);
    },
  };
}
