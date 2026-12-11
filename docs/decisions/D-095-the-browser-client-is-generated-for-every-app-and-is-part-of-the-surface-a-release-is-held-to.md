---
id: D-95
date: 2026-12-10
layer: plan
title: "The browser client is generated for every app, and is part of the surface a release is held to"
status: accepted
aliases: []
amends: [D-76]
tracking: ["#4361"]
---

# D-95 — The browser client is generated for every app, and is part of the surface a release is held to

> **Proposed 2026-12-10, ratified 2026-12-11.** Argued in [rfc/live-client.md](../rfc/live-client.md).
>
> **Ratified 2026-12-11 by the owner.**

**Any app can have its typed browser client generated from its model**, with the CLI and the
`@substrat-run/model-emit` it pins: an app in this repository, one scaffolded outside it, and one the
studio writes. The file imports nothing, and the same model gives the same bytes.

**An app that declares a client has it compared on every release.** The platform's build re-emits it
from the source revision beside `model.json`, `openapi.json` and `PERMISSIONS.md` (D-76), and refuses
the release if a byte differs. An app that declares none is not refused.

**A scaffolded or studio-built app's pages call its API only through that client.** A hand-written call
to the app's own API is refused by the layer rules, unless a comment beside it says why. In other apps
it is a warning.

**What behaves is a library, what describes is generated.** Batching, reconnecting, caching and optimistic writes
live in a permissively licensed package. Its core has no runtime dependency. A cache library is an adapter the app
picks, with its package as an optional peer. The generated file holds only facts from the model.

## Why

**A stale client is wrong where no server check can see it.** It compiles, it is deployed, and it reads
a field that has moved or never learns that a list has pages. The three files D-76 holds describe the
surface to a reviewer. This one is what the app's own pages believe about it.

**A hand-written call is a second description of a declared thing.** The scaffold and the studio hand
out an untyped call by operation name today, so every app built from them starts with one.

**Split so, a fix in the library reaches an app by a version bump**, and a change in the model by
re-emitting one file.
