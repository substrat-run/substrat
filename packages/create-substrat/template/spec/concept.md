Status: draft v0.1 · Last updated: <date> · For review before any code

# <The name of the thing you are building>

This is the readable description of the app, for the people who own it. Three sections are
written by `substrat concept sync` from the code (entity model and processes from `model.json`;
roles from a `PERMISSIONS.md` beside it, when there is one) and the rest by hand. Do not edit
between the `substrat:` markers: the next sync overwrites it, and `substrat concept sync --check`
exits 1 while one is stale.

## 1. Purpose and users

_Authored. Who this is for, what it does, in their words._

## 2. Roles and permissions

<!-- substrat:roles -->

| Role | What they can do |
| --- | --- |
| `mechanic` | `workorder:read` — Read work orders, time and material<br>`workorder:report` — Start work, report time and material |
| `workshop-admin` | `bike:manage` — Register and manage customers' bikes<br>`customer:manage` — Manage customers and the workshop price list<br>`invoicing:export` — Export an invoice basis (makes it immutable)<br>`invoicing:read` — Read invoice bases<br>`workorder:assign` — Assign a technician<br>`workorder:close` — Close a completed work order<br>`workorder:complete` — Complete a work order (with billable lines)<br>`workorder:create` — Create work orders<br>`workorder:read` — Read work orders, time and material<br>`workorder:report` — Start work, report time and material |

Shared one record at a time, without a role:

| Record | What the person it is shared with can do |
| --- | --- |
| `customer` | `workorder:read` — Read work orders, time and material |

<!-- /substrat:roles -->

## 3. Entity model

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

## 4. Processes

<!-- substrat:processes -->

_No lifecycle is declared: nothing here moves through stages._

<!-- /substrat:processes -->

## 5. Screens and dashboard

_Authored. What each person sees first, and what the dashboard answers._

## 6. Decisions log

_Authored, appended on every change to the model or to a permission: the date, what changed, and why._

- **The starting point.** The project starts from the bike-workshop example: its entities and roles
  are the ones above, and `model.json` and `PERMISSIONS.md` are emitted from `src/model.ts` and
  `src/provision.ts` so the first push carries the reviewed surface the platform re-emits and
  compares. Replace this entry with your own once the design above is yours.

## 7. Open questions

_Authored. What is not decided yet, and who decides it._
