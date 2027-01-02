/**
 * The Notes plugin, inside this app: notes on each item, and a page of every note on the items of
 * lists you can see.
 *
 * Notes is another app of the workspace, with its own data, and no screens of its own: what a
 * person sees of it is drawn here. Its data never lands in Todo. This app reads it through its own
 * API (`src/notes-plugin-routes.ts`), which calls Notes as the person signed in here (#3161): the
 * browser talks to this app only, with this app's session, and Notes lets the person in by asking
 * Todo who they are. A note on an item is read only on a list the person can read here.
 *
 * Nothing here asks on a clock. Todo's own pages stay current through its socket (K-78), and what
 * Notes keeps is another app's data, which that socket does not signal. So each read here is made
 * when its page opens, when the tab is looked at again (which is also how a page recovers after
 * the socket was down), and when a Todo read the page shows has changed.
 *
 * It appears for exactly the people the plugin lets in. An admin switches a member on under
 * Plugins, and the next time the plugin asks Todo about them (within five minutes, thirty seconds
 * on the dev server) its features turn up here. Someone not switched on, or a workspace where the
 * plugin does not run, sees Todo as it is without it: no notes, and no word about them.
 *
 * The notepad is read and written here. A note on an item is read only: Notes lets this app read
 * those for a person, not write them, because a write would name a list nobody asked Todo about. It
 * is written at Notes' own door, which a Notes that runs inside Todo (D-84) does not have.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, reads, useLive, walk } from './api.js';

const BASE = '/api/plugins/notes';

/** A counter for a loader: `begin()` marks a load as the newest, and the returned check says if it still is. */
function useNewest() {
  const n = useRef(0);
  return useCallback(() => {
    const mine = ++n.current;
    return () => mine === n.current;
  }, []);
}

/** Run `refresh` when the tab comes back into view or the network comes back, and never on a timer. */
function useWhenLooked(refresh: () => unknown): void {
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === 'visible') void Promise.resolve(latest.current()).catch(() => {});
    };
    window.addEventListener('focus', look);
    // A read that failed offline is asked again when the network is back.
    window.addEventListener('online', look);
    document.addEventListener('visibilitychange', look);
    return () => {
      window.removeEventListener('focus', look);
      window.removeEventListener('online', look);
      document.removeEventListener('visibilitychange', look);
    };
  }, []);
}

export interface Note {
  id: string;
  author_id: string;
  text: string;
  created_at: string;
}

export interface ItemNote extends Note {
  item_id: string;
}

/**
 * Whether the plugin lets this person in, asked by reading one note. Re-asked when the tab is
 * looked at again, so switching someone on shows up without a reload, and never on a timer: an
 * idle page makes no request. Any failure, a plugin that
 * is not running included, is "off": nothing of it is drawn.
 */
export function useNotesPlugin(): boolean {
  const [on, setOn] = useState(false);
  const probe = useCallback(async () => {
    try {
      const res = await fetch(`${BASE}/notes?limit=1`, { credentials: 'same-origin', headers: { accept: 'application/json' } });
      setOn(res.ok);
    } catch {
      setOn(false);
    }
  }, []);
  useEffect(() => void probe(), [probe]);
  useWhenLooked(probe);
  return on;
}

/** Why the plugin refused, in its own words, else the status. */
async function refusal(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { detail?: string } | null;
  return body?.detail ?? `it answered ${res.status}`;
}

