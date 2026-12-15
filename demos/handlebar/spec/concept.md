# Demo Vertical — "Handlebar" (v2 skin)

Status: draft v0.1 · Last updated: 2026-07-14

> The bike-shop skin of Callout, the first demo (a field-service vertical, since removed):
> the *same engines* as Callout (`engine-workorder`, `engine-invoicing`) with
> different vocabulary. Two verticals on shared engines is the thesis demonstrated,
> not claimed. The vertical owns vocabulary, extra fields, price list, roles and
> screens — **nothing** that belongs to an engine's state machine.

## 1. The firm

**Kedja & Kugghjul Cykelverkstad AB** — a one-workshop bike repair shop in Stockholm
(Söder). Customers don't own facilities; they **bring bikes**. A repair (reparation)
*is* a work order; a mechanic (mekaniker) *is* a technician. The rival shop
**Trampolin Cykel AB** exists only to give the cross-tenant attack a perpetrator.

## 2. The cast

| Who | Role | Must be able to | Must be denied |
|---|---|---|---|
| **Greta** | verkstadschef (workshop-admin, tenant-level) | everything: customers, bikes, prices, full repair lifecycle, invoicing | — |
| **Måns** | mekaniker @ Söder | start repairs, report time & parts | assign, complete, invoicing |
| **Lisbeth** | portal customer (Crescent owner) | see exactly her own repairs + timeline | Otto's repairs, invoicing, any write |
| **Otto** | portal customer (Bianchi owner) | see exactly his own repairs | Lisbeth's repairs |
| **Rutger** | workshop-admin of *Trampolin Cykel* (tenant B) | everything in his own tenant | anything in tenant A: `unknown scope` on a forged pair, `permission denied` on every operation |

## 3. Vocabulary mapping onto the engines

| Handlebar says | Engine entity | Notes |
|---|---|---|
| Reparation | `workorder` | full state machine `planned → in_progress → completed → closed` |
| Mekaniker | technician (`assigned_to`) | |
| Cykel | the order's `facility` ref (`entityType: 'bike'`) | permission walk: `workorder → bike → customer` |
| Kund | `customer` ref | portal grants are entity-narrowed to the customer |
| Invoice basis | `invoicing` underlag | built by the invoicing engine from `workorder.completed`, snapshot not join |

Entity relations declared by this vertical: `bike → customer` **and**
`workorder → bike` (the engine links `workorder → <facility ref>`; this vertical's
facility-shaped entity is a bike, so the vertical declares that edge).

## 4. The vertical's own tables

- `bike_shop_customers` — id, number (unique), name, phone, created_at.
- `bike_shop_bikes` — id, customer_id → customers, label ("Crescent Elina 3-vxl"),
  frame_no, created_at.
- `bike_shop_price_list` — article, description, unit, price_amount (TEXT decimal),
  currency (SEK), min_qty, internal flag.

## 5. Pricing (the vertical-owned moment)

At completion the vertical reads the engine's reported lines, prices them, and calls
the engine's `completeWorkOrder` — one transaction:

- **Mekanikertid** (`labor`): 495 SEK/tim, minimum billable **0.5 tim** — a quick
  puncture fix still bills the half-hour minimum.
- **Parts** (`sb:*` articles): per price list, e.g. innerslang 28" 89 SEK,
  kedja 9-växlad 249 SEK.
- **Internal articles** (`verkstadsmtrl`) are dropped from the invoice.

## 6. Permissions & roles (vertical-defined, per tenant)

- New keys: `customer:manage` (customers + price list), `bike:manage` (register bikes).
- `workshop-admin`: both new keys + all `workorder:*` + `invoicing:read|export`.
- `mechanic`: `workorder:read`, `workorder:report`.
- Portal customers hold **no role** — one entity-narrowed grant each:
  `workorder:read` on `customer:<their id>`.

## 7. The scenario the test replays

1. Migrations journaled for all three modules in the scope's SQLite file.
2. Greta registers a repair for Lisbeth's Crescent ("Punktering bakhjul, växlar hoppar").
3. Assign Måns → start → report **0.25 tim** + 1 innerslang + 1 verkstadsmtrl.
4. Denials hold: Måns can't assign; Rutger gets `unknown scope` on the forged pair
   and `permission denied` with the correct one; Lisbeth can't report time.
5. Priced completion: 0.25 < 0.5 min → labor **0.5 × 495 = 247.5**; innerslang
   **89**; verkstadsmtrl dropped. Total **336.5** — exact to the öre.
   Reporting time after completion fails (`invalid transition`).
6. The invoicing engine consumed `workorder.completed`: one open underlag, total
   336.5, both lines with provenance back to the repair.
7. Portal isolation: Lisbeth sees exactly her repair (proof walk), Otto sees
   nothing, Lisbeth's `invoicing/list` is denied.
8. Export makes the underlag immutable; the next completed repair opens a new one.
9. Close ends the state machine; `planned → closed` skip is impossible.

## 8. Screens (copy-and-own from Callout's app)

