# Todo — a shared list app

## 1. What we're building & who uses it

A todo app. Anyone with an account owns lists; a list is private until its owner
shares it with someone by email. There are two kinds of people, and they use the
same app: the person who owns a list, and the person it was shared with.

## 2. The thing that moves through the system

Two nouns — a **list**, and the **items** on it. An item is open or done, and it
can go back; that is the entire lifecycle. There are no stages to skip because
there are no stages.

This is a record, not a workflow. It composes no engine, and that is a fact about
the app rather than an omission.

## 3. What already exists vs. what's yours

**Free from the platform:** accounts and login, invitations, isolation between
accounts, a permission check on every operation, an audit trail of every change,
the database and its migrations, hosting.

**Yours to build:** lists, items, sharing.

That is the whole build. No engine is composed — nothing here has invariants
beyond "you cannot touch a list nobody shared with you", and that is the
platform's own.

## 4. Who can do what

**The owner** does everything to their own list: create it, rename it, delete it,
add items, complete them, delete them, share it, revoke a share — and archive it or
put it in the trash, and take it back out of either.

**Someone the list is shared with** can see it, add items, and tick items off —
including un-ticking. They cannot delete items, delete the list, archive it,
bin it, or share it onward.

**Everyone else** sees nothing. A list you have not been shared with is invisible:
not its contents, not its name, not the fact that it exists. Asking for it
directly by id is refused, not answered with an empty result.

**Another account entirely** reaches nothing at all.

Nobody can see money, because there is none.

## 5. Money & sign-off

Neither. Nothing is invoiced, quoted or paid for, and nothing needs approving
before a step can happen.

## 6. The cast, roles, tenancy

**Two tenants, always** — the second exists to be attacked, which is how
isolation is proven rather than claimed.

| who | where | what they are |
|---|---|---|
| Ada | tenant one | owns lists |
| Björn | tenant one | Ada shares a list with him |
| Cleo | tenant two | unrelated account; must reach nothing |

One role: **member** — anyone with an account can own lists. Sharing is per-list,
not a role, which is the interesting part of this app's permission model: what
Björn may do is decided by the share on *that list*, not by anything about Björn.

## 7. The data we'll store

- **People** — one row per person with an account here: who they are, when they
  joined. Lists hang off it, which is how "your lists" is a fact the system can
  follow rather than a filter the code has to remember.
- **Lists** — name, who owns it, when it was created.
- **Items** — which list they are on, what they say, done or not, who added them,
  when.
- **Shares** — which list, which person, and the email it was sent to.
- **Invitations** — which list, the address, who asked and when. One lasts until the
  address joins or the owner withdraws it.

The email is load-bearing. The sharing screen promises "shared with
björn@example.com", and accounts are opaque ids, so the address needs a table of
its own to come from. A promised human-readable string with no source table is a
missing table.

## 8. The screens

- **Your lists** — the ones you own and the ones shared with you, marked which is
  which.
- **A list** — its items, tick to complete, add an item.
- **Sharing** — enter an email, see who the list is shared with and who is still
  invited, revoke a share, withdraw an invitation.

## 9. The scenario the test will replay

**The happy path.** Ada creates "Groceries" and adds milk. She shares it with
Björn. Björn sees the list, adds bread, and ticks milk off. Ada sees both
changes.

**The denials that prove it.**

- Björn cannot delete the list, and is refused when he tries.
- Ada's other list, "Work", is not shared. It does not appear in Björn's lists,
  and asking for it directly by id is refused.
- Cleo reaches nothing at all — not Ada's lists, not Björn's, not by id.
- A control alongside each: Björn *can* add and tick, so the closed doors are not
  passing because every door is shut.

