/**
 * Todo's operations — the business logic, and nothing else.
 *
 * Everything structural is derived from `spec/model.ts`: the migrations were
 * emitted from the entities, the manifest is assembled from both halves of the
 * model, and the route table is derived at mount time. What is left in this file
 * is what only a person could decide — what it MEANS to share a list, and who
 * may do what to one.
 *
 * `operationsFor(todoOperations)` is the join: a handler whose input or return
 * disagrees with the declared operation, one declared and not implemented, or
 * one implemented and not declared, is a compile error naming the exact method.
 */
import {
  mapPage,
  pageVisible,
  dataSubjectId,
  substratError,
  z,
  type EntityRow,
  type PrincipalId,
} from '@substrat-run/contracts';
import {
  assertAllowed,
  DEFAULT_SEARCH_LIMIT,
  MAX_SEARCH_LIMIT,
  requestEmail,
  ulid,
  type ConsumerHandler,
  type ModuleRegistration,
  type OperationContext,
  operationsFor,
} from '@substrat-run/kernel';
import { SEARCH_OVERFETCH, todoEntities, todoOperations } from '../spec/model.js';
import { TODO_PERM, todoManifest } from './manifest.js';
import { todoMigrations } from './migrations.generated.js';

type OwnerRow = EntityRow<typeof todoEntities, 'owner'>;
type ListRow = EntityRow<typeof todoEntities, 'list'>;
type ItemRow = EntityRow<typeof todoEntities, 'item'>;
type ShareRow = EntityRow<typeof todoEntities, 'share'>;
type InviteRow = EntityRow<typeof todoEntities, 'invite'>;
type AccessRow = EntityRow<typeof todoEntities, 'access'>;
const listRef = (id: string) => ({ entityType: 'list', entityId: id });

/**
 * Ask the index for more than the caller wants (#827).
 *
 * `SEARCH_OVERFETCH` is a guess, and an honest one: it is not a guarantee, which is
 * why both handlers still report `capped` rather than pretending the answer is
 * complete. The `min` is a backstop rather than the design — `TODO_SEARCH_MAX` is
 * derived so that the widened ask stays inside the kernel's ceiling, and the clamp
 * only ever fires if that derivation is broken.
 */
const overfetch = (limit: number) => Math.min(limit * SEARCH_OVERFETCH, MAX_SEARCH_LIMIT);

/** Hits carry the rank; rows carry the shape. Re-join them in the index's order. */
function rankOrder<R extends { id: string }>(hits: readonly { id: string }[], rows: readonly R[]): R[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return hits.map((hit) => byId.get(hit.id)).filter((row): row is R => row !== undefined);
}

/**
 * The list, or a refusal — never a silent empty answer.
 *
 * A binned list never gets this far in an operation addressed by `listId`: the HOST refuses it
 * `not_found` before the handler runs, unless the operation declares `trashed` (#119). So this
 * reads the row and nothing else.
 */
function listOrThrow(ctx: OperationContext, id: string): ListRow {
  const row = ctx.sql.query<ListRow>('SELECT * FROM todo_lists WHERE id = ?', [id])[0];
  if (!row) throw substratError('not_found', `list not found: ${id}`);
  return row;
}

/**
 * The list an operation reached through something else — an item, a share. The host cannot see
 * which list that is (the check is `resolved`), so this asks the state itself: a binned list is
 * gone from everyone's point of view until it is restored, its items and shares with it. K-45
 * names these operations as the ones still holding their own check.
 */
function liveListOrThrow(ctx: OperationContext, id: string): ListRow {
  const row = listOrThrow(ctx, id);
  if (ctx.entityState(listRef(id)) === 'trashed') throw substratError('not_found', `list not found: ${id}`);
  return row;
}

/** The list an item sits on — every item permission is really the list's. */
function itemAndList(ctx: OperationContext, itemId: string): { item: ItemRow; list: ListRow } {
  const item = ctx.sql.query<ItemRow>('SELECT * FROM todo_items WHERE id = ?', [itemId])[0];
  if (!item) throw substratError('not_found', `item not found: ${itemId}`);
  return { item, list: liveListOrThrow(ctx, item.list_id) };
}

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const ownerByEmail = (ctx: OperationContext, email: string): OwnerRow | undefined =>
  ctx.sql.query<OwnerRow>('SELECT * FROM todo_owners WHERE email = ? COLLATE NOCASE', [email])[0];

