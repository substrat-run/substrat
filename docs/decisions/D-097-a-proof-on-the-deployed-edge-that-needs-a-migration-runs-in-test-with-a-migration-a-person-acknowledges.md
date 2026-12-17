---
id: D-97
date: 2026-12-17
layer: plan
title: "A proof on the deployed edge that needs a migration runs in TEST, with a migration a person acknowledges"
status: accepted
aliases: []
amends: []
tracking: ["#3466"]
---

# D-97 — A proof on the deployed edge that needs a migration runs in TEST, with a migration a person acknowledges

> **Decided by the owner, 2026-12-17.**

**A proof that has to run on the deployed edge and needs a migration runs in TEST, and a person
acknowledges that migration. There is no exception for the production account.** The case that raised it
is Track B's point-in-time rewind (25c).

## Why

**Local workerd cannot show it.** It refuses a point-in-time rewind and the bookmarks taken before a
migration ([scope-facets.md](../architecture/scope-facets.md) §7), so the proof needs deployed objects.

**A migration is a human checkpoint, and a proof is not a reason to pass over it.**
