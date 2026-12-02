/**
 * Notes on Todo's items, behind Todo's word: the three routes Notes serves of its own, outside
 * its declared operations. One definition, mounted by the generated entry (`src/entry-routes.ts`)
 * and by the node app the scenario suites drive (`src/app.ts`).
 *
 * A note on an item is for the people who may see that item, and only Todo knows who they are, so
 * every route asks it first (`todo/vouch-access`, a peer call as Notes) and answers 403 for a list
 * or item the caller may not see, or that does not exist: the same answer, so nobody learns which
 * ids are real. Todo not answering is 503, as for sign-in. The operations behind these have no
 * route of their own (`spec/model.ts`), so this door is the only way to them.
 */
import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ScopeStub } from '@substrat-run/kernel';
import { z } from 'zod';

/** Where Todo vouched for: a list, or an item (whose list it answers). */
export type VouchAt = { listId: string } | { itemId: string };

export interface ItemNoteRoutes {
  /**
   * The person signed in and let in here, and their scope stub. Throws as the door does: 401 for
   * nobody, 403 for a login Todo does not let in, 503 when Todo did not answer.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  caller(c: Context<any>): Promise<{ principal: string; scope: Pick<ScopeStub, 'invoke'> }>;
  /** Ask Todo whether `principal` may see the list or item: the peer call to `todo/vouch-access`. */
  vouch(principal: string, at: VouchAt): Promise<unknown>;
}

const vouchAnswer = z.object({ visible: z.boolean(), listId: z.string().nullable() });

/** How many pages of item notes one read walks before it says it stopped: 20 × 100 notes. */
const ITEM_NOTE_PAGES = 20;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mountItemNotes(app: Hono<any, any, any>, { caller, vouch }: ItemNoteRoutes): void {
  const vouched = async (principal: string, at: VouchAt): Promise<string> => {
    let answer: z.infer<typeof vouchAnswer>;
    try {
      answer = vouchAnswer.parse(await vouch(principal, at));
    } catch (error) {
      console.warn(`notes: todo did not vouch for ${principal}: ${error instanceof Error ? error.message : String(error)}`);
      throw new HTTPException(503, { message: 'the workspace this plugin belongs to did not answer' });
    }
    if (!answer.visible || answer.listId === null) throw new HTTPException(403, { message: 'not a list or item you may see' });
    return answer.listId;
  };

  /**
   * Item notes, every page of them up to `ITEM_NOTE_PAGES`, so a screen counting an item's notes
   * counts them all. `capped` says the walk stopped first, and the screen says so.
   */
  const itemNotes = async (scope: Pick<ScopeStub, 'invoke'>, input: { listId?: string; order?: 'desc' }) => {
    const entries: { list_id: string }[] = [];
    let cursor: string | null = null;
    for (let n = 0; n < ITEM_NOTE_PAGES; n++) {
      const page: { entries: { list_id: string }[]; nextCursor: string | null } = await scope.invoke('notes/list-item-notes', {
        ...input,
        limit: 100,
        ...(cursor ? { cursor } : {}),
      });
      entries.push(...page.entries);
      cursor = page.nextCursor;
      if (!cursor) return { entries, capped: false };
    }
    return { entries, capped: true };
  };

  app.get('/api/lists/:listId/item-notes', async (c) => {
    const { principal, scope } = await caller(c);
    const listId = await vouched(principal, { listId: c.req.param('listId') });
    return c.json(await itemNotes(scope, { listId }));
  });

  /**
   * Every item note the caller may see, across lists: the notes read, newest first, then Todo
   * asked once per list they are on, and only the vouched lists' notes answered.
   */
  app.get('/api/item-notes', async (c) => {
    const { principal, scope } = await caller(c);
    const page = await itemNotes(scope, { order: 'desc' });
    const lists = [...new Set(page.entries.map((n) => n.list_id))];
    const seen = new Set<string>();
    for (const listId of lists) {
      try {
        if ((await vouched(principal, { listId })) === listId) seen.add(listId);
      } catch (e) {
        // A list the caller may not see is left out; Todo not answering is the whole read's 503.
        if (!(e instanceof HTTPException) || e.status !== 403) throw e;
      }
    }
    return c.json({ entries: page.entries.filter((n) => seen.has(n.list_id)), capped: page.capped });
  });

  app.post('/api/items/:itemId/notes', async (c) => {
    const { principal, scope } = await caller(c);
    const body = z.object({ text: z.string().min(1) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new HTTPException(400, { message: 'text is required' });
    const itemId = c.req.param('itemId');
    const listId = await vouched(principal, { itemId });
    return c.json(await scope.invoke('notes/add-item-note', { itemId, listId, text: body.data.text }));
  });
}