/** One person's access to one list: the row, the grant and the event, or the share they have. */
async function shareWith(ctx: OperationContext, listId: string, invitee: OwnerRow): Promise<ShareRow> {
  const existing = ctx.sql.query<ShareRow>('SELECT * FROM todo_shares WHERE list_id = ? AND principal = ?', [
    listId,
    invitee.id,
  ])[0];
  if (existing) return existing;

  const id = ulid();
  ctx.sql.exec('INSERT INTO todo_shares (id, list_id, principal, email, created_at) VALUES (?, ?, ?, ?, ?)', [
    id,
    listId,
    invitee.id,
    invitee.email,
    ctx.now(),
  ]);
  await ctx.grant(invitee.id as PrincipalId, TODO_PERM.listContribute, listRef(listId));

  const row = ctx.sql.query<ShareRow>('SELECT * FROM todo_shares WHERE id = ?', [id])[0]!;
  ctx.emit({
    type: 'todo.list-shared',
    schemaVersion: 1,
    entity: { entityType: 'share', entityId: row.id },
    piiClass: 'pseudonymous',
    subjectId: dataSubjectId.parse(row.principal),
    // The address cannot ride along: `share.email` is erasable, and an
    // immutable event is the one place an erasure cannot reach.
    payload: { id: row.id, list_id: row.list_id, principal: row.principal },
  });
  return row;
}

/**
 * Someone joined, so what they were invited to becomes theirs. A consumer, because a grant
 * delegates: the person joining holds nothing on the list, and its owner decided this when they
 * invited. An invitation to a binned list waits, as the list does.
 */
const shareInvitedLists: ConsumerHandler = async (ctx, event) => {
  const { id } = z.object({ id: z.string() }).parse(event.payload);
  const owner = ctx.sql.query<OwnerRow>('SELECT * FROM todo_owners WHERE id = ?', [id])[0];
  if (!owner) return;
  const invites = ctx.sql.query<InviteRow>(
    `SELECT i.* FROM todo_invites i JOIN todo_lists l ON l.id = i.list_id
     WHERE i.email = ? COLLATE NOCASE AND l._substrat_trashed_at IS NULL`,
    [owner.email],
  );
  for (const invite of invites) {
    await shareWith(ctx, invite.list_id, owner);
    ctx.sql.exec('DELETE FROM todo_invites WHERE id = ?', [invite.id]);
  }
};

