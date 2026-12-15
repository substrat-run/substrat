# Start (the homepage dialog)

`demos/start` is the dialog on Substrat's own homepage. A visitor describes how their business
works, answering one question at a time. An assistant writes it up as a draft specification
while they type, and they leave with that draft, all before they sign in. Signing in claims it.

## Overview

Start exists to show one shape: **an app most of whose users never sign in**. Everything a
visitor does happens before there is a person to grant anything to. It proves:

- **A visitor is nobody, and that is a principal too.** Every unauthenticated request acts as a
  service account the app's door creates at provision, the `besokare` role. That role's keys open
  nothing on their own. Each of its operations also asks for the dialog's own key: a random value
  handed out once, kept in a cookie, and stored only as a hash. Another visitor's dialog is a
  `not_found`, not a `403`.
- **The assistant is a principal with a system-held role.** The assistant's side of a turn is
  written by a third service account holding `dialog:assistera`. That key is reserved to a
  system principal (`holder: 'system'`), so no person's role can carry it, and the visitor
  cannot pose as the assistant even with the dialog key in hand.
- **Signing in is a claim, by grant.** A person who signs in while holding a dialog key may claim
  its draft. The claim writes who claimed it and gives them the `utkast` grant shape (read and
  change) on that one draft. It also closes the draft's share link. From then on the dialog key
  can change nothing and reads only that the draft was claimed and its id: not the draft, not the
  conversation. The key stays in a cookie, perhaps on a shared computer, and what the owner writes
  next is theirs.
- **Every limit ends in a working dialog, never in an error.** A per-visitor daily allowance, an
  hourly allowance for the whole site, a daily cost cap in kronor and a maximum number of
  assistant turns each switch the dialog to **guided** mode, which asks the same five questions
  without a model. A model call that comes back without a price, or whose model the price list
  does not know, is refused and goes guided as well. The visitor gets a draft either way.
- **Staff see counters, never content.** `start-personal` reads dialogs per day and mode, model
  cost per day and how many drafts were claimed. No operation gives that role a conversation or
  a draft.
- **What nobody claims is forgotten.** An hourly schedule bins a dialog nobody claimed after 30
  days, and the derived purge deletes it a day later, its turns and its draft with it. The
  per-visitor counts, kept under a salt that changes every day, go after two days.

## At a glance

| | |
|---|---|
| **Package** | `@substrat-run/demo-start` |
| **Published modules composed** | *none*: kernel only. The assistant's turns are the app's own table, `start_turer` |
| **Own tables** | `start_dialoger` · `start_utkast` · `start_turer` · `start_timkvot` · `start_dygnskostnad` · `start_besokarkvot` · `start_dygnssalt` |
| **Roles** | `start-personal` (counters), `utkastagare` (claim a draft, given at sign-up); service accounts `besokare`, `lanklasare` (reads a shared draft by its link) and `assistent` (system-held) |
| **Permission surface** | [`PERMISSIONS.md`](https://github.com/substrat-run/substrat/blob/main/demos/start/PERMISSIONS.md): 11 keys, 1 module, 5 roles, 1 entity grant shape |
| **Model** | One model through the platform's model host, priced per call against the rate card |
| **Auth** | [OIDC only](/concepts/identity), for the people who sign in |
| **Apps** | Static pages in `site/`, served by the worker beside the API (`:8883`). No web app |

## The cast & what's denied

| Who | Can | Cannot |
|---|---|---|
| A visitor (the `besokare` service account plus a dialog key) | Start a dialog, answer, edit the draft, make a share link | Open any other dialog; write the assistant's side; see counters |
| The share link (`lanklasare`) | Read the one draft its key names, while it is unclaimed | Anything else; a claimed draft's link is closed |
| The assistant (`assistent`, system-held) | Write its side of a turn the visitor opened, and fill the draft | Start or answer a dialog; act outside a turn |
| Ada (`utkastagare`) | Claim the draft she holds the key to; then read and change it | Claim a draft already claimed; read Bo's |
| Stina (`start-personal`) | Read the counters | Read any conversation or draft |
| Rut, staff at another install | Read her own install's counters | Anything in Stina's install |

## Run it

```bash
pnpm --filter @substrat-run/demo-start dev
```

That runs the dev issuer (`:8879`) and `substrat serve` (`:8883`). Open `http://localhost:8883/`
and answer the first question. With no model configured every dialog runs guided; the draft and
the limits behave the same.

## Deliberately out of scope

- **A bot check on starting a dialog.** The check is written and wired but off. The per-visitor
  and hourly allowances, the daily cost cap and the router's rate limit bound the cost without it.
- **Booking a call from the draft.** The button stays hidden until there is an address to send
  it to.
- **One principal per anonymous dialog.** Visitors share one service account and are told apart
  by the dialog key. A principal per dialog is a platform question, open as
  [#4230](https://github.com/substrat-run/substrat/issues/4230).
