/**
 * This vertical's permission surface AND its module set, as a build-time fact.
 *
 * Read by the permission checkpoint (`pnpm lint:permissions`), by `substrat push`, by
 * the node dev host (`seed.ts`) and by the deployed worker (`worker.ts`) — one place,
 * so a module registered in only one of them cannot exist. That is not hypothetical:
 * `MODULES` and `ROLES` used to live in `seed.ts`, which imports `node:*` and a
 * concrete adapter, so the worker could not import them without dragging both into a
 * workerd bundle. A second copy would have run locally and silently not deployed.
 *
 * Nothing here may import a host, an adapter or `node:*` — the worker compiles this
 * file.
 */
import { definePermissions, type EntityGrantShape, type PermissionKey, type RoleDefinition } from '@substrat-run/contracts';
import { meteringModule, PERM as METERING_PERM } from '@substrat-run/engine-metering';
import { T0_PERM } from './manifest.js';
import { TICKET0_PERMISSIONS } from '../spec/model.js';

// The manifest's config surface rides the same import `substrat push` already makes for
// `permissions` (#1206): this export is what the push uploads, so `src/manifest.ts` is the
// single envSpec declaration and package.json carries no copy.
export { TICKET0_ENV as envSpec } from './manifest.js';
import { ticket0Module } from './module.js';

export const MODULES = [meteringModule, ticket0Module];

/**
 * Support staff. `conversation:read` is desk-wide here and nowhere else — an agent
 * sees the whole inbox, which is what makes the customer-side keys interesting.
 */
const AGENT_PERMISSIONS = [
  T0_PERM.conversationRead,
  T0_PERM.conversationDraft,
  T0_PERM.conversationReplyPublic,
  // Who ELSE the desk's mail reaches (#1086). A person's decision: neither assistant role
  // holds it, so an assistant trusted to answer the customer still cannot widen who hears.
  T0_PERM.conversationForward,
  T0_PERM.conversationAssign,
  T0_PERM.conversationResolve,
  T0_PERM.contactRead,
  T0_PERM.kbRead,
  T0_PERM.notificationReadOwn,
  // The desk's shared saved replies and their folders (#1087). A person's curation:
  // neither assistant role holds it, so an assistant drafting answers cannot rewrite the
  // canned answers every colleague pastes. A personal reply needs only `conversation:draft`.
  T0_PERM.savedReplyManage,
];

