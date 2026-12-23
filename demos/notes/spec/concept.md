# Notes — concept

> A plugin of the Todo demo: a second vertical in the same tenant that owns no people. The
> smallest thing that proves one app can take its people from another.

## What it is

A shared notepad for a Todo workspace. A member writes a note; every member who may use the
workspace's plugins reads them all. That is the whole product, on purpose: the subject here is
who gets in, not what they do once inside.

## Who owns what

| | Todo (the host app) | Notes (the plugin) |
|---|---|---|
| People, and who may use plugins | owns | asks |
| Sign-in | the tenant's issuer | the same issuer |
| Invitations, owner seat | its own | none |
| Data | lists and items | notes, in its own scope |
| Code and deploys | its own | its own |

Notes runs as its own vertical, with its own scope and its own database. It cannot read a
Todo table, and Todo cannot read a note.

## How a person gets in

Notes declares that it depends on Todo and takes its people from it (`substrat.dependencies`),
and Todo allowlists it as a peer for one operation: `todo/resolve-person`, the person contract
(`identity.person@1`).

1. Somebody signs in to Notes at the shared issuer.
2. Notes has not seen the login, so it asks Todo who it is.
3. Todo answers with the member's id and the roles they hold for plugins, or with nobody.
4. Notes lets the person in as that id, seats the roles it maps them to, and keeps the answer
   for five minutes.

After five minutes the next request asks again. So when a Todo admin takes a member's plugin
access away, that member loses Notes within five minutes, and nothing has to be pushed.

## Design decisions

- **The copy is lazy.** Nobody is synchronised ahead of time; a person is copied when they
  first sign in. Only people who use Notes are ever known to it.
- **The member's id in Todo is their principal in Notes.** One person, one id, in both.
- **It fails closed.** If the answer is older than five minutes and Todo cannot be reached,
  Notes admits nobody.
