# Manyfold — concept spec

> A generic multi-scope headless CMS on Substrat. **Site = scope.** Content types are
> real, typed, connected models; the editorial lifecycle is the invariant. Design corpus:
> [cms-content.md](cms-content.md) (the data model,
> the compile-to-migration mechanism) and
> [ui-brief.md](ui-brief.md) (the 13 views).

## The firm

**Nordlys Studio** — a small content agency (one tenant) that runs published sites for its
clients. Each client site is a **scope**. Editors switch between sites; roles are held **per
site**, so an editor on one site is a nobody on another.

Three sites (scopes): `cafe`, `padel`, `law`.

## The cast (who does what, who is denied what)

| Person | cafe | padel | law |
|---|---|---|---|
| **Maja Lindqvist** | Admin | — | — |
| **Emil Berg** | Publisher | Author | Viewer |
| **Sofia Ruiz** | Author | — | — |
| *jonas@nordlys.studio* | *pending invite* | — | — |

The denials the demo exists to prove:
- An **Author** (Sofia on cafe, Emil on padel) can draft and submit, but **cannot approve or
  publish** — the workflow gate.
- A **Viewer** (Emil on law) can read but **cannot write** anything.
- Emil is a Publisher on cafe but only an Author on padel — the **same login, different
  authority per scope** (K-22). Acting on `law` as a Viewer is denied where he could publish on
  `cafe`.
- **Scope isolation**: publishing on `cafe` leaves `padel` and `law` untouched; a principal with
  no role in a scope is denied every write there.

## Vocabulary → the platform

The vertical owns **content types, the editorial roles, the price of nothing** (it's a CMS).
The lifecycle state machine, revisions, and freeze-on-publish are the invariants — Milestone A
holds them in the vertical (decision 27; the `engines/content` extraction waits for a second
content vertical).

**Content types** (fixed for Milestone A, authored as `defineContentType` definition objects so
the model-builder views have real data and the typed-table migrations can be generated later —
see cms-content.md §9). Milestone A persists bodies as a validated JSON revision; the operations
are identical to the typed-table form, so the storage can swap underneath without touching them.

- **Page** — `title`, `slug`, `body` (richText), `hero` (assetRef), `blocks` (refMany→Snippet),
  `seoTitle`, `seoDescription`.
- **Post** — Page's fields **plus** `author` (ref→Author), `publishedAt` (date), `tags` (text[]),
  `category` (enum: news | guide | release).
- **Snippet** — `name`, `kind` (enum: banner | cta | quote), `body` (richText).
- **Author** — `name`, `bio` (richText), `avatar` (assetRef). Exists so `Post.author` and the
  reference/linking beats have a real target.

**Vertical tables** (all `manyfold_`): `manyfold_entry` (the lifecycle spine — type, status,
slug, which revision is draft/published), `manyfold_revision` (append-only bodies + freeze
hash), `manyfold_status_log` (append-only transition audit), `manyfold_delivery` (the published
projection a `content.published` consumer maintains — the fat-event → consumer beat).

**Roles** (per site): `viewer` (read) · `author` (draft + submit + restore) · `editor` (+ review)
· `publisher` (+ publish/unpublish/archive) · `admin` (+ manage members/models).

## References (the "connected" part)

References are stored by **stable entry id** (the spine `manyfold_entry.id`), never by table or
revision — so a reference survives the target's edits. At **delivery** a reference resolves to
the target's *published* revision; a reference to a still-draft or archived entry comes back
**unresolved** (`{"$unresolved": true, "reason": "not_published"}`) — a broken link the delivery
surface shows honestly rather than hiding.

## The scenario the test replays

1. **Provision** Nordlys Studio + three sites; all journals apply per scope.
2. Sofia (Author@cafe) **creates a Post**, saves a second draft revision (append-only).
3. **Denials hold**: Sofia can't approve or publish; Emil (Viewer@law) can't create on `law`;
   a principal with no cafe role is denied.
4. Emil (Publisher@cafe) **approves then publishes** → the current revision **freezes** with a
   content hash; `content.published` emits; the delivery projection updates.
5. **Delivery** serves the frozen published revision; a `blocks` reference to a *draft* Snippet
   comes back **unresolved**; after that Snippet is published, delivery resolves it.
6. **Scope isolation**: `padel` and `law` have no entries; the cafe publish changed nothing there.
7. **Restore** an earlier revision → a new revision (history intact, never mutated).
8. **Archive** the Post → it leaves the delivery projection.
9. **State machine can't skip**: publishing a fresh draft (never approved) fails;
   re-publishing/again-freezing a frozen revision fails.


## Roles and permissions (generated)

<!-- substrat:roles -->

| Role | What they can do |
| --- | --- |
| `admin` | `content:admin` — Manage members, roles, and content models<br>`content:author` — Create and edit drafts, submit for review, restore revisions<br>`content:manage-sites` — Create new sites (provision a new scope for the tenant)<br>`content:publish` — Publish, unpublish, and archive entries<br>`content:read` — Read entries, revisions, and content models<br>`content:review` — Approve or reject entries in review |
| `author` | `content:author` — Create and edit drafts, submit for review, restore revisions<br>`content:read` — Read entries, revisions, and content models |
| `editor` | `content:author` — Create and edit drafts, submit for review, restore revisions<br>`content:read` — Read entries, revisions, and content models<br>`content:review` — Approve or reject entries in review |
| `publisher` | `content:author` — Create and edit drafts, submit for review, restore revisions<br>`content:publish` — Publish, unpublish, and archive entries<br>`content:read` — Read entries, revisions, and content models<br>`content:review` — Approve or reject entries in review |
| `viewer` | `content:read` — Read entries, revisions, and content models |

<!-- /substrat:roles -->

## Entity model (generated)

<!-- substrat:entities -->

```mermaid
erDiagram
    e1["manyfold-entry"] {
        string created_at
        number draft_rev
        string id PK
        number published_rev
        string slug
        string status
        string type_key
        string updated_at
    }
```

<!-- /substrat:entities -->

## Processes (generated)

<!-- substrat:processes -->

### manyfold-entry

Moves through its `status`.

```mermaid
stateDiagram-v2
    state "approved" as s1
    state "archived" as s2
    state "draft" as s3
    state "in_review" as s4
    state "published" as s5
    state "unpublished" as s6
    [*] --> s3
    s1 --> s2 : manyfold/archive
    s1 --> s5 : manyfold/publish
    s1 --> s4 : manyfold/submit-for-review
    s2 --> [*]
    s3 --> s2 : manyfold/archive
    s3 --> s4 : manyfold/submit-for-review
    s4 --> s1 : manyfold/approve
    s4 --> s2 : manyfold/archive
    s4 --> s3 : manyfold/reject
    s5 --> s2 : manyfold/archive
    s5 --> s6 : manyfold/unpublish
    s6 --> s2 : manyfold/archive
    s6 --> s4 : manyfold/submit-for-review
```

<!-- /substrat:processes -->

## Decisions log

- 2026-10-18: The three sections above are generated by `substrat concept sync` from `model.json` and
  `PERMISSIONS.md`, and `pnpm lint:concept` fails when they are stale. Add a line here, by hand,
  on every change to the model or to a permission.
- 2026-10-18: PERMISSIONS.md re-emitted with its new Operations section, which names the key each
  operation declares it checks and what that check narrows to. No operation, key or role changed.
- 2026-12-07: PERMISSIONS.md re-emitted in D-75's words (app, published module): headings and
  prose only. No operation, key or role changed.
