# What is an app?

An **app** is the business: the software a service firm, a workshop, a shop, or an HR
team actually runs on. It owns everything with a user's fingerprints on it — **vocabulary,
pricing, roles, screens, workflows** — and it composes the [published modules](/engines/) and the
kernel underneath.

Where a published module is a reusable *contract*, an app is a *composition plus a product*. It
is where the three layers meet: the kernel's guarantees, the published modules' invariants, and the
business's own logic, wired together in one place you can read.

## What an app owns (and what it borrows)

- **Borrows invariants** from published modules by calling their in-scope functions inside its *own*
  operations — same transaction, so a published module's state machine and the app's own tables
  commit together or not at all.
- **Does its own permission check** as the first line of every operation; published modules never
  decide who may call an app.
- **Adds side tables keyed by a published module's ids** when it needs extra data on a published module
  entity — never a column upstream (a module's tables are private).
- **Owns the screens** — the screens are the app's own, composed over one API; the kernel and
  published modules ship headless.

The design test cuts both ways: if an app ever needs to *fork* a published module, the published module
drew its line wrong; if an app hand-rolls tenancy, audit, or permissions, it's
reaching below its layer.

## A curated set, not a pile

These demos are chosen, not accumulated. Each one exists to prove a **different way of using
the platform** — a distinct point in the design space — so the set as a whole shows the
range, and no two demos teach the same lesson.

| App | Package | The shape it uniquely shows | Published modules composed |
|---|---|---|---|
| **[Meridian](/verticals/meridian)** (HR) | `demos/meridian` | The **shape-breaker** — its *core* domain has no published module, so leave, time and expenses are app code on the kernel alone (`protocol` is composed for onboarding only); multi-country scopes diverging from one codebase; one **role-adaptive app** (employee + manager in the same surface) | `protocol` only |
| **[Handlebar](/verticals/handlebar)** (bike workshop) | `demos/handlebar` | The **canonical composition** — published modules cooperating through events with zero imports between them (the star-topology showpiece), plus the *pricing moment* where app logic meets a published module transition; the second shape that *forced the protocol module to be extracted* from the first field-service demo | `workorder` · `invoicing` · `protocol` |
| **[Kallkälla](/verticals/shop)** (coffee shop) | `demos/shop` | **Two audiences, one source of truth** — a customer storefront and a staff back-office as separate apps over one API; `invoicing` reused far outside field service | `invoicing` (+ its own commerce module) |
| **[Manyfold](/verticals/manyfold)** (headless CMS) | `demos/manyfold` | **Content lifecycle on the kernel alone** — a draft → review → publish state machine that can't skip, append-only revisions, freeze-on-publish with a content hash, and references resolved at delivery, all **composing no published module at all**; **multi-scope, "site = scope"** — one tenant runs many sites, each its own scope, the same login a different role in each | *none* — kernel only |
| **[Todo](/verticals/todo)** (shared lists) | `demos/todo` | **User-initiated sharing on a record app** — sharing one list with one person is `ctx.grant`/`ctx.revoke` on that entity, revocable and transactional with the operation, never an org per row; a **403 wall told apart from an empty list**; and the [walkthrough](/guide/walkthrough-todo) shows every file of it | *none* — kernel only |
| **[ticket0](/verticals/ticket0)** (support desk) | `demos/ticket0` | **A public, unauthenticated surface** — an embeddable chat widget confined by a session token and an origin allowlist rather than a login; an **AI assistant as a member of staff** with a principal and a granted role, supervised or autonomous per desk; **honest cost** through an append-only meter only the desk admin may read — the desk on [Ask the docs](/guide/support) is this demo | `metering` |
| **[Tock](/verticals/tock)** (measured file loads) | `demos/tock` | **A runtime schema the data may disagree with** — Manyfold also models content types as data but refuses anything that does not match; Tock records the mismatch instead, so a field that arrived undeclared and a field declared that never arrived are both findings. Plus **corrections that supersede without destroying**: a re-run writes a new run, the old one keeps its numbers and the content-hashed rules that produced them, and which run is current is derived rather than stamped. *Runs locally end to end; not deployed* | *none* — kernel only |
| **[Notes](/verticals/notes)** (a plugin of Todo) | `demos/notes` | **People owned by another app** — a second app in the same tenant with no owner seat, invitations or members of its own: its door asks Todo who each login is, by a peer call, and keeps the answer for five minutes | *none* — kernel only |
| **[Start](/verticals/start)** (the homepage dialog) | `demos/start` | **An app most of whose users never sign in** — a visitor is a service account plus a dialog key, the assistant is a principal with a system-held role, and signing in claims the draft by grant; every limit ends in a guided dialog, never an error | *none* — kernel only |

The through-line: **structurally repetitive, operationally rich** — the foundation is the
same, the vocabulary and shape are not. That is exactly the segment Substrat is for.
