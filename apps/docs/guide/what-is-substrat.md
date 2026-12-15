# What is Substrat?

Substrat is a substrate for building **vertical B2B SaaS** — the software a property
manager, an installation firm, or a point-of-sale chain actually runs their business on.

AI has made building that kind of software fast and cheap — except for the parts that
were never about writing code: multi-tenancy, identity, permissions, integrations, data
integrity, audit, and GDPR. Those are exactly the parts that are catastrophic when wrong,
and the parts LLM-generated code gets wrong most often.

Substrat owns those hard parts and enforces them **at runtime**, so small teams — including
non-engineers wielding AI tools — can build production-grade products on top, at AI speed,
without the speed being fatal.

> We build the substrate. You build the apps.

## The three layers

Everything in Substrat hangs off one decomposition:

### 1. Kernel

Everything that is true of *every* B2B SaaS, and nothing that is true of any particular
one: identity, nested tenancy, permissions, events/audit, the module system, GDPR
machinery.

The kernel owns **no domain entities** — there is no customer table and no work-order
table in the kernel. Instead it offers *attachment contracts* (events, permissions,
documents, relations) that bind to opaque `(entityType, entityId)` references your code
defines. Your domain stays yours; the guarantees stay the kernel's.

### 2. Published modules

Domain machinery shared across apps but too domain-shaped for the kernel: work
orders, invoicing, scheduling, ticketing. Published modules are headless, versioned npm packages
that register into the kernel like any other module.

Published modules own **invariants**: state machines can't skip states, time entries are
append-only, exported invoices are immutable, every mutation emits an event, every access
passes the permission check. Apps own everything with a user's fingerprints on it:
vocabulary, extra fields, triggers, pricing logic, UI.

The design test for the boundary: *if an app ever needs to fork a published module, the published module
drew its line wrong.*

See [What is a published module?](/engines/) for the composition rules and the published modules that exist
today.

### 3. Apps

The actual products — your code. An app composes the kernel and one or more published modules,
adds its own module (schema, operations, screens), and ships. Apps are where AI
tools do their best work, because the layer where LLMs are strongest (screens, forms,
workflows, reports) is the layer where mistakes are cosmetic — the catastrophic layer
sits below the API surface, enforced by the kernel.

## What "enforced at runtime" means concretely

Code built on Substrat **cannot**:

- **reach another tenant's data** — data access only exists as capability-scoped
  operations invoked through a stub minted for one `(tenant, scope)` pair; a mismatched
  pair fails closed rather than resolving to someone else's data;
- **skip the audit log** — events are stamped with tenant, scope, actor, and timestamp
  *below* the API surface; calling code cannot forge, suppress, or mislabel them;
- **emit unclassified PII** — every event carries a mandatory `piiClass`, and a
  PII-classed event without a data-subject key fails validation, so GDPR erasure is
  always possible;
- **bypass the permission model** — operations run inside the scope's execution domain
  and check permissions there, and every allow carries the proof path that granted it.

None of this depends on the discipline of the code above it — which is the point, because
increasingly that code is written by an agent.

## Current status

Substrat is pre-release (0.x). What exists today:

| Piece | Package | Status |
|---|---|---|
| Contract schemas (Zod, source of truth) | [`@substrat-run/contracts`](/reference/contracts) | Working |
| Kernel interfaces (scope host, permission checker) | [`@substrat-run/kernel`](/reference/kernel) | Working |
| Pure-SQLite scope host (local dev, CI, self-host) | [`@substrat-run/adapter-sqlite`](/reference/adapter-sqlite) | Working |
| Adapter conformance suite | [`@substrat-run/contract-tests`](/reference/contract-tests) | Working |
| Cloudflare scope host (Durable Objects, production) | [`@substrat-run/adapter-cloudflare`](/reference/adapter-cloudflare) | Working — same suite, real workerd; scope-local permissions + the router landed |
| Work-order module | [`@substrat-run/engine-workorder`](/engines/workorder/) | Seed |
| Booking module | [`@substrat-run/engine-booking`](/engines/booking/) | Seed |
| Invoicing module | [`@substrat-run/engine-invoicing`](/engines/invoicing/) | Seed |
| Protocol / checklist published module | [`@substrat-run/engine-protocol`](/engines/protocol/) | Seed |
| Invites module | [`@substrat-run/engine-invites`](/engines/invites/) | Seed |
| Absence module | [`@substrat-run/engine-absence`](/engines/absence/) | Seed |
| Metering module | [`@substrat-run/engine-metering`](/engines/metering/) | Seed |
| Notifications module | [`@substrat-run/engine-notifications`](/engines/notifications/) | Seed |
| Assistant module | [`@substrat-run/engine-assistant`](/engines/assistant/) | Seed; published on npm |
| Scrive connector (e-signing, BankID) | [`@substrat-run/connector-scrive`](/connectors/scrive) | Published |
| Fortnox connector (accounting, SIE4 on a poll) | [`@substrat-run/connector-fortnox`](/connectors/fortnox) | Published |
| Planima connector (planned facility maintenance, read-only) | [`@substrat-run/connector-planima`](/connectors/planima) | Published |
| The `substrat` CLI — authenticated deploy (`login`, `push`) | [`@substrat-run/cli`](/guide/deploying) | Working |
| Platform surfaces — [control plane](/platform/control-plane), [console](/platform/console), [router](/platform/router), [dashboard](/platform/dashboard) | private deployments | Working (self-serve deploy foundation) |
| Handlebar (bike workshop) — the canonical composition; published module reuse under new vocabulary | [`demos/handlebar`](/verticals/handlebar) | Working |
| Kallkälla (coffee shop) — two audiences, one API; commerce | [`demos/shop`](/verticals/shop) | Working |
| Meridian (HR) — leave/absence, time, expenses, onboarding; one role-adaptive app | [`demos/meridian`](/verticals/meridian) | Working |
| Manyfold (headless CMS) — multi-scope, *site = scope*; the editorial lifecycle as the invariant | [`demos/manyfold`](/verticals/manyfold) | Working |
| Todo (shared lists) — user-initiated sharing on a record app; no published module, by design | [`demos/todo`](/verticals/todo) | Working |
| ticket0 (support desk) — a public, unauthenticated surface; the assistant as a member of staff | [`demos/ticket0`](/verticals/ticket0) | Working |
| Tock (measured file loads) — a runtime schema the data may disagree with; corrections that supersede without destroying | [`demos/tock`](/verticals/tock) | Runs locally — not deployed |
| Notes (a plugin of Todo) — an app that takes its people from another app of the tenant | [`demos/notes`](/verticals/notes) | Runs locally — not deployed |
| Start (the homepage dialog) — an app most of whose users never sign in; a visitor leaves with a draft before signing in | [`demos/start`](/verticals/start) | Runs locally — not deployed |

Interfaces change without notice until the first app ships.

**Meridian** is the deliberate shape-breaker: a domain with *no ready-made published module*, so
leave/absence, time reporting, and expenses are all app code — proof the kernel's
guarantees (nested tenancy, permissions, audit, GDPR) hold with zero published module support, and
that its value isn't borrowed from the work-order state machine. It reuses only the
protocol module (onboarding) and is the app that surfaces the
[absence / entry-ledger published module](/engines/#engines-today) candidate. It also exercises what
Handlebar doesn't: two country scopes (Sweden 25 days + saved days, Spain 22 + *registro de
jornada*) diverging from one codebase, and a single app that adapts to the person — an
employee sees only their own record; a team lead who is *also* an employee gets a **Manage**
section beside their own **My work**, all behind the same permission checks.
