# Handlebar (bike workshop)

`demos/handlebar` — a one-workshop bike-repair shop (Kedja & Kugghjul Cykelverkstad AB,
Stockholm): customers bring bikes in, mechanics repair them, the shop prices and invoices the job.

## Overview

Handlebar is the **module-reuse proof**. It began as the *v2 skin* — the **same published modules as the
first field-service demo (Callout, since removed), under different vocabulary** — so "two apps
on shared published modules" was demonstrated rather than claimed. The app owns only vocabulary, extra fields, its price
list, roles, and screens; nothing in any published module's state machine is touched.

A repair *is* a [work order](/engines/workorder/): `reparation`, on a `cykel`
(`facility`), worked by a `mekaniker` (`assigned_to`), priced and invoiced through the same
[invoicing](/engines/invoicing/) path the field-service demo used. The interesting part is the third published module.

### It forced the protocol module out

Handlebar is the app that made [`protocol`](/engines/protocol/) a published module. Its
`tillståndsrapport` — a per-bike condition report — needed the same **sign → immutable** invariant
the field-service demo's checklists had, but in a *different shape*:

- the **workshop signs** it (freezing the content forever), and the **customer counter-signs the
  same frozen content at pickup** — a second signature on already-frozen content;
- fills are **append-only**;
- filling and signing are **different roles** (the mechanic fills; the workshop lead signs).

A second shape of the same invariant is exactly what proves an invariant belongs in a published module and
not in one app's code. So it was extracted — and Handlebar keeps only the template's
vocabulary; every invariant (sign-freeze, counter-sign on frozen content, append-only responses,
verifiable hash) lives in `@substrat-run/engine-protocol`.

That extraction also lets Handlebar lean on **manifest-declared** mechanisms where the
field-service demo used code: a declared guard `protocol/all-signed` (`countersigned: true`) sits `before`
`bike-shop/close-repair`, and the app `withdraws` the published module's own `workorder/close` so the
*only* door to `closed` is the guarded operation. The field-service demo composed the equivalent
guard as conditional app glue; Handlebar declares it. Two poles of the same seam.

## At a glance

| | |
|---|---|
| **Package** | `@substrat-run/demo-handlebar` |
| **Published modules composed** | [`workorder`](/engines/workorder/) · [`invoicing`](/engines/invoicing/) · [`protocol`](/engines/protocol/) |
| **Own tables** | `bike_shop_customers` · `bike_shop_bikes` · `bike_shop_price_list` |
| **Roles** | `workshop-admin` (15 keys) · `mechanic` (4: `protocol:fill`/`read`, `workorder:read`/`report`) — portal customers hold no role, only entity-narrowed `protocol:countersign`/`read` + `workorder:read` per customer |
| **Permission surface** | [`PERMISSIONS.md`](https://github.com/substrat-run/substrat/blob/main/demos/handlebar/PERMISSIONS.md) — 19 keys, 4 modules, 2 roles |
| **Apps** | node API (`:8872`) + React SPA (`:5272`) |
| **Status** | Working — demo seed |

## The cast & what's denied

| Who | Holds | Cannot |
|---|---|---|
| **Greta** — verkstadschef | `workshop-admin`, tenant level | — (the whole lifecycle: customers, bikes, prices, repairs, invoicing) |
| **Måns** — mekaniker | `mechanic` at the work scope | **assign**, complete, or invoice — only start repairs and report time & parts |
| **Lisbeth** — portal customer (Crescent owner) | no role; entity-narrowed grants on her own customer | see Otto's repairs, write anything, or invoice — she sees her own repairs + timeline and **counter-signs** her report |
| **Otto** — portal customer (Bianchi owner) | the same, for his customer | see Lisbeth's repairs |
| **Rutger** — admin of rival tenant *Trampolin Cykel AB* | `workshop-admin` in his own tenant | anything here — `unknown scope` on a forged pair, `permission denied` on every operation |

Provisioning yields **only** what a customer gets — one tenant, one scope, roles, and an owner with
`workshop-admin`. The named cast and the rival tenant are demo fixtures, structurally unreachable
from provisioning (`provisionHandlebar` returns a shape with no room for a cast).

## Run it

```bash
pnpm --filter @substrat-run/demo-handlebar dev
# issuer  http://localhost:8879
# API     http://localhost:8872
# web     http://localhost:5272
```

The API is Handlebar's generated worker entry, run in workerd by
[`substrat serve`](/reference/cli#serve): the entry a hosted install runs, with Kedja &
Kugghjul's workshop seated in it (Greta workshop-admin, Måns mechanic, Lisbeth and Otto in the
portal on their own customer records) and its customers, bikes, price list and condition-report
template. The notification digest runs from the entry's own sweeper, as hosted.

A local run is one scope, so Rutger's rival workshop, which the cross-tenant beat turns away, is
the scenario test's. Signing in, he is a stranger to this scope, and the scope's owner seat is
open until somebody claims it, as on a new install: the first stranger to sign in takes it.

Two suites: `test/provision.test.ts` (one tenant/one scope, only the owner gets a role, idempotent)
and `test/scenario.test.ts` — the 13-step scenario covering the priced completion, the
star-topology invoicing event, portal isolation, immutable export, the withdrawn
`workorder/close`, append-only fill with the fill/sign split, sign-freeze + customer counter-sign on
the same content, and the manifest guard gating pickup.