/** One list's item notes, grouped by item. `null` until read, and when the plugin will not say. */
export function useItemNotes(listId: string, on: boolean, changed?: unknown) {
  const [byItem, setByItem] = useState<Map<string, ItemNote[]> | null>(null);
  const newest = useNewest();
  const load = useCallback(async () => {
    const current = newest();
    if (!on) return setByItem(null);
    try {
      const res = await fetch(`${BASE}/lists/${encodeURIComponent(listId)}/item-notes`, { credentials: 'same-origin' });
      if (!current()) return;
      if (!res.ok) return setByItem(null);
      const { entries } = (await res.json()) as { entries: ItemNote[]; capped: boolean };
      if (!current()) return;
      const grouped = new Map<string, ItemNote[]>();
      for (const n of entries) grouped.set(n.item_id, [...(grouped.get(n.item_id) ?? []), n]);
      setByItem(grouped);
    } catch {
      if (current()) setByItem(null);
    }
  }, [listId, on, newest]);
  // `changed` is what the page shows of Todo's own data (the items of this list): when its socket
  // reports a new answer, the notes on those items are read again.
  useEffect(() => void load(), [load, changed]);
  useWhenLooked(load);
  return { byItem };
}

/** An item's notes: a count that opens them, and the notes. Nothing for an item with none. */
export function ItemNotesPanel({
  itemId,
  notes,
}: {
  itemId: string;
  notes: ReturnType<typeof useItemNotes>;
}) {
  const [open, setOpen] = useState(false);
  if (notes.byItem === null) return null;
  const mine = notes.byItem.get(itemId) ?? [];
  if (mine.length === 0) return null;
  return (
    <>
      <wa-button size="s" appearance="plain" onClick={() => setOpen(!open)}>
        {`Notes (${mine.length})`}
      </wa-button>
      {open ? (
        <div className="item-notes">
          {mine.map((n) => (
            <div className="item-note" key={n.id}>
              {n.text}
              <span className="muted">{new Date(n.created_at).toLocaleString()}</span>
            </div>
          ))}
          <p className="sub plugin-credit">From the Notes plugin. Seen by whoever this list is shared with and may use plugins.</p>
        </div>
      ) : null}
    </>
  );
}

/** A note's item, as Todo has it now: its text and whether it is done, or gone. */
type ItemState = { text: string; done: boolean } | 'deleted';

/**
 * The Notes tab: every note the plugin keeps on items of lists you can see, grouped by list and
 * item, each item read from Todo as it is now.
 *
 * The two halves come from two apps. The notes are the plugin's; the lists and items are Todo's,
 * and the note holds only the item's id. So this is where the dependency shows: tick an item off
 * and its notes follow it as done, delete it and the note is still the plugin's, now on an item
 * Todo no longer has, and bin the list and Todo stops vouching for it, so its notes leave here.
 */