Same shell, bike vocabulary: **Reparationer** list (bike column instead of
facility), repair detail with mechanic actions + priced completion sheet,
**Invoice basis** review, portal **"Mina reparationer"**. Dev API on :8872,
web on :5272 — runs side by side with Callout.


## Roles and permissions (generated)

<!-- substrat:roles -->

| Role | What they can do |
| --- | --- |
| `mechanic` | `notifications:self` — Set where your own notifications go and which topics reach you, and read what became of them<br>`protocol:fill` — Record responses on an open checklist protocol (append-only)<br>`protocol:read` — Read protocol templates, instances, responses, signature requests and signatures<br>`workorder:read` — Read work orders, time and material<br>`workorder:report` — Start work, report time and material |
| `workshop-admin` | `bike:manage` — Register and manage customers' bikes<br>`customer:manage` — Manage customers and the workshop price list<br>`invoicing:export` — Export an invoice basis (makes it immutable)<br>`invoicing:read` — Read invoice bases<br>`notifications:read` — Read what became of every notification in the scope<br>`notifications:self` — Set where your own notifications go and which topics reach you, and read what became of them<br>`protocol:create` — Define protocol templates and start protocol instances on entities<br>`protocol:fill` — Record responses on an open checklist protocol (append-only)<br>`protocol:read` — Read protocol templates, instances, responses, signature requests and signatures<br>`protocol:sign` — Sign a protocol in-app — freezes it forever (separate from fill: the technician fills, the arbetsledare signs)<br>`protocol:void` — Void (supersede) a protocol — never deletes<br>`workorder:assign` — Assign a technician<br>`workorder:close` — Close a completed work order<br>`workorder:complete` — Complete a work order (with billable lines)<br>`workorder:create` — Create work orders<br>`workorder:read` — Read work orders, time and material<br>`workorder:report` — Start work, report time and material |

Shared one record at a time, without a role:

| Record | What the person it is shared with can do |
| --- | --- |
| `customer` | `protocol:countersign` — Counter-sign an already-signed protocol — a second signature on the same frozen content (customer at pickup)<br>`protocol:read` — Read protocol templates, instances, responses, signature requests and signatures<br>`workorder:read` — Read work orders, time and material |

<!-- /substrat:roles -->

## Entity model (generated)

<!-- substrat:entities -->

```mermaid
erDiagram
    e2 ||--o{ e1 : has
    e1["bike"] {
        string created_at
        string customer_id
        string frame_no
        string id PK
        string label
    }
    e2["customer"] {
        string created_at
        string id PK
        string name
        string number
        string phone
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
- 2026-10-19: engine-notifications gained daily digests (#118). Its manifest adds the key
  `notifications:send-digests` and a schedule, `notifications/send-digests`, every 15 minutes.
  The engine's system principal holds that key, and no person may: the engine declares it
  `holder: 'system'`, `PERMISSIONS.md` marks it reserved, no Handlebar role holds it, and the
  operation has no URL here. A mechanic can now take `repair-assigned` as a daily
  digest from their own preferences. The dev server now starts a schedule sweeper
  (`src/server.ts`, `SWEEP_MS`), because nothing else would run the digest. It drains no
  platform intents, so a digest is written as a pending send, like every notification here.
  Once 24 are pending, every pass defers everyone. No Handlebar role, table or operation of its
  own changed.
- 2026-10-20: engine-notifications gained `notifications/my-deliveries` (part of #118): a person pages
  what became of the notifications sent to them, newest first, under the key `notifications:self`
  they already hold, at `GET /me/notifications/deliveries`. No key and no role changed. The
  description of `notifications:self` now includes reading your own history, so `mechanic` and
  `workshop-admin` gain that one read of their own rows; it takes no principal, and its row leaves
  out the idempotency key, the send-intent id and the platform's outcome code.
- 2026-11-30: PERMISSIONS.md re-emitted because `engine-notifications` declares its
  `notifications/send-digests` schedule due by an event (#3540): holding a message for a digest
  makes the schedule due when that message is a day old, rather than the schedule looking every 15
  minutes. Its cadence column now reads "when its work is due, else every 15 min". The system
  principal, its key (`notifications:send-digests`) and every role are unchanged.
- 2026-12-01: Handlebar runs on a generated worker entry (#3378). `substrat serve` runs it locally
  in workerd, with the workshop seated from `src/world.ts`, in place of the node dev server; the
  digest schedule runs from the entry's own sweeper rather than one the dev server started. The
  modules, roles and portal shape moved from `src/seed.ts` to `src/provision.ts`, which the entry
  imports, so `PERMISSIONS.md` names a new source; no key, role or shape changed. The repair
  timeline and protocol list routes are declared beside the entry (`src/entry-routes.ts`).
- 2026-12-07: PERMISSIONS.md re-emitted in D-75's words (app, published module): headings and
  prose only. No operation, key or role changed.
- 2026-12-07: Two descriptions of composed published modules' keys say app and module (D-75):
  `protocol:bind` ("Bind app-owned document content") and, where composed,
  `notifications:send-digests` ("held by the module's system principal"). Wording only; no key or
  role changed.