export const ROLES: RoleDefinition[] = [
  {
    key: 'desk-admin',
    permissions: [
      ...AGENT_PERMISSIONS,
      T0_PERM.conversationMerge,
      // Here and in no other role (#1088): the one key that deletes a customer's words.
      // An agent can move junk out of the inbox (`conversation:assign`); an admin decides
      // it is gone.
      T0_PERM.conversationDiscard,
      T0_PERM.kbManage,
      // Both halves, because the Re-read button in Settings is this same path: a
      // desk-admin who could add a source but not read it would be holding half a
      // knowledge base.
      T0_PERM.kbRefresh,
      T0_PERM.deskConfigure,
      /**
       * #1686: binding a customer to their contact — a customer invite, and its unbind. Here
       * and in no other role, which is where inviting anyone already was (`desk:configure`
       * gated every invite); handing it to agents too is a permission-checkpoint decision.
       */
      T0_PERM.contactInvite,
      // The money. Held here and in no other role.
      T0_PERM.usageRead,
      /**
       * The lists, and they are here for the same reason `usage:read` is: a table of
       * real email addresses is not inbox work. An agent answering a conversation has
       * no occasion to read who is on a waiting list, and the narrower the set of
       * people who can export it, the smaller the thing that can leak.
       */
      T0_PERM.signupRead,
      METERING_PERM.read,
      METERING_PERM.close,
      METERING_PERM.configure,
      METERING_PERM.record,
    ],
    source: 'vertical',
  },
  { key: 'agent', permissions: AGENT_PERMISSIONS, source: 'vertical' },
  /**
   * The supervised assistant. It may read the knowledge base and write a draft;
   * the draft is an internal message and cannot leave the building.
   *
   * `usage:report` is here and in the autonomous twin below, and in no other role: the
   * assistant is the one whose host ran the model, so it is the one that reports the cost.
   */
  {
    key: 'assistant',
    permissions: [
      T0_PERM.conversationRead,
      T0_PERM.conversationDraft,
      T0_PERM.kbRead,
      METERING_PERM.record,
      METERING_PERM.configure,
      T0_PERM.usageReport,
    ],
    source: 'vertical',
  },
  /**
   * The same assistant, trusted to answer. One key more, and it is the one that
   * decides whether a customer ever hears from it directly.
   */
  {
    key: 'assistant-autonomous',
    permissions: [
      T0_PERM.conversationRead,
      T0_PERM.conversationDraft,
      T0_PERM.conversationReplyPublic,
      T0_PERM.kbRead,
      METERING_PERM.record,
      METERING_PERM.configure,
      T0_PERM.usageReport,
    ],
    source: 'vertical',
  },
  /**
   * A signed-in customer, in the portal. Almost nothing is held scope-wide: what
   * they can reach is a grant on their OWN contact, made once when they sign in.
   */
  {
    key: 'customer',
    permissions: [T0_PERM.notificationReadOwn],
    source: 'vertical',
  },
  /**
   * The desk's widget service — the principal the embedded chat runs as.
   *
   * ONE key, and it is deliberately not a skeleton key: it opens conversations and
   * serves the widget, and it reaches no inbox, no contact list and no money. A
   * visitor is confined by their session token rather than by anything here, so this
   * principal being on a public surface costs exactly what this row says it does.
   */
  { key: 'widget', permissions: [T0_PERM.conversationWidget], source: 'vertical' },
  /**
   * The desk's signup service — the principal a public signup form runs as.
   *
   * A SECOND service account rather than a second key on `widget`, and that is a
   * deliberate cost: it is one more principal to mint, and the row above gets to keep
   * the property it claims — one key, opening conversations and nothing else. A widget
   * that also held the authority to write to a table of email addresses would be a
   * skeleton key by degrees, and the chat bubble is the most exposed surface the desk
   * has.
   *
   * The key it does hold is the whole public signup door: take a submission, spend a
   * confirm token, spend an unsubscribe token. It cannot READ the list — `signup:read`
   * is desk-admin's — so this principal being on an open surface costs exactly what
   * the manifest says it does.
   */
  { key: 'signup', permissions: [T0_PERM.signupSubmit], source: 'vertical' },
  /**
   * The email relay. Held by no human — a connection acts as itself, the same way
   * the Scrive connector records a signature back into a scope.
   */
  { key: 'relay', permissions: [T0_PERM.conversationRelay], source: 'vertical' },
  /**
   * The desk's ingest service — the principal a refresh hook runs as.
   *
   * A FOURTH service account for the same reason there is a third: it holds `kb:refresh`
   * and not `kb:manage`, so the door a docs pipeline pushes on can re-read a source and
   * write what it found, and cannot add a source, re-point one, or take a hook away. The
   * distinction is the whole point — a principal on a token-gated door that could aim
   * this desk's knowledge base somewhere else would be poisoning the answers rather than
   * reading them.
   *
   * WHICH source it may read is not this key either: the token decides that, and
   * `redeem-kb-refresh-token` is where it is checked.
   */
  { key: 'ingest', permissions: [T0_PERM.kbRefresh], source: 'vertical' },
];

/**
 * The PORTAL grant's keys: what a customer is given on their own contact (#2083). Every
 * place that gives it gives this whole shape, so a key added here reaches the customers
 * invited before it.
 */
export const CONTACT_PORTAL: PermissionKey[] = [T0_PERM.conversationReadOwn];

/**
 * The keys reachable OUTSIDE the role table — the shapes, not the grants themselves,
 * which are per-principal ULIDs minted at runtime.
 *
 * The first entry is the customer side of the whole app. Nobody holds that key
 * scope-wide; it is granted to one person on their OWN contact, and their
 * conversations are reached from it through the declared parent edge. That is what
 * makes one customer's history unreachable to another.
 *
 * It is a BOOTSTRAP shape (#2083), topped up for every holder when it grows, and since
 * #1686 a BINDING one: a customer invite is a link that, when claimed, sets the contact's
 * `ticket0_contacts.principal` to the claimant and gives them this shape, in one
 * transaction. The rights are this declaration's, reviewed here, never the link's; the link
 * names only which contact. Whoever holds `contact:invite` on a contact may mint such a link
 * and may unbind its person (`POST /api/bindings/contact/:id/unbind`), and an erasure of
 * the contact or of its person unbinds too. `ctx.grant` cannot give these keys on a contact,
 * so on a contact the column decides who holds them. A customer invited before #1686 holds
 * the shape with the column still empty: a new invite to that contact is refused until it is
 * unbound, and the unbind — which releases by the shape's marker, not the column — releases
 * them with everyone else holding the portal there.
 *
 * The second is a FOLLOWER (#1086), and it is the one shape here whose key a role
 * also holds. That is deliberate rather than a duplicate: `conversation:read` is held
 * scope-wide by the staff roles, and narrowed onto one conversation by
 * `ticket0/follow-conversation` for somebody who is to see that thread and no other.
 * The two grants are different units of the same key, and the narrowed one is what an
 * `unfollow` can take back — a role cannot be revoked per conversation. It is SHARING,
 * reached through `ctx.grant`, so it is never topped up.
 */
export const ENTITY_GRANTS: EntityGrantShape[] = [
  {
    entityType: 'contact',
    permissions: CONTACT_PORTAL,
    bootstrap: true,
    holder: { table: 'ticket0_contacts', idColumn: 'id', principalColumn: 'principal' },
    bind: { permission: T0_PERM.contactInvite },
  },
  {
    entityType: 'conversation',
    permissions: [T0_PERM.conversationRead],
  },
];

