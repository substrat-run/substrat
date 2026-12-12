---
id: D-98
date: 2026-12-12
layer: plan
title: "An embedding answer names its model and dimensions; the platform picks the default, an install may pick another from the catalog, a replaced model is accepted until a dated sunset, and re-embedding is paid as embedding"
status: proposed
aliases: []
amends: []
tracking: ["#2500"]
---

# D-98 — An embedding answer names its model and dimensions; the platform picks the default, an install may pick another from the catalog, a replaced model is accepted until a dated sunset, and re-embedding is paid as embedding

> **Proposed 2026-12-12**, recording the owner's decisions of that day. The calls run behind the model
> gate of [D-97](./D-097-a-model-call-the-platform-provides-runs-behind-a-model-gate-in-the-one-exit-and-its-usage-is-observed-there-not-reported.md).
> The paragraphs marked as this record's own rules are technical defaults proposed with it, not the
> owner's words. Nothing of it is built.

**Embeddings run on Workers AI.** The platform hosts no model of its own.

**The platform chooses a default embedding model: `@cf/baai/bge-m3`, 1024 dimensions.** A team may
choose another embedding model from the catalog for each install of an app, as it chooses a chat model
today. The catalog lists each embedding model with what it is for, its dimensions, its status and, once
it is replaced, its sunset date.

**A model is named by its catalog id.** The default is `cloudflare:@cf/baai/bge-m3`: the provider's
name, a colon, and the provider's own model id, as every catalog id is. A request names a model by that
id, and an answer names the model that ran by that id, so the string a caller reads back is the string
it names to keep using the model.

**A call names what it embeds, and the app names the model** (this record's own rule). A request carries
`texts` and, optionally, `model`. With no `model`, the platform's default answers. The app reads its
install's choice and names it on every call; the gate reads no install setting. A caller re-embedding
can therefore name either the old model or the new one.

**At most 100 texts a call, each non-empty and at most 32 KiB** (this record's own rule), counted in
UTF-8 bytes. A call outside those limits is refused, never truncated: a truncated text embeds as
something it does not say.

**Every answer names `model` and `dimensions`.** It carries the vectors, one per text in the order
asked, and the call's usage. Two models' vectors cannot be compared, and two models may share a
dimension, so the model named in the answer is the only signal a caller has that its index and its
query no longer agree.

**A replaced model stays accepted until a dated sunset.** When the platform replaces a model, the old
one is marked replaced with a sunset date, and a call that names it is answered by it until that date.
A caller that sees a new model in an answer re-embeds its index with the new model, and meanwhile keeps
querying the old index by naming the old model. After the sunset, a call naming it is refused, and the
refusal names the model that replaced it.

**The customer pays for re-embedding after a model change, as ordinary embedding.** A re-embedding is
priced, shown, and counted like any other embedding call: against the gate's budget per `(tenant, app)`
(D-97) and against the team's allowance and ceiling (D-88). Nothing is zero-rated.

## Why

**Naming the model in every answer is what lets a caller keep its index true without asking.** A
platform that changed its default silently would hand back vectors from another space, of the same
length, and every similarity read would rank by noise without an error. A caller that compares the
model in each answer with the model its index was built with sees the change on the first call after
it.

**A sunset gives the caller time to move without going dark.** Re-embedding an index takes as long as
the index is large. With the old model still answering, a caller re-embeds in the background and
switches when it is done, instead of serving no semantic read in between.

**One price for one call.** The ledger does not tell a re-embedding from any other embedding call, and
D-88 has one price list. A zero-rated re-embedding would need the platform to know why a call was made,
and would leave a cost the platform cannot bound with every model it replaces. A model change comes
with a sunset, so the customer chooses when to pay for it.

**A choice per install, as for chat.** A team that needs another language profile or another price
picks it the way it already picks a chat model, from the same reviewed catalog. Naming it in the request
needs no new read path between the gate and the install's settings.

## Alternatives rejected

- **One model for good.** A better model would never reach anyone, and a model the provider retires
  would take every index with it.
- **The dimensions as the signal of a change.** Two models with 1024 dimensions are indistinguishable by
  it.
- **Re-embed every index for the customer when the default changes.** The platform would run work for
  every tenant on its own schedule (K-69) and pay for it.
- **The gate reads the install's setting.** It would need a read from the exit into the app's settings
  on every call, and a caller re-embedding could not name the model it is moving away from.

## Consequences

- **The catalog grows a purpose, dimensions and a sunset**, and the rate card prices embedding models.
- **The answer's shape is a contract** the gate and every consumer share (D-97).
- **A consumer stores vectors per model**, and must handle an answer naming a model its index was not
  built with.

## Questions for the owner

| | Question | Recommendation |
|---|---|---|
| Q1 | How long between replacing a model and its sunset? | At least 90 days, written in the catalog on the day the model is replaced, and never shortened |
