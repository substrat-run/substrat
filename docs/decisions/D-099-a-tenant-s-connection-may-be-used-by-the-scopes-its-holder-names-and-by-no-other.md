---
id: D-99
date: 2026-12-24
layer: plan
title: "A tenant's connection may be used by the scopes its holder names, and by no other"
status: accepted
aliases: []
amends: []
tracking: ["#4823"]
---

# D-99 — A tenant's connection may be used by the scopes its holder names, and by no other

> **Decided by the owner, 2026-12-24**: build it as recommended in #4823. What is built is in
> [target-architecture.md](../target-architecture.md) §8, and only there.

**One account, connected once by the tenant, may be bound into several scopes of one app, each named
on the connection's share list.** Until now, the only way for an app whose scopes each hold their own
binding (#2732) to use one account in several scopes was one connection per scope, each with its own
copy of the credential. A person then signed in once per scope, and a rotated password had to be typed
into every one of them.

- **Only the tenant's connection.** A scope's own connection is never shared. The share list is kept
  with the connection, by the platform, where no connector can write it.
- **Never implicit.** A new scope is on no list. A scope off the list is answered by every relay as if
  the connection did not exist: it cannot list it, bind it or tell that it exists.
- **Both sides agree.** The person who connected the account puts a scope on the list. Someone holding
  that scope's own key binds it, through the scope's `on-request` landing, with the scope's own options,
  exactly as the scope binds a connection of its own.
- **The holder alone offers it.** Holding the integrations key somewhere in the tenant is not enough to
  hand a colleague's login to another scope.
- **Removing a scope ends its use at once.** It comes off the list first, so no new bind starts; the key
  its binding holds is taken back there, and the binding is dropped. What it landed stays. A bind still
  running when the scope came off finds the share gone, and takes itself back.
- **One credential.** A rotation reaches every scope bound to it, and each keeps its options.
- **Revoking the connection ends every share**, since the list is deleted with the connection.
- **Audited.** Each share and each removal is a `shareConnectionScope` row naming the connection, the
  scope and the person who asked. Each bind is the `bindConnectionScope` row it was before. Each landing
  runs as an operation of the scope it lands in, under the connection's grant there.
- **A scope reads what it may know.** The scope on the list reads the connection's label and status,
  never the secret and never which other scopes are on the list.

An `every-install` landing is unchanged: the connector pass binds the tenant's connections into every
install, list or none. A preview, a fork and a named environment keep today's rule (#3530): they use no
connection of the tenant's, shared or not.

## Why

**The credential is the tenant's, the binding is the scope's.** The account belongs to whoever
connected it, and the folder a scope mirrors belongs to the scope. Keeping the credential once and the
binding per scope keeps both true, and lets one sign-in or one rotation heal every scope at once.

**Binding is the sensitive act.** It puts what the credential can read in front of every member of the
scope. So both the holder of the credential and the scope must agree, and the holder's word is a
named list rather than a role somebody else in the tenant also holds.

## Alternatives rejected

- **A scope-owned connection its owner shares.** The credential would then belong to one scope, and
  removing that scope would end every other.
- **Every install of the tenant may bind it.** That is the `every-install` rule, which is what one
  account used by a few scopes must not be.
- **The share as a grant on the connection.** A connection grant records a platform actor, not the
  person, and other doors grant keys to connections; a share must be written by its own door alone.

## What is left out

- **Narrowing a share** (one folder only, so the scope cannot re-bind elsewhere).
- **Delegation** of the right to share, and what happens when the holder leaves the tenant.
- **Reads without writes**: a scope bound to a shared connection has whatever its app's effects make of it.
- **Merging** several scope-owned connections of one account into one shared connection, keeping what
  each has landed.
- **The dashboard's screen** for the list; the control plane's routes come first.