/**
 * The role the platform grants whoever installs this vertical. `desk-admin` is the
 * only role that holds `desk:configure` — without it a fresh hosted desk could never
 * be given a from-address or an embedding allowlist, and the install would land on a
 * screen where every button is denied.
 */
export const OWNER_ROLE_KEY = 'desk-admin';

/**
 * The desk's SERVICE principals — held by no human, minted once per scope when the
 * platform provisions it (`worker.ts`), and each holding exactly the keys its job needs.
 *
 * ## Why the assistant is here TWICE
 *
 * Which of the two assistant roles a desk hands its AI is the one policy decision this
 * vertical makes out loud, and a desk must be able to change its mind. It cannot do
 * that by moving one principal between roles: when this was designed `assignScopeRole`
 * wrote a role tuple and the platform had nothing that took one back (#1161), so an
 * upgrade would have been a one-way door. `revokeScopeRole` exists now, but a move
 * built on it would also have to stop the `onProvision` loop below re-granting every
 * SERVICE_ROLE on the next reconcile — so the two-principal shape stays.
 *
 * So both principals exist from provision, each genuinely holding what its role holds,
 * and the desk's `assistant_autonomous` setting decides which one the HOST answers as.
 * Flipping it either way is then a column write, and the kernel is still what decides
 * whether an answer may reach a customer — `assistant` holds no `conversation:reply-public`
 * and `assistant-autonomous` does. A desk that has never decided is supervised.
 */
export const SERVICE_ROLES = [
  'widget',
  'assistant',
  'assistant-autonomous',
  'relay',
  /**
   * Added after this vertical had live installs, which used to be a one-way trap: a
   * vertical's `onProvision` runs once per scope ever, so a service principal shipped
   * later never reached a desk that predated it — #1164 added the fourth role, the desk
   * was re-pushed, and every customer message failed on a principal that had never been
   * minted (#1172). Two things make it safe now, and both are load-bearing: the door's
   * provision hook (`services` in `workerDoor`, declared as `substrat.entry.services`)
   * fills what is MISSING rather than minting all-or-nothing, and the platform reconciles
   * a scope when its serving version changes, so a push is what delivers this. The other
   * half of the same lesson is that the door reads each role of the record on its own: a
   * role the record lacks is that service missing, never the whole desk unprovisioned, so
   * a live widget does not go dark when a role is added.
   */
  'signup',
  /**
   * Added later still, and safe for the same two reasons the note above gives: an
   * existing desk gets this principal when the platform reconciles it onto the version
   * that declares it, and the door reads a role the record lacks as that service missing,
   * so a desk that has not reconciled yet reads as "no hook service" rather than as unprovisioned.
   * A refresh hook presented to a desk in that state is refused, not crashed on.
   */
  'ingest',
] as const;
export type ServiceRole = (typeof SERVICE_ROLES)[number];

/**
 * The roles a PERSON may be invited at, in the order the picker offers them.
 *
 * Listing the humans is the check. `ROLES` above also holds the three service accounts
 * and the two assistant roles, all held by nobody — and offering `widget` in an invite
 * dropdown would be offering to hand somebody the desk's own chat service.
 */
export const HUMAN_ROLES = ['desk-admin', 'agent', 'customer'] as const;

/**
 * Which of those WORK the desk — the ones whose holder belongs in the staff directory
 * and may therefore be assigned a conversation.
 *
 * `customer` is a human role and is deliberately not here: the portal is not the
 * inbox, and a customer turning up in an assignee picker would be a bug rather than a
 * convenience.
 */
export const STAFF_ROLES = ['desk-admin', 'agent'] as const;

/**
 * The one invitable role that takes an argument: a customer's portal is a grant on ONE
 * contact, since `conversation:read-own` is held by nobody scope-wide.
 */
export const CONTACT_BOUND_ROLE = 'customer';

/**
 * The single typed source for this vertical's permission surface — what the permission
 * checkpoint and `substrat push` read (discovered via `package.json`
 * `substrat.permissions`). Derived from the same `MODULES`/`ROLES` the host registers,
 * so it cannot drift from what runs.
 *
 * `keys` is `TICKET0_PERMISSIONS` — the array `defineOperations` already takes in
 * `spec/model.ts` as the union a mistyped `permission:` fails against — which is what
 * makes that restatement checked (#1208): `definePermissions` throws at module load if
 * this vertical ever declares a key the array does not name, or the other way round.
 * `metering:*` is in it because a ticket0 scope declares those keys — `MODULES` above
 * registers the metering engine.
 */
export const permissions = definePermissions({
  modules: MODULES,
  roles: ROLES,
  entityGrants: ENTITY_GRANTS,
  keys: TICKET0_PERMISSIONS,
});
