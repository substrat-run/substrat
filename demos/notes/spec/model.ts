/**
 * Notes' model — what exists, declared once.
 *
 * Two entities and four operations. There is nothing here about people: no owner entity, no
 * join, no invitation. Who may call these is decided in another app, and arrives as the role in
 * `src/provision.ts` (see `spec/concept.md`).
 */
import {
  IDENTITY_PERSON_CONTRACT,
  appContractsOf,
  defineEntities,
  defineOperations,
  emitModel,
  personProfileInput,
  personProfileOutput,
  personResolveInput,
  personResolveOutput,
  z,
} from '@substrat-run/contracts';

export const notesEntities = defineEntities({
  /** A note. `author_id` is the principal who wrote it: the same id that person has in Todo. */
  note: {
    table: 'notes_notes',
    fields: z.object({
      id: z.string(),
      author_id: z.string(),
      text: z.string(),
      created_at: z.string(),
    }),
  },

  /**
   * A note on one of Todo's items. Its own table, so the workspace notepad never lists one: a
   * note on an item is for the people who may see that item, and the notepad is for everyone.
   * `item_id` and `list_id` are Todo's ids, opaque here; `list_id` is the list Todo said the item
   * is on when the note was written, so a list's notes are one read.
   */
  item_note: {
    table: 'notes_item_notes',
    fields: z.object({
      id: z.string(),
      item_id: z.string(),
      list_id: z.string(),
      author_id: z.string(),
      text: z.string(),
      created_at: z.string(),
    }),
  },
});

/**
 * `todo-peer:admit` is Todo's own seat here as a declared peer (`peers` in `src/manifest.ts`),
 * reserved to it and checked by no operation. A call Todo makes for a person passes Todo's peer
 * admission, and the operator's peer switch for Todo works by taking this seat away.
 *
 * Item notes have keys of their own. Their operations trust the door to have asked Todo first
 * (`src/app.ts`), and a call Todo makes AS a person (`delegations` in `src/manifest.ts`) reaches
 * an operation without passing that door. So Todo is delegated `item-note:read` alone: a read it
 * makes for a person is filtered by Todo's own answer to whether that person sees the list, which
 * is what the vouch would have asked it. `item-note:write` is not delegated, so the kernel's
 * ceiling refuses Todo any item-note write.
 */
export const NOTES_PERMISSIONS = ['note:read', 'note:write', 'item-note:read', 'item-note:write', 'todo-peer:admit'] as const;

export const notesOperations = defineOperations(notesEntities, NOTES_PERMISSIONS)({
  'notes/add-note': {
    summary: 'Write a note',
    permission: 'note:write',
    input: z.object({ text: z.string().min(1) }),
    output: notesEntities.note.fields,
    http: { method: 'POST', path: '/notes' },
    emits: {
      entity: 'note',
      entityIdFrom: 'id',
      type: 'notes.note-added',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id', 'author_id'],
    },
  },

  'notes/list-notes': {
    summary: 'The notes in this workspace',
    // Kernel-composed: the check, the keyset walk and the index behind it come from `paged.over`.
    derive: 'list',
    permission: 'note:read',
    output: notesEntities.note.fields,
    // Keyset over the ULID id, which is creation order.
    paged: { over: { entity: 'note', sortable: ['id'] } },
    http: { method: 'GET', path: '/notes' },
  },

  /**
   * Write a note on one of Todo's items. No `http`: the door's route reaches it only after Todo
   * has said the caller may see the item, and hands over the list Todo named. The operation
   * cannot ask Todo itself (module code has no network), so it trusts its door for that.
   */
  'notes/add-item-note': {
    summary: 'Write a note on a Todo item',
    permission: 'item-note:write',
    input: z.object({ itemId: z.string().min(1), listId: z.string().min(1), text: z.string().min(1) }),
    output: notesEntities.item_note.fields,
    emits: {
      entity: 'item_note',
      entityIdFrom: 'id',
      type: 'notes.item-note-added',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id', 'item_id', 'author_id'],
    },
  },

  /**
   * The notes on one list's items. No `http`, for the same reason, and so a handler of its own
   * rather than `derive: 'list'`, which the platform serves as a GET route.
   */
  'notes/list-item-notes': {
    summary: 'The notes on the items of one Todo list, or of every list',
    permission: 'item-note:read',
    // Without a list, every item note: the door's route keeps only those on lists Todo vouches for,
    // and Todo's own route, calling as the person, only those on lists the person reads there.
    input: z.object({ listId: z.string().min(1).optional() }),
    output: notesEntities.item_note.fields,
    paged: { over: { entity: 'item_note', sortable: ['id'], filterable: ['list_id'] } },
  },
});

/**
 * What Notes asks about one of Todo's lists or items before it shows or adds a note on it: may this
 * person see it, and which list is it on. `src/item-notes.ts` reads the answer by the same schema.
 */
export const vouchQuestion = z.object({
  principal: z.string(),
  listId: z.string().optional(),
  itemId: z.string().optional(),
});
export const vouchAnswer = z.object({ visible: z.boolean(), listId: z.string().nullable() });

/**
 * Notes' own contract (D-89 part C): the notepad, and the notes on a host's items. Its host uses it as
 * the person signed in there, so an install bound for it reads and writes here only for that person,
 * within what they hold here, and never as itself. Writing an item note is not in it: that one goes
 * through the door that asks the host to vouch for the item first.
 */
export const NOTEPAD_CONTRACT = '@notes/notepad@1';

/**
 * Notes is a plugin (app-contracts §4): its host is the one app every contract below is bound to at
 * install. The person contract is how it learns who a login is and what they are called, and any
 * app may offer that. `@todo/lists@1` is Todo's own: who may see a list. So the host is a Todo.
 */
export const notesContracts = appContractsOf(notesOperations, {
  plugin: true,
  offers: {
    [NOTEPAD_CONTRACT]: {
      operations: { add: 'notes/add-note', list: 'notes/list-notes', itemNotes: 'notes/list-item-notes' },
    },
  },
  uses: {
    [IDENTITY_PERSON_CONTRACT]: {
      operations: {
        resolve: { input: personResolveInput, output: personResolveOutput },
        profile: { input: personProfileInput, output: personProfileOutput },
      },
    },
    '@todo/lists@1': { operations: { vouch: { input: vouchQuestion, output: vouchAnswer } } },
  },
});

export const notesModel = emitModel(notesEntities, { operations: notesOperations, appContracts: notesContracts });
