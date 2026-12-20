---
id: K-84
date: 2026-12-12
layer: kernel
title: "A scope in eu gets no embedding until a model row serves the EU, and no embedding is ever cached across tenants"
status: accepted
aliases: []
amends: ["K-57"]
tracking: ["#2500"]
---

# K-84 — A scope in eu gets no embedding until a model row serves the EU, and no embedding is ever cached across tenants

> **Decided by the owner on 2026-12-12.** It says what
> [K-57](./K-057-a-semantic-index-is-scope-local-a-semantic-read-is-declared-eventual-an-external-index-only-as-a-store-driver.md)
> asks of the model gate of [D-101](./D-101-a-model-call-the-platform-provides-runs-behind-a-model-gate-in-the-one-exit-and-its-usage-is-observed-there-not-reported.md):
> K-57 has model calls stay within the scope's jurisdiction, and says the index is never a shared
> multi-tenant service, since a shared index across tenants makes every path that erases, exports or
> wipes a scope a filter rather than a boundary. The owner settled its open questions the same day: no
> embedding cache beyond a scope's own index. The paragraphs marked as this record's own rules are
> technical defaults proposed with this record and ratified with it. The refusal is on `main`, in the
> model gate behind its switch, which is off; what is built is in
> [target-architecture.md](../target-architecture.md) §8, and only there. No scope can be
> provisioned in `eu` or `us` yet (K-32), so today the rule refuses nobody; it holds from the day one can.

**K-57 holds: a model call stays within the scope's jurisdiction.** A *model row* is a row of D-59's
provider table, one per model a provider serves. Each says which jurisdictions it serves, and the model
gate refuses a call from a scope whose jurisdiction (K-7, read from the directory, never from the caller)
the row does not serve.

**Now, a scope in `eu` gets no embedding.** Workers AI runs a call where the provider places it, so its
row serves `global` only, and the gate refuses an `eu` scope's embedding call with a refusal that says
no model serves the scope's jurisdiction. The consumer runs without a model: keyword search
(`ctx.search`) still answers, and a semantic read reports the scope as having no index rather than
as having no match (K-57).

**A scope in `us` is treated the same way** (this record's own rule). Workers AI does not hold a call
within the US either, so a `us` scope is refused until a row serves it.

**The refusal's reason reaches the app** (this record's own rule). The app can show why a scope has no
semantic search where the semantic read would be.

**Later, the gate chooses the row by jurisdiction.** An EU-hosted embedding model (Mistral's
`mistral-embed` is the one named) becomes a row that serves `eu`, reached through the fence with the
platform's credential (D-91), and an `eu` scope's calls go to it. Its vectors are another model's (D-102),
so a scope's index is built with the model its jurisdiction allows from the start.

**No embedding is cached across tenants.** The gate keeps no cache of texts or vectors that one tenant's
call could fill and another's read.

**There is no embedding cache beyond what a scope's own index already keeps.** A scope's search index
keeps each vector under the hash of its text, so a text it has already embedded is never sent again.
That is the only reuse, and it lives in the scope's own store. If a cache is wanted later, it lives per
scope in the scope's own store, where erasure, export and wipe reach it, and it is decided in a record
of its own.

## Why

**Jurisdiction is a promise about where a scope's data goes, and a text sent to a model has gone
there.** Refusing is the only honest answer while no row keeps the call in the EU. Sending it anyway
would make `eu` a word on a record, which is what K-32 refused to let it be.

**A semantic read without a model is a supported state, not a failure.** K-57 already declares the read
eventual and its freshness reported, so a scope with no index answers "not indexed", and keyword search
is unchanged.

**A shared cache is a shared index by another name.** A cache keyed by text would answer one tenant
from another's call, its hits would tell a caller which texts another tenant embedded, and no erasure of
one tenant's subject would reach it. K-57 refused a shared multi-tenant index for those reasons, and
they hold for a cache.
