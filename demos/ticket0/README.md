# ticket0

An AI-assisted support desk: a chat widget you embed on your site, an inbox that
receives email, and an assistant that answers from your own documentation and is honest
about what it cost.

Design: [`spec/concept.md`](spec/concept.md). Declared surface: [`spec/model.ts`](spec/model.ts).

```sh
pnpm --filter @substrat-run/demo-ticket0 test    # 58 tests, denials included
pnpm --filter @substrat-run/demo-ticket0 dev     # issuer :8879 · api :8874 · app :5281
```

`dev` brings up four things:

| | |
|---|---|
| [:5281](http://localhost:5281) | the desk — inbox, settings, portal (React) |
| [:5279](http://localhost:5279) | a stand-in customer site with the widget on it — **Substrat's desk**, real docs, real answers |
| :8874 | the API and the public widget surface: the generated entry, in workerd (`substrat serve`) |
| :8879 | the dev OIDC issuer — sign in by picking a name |

The API is the entry a hosted desk runs (`src/worker.generated.ts`), not a node server of
its own: `substrat serve` provisions one desk, seats the sample world in `src/world.ts`, and
points its sign-in at the dev issuer. Its data persists in `.data/serve/`; delete that to
start again.

Sign in as **Markus** (desk admin — sees cost) or **Anna** (agent — cannot). The
difference is visible on the same screen, and it is a permission rather than a flag.

The inbox starts empty. A conversation arrives the way it does on a hosted desk: open
[:5279](http://localhost:5279) and ask the widget something. The sample world is built as
the desk's admin, through operations a person may call, so it configures the desk and its
knowledge base and leaves the inbox to the people writing in. Priya and Nils get in by an
invite (Settings → Team), as anyone does. The desk's owner seat is open until somebody claims
it, as on a new install, so the first unseated person to sign in takes it: sign in as Markus
or Anna first.

A local run is one desk. Kestrel, the **supervised** desk whose assistant drafts and never
posts, is the node suites': the scenario seats both desks (`src/seed.ts`) to prove neither
reaches the other, and asserts Kestrel's drafts. Locally, Dana and Omar are strangers to the
one desk.

## Embedding the widget

One `<script>` tag, and nothing else — no npm package, no custom element, no build step
on the customer's side:

```html
<script src="https://desk.example/widget.js"
        data-user="marcus@parcelbay.com"
        data-signature="a3f1…"></script>
```

`widget/widget.js` is a vanilla IIFE that appends its own `<div>` to `document.body` and
renders into a **shadow root**, so the host page's CSS cannot reach in and the widget's
cannot leak out. It ships no framework because it runs on somebody else's page, and it
follows that page's `prefers-color-scheme` — a widget that is light on a dark site reads
as an advert rather than part of the product.

| attribute | |
|---|---|
| `src` | the desk. Also the default API base — the script reads its own origin, so nothing is baked in at build time |
| `data-api` | override the base. Only the demo needs it, because the stand-in sites are served from their own ports |
| `data-user` | who this visitor is, as far as the embedding site is concerned |
| `data-signature` | that site's **server** vouching for the claim |

Both identity attributes or neither. Without them the visitor is anonymous, and gets a
contact nothing else will ever reach — made by their first message, never by opening the
bubble, so a visitor who clicks and leaves is no record at all; with them the header says
*"your site verified you"*, because the desk could check.

**The signature is the mechanism, not a formality.** It is
`HMAC-SHA256(desk secret, data-user)`, hex — what Intercom calls `user_hash` and Help
Scout calls a Beacon signature. The embedding site's backend computes it from a secret
this script never sees, which is exactly what stops a visitor claiming somebody else's
identity in devtools. The desk mints that secret at Settings → Identity verification
(`POST /api/desk/verification-secret`), which returns it **once** — every read of the
desk omits it, and rotating invalidates every signature the customer's site is currently
producing.

**Which sites may embed is the desk's decision.** `configure-desk` holds an origin
allowlist (Settings → Widget origins), and `vertical-host`'s `mountPublicSurface` —
which `harness/widget-surface.ts` mounts its routes on — checks the request's `Origin`
**header** against it, never a body field, which would be a suggestion rather than a fact. The check runs in middleware — it answers the preflight
itself, and it refuses the request *before* the handler, because withholding
`access-control-allow-origin` stops a browser *reading* a response and does nothing to
stop the write behind it. An origin removed from
the list stops working without a redeploy; the list is read per request.

Behind the script are four unauthenticated routes — open a session, post a message, read
the thread, and **ask for a person** — confined by a session token rather than a login,
since a visitor in a chat bubble has no principal.

**"Talk to a human" is a route, not a sentence.** The button used to post the words
*"Can a person take a look at this, please?"* through the ordinary message route, where
retrieval and the model treated them as a question and answered from whichever
documentation page matched best — and nobody at the desk was told anything. It posts to
`/handoff` now: one call writes what the visitor said, writes the desk's acknowledgement
so they are never left watching dots, and notifies the desk. Someone who *types* the
request instead gets the same treatment — `wantsHuman` in `harness/assistant.ts` decides
it in the surface, before the assistant is ever asked, on patterns rather than a model
call, and the questions this product's own documentation is full of ("can a person be
assigned to a work order?") are the half it is written to keep out.

Who is notified is the conversation's assignee, or — when nobody holds it, which is every
widget conversation — every agent in the desk's directory. "It is back in the inbox" is a
true thing to say about an unassigned conversation and a useless one about an escalated
one. The session lives in `localStorage`; a token that no longer names
anything (reaped session, reseeded desk) is thrown away and replaced silently rather than
shown to the visitor as an id.

The inbox and the conversation view are pushed to over the desk's live-read WebSocket
(`GET /api/live`, `mountLiveReads` from `@substrat-run/vertical-host`, #938): a frame names
what changed and the screen re-reads it, with the poll kept as a slow floor.

The widget has a feed of its own (`GET /widget/sessions/:id/live`, #1853). A visitor has no
principal, so the desk proves the session token (`ticket0/widget-watch`) and subscribes with
`vouchedWithin`, rooted at the visitor's **session**. Each public message hangs once under its
conversation's public thread, and that thread hangs under the sessions currently on the
conversation (#2044). Nothing else does, so an internal note, a draft or another visitor's
chat sends nothing at all, and a session moving to a follow-up moves one edge, not one per
message. What does arrive is a bare nudge, and the
widget re-reads its thread. Polling stays underneath: 1.5s while an answer is outstanding and
10s idle when there is no socket, a 60s floor when there is one, and nothing in a hidden tab.

The portal's conversation view has one too (`GET /api/conversations/:id/live`, #938,
`harness/portal-live.ts`). It subscribes the signed-in customer with `checkedWithin`, rooted at
the conversation's public thread and checked on their own `conversation:read-own`. So it hears
exactly the public messages `my-messages` shows them, nothing about a note, and nothing once
the grant is withdrawn: the scope re-checks it on every pass and closes the socket. A
customer CC'd on someone else's conversation is refused the feed and polls. The view polls
every 10s with no socket and every 60s with one; it used to load once. The portal's list of
conversations still loads once. A feed rooted at the contact would also reach their internal
notes, and say when each was written.

On a node host all three live routes answer 501, since it has no live reads, and every screen
polls as before. `pnpm dev` runs the generated entry in workerd (`substrat serve`), which has them.

The script is public; the API behind it is not. A desk serves it as a static asset, hosted
and under `substrat serve` alike: `scripts/copy-widget.mjs` copies it beside the built SPA,
deliberately outside Vite's import graph, because it is not part of this app — it is part of
somebody else's.

## The widget on the real docs site

The fake sites are stand-ins. The actual documentation carries the widget on **every
page**: `apps/docs/.vitepress/config.mts` puts the same `<script>` tag in each page's
`<head>`, aimed at `https://ticket0.substrat.net`, and the site's CSP names that origin
because the config reads it from the one place it is spelled. That is the whole
dogfood — the widget on substrat.net's own site, answering out of substrat.net's own
`llms-full.txt`. A head script runs once per real page load, so the bubble survives
every client-side navigation with nothing to take down and put back on the way.

To aim a local docs build at this local desk instead:

```sh
TICKET0_API=http://localhost:8874 pnpm --filter @substrat-run/docs dev     # :5173
```

and `TICKET0_WIDGET=0` builds the docs with no widget at all. For a desk to answer,
the docs origin must be on its origin allowlist (Settings → Widget origins) —
`https://substrat.net` for the hosted desk, `http://localhost:5173` for the docs dev
server.

### The platform apps embed it signed in

The console (`console.substrat.net`) and the dashboard (`app.substrat.net`) carry the
same widget, with one difference that changes everything about it: **the visitor is
already vouched for**. Both are React SPAs behind an OIDC session, so both mount
`<SupportWidget/>` from `@substrat-run/ui`, which asks its own worker for a claim:

```
GET /api/support/identity  →  { desk, user, signature }   (or { desk: null })
```

The signature is `signVisitorIdentity(secret, email)` from `@substrat-run/oidc-rp` —
the same `HMAC-SHA-256(desk secret, data-user)` a customer's backend computes,
computed here for the session the OIDC round-trip established. It is minted in the
worker, from a secret the page never sees, and served `no-store`; the browser only
carries it. A question from either app therefore arrives attached to a person, and
the desk's header says the site verified them.

What that costs at deploy time, and neither half works without the other:

| where | what |
|---|---|
| `SUPPORT_DESK_ORIGIN` (a `vars` entry in both `wrangler.jsonc`) | which desk to embed — `https://ticket0.substrat.net` |
| `SUPPORT_WIDGET_SECRET` (a secret on both workers, one canonical key in `scripts/secrets.mjs`) | that desk's verification secret, from Settings → Identity verification — **readable once**, so capture it at rotation |
| the desk's origin allowlist (Settings → Widget origins) | `https://console.substrat.net` and `https://app.substrat.net` (plus the `-test` pair), or the desk's own preflight refuses the origin before any handler runs |

One secret for both apps on purpose: they embed one desk, and a desk verifies against
exactly one secret — two keys would let the two apps drift onto opposite halves of a
rotation, and only one of them would work. Either value unset ⇒ the endpoint answers
`{ desk: null }` and the app carries no bubble at all. A deployment with no support
desk is a supported deployment, not a half-configured one.

`test/platform-identity.test.ts` is the seam under test: it signs with the platform's
function and hands the result to this desk's real `widget-start`, because two
implementations of one HMAC agreeing is the entire thing the embed rests on.

## When the assistant does not answer

Nothing the assistant does is allowed to fail silently — a customer message with no
turn against it looks exactly like a slow assistant, and it used to be the only trace
a broken one left. Three things now happen, in this order:

1. **The reason is on the turn.** A `failed` turn carries `error` — the provider's
   status line, the refused permission, whatever threw — and the conversation draws it
   as a *could not answer* card. A model that threw and an index that refused are
   recorded the same way, by the assistant, through `record-answer`, with nothing
   billed.
2. **When the assistant itself cannot act** — its service principal was never minted,
   its role never assigned, its first call refused — the host's `catch` records the
   failure through the **widget**, the principal that just accepted the message
   (`ticket0/record-assistant-failure`). Same row, same card, and an internal system
   note the customer never sees. Both hosts do this; the worker also logs it, so the
   platform's observability tail has the reason too.
3. **Settings → Assistant** shows which model this install would answer with — and
   says plainly when it is `offline/extractive`, i.e. quoting the docs because the
   platform holds no credential for the chosen provider — and where inference runs —
   beside the last day's turn and failure counts
   and the newest failures, each linked to its conversation. That read is
   `GET /api/assistant/status` (`harness/assistant-status.ts`), which wraps the declared
   `ticket0/assistant-health` and adds the one fact module code cannot know.

So "I can't get answers" has an answer of its own: open the conversation and read the
card, or open Settings → Assistant and read the list.

## The knowledge base is the real Substrat docs

The desk's source is `https://substrat.net/llms-full.txt`, which a read turns into
**538 citable sections**, each anchored at the heading that answers — so a citation
lands on the paragraph rather than a page to hunt through. Re-ingesting unchanged
content writes nothing; the content hash sees to that. A local run starts with three of
those sections recorded by the sample world; **Re-read** in Settings reads the rest.

Keeping that copy current is a **refresh hook** (below): the docs deploy calls one URL
and the desk re-reads itself, because the published `llms-full.txt` moving and the
desk's copy of it moving were two different events, and only the first had anything
driving it.

Kestrel's documentation URL is deliberately fake, so in the node suites one source
succeeds and one fails. A desk whose knowledge base can only be seen working is a desk
whose failure state nobody has looked at.

## The email relay

A public reply on an **email** conversation is a row, and something has to turn it into
mail. That something is `harness/relay.ts` — a sweep that asks
`ticket0/list-pending-outbound` what is waiting, reads each message back through
`ticket0/read-outbound`, hands it to a provider, and records what the provider named it
with `ticket0/record-delivery`. It runs as the desk's own `relay` principal, which holds
`conversation:relay` and nothing else, so the runner can send what is going out and
cannot read the inbox or write a reply of its own.

What is waiting is defined by the **absence of a delivery**, not by a queue: the sweep
is idempotent, two of them running at once converge, and a reply whose send failed is
still on the list next time. The send happens **after** the reply commits — a provider
outage must not roll back an agent's work, so it leaves a public message with no
`delivered_at`, which is the truthful state. `record-delivery` is a second call, so a
crash between the two can send twice; closing that window needs a reservation column and
is left for its own change.

The worker hangs the sweep off `executionCtx.waitUntil` on the reply request that created the
work, since a Workers isolate keeps no process up to run a timer. It is not load-bearing — a
missed sweep loses nothing.

What gets recorded is the **`Message-ID` that went out on the wire**, not the provider's
own handle for the row — at Resend those are two different values, and threading on the
wrong one is silent: the mail goes, the customer answers, and their answer opens a new
conversation. So the connector asks the provider what it actually sent, and only falls
back to the provider's id (loudly) when it will not say, because sending the same reply
twice is the worse of the two.

Sending needs a provider. `RESEND_API_KEY` in the dashboard's Env tab selects Resend;
absent, the relay refuses each send **loudly** rather than stamping a delivery nobody
made, because a desk that looks answered and is not is the worse failure. A local run has
no key, so a reply on an email conversation is refused in the log and stays undelivered.

Receiving mail is the other half (#934): a Resend inbound webhook pointed at
`POST /api/email/inbound` on the desk's hostname. It needs `RESEND_WEBHOOK_SECRET` beside
`RESEND_API_KEY` and answers 404 until both are set. The signature is verified, the email
is re-read from Resend by id, and the re-read is what `ticket0/ingest-message` records.
Attachments are named in an internal note rather than stored. Not yet done: a live check
against a real Resend account.

### More than one person on a conversation (#1086)

A mail's To and Cc are the desk's **CCs**: everyone in them but the sender, the customer and
the desk's own `from_address` is copied in, when the mail came from the customer or a CC
(capped at `PARTICIPANTS_MAX`). Every public reply on an email conversation then goes to the
customer with every CC copied, a CC's own reply lands on the same thread, and a CC who signs
in to the portal reads the thread's public messages. A person adds or removes one from the
conversation's rail.

**Forward** asks a third party — a supplier, another team — something about the
conversation, by mail. That message and their answer are a third visibility, `forward`: the
desk reads them on the thread, and no read a customer can reach returns them (not the
widget, not the portal, not the mail, not the assistant's transcript). Their answer threads
back on `In-Reply-To`; one that arrives after the conversation closed opens a conversation
of its own, never the customer's follow-up. Putting an address on a conversation is
`conversation:forward`, held by the human staff roles and by neither assistant.

Note what this is **not**: `packages/adapter-email`, which sends platform mail from
`substrat.run` (invites, signup confirmations) on the platform's onboarded sender. A
desk's reply is the tenant's own mail from the tenant's own `from_address`, and one
credential cannot be both.

## The model

By default there is **no model**: the assistant retrieves the best-matching section and
quotes it, labelled `offline/extractive` so a turn record can never be mistaken for a
generated answer. The demo runs with no credentials at all.

Give the platform a credential for the chosen provider and it generates instead. Locally
that is a `.dev.vars` beside the config `substrat serve` hands wrangler —
`mkdir -p .data/serve && cp .env.example .data/serve/.dev.vars`, then fill it in:

```sh
# TICKET0_MODEL=cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8   (the default)
CLOUDFLARE_AI_BASE_URL=https://api.cloudflare.com/client/v4/accounts/<id>/ai/v1
CLOUDFLARE_AI_API_TOKEN=…                                  # Workers AI run
```

Any row of the platform's provider table works the same way — `scaleway:…` with
`SCALEWAY_API_KEY`, `anthropic:…` with `ANTHROPIC_API_KEY`. The model call goes through
the platform's model host (`@substrat-run/vertical-host/model`, #1054), which prices the
provider's reported token counts from the rate card and hands the desk one usage line;
the desk records it in its own meter and raises it to the platform's ledger in the same
transaction. Counts the provider did not report stay zero and say so — never estimated
into a bill.

## The screens

Built from `spec/design-prompt.md`'s canvas handoff. The three constraints it calls
product rather than styling are each marked in the code where they live:

1. **public vs internal** — `app/src/views/Conversation.tsx`, `Composer`: internal mode
   restyles the entire surface (amber field, 1.5px border, inset stripe, amber caret,
   persistent label naming the customer). ⇥ toggles, ⌘↵ sends. **Forward…** is the third
   mode (#1086), slate rather than amber and with its own To field, for the one audience
   that is neither the customer nor the desk.
2. **agents never see cost** — the usage card is *absent*, not disabled, and absent
   because the API refused. Signed in as Anna there is no `$` figure on the page at all.
3. **the assistant is staff** — same avatar and meta treatment as a human. Only its
   DRAFT gets the special card: dashed border, `DRAFT · NOT SENT`, confidence bar,
   checkable citations, Send / Edit / Discard.

**Reports** (`app/src/views/Reports.tsx`) is the second screen behind `usage:read`, and
it is behind that key rather than a gentler one on purpose: its headline is cost per
resolved conversation, which is the money with a denominator. `ticket0/desk-metrics`
answers the whole screen in one read over rows the desk already had — volume by channel,
median and p90 first-response and resolution time, the backlog and its oldest untouched
thread, who resolved and replied, CSAT, and the assistant's deflection, escalation and
failure rates. Constraint 2 above applies here too: signed in as Anna the nav item is
absent, because the API refused.

**Service levels** (#1082) are set in Settings → Desk: a first-response and a resolution
target in minutes, per priority. A conversation is stamped with the instants it owes when
it arrives and again when its priority changes, so editing the targets moves nothing
already promised. "First response" is `first_public_reply_at`, the column the report's
percentile reads: a public reply from a person or the assistant counts, while a note, a
draft or the "a person will be with you" acknowledgement does not. A miss is recorded
once: by `ticket0/escalate-sla-breaches` (a declared schedule under its own
`conversation:escalate` key), or by a priority change made after the due instant (both
send the `escalated` notification), or by the late reply or resolution itself (which
notifies nobody, because it has just been dealt with). The inbox row says which target
was missed. Like every schedule here, it is **due by an event** (#3540): each write that
changes what the desk holds makes it due a millisecond after the earliest target still
running, and a desk with no target running sets no alarm. Where the platform runs due work
from the scope's own alarm, a breach is noticed as it happens. Elsewhere, which is every
desk until the platform's switch is on, the schedule runs every 5 minutes at the soonest,
so a breach is noticed up to one run late. On a hosted desk the schedules run on the deployment's own timer
(`SweeperDO` in `src/worker.generated.ts`, #1646), a pass every two minutes over every desk it has been
told about. A desk is told about when it is provisioned, and a desk provisioned before the
timer existed when the platform next reconciles it. A desk on no roster records a breach only
when somebody acts on the late conversation: a reply, a resolution or a priority change.
A snooze pauses the **resolution** target and not the first-response one (#1648): a
snoozed conversation is usually waiting on the customer, but one parked before anybody
answered still has a customer waiting for a first word. The time asleep is added to the
resolution due when it wakes, whichever way it wakes, so a due that fell inside the snooze
is not a breach. A conversation that was already snoozed when this shipped keeps its
clock running until it wakes; its next snooze pauses.

The inbox filters narrow the read **on the server**: `state`, `assignee`, `channel` and
`priority` are declared inputs on `ticket0/list-conversations`, and the kernel composes
the `WHERE` and provisions the indexes from the same operation's `filterable`. A chip
that says "State: Open" over an unfiltered list is a promise the screen is not keeping,
so they are wired rather than drawn. "Assigned to me" is the same mechanism.

## Deploying it

ticket0 is a pushable vertical: `src/worker.generated.ts` is the deploy entry (sandbox-clean,
control-plane-less — one `ScopeDO` per desk, the shared per-tenant `IdentityDO`, and one
`SweeperDO` per deployment that runs every desk's schedules), and `substrat.runtimeNeeds`
in package.json is the whole deploy config. The entry is generated (#3524): `pnpm lint:entry`
re-emits it from `substrat.entry` in package.json, the operations in `spec/model.ts` and the
provision module, and CI refuses one that drifted. What is ticket0's own beside it is
`harness/entry-routes.ts` (the widget, the signup pages, mail in and out, the live feeds, invites)
and `src/door.ts` (its sign-in options); `docs/architecture/generated-entry.md` says what the
entry covers. There is no wrangler.jsonc; the CLI derives one.
`test/workerd/` runs that worker in workerd; everything else in `test/` drives the module
on the node host.

```sh
substrat push                       # bundles the worker, builds app/ + widget.js as assets
substrat promote ticket0 --channel prod --version <id>  # read the refused diff and its review token
substrat promote ticket0 --channel prod --version <id> --ack-permissions --ack-migrations --review <token>  # if refused
substrat hostnames bind ticket0 --surface app
```

`pnpm dev` runs the same entry, in workerd under `substrat serve`. What differs is around it:

| | `pnpm dev` | hosted |
|---|---|---|
| which desk | the one desk `substrat serve` provisioned, with no router in front | the hostname the router resolved — one desk per install |
| the login | `packages/dev-issuer` | whatever OIDC issuer the tenant bound (`substrat:auth`); the desk runs no credential store |
| settings and model credentials | none but the sign-in; provider credentials from `.data/serve/.dev.vars` | the dashboard's Env tab, and the platform's own |
| the platform's mail (invites, sign-up confirmations) | written to `.data/outbox` as `.eml` files | sent by the platform |

Everything else is the same code: the `/api` table comes from `spec/model.ts` through
`src/routes.ts`, and the public `/widget/*` surface is
`harness/widget-surface.ts`, mounted by `harness/entry-routes.ts` — its routes sit on
`vertical-host`'s `mountPublicSurface`, which owns the unauthenticated mount and the
CORS gate for every vertical that needs one (#936).

What a hosted desk does **not** get from a seed, and how it gets it instead:

- **Its service accounts.** `/internal/provision` mints the desk's `widget`,
  `assistant`, `assistant-autonomous`, `relay`, `signup` and `ingest` principals once and
  records them in the tenant's identity DO. It is the door's provision hook that does it,
  from `substrat.entry.services` and the provision module's `SERVICE_ROLES` (#3524). BOTH assistants exist from the start, each holding exactly
  its own keys, and the desk's `assistant_autonomous` setting decides which one the host
  answers as — Settings → Assistant, "Let it answer" / "Put it back under review". A new
  desk is supervised, and so is one that has never decided.

  A drafted turn stops being a draft when the reply that carries it goes out —
  `post-public-reply` takes an optional `turnId` and moves the row in the same
  transaction, whether the assistant sent it or a person did from the draft card.

  Two principals rather than one principal moved between roles: when this was designed
  `assignScopeRole` wrote a role tuple and the platform had nothing that took one back
  (#1161), so promoting the one account would have been a one-way door. The host has a
  `revokeScopeRole` now, but the provision hook re-grants every service role on each
  reconcile, so a role move would need that loop changed too. The setting picks who is asked; the kernel
  still decides what that account may do, so turning the flag on grants nothing by
  itself — `test/scenario.test.ts` pins exactly that.
- **Teammates and portal customers.** `POST /api/invites` — `desk-admin` / `agent` at
  scope level (a `become` link, minted under the assignment bound), or `customer` with a
  `contactId`: a binding invite (#1686) whose claim sets the contact's `principal` to the
  claimant and gives them the portal shape (`conversation:read-own` on that one contact),
  minted only by someone holding `contact:invite` there. A contact takes **one** portal
  customer now: a contact that already names someone, or that a customer from an earlier,
  hash-only invite holds, refuses a new invite (409) until it is unbound with
  `POST /api/bindings/contact/:id/unbind` — which releases every customer holding the portal
  there, the earlier ones included.
- **A knowledge base.** A worker has no boot and a dispatch user-worker has no cron, so
  the ingest is a button: `POST /api/kb/sources/:sourceId/refresh`, running as the
  caller and refused unless they hold `kb:refresh`. Settings → Knowledge base adds a
  source and reads it at once; a read that fails is recorded on the source
  (`ticket0/record-kb-ingest-failure`), so the row shows the reason rather than
  spinning at `ingesting`.
- **A refresh hook, so the button is not the only thing that can press it.** The same
  route takes an `x-kb-refresh-token` header, and then runs as the desk's `ingest`
  service instead of as a person:

  ```
  curl -X POST https://<desk>/api/kb/sources/<id>/refresh \
    -H 'x-kb-refresh-token: t0kb_…'
  ```

  Mint it in Settings → Knowledge base; it is shown once and stored as a hash, and the
  row afterwards carries only the last six characters and when it last fired. That
  last column is the point: a knowledge base goes stale when a hook quietly stops
  firing, and this puts that on the screen instead of in a wrong answer.

  **Two doors, and neither is a way around the other.** A request with a token is a
  hook and a request without one is a person; a bad token is refused (403) rather than
  falling back to asking for a login. The `ingest` principal holds `kb:refresh` alone —
  it can re-read a source and write what it found, and cannot add one, re-point one, or
  take a hook away, because a door reachable with one header must not be able to aim
  this desk's answers somewhere else. Which source a token opens is the token's business,
  checked in `ticket0/redeem-kb-refresh-token`, not the key's. Hooks are throttled to one
  read a minute (429 with `retryAfter`); the button is not, because a signed-in person
  can see what they are doing.

The model credential is the **platform's** (`CLOUDFLARE_AI_*`, `ANTHROPIC_API_KEY`, … as
deployment-wide bindings, #1054), and the desk's setting is only *which* model
(`TICKET0_MODEL` in the dashboard's Env tab). That inverts the earlier per-install token:
the platform pays the provider and meters each desk by the five attribution keys on every
line, so one serving script can run every desk without billing them to whoever set a
token last. A desk whose provider the platform holds nothing for still works: answers
become extractive quotes, labelled `offline/extractive`.

`substrat.outbound` declares the hosts this vertical may reach — the model providers,
`api.resend.com` (the email relay) and `substrat.net` (this desk's own documentation). A desk pointed at
somebody else's docs needs that host added to the declaration and a new version pushed;
the egress allowlist is a fact about the version, not about the install.
