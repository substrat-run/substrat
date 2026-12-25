/**
 * The Notes plugin, reached through this app AS the person signed in here (#3161): the routes the
 * app's own screens read the plugin from (`app/src/notes-plugin.tsx`). One definition, mounted by
 * the generated entry (`src/export-routes.ts`, through `door.peerAs`) and by the node app the Notes
 * pair's suites drive (`demos/notes/src/todo-calls.ts`, through the dev issuer's `devDelegate`).
 *
 * The browser talks to this app only, with its own session. This app keeps that session's refresh
 * token, trades it at the issuer for a token addressed to Notes, and Notes' door admits the person
 * the token names, as their own sign-in there would. What the call may do is capped by Notes'
 * `delegations`: the notepad's keys and `item-note:read`. Nothing here names a principal: the
 * person is whoever the session is.
 *
 * An item note is for the people who may see its list, and this app is who says so. Notes' own
 * door asks it with a peer call (`todo/vouch-access`); a call made as the person does not pass that
 * door, so these routes ask the same question here, as the person: a list's notes are read only
 * after the person's own read of that list succeeds. Writing an item note is not delegated, so it
 * stays at Notes' own door and has no route here.
 */
import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { errorCodeOf } from '@substrat-run/contracts';
import type { ScopeStub } from '@substrat-run/kernel';

/** Where the plugin is reached on this app's own origin. */
export const NOTES_VIA_TODO = '/api/plugins/notes';

export interface NotesPluginRoutes {
  /**
   * Call one member of the notepad contract (`add`, `list`, `itemNotes`) as the person this request is
   * signed in as, at whichever install this app's install is bound to for it (D-89). This app names
   * neither that app nor its operations.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  notes(c: Context<any>, member: 'add' | 'list' | 'itemNotes', input: unknown): Promise<unknown>;
  /** This app's scope as the same person: what decides whether they may see a list. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  scope(c: Context<any>): Promise<Pick<ScopeStub, 'invoke'>>;
}

/** How many pages of item notes one read walks before it says it stopped: 20 × 100 notes. */
const ITEM_NOTE_PAGES = 20;

/** The answers that mean "not a list this person may see": refused, binned, or not there. */
const NOT_SEEN = new Set(['permission_denied', 'forbidden', 'not_found']);

const itemNote = z.object({ list_id: z.string() }).passthrough();
const itemNotePage = z.object({ entries: z.array(itemNote), nextCursor: z.string().nullable() });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mountNotesPlugin(app: Hono<any, any, any>, { notes, scope }: NotesPluginRoutes): void {
  /**
   * Whether the person sees the list here: their own read of the list itself (`todo/get-list`),
   * which reads one row and counts nothing. A list they own or were shared passes; one they were
   * not shared, one in the bin and one that does not exist are refused alike, so the answer says
   * nothing about which ids are real.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sees = async (c: Context<any>, listId: string): Promise<boolean> => {
    try {
      await (await scope(c)).invoke('todo/get-list', { listId });
      return true;
    } catch (error) {
      if (NOT_SEEN.has(errorCodeOf(error) ?? '')) return false;
      throw error;
    }
  };

  /**
   * Item notes as the person, every page up to `ITEM_NOTE_PAGES`, so a screen counting an item's
   * notes counts them all. `capped` says the walk stopped first, and the screen says so.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const itemNotes = async (c: Context<any>, input: { listId?: string; order?: 'desc' }) => {
    const entries: z.infer<typeof itemNote>[] = [];
    let cursor: string | null = null;
    for (let n = 0; n < ITEM_NOTE_PAGES; n++) {
      const page = itemNotePage.parse(
        await notes(c, 'itemNotes', { ...input, limit: 100, ...(cursor ? { cursor } : {}) }),
      );
      entries.push(...page.entries);
      cursor = page.nextCursor;
      if (!cursor) return { entries, capped: false };
    }
    return { entries, capped: true };
  };

  /** The notepad, read as the person: `{ entries, nextCursor }`, one page. */
  app.get(`${NOTES_VIA_TODO}/notes`, async (c) => {
    const limit = z.coerce.number().int().min(1).max(100).optional().safeParse(c.req.query('limit') ?? undefined);
    return c.json(await notes(c, 'list', limit.success && limit.data !== undefined ? { limit: limit.data } : {}));
  });

  /** A note written on the notepad as the person: Notes records them as its author. */
  app.post(`${NOTES_VIA_TODO}/notes`, async (c) => {
    const body = z.object({ text: z.string().min(1) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new HTTPException(400, { message: 'text is required' });
    return c.json(await notes(c, 'add', { text: body.data.text }));
  });

  /** One list's item notes, once the person's own read of the list succeeds here. */
  app.get(`${NOTES_VIA_TODO}/lists/:listId/item-notes`, async (c) => {
    const listId = c.req.param('listId');
    if (!(await sees(c, listId))) throw new HTTPException(403, { message: 'not a list you may see' });
    return c.json(await itemNotes(c, { listId }));
  });

  /**
   * Every item note the person may see, across lists: the notes read newest first, then each list
   * they are on read once as the person, and only the seen lists' notes answered.
   */
  app.get(`${NOTES_VIA_TODO}/item-notes`, async (c) => {
    const page = await itemNotes(c, { order: 'desc' });
    const seen = new Set<string>();
    for (const listId of new Set(page.entries.map((n) => n.list_id))) {
      if (await sees(c, listId)) seen.add(listId);
    }
    return c.json({ entries: page.entries.filter((n) => seen.has(n.list_id)), capped: page.capped });
  });
}
