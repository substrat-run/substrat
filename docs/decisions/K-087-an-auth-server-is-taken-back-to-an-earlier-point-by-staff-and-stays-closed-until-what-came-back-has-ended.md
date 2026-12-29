---
id: K-87
date: 2026-12-29
layer: kernel
title: "An auth server is taken back to an earlier point by staff, and stays closed until what came back has ended"
status: proposed
aliases: []
amends: ["K-33", "K-71"]
tracking: []
---

# K-87 — An auth server is taken back to an earlier point by staff, and stays closed until what came back has ended

> **Proposed on 2026-12-29. Awaiting the owner.** It amends two records.
> [K-33](./K-033-verticals-serve-in-place-from-one-stable-script-per-version-.md) gave every scope a rewind, which
> its tenant may ask for. An auth server gets a way of its own, and only the platform's staff may use it.
> [K-71](./K-071-the-hosted-issuer-partitions-its-people-by-person-and-prunes-what-expires.md) made the partition
> object. One object of that class now keeps, beside each auth server taken back, what the way back must not lose.

**An auth server can go back to an earlier point of its own data.** It is for settings, applications, passwords and
other rows that were changed by mistake. The whole object goes back at once, to a point it recorded itself, at
most 30 days old. It records one before a release changes its tables, once a day while it is in use, and when
staff ask.

**It does not bring back deleted people.** An auth server records when it last deleted somebody, and not why. A
point from before a deletion is refused, also when the deletion was itself the mistake, and nobody can override
that. An auth server that keeps its people in partitions is refused too, since several objects cannot go back
as one.

**Staff do it, in four steps.**

1. Suspend the auth server.
2. Take it back, saying why. A point that undoes the step is recorded first.
3. End everything that came back, three minutes later at the earliest.
4. Work through what is still to do, and unsuspend.

**It answers nobody between 2 and 3**, and neither unsuspend nor unarchive is possible. Step 3 is one transaction. It
ends every session, token, code and link, and cancels every waiting message. It takes away again what was gone just
before the rewind: whoever was shut out is shut out, with the same end; whoever was no administrator is none; a
client that was off, paused or removed is off. Staff see that list first, and may name administrators and clients
that stay, for when their removal was itself the mistake. Somebody must be left to administer it. Then the auth server
is open. Everyone signs in again.

**Beside it, a keeper holds what must survive.** That is every point the auth server was ever taken back to, the points
that undo it, and, until step 3, who was shut out, who administered, which clients were on and which one-time
proofs were used. It is keyed by the auth server and deleted with it. It holds ids and times, and no name, address
or secret.

**It is undone in the same way**, to the point step 2 recorded, under the same rules.

## Why

**A rewind that opens at once would be worse than the damage.** What was ended since the point would be
valid again. So the auth server closes itself and does not rely on the directory: the point carries a note,
restored data therefore has it, and the keeper says whether that point was ever used.

**The platform cannot do the rest by itself.** What the platform told the auth server since the point, or while it was
closed, is listed from the platform's log for staff to do again. What no log shows is listed as things to check.

**A copy to restore from was the other way.** It would hold credentials outside the object that owns them. The
provider's own history needs no copy.

**The cost** is about one small write a day for each auth server in use, and one object for each that was taken back.