**Putting lists away** (#119). Dana joins after everyone else and makes "Holiday"
and "Taxes 2025".

- She archives "Taxes 2025". It leaves her lists, appears when she asks for her
  archive, and is still readable — archiving files a list away, it does not hide
  what is on it.
- She puts "Holiday" in the trash. It leaves her lists and shows in her trash;
  opening it is "not found", like a deleted list. Restoring it brings it back with
  its items.
- She bins the archived "Taxes 2025" and restores it: it comes back to the archive,
  not to her lists.
- Nobody else's trash shows her lists, and Björn — who can add to a list Ada shared
  with him — cannot archive or bin it.
- Emptying the bin is the delete that cannot be undone.

## 10. Assumptions

Decisions taken on the builder's behalf. Each is cheap to reverse now and
expensive later.

- The product is called **Todo**.
- People you share with can add and complete, but cannot delete items or the
  list, and cannot share it onward.
- Ticking is reversible — completing something is not final.
- One role: anyone with an account can own lists. Sharing is per-list.
- Everyone uses the same app; there is no separate portal for people you share
  with.
- A list is shared with a **person**, not with a public link.
- Sharing with an address that has not joined sends an email, and the list arrives
  when that address joins. Signing in is joining, with the address the issuer verified.
- Revoking a share is possible, and takes effect immediately.
- Item text is ordinary personal data — nothing needing erasure beyond deleting
  it.
- English only.
- Archive and trash are two different things with two different permissions.
  An archived list is kept and readable; a binned list is gone until restored.
  Search finds items only on the lists you see in your lists.

## 11. Out of scope

Due dates, reminders and recurrence (the builder said no). Sub-tasks,
attachments, comments, re-sharing, public links, search, and a mobile app.


## Roles and permissions (generated)

<!-- substrat:roles -->

| Role | What they can do |
| --- | --- |
| `admin` | `list:create` — Create lists of your own<br>`people:manage` — Decide which members may use this workspace’s plugins |
| `member` | `list:create` — Create lists of your own |

Shared one record at a time, without a role:

| Record | What the person it is shared with can do |
| --- | --- |
| `list` | `list:contribute` — See a list, add items to it, and tick them off |
| `owner` | `list:archive` — Archive a list, or bring it back from the archive<br>`list:contribute` — See a list, add items to it, and tick them off<br>`list:manage` — Rename, delete and share a list, and delete items on it<br>`list:trash` — Move a list to the trash, see what is in it, and restore it |

<!-- /substrat:roles -->

## Entity model (generated)

<!-- substrat:entities -->

```mermaid
erDiagram
    e4 ||--o{ e2 : has
    e4 ||--o{ e3 : has
    e5 ||--o{ e4 : has
    e4 ||--o{ e6 : has
    e1["access"] {
        string created_at
        string granted_by
        string id PK
    }
    e2["invite"] {
        string created_at
        string email
        string id PK
        string invited_by
        string list_id
    }
    e3["item"] {
        string added_by
        string created_at
        number done
        string id PK
        string list_id
        string text
    }
    e4["list"] {
        string created_at
        string id PK
        string name
        string owner_id
    }
    e5["owner"] {
        string created_at
        string display_name
        string email
        string id PK
    }
    e6["share"] {
        string created_at
        string email
        string id PK
        string list_id
        string principal
    }
```

<!-- /substrat:entities -->

## Processes (generated)

<!-- substrat:processes -->

_No lifecycle is declared: nothing here moves through stages._

<!-- /substrat:processes -->

## Decisions log

- 2026-10-18: The three sections above are generated by `substrat concept sync` from `model.json` and
  `PERMISSIONS.md`, and `pnpm lint:concept` fails when they are stale. Add a line here, by hand,
  on every change to the model or to a permission.
- 2026-10-18: PERMISSIONS.md re-emitted with its new Operations section, which names the key each
  operation declares it checks and what that check narrows to. No operation, key or role changed.
- 2026-11-05: Lists became searchable by name (`todo/search-lists`, `list.name` in the search index),
  because the lists are paged now and finding one should not mean walking the pages. It checks
  `list:contribute` per hit, as `search-items` does; no key or role changed. `list-items` became
  kernel-composed (`derive: 'list'`) and gained a `done` filter and a sort by `text`; its default
  order is still the id, so a cursor handed out before stays valid.
- 2026-11-07: An owner can invite an address that has not joined (`todo/invite`, `todo/list-invites`,
  `todo/cancel-invite`, the `invite` entity). The email is queued in the operation, and a consumer of
  `todo.owner-joined` makes the share, because a grant delegates and the person joining holds nothing
  on the list. All three operations check `list:manage`; no key or role changed.
- 2026-11-07: `todo/invite` also checks `list:contribute`. The share an invitation becomes is made by a
  consumer, which re-checks nobody, so holding `list:manage` alone let someone hand on a key they did not
  hold. No key or role changed, and an owner holds both.
- 2026-11-07: `todo/join` no longer takes `email` (K-61). The operation reads `ctx.verifiedEmail`, which
  every door passes, and refuses a person with no verified address, so a typed address claims nothing.
  The host guard is gone. Under `OIDC_ALLOW_UNVERIFIED_EMAIL` a person can still sign in, but not join.
- 2026-11-13: Todo can be the app a plugin takes its people from (`identity.person@1`,
  `docs/rfc/dependent-people.md`). A member may be given plugin access (`todo/grant-plugin-access`,
  `todo/revoke-plugin-access`, the `access` entity), and a plugin asks who a login is with
  `todo/resolve-person`, through the peer door. Two keys and one role are new: `people:manage`, held by
  the new `admin` role (a member who also decides plugin access; Ada, in the dev cast), and
  `people:resolve`, declared `holder: 'system'` and held only by the `notes` peer. Nothing a member
  could do before changed.
- 2026-11-13: An admin reads the members with whether each may use plugins (`todo/list-members`,
  `people:manage`), for a Plugins screen in the account menu. No key or role changed.
- 2026-11-13: A plugin may ask whether a person may see a list or an item (`todo/vouch-access`, the new
  key `people:vouch`, declared `holder: 'system'` and held only by the `notes` peer), so a plugin that
  keeps notes on items shows them only to the people the item is shared with. It answers from the
  list's owner and its shares. The list screen shows the plugin's notes under each item. No role changed.
- 2026-11-15: Todo can call Notes as the signed-in person (#3161): Todo keeps the person's refresh token
  for its session and trades it for a short-lived token Notes verifies itself. The other-verticals
  section of `PERMISSIONS.md` now says a peer's admission also gates the calls it makes for a person.
  No key or role of Todo's changed.
- 2026-12-06: A plugin may ask what a person is called (`todo/person-profile`, the person contract's
  profile question, K-63): the name a member joined with. The plugin's door asks it right after
  `todo/resolve-person`, under the same key (`people:resolve`, held only by the `notes` peer), and the
  platform keeps the answer beside the plugin's login copies and erases it when Todo erases the person.
  No key or role changed.
- 2026-12-06: The profile answer also gives the address a member joined with (K-63's address). The
  platform keeps it in the same copy as the name, the plugin's code reads it and cannot write it, and
  Todo's erasure of the person removes it with the name. Same operation, same key; no key or role changed.
- 2026-12-07: PERMISSIONS.md re-emitted in D-75's words (app, published module): headings and
  prose only. No operation, key or role changed.
- 2026-12-08: `todo/get-list` (`GET /lists/{listId}`), one list if the caller reaches it, under
  `list:contribute` on that list: kernel-composed, so it reads the one row and counts nothing. Todo's
  routes to the Notes plugin ask it before reading a list's notes as the person, in place of a page
  of the list's items. No key or role changed.
- 2026-12-10: Todo offers the person contract, `@substrat/identity.person@1` (app contracts §6), served
  by `todo/resolve-person` and `todo/person-profile`. A plugin install that uses the contract and is
  bound to an install of Todo may call those two there, holding `people:resolve` on that install alone,
  and loses both when it is unbound. This names no plugin. The `notes` peer stays, for
  `todo/vouch-access`, which the contract does not include, and for installs with no contract binding.
  New "Offered to bound installs" section in `PERMISSIONS.md`; no key or role changed.
- 2026-12-11: Todo offers a contract of its own, `@todo/lists@1`, served by `todo/vouch-access`: whether a
  person may see a list or an item. With the person contract, a bound install of a plugin now reaches
  everything the `notes` peer entry gives. A bound install that uses it holds `people:vouch` there, as the
  peer does. The entry stays until every install of Notes is bound. No key or role added.
- 2026-12-11: Notes may call here AS the person signed in to it (D-96): `delegations` names `notes` on the
  peer channel with `list:contribute` alone, so a call it makes for someone reads a list or an item the
  way that person sees it here, and is held to reads whatever the key allows. The person is who this
  app's own directory says the login is; nobody new is let in. New `todo/get-item` (`GET /items/{itemId}`),
  one item under `list:contribute` on the list it is on, as ticking it off is: what Notes asks before it
  keeps a note on an item. New "Delegations" section in `PERMISSIONS.md`; no key or role added.
- 2026-12-12: Someone an invite names can now get in (#4578). Hosted, the door let a newcomer in only
  through the owner seat or a platform member invite, so the person `todo/invite` mailed ("sign in with
  this address") was answered 401. Todo now opens sign-up at the `member` role, and only to those
  `todo/invited` admits: an open invite, to a list not in the trash, names the address the issuer
  verified. Anyone else is still not let in. New `todo/invited`, asked before anything is seated, so it
  checks nothing by declaration (the newcomer holds no role yet; the verified address is the
  authority, and the answer names nothing but that). A stranger's refusal writes no row. No key or
  role added.
- 2026-12-12: Todo's `peers` names Notes by name only (D-89). Notes was allowed `todo/resolve-person`,
  `todo/person-profile` and `todo/vouch-access` there; the person contract and `@todo/lists@1`, which
  Todo already offers, serve the same three, so an install of Notes bound to this Todo for them keeps
  everything it had, and one not bound is refused. The entry stays with no operation and no key, so a
  Notes pushed pinned to its tenant is still read as `notes`, the name its bindings and any switch-off
  are recorded under; it goes once the platform names a bound install by its binding (#4631). No key,
  role or offer changed.
- 2026-12-12: Todo's delegation to Notes names `@todo/lists@1` instead of Notes (D-89). An install bound
  to this Todo for that contract may still read a list or an item as the person signed in to it, with
  `list:contribute` alone, on a peer call; an install not bound for it may not. Todo now grants no app
  anything by name, in its `peers` or its `delegations`. PERMISSIONS.md's Delegations row names the
  contract. No key, role or offer changed.
- 2026-12-16: Todo's `peers` no longer names Notes (D-89). The platform now reads a bound install under
  the name its binding recorded (#4631), so the name-only entry had nothing left to keep. An install of
  Notes bound to this Todo for the person contract and `@todo/lists@1` is admitted by that binding
  alone, under the name it was bound under, and its switch-off is recorded under the same name; one not
  bound is refused. Todo's `peers` is empty. No key, role or offer changed.
- 2026-12-17: An install bound to this Todo whose use of the person contract acts as the person may
  read here for the person signed in to it, with the keys Todo's offer holds and within what that
  person holds here, writing only when one owner holds both apps (D-89, row 14 step 3-2; D-96). PERMISSIONS.md's Offers section says so in
  three lines; the offer's keys are the ones it already listed. No key, role or offer changed.
- 2026-12-21: Todo uses the Notes plugin's `@notes/notepad@1` as the person signed in here (D-89 part C),
  optionally, since Todo runs with no Notes installed. The plugin routes (`src/notes-plugin-routes.ts`)
  already call Notes as the person; the use says so, and a binding for it gives this app none of Notes'
  keys as itself. PERMISSIONS.md lists the use. No key, role or offer of Todo's changed.