export function NotesPage({ lists, me }: { lists: () => Promise<{ id: string; name: string }[]>; me: string }) {
  // Todo's own answer this page rests on, kept current by its socket: when the person's lists move
  // (a share revoked, a list binned), the notes are read again and Todo's vouching is asked afresh.
  const changed = useLive(reads.myLists({})).data;
  type Group = { listId: string; name: string; items: { itemId: string; state: ItemState; notes: ItemNote[] }[] };
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [capped, setCapped] = useState(false);

  const newest = useNewest();
  const load = useCallback(async () => {
    const current = newest();
    try {
      const res = await fetch(`${BASE}/item-notes`, { credentials: 'same-origin' });
      if (!current()) return;
      if (!res.ok) {
        const why = await refusal(res);
        return current() ? setError(why) : undefined;
      }
      const body = (await res.json()) as { entries: (ItemNote & { list_id: string })[]; capped: boolean };
      const { entries } = body;
      const names = new Map((await lists()).map((l) => [l.id, l.name]));
      if (!current()) return;
      const byList = new Map<string, Map<string, ItemNote[]>>();
      for (const n of entries) {
        const items = byList.get(n.list_id) ?? new Map<string, ItemNote[]>();
        items.set(n.item_id, [...(items.get(n.item_id) ?? []), n]);
        byList.set(n.list_id, items);
      }
      const next: Group[] = [];
      for (const [listId, items] of byList) {
        const states = await itemStates(listId);
        if (!current()) return;
        next.push({
          listId,
          name: names.get(listId) ?? 'A list',
          items: [...items].map(([itemId, notes]) => ({ itemId, state: states.get(itemId) ?? 'deleted', notes })),
        });
      }
      setCapped(body.capped);
      setGroups(next);
      setError(null);
    } catch {
      if (current()) setError('the Notes plugin is not running');
    }
  }, [lists, newest]);
  // A share revoked or a list binned elsewhere: the next read leaves its notes out (Todo stops vouching).
  useEffect(() => void load(), [load, changed]);
  useWhenLooked(load);

  return (
    <section>
      <Notepad me={me} />
      <p className="sub">
        Notes on the items of lists you can see, from the Notes plugin. The plugin keeps the notes and only each
        item's id; the item itself is read from Todo as it is now.
      </p>
      {error ? (
        <wa-callout class="error" variant="warning" size="s">
          <strong>Notes is not available to you. </strong>
          {error}
        </wa-callout>
      ) : null}
      {capped ? <p className="sub">Showing the newest notes; there are more than this page reads.</p> : null}
      {groups && groups.length === 0 ? (
        <div className="card">
          <p className="empty">No notes yet on the items of lists you can see.</p>
        </div>
      ) : null}
      {(groups ?? []).map((g) => (
        <div className="card note-group" key={g.listId}>
          <div className="row">
            <a href={`#/list/${g.listId}`}>{g.name}</a>
          </div>
          {g.items.map((i) => (
            <div className="row note-item" key={i.itemId}>
              <div>
                {i.state === 'deleted' ? (
                  <span className="muted">An item deleted in Todo. The plugin still keeps its notes.</span>
                ) : (
                  <span className={i.state.done ? 'done' : undefined}>{i.state.text}</span>
                )}
                {i.notes.map((n) => (
                  <div className="item-note" key={n.id}>
                    {n.text}
                    <span className="muted">{new Date(n.created_at).toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}

/** The workspace's notepad: everyone the plugin lets in reads it, and a note is its writer's. */
export function Notepad({ me }: { me: string }) {
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const newest = useNewest();
  const load = useCallback(async () => {
    const current = newest();
    const res = await fetch(`${BASE}/notes?limit=100`, { credentials: 'same-origin' }).catch(() => null);
    // A refusal is the page's to say, below.
    if (!res?.ok || !current()) return;
    const { entries } = (await res.json()) as { entries: Note[] };
    if (current()) setNotes(entries);
  }, [newest]);
  useEffect(() => void load(), [load]);
  useWhenLooked(load);
  if (notes === null) return null;
  return (
    <div className="notepad">
      <div className="card">
        {notes.length === 0 ? <p className="empty">Nothing on the notepad yet.</p> : null}
        {notes.map((n) => (
          <div className="row" key={n.id}>
            <span>{n.text}</span>
            <span className="muted">
              {n.author_id === me ? 'You, ' : ''}
              {new Date(n.created_at).toLocaleString()}
            </span>
          </div>
        ))}
      </div>
      <form
        className="inline"
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const res = await fetch(`${BASE}/notes`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: text.trim() }),
          }).catch(() => null);
          if (!res?.ok) return setError(res ? await refusal(res) : 'the Notes plugin is not running');
          setError(null);
          setText('');
          form.reset();
          await load();
        }}
      >
        <wa-input name="note" placeholder="New note…" label="New note" class="wa-visually-hidden-label" onInput={(e) => setText((e.target as HTMLInputElement).value)} />
        <wa-button type="submit" variant="brand" disabled={!text.trim() || undefined}>
          Write
        </wa-button>
      </form>
      {error ? <p className="sub">The note was not kept: {error}</p> : null}
    </div>
  );
}

/**
 * Each item on a list as Todo has it now, every page of them: an item missing from the result is
 * read as deleted, so a list longer than one page must be read to its end.
 */
async function itemStates(listId: string): Promise<Map<string, ItemState>> {
  const items = await walk(await api.listItems({ listId, limit: 100 }));
  return new Map(items.map((i) => [i.id, { text: i.text, done: i.done === 1 }]));
}
