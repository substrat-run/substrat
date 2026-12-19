/**
 * The places an operator opened last, kept in this browser so the search palette can offer them
 * for an empty field. What is stored is a kind, an id and a name: enough to draw a row and link
 * to it, and nothing else about the place or the person. It is cleared on sign-out.
 */

export type RecentKind = 'tenant' | 'scope' | 'app';

export interface Recent {
  kind: RecentKind;
  /** A tenant or scope id; an app's slug. */
  id: string;
  name: string;
}

export const RECENT_KEY = 'substrat.console.recent.v1';
export const RECENT_MAX = 8;

/** The slice of `Storage` this uses, so a test passes a Map and a browser with storage off passes nothing. */
export type RecentStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function browserStore(): RecentStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    // Storage disabled: reading the property itself throws in some browsers.
    return null;
  }
}

const KINDS: RecentKind[] = ['tenant', 'scope', 'app'];

function isRecent(v: unknown): v is Recent {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return KINDS.includes(r['kind'] as RecentKind) && typeof r['id'] === 'string' && r['id'] !== '' && typeof r['name'] === 'string';
}

/** What is stored, or nothing: a value that is not the shape written (an old build, a hand edit) is ignored, not trusted. */
export function readRecents(store: RecentStore | null = browserStore()): Recent[] {
  try {
    const raw = store?.getItem(RECENT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isRecent).map((r) => ({ kind: r.kind, id: r.id, name: r.name })).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** `entry` first, any earlier copy of it dropped, the oldest past `RECENT_MAX` let go. */
export function pushRecent(list: Recent[], entry: Recent): Recent[] {
  // Rebuilt from the three fields, so nothing else on the object it was handed is ever written.
  return [{ kind: entry.kind, id: entry.id, name: entry.name }, ...list.filter((r) => !(r.kind === entry.kind && r.id === entry.id))].slice(0, RECENT_MAX);
}

export function recordRecent(entry: Recent, store: RecentStore | null = browserStore()): void {
  if (!store) return;
  try {
    const prev = readRecents(store);
    const next = pushRecent(prev, entry);
    // Unchanged: opening the same place again must not rewrite storage on every render of it.
    if (JSON.stringify(prev) !== JSON.stringify(next)) store.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Quota or private mode: a missing recent is not worth a failure.
  }
}

export function clearRecents(store: RecentStore | null = browserStore()): void {
  try {
    store?.removeItem(RECENT_KEY);
  } catch {
    /* nothing to clear */
  }
}
