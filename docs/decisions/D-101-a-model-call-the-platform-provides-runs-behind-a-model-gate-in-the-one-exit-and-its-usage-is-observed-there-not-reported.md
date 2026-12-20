---
id: D-101
date: 2026-12-12
layer: plan
title: "Embeddings the platform provides run behind a model gate in the one exit, which calls the provider for its caller, and their usage is observed there, not reported"
status: accepted
aliases: []
amends: ["D-59"]
tracking: ["#1073", "#2500"]
---

# D-101 — Embeddings the platform provides run behind a model gate in the one exit, which calls the provider for its caller, and their usage is observed there, not reported

> **Decided by the owner on 2026-12-12** for semantic search (K-57,
> #2500), whose first consumer is a store driver that needs embeddings. Embeddings are the first
> slice of what #1073 described; #1073 was closed as parked "until a real inference consumer", and
> this is that consumer. The owner settled its open questions the same day: how a call is priced
> when the provider reports no usage, and the daily budget with its temporary raise. Only that first
> slice is decided here. Moving chat to the gate, and what
> becomes of the `env.AI` binding and the usage apps report today, stay open and undated. The gate, its
> daily budget, its ledger line, the standing figure, a team's raise and the dashboard's model-budget
> card are on `main`, behind the exit's switch `MODEL_GATE`, which is off;
> what is built is in [target-architecture.md](../target-architecture.md) §8, and only there.
> [D-102](./D-102-an-embedding-answer-names-its-model-and-dimensions-and-a-replaced-model-is-accepted-until-a-dated-sunset.md)
> says what an embedding call answers, [D-99](./D-099-a-store-driver-may-be-handed-named-platform-capabilities-its-reviewed-registration-declares.md)
> how a store driver reaches the gate, and [K-84](./K-084-no-embedding-for-a-scope-in-eu-until-a-model-row-serves-it-and-never-a-shared-embedding-cache.md)
> what jurisdiction asks of it.

**An embedding the platform provides runs platform-side, behind a model gate in the platform's one exit
(D-91).** The gate is an entrypoint in the platform's exit worker, reached only through a binding an
upload sets, whose props name the caller. For each call it:

- **decides** whether the call may run: the caller is on record (the scope is the app's, in that
  tenant, read from the directory, never from the caller), the model is one the platform offers for
  embeddings (D-102), and the model's row serves the scope's jurisdiction (K-84);
- **checks the budget before the call**: a budget per `(tenant, app)` for the day, which the gate holds
  as the exit holds a public read's (D-86), and D-88's serving hold, applied as D-88 says it: a team the
  ceiling holds has its apps stop answering, and the gate makes no call for it either. The budget is
  counted in bytes, as set out below;
- **calls the provider**, and
- **meters the call**: it counts what it sent and what the provider reported, prices it from the rate
  card (as set out below when the provider reports no token count), and writes the `ModelUsageLine` to the ledger itself, one line per call as D-59 says.

**Because the gate calls the provider, the caller waits for the gate's answer.** A call through the gate
is a hop to the platform that returns the vectors, the shape the owner chose; it is not an intent the
caller raises and a result it consumes later.

**The usage is observed, not reported.** For a call through the gate the caller raises no
`model-usage` intent and cannot change what is recorded. The line names the five attribution keys
D-59 fixed, taken from what the gate verified. D-88's serving ceiling runs on the gate's write as on any
other usage write, and the call is priced at D-88's model-call percent like any other model call.

**A call is priced from the provider's token count when it reports one, and from bytes when it
does not.** `@cf/baai/bge-m3` declares no token count in its output. For such a model the gate counts the
UTF-8 bytes of the texts it sends, an exact count of its own request, and prices them at a
bytes-per-token basis that the rate card states beside the per-token rate. The price is an estimate, as
the speech-to-text price is (#3321). Each day the gate's totals are reconciled against the provider's own
usage statistics, and the basis is adjusted when they diverge. A line is charged in whole millionths of
a dollar, rounded down, and what is left under that is carried to the next line of the same
`(tenant, app)` and model, so the lines D-88's ceiling and the bill sum cost what their bytes cost
together, however short each text is.

**The daily budget per `(tenant, app)` for model calls through the gate is counted in UTF-8 bytes of
the texts sent.** It is the unit the call is priced in, and the form of D-86's public-read budget (bytes
per day per `(tenant, app)`).

- **The default is 4 GB, that is 4 000 000 000 bytes a day.** That re-embeds roughly two million chunks
  of 2 000 bytes in a day, about USD 12 at the provider's list price for the default model.
- **The control plane sets a standing figure per `(tenant, app)`, and only staff set it.** Staff use
  the same `PUT` as a raise (below) with `until: null`. A tenant credential that sends `until: null` is
  refused. Where no standing figure is set, the exit's default holds.
- **Past the budget, a call is refused with a 429 that says when the budget opens again.**
- **A team's owner or admin may raise an app's daily budget for a large re-indexing, for a limited
  time.** The raise carries an end date at most 7 days ahead and ends by itself at that date. It is set
  with `PUT /tenants/:t/apps/:app/model-budget` (`{ bytesPerDay, until }`) and read with `GET` on the
  same path, on the tenant credential's route list and absent from `BUILDER_ROUTES`, as D-100's routes
  are. The route names the app, not a scope, because the budget is held per `(tenant, app)`. It needs a
  new key, `dashboard:model-budget`, held by `owner` and `admin` as `dashboard:restore-app-data` is, and
  checked by a check-only dashboard operation before the plane is called. Every raise is one row on the
  admin log, under the name of the member who made it: the tenant, the app, the figure before and after,
  the end date, and the staff stamp when there is one. A figure is cleared on the same `PUT`: staff
  clear the standing figure with `{ bytesPerDay: null, until: null }`, and the default holds again, and
  a team's owner or admin ends a raise early with `{ bytesPerDay: null }`, each clear one admin row and
  a clear of what is not set none.
- **A raise cannot spend past what the team pays for.** D-88's ceiling and serving hold apply to a call
  under a raised budget as to any other, and the gate checks the hold before it checks the budget. So a
  raise has no cap of its own: a cap would stop exactly the large re-indexing a raise is for, and the
  ceiling already bounds the month. The exposure is what a raise can spend between two of the ceiling's
  checks.

**How the gate reaches a provider follows D-91.** The first slice reaches Workers AI through an `ai`
binding on the exit worker. A binding is not a credential, so nothing is injected and nothing can be
read. A provider reached with a credential, such as a later row hosted in the EU, is reached through the
fence (`apps/vertical-egress`'s outbound path), the only place a credential is injected. The gate never
holds a credential.

**Nothing else moves.** Chat stays where D-59 put it: the app's own worker runs `createModelHost` over
`env.AI` and reports its own lines, and `env.AI` stays on every app that declares `usesModels`.

**What this amends.** D-59 left the platform-side end state "designed, not built", in the connector's
shape: the app emits, the platform calls, an operation records the answer. For embeddings through the
gate it is replaced by this: a hop to the exit, metered where it runs. D-59's table of providers, its
rate card, its five attribution keys, its ledger with one line per call and its pricing stand, and its
self-reported path stands for calls an app makes through `env.AI`. D-91 is unchanged: the gate decides
and meters and never touches a credential, and the fence injects. D-86 is unchanged.

## Why

**#1073 named four holes, and the gate closes each for the calls it serves.** An app holding `env.AI`
can call any model on the platform's account, can leave out the gateway and its attribution, runs its
budget check inside its own code or not at all, and reports its own usage, so the ledger holds what the
app says it spent. In the exit, the call is made by platform code, the budget is checked where the
caller cannot skip it, and the line is written by the code that made the call.

**The first consumer has no other way to reach a model.** It is a store driver (K-57: an external
semantic index lives only in one), and a store driver has no network and no platform binding (D-70). It
cannot hold `env.AI`, and should not: a binding in a driver's env is a capability the driver could spend
for any tenant of its app.

**A hop that returns the vectors suits what an embedding is for.** A semantic read embeds its query
before it can rank anything, and an indexing pass embeds a page of text before it can store it. A round
through the drain would put a query behind a delivery. An embedding call is short, so waiting on it
costs a request no more than a store call does.

**In the exit, not in the control plane.** By the rule target §8 sets for connectors, the control plane
runs no provider code, and its process serves every tenant's administration. The exit already decides
and meters every call that leaves an app, and already holds a budget per `(tenant, app)` (D-86). A model
call is one more thing that leaves.

## Alternatives rejected

- **Give the store driver `env.AI`.** It is D-59's self-reported path, with the bypass #1073 names, and
  it breaks D-70's rule that a driver holds no platform binding.
- **Emit, and consume the answer later through the drain (#1073's shape).** A semantic read would wait
  for a drain round, and the caller would hold its own half-finished state across it.
- **Run the call in the control plane.** It puts provider code, and every tenant's inference, in the
  process that administers every tenant.
- **Run the gate in the app's own script.** D-91: the platform does not trust what a deployment holds.
- **An exact tokenizer in the gate, to count tokens.** It is heavy, and it changes with every model.
- **A flat price per call.** A short text would cost as much as a hundred long ones.

## What it leaves open

- **Chat, the `env.AI` binding and reported usage.** Whether and when chat moves to the gate, whether
  `env.AI` is withdrawn from apps, and whether reported usage ends, are not decided here and have no
  date. BYOK through the fence, which #1073 described, waits on the same.
- **A line per window.** If the ledger's volume during large re-embeddings proves a problem, one line
  per `(tenant, scope, model)` and window, carrying how many calls it stands for, is the option on hand.
  It is not part of this record.

## Consequences

- **The exit holds the `ai` binding and a budget per `(tenant, app)` for model calls**, in bytes, beside
  the one for public reads. The control plane holds the figure, a raise and its end date, and the exit
  reads them.
- **The rate card states a bytes-per-token basis** beside the per-token rate of a model that reports no
  token count, and a daily reconciliation compares the gate's totals with the provider's statistics.
- **The control plane gains the model-budget routes**, the key `dashboard:model-budget`, its check-only
  operation, a dashboard control, and an admin-log row for each raise.
- **The ledger's writes come from the exit**, through an entrypoint of the control plane's that records a
  line for a caller the exit names, as the relay and the credential resolver are reached today.
- **What a caller in an app's own script can claim** stays limited as D-86 and D-91 record: until no app
  code runs in a script's isolate (broker RFC §6.4), the tenant and scope such a caller names are a claim,
  checked against the directory. A store script runs no app code, which D-99 relies on.