- **Roles.** Todo answers `member` for someone with plugin access; Notes maps that to its own
  `writer` (read and write notes, on the notepad and on Todo's items). A member without access is
  known and holds nothing.
- **Todo may act for a person here, with the notepad's keys and the item-note read.** Notes offers
  `@notes/notepad@1`, and Todo uses it AS the person signed in to it: the install a tenant binds here
  for the contract calls as that person, capped to the keys the offer opens, `note:read`, `note:write`
  and `item-note:read`, and as itself is admitted to none of them. Item notes have keys
  of their own (`item-note:read`, `item-note:write`) because their operations trust Notes' door to
  have asked Todo to vouch for the list or item first, and a call made for a person does not pass
  that door. For a read that is no loss: the vouch asks Todo, and a read Todo makes is filtered by
  Todo's own answer, the person's read of the list there, before anything reaches a screen. A write
  is not offered: it would record the person as author on whatever list id Todo named, with
  nobody asked, so it stays at Notes' own door.
- **Only while Todo's install is bound and switched on here.** Nothing in Notes names Todo: no `peers`
  entry and no `delegations` entry. What admits it is its install's binding for the notepad, and the
  operator's switch for that install, recorded under the name its binding carries, stops its calls.
- **No name or address is copied.** The answer carries an id, a status and role keys. A note
  shows its author's id; showing a name is a later, separate read from Todo.

## Roles

<!-- substrat:roles -->

| Role | What they can do |
| --- | --- |
| `writer` | `item-note:read` — Read the notes on Todo items, once Todo has vouched for the list<br>`item-note:write` — Write a note on a Todo item, once Todo has vouched for it<br>`note:read` — Read the notes in this workspace<br>`note:write` — Write a note |

<!-- /substrat:roles -->

## Entities

<!-- substrat:entities -->

```mermaid
erDiagram
    e1["item_note"] {
        string author_id
        string created_at
        string id PK
        string item_id
        string list_id
        string text
    }
    e2["note"] {
        string author_id
        string created_at
        string id PK
        string text
    }
```

<!-- /substrat:entities -->

## Processes

<!-- substrat:processes -->

_No lifecycle is declared: nothing here moves through stages._

<!-- /substrat:processes -->

## The scenario the test replays

1. Ada, the Todo admin, gives Björn plugin access.
2. Björn signs in to Notes directly, is let in and writes a note.
3. Cleo, a member of another tenant's Todo, is refused.
4. Ada takes Björn's access away. He keeps it until his copy expires, then is refused.
5. With Todo unreachable and his copy expired, nobody is admitted.

And the call Todo makes as a person (`test/delegated.test.ts`):

1. Ada signs in at Todo and writes a note in Notes through Todo; Notes records her as its author.
2. Todo reads item notes as Ada and as Björn, only on the lists each of them reads in Todo; a list
   nobody shared with Björn and an id that is nothing are the same `403`. The same call cannot
   write an item note, though Ada holds that key in Notes.
3. Björn is refused until Ada gives him plugin access, and again once his copy expires after she
   takes it away.
4. With Todo switched off as a peer of Notes, everyone is refused through Todo; on again, admitted.

## Decisions log

- 2026-11-13: First version. One entity (`note`), two operations, two keys (`note:read`,
  `note:write`) and one role, `writer`, which holds both and is seated only by the door, from what
  Todo answers.
- 2026-11-13: One screen (`app/`): the notes, and a box to write one, with a message for each of
  the door's refusals. No key, role or operation changed.
- 2026-11-13: The screen is gone again. Notes has no web app: Todo's app draws what the plugin adds
  (item notes on the list screen, and a Notes page) for whoever the plugin lets in, so a person sees
  one app. No key, role or operation changed.
- 2026-11-13: Notes on Todo's items (`item_note`, `notes/add-item-note`, `notes/list-item-notes`), kept
  apart from the notepad. The two operations have no route of their own: the door's routes ask Todo
  (`todo/vouch-access`) whether the person may see the list or item first. No key or role changed.
- 2026-11-13: The notes on items are one tab in Todo, beside the lists' views, grouped by list and item.
  `notes/list-item-notes` takes no list to read every item note, and the door's `GET /api/item-notes`
  keeps only those on lists Todo vouches for, asking once per list. No key or role changed.
- 2026-11-15: Todo may call Notes as the person signed in to it (#3161): a `delegations` entry for
  `todo`, on the `peer` channel, with `note:read` and `note:write`. Item notes move to two keys of
  their own, `item-note:read` and `item-note:write`, which `writer` also holds, so the delegation
  cannot reach them: their operations rely on the door's vouch, which a delegated call skips.
- 2026-11-15: Todo is declared a peer of Notes, allowlisted for no operation, holding one new key
  reserved to it, `todo-peer:admit`, which no operation checks. A call Todo makes for a person
  passes Todo's peer admission, so the peer switch is the operator's lever over it as well.
- 2026-12-07: PERMISSIONS.md re-emitted in D-75's words (app, published module): headings and
  prose only. No operation, key or role changed.
- 2026-12-08: Todo's delegation gains `item-note:read`, the read alone, by the owner's decision on
  the route `docs/rfc/dependent-people.md` §6 chose: Todo's screens read item notes through Todo's
  own routes, as the person, after the person's own read of the list there. `item-note:write` stays
  Notes'. No operation, role or other key changed.

- 2026-12-10: Notes declares itself a plugin that uses the person contract, `@substrat/identity.person@1`
  (app contracts §4): its host is the one app that use is bound to at install. It names no host, so
  any app offering the contract with a fitting shape can be one. Todo's `notes` peer entry still
  admits it today. No operation, key or role changed.
- 2026-12-11: Notes uses a second contract, Todo's own `@todo/lists@1`: whether a person may see a list or
  an item, the question its door already asked. A plugin's uses are all bound to one host, so that host
  is now a Todo. No operation, key or role changed.
- 2026-12-11: Notes asks Todo AS the person signed in here (D-96) before it shows or keeps a note on an
  item: their own read of the list (`todo/get-list`) or the item (`todo/get-item`), in place of
  `todo/vouch-access`, which it asked as itself. Its entry keeps each session's refresh token to do so.
  The contract use and Todo's `notes` peer entry stay until Notes runs this everywhere. No operation, key
  or role of Notes changed.
- 2026-12-12: PERMISSIONS.md gains a section on the contracts Notes uses from the app it is bound to (D-89
  Q3): both of its uses, `@substrat/identity.person@1` and `@todo/lists@1`, call as the app, and the fields
  an offer marks as a person's data are withheld from it. That is what the uses already did; the manifest
  now says it, read off the model. No operation, key or role changed.
- 2026-12-21: Notes offers its own contract, `@notes/notepad@1`: writing and reading the notepad, and
  reading the notes on a host's items (D-89 part C). Todo uses it as the person signed in there, so an
  install of Todo bound to this Notes for it acts here only for that person, with the offer's keys
  (`note:read`, `note:write`, `item-note:read`) and within what the person holds here; as itself it is
  admitted to none of the three operations and holds none of the keys. These are the keys Todo's
  `delegations` entry already names, and writing an item note stays out, as before. The `peers` and
  `delegations` entries naming Todo stay until a later change takes them out. No operation, key or role
  changed.
- 2026-12-23: Notes no longer names Todo (D-89): its `delegations` entry for `todo` and its `peers` entry
  for `todo` are removed, and with them the key `todo-peer:admit`, which no operation checked and no role
  held. The offer of `@notes/notepad@1` and the binding a Todo install makes for it stand for both: the
  same three keys for a person, none for the app, and the operator's switch for the bound install. A Todo
  install not bound here for the notepad is refused, as #4726 refused an unbound Notes at Todo. No
  operation or role changed.
