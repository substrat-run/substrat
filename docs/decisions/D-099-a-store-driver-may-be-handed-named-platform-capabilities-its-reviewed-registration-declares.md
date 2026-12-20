---
id: D-99
date: 2026-12-12
layer: plan
title: "A store driver may be handed named platform capabilities its reviewed registration declares, built by the store entry and bound to the verified object; the first is embeddings, as EMBED"
status: accepted
aliases: []
amends: ["D-63", "D-70"]
tracking: ["#2500"]
---

# D-99 — A store driver may be handed named platform capabilities its reviewed registration declares, built by the store entry and bound to the verified object; the first is embeddings, as EMBED

> **Decided by the owner on 2026-12-12.** It is how a store driver reaches
> the model gate of [D-101](./D-101-a-model-call-the-platform-provides-runs-behind-a-model-gate-in-the-one-exit-and-its-usage-is-observed-there-not-reported.md),
> for K-57's external semantic index. The paragraphs marked as this record's own rules are
> implementation rules proposed with this record and ratified with it. The registration's
> `capabilities` and the store entry's `EMBED` are on `main`, behind the control plane's switch
> `MODEL_GATE_SERVICE`, which is unset, and no registration declares a capability yet; what is built
> is in [target-architecture.md](../target-architecture.md) §2, and only there.

**A store driver may be handed a named platform capability, and only one its registration declares,
because otherwise it cannot reach a model at all.** K-57 puts an external semantic index in a store
driver, and D-70 gives a driver no network and no platform binding. A *capability* here is an object
the platform hands the driver, with one narrow surface onto a platform service, and no binding behind it
that the driver can read. A driver's *registration* is its entry in `STORE_DRIVERS`, the reviewed list in
this repo that names each driver, its isolation basis and the apps it serves (D-63). The registration
now also names the capabilities the driver may hold, and declaring one is a reviewed change like every
other fact of a registration. The first capability is `embeddings`, handed to the driver as `EMBED`.

**The store entry builds the capability; the driver never holds the binding behind it.** The upload
gives the store script a binding to the platform service the capability uses, in the entry's reserved
binding space (`SUBSTRAT_STORE*`), whose props name the app and the driver, which only an upload sets.
The driver's env never carries that binding (the entry strips its reserved space, as it does today).
What the driver gets is an object the entry built over it: for `embeddings`, `embed(texts, model?)`,
answered as D-102 says.

**The capability is bound to the verified object.** The tenant, the app and the scope it acts for are
read from the object name the entry verified the object's own id against (`<tenant>/<app>/<scope>/<binding>`,
K-52's check 5), never from the driver. A driver cannot name another scope or tenant to the
capability, and the service behind it checks the scope against the directory again (D-101). The entry
keeps the verified name in the object's storage. An alarm that wakes a fresh instance binds that stored
name again, but only while the object's own id still derives from it. This lets work a driver paces
across alarms (D-69) keep its capability after an eviction. A driver that rewrites or deletes the
stored name only loses the capability until the next verified call; it cannot point the capability at
another scope. Otherwise, an object that has not yet been bound to a verified name in this instance
has no working capability, and the capability says so. (The alarm's binding was added by the owner on
2026-12-12.)

**Absent unless declared, and off by default** (this record's own rule). A driver whose registration does
not declare a capability, or a script uploaded where the platform has not switched the capability on,
finds no `EMBED` in its env. A driver that declares it must run without it: a store with no model is a
store with keyword search only, not a broken one.

**Declaring a capability does not re-arm the first-rollout attestation** (this record's own rule). The
attestation's digest names the facts that decide which releases may run (D-65), and a capability does not
change them. A script built while a control-plane deploy rolls out only gains or lacks the binding, and
the driver runs without it either way.

**One object for both runtimes.** A JavaScript driver calls `env.EMBED.embed(...)`. A Python driver
calls the same JavaScript object through its runtime's bridge (an RPC on a JavaScript object, never a
`fetch` to a URL), so the two runtimes share one implementation of the capability, as they share one
verifier today.

**What this amends.** D-63: a registration names the capabilities its driver may hold, and a change to
them is a reviewed change in this repo, like a change of the apps a driver serves. D-70:
the loaded isolate "gets no store namespace, no verification keys and no platform binding" stands for
every binding, and gains one exception: the capabilities the registration declares, each built by the
supervisor and bound to the object it serves. The network stays closed; a capability is a call to the
platform, not a route out.

## Why

**K-57 puts an index that outgrows the scope in a store driver, and an index is embedded where its text
is.** A driver re-embedding its index after a model change (D-102) reads its own text page by page. If
it could not embed, every page would travel to the app's worker and back, and the app would have to
walk the store to drive it.

**A capability is the narrow form of a binding.** A raw binding to the model gate in the driver's env
would let the driver name any tenant and scope of its app, since one store script serves every tenant
that installed it (D-63). Building the object in the entry, from the name the entry verified, leaves the
driver only the call it needs, for the one scope it serves.

**Declared in the registration, because the registration is what a person reviewed.** The capabilities
a driver may hold are part of what the platform runs for every tenant of its apps, so they belong where
the isolation basis and the apps a driver serves are already written.

## What it does not do

**It is not a boundary against a hostile driver while D-67's lift holds.** Today the graph driver runs
in the store entry's own isolate (D-67), so a driver written to interfere could reach the entry's
objects, and through them the raw binding, as it could reach the entry's other bindings; for a Python
driver the entry's own header records how. The review of a release (D-65) is what stands there, as
D-67 accepts. When D-70's loaded isolate is built, the supervisor passes the capability into the loaded
isolate as a stub, and the raw binding is out of the driver's reach by construction.

## Alternatives rejected

- **Give the driver a network, or a `fetch` to the gate.** D-70 closes the network on purpose, and a
  `fetch` would carry whatever tenant the driver wrote into it.
- **Bind the model gate into the driver's env.** It is the raw binding, with every tenant of the app in
  reach.
- **Embed only in the app's worker, and hand vectors to the store.** It stays possible for an app that
  wants it, but a re-embedding then crosses the store's boundary twice for every page.

## Consequences

- **`STORE_DRIVERS` gains a field.** A script is built with the capability's binding only when the
  control plane that builds it holds a registration declaring it.
- **The store entry, JavaScript and Python, builds `EMBED`** in the module both share.
- **A driver release may not declare a binding named as a capability** (this record's own rule), so its
  own binding cannot shadow the platform's.
- **Further capabilities are further records**, each named, each declared per driver.
