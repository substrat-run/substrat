---
id: D-102
date: 2026-12-12
layer: plan
title: "An embedding answer names its model and dimensions; the platform picks the default, an install may pick another from the catalog, a replaced model is accepted until a dated sunset, and re-embedding is paid as embedding"
status: accepted
aliases: []
amends: []
tracking: ["#2500"]
---

# D-102 — An embedding answer names its model and dimensions; the platform picks the default, an install may pick another from the catalog, a replaced model is accepted until a dated sunset, and re-embedding is paid as embedding

> **Decided by the owner on 2026-12-12.** The calls run behind the model
> gate of [D-101](./D-101-a-model-call-the-platform-provides-runs-behind-a-model-gate-in-the-one-exit-and-its-usage-is-observed-there-not-reported.md).
> The owner settled its open questions the same day: the sunset length, and that an app may name its
> own default embedding model. The paragraphs marked as this record's own rules are technical defaults
> proposed with this record and ratified with it. The catalog's embedding models, the platform's
> default and the answer are on `main`, behind the model gate's switch, which is off. So are a model
> setting's `purpose`, the dashboard's purpose-aware picker, and the declared-default check at push,
> at registration and at admit, which is how an app's own default and a choice per install are declared and kept
> to the catalog. A store driver gets the model in its app's call: the app names the model in the
> input of the store operations that embed, and the platform adds nothing to the store path for
> this. Not built: an app that declares an embedding setting and names its resolved model in its
> calls, since no app declares one. What is built is in
> [target-architecture.md](../target-architecture.md) §8, and only there.

**Embeddings run on Workers AI.** The platform hosts no model of its own.

**The platform chooses a default embedding model: `@cf/baai/bge-m3`, 1024 dimensions.** An app may
name its own default embedding model from the catalog, and a team may choose another embedding model
from the catalog for each install of an app, as it chooses a chat model today. The install's choice
wins over the app's default, which wins over the platform's. The catalog lists each embedding model with
what it is for, its dimensions, its status and, once it is replaced, its sunset date.

**An app names its default where it declares its other settings.** An app's reviewed release declares
its environment settings (`envVarSpec` in the manifest), and the chat model is one of them, a model setting
whose value must be a model the catalog lists. An embedding model is chosen the same
way: a model setting that names the catalog's purpose, `embeddings`, so the picker lists
embedding models only and a chat setting still lists chat models only. The setting's declared `default`
is the app's default, and the value a team stores for an install is the install's choice. Both must be
embedding models the catalog lists. **A declared default is checked when the control plane records a
pushed version, when it registers an app with its settings, and again when a version is admitted.**
Only listed apps pass admission, so the push is where every app is reached; the registration is
checked too, because its settings are what an install form and an app's environment offer a team.
The check holds a chat setting to the catalog's chat models and an embedding setting to its embedding
models, both from the start: a push or a registration whose default the catalog does not list for the
setting's purpose is refused. A version already recorded is never judged again. The
CLI cannot run the check (it may not depend on the catalog's licence), so the control plane is the
only place it runs.

**A model is named by its catalog id.** The default is `cloudflare:@cf/baai/bge-m3`: the provider's
name, a colon, and the provider's own model id, as every catalog id is. A request names a model by that
id, and an answer names the model that ran by that id, so the string a caller reads back is the string
it names to keep using the model.

**A call names what it embeds, and the app names the model** (this record's own rule). A request carries
`texts` and, optionally, `model`. With no `model`, the platform's default answers. The app learns its
effective choice by reading its own setting, which the platform resolves as it resolves any
environment setting: the install's stored value, else the setting's declared default, else none. The
app names that model on every call, and names none when the setting resolves to none, so the platform's
default answers and the answer says which model it was. The gate reads no install setting and knows
nothing of an app's default. A caller re-embedding can therefore name either the old model or the new
one.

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

**The sunset is at least 90 days after the day the model is replaced.** The date is written in the
catalog on that day and is never shortened. Where the provider itself withdraws a model earlier, the
provider's date governs, and the platform tells the affected teams as early as it can.

**Three levels, and only the last one has a sunset.**

- A team that chooses another model for an install needs no sunset. The old model stays in the catalog,
  and the install keeps answering with whichever the team chose.
- An app that names another default changes what new installs and installs with no choice of their own
  get. It replaces nothing for anyone, so it needs no sunset either.
- The sunset matters only when the platform replaces or withdraws a model for everyone. Even then an
  index does not switch at the sunset. It switches to the new model when its re-embedded index is
  complete, and the sunset is the outer bound by which that must have happened.

**The customer pays for re-embedding after a model change, as ordinary embedding.** A re-embedding is
priced, shown, and counted like any other embedding call: against the gate's budget per `(tenant, app)`
(D-101) and against the team's allowance and ceiling (D-88). Nothing is zero-rated.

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

**A choice per install, as for chat, and a default per app.** A team that needs another language profile
or another price picks it the way it already picks a chat model, from the same reviewed catalog. An app
whose texts suit a model, such as one written in a language the platform's default serves less well,
names that model as its default once, instead of every install choosing it. Naming the model in the
request needs no new read path between the gate and the install's settings.

## Alternatives rejected

- **One model for good.** A better model would never reach anyone, and a model the provider retires
  would take every index with it.
- **The dimensions as the signal of a change.** Two models with 1024 dimensions are indistinguishable by
  it.
- **Re-embed every index for the customer when the default changes.** The platform would run work for
  every tenant on its own schedule (K-69) and pay for it.
- **The gate reads the install's setting.** It would need a read from the exit into the app's settings
  on every call, and a caller re-embedding could not name the model it is moving away from.
- **The platform resolves the order for the app.** The gate would then know an app's default and an
  install's choice, which is the read this record keeps out of it.

## Consequences

- **The catalog grows a purpose, dimensions and a sunset**, and the rate card prices embedding models.
- **A model setting names a purpose.** `envVarSpec`'s model setting gains the catalog purpose it
  lists, `chat` where none is named, so a settings form and the dashboard's check offer and accept
  embedding models for an embedding setting only.
- **The answer's shape is a contract** the gate and every consumer share (D-101).
- **A consumer stores vectors per model**, and must handle an answer naming a model its index was not
  built with.
