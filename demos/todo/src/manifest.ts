/**
 * Todo's declarative surface — assembled, not written.
 *
 * Both halves are derived from `spec/model.ts`: `manifestOperations` reads the
 * permission keys and emitted events off the operations, `manifestEntities`
 * reads the parent edges off the entities. What is left here is what is
 * genuinely a fact about this DEPLOYMENT rather than about the app — its id,
 * its version, where its journal lives.
 *
 * Permission descriptions are prose, so they are supplied rather than derived —
 * but the key SET is checked against what the operations actually require, and a
 * key nobody described is an error rather than an undocumented permission.
 */
import {
  listsDeclaredBy,
  manifestEntities,
  manifestOperations,
  moduleManifest,
  offersDeclaredBy,
  peersDeclaredBy,
  permissionKey,
  purgeSchedulesOf,
  type EntityGrantShape,
} from '@substrat-run/contracts';
import { TODO_LISTS_CONTRACT, todoContracts, todoEntities, todoOperations } from '../spec/model.js';

export const TODO_PERM = {
  listCreate: permissionKey.parse('list:create'),
  listManage: permissionKey.parse('list:manage'),
  listContribute: permissionKey.parse('list:contribute'),
  listArchive: permissionKey.parse('list:archive'),
  listTrash: permissionKey.parse('list:trash'),
  peopleManage: permissionKey.parse('people:manage'),
  peopleResolve: permissionKey.parse('people:resolve'),
  peopleVouch: permissionKey.parse('people:vouch'),
} as const;

/**
 * What a person holds on their OWN `owner` entity — the bootstrap every list they create
 * inherits through the declared parent edge, and the only grant a person is given rather than
 * delegated.
 *
 * One list, read by both places that need it: the seed that mints it and the permission
 * snapshot that shows it to a reviewer (`ENTITY_GRANTS`). They were two literals until #119,
 * which is how a key added to one would have reached the review and not the people.
 */
export const OWNER_GRANTS = [
  TODO_PERM.listManage,
  TODO_PERM.listContribute,
  TODO_PERM.listArchive,
  TODO_PERM.listTrash,
] as const;

/**
 * The keys reachable OUTSIDE the role table — the shapes, not the grants
 * themselves, which are per-principal ULIDs minted at runtime.
 *
 * Both entries are the interesting half of this app. `owner` is the bootstrap: a
 * person holds these on their own entity, and their lists inherit through the
 * declared parent edge. Declared `bootstrap`, so a key added to it reaches every
 * owner at the next reconcile (#2071); `holder: 'self'` because a person's owner entity id
 * IS their principal id. `list` is sharing: `ctx.grant` narrows
 * `list:contribute` onto ONE list for ONE person, which is the only way anybody
 * reaches a list that is not theirs — and is never reconciled.
 *
 * Here rather than in `provision.ts`, which re-exports it, so the seed can read it
 * without importing provisioning (which imports the seed).
 */
export const ENTITY_GRANTS: EntityGrantShape[] = [
  { entityType: 'owner', permissions: [...OWNER_GRANTS], bootstrap: true, holder: 'self' },
  { entityType: 'list', permissions: [TODO_PERM.listContribute] },
];

const surface = manifestOperations(todoOperations, {
  permissions: {
    'list:create': 'Create lists of your own',
    'list:manage': 'Rename, delete and share a list, and delete items on it',
    'list:contribute': 'See a list, add items to it, and tick them off',
    'list:archive': 'Archive a list, or bring it back from the archive',
    'list:trash': 'Move a list to the trash, see what is in it, and restore it',
    'people:manage': 'Decide which members may use this workspace’s plugins',
    // A plugin's, as a peer, and no person's: `lint:permissions` refuses a role that carries it.
    'people:resolve': { description: 'Ask who a login is here, when they sign in to a plugin', holder: 'system' },
    'people:vouch': { description: 'Ask whether a person may see a list or an item, for a plugin', holder: 'system' },
  },
  // #3488: one item's events travel in the order they happened (added, ticked, deleted) to any
  // receiver that asks for order. Keyed on the item itself: `item-deleted` carries nothing else.
  delivery: {
    'todo.item-added': { key: 'entity' },
    'todo.item-done-changed': { key: 'entity' },
    'todo.item-deleted': { key: 'entity' },
  },
  });

export const todoManifest = moduleManifest.parse({
  id: '@substrat-run/demo-todo',
  version: '0.1.0',
  kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.1.0' },
  ...surface,
  // Joining is what turns an open invitation into a share (`shareInvitedLists`).
  events: { ...surface.events, consumes: [{ type: 'todo.owner-joined', schemaVersion: 1 }] },
  // #827. `item.text` and `list.name`. The kernel derives a per-scope FTS5 index and
  // its triggers from these; `table` and the id column come from `todoEntities`, so
  // nothing here restates where an item or a list lives.
  //
  // `list.name` joined once your lists stopped fitting on one screen: they are paged
  // now, and finding one by name should not mean walking the pages (`search-lists`).
  // Nothing else is declared, deliberately: `owner`/`share` carry the only `erasable`
  // fields in the app — an index over an address is a second copy of it, and the
  // migration that builds it is not the place to discover that.
  //
  // Left on the default `prefix` tokenizer: someone typing into a todo list is
  // completing a word they wrote, not searching inside one, and `substring` costs a
  // substantially larger index. Switching is one word, and the migration re-runs.
  ...manifestEntities(todoEntities, {
    searchables: [
      { entityType: 'item', fields: ['text'] },
      { entityType: 'list', fields: ['name'] },
    ],
  }),
  // #811: derived from the operations' own `paged.over`, never written twice —
  // the index the kernel builds and the vocabulary the read offers are one fact.
  lists: listsDeclaredBy(todoOperations, todoEntities),
  // #119: the 30-day purge horizon on lists, as the schedule that runs `delete-list` — derived,
  // so the operation, the key the system principal is seated with and the horizon are one fact.
  schedules: purgeSchedulesOf(todoOperations, todoEntities),
  // Notes by name only: it may invoke nothing and holds no key here, so an install of it is admitted
  // only by its contract binding below. The entry keeps the name (D-89): a Notes pushed pinned to its
  // tenant (`<tenantSlug>/notes`) is still read as `notes`, which its bound markers and any switch-off
  // were recorded under. It goes once the kernel names a bound install by its binding (#4631).
  ...peersDeclaredBy(todoOperations, { notes: { operations: [], permissions: [] } }),
  // The contracts this app offers: an install bound to one of its installs is admitted to their
  // operations, holding the keys they check, on that install only (app-contracts §6). Todo names no
  // plugin: Notes, which takes its people from here (`identity.person@1`) and asks whether a person
  // may see a list or item (`@todo/lists@1`), is admitted by the binding its install makes, to those
  // three operations and nothing else (D-89, D-84).
  ...offersDeclaredBy(todoOperations, todoContracts),
  // An install bound here for `@todo/lists@1` (Notes is) may call here AS the person signed in to it
  // (D-96), to read a list or an item the way that person sees it before it shows or keeps a note on
  // one: the list key alone, on a peer call. Todo names no app: the binding decides which install
  // (D-89). Todo owns its people, so such a call is held to reads whatever the key allows, and the
  // person is who this app's own directory says the login is.
  delegations: [{ contract: TODO_LISTS_CONTRACT, permissions: [TODO_PERM.listContribute], channels: ['peer'] }],
  entitlementKey: 'todo',
});