const bound = operationsFor(todoOperations)({
  'todo/join': async (ctx, input) => {
    assertAllowed(await ctx.check(TODO_PERM.listCreate));
    const existing = ctx.sql.query<OwnerRow>('SELECT * FROM todo_owners WHERE id = ?', [
      ctx.principal,
    ])[0];
    if (existing) return existing;

    // Sharing finds a person by this address, so it is the issuer's word for it (K-61) and
    // never something the caller typed.
    if (ctx.verifiedEmail === null) {
      throw substratError('permission_denied', 'joining needs a verified email address');
    }
    ctx.sql.exec(
      'INSERT INTO todo_owners (id, email, display_name, created_at) VALUES (?, ?, ?, ?)',
      [ctx.principal, ctx.verifiedEmail, input.displayName, ctx.now()],
    );
    const row = ctx.sql.query<OwnerRow>('SELECT * FROM todo_owners WHERE id = ?', [
      ctx.principal,
    ])[0]!;
    ctx.emit({
      type: 'todo.owner-joined',
      schemaVersion: 1,
      entity: { entityType: 'owner', entityId: row.id },
      piiClass: 'pseudonymous',
      subjectId: dataSubjectId.parse(row.id),
      payload: { id: row.id },
    });
    return row;
  },

  'todo/invited': async (ctx) => {
    // Checks nothing by declaration: the newcomer asking holds no role yet. The issuer's word for the address (K-61), never one the caller typed. An invite to a binned list
    // waits with the list, as `shareInvitedLists` lets it, so it lets nobody in meanwhile.
    const email = ctx.verifiedEmail;
    const invite =
      email === null
        ? undefined
        : ctx.sql.query<{ id: string }>(
            `SELECT i.id FROM todo_invites i JOIN todo_lists l ON l.id = i.list_id
             WHERE i.email = ? COLLATE NOCASE AND l._substrat_trashed_at IS NULL LIMIT 1`,
            [email],
          )[0];
    if (!invite) throw substratError('permission_denied', 'no invite here names this address');
    return { invited: true as const };
  },

  'todo/create-list': async (ctx, input) => {
    assertAllowed(await ctx.check(TODO_PERM.listCreate));
    // The person's own entity must exist: it is what their lists hang off, and
    // what carries the grant that reaches them. Created when they join.
    const owner = ctx.sql.query<OwnerRow>('SELECT * FROM todo_owners WHERE id = ?', [
      ctx.principal,
    ])[0];
    if (!owner)
      throw substratError(
        'precondition_failed',
        'no account here — join before creating a list',
      );

    const id = ulid();
    ctx.sql.exec(
      'INSERT INTO todo_lists (id, owner_id, name, created_at) VALUES (?, ?, ?, ?)',
      [id, owner.id, input.name, ctx.now()],
    );
    // The edge the permission walk follows. Without it the owner's grant on
    // their own entity would reach nothing.
    ctx.link(listRef(id), { entityType: 'owner', entityId: owner.id });

    const row = listOrThrow(ctx, id);
    ctx.emit({
      type: 'todo.list-created',
      schemaVersion: 1,
      entity: listRef(id),
      piiClass: 'none',
      payload: { id: row.id, name: row.name, owner_id: row.owner_id },
    });
    return row;
  },

  /**
   * The proof walk. Every list is a candidate and each one is asked; a list
   * nobody shared simply never answers yes.
   *
   * Deliberately NOT a `WHERE owner_id = ?` — that would be a second, hand-kept
   * description of who may see what, and the one that gets forgotten.
   */
  // #811. The walk is the kernel's; the per-row proof check is this vertical's,
  // and `pageVisible` is what keeps the two honest — it walks on past rows the
  // caller cannot see until the page is full or the budget is spent, then seals
  // the continuation so no list position reaches the caller (#2074).
  'todo/my-lists': async (ctx, input) =>
    pageVisible(
      // #119: the kernel leaves archived and binned lists out unless the archive is asked for.
      // The input is passed on whole, under the walk's own `p`: it carries the caller's `view`
      // and the `sort` / `order` the platform parsed, which a hand-picked `{ view }` dropped —
      // so a sort by name came back in creation order, with nothing red anywhere.
      (p) => ctx.page<ListRow>('list', { ...input, ...p }),
      input,
      async (list) => (await ctx.check(TODO_PERM.listContribute, listRef(list.id))).allowed,
      { continuation: ctx.pageContinuation('list:my-lists', input) },
    ),

  'todo/rename-list': async (ctx, input) => {
    assertAllowed(await ctx.check(TODO_PERM.listManage, listRef(input.listId)));
    listOrThrow(ctx, input.listId);
    ctx.sql.exec('UPDATE todo_lists SET name = ? WHERE id = ?', [input.name, input.listId]);
    const row = listOrThrow(ctx, input.listId);
    ctx.emit({
      type: 'todo.list-renamed',
      schemaVersion: 1,
      entity: listRef(row.id),
      piiClass: 'none',
      payload: { id: row.id, name: row.name },
    });
    return row;
  },

  'todo/delete-list': async (ctx, input) => {
    assertAllowed(await ctx.check(TODO_PERM.listManage, listRef(input.listId)));
    // The permanent delete empties the bin, so it reaches binned lists too (`trashed: 'purges'`),
    // and it is what the 30-day purge horizon runs — as todo's system principal.
    listOrThrow(ctx, input.listId);
    ctx.sql.exec('DELETE FROM todo_items WHERE list_id = ?', [input.listId]);
    ctx.sql.exec('DELETE FROM todo_shares WHERE list_id = ?', [input.listId]);
    ctx.sql.exec('DELETE FROM todo_invites WHERE list_id = ?', [input.listId]);
    ctx.sql.exec('DELETE FROM todo_lists WHERE id = ?', [input.listId]);
    ctx.emit({
      type: 'todo.list-deleted',
      schemaVersion: 1,
      entity: listRef(input.listId),
      piiClass: 'none',
      payload: { id: input.listId },
    });
    return { id: input.listId, deleted: true };
  },

  // `todo/list-items` has no handler: it is `derive: 'list'`, so the check, the keyset
  // walk, the `done` filter and the count over the same WHERE are the kernel's.

  /**
   * Search on one list (#827) — one check, then hydrate.
   *
   * The index is SCOPE-wide: `ctx.search` knows nothing about lists, so the hits
   * arrive from every list in the scope and the `list_id` in the WHERE is what
   * narrows them. That filter runs AFTER the ranking, which is why the index is
   * asked for more than the caller wants — a top-20 that loses 18 rows to the
   * filter would answer with two and call it the whole result.
   */
  'todo/search-list-items': async (ctx, input) => {
    assertAllowed(await ctx.check(TODO_PERM.listContribute, listRef(input.listId)));
    listOrThrow(ctx, input.listId);
    const limit = input.limit ?? DEFAULT_SEARCH_LIMIT;
    const fetch = overfetch(limit);
    const hits = ctx.search('item', input.q, { limit: fetch });
    if (hits.length === 0) return { results: [], limit, capped: false };

    // The hits go in as ONE bound JSON array, not one `?` each: a hit list is as long as the
    // kernel's ceiling (100) and a Durable Object allows 100 bound parameters in all (#1741).
    const rows = ctx.sql.query<ItemRow>(
      `SELECT * FROM todo_items WHERE list_id = ? AND id IN (SELECT value FROM json_each(?))`,
      [input.listId, JSON.stringify(hits.map((h) => h.id))],
    );
    // `IN (…)` returns rows in whatever order the table hands them back, so the
    // rank has to be put back deliberately: a search that lists the best match
    // third is a search people stop using.
    const ordered = rankOrder(hits, rows);
    return {
      results: ordered.slice(0, limit),
      limit,
      capped: ordered.length > limit || hits.length === fetch,
    };
  },

  /**
   * Search across every list the caller reaches — the same proof walk as
   * `my-lists`, run over search hits instead of over every row.
   *
   * `narrows` rather than a node-level check, because there is no node-level
   * answer: nobody holds `list:contribute` scope-wide, so "may you see this item"
   * is only ever a question about the list it sits on. Asked once per distinct
   * list rather than once per hit — forty matching items on one list is one
   * question, not forty.
   *
   * Stopping at `limit` is what makes this cheap: the walk ends as soon as the
   * answer is full, so a scope with many unreachable matches costs the checks it
   * takes to find `limit` reachable ones, not one per hit.
   */
  'todo/search-items': async (ctx, input) => {
    const limit = input.limit ?? DEFAULT_SEARCH_LIMIT;
    const fetch = overfetch(limit);
    const hits = ctx.search('item', input.q, { limit: fetch });
    if (hits.length === 0) return { results: [], limit, capped: false };

    const rows = ctx.sql.query<ItemRow>(
      `SELECT * FROM todo_items WHERE id IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(hits.map((h) => h.id))],
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    const reachable = new Map<string, boolean>();
    const results: ItemRow[] = [];
    for (const hit of hits) {
      const row = byId.get(hit.id);
      if (!row) continue;
      let allowed = reachable.get(row.list_id);
      if (allowed === undefined) {
        // #119: an item is searchable exactly when its list is in `my-lists` — reachable, and
        // neither archived nor binned. The index is over items and knows nothing of lists.
        allowed =
          ctx.entityState(listRef(row.list_id)) === 'active' &&
          (await ctx.check(TODO_PERM.listContribute, listRef(row.list_id))).allowed;
        reachable.set(row.list_id, allowed);
      }
      if (!allowed) continue;
      results.push(row);
      if (results.length === limit) break;
    }
    // Full either because the walk stopped early or because the index itself
    // capped — both mean there may be more, and neither can be paged past.
    return { results, limit, capped: results.length === limit || hits.length === fetch };
  },

  /**
   * Find your lists by name — `my-lists`' per-list check, run over search hits.
   *
   * The index leaves archived and binned lists out on its own, so unlike `search-items`
   * there is no list state to ask about: only whether this caller reaches each hit. The
   * walk stops at `limit` reachable lists, in rank order.
   */
  'todo/search-lists': async (ctx, input) => {
    const limit = input.limit ?? DEFAULT_SEARCH_LIMIT;
    const fetch = overfetch(limit);
    const hits = ctx.search('list', input.q, { limit: fetch });
    if (hits.length === 0) return { results: [], limit, capped: false };

    // One bound JSON array rather than a `?` per hit, for the same 100-parameter ceiling (#1741).
    const rows = ctx.sql.query<ListRow>(
      `SELECT * FROM todo_lists WHERE id IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(hits.map((h) => h.id))],
    );
    const results: ListRow[] = [];
    for (const list of rankOrder(hits, rows)) {
      if (!(await ctx.check(TODO_PERM.listContribute, listRef(list.id))).allowed) continue;
      results.push(list);
      if (results.length === limit) break;
    }
    return { results, limit, capped: results.length === limit || hits.length === fetch };
  },

  'todo/add-item': async (ctx, input) => {
    assertAllowed(await ctx.check(TODO_PERM.listContribute, listRef(input.listId)));
    listOrThrow(ctx, input.listId);
    const id = ulid();
    ctx.sql.exec(
      'INSERT INTO todo_items (id, list_id, text, done, added_by, created_at) VALUES (?, ?, ?, 0, ?, ?)',
      [id, input.listId, input.text, ctx.principal, ctx.now()],
    );
    const row = ctx.sql.query<ItemRow>('SELECT * FROM todo_items WHERE id = ?', [id])[0]!;
    ctx.emit({
      type: 'todo.item-added',
      schemaVersion: 1,
      entity: { entityType: 'item', entityId: id },
      piiClass: 'none',
      payload: { id: row.id, list_id: row.list_id, text: row.text, added_by: row.added_by },
    });
    return row;
  },

  'todo/set-item-done': async (ctx, input) => {
    const { list } = itemAndList(ctx, input.itemId);
    assertAllowed(await ctx.check(TODO_PERM.listContribute, listRef(list.id)));
    ctx.sql.exec('UPDATE todo_items SET done = ? WHERE id = ?', [input.done ? 1 : 0, input.itemId]);
    const row = ctx.sql.query<ItemRow>('SELECT * FROM todo_items WHERE id = ?', [input.itemId])[0]!;
    ctx.emit({
      type: 'todo.item-done-changed',
      schemaVersion: 1,
      entity: { entityType: 'item', entityId: row.id },
      piiClass: 'none',
      payload: { id: row.id, list_id: row.list_id, done: row.done },
    });
    return row;
  },

  /** One item, read on the list it is on: what Notes asks, as the person, before it keeps a note on it (D-96). */
  'todo/get-item': async (ctx, input) => {
    const { item, list } = itemAndList(ctx, input.itemId);
    assertAllowed(await ctx.check(TODO_PERM.listContribute, listRef(list.id)));
    return item;
  },

  /** Deleting is the owner's, which is what `list:manage` means here. */
  'todo/delete-item': async (ctx, input) => {
    const { list } = itemAndList(ctx, input.itemId);
    assertAllowed(await ctx.check(TODO_PERM.listManage, listRef(list.id)));
    ctx.sql.exec('DELETE FROM todo_items WHERE id = ?', [input.itemId]);
    ctx.emit({
      type: 'todo.item-deleted',
      schemaVersion: 1,
      entity: { entityType: 'item', entityId: input.itemId },
      piiClass: 'none',
      payload: { id: input.itemId },
    });
    return { id: input.itemId, deleted: true };
  },

  /**
   * Sharing — the whole point of the app, and one line of access control.
   *
   * `ctx.grant` narrows `list:contribute` onto THIS list for THIS person. It
   * delegates: the kernel re-checks that the caller holds it there, so an
   * operation can never hand out more than it was given. Nothing else in the
   * app has to remember that Björn may touch this list — the grant is the fact,
   * and every check reads it.
   */
  'todo/share-list': async (ctx, input) => {
    assertAllowed(await ctx.check(TODO_PERM.listManage, listRef(input.listId)));
    listOrThrow(ctx, input.listId);

    const invitee = ownerByEmail(ctx, input.email);
    if (!invitee) throw substratError('not_found', `nobody here with that address: ${input.email}`);
    return await shareWith(ctx, input.listId, invitee);
  },

  /**
   * An address nobody has joined with gets an email and a row that waits for them. The send is
   * an intent in this transaction, so an operation that fails after it sends nothing.
   */
  'todo/invite': async (ctx, input) => {
    assertAllowed(await ctx.check(TODO_PERM.listManage, listRef(input.listId)));
    // A grant delegates, but the share an invitation becomes is made by a consumer, where nothing
    // re-checks the inviter. So what they hand on is asked here, whether or not the address has joined.
    assertAllowed(await ctx.check(TODO_PERM.listContribute, listRef(input.listId)));
    const list = listOrThrow(ctx, input.listId);

    const invitee = ownerByEmail(ctx, input.email);
    if (invitee) {
      const share = await shareWith(ctx, input.listId, invitee);
      return { status: 'shared' as const, id: share.id, email: share.email };
    }
    const open = ctx.sql.query<InviteRow>('SELECT * FROM todo_invites WHERE list_id = ? AND email = ?', [
      input.listId,
      input.email,
    ])[0];
    if (open) return { status: 'invited' as const, id: open.id, email: open.email };

    const id = ulid();
    ctx.sql.exec('INSERT INTO todo_invites (id, list_id, email, invited_by, created_at) VALUES (?, ?, ?, ?, ?)', [
      id,
      input.listId,
      input.email,
      ctx.principal,
      ctx.now(),
    ]);
    requestEmail(ctx, {
      to: input.email,
      subject: `You have been invited to the list ${list.name}`,
      text: `You have been invited to the list ${list.name}. Sign in with this address to open it.`,
      html: `<p>You have been invited to the list <strong>${escapeHtml(list.name)}</strong>.</p><p>Sign in with this address to open it.</p>`,
      about: { entityType: 'invite', entityId: id },
    });
    ctx.emit({
      type: 'todo.invite-sent',
      schemaVersion: 1,
      entity: { entityType: 'invite', entityId: id },
      piiClass: 'none',
      payload: { id },
    });
    return { status: 'invited' as const, id, email: input.email };
  },

  'todo/cancel-invite': async (ctx, input) => {
    const invite = ctx.sql.query<InviteRow>('SELECT * FROM todo_invites WHERE id = ?', [input.inviteId])[0];
    if (!invite) throw substratError('not_found', `invite not found: ${input.inviteId}`);
    assertAllowed(await ctx.check(TODO_PERM.listManage, listRef(invite.list_id)));
    liveListOrThrow(ctx, invite.list_id);

    ctx.sql.exec('DELETE FROM todo_invites WHERE id = ?', [invite.id]);
    ctx.emit({
      type: 'todo.invite-cancelled',
      schemaVersion: 1,
      entity: { entityType: 'invite', entityId: invite.id },
      piiClass: 'none',
      payload: { id: invite.id },
    });
    return { id: invite.id, cancelled: true };
  },

  'todo/revoke-share': async (ctx, input) => {
    const share = ctx.sql.query<ShareRow>('SELECT * FROM todo_shares WHERE id = ?', [
      input.shareId,
    ])[0];
    if (!share) throw substratError('not_found', `share not found: ${input.shareId}`);
    assertAllowed(await ctx.check(TODO_PERM.listManage, listRef(share.list_id)));
    // A share on a binned list is as gone as the list: revoking it would change a list nobody
    // can see until it is restored. Reached through the share, so the host cannot refuse it.
    liveListOrThrow(ctx, share.list_id);

    ctx.sql.exec('DELETE FROM todo_shares WHERE id = ?', [input.shareId]);
    await ctx.revoke(share.principal as PrincipalId, TODO_PERM.listContribute, listRef(share.list_id));
    ctx.emit({
      type: 'todo.share-revoked',
      schemaVersion: 1,
      entity: { entityType: 'share', entityId: share.id },
      piiClass: 'none',
      payload: { id: share.id },
    });
    return { id: share.id, revoked: true };
  },

  /** One page of members, and one read for which of that page hold plugin access. */
  'todo/list-members': async (ctx, input) => {
    assertAllowed(await ctx.check(TODO_PERM.peopleManage));
    const page = ctx.page<OwnerRow>('owner', input);
    const ids = page.entries.map((m) => m.id);
    const granted = new Set(
      ctx.sql
        .query<{ id: string }>('SELECT id FROM todo_plugin_access WHERE id IN (SELECT value FROM json_each(?))', [JSON.stringify(ids)])
        .map((r) => r.id),
    );
    return mapPage(page, (m) => ({ ...m, plugin_access: granted.has(m.id) }));
  },

  'todo/grant-plugin-access': async (ctx, input) => {
    assertAllowed(await ctx.check(TODO_PERM.peopleManage));
    const member = ctx.sql.query<OwnerRow>('SELECT * FROM todo_owners WHERE id = ?', [input.memberId])[0];
    if (!member) throw substratError('not_found', `member not found: ${input.memberId}`);
    const existing = ctx.sql.query<AccessRow>('SELECT * FROM todo_plugin_access WHERE id = ?', [member.id])[0];
    if (existing) return existing;

    ctx.sql.exec('INSERT INTO todo_plugin_access (id, granted_by, created_at) VALUES (?, ?, ?)', [
      member.id,
      ctx.principal,
      ctx.now(),
    ]);
    const row = ctx.sql.query<AccessRow>('SELECT * FROM todo_plugin_access WHERE id = ?', [member.id])[0]!;
    ctx.emit({
      type: 'todo.plugin-access-granted',
      schemaVersion: 1,
      entity: { entityType: 'access', entityId: row.id },
      piiClass: 'pseudonymous',
      subjectId: dataSubjectId.parse(row.id),
      payload: { id: row.id },
    });
    return row;
  },

  'todo/revoke-plugin-access': async (ctx, input) => {
    assertAllowed(await ctx.check(TODO_PERM.peopleManage));
    const { changes } = ctx.sql.exec('DELETE FROM todo_plugin_access WHERE id = ?', [input.memberId]);
    if (changes === 0) throw substratError('not_found', `no plugin access to revoke: ${input.memberId}`);
    ctx.emit({
      type: 'todo.plugin-access-revoked',
      schemaVersion: 1,
      entity: { entityType: 'access', entityId: input.memberId },
      piiClass: 'pseudonymous',
      subjectId: dataSubjectId.parse(input.memberId),
      payload: { id: input.memberId },
    });
    return { id: input.memberId, revoked: true };
  },

  'todo/vouch-access': async (ctx, input) => {
    assertAllowed(await ctx.check(TODO_PERM.peopleVouch));
    if ((input.listId === undefined) === (input.itemId === undefined)) {
      throw substratError('validation_failed', 'name exactly one of listId and itemId');
    }
    const listId =
      input.listId ??
      ctx.sql.query<{ list_id: string }>('SELECT list_id FROM todo_items WHERE id = ?', [input.itemId!])[0]?.list_id;
    const list = listId === undefined ? undefined : ctx.sql.query<ListRow>('SELECT * FROM todo_lists WHERE id = ?', [listId])[0];
    if (!list || ctx.entityState(listRef(list.id)) === 'trashed') return { visible: false, listId: null };
    const shared = ctx.sql.query<{ id: string }>('SELECT id FROM todo_shares WHERE list_id = ? AND principal = ?', [
      list.id,
      input.principal,
    ]).length > 0;
    return { visible: list.owner_id === input.principal || shared, listId: list.id };
  },

  /**
   * The person contract, answered from what this app already records: a member is found by the
   * address they joined with, which is the issuer's word for it (K-61) and the same proof an
   * invitation is admitted on. This app keeps no logins, so `sub` and `issuer` go unread.
   *
   * A member without plugin access is known and holds nothing, which is what an empty role
   * list says. Nobody here is ever `invited` or `blocked`: a list invitation is no person yet.
   */
  'todo/resolve-person': async (ctx, input) => {
    assertAllowed(await ctx.check(TODO_PERM.peopleResolve));
    if (input.verifiedEmail === null) return { person: null };
    const member = ownerByEmail(ctx, input.verifiedEmail);
    if (!member) return { person: null };
    const access = ctx.sql.query<{ id: string }>('SELECT id FROM todo_plugin_access WHERE id = ?', [member.id])[0];
    return { person: { id: member.id, status: 'active' as const, roles: access ? ['member'] : [] } };
  },

  /** The person contract's profile question: the name and address a member joined with, or nobody by that id. */
  'todo/person-profile': async (ctx, input) => {
    assertAllowed(await ctx.check(TODO_PERM.peopleResolve));
    const member = ctx.sql.query<{ display_name: string; email: string }>('SELECT display_name, email FROM todo_owners WHERE id = ?', [input.id])[0];
    return { profile: member ? { name: member.display_name, email: member.email } : null };
  },
});

export const todoModule: ModuleRegistration = {
  manifest: todoManifest,
  migrations: todoMigrations,
  // The handlers above are bound to the declaration, and the host parses every
  // invocation against it, from one object — so neither can drift from the other (#953, #1835).
  ...bound,
  consumers: { 'todo.owner-joined': shareInvitedLists },
};
