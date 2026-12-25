# Notes (a plugin of Todo)

`demos/notes` — a second app in the same tenant as Todo that owns no people. It keeps a
workspace notepad and notes on Todo's items, and has no owner seat, invitations or members of its
own: who gets in is decided in Todo, and who sees an item's notes too.

## Overview

Notes exists to show one shape: **an app that takes its people from another app**. A shared
notepad is the whole product, so the only thing on the page is who is let in. It proves:

- **A plugin is its own app.** Its own scope, its own database, its own deploys. It cannot
  read a Todo table and Todo cannot read a note. The two cooperate through one
  [peer call](/concepts/cross-vertical).
- **The other app answers who a login is.** When someone Notes has not seen signs in, its door
  asks Todo's `todo/resolve-person` and gets back an id, a status and role keys, or nobody. That
  question and answer are the person contract, `identity.person@1`; see
  [People owned by another app](/concepts/identity#people-owned-by-another-app).
- **One person is one id in both apps.** The id Todo answers becomes the person's principal in
  Notes, so a note's `author_id` is the member's id in Todo.
- **The platform keeps each person's name and address, not Notes.** Right after that answer the door
  asks `todo/person-profile` what the person is called, and keeps the name and the address beside
  their login, outside Notes' own tables, so an erasure in Todo removes them too. Notes' operations
  can read the copy (`ctx.personProfile`) and cannot write it; none of them shows it yet.
- **The answer is kept for five minutes, and that is the bound.** Within it a request costs no
  call. After it the door asks again, so access given or taken away in Todo reaches Notes within
  five minutes, in both directions.
- **It fails closed.** With the kept answer expired and Todo unreachable, Notes admits nobody
  and answers `503`. An outage shorter than five minutes goes unnoticed.
- **It has no screens of its own.** A person sees one app, Todo. When the plugin lets them in,
  Todo's app shows what it adds: notes under each item on the list screen, and a **Notes** tab
  beside Active, Archived, Trash and Table. Someone not switched on sees Todo as it is without the
  plugin. Those panels reach Notes with the browser's Todo session, which the local run no longer
  accepts (see [Run it](#run-it)), so they are hidden for now.
- **A note depends on an item it does not own.** The plugin keeps the note and the item's id;
  Todo keeps the item. The Notes tab reads each item from Todo as it is now, so a ticked item's
  notes show it done, a deleted item's notes stay the plugin's and say their item is gone, and a
  binned list's notes leave the tab, because Todo stops vouching for it.
- **A note on a Todo item follows the item's sharing.** Notes keeps the note; Todo knows who may
  see the item. So before showing or adding one, Notes asks Todo, as that person, to read the list or
  the item (`todo/get-list`, `todo/get-item`), and answers `403` when Todo refuses, the same for an
  item that does not exist. Todo holds such a call to reads (D-96).
- **Nothing personal is copied.** The answer carries no name and no address. Notes keeps which
  login is which id, and the roles it seated.
- **Todo can call Notes as the person signed in to it.** The call carries a token the issuer
  exchanged for that person, Notes' door checks it, and the call runs as them, capped to the
  notepad's keys. See [Todo calling Notes as a person](#todo-calling-notes-as-a-person).

## At a glance

| | |
|---|---|
| **Package** | `@substrat-run/demo-notes` |
| **Published modules composed** | *none* — kernel only |
| **Own tables** | `notes_notes` · `notes_item_notes` |
| **Roles** | `writer` (read and write notes, on the notepad and on items), seated only by the door: Todo's `member` answer maps to it |
| **Permission surface** | [`PERMISSIONS.md`](https://github.com/substrat-run/substrat/blob/main/demos/notes/PERMISSIONS.md) — 4 keys, 1 module, 1 role, 1 delegation (`todo`, notepad keys, `peer`) |
| **Calls** | `todo`, for `todo/resolve-person`, `todo/person-profile` and `todo/vouch-access`, and nothing else: the two contracts it uses, `@substrat/identity.person@1` and `@todo/lists@1` |
| **Auth** | [OIDC only](/concepts/identity), at the same issuer as Todo |
| **Apps** | API only (`:8881`). The dev command serves Todo beside it as its peer (`:8882`) and runs Todo's web app (`:5278`) against that |
| **Status** | Runs locally, both apps on their generated entries in workerd (`substrat serve --peer`). The hosted door and the call made as a person are built (`workerDoor({ people })`, `peerAs`); this pair is not deployed |

## The cast & what's denied

The cast is Todo's. Nobody is seeded into Notes.

| Who | In Todo | In Notes |
|---|---|---|
| **Ada** | `admin` — decides which members may use plugins | let in once she gives herself plugin access |
| **Björn** | `member`, same tenant | `403` on every operation until Ada gives him plugin access; reads and writes notes after |
| **Cleo** | `member` in a different tenant | `403` — Todo in this tenant has nobody for her login |

## Run it

```bash
pnpm --filter @substrat-run/demo-notes dev
# Todo    http://localhost:5278    (Plugins is in the account menu)
# Notes   http://127.0.0.1:8881    (an API: /api/docs, /api/notes)
```

Three processes: the dev issuer with Todo's cast and Notes' delegations, `substrat serve --peer
../todo=8882`, which runs Notes' generated entry and Todo's side by side in workerd and carries the
peer calls between them as the platform does, and Todo's web app. Each app signs in at the issuer
as a client of its own, `notes` and `todo`. The Todo served here keeps its data under Notes'
`.data`, apart from the one `pnpm todo-demo dev` serves, so stop that one first: both use port 5278.

Open Notes at `127.0.0.1` rather than `localhost`: a browser keeps cookies per host, not per port,
and the two apps' session cookies share a name.

To see the person contract at work:

1. In Todo, sign in as **Ada**, open **Plugins** from the account menu, and switch on Björn.
2. Open `http://127.0.0.1:8881/api/auth/login` and sign in as **Björn**. Within 30 seconds of
   step 1, `http://127.0.0.1:8881/api/notes` answers his notes; before it, `403`.
3. Sign in as **Cleo**: Todo has nobody for her login, and Notes answers `403`.
4. As Ada, switch Björn off. Within 30 seconds Notes refuses him again.

Notes keeps an answer from Todo for 30 seconds so this can be watched (`ttlSeconds` in
the `people` of its `substrat.dependencies` entry); the door's own default is five minutes.

Todo's own screens show the plugin in this run: the notes on a list's items, and a **Notes** tab
with every note on the items of lists you can see. The browser asks Todo only, and Todo reads the
notes from Notes for you (below), so they show for whoever Notes lets in and only on the lists that
person reads in Todo. They are read here, not written: writing a note on an item is Notes' own.

`test/people.test.ts` drives both apps over HTTP as several people, with the door's clock in the
test's hands: a member with access is let in as the same id, another tenant's member is refused,
access taken away is lost when the kept answer expires and not before, and nobody is admitted
on an expired answer while Todo is down.

## Todo calling Notes as a person

Todo also calls Notes **as the person signed in to Todo**. Todo's API has four routes that do it
(`src/notes-plugin-routes.ts`), and its screens read the item notes from them. Each names the
contract Todo uses and one of its members, never Notes: `door.peerAs(c, { contract: '@notes/notepad@1' },
'itemNotes', { listId })`. The install a tenant binds Todo's install to for that contract is the one
reached, and the member runs as the operation that install's version offers it through (`itemNotes`
is `notes/list-item-notes`). Only this synchronous call names a contract; a queued call still names an app.

```bash
GET  http://localhost:8882/api/plugins/notes/notes                    # the notepad, read as you
POST http://localhost:8882/api/plugins/notes/notes                    # {"text": "..."}, written as you
GET  http://localhost:8882/api/plugins/notes/lists/<listId>/item-notes # one list's item notes, read as you
GET  http://localhost:8882/api/plugins/notes/item-notes                # every item note on a list you read
```

Todo keeps the refresh token of your session (`substrat.entry.refreshTokens`), trades it at the
issuer for a token addressed to Notes, and the peer call carries it. Notes' door checks that token (issued for Notes,
on the `peer` channel, by Todo) and lets you in as your own sign-in would, so a note written this
way has your id as its author. What it may do is capped by the contract Notes offers, which Todo
uses as the person (`as: 'person'` in Todo's model):

```ts
offers: { '@notes/notepad@1': { operations: { add: 'notes/add-note', list: 'notes/list-notes', itemNotes: 'notes/list-item-notes' } } },
```

**Item notes are read through Todo, and never written.** `notes/add-item-note` and
`notes/list-item-notes` trust Notes' door to have asked Todo whether you may see the list or item,
and a call made for a person does not pass that door. So they have keys of their own,
`item-note:read` and `item-note:write`, which `writer` holds. The delegation gives Todo the read:
Todo's routes ask the door's question themselves, reading the list as you before they answer a
single note on it, so a list nobody shared with you is `403` whether it exists or not. The write
stays out, since it would record you as author on whatever list Todo named: through Todo it is
refused even for Ada.

The routes need a session from Todo's own sign-in (a `/dev/token` bearer has none, and is `401`).
Each app signs in as its own client, `todo` and `notes`, and the issuer the dev command starts takes
Notes' delegation with `--delegations src/delegations.ts`, read off the manifest.

`test/delegated.test.ts` signs Ada and Björn in at Todo through the real login round-trip and drives
these routes: Ada writes and reads a note and Notes records her as its author; Ada and Björn read
item notes only on the lists each reads in Todo, and the same call cannot write one though Ada
holds that key; Björn is refused, admitted once given access, and
refused again once his kept answer expires after it is taken away.

## Deliberately out of scope

Names (a note shows its author's id), access per plugin (Todo keeps one flag per member for all
plugins), deploying this pair, and writing an item note from Todo's screens. Todo's app draws the
plugin's features in its own code and reads them through Todo's own routes; how a plugin ships
screens of its own for the app it belongs to is still open. Notes trusts its own door for whether an item may be seen: the
operation behind the route cannot ask Todo itself, since module code has no network.
